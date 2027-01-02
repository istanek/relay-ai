import { DatabaseSync } from "node:sqlite";
import type { GoogleChange } from "../integrations/googleChanges";
import type { GoogleCleanup } from "../integrations/googleWorkspaceTypes";
import { matchingLimit, readCleanup } from "../integrations/googleCleanup";
import { readContract } from "../harness/contract";
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AgentRun, ConversationDelegation, PlanStep, RunStats, RunStatus, TaskContract, Verification, RunReceipt } from "../types";
import { migrateTaskSchema, finishTaskAttempt, taskTransaction } from "./taskSchema";
import { log, logDirectory, type LogLevel } from "../platform/log";
import { currentProcessOwner, runOwnerAlive } from "../platform/processOwner";
import { finalRunOutcome } from "../agent/runLifecycle";
import { deletionJournals, enqueueDeletionProjection, migrateDeletionOutbox } from "./deletionOutboxSchema";

/**
 * node:sqlite, built into Node 22. The point of choosing it over
 * better-sqlite3 is that there is no native module to compile, which on
 * Windows-on-ARM is not a detail.
 */

export type ConversationRow = {
  bot_id: string;
  handoffBotIds?: string[];
  id: string;
  title: string;
  model: string;
  endpoint: string;
  created: number;
  updated: number;
};

export type MessageRow = {
  bot_snapshot: string;
  id: string;
  conversation_id: string;
  role: "user" | "assistant" | "tool";
  content: string;
  created: number;
  /** JSON array of tool calls, on an assistant message that made them. */
  tool_calls: string;
  /** Which call a tool result answers. */
  tool_call_id: string;
  /** Tool name, on a tool result. */
  name: string;
  /** The one-line summary shown under the step, kept so a reopened
      conversation shows the same trail the live one did. */
  detail: string;
  run_id: string;
  reasoning: string;
  state: string;
  /** Runtime facts the app told the model after this row's round (lib/prompt/runContext.ts); never shown as chat text. */
  runtime_note?: string;
};

/**
 * A large tool result (or the large arguments of a past write/edit). Held
 * whole here; the model sees it in full until a compaction step packs it
 * (lib/prompt/contextPolicy.ts), then a handle and an excerpt, and can page back
 * through this row on demand.
 */
export type ObservationRow = {
  handle: string;
  conversation_id: string;
  tool: string;
  bytes: number;
  content: string;
  /** Conversation request counter at the moment it was produced. */
  first_request: number;
  created: number;
  summary: string;
  /** The request whose compaction step packed it; null while it is sent in full. */
  packed_at: number | null;
};

/** The last compaction step of a conversation (agent_state.compaction), or the restore that undid one. task: the contract
 * and plan the compacted-memory message states, frozen with it. limit: the window it compacted for; a larger window
 * restores the history. memory and forced: how the step's request was fitted, for its telemetry (lib/prompt/assembly.ts). */
export type CompactionRecord = { atRequest: number; limit: number; budget: number; beforeTokens: number; afterTokens: number; evidence?: { runId: string; after: string; text: string; briefText: string; brief?: boolean };
  /** Omitted human instructions, fitted and frozen at this compaction boundary. */
  humanContext?: { source: string; text: string };
  packed: number; omitted: number; task: string; memory?: "none" | "reused" | "reducer" | "extractive"; forced?: boolean };

export type AttachmentRow = {
  id: string;
  message_id: string;
  name: string;
  mime: string;
  /** "image" goes to the model as a picture; "document" as extracted text. */
  kind: "image" | "document";
  /** Extracted text, for documents. */
  text: string;
  /** data: URL, for images. */
  data: string;
  /** Where the original was saved in the run's workspace (lib/prompt/attachmentFiles.ts), e.g. attachments/hero.png; '' when not saved. */
  workspace_path: string;
  /** Why saving the original into the workspace failed; the attachment was still sent. */
  save_error: string;
};

/**
 * Next reloads route modules freely in development, so the handle is parked on
 * globalThis. Two DatabaseSync handles on one file is not fatal, but the
 * second one holding a stale schema check is a confusing way to find out.
 */
const globalForDb = globalThis as unknown as { sparkChatDb?: DatabaseSync };

export function dbPath() {
  return process.env.SPARK_CHAT_DB ?? join(process.cwd(), "data", "spark-chat.db");
}

/**
 * Open the database, or fail with the one fact that helps: there are backups, and here they are.
 *
 * This file has been corrupted once already. Until now that meant an unhandled throw at startup with seven good
 * daily copies sitting in a folder nothing mentioned. The copies are listed here rather than restored: replacing
 * a database is the user's decision, taken in Settings > Backup & restore, never a repair the app performs on the way
 * past an error it does not understand.
 *
 * Read directly rather than through lib/storage/dbBackup.ts, which needs a working database for its own settings row -
 * and this runs precisely when there is not one.
 */
function openOrExplain(path: string): DatabaseSync {
  let handle;
  try {
    // SQLite does not read the file to open it: a damaged one opens and fails on the first statement, so the
    // journal mode this needs anyway is what proves the file is a database.
    handle = new DatabaseSync(path);
    handle.exec("PRAGMA journal_mode = WAL");
    return handle;
  } catch (error) {
    try { handle?.close(); } catch { /* Nothing usable to close. */ }
    let copies: string[] = [];
    try {
      copies = readdirSync(join(dirname(path), "backups")).filter(name => /^spark-chat-\d{4}-\d{2}-\d{2}\.db$/.test(name)).sort().reverse();
    } catch { /* No backup folder: say so by saying nothing about copies. */ }
    const reason = String((error as Error)?.message ?? error);
    log("error", "db.open_failed", { path, reason: reason.slice(0, 200), backups: copies.length });
    throw new Error(copies.length
      ? `The conversation database could not be opened (${reason}). ${copies.length} backup${copies.length === 1 ? " is" : "s are"} available, the newest from ${copies[0].slice("spark-chat-".length, -3)}. Open Settings > Backup & restore to restore one; nothing is deleted.`
      : `The conversation database could not be opened (${reason}). No backup was found beside it in ${join(dirname(path), "backups")}.`);
  }
}

export function db(): DatabaseSync {
  if (globalForDb.sparkChatDb) return globalForDb.sparkChatDb;

  const path = dbPath();
  mkdirSync(dirname(path), { recursive: true });

  const handle = openOrExplain(path);
  handle.exec("PRAGMA foreign_keys = ON");
  // A chat deleted because it held a pasted key or personal data stayed readable in the file's free pages until
  // SQLite happened to reuse them (2026-10-21). Deleted content is now overwritten with zeros as it is freed. The
  // last KEEP backups (lib/storage/dbBackup.ts) still hold it unless the user asks for it to go from them too, and a database
  // a restore set aside holds it either way; the delete dialog says so.
  handle.exec("PRAGMA secure_delete = ON");
  // The one place that says which file holds the history; a wrong path here is otherwise invisible from outside the process.
  log("info", "db.opened", { path, cwd: process.cwd(), pages: (handle.prepare("PRAGMA page_count").get() as { page_count: number }).page_count });

  handle.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      id       TEXT PRIMARY KEY,
      title    TEXT NOT NULL,
      model    TEXT NOT NULL DEFAULT '',
      endpoint TEXT NOT NULL DEFAULT '',
      created  INTEGER NOT NULL,
      updated  INTEGER NOT NULL,
      -- Counts provider requests, so an observation knows how old it is.
      requests INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS messages (
      id              TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      role            TEXT NOT NULL,
      content         TEXT NOT NULL,
      created         INTEGER NOT NULL,
      tool_calls      TEXT NOT NULL DEFAULT '',
      tool_call_id    TEXT NOT NULL DEFAULT '',
      name            TEXT NOT NULL DEFAULT '',
      detail          TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS observations (
      handle          TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      tool            TEXT NOT NULL,
      bytes           INTEGER NOT NULL,
      content         TEXT NOT NULL,
      first_request   INTEGER NOT NULL,
      created         INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS attachments (
      id         TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      name       TEXT NOT NULL,
      mime       TEXT NOT NULL,
      kind       TEXT NOT NULL,
      text       TEXT NOT NULL DEFAULT '',
      data       TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_memories (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      author TEXT NOT NULL,
      source_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      source_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
      created INTEGER NOT NULL,
      updated INTEGER NOT NULL,
      UNIQUE(scope, key)
    );
    CREATE TABLE IF NOT EXISTS agent_journal (
      run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
      workspace TEXT NOT NULL,
      content TEXT NOT NULL,
      created INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      workspace TEXT NOT NULL,
      endpoint TEXT NOT NULL,
      model TEXT NOT NULL,
      started INTEGER NOT NULL,
      ended INTEGER,
      error TEXT NOT NULL DEFAULT '',
      stats TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS runs_by_conversation ON runs(conversation_id, started);
    CREATE TABLE IF NOT EXISTS delegated_runs (
      run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
      parent_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      title TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS delegated_parent ON delegated_runs(parent_run_id);
    CREATE TABLE IF NOT EXISTS team_outcome_archive (
      id INTEGER PRIMARY KEY, archived INTEGER NOT NULL, task INTEGER NOT NULL, role TEXT NOT NULL, kind TEXT NOT NULL,
      bot_id TEXT NOT NULL, bot_name TEXT NOT NULL, endpoint TEXT NOT NULL, model TEXT NOT NULL, status TEXT NOT NULL,
      started INTEGER NOT NULL, ended INTEGER, verification TEXT, verified INTEGER, batch_verified INTEGER,
      files_written INTEGER NOT NULL, scheduled INTEGER NOT NULL, requests INTEGER NOT NULL, input_tokens INTEGER, output_tokens INTEGER,
      complete_usage INTEGER NOT NULL, reported_usage INTEGER NOT NULL, failed_requests INTEGER NOT NULL, met TEXT
    );
    CREATE TABLE IF NOT EXISTS bot_profile_versions (
      id INTEGER PRIMARY KEY, bot_id TEXT NOT NULL, saved INTEGER NOT NULL, author TEXT NOT NULL, run_id TEXT,
      change TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', profile TEXT NOT NULL, image TEXT
    );
    CREATE INDEX IF NOT EXISTS bot_profile_versions_by_bot ON bot_profile_versions(bot_id, id);
    CREATE TABLE IF NOT EXISTS bot_profile_images (hash TEXT PRIMARY KEY, image TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS scheduled_tasks (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, prompt TEXT NOT NULL, workspace TEXT NOT NULL,
      endpoint TEXT NOT NULL, model TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
      next_run INTEGER NOT NULL, interval_minutes INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL,
      active_run TEXT REFERENCES runs(id) ON DELETE SET NULL,
      last_run TEXT REFERENCES runs(id) ON DELETE SET NULL, last_error TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS scheduled_task_runs (
      task_id TEXT NOT NULL REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
      PRIMARY KEY (task_id, run_id)
    );
    CREATE TABLE IF NOT EXISTS google_cleanup_rules (
      task_id TEXT PRIMARY KEY REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
      account TEXT NOT NULL, owner TEXT NOT NULL, rules TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS google_cleanup_uses (
      run_id TEXT NOT NULL REFERENCES scheduled_task_runs(run_id) ON DELETE CASCADE,
      service TEXT NOT NULL, item TEXT NOT NULL,
      PRIMARY KEY(run_id,service,item)
    );
    CREATE TABLE IF NOT EXISTS carried_reports (
      run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, from_run TEXT NOT NULL, outside INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memory_excerpts (
      run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, outside INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_allowed_commands (
      id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES scheduled_tasks(id) ON DELETE CASCADE,
      bot_id TEXT NOT NULL, workspace TEXT NOT NULL, command TEXT NOT NULL, files TEXT NOT NULL, created INTEGER NOT NULL,
      UNIQUE (task_id, command)
    );
    CREATE TABLE IF NOT EXISTS task_command_holds (
      task_id TEXT PRIMARY KEY REFERENCES scheduled_tasks(id) ON DELETE CASCADE, path TEXT NOT NULL, run_id TEXT NOT NULL, at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_state (
      conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
      plan TEXT NOT NULL DEFAULT '[]',
      memory TEXT NOT NULL DEFAULT '',
      omitted_ids TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS judgments (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      input_hash TEXT NOT NULL,
      request TEXT NOT NULL,
      response TEXT NOT NULL,
      created INTEGER NOT NULL,
      UNIQUE(run_id, input_hash)
    );

    CREATE INDEX IF NOT EXISTS messages_by_conversation
      ON messages(conversation_id, created);
    CREATE INDEX IF NOT EXISTS attachments_by_message
      ON attachments(message_id);
    CREATE INDEX IF NOT EXISTS observations_by_conversation
      ON observations(conversation_id);
  `);

  // CREATE TABLE IF NOT EXISTS leaves an older database on its old shape, so
  // the columns added since have to be put on by hand.
  addColumn(handle, "conversations", "requests", "INTEGER NOT NULL DEFAULT 0");
  addColumn(handle, "messages", "tool_calls", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "messages", "tool_call_id", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "messages", "name", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "messages", "detail", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "messages", "run_id", "TEXT NOT NULL DEFAULT ''");
  handle.exec("CREATE INDEX IF NOT EXISTS messages_by_run_activity ON messages(run_id,created DESC)");
  addColumn(handle, "messages", "reasoning", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "messages", "state", "TEXT NOT NULL DEFAULT 'done'");
  addColumn(handle, "observations", "summary", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "runs", "owner_pid", "INTEGER NOT NULL DEFAULT 0");
  addColumn(handle, "runs", "receipt", "TEXT NOT NULL DEFAULT ''");
  // Why the run's answer was not sent to Jev, set where its completion decided so (lib/agent/runLoopCompletion.ts).
  addColumn(handle, "runs", "jev_skip", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "scheduled_tasks", "run_requested", "INTEGER NOT NULL DEFAULT 0");
  addColumn(handle, "scheduled_tasks", "cron", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "scheduled_tasks", "timezone", "TEXT NOT NULL DEFAULT 'UTC'");
  // Recurring schedules pause after three failed runs in a row, not after the first (1.0.6).
  addColumn(handle, "scheduled_tasks", "consecutive_failures", "INTEGER NOT NULL DEFAULT 0");
  addColumn(handle, "scheduled_tasks", "bot_id", "TEXT NOT NULL DEFAULT 'spark'");
  // The user's switch in the task editor: this task's runs are not held after outside content (lib/tools/untrustedContent.ts).
  addColumn(handle, "scheduled_tasks", "unattended_commands", "INTEGER NOT NULL DEFAULT 0");
  // The user's switch in the task editor: each run is told what the task's last run reported (lib/team/lastReport.ts).
  addColumn(handle, "scheduled_tasks", "last_report", "INTEGER NOT NULL DEFAULT 0");
  // A task that keeps to one chat, and the chat it continues in: '' until it has one (taskChat in lib/team/scheduledTasks.ts).
  addColumn(handle, "scheduled_tasks", "same_chat", "INTEGER NOT NULL DEFAULT 0");
  addColumn(handle, "scheduled_tasks", "chat_id", "TEXT NOT NULL DEFAULT ''");
  // When the task's bot last told the user that its goal is reached (standingTaskAt below); 0 for never.
  addColumn(handle, "scheduled_tasks", "goal_reached", "INTEGER NOT NULL DEFAULT 0");
  // A condition on each occurrence, its settings and what its last check saw (lib/team/taskTrigger.ts).
  addColumn(handle, "scheduled_tasks", "trigger_kind", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "scheduled_tasks", "trigger_config", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "scheduled_tasks", "trigger_state", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "conversations", "bot_id", "TEXT NOT NULL DEFAULT 'spark'");
  addColumn(handle, "messages", "bot_snapshot", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "runs", "bot_snapshot", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "agent_state", "contract", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "agent_state", "verification", "TEXT NOT NULL DEFAULT ''");
  // Append-only prompts (speed plan step 4): a head frozen per conversation and bot,
  // a per-run context block and per-round notes, so later requests extend earlier ones.
  addColumn(handle, "agent_state", "head_snapshot", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "runs", "context_block", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "messages", "runtime_note", "TEXT NOT NULL DEFAULT ''");
  // Compaction with hysteresis (speed plan step 5): an observation is sent in full until a compaction step packs it,
  // and the step's memory, omitted rows and numbers stay until the next step.
  addColumn(handle, "observations", "packed_at", "INTEGER");
  addColumn(handle, "agent_state", "compaction", "TEXT NOT NULL DEFAULT ''");
  // Chat attachments saved as workspace files: the path the model is told, or why saving failed. Older rows keep ''
  // and render exactly as before, so an existing conversation's prompt does not change.
  addColumn(handle, "attachments", "workspace_path", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "attachments", "save_error", "TEXT NOT NULL DEFAULT ''");
  // Reasoning sent back to a local thinking template (lib/prompt/reasoningEcho.ts): only turns written after this message row
  // carry theirs. A compaction step moves it past every earlier run's turn, a restore or a cold local server to the newest
  // row; '' is every turn.
  addColumn(handle, "agent_state", "reasoning_from", "TEXT NOT NULL DEFAULT ''");
  // What a run of a deleted chat met (ArchivedOutcomeRow.met, owner's decision of 2026-12-15); NULL in a row kept before.
  addColumn(handle, "team_outcome_archive", "met", "TEXT");

  // Preserve existing notes and run IDs while adding independent bot ownership.
  // Unattributed legacy notes belong to Spark; they must not leak to other bots.
  if (!(handle.prepare("PRAGMA table_info(agent_memories)").all() as { name: string }[]).some(row => row.name === "bot_id")) {
    handle.exec(`BEGIN IMMEDIATE;
      ALTER TABLE agent_memories RENAME TO legacy_agent_memories;
      CREATE TABLE agent_memories (
        id TEXT PRIMARY KEY, bot_id TEXT NOT NULL DEFAULT 'spark', scope TEXT NOT NULL, key TEXT NOT NULL,
        value TEXT NOT NULL, author TEXT NOT NULL,
        source_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
        source_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
        created INTEGER NOT NULL, updated INTEGER NOT NULL, UNIQUE(bot_id, scope, key)
      );
      INSERT INTO agent_memories SELECT m.id, COALESCE(
        CASE WHEN json_valid(s.bot_snapshot) THEN json_extract(s.bot_snapshot, '$.id') END,
        CASE WHEN json_valid(r.bot_snapshot) THEN json_extract(r.bot_snapshot, '$.id') END, c.bot_id, 'spark'), m.scope, m.key, m.value, m.author,
        m.source_conversation_id, m.source_message_id, m.created, m.updated
        FROM legacy_agent_memories m LEFT JOIN conversations c ON c.id=m.source_conversation_id
        LEFT JOIN messages s ON s.id=m.source_message_id LEFT JOIN runs r ON r.id=s.run_id;
      DROP TABLE legacy_agent_memories;
      COMMIT;`);
  }
  if (!(handle.prepare("PRAGMA table_info(agent_journal)").all() as { name: string }[]).some(row => row.name === "bot_id")) {
    handle.exec(`BEGIN IMMEDIATE;
      ALTER TABLE agent_journal RENAME TO legacy_agent_journal;
      CREATE TABLE agent_journal (
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, bot_id TEXT NOT NULL DEFAULT 'spark',
        workspace TEXT NOT NULL, content TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(run_id, bot_id)
      );
      INSERT INTO agent_journal SELECT j.run_id,
        COALESCE(CASE WHEN json_valid(r.bot_snapshot) THEN json_extract(r.bot_snapshot, '$.id') END, c.bot_id, 'spark'),
        j.workspace, j.content, j.created FROM legacy_agent_journal j
        JOIN runs r ON r.id=j.run_id JOIN conversations c ON c.id=r.conversation_id;
      DROP TABLE legacy_agent_journal;
      COMMIT;`);
  }
  handle.exec("CREATE INDEX IF NOT EXISTS journal_by_bot ON agent_journal(bot_id, created)");
  handle.exec(`
    CREATE TABLE IF NOT EXISTS agent_procedures (
      id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, workspace TEXT NOT NULL,
      topic TEXT NOT NULL, revision INTEGER NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
      UNIQUE(bot_id, workspace, topic)
    );
    CREATE TABLE IF NOT EXISTS agent_procedure_versions (
      procedure_id TEXT NOT NULL REFERENCES agent_procedures(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, body TEXT NOT NULL,
      source_run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
      created INTEGER NOT NULL, PRIMARY KEY(procedure_id, revision)
    );
    CREATE TABLE IF NOT EXISTS agent_memory_activity (
      run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      bot_id TEXT NOT NULL, recall TEXT NOT NULL DEFAULT '', learning TEXT NOT NULL DEFAULT '',
      PRIMARY KEY(run_id, bot_id)
    );
    -- Notes the app's own upkeep set aside (lib/memory/memoryUpkeep.ts): each as it was, with when and why, so that it
    -- can be put back. No foreign keys: a note outlives the chat it came from here as it does in agent_memories.
    CREATE TABLE IF NOT EXISTS agent_memory_archive (
      id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, author TEXT NOT NULL,
      source_conversation_id TEXT, source_message_id TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL,
      archived INTEGER NOT NULL, reason TEXT NOT NULL, kept_id TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS project_knowledge (
      id TEXT PRIMARY KEY, workspace TEXT NOT NULL, title TEXT NOT NULL, title_key TEXT NOT NULL,
      content TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0),
      created INTEGER NOT NULL, updated INTEGER NOT NULL,
      source_bot_id TEXT, source_note_id TEXT REFERENCES agent_memories(id) ON DELETE CASCADE,
      source_note_updated INTEGER, source_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      UNIQUE(workspace, title_key), UNIQUE(workspace, source_note_id)
    );
  `);
  addColumn(handle, "agent_memory_activity", "writes", "TEXT NOT NULL DEFAULT '[]'");
  // The chats a merged note was merged from; a database from before this record gets it from its archive.
  migrateNoteSources(handle);

  const indexed = handle.prepare("SELECT name FROM sqlite_master WHERE name = 'session_fts'").get();
  handle.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS session_fts USING fts5(content, content='messages', content_rowid='rowid', tokenize='unicode61 remove_diacritics 2');
    CREATE TRIGGER IF NOT EXISTS session_fts_insert AFTER INSERT ON messages BEGIN
      INSERT INTO session_fts(rowid, content) VALUES (new.rowid, new.content);
    END;
    CREATE TRIGGER IF NOT EXISTS session_fts_delete AFTER DELETE ON messages BEGIN
      INSERT INTO session_fts(session_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
    END;
    CREATE TRIGGER IF NOT EXISTS session_fts_update AFTER UPDATE OF content ON messages BEGIN
      INSERT INTO session_fts(session_fts, rowid, content) VALUES ('delete', old.rowid, old.content);
      INSERT INTO session_fts(rowid, content) VALUES (new.rowid, new.content);
    END;
  `);
  if (!indexed) handle.exec("INSERT INTO session_fts(session_fts) VALUES ('rebuild')");
  // The search index kept a deleted message's words until a segment merge; this removes them with the message.
  handle.exec("INSERT INTO session_fts(session_fts, rank) VALUES ('secure-delete', 1)");

  addColumn(handle, "runs", "cancel_requested", "INTEGER");
  addColumn(handle, "runs", "cancel_reason", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "runs", "owner_instance", "TEXT NOT NULL DEFAULT ''");
  addColumn(handle, "runs", "owner_started", "TEXT NOT NULL DEFAULT ''");
  migrateTaskSchema(handle);
  migrateArchivedTaskChats(handle);
  migrateDeletionOutbox(handle);
  recoverInterruptedRuns(handle);
  handle.exec("CREATE UNIQUE INDEX IF NOT EXISTS one_active_run ON runs(conversation_id) WHERE status = 'running'");

  globalForDb.sparkChatDb = handle;
  return handle;
}

/** Whether a process (or with group, a process group) with this id exists; EPERM means it does, owned by someone else. */
function processExists(pid: number, group = false): boolean {
  if (pid <= 0) return false;
  try { process.kill(group ? -pid : pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

/** Also called by the scheduler: another owner can die after this DB was opened. */
export function recoverInterruptedRuns(handle: DatabaseSync = db()) {
  // A second process may open the same database. Recover only owners which died.
  const unfinished = handle.prepare("SELECT id, owner_pid, owner_instance, owner_started FROM runs WHERE status = 'running'").all() as { id: string; owner_pid: number; owner_instance: string; owner_started: string }[];
  for (const run of unfinished) {
    if (!runOwnerAlive(run)) taskTransaction(handle, () => {
      const terminal = finalRunOutcome(handle, run.id, "interrupted", "The app stopped during this run. Check the last action before continuing.");
      const changed = handle.prepare("UPDATE runs SET status = ?, ended = ?, error = ? WHERE id = ? AND status = 'running' AND owner_pid = ?")
        .run(terminal.status, Date.now(), terminal.reason, run.id, run.owner_pid);
      if (changed.changes) finishTaskAttempt(handle, run.id, terminal.status, terminal.reason);
    });
  }
  settleOrphanedProcesses(handle);
}

/** run_command background (lib/tools/backgroundCommands.ts) keeps its operation executing with this detail, and the pid,
 * until its run stops the process. */
export const BACKGROUND_OPERATION = "Background process running";

/**
 * Every owned process is journaled by the common launcher. A crash cannot run
 * its normal settlement callback. On Windows the process tree ended with the app: it runs in a kill-on-close job that its launcher
 * ends when the app's pipe closes (lib/platform/windowsJob.ts). Elsewhere the operation is settled once its process group is gone.
 * A foreground command cut off by a crash keeps its unknown outcome: what it did before it ended is not known.
 */
function settleOrphanedProcesses(handle: DatabaseSync) {
  if (!handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tool_operations'").get()) return;
  for (const [name, type] of [["resource_kind", "TEXT NOT NULL DEFAULT ''"], ["resource_pid", "INTEGER"], ["resource_started", "TEXT NOT NULL DEFAULT ''"], ["resource_host_pid", "INTEGER"], ["resource_host_started", "TEXT NOT NULL DEFAULT ''"], ["resource_role", "TEXT NOT NULL DEFAULT ''"], ["lifecycle_version", "INTEGER NOT NULL DEFAULT 0"], ["dispatch_state", "TEXT NOT NULL DEFAULT ''"], ["local_settled", "INTEGER NOT NULL DEFAULT 0"]]) addColumn(handle, "tool_operations", name, type);
  const held = handle.prepare(`SELECT o.id, o.tool, o.detail, o.resource_kind, o.resource_role, o.lifecycle_version, o.resource_pid, o.resource_started, o.resource_host_pid, o.resource_host_started, r.owner_pid, r.owner_instance, r.owner_started FROM tool_operations o JOIN runs r ON r.id = o.run_id
    WHERE o.state IN ('executing','outcome_unknown') AND o.local_settled=0 AND (o.resource_kind<>'' OR (o.lifecycle_version=0 AND o.tool='run_command' AND o.detail LIKE ?)) AND r.status <> 'running'`).all(`${BACKGROUND_OPERATION}%`) as { id: string; tool: string; detail: string; resource_kind: string; resource_role: string; lifecycle_version: number; resource_pid: number | null; resource_started: string; resource_host_pid: number | null; resource_host_started: string; owner_pid: number; owner_instance: string; owner_started: string }[];
  for (const operation of held) {
    // This app's own process is still stopping it (lib/tools/backgroundCommands.ts settles it), or another live app owns it.
    if (runOwnerAlive(operation)) continue;
    // Only old rows fall back to prose. New rows identify both the contained
    // process and (on Windows) the job host, which may still be draining children.
    const pid = operation.resource_kind ? operation.resource_pid || 0 : Number(/\(pid (\d+)\)/.exec(operation.detail)?.[1] ?? 0);
    if (operation.resource_kind && !["windows-job", "posix-process-group"].includes(operation.resource_kind)) continue;
    if (operation.resource_kind === "posix-process-group" || (!operation.resource_kind && process.platform !== "win32")) {
      if (!pid || processExists(pid, true)) continue;
    } else {
      if (operation.resource_host_pid && runOwnerAlive({ owner_pid: operation.resource_host_pid, owner_started: operation.resource_host_started })) continue;
      if (pid && runOwnerAlive({ owner_pid: pid, owner_started: operation.resource_started })) continue;
      if (operation.resource_kind && !operation.resource_host_pid) continue; // No job lifetime evidence.
    }
    const background = operation.resource_role === "background" || (operation.lifecycle_version === 0 && operation.tool === "run_command" && operation.detail.startsWith(BACKGROUND_OPERATION));
    handle.prepare("UPDATE tool_operations SET state = ?, ended = ?, detail = detail || ' · ' || ?, local_settled=1,dispatch_state=CASE WHEN ? THEN dispatch_state ELSE 'dispatched_unknown' END WHERE id = ? AND state IN ('executing','outcome_unknown')")
      .run(background ? "completed" : "remote_outcome_unknown", Date.now(), background
        ? "Background process ended with the app that ran it."
        : "Owned process ended with the app. Local writes stopped; its operation outcome remains unknown and replay is blocked.", background ? 1 : 0, operation.id);
  }
}

/**
 * Fold the write-ahead log back into the database and close cleanly.
 *
 * WAL survives a crash, but it does not survive everything: this file was
 * corrupted once by the app being killed hard, repeatedly, mid-write. Closing
 * on the way out costs nothing and removes the window.
 */
export function closeDb() {
  const handle = globalForDb.sparkChatDb;
  if (!handle) return;
  try {
    handle.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    handle.close();
  } catch {
    // Closing a database that is already gone is not worth a crash on exit.
  }
  globalForDb.sparkChatDb = undefined;
}

function addColumn(handle: DatabaseSync, table: string, column: string, definition: string) {
  const existing = handle.prepare(`PRAGMA table_info(${table})`).all() as unknown as {
    name: string;
  }[];
  if (existing.some((row) => row.name === column)) return;
  handle.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

// --- settings ---------------------------------------------------------------

/** Small things the user changes from the UI and expects to survive a restart. */
export function getSetting(key: string): string | null {
  const row = db().prepare("SELECT value FROM settings WHERE key = ?").get(key) as unknown as
    | { value?: string }
    | undefined;
  return row?.value ?? null;
}

export function setSetting(key: string, value: string) {
  db()
    .prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(key, value);
}

export const newId = () =>
  `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

// --- conversations ----------------------------------------------------------

/** The run that delegated this one (a consultant, a specialist or a coding worker), if any. */
export function delegatedParentRun(childRunId: string): string | undefined {
  return (db().prepare("SELECT parent_run_id FROM delegated_runs WHERE run_id=?").get(childRunId) as { parent_run_id: string } | undefined)?.parent_run_id;
}

function conversationDelegations(conversationId?: string) {
  const query = `SELECT child.conversation_id, parent.conversation_id AS parentConversationId,
    parent.id AS parentRunId, c.title AS parentTitle FROM delegated_runs d
    JOIN runs child ON child.id=d.run_id JOIN runs parent ON parent.id=d.parent_run_id
    JOIN conversations c ON c.id=parent.conversation_id`;
  return (conversationId === undefined ? db().prepare(query).all() : db().prepare(`${query} WHERE child.conversation_id=?`).all(conversationId)) as (ConversationDelegation & { conversation_id: string })[];
}

export function getConversationDelegation(id: string): ConversationDelegation | undefined {
  const row = conversationDelegations(id)[0];
  if (!row) return undefined;
  const { conversation_id: _id, ...delegation } = row;
  return delegation;
}

export function listConversations(): (ConversationRow & { delegation?: ConversationDelegation })[] {
  const delegated = new Map(conversationDelegations().map(({ conversation_id, ...parent }) => [conversation_id, parent]));
  const handoffs = conversationHandoffBots();
  const owners = conversationHandoffOwners();
  return (db().prepare("SELECT * FROM conversations ORDER BY updated DESC, rowid DESC").all() as unknown as ConversationRow[])
    .map(conversation => ({ ...conversation, bot_id: owners.get(conversation.id) || conversation.bot_id, handoffBotIds: handoffs.get(conversation.id) ?? [], ...(delegated.has(conversation.id) ? { delegation: delegated.get(conversation.id) } : {}) }));
}

/** Older releases left the chat on the sender after transferring task ownership. */
function conversationHandoffOwners(id?: string): Map<string, string> {
  const rows = db().prepare(`SELECT c.id, t.owner_bot_id FROM conversations c
    JOIN runs r ON r.rowid=(SELECT rowid FROM runs WHERE conversation_id=c.id ORDER BY started DESC,rowid DESC LIMIT 1)
    JOIN task_attempts a ON a.run_id=r.id JOIN agent_tasks t ON t.id=a.task_id
    WHERE EXISTS (SELECT 1 FROM messages h WHERE h.conversation_id=c.id AND h.name='handoff_to_bot' AND h.role='tool' AND h.state='done'
      AND json_valid(h.content) AND json_extract(h.content,'$.approved')=1 AND json_extract(h.content,'$.handoff.to.id')=t.owner_bot_id)
    ${id ? "AND c.id=?" : ""}`).all(...(id ? [id] : [])) as { id: string; owner_bot_id: string }[];
  return new Map(rows.map(row => [row.id, row.owner_bot_id]));
}

/** Historical bot views share one task ledger and context; they never fork work. */
function conversationHandoffBots(id?: string): Map<string, string[]> {
  const rows = db().prepare(`SELECT conversation_id, json_extract(content, '$.handoff.from.id') AS bot_id FROM messages
    WHERE role='tool' AND name='handoff_to_bot' AND state='done' AND json_valid(content)
    AND json_extract(content, '$.approved')=1 ${id ? "AND conversation_id=?" : ""}`).all(...(id ? [id] : [])) as { conversation_id: string; bot_id: string }[];
  const result = new Map<string, string[]>();
  for (const row of rows) if (typeof row.bot_id === "string") result.set(row.conversation_id, [...new Set([...(result.get(row.conversation_id) ?? []), row.bot_id])]);
  return result;
}

export function createConversation(title: string, botId = "spark"): ConversationRow {
  const now = Date.now();
  const row: ConversationRow = {
    bot_id: botId,
    id: newId(),
    title,
    model: "",
    endpoint: "",
    created: now,
    updated: now,
  };
  db()
    .prepare(
      "INSERT INTO conversations (id, title, model, endpoint, created, updated, bot_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(row.id, row.title, row.model, row.endpoint, row.created, row.updated, row.bot_id);
  return row;
}

export function getConversation(id: string): ConversationRow | null {
  const row = db().prepare("SELECT * FROM conversations WHERE id = ?").get(id);
  return row ? { ...(row as unknown as ConversationRow), bot_id: conversationHandoffOwners(id).get(id) || String(row.bot_id), handoffBotIds: conversationHandoffBots(id).get(id) ?? [] } : null;
}

export function renameConversation(id: string, title: string) {
  db()
    .prepare("UPDATE conversations SET title = ?, updated = ? WHERE id = ?")
    .run(title, Date.now(), id);
}

export function touchConversation(id: string, model: string, endpoint: string) {
  db()
    .prepare("UPDATE conversations SET updated = ?, model = ?, endpoint = ? WHERE id = ?")
    .run(Date.now(), model, endpoint, id);
}

/** The chat and the worker chats its runs delegated to. `handle` is a backup being cleaned of it (lib/storage/dbBackup.ts). */
export function conversationFamily(id: string, handle: DatabaseSync = db()): string[] {
  return (handle.prepare(`WITH RECURSIVE family(id) AS (
    SELECT id FROM conversations WHERE id=?
    UNION SELECT child.conversation_id FROM family f JOIN runs parent ON parent.conversation_id=f.id
      JOIN delegated_runs d ON d.parent_run_id=parent.id JOIN runs child ON child.id=d.run_id
  ) SELECT id FROM family`).all(id) as { id: string }[]).map(row => row.id);
}

export type SqlStatement = { sql: string; params: string[] };

/**
 * What deleting a chat removes, in order, as plain statements for the caller's transaction: on the live database
 * (deleteConversationRows), or on a copy of a backup the user asked to have the chat taken out of too, which a worker
 * thread rewrites (lib/storage/dbBackup.ts, 2026-10-21). One list, so the two cannot drift. `handle` only says which tables
 * the file has; the backup's own, opened read-only, for a backup.
 *
 * The cascades (messages, attachments, the search index through its trigger, runs and everything keyed to them) need
 * foreign_keys on, which db() sets and the backup's worker sets for itself. In a backup nothing is refused - the chat
 * is already gone from the live database, which made that check - and every write lock of its runs goes: a lock whose
 * run no longer exists would be restored with the backup and never released.
 */
export function conversationRowDeletes(handle: DatabaseSync, family: readonly string[], inBackup = false): SqlStatement[] {
  const statements: SqlStatement[] = [];
  // A source that later acquired account data must not become an unrestricted
  // shared note when deleting its source would otherwise clear the FK.
  if (handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='project_knowledge'").get()) {
    for (const member of family) statements.push({ sql: `DELETE FROM project_knowledge WHERE source_conversation_id=?
      AND EXISTS (SELECT 1 FROM settings WHERE key=? AND trim(value) NOT IN ('','[]'))`, params: [member, `google.sources.${member}`] });
  }
  // Operation evidence intentionally has no cascading FK: uncertain external
  // effects must survive lost owners. Do not orphan that evidence on deletion.
  if (hasToolOperations(handle)) for (const member of family) statements.push(
    { sql: `DELETE FROM workspace_write_owners WHERE run_id IN (SELECT id FROM runs WHERE conversation_id=?${inBackup ? "" : " AND status<>'running'"})`, params: [member] },
    { sql: "DELETE FROM tool_operations WHERE run_id IN (SELECT id FROM runs WHERE conversation_id=?)", params: [member] });
  for (const member of [...family].reverse()) statements.push({ sql: "DELETE FROM conversations WHERE id = ?", params: [member] });
  return statements;
}

const hasTable = (handle: DatabaseSync, name: string) => Boolean(handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
const hasToolOperations = (handle: DatabaseSync) => hasTable(handle, "tool_operations");

/** Before this table, deleting a schedule erased the run links. Recover only exact scheduler records for the
 * first run of a still-generated chat. A title alone would hide ordinary conversations. Missing logs are fine. */
function migrateArchivedTaskChats(handle: DatabaseSync) {
  if (hasTable(handle, "archived_task_chats")) return;
  const directory = logDirectory();
  const candidates = handle.prepare("SELECT 1 FROM conversations WHERE title LIKE 'Task: %' LIMIT 1").get();
  const claims = new Map<string, string>();
  if (directory && candidates) for (const suffix of ["", ".1", ".2", ".3"]) {
    const path = join(directory, "spark-chat.log" + suffix);
    try {
      if (statSync(path).size > 32 * 1024 * 1024) continue;
      for (const line of readFileSync(path, "utf8").split("\n")) {
        if (!line.includes("task.claimed")) continue;
        try {
          const entry = JSON.parse(line);
          if (entry?.event === "task.claimed" && typeof entry.runId === "string" && typeof entry.conversationId === "string") {
            claims.set(entry.runId, entry.conversationId);
          }
        } catch { /* A partial log line proves nothing. */ }
      }
    } catch { /* This log may have rotated away. */ }
  }
  handle.exec("BEGIN IMMEDIATE");
  try {
    handle.exec("CREATE TABLE IF NOT EXISTS archived_task_chats (conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE)");
    const archive = handle.prepare("INSERT OR IGNORE INTO archived_task_chats (conversation_id) "
      + "SELECT c.id FROM conversations c JOIN runs r ON r.conversation_id=c.id WHERE r.id=? AND c.id=? AND c.title LIKE 'Task: %' "
      + "AND r.rowid=(SELECT first.rowid FROM runs first WHERE first.conversation_id=c.id ORDER BY first.rowid LIMIT 1) "
      + "AND NOT EXISTS (SELECT 1 FROM scheduled_task_runs s WHERE s.run_id=r.id)");
    for (const [run, chat] of claims) archive.run(run, chat);
    handle.exec("COMMIT");
  } catch (error) { handle.exec("ROLLBACK"); throw error; }
}

/**
 * The chats a note was merged from (agent_memory_sources). The note that the memory upkeep's model step makes of two
 * (mergeAgentMemories in lib/memory/agentMemory.ts) holds sentences of both, and its `source_conversation_id` names
 * one chat. So every chat of the two notes is on record here, with the chats they were themselves merged from, and
 * "Delete and forget" of any of them removes the note (conversationLessons). The record is by the note's id, which a
 * note keeps when it is set aside and when it returns, and it lasts as long as the note: also when the note is
 * rewritten later, by a run in another chat or by the user in Settings (putAgentMemory keeps the id and replaces
 * only the note's own source), because nothing says how much of the merged text the new text keeps. So a merged note
 * that the user rewrote is still forgotten with any of its chats, whereas a note of one chat is no chat's once the
 * user rewrote it. The notes that were set aside for a rewritten note do not return with its going (returningNotes).
 * A chat that is deleted without forgetting takes its rows along, as it clears a note's own source: what it taught
 * stays.
 *
 * A database from before the record gets it here, once, in the moment the table is made, from what its archive says
 * (archivedLineage). Not again: for a note merged since, the record is exact and the archive is not.
 */
function migrateNoteSources(handle: DatabaseSync) {
  if (hasTable(handle, "agent_memory_sources")) return;
  taskTransaction(handle, () => {
    // Asked again inside the transaction: another process may have opened the same database in between.
    if (hasTable(handle, "agent_memory_sources")) return;
    handle.exec(`CREATE TABLE agent_memory_sources (
        note_id TEXT NOT NULL, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        PRIMARY KEY (note_id, conversation_id)
      );
      CREATE INDEX agent_memory_sources_by_chat ON agent_memory_sources(conversation_id);`);
    const add = handle.prepare("INSERT OR IGNORE INTO agent_memory_sources(note_id, conversation_id) SELECT ?, id FROM conversations WHERE id=?");
    for (const [note, chats] of archivedLineage(handle)) for (const chat of chats) add.run(note, chat);
  });
}

/**
 * When the note that stands for a set-aside note `a` (its kept_id) was last written, wherever that note is now: in
 * memory, or set aside itself. For a query over `agent_memory_archive a`; NULL when that note no longer exists.
 */
const KEPT_NOTE_UPDATED = `COALESCE((SELECT updated FROM agent_memories WHERE id=a.kept_id),
  (SELECT updated FROM agent_memory_archive WHERE id=a.kept_id))`;

/**
 * What the archive alone says a note was merged from, for data written before the record existed: a database that is
 * being upgraded, and a backup made before. A note set aside with the reason "merged" names the note that stands for
 * it (kept_id). Where the merge made a new note, that note holds its sentences and was written in the moment the other
 * was set aside. Where one of the two already said everything, it was kept as it was: it is older than that moment and
 * holds no text of the other. A note changed since that moment could be either, and is taken for a merged one: in
 * doubt, forgetting the chat removes it. What the archive cannot say is the chat of a note that is no longer in it,
 * because it was restored, deleted there, or forgotten with its chat.
 */
function archivedLineage(handle: DatabaseSync): Map<string, Set<string>> {
  const lineage = new Map<string, Set<string>>();
  if (!hasTable(handle, "agent_memory_archive")) return lineage;
  const rows = handle.prepare(`SELECT a.id, a.kept_id, a.source_conversation_id AS chat FROM agent_memory_archive a WHERE a.reason='merged'
    AND a.archived <= ${KEPT_NOTE_UPDATED}`).all() as { id: string; kept_id: string; chat: string | null }[];
  const setAsideFor = new Map<string, typeof rows>();
  for (const row of rows) setAsideFor.set(row.kept_id, [...setAsideFor.get(row.kept_id) ?? [], row]);
  // A note's chats are those of the notes set aside for it, and theirs in turn: a merged note can be merged again.
  const chatsOf = (id: string, above: readonly string[]): Set<string> => {
    const known = lineage.get(id), chats = new Set<string>();
    if (known || above.includes(id)) return known ?? chats;
    for (const row of setAsideFor.get(id) ?? []) {
      if (row.chat) chats.add(row.chat);
      for (const chat of chatsOf(row.id, [...above, id])) chats.add(chat);
    }
    if (setAsideFor.has(id)) lineage.set(id, chats);
    return chats;
  };
  for (const id of setAsideFor.keys()) chatsOf(id, []);
  return lineage;
}

/** The notes that were merged from any of these chats: as the record says, or in a file from before it, as its archive says. */
function mergedFrom(handle: DatabaseSync, conversationIds: readonly string[]): string[] {
  if (hasTable(handle, "agent_memory_sources")) {
    return (handle.prepare(`SELECT DISTINCT note_id FROM agent_memory_sources WHERE conversation_id IN (${conversationIds.map(() => "?").join(",")})`)
      .all(...conversationIds) as { note_id: string }[]).map(row => row.note_id);
  }
  const chats = new Set(conversationIds);
  return [...archivedLineage(handle)].filter(([, from]) => [...from].some(chat => chats.has(chat))).map(([note]) => note);
}

/**
 * Puts on record that the new note `id` was merged from these notes: every chat one of them came from, or was itself
 * merged from, is a chat the new note came from. Inside the caller's transaction.
 */
export function recordMergedNote(handle: DatabaseSync, id: string, from: readonly { id: string; source_conversation_id: string | null }[]) {
  const own = handle.prepare("INSERT OR IGNORE INTO agent_memory_sources(note_id, conversation_id) SELECT ?, id FROM conversations WHERE id=?");
  const earlier = handle.prepare(`INSERT OR IGNORE INTO agent_memory_sources(note_id, conversation_id)
    SELECT ?, conversation_id FROM agent_memory_sources WHERE note_id=?`);
  for (const note of from) {
    if (note.source_conversation_id) own.run(id, note.source_conversation_id);
    earlier.run(id, note.id);
  }
}
/** A note that is deleted for good takes its record along. */
export function forgetNoteSources(handle: DatabaseSync, id: string) {
  handle.prepare("DELETE FROM agent_memory_sources WHERE note_id=?").run(id);
}
/**
 * The notes on record as merged from chats. Such a note is no single run's lesson, although its source names a message
 * of one of them: a run's journal does not list it (recordAgentJournal in lib/memory/agentMemory.ts).
 */
export function mergedNotes(handle: DatabaseSync): Set<string> {
  return new Set((handle.prepare("SELECT DISTINCT note_id FROM agent_memory_sources").all() as { note_id: string }[]).map(row => row.note_id));
}

/** One thing a chat taught, as the delete dialog names it: whose it is and its key or title. */
export type ConversationLesson = { id: string; bot_id: string; key: string };
/**
 * What chats taught: notes in memory, notes the upkeep set aside, learned procedures, and copies in project knowledge.
 * `back`: the notes that return to memory when those are forgotten (returningNotes).
 */
export type ConversationLessons = { notes: ConversationLesson[]; aside: ConversationLesson[]; procedures: ConversationLesson[]; shared: ConversationLesson[];
  back: ConversationLesson[] };

/**
 * What these chats taught, found by the chat each thing came from. The link is `ON DELETE SET NULL` in memory, so it is
 * gone the moment the chat is: this is read before the chat is deleted, for the count the delete dialog shows
 * (conversationMemories in lib/memory/agentMemory.ts) and for what "Delete and forget" removes (lessonForgets).
 *
 * A note is a chat's when it was written in it or merged from a note of it (mergedFrom), in memory or set aside: a
 * merged note holds sentences of every chat it was merged from. A copy in project knowledge is the chat's when it was
 * made in it or copied from one of those notes. `handle` is the live database, or a backup being cleaned of the chats
 * (lib/storage/dbBackup.ts), which may be older than a table; a backup from before notes had a bot (1.0.2) holds Spark's.
 */
export function conversationLessons(handle: DatabaseSync, conversationIds: readonly string[]): ConversationLessons {
  const lessons: ConversationLessons = { notes: [], aside: [], procedures: [], shared: [], back: [] };
  if (!conversationIds.length) return lessons;
  const chats = conversationIds.map(() => "?").join(","), merged = JSON.stringify(mergedFrom(handle, conversationIds));
  const read = (sql: string, ...params: string[]) => (handle.prepare(sql).all(...params) as ConversationLesson[])
    .map(row => ({ id: row.id, bot_id: row.bot_id, key: row.key }));
  if (hasTable(handle, "agent_memories")) {
    lessons.notes = read(`SELECT * FROM agent_memories WHERE source_conversation_id IN (${chats}) OR id IN (SELECT value FROM json_each(?))
      ORDER BY updated DESC`, ...conversationIds, merged).map(note => ({ ...note, bot_id: note.bot_id ?? "spark" }));
  }
  if (hasTable(handle, "agent_memory_archive")) {
    lessons.aside = read(`SELECT id, bot_id, key FROM agent_memory_archive WHERE source_conversation_id IN (${chats})
      OR id IN (SELECT value FROM json_each(?)) ORDER BY archived DESC`, ...conversationIds, merged);
  }
  if (hasTable(handle, "agent_procedures")) {
    lessons.procedures = read(`SELECT DISTINCT p.id,p.bot_id,json_extract(v.body,'$.title') AS key FROM agent_procedures p
      JOIN agent_procedure_versions v ON v.procedure_id=p.id JOIN runs r ON r.id=v.source_run_id WHERE r.conversation_id IN (${chats})`, ...conversationIds);
  }
  if (hasTable(handle, "project_knowledge")) {
    lessons.shared = read(`SELECT id,source_bot_id AS bot_id,title AS key FROM project_knowledge WHERE source_conversation_id IN (${chats})
      OR source_note_id IN (SELECT value FROM json_each(?)) ORDER BY updated DESC`, ...conversationIds, JSON.stringify(lessons.notes.map(note => note.id)));
  }
  lessons.back = returningNotes(handle, lessons);
  return lessons;
}

/**
 * The notes that return to memory when these lessons are forgotten. A note with the reason "merged" was set aside
 * because another note stood for it. When that note goes with a chat, what the other chats taught is not lost with
 * it: their own notes, which hold no text of the forgotten chat, come back where Restore would put them
 * (archivedNoteReturns), the newest first, and stay set aside otherwise. Only for a note that was in use, in memory
 * itself or through the note it was merged into: one that was set aside as unused or contradicted stood for nothing.
 *
 * And only while the note that stood for it is as it was in the moment the other was set aside, on every step of
 * that way. A note written again since (putAgentMemory: by the user in Settings or by a run's memory tool) may have
 * corrected what the notes behind it say, and nothing keeps what it said before. Brought back by themselves they
 * would put the corrected sentence into the bot's memory again without a word, so they stay set aside, where Restore
 * is the user's to press. Whoever wrote it again: an earlier change cannot be told from the last one.
 */
function returningNotes(handle: DatabaseSync, lessons: Pick<ConversationLessons, "notes" | "aside">): ConversationLesson[] {
  if ((!lessons.notes.length && !lessons.aside.length) || !hasTable(handle, "agent_memory_archive")) return [];
  const inMemory = new Set(lessons.notes.map(note => note.id)), setAside = new Set(lessons.aside.map(note => note.id));
  const gone = JSON.stringify([...inMemory, ...setAside]);
  // unchanged: the note that stands for this one was not written again after this one was set aside for it. A note the
  // merge made was written in that moment, and a note kept as it was is older.
  type SetAsideNote = ConversationLesson & { kept_id: string; unchanged: number | null };
  const rows = handle.prepare(`SELECT a.id, a.bot_id, a.key, a.kept_id, a.archived >= ${KEPT_NOTE_UPDATED} AS unchanged FROM agent_memory_archive a
    WHERE a.reason='merged' AND (a.id IN (SELECT value FROM json_each(?)) OR a.kept_id IN (SELECT value FROM json_each(?)))
    ORDER BY a.updated DESC, a.id`).all(gone, gone) as SetAsideNote[];
  const forgotten = new Map(rows.filter(row => setAside.has(row.id)).map(row => [row.id, row]));
  // Whether the note this one was set aside for still stood for it: unchanged, and in memory or itself stood for.
  const stoodFor = (row: SetAsideNote, above: readonly string[] = []): boolean => Boolean(row.unchanged) && (inMemory.has(row.kept_id)
    || (forgotten.has(row.kept_id) && !above.includes(row.kept_id) && stoodFor(forgotten.get(row.kept_id)!, [...above, row.kept_id])));
  return rows.filter(row => !setAside.has(row.id) && stoodFor(row)).map(row => ({ id: row.id, bot_id: row.bot_id, key: row.key }));
}

/**
 * Forgetting exactly those, as plain statements for the caller's transaction: on the live database, or on the copy of
 * a backup that a worker thread rewrites (lib/storage/dbBackup.ts). One list, so that deleting a chat, the memory
 * module's own forgetting and the cleaning of a backup cannot drift apart. `handle` says whether the file has the
 * record of merged notes: the record of a note that goes is removed with it.
 */
export function lessonForgets(handle: DatabaseSync, lessons: ConversationLessons): SqlStatement[] {
  const remove = (table: string, rows: readonly ConversationLesson[], column = "id"): SqlStatement[] => rows.length
    ? [{ sql: `DELETE FROM ${table} WHERE ${column} IN (SELECT value FROM json_each(?))`, params: [JSON.stringify(rows.map(row => row.id))] }] : [];
  return [...remove("project_knowledge", lessons.shared), ...remove("agent_memories", lessons.notes), ...remove("agent_memory_archive", lessons.aside),
    ...remove("agent_procedures", lessons.procedures),
    ...(hasTable(handle, "agent_memory_sources") ? remove("agent_memory_sources", [...lessons.notes, ...lessons.aside], "note_id") : []),
    ...lessons.back.flatMap(note => archivedNoteReturns(note.id))];
}
/** How many things are forgotten. A procedure is one, however many of its versions the chats wrote. */
export const lessonCount = (lessons: ConversationLessons): number =>
  lessons.notes.length + lessons.aside.length + new Set(lessons.procedures.map(row => row.id)).size + lessons.shared.length;

/** The most notes a bot keeps in one scope: for one workspace, or for all chats (lib/memory/agentMemory.ts). */
export const MEMORY_SCOPE_NOTES = 100;

/**
 * A note that was set aside goes back into memory as it was (restoreAgentMemory in lib/memory/agentMemory.ts), as plain
 * statements for the caller's transaction. Nothing is overwritten and no scope is overfilled: while a note of its key
 * exists or its scope is full, neither statement changes anything and the note stays set aside. A source that is gone
 * since is no source: the columns reference rows that must exist.
 */
export function archivedNoteReturns(id: string): SqlStatement[] {
  return [
    { sql: `INSERT INTO agent_memories(id,bot_id,scope,key,value,author,source_conversation_id,source_message_id,created,updated)
      SELECT a.id,a.bot_id,a.scope,a.key,a.value,a.author,c.id,m.id,a.created,a.updated FROM agent_memory_archive a
      LEFT JOIN conversations c ON c.id=a.source_conversation_id LEFT JOIN messages m ON m.id=a.source_message_id AND c.id IS NOT NULL
      WHERE a.id=? AND NOT EXISTS (SELECT 1 FROM agent_memories n WHERE n.bot_id=a.bot_id AND n.scope=a.scope AND n.key=a.key)
        AND (SELECT count(*) FROM agent_memories n WHERE n.bot_id=a.bot_id AND n.scope=a.scope) < ${MEMORY_SCOPE_NOTES}`, params: [id] },
    { sql: "DELETE FROM agent_memory_archive WHERE id=? AND EXISTS (SELECT 1 FROM agent_memories n WHERE n.id=agent_memory_archive.id)", params: [id] },
  ];
}

/** Deletes a chat family from the live database, inside the caller's transaction, refusing evidence still unresolved. */
export class ConversationDeletionBlocked extends Error {
  constructor() { super("Review and resolve the operation with an unknown outcome before deleting this conversation."); this.name = "ConversationDeletionBlocked"; }
}
/** outcomes: what the runs of the chats about to go came to, as counts (keepTeamOutcomes). Called inside the deletion, with
 * the chat and its worker chats; left out, or with forgetMemories, nothing of the chat is kept. */
type DeleteConversationOptions = { forgetMemories?: boolean; removeBackups?: boolean; outcomes?: (family: readonly string[]) => ArchivedOutcomeRow[] };

/**
 * One run of a deleted chat as the team outcome report counts it (archivableOutcomes in lib/review/jevOutcomeEvaluation.ts):
 * its bot, connection and model, the role and kind of task, how it ended, when, and its requests and tokens. No ID of the
 * chat, the task or the run, no title and no text of the work, so a row cannot be led back to what was said.
 * met: what the run met on its way, as the JSON keptDifficulties there writes (names from the app's code and counts), or
 * null where that was not read.
 * task: which of the deletion's tasks the run belonged to, counted from 0; the archive gives each a number of its own.
 */
export type ArchivedOutcomeRow = { task: number; role: string; kind: string; botId: string; botName: string; endpoint: string; model: string; status: string;
  started: number; ended: number | null; verification: string | null; verified: boolean | null; batchVerified: boolean | null; filesWritten: number;
  scheduled: boolean; requests: number; inputTokens: number | null; outputTokens: number | null; completeUsage: number; reportedUsage: number;
  failedRequests: number; met?: string | null };
/** The most runs the archive keeps; the oldest go first. */
export const TEAM_OUTCOME_ARCHIVE_RUNS = 20000;

function archiveTeamOutcomes(handle: DatabaseSync, rows: readonly ArchivedOutcomeRow[]) {
  if (!rows.length) return;
  const base = (handle.prepare("SELECT COALESCE(MAX(task),0) AS n FROM team_outcome_archive").get() as { n: number }).n + 1, now = Date.now();
  const insert = handle.prepare(`INSERT INTO team_outcome_archive (archived,task,role,kind,bot_id,bot_name,endpoint,model,status,started,ended,verification,
    verified,batch_verified,files_written,scheduled,requests,input_tokens,output_tokens,complete_usage,reported_usage,failed_requests,met)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const flag = (value: boolean | null) => value === null ? null : Number(value);
  for (const row of rows) {
    insert.run(now, base + row.task, row.role, row.kind, row.botId, row.botName, row.endpoint, row.model, row.status, row.started, row.ended, row.verification,
      flag(row.verified), flag(row.batchVerified), row.filesWritten, Number(row.scheduled), row.requests, row.inputTokens, row.outputTokens, row.completeUsage,
      row.reportedUsage, row.failedRequests, row.met ?? null);
  }
  handle.prepare("DELETE FROM team_outcome_archive WHERE id <= (SELECT MAX(id) FROM team_outcome_archive) - ?").run(TEAM_OUTCOME_ARCHIVE_RUNS);
}
/**
 * One saved state of a bot's profile (lib/team/bots.ts writeBotProfiles): who changed it, when, and the profile as it
 * was after the change, without its avatar picture. The picture is kept once for all the versions that show it
 * (bot_profile_images, by its hash), since a picture changes far less often than a model or a list of teammates.
 */
export type BotVersionRow = { id: number; bot_id: string; saved: number; author: string; run_id: string | null; change: string; note: string;
  profile: string; image: string | null };
/** The most versions kept of one bot; the oldest go first. */
export const BOT_VERSIONS_KEPT = 50;
export function addBotVersion(row: Omit<BotVersionRow, "id" | "image">, picture?: { hash: string; image: string }) {
  const handle = db();
  if (picture) handle.prepare("INSERT OR IGNORE INTO bot_profile_images (hash, image) VALUES (?, ?)").run(picture.hash, picture.image);
  handle.prepare("INSERT INTO bot_profile_versions (bot_id, saved, author, run_id, change, note, profile, image) VALUES (?,?,?,?,?,?,?,?)")
    .run(row.bot_id, row.saved, row.author, row.run_id, row.change, row.note, row.profile, picture?.hash ?? null);
  handle.prepare(`DELETE FROM bot_profile_versions WHERE bot_id = ? AND id NOT IN
    (SELECT id FROM bot_profile_versions WHERE bot_id = ? ORDER BY id DESC LIMIT ?)`).run(row.bot_id, row.bot_id, BOT_VERSIONS_KEPT);
  handle.prepare("DELETE FROM bot_profile_images WHERE hash NOT IN (SELECT image FROM bot_profile_versions WHERE image IS NOT NULL)").run();
}
/** The kept versions of a bot, the newest first. */
export function botVersions(botId: string): BotVersionRow[] {
  return db().prepare("SELECT * FROM bot_profile_versions WHERE bot_id = ? ORDER BY id DESC").all(botId) as BotVersionRow[];
}
/** One version with its picture, or null when it is no longer kept. */
export function botVersion(id: number): (BotVersionRow & { picture: string | null }) | null {
  return (db().prepare(`SELECT v.*, i.image AS picture FROM bot_profile_versions v LEFT JOIN bot_profile_images i ON i.hash = v.image
    WHERE v.id = ?`).get(id) as (BotVersionRow & { picture: string | null }) | undefined) ?? null;
}

/** Deletes every kept outcome count; returns how many runs there were. */
export function clearTeamOutcomeArchive(): number {
  return Number(db().prepare("DELETE FROM team_outcome_archive").run().changes);
}

function deleteConversationRows(handle: DatabaseSync, family: readonly string[], options: DeleteConversationOptions) {
  const pending = hasToolOperations(handle) ? family.flatMap(member => (handle.prepare("SELECT o.id FROM tool_operations o JOIN runs r ON r.id=o.run_id WHERE r.conversation_id=? AND o.state IN ('executing','outcome_unknown')").all(member) as { id: string }[]).map(row => row.id)) : [];
  if (pending.length) throw new ConversationDeletionBlocked();
  const forgottenBots = new Set<string>(); let forgotten = 0;
  // Source links become NULL when the chat is deleted. Forget inside this same
  // transaction, after validation, and export memory files only after commit.
  if (options.forgetMemories) {
    const lessons = conversationLessons(handle, family);
    // The bots whose notes in use go, or get a note back: their memory files are written again.
    for (const note of [...lessons.notes, ...lessons.back]) forgottenBots.add(note.bot_id);
    for (const { sql, params } of lessonForgets(handle, lessons)) handle.prepare(sql).run(...params);
    forgotten = lessonCount(lessons);
  }
  for (const { sql, params } of conversationRowDeletes(handle, family)) handle.prepare(sql).run(...params);
  return { forgotten, forgottenBots: [...forgottenBots] };
}

export function deleteConversation(id: string, options: DeleteConversationOptions = {}) {
  const handle = db();
  const result = taskTransaction(handle, () => {
    const family = conversationFamily(id), journals = deletionJournals(handle, family);
    if (!family.length) {
      const prior = handle.prepare("SELECT id,payload FROM deletion_outbox WHERE root_id=? ORDER BY created DESC LIMIT 1").get(id) as { id: string; payload: string } | undefined;
      return { forgotten: 0, forgottenBots: [] as string[], cleanupId: prior?.id ?? null, deletedConversationIds: prior ? JSON.parse(prior.payload).conversationIds as string[] : [] };
    }
    if (family.some(member => handle.prepare("SELECT 1 FROM runs WHERE conversation_id=? AND status='running'").get(member))) throw new Error("Stop the running agent and its workers before deleting this conversation.");
    // How the chat's runs went, as counts, before they go. Never a reason not to delete: the chat goes either way.
    if (options.outcomes && !options.forgetMemories) {
      try { archiveTeamOutcomes(handle, options.outcomes(family)); } catch { /* Nothing is kept of this chat. */ }
    }
    const deleted = deleteConversationRows(handle, family, options);
    const cleanupId = enqueueDeletionProjection(handle, id, { conversationIds: family, journals, forgottenBots: deleted.forgottenBots,
      backups: Boolean(options.removeBackups && dbPath() !== ":memory:") }, Boolean(options.forgetMemories));
    return { ...deleted, cleanupId, deletedConversationIds: family };
  });
  // secure_delete zeroes the freed pages in new WAL frames, but the frames that wrote the messages stayed in the -wal
  // file, and the old pages in the database file, until a checkpoint, which an app left open for days rarely reached
  // (review of 2026-10-21). Best effort: a reader holding an older snapshot only delays it to the next one or to quit.
  try { db().exec("PRAGMA wal_checkpoint(TRUNCATE)"); } catch { /* The delete itself is committed. */ }
  return result;
}

// --- messages ---------------------------------------------------------------

export function listMessages(conversationId: string): MessageRow[] {
  return db()
    .prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY rowid")
    .all(conversationId) as unknown as MessageRow[];
}

export function addMessage(
  conversationId: string,
  role: MessageRow["role"],
  content: string,
  extra: { toolCalls?: string; toolCallId?: string; name?: string; detail?: string; runId?: string; reasoning?: string; state?: string; botSnapshot?: string } = {},
): MessageRow {
  const row: MessageRow = {
    bot_snapshot: extra.botSnapshot ?? "",
    id: newId(),
    conversation_id: conversationId,
    role,
    content,
    created: Date.now(),
    tool_calls: extra.toolCalls ?? "",
    tool_call_id: extra.toolCallId ?? "",
    name: extra.name ?? "",
    detail: extra.detail ?? "",
    run_id: extra.runId ?? "",
    reasoning: extra.reasoning ?? "",
    state: extra.state ?? "done",
    runtime_note: "",
  };
  db()
    .prepare(
      `INSERT INTO messages (id, conversation_id, role, content, created, tool_calls, tool_call_id, name, detail, run_id, reasoning, state, bot_snapshot)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.id,
      row.conversation_id,
      row.role,
      row.content,
      row.created,
      row.tool_calls,
      row.tool_call_id,
      row.name,
      row.detail,
      row.run_id,
      row.reasoning,
      row.state,
      row.bot_snapshot,
    );
  return row;
}

// --- observations -----------------------------------------------------------

/**
 * The conversation's provider request counter, bumped once per request. It
 * dates observations (first_request) and the compaction step that packed
 * them (packed_at), and names a request in logs.
 */
export function nextRequestIndex(conversationId: string): number {
  db()
    .prepare("UPDATE conversations SET requests = requests + 1 WHERE id = ?")
    .run(conversationId);
  const row = db()
    .prepare("SELECT requests FROM conversations WHERE id = ?")
    .get(conversationId) as unknown as { requests?: number } | undefined;
  return row?.requests ?? 0;
}

export function currentRequestIndex(conversationId: string): number {
  const row = db()
    .prepare("SELECT requests FROM conversations WHERE id = ?")
    .get(conversationId) as unknown as { requests?: number } | undefined;
  return row?.requests ?? 0;
}

export function addObservation(row: Omit<ObservationRow, "created" | "summary" | "packed_at">) {
  db()
    .prepare(
      `INSERT INTO observations (handle, conversation_id, tool, bytes, content, first_request, created)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(row.handle, row.conversation_id, row.tool, row.bytes, row.content, row.first_request, Date.now());
}

export function getObservation(handle: string): ObservationRow | null {
  const row = db().prepare("SELECT * FROM observations WHERE handle = ?").get(handle);
  return (row as unknown as ObservationRow) ?? null;
}

export function listObservations(conversationId: string): ObservationRow[] {
  return db()
    .prepare("SELECT * FROM observations WHERE conversation_id = ?")
    .all(conversationId) as unknown as ObservationRow[];
}

// --- attachments ------------------------------------------------------------

export function addAttachment(
  messageId: string,
  attachment: Omit<AttachmentRow, "id" | "message_id" | "workspace_path" | "save_error"> & Partial<Pick<AttachmentRow, "workspace_path" | "save_error">>,
) {
  const id = newId();
  db()
    .prepare(
      "INSERT INTO attachments (id, message_id, name, mime, kind, text, data, workspace_path, save_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      id,
      messageId,
      attachment.name,
      attachment.mime,
      attachment.kind,
      attachment.text,
      attachment.data,
      attachment.workspace_path ?? "",
      attachment.save_error ?? "",
    );
  return id;
}

export function updateAttachmentFile(id: string, result: { path?: string; error?: string }) {
  db().prepare("UPDATE attachments SET workspace_path=?,save_error=? WHERE id=?").run(result.path ?? "", result.error ?? "", id);
}

export function listAttachments(messageIds: string[]): AttachmentRow[] {
  if (!messageIds.length) return [];
  const holes = messageIds.map(() => "?").join(", ");
  return db()
    .prepare(`SELECT * FROM attachments WHERE message_id IN (${holes})`)
    .all(...messageIds) as unknown as AttachmentRow[];
}

/** Review coverage needs image counts, not the potentially large or sensitive pixels. */
export function imageAttachmentCounts(messageIds: string[]): { message_id: string; count: number }[] {
  if (!messageIds.length) return [];
  const holes = messageIds.map(() => "?").join(", ");
  return db().prepare(`SELECT message_id, count(*) AS count FROM attachments WHERE kind = 'image' AND message_id IN (${holes}) GROUP BY message_id`)
    .all(...messageIds) as unknown as { message_id: string; count: number }[];
}

export function updateMessage(id: string, content: string, reasoning = "", toolCalls = "", state = "done", detail?: string) {
  // `detail` is only written when the caller has something to say about the row - today, why a round was withdrawn,
  // so a reopened chat can give the same reason the reader saw live instead of a generic one.
  if (detail === undefined) {
    db().prepare("UPDATE messages SET content = ?, reasoning = ?, tool_calls = ?, state = ? WHERE id = ?")
      .run(content, reasoning, toolCalls, state, id);
    return;
  }
  db().prepare("UPDATE messages SET content = ?, reasoning = ?, tool_calls = ?, state = ?, detail = ? WHERE id = ?")
    .run(content, reasoning, toolCalls, state, detail, id);
}

/** Close unfinished call groups after a crash; never replay an uncertain action. */
export function repairInterruptedCalls(conversationId: string) {
  const rows = listMessages(conversationId);
  const answered = new Set(rows.filter(row => row.role === "tool").map(row => row.tool_call_id));
  for (const row of rows) {
    if (row.role !== "assistant" || !row.tool_calls) continue;
    for (const call of JSON.parse(row.tool_calls) as { id: string; function: { name: string } }[]) {
      if (answered.has(call.id)) continue;
      const detail = "Interrupted. The action may have taken effect; inspect the workspace before retrying.";
      addMessage(conversationId, "tool", JSON.stringify({ error: detail, interrupted: true }), {
        toolCallId: call.id, name: call.function.name, runId: row.run_id, detail, state: "stopped",
      });
    }
  }
  db().prepare("UPDATE messages SET state = 'stopped' WHERE conversation_id = ? AND state = 'active'").run(conversationId);
}

export function insertRun(run: AgentRun) {
  const owner = currentProcessOwner();
  db().prepare(`INSERT INTO runs (id, conversation_id, status, workspace, endpoint, model, started, owner_pid, owner_instance, owner_started)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(run.id, run.conversation_id, run.status, run.workspace, run.endpoint, run.model, run.started, owner.pid, owner.instance, owner.started);
}

// The run context block is prompt text for the model; runs sent to the UI and receipts leave it out.
const withoutBlock = (row: (AgentRun & { context_block?: string }) | undefined): AgentRun | undefined => {
  if (!row) return undefined;
  const { context_block: _block, ...run } = row;
  return run;
};

export function getRun(id: string): AgentRun | null {
  return withoutBlock(db().prepare("SELECT * FROM runs WHERE id = ?").get(id) as AgentRun | undefined) ?? null;
}

/** The working folders of the latest runs, the most recent first, as the runs recorded them. */
export function recentRunWorkspaces(limit: number): string[] {
  return (db().prepare("SELECT workspace, max(started) AS latest FROM runs GROUP BY workspace ORDER BY latest DESC LIMIT ?")
    .all(limit) as { workspace: string }[]).map(row => row.workspace);
}

/** Whether any run is working right now, for an action that must not replace the file one is writing into. */
export function hasRunningRun(): boolean {
  return Boolean(db().prepare("SELECT 1 FROM runs WHERE status = 'running' LIMIT 1").get());
}

export function listRuns(conversationId: string): AgentRun[] {
  return (db().prepare("SELECT * FROM runs WHERE conversation_id = ? ORDER BY rowid").all(conversationId) as AgentRun[]).map(row => withoutBlock(row)!);
}

/** A run that ended with the app: its task, and when it last showed life (`ended` of one that died is the next start). */
export type RunEndedWithApp = Pick<AgentRun, "id" | "conversation_id" | "endpoint" | "status"> & { task_id: string | null; last: number };
/**
 * The newest run of each chat that the app's own end ended, the latest first: it was closed (`stopped` for `closing`)
 * or it died (`interrupted`). Not a teammate's run, which its owner's run continues, and not a scheduled task's, which
 * has a setting of its own (continuation in lib/team/scheduledTasks.ts). For lib/agent/restartContinuations.ts.
 */
export function runsEndedWithApp(closing: string, runId?: string): RunEndedWithApp[] {
  return db().prepare(`SELECT r.id,r.conversation_id,r.endpoint,r.status,t.task_id,
      CASE WHEN r.status='stopped' THEN coalesce(r.ended,r.started) ELSE coalesce(a.last_signal,r.started) END AS last
    FROM runs r LEFT JOIN task_attempts t ON t.run_id=r.id LEFT JOIN run_activity a ON a.run_id=r.id
    WHERE (r.status='interrupted' OR (r.status='stopped' AND r.cancel_reason=?)) ${runId ? "AND r.id=?" : ""}
      AND t.parent_run_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM delegated_runs d WHERE d.run_id=r.id)
      AND NOT EXISTS (SELECT 1 FROM scheduled_task_runs s WHERE s.run_id=r.id)
      AND NOT EXISTS (SELECT 1 FROM runs n WHERE n.conversation_id=r.conversation_id AND n.rowid>r.rowid)
    ORDER BY last DESC`).all(...(runId ? [closing, runId] : [closing])) as RunEndedWithApp[];
}

/**
 * The other delegated runs of the task that `runId` works on, oldest first: the teammates a team board shows to it
 * (lib/team/teamBoard.ts). A task is its owner's attempts and every worker below them (task_attempts), so a worker of
 * an earlier attempt is one of them. Only delegated runs are returned, never an owner's attempt: its chat is the user's.
 */
export type TaskWorkerRun = { id: string; conversation_id: string; status: RunStatus; bot_snapshot: string; title: string };
export function taskWorkerRuns(runId: string): TaskWorkerRun[] {
  return db().prepare(`SELECT r.id, r.conversation_id, r.status, r.bot_snapshot, d.title
    FROM task_attempts mine JOIN task_attempts other ON other.task_id = mine.task_id AND other.run_id <> mine.run_id
    JOIN delegated_runs d ON d.run_id = other.run_id JOIN runs r ON r.id = other.run_id
    WHERE mine.run_id = ? ORDER BY r.started, r.rowid`).all(runId) as TaskWorkerRun[];
}

/**
 * How the delegated runs that ended at or after `since` ended, counted by bot, model and status: what an owner's team
 * card states about its teammates (lib/team/teamCard.ts). The runs of the chats that exist and, of deleted chats, the
 * counts the app kept (team_outcome_archive). A delegated run is one with a parent, as in the team outcome report
 * (teamRunRows in lib/review/jevOutcomeEvaluation.ts); a run still going is not counted.
 */
export type DelegatedEnding = { botId: string; model: string; status: string; runs: number };
export function delegatedRunEndings(since: number): DelegatedEnding[] {
  return db().prepare(`SELECT botId, model, status, count(*) AS runs FROM (
      SELECT CASE WHEN json_valid(r.bot_snapshot) THEN json_extract(r.bot_snapshot,'$.id') END AS botId, r.model AS model, r.status AS status
        FROM runs r JOIN task_attempts a ON a.run_id = r.id WHERE a.parent_run_id IS NOT NULL AND r.ended >= ?
      UNION ALL
      SELECT bot_id, model, status FROM team_outcome_archive WHERE role <> 'owner' AND ended >= ?)
    WHERE botId IS NOT NULL AND botId <> '' GROUP BY botId, model, status ORDER BY botId, model, status`).all(since, since) as DelegatedEnding[];
}

/**
 * A run's rows as the team board reads them: its calls, which of them finished, its saved plan and its responses. The
 * text of every other tool result is left in the database: a page or a file a teammate read is not what the board shows.
 */
export type TaskWorkerRow = Pick<MessageRow, "run_id" | "role" | "content" | "tool_calls" | "tool_call_id" | "name" | "state">;
export function taskWorkerRows(runId: string): TaskWorkerRow[] {
  return db().prepare(`SELECT run_id, role, CASE WHEN role = 'tool' AND name <> 'update_plan' THEN '' ELSE content END AS content,
    tool_calls, tool_call_id, name, state FROM messages WHERE run_id = ? ORDER BY rowid`).all(runId) as TaskWorkerRow[];
}

/** Stored once per run, before its first model request; later requests and runs render the same bytes. */
export function saveRunContextBlock(runId: string, block: string) {
  db().prepare("UPDATE runs SET context_block = ? WHERE id = ?").run(block, runId);
}

export function runContextBlocks(conversationId: string): Map<string, string> {
  const rows = db().prepare("SELECT id, context_block FROM runs WHERE conversation_id = ? AND context_block <> '' ORDER BY rowid").all(conversationId) as { id: string; context_block: string }[];
  return new Map(rows.map(row => [row.id, row.context_block]));
}

/** Notes are only added: a second note for the same row follows the first, so what was already sent stays a prefix. */
export function appendRuntimeNote(messageId: string, note: string) {
  db().prepare("UPDATE messages SET runtime_note = CASE WHEN runtime_note = '' THEN ? ELSE runtime_note || char(10) || char(10) || ? END WHERE id = ?")
    .run(note, note, messageId);
}

/** Takes back notes of a request that is prepared again before it is sent (the model never read them): `note` is the
 * row's note before that request. */
export function restoreRuntimeNote(messageId: string, note: string) {
  db().prepare("UPDATE messages SET runtime_note = ? WHERE id = ?").run(note, messageId);
}

/**
 * A guard of the run loop acted on a run: the one place that says so. The log gets the guard's own facts (`fields`), and
 * the run keeps how often each guard acted (run_guards: names and counts, no text), which the experience book counts by
 * bot and model (experienceRows in lib/review/jevOutcomeEvaluation.ts). variant: which case of a guard that has several,
 * the kind of a cut-off response or the cause of a recovered or unusable one. A count that cannot be kept ends no run.
 */
export function guardFired(runId: string | undefined, guard: string, fields: Record<string, unknown> = {}, level: LogLevel = "info", variant = ""): void {
  log(level, "run.guard", { runId, guard, ...fields });
  if (!runId) return;
  try {
    db().prepare("INSERT INTO run_guards (run_id,guard,variant,hits) VALUES (?,?,?,1) ON CONFLICT(run_id,guard,variant) DO UPDATE SET hits=hits+1")
      .run(runId, guard, variant);
  } catch { /* The log line above still says it. */ }
}
/** How often each guard acted on a run, as guardFired kept it. */
export type RunGuardCount = { guard: string; variant: string; hits: number };
export function runGuards(runId: string): RunGuardCount[] {
  return db().prepare("SELECT guard,variant,hits FROM run_guards WHERE run_id=? ORDER BY guard,variant").all(runId) as RunGuardCount[];
}

/** The newest run of a scheduled task that delivered an answer: one that completed or ended for review. */
export type DeliveredTaskRun = { id: string; conversation_id: string; started: number; ended: number | null };
export function lastDeliveredTaskRun(taskId: string): DeliveredTaskRun | undefined {
  return db().prepare(`SELECT r.id, r.conversation_id, r.started, r.ended FROM scheduled_task_runs t JOIN runs r ON r.id=t.run_id
    WHERE t.task_id=? AND r.status IN ('completed','needs_review') ORDER BY r.started DESC, r.rowid DESC LIMIT 1`)
    .get(taskId) as DeliveredTaskRun | undefined;
}
/**
 * The repeating task that keeps to this chat and has a run working in it now: the one whose bot may tell the user that
 * its goal is reached (report_goal_reached in lib/tools/tools.ts). Undefined for every other chat and between runs.
 */
export function standingTaskAt(conversationId: string): { id: string; name: string } | undefined {
  return db().prepare(`SELECT t.id, t.name FROM scheduled_tasks t JOIN runs r ON r.id=t.active_run
    WHERE t.same_chat=1 AND t.chat_id=? AND r.conversation_id=t.chat_id AND r.status='running' AND (t.cron<>'' OR t.interval_minutes>0) LIMIT 1`)
    .get(conversationId) as { id: string; name: string } | undefined;
}
/** The task's bot said its goal is reached. The schedule is not touched: pausing is the user's. */
export function markGoalReached(taskId: string, at: number) {
  db().prepare("UPDATE scheduled_tasks SET goal_reached=? WHERE id=?").run(at, taskId);
}
/** Which run was told whose report, and whether that report came from a run that had read outside content: the record
 * the outside-content rule reads (lib/tools/untrustedContent.ts). What is passed on is decided in lib/team/lastReport.ts. */
export function saveCarriedReport(runId: string, fromRun: string, outside: boolean) {
  db().prepare("INSERT INTO carried_reports (run_id, from_run, outside) VALUES (?,?,?)").run(runId, fromRun, outside ? 1 : 0);
}
/**
 * A run was given a prompt head whose memory holds journal excerpts of earlier runs. outside: one of those runs had
 * read outside content, so an excerpt can repeat what a page said. The record the outside-content rule reads
 * (lib/tools/untrustedContent.ts); whose excerpts a head holds, and the mark, are decided in lib/prompt/promptHead.ts.
 * A run is given its head more than once (again after the memory recall): the mark is never taken back. A run that is
 * not stored has no record. A run nobody watches is handed no such excerpt; its mark says that its chat already holds
 * what one said, because an earlier run of the chat was given it.
 */
export function saveMemoryExcerpts(runId: string, outside: boolean) {
  db().prepare(`INSERT INTO memory_excerpts (run_id, outside) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM runs WHERE id=?)
    ON CONFLICT(run_id) DO UPDATE SET outside=max(outside, excluded.outside)`).run(runId, outside ? 1 : 0, runId);
}
/** A run that continues `fromRun` in its chat has before it what that run was given, and is recorded as that run was. */
export function continueCarriedReport(fromRun: string, runId: string) {
  db().prepare("INSERT INTO carried_reports (run_id, from_run, outside) SELECT ?, from_run, outside FROM carried_reports WHERE run_id=?")
    .run(runId, fromRun);
}

/**
 * The commands the user allowed a scheduled task to run without waiting after outside content, and the hold on them
 * (owner's decision of 2026-12-18; the rule is in lib/tools/untrustedContent.ts, what is stored with a command in
 * lib/tools/taskCommands.ts). A row is written only by the user's answer on an approval card
 * (lib/tools/toolApprovals.ts) and removed by the user in Tasks; a task that is deleted takes its rows with it.
 * files: JSON of the workspace files the command names with their fingerprints, as they were when it was allowed.
 */
export type AllowedTaskCommand = { id: string; task_id: string; bot_id: string; workspace: string; command: string; files: string; created: number };
/** Why a task's allowed commands wait again: the file a run of the task wrote after it had read outside content. */
export type TaskCommandHold = { path: string; run_id: string; at: number };
/** How many commands one task can be allowed. */
export const ALLOWED_TASK_COMMANDS = 40;
/**
 * The scheduled task whose run this is, or whose run its delegated or coding worker belongs to. own: the schedule
 * started this very run. Undefined for a run a person started and for a task that is gone.
 */
export type TaskOfRun = { id: string; name: string; bot_id: string; workspace: string; own: boolean };
export function scheduleOwners() {
  const rows = db().prepare("SELECT id, bot_id FROM scheduled_tasks").all() as { id: string; bot_id: string }[];
  return new Map(rows.map(row => [row.id, row.bot_id]));
}

export function scheduleReceipts(agentId: string, prefix: string, commandId?: string) {
  return db().prepare(`SELECT m.content FROM user_commands u JOIN messages m
      ON m.run_id=u.run_id AND m.conversation_id=u.conversation_id
    JOIN runs r ON r.id=u.run_id
    WHERE u.kind='chat' AND json_valid(r.bot_snapshot) AND json_extract(r.bot_snapshot,'$.id')=?
      AND ${commandId ? "u.id=?" : "substr(u.id,1,?)=?"}
      AND m.role='tool' AND m.name='schedule_task' AND m.state='done'
      AND EXISTS (SELECT 1 FROM task_approvals a WHERE a.run_id=u.run_id AND a.state='consumed'
        AND a.consumed IS NOT NULL AND json_valid(a.request) AND json_extract(a.request,'$.tool')='schedule_task')`)
    .iterate(agentId, ...(commandId ? [commandId] : [prefix.length, prefix]));
}

export function saveCleanup(handle: DatabaseSync, id: string, owner: string, value?: GoogleCleanup) {
  handle.prepare("DELETE FROM google_cleanup_rules WHERE task_id=?").run(id);
  if (value) handle.prepare("INSERT INTO google_cleanup_rules(task_id,account,owner,rules) VALUES(?,?,?,?)")
    .run(id, value.accountId, owner, JSON.stringify(value.rules));
}

export function taskCleanup(handle: DatabaseSync, id: string): GoogleCleanup | undefined {
  const row = handle.prepare("SELECT account, rules FROM google_cleanup_rules WHERE task_id=?").get(id);
  if (!row) return;
  return readCleanup(String(row.account), String(row.rules));
}

type CleanupContext = { runId?: string; conversationId: string; bot?: { id: string } };
/** A slot is claimed once, including on an uncertain dispatch. Only this schedule's live owner run may claim it. */
export function reserveCleanup(handle: DatabaseSync, change: GoogleChange, context: CleanupContext): (() => void) | undefined {
  const { evidence, service, expectedId, accountId } = change;
  const run = context.runId, bot = context.bot?.id;
  if (!evidence || !expectedId || evidence.id !== expectedId || !run || !bot || !service.endsWith("Delete")) return;
  const current = () => handle.prepare(
    "SELECT c.task_id, c.rules, r.started FROM google_cleanup_rules c JOIN scheduled_tasks t ON t.id=c.task_id AND t.bot_id=c.owner " +
    "JOIN scheduled_task_runs s ON s.task_id=t.id AND s.run_id=t.active_run JOIN runs r ON r.id=s.run_id " +
    "WHERE c.account=? AND c.owner=? AND r.id=? AND r.conversation_id=? AND r.status='running' AND r.cancel_requested IS NULL"
  ).get(accountId, bot, run, context.conversationId);
  const original = current();
  if (!original) return;
  const config = taskCleanup(handle, String(original.task_id));
  const limit = config && matchingLimit(config, service, evidence, Number(original.started));
  if (!limit) return;
  const taken = handle.prepare("INSERT OR IGNORE INTO google_cleanup_uses(run_id,service,item) SELECT ?,?,? WHERE " +
    "(SELECT count(*) FROM google_cleanup_uses WHERE run_id=? AND service=?) < ?").run(run, service, expectedId, run, service, limit);
  if (!taken.changes) return;
  return () => {
    const row = current();
    if (row?.task_id !== original.task_id || row?.rules !== original.rules || context.bot?.id !== bot) {
      throw new Error("The cleanup permission changed. Nothing further was authorized.");
    }
  };
}

export function telegramScheduledRuns(link: { schedules?: { id: string; owner: string }[] }) {
  if (!link.schedules?.length) return [];
  const rows = db().prepare(`SELECT t.id AS task, t.bot_id, t.name, r.id, r.conversation_id FROM scheduled_tasks t
    JOIN scheduled_task_runs s ON s.task_id=t.id AND s.run_id=t.active_run
    JOIN runs r ON r.id=s.run_id WHERE r.status='running' AND r.cancel_requested IS NULL`).all() as
    { task: string; bot_id: string; name: string; id: string; conversation_id: string }[];
  return rows.filter(row => link.schedules!.some(task => task.id === row.task && task.owner === row.bot_id));
}

/** Follow only live server-recorded delegations, including a coding worker under a teammate. */
export function telegramDelegates(runId: string) {
  return db().prepare(`WITH RECURSIVE children(id) AS (
    SELECT ? UNION SELECT d.run_id FROM delegated_runs d JOIN children c ON c.id=d.parent_run_id
    JOIN runs r ON r.id=d.run_id WHERE r.status='running' AND r.cancel_requested IS NULL)
    SELECT r.id,r.conversation_id FROM runs r JOIN children c ON c.id=r.id WHERE r.id<>?`).all(runId, runId) as
    { id: string; conversation_id: string }[];
}

export function scheduledTaskOf(runId: string): TaskOfRun | undefined {
  const row = db().prepare(`WITH RECURSIVE up(id, depth) AS (SELECT ?, 0
      UNION SELECT d.parent_run_id, up.depth + 1 FROM delegated_runs d JOIN up ON d.run_id=up.id WHERE up.depth < 8)
    SELECT t.id, t.name, t.bot_id, t.workspace, up.depth FROM up JOIN scheduled_task_runs s ON s.run_id=up.id
    JOIN scheduled_tasks t ON t.id=s.task_id ORDER BY up.depth LIMIT 1`).get(runId) as (Omit<TaskOfRun, "own"> & { depth: number }) | undefined;
  return row && { id: row.id, name: row.name, bot_id: row.bot_id, workspace: row.workspace, own: row.depth === 0 };
}
/** In the order they were allowed. Several can be allowed in one millisecond, from one schedule card: those keep the order they were written in. */
export function allowedTaskCommands(taskId: string): AllowedTaskCommand[] {
  return db().prepare("SELECT * FROM task_allowed_commands WHERE task_id=? ORDER BY created, rowid").all(taskId) as AllowedTaskCommand[];
}
/** The user's answer on a card. Allowing a command again takes its fingerprints anew. */
export function allowTaskCommand(task: Pick<TaskOfRun, "id" | "bot_id">, workspace: string, command: string, files: string, at: number) {
  db().prepare(`INSERT INTO task_allowed_commands (id,task_id,bot_id,workspace,command,files,created) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(task_id, command) DO UPDATE SET bot_id=excluded.bot_id, workspace=excluded.workspace, files=excluded.files, created=excluded.created`)
    .run(newId(), task.id, task.bot_id, workspace, command, files, at);
}
/** Without `id`: every command of the task, as when the task goes to another bot or is imported. */
export function forgetTaskCommands(taskId: string, id?: string): number {
  const removed = id === undefined ? db().prepare("DELETE FROM task_allowed_commands WHERE task_id=?").run(taskId)
    : db().prepare("DELETE FROM task_allowed_commands WHERE task_id=? AND id=?").run(taskId, id);
  return Number(removed.changes);
}
export function taskCommandHold(taskId: string): TaskCommandHold | undefined {
  return db().prepare("SELECT path, run_id, at FROM task_command_holds WHERE task_id=?").get(taskId) as TaskCommandHold | undefined;
}
/** The first write holds; later ones leave the record of it as it is, until the user lifts the hold. */
export function holdTaskCommands(taskId: string, path: string, runId: string, at: number) {
  db().prepare("INSERT INTO task_command_holds (task_id, path, run_id, at) VALUES (?,?,?,?) ON CONFLICT(task_id) DO NOTHING").run(taskId, path, runId, at);
}
export function releaseTaskCommands(taskId: string): number {
  return Number(db().prepare("DELETE FROM task_command_holds WHERE task_id=?").run(taskId).changes);
}

export function finishRun(id: string, status: RunStatus, error = "", stats?: RunStats) {
  const handle = db();
  taskTransaction(handle, () => {
    const terminal = finalRunOutcome(handle, id, status, error);
    const changed = handle.prepare("UPDATE runs SET status = ?, error = ?, stats = ?, ended = ? WHERE id = ? AND status='running'")
      .run(terminal.status, terminal.reason, stats ? JSON.stringify(stats) : "", Date.now(), id);
    if (changed.changes) finishTaskAttempt(handle, id, terminal.status, terminal.reason);
  });
}

export function getAgentState(conversationId: string): { plan: PlanStep[]; memory: string; omittedIds: string[]; contract: TaskContract | null; verification: Verification | null; compaction: CompactionRecord | null; reasoningFrom: string } {
  const row = db().prepare("SELECT * FROM agent_state WHERE conversation_id = ?").get(conversationId) as
    { plan: string; memory: string; omitted_ids: string; contract: string; verification: string; compaction: string; reasoning_from: string } | undefined;
  return row ? { plan: JSON.parse(row.plan), memory: row.memory, omittedIds: JSON.parse(row.omitted_ids),
    contract: row.contract ? readContract(JSON.parse(row.contract)) : null, verification: row.verification ? JSON.parse(row.verification) : null,
    compaction: row.compaction ? JSON.parse(row.compaction) : null, reasoningFrom: row.reasoning_from ?? "" }
    : { plan: [], memory: "", omittedIds: [], contract: null, verification: null, compaction: null, reasoningFrom: "" };
}

/** Only turns written after this row send their reasoning back to a local thinking template (lib/prompt/reasoningEcho.ts). */
export function saveReasoningFrom(conversationId: string, messageId: string) {
  db().prepare(`INSERT INTO agent_state (conversation_id, reasoning_from) VALUES (?, ?)
    ON CONFLICT(conversation_id) DO UPDATE SET reasoning_from = excluded.reasoning_from`).run(conversationId, messageId);
}

/** The conversation's newest message row, '' when it has none. */
export function newestMessageId(conversationId: string): string {
  return (db().prepare("SELECT id FROM messages WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 1").get(conversationId) as { id: string } | undefined)?.id ?? "";
}

export function savePlan(conversationId: string, steps: PlanStep[]) {
  db().prepare(`INSERT INTO agent_state (conversation_id, plan) VALUES (?, ?)
    ON CONFLICT(conversation_id) DO UPDATE SET plan = excluded.plan`).run(conversationId, JSON.stringify(steps));
}

export function saveMemory(conversationId: string, memory: string, omittedIds: string[]) {
  db().prepare(`INSERT INTO agent_state (conversation_id, memory, omitted_ids) VALUES (?, ?, ?)
    ON CONFLICT(conversation_id) DO UPDATE SET memory = excluded.memory, omitted_ids = excluded.omitted_ids`)
    .run(conversationId, memory, JSON.stringify(omittedIds));
}

/** One compaction step's result, written together: later requests render exactly this until the next step. */
export function saveCompaction(conversationId: string, memory: string, omittedIds: string[], record: CompactionRecord) {
  db().prepare(`INSERT INTO agent_state (conversation_id, memory, omitted_ids, compaction) VALUES (?, ?, ?, ?)
    ON CONFLICT(conversation_id) DO UPDATE SET memory = excluded.memory, omitted_ids = excluded.omitted_ids, compaction = excluded.compaction`)
    .run(conversationId, memory, JSON.stringify(omittedIds), JSON.stringify(record));
}

/** Packs observations for good: a packed view is never sent in full again, unless restoreCompaction undoes the step. */
export function markObservationsPacked(handles: string[], requestIndex: number) {
  const statement = db().prepare("UPDATE observations SET packed_at = ? WHERE handle = ? AND packed_at IS NULL");
  for (const handle of handles) statement.run(requestIndex, handle);
}

/** A larger window than the history was compacted for: everything is sent in full again. Rows and archives stay; the
 * record notes the restore, for the window it restored to. */
export function restoreCompaction(conversationId: string, record: CompactionRecord) {
  const handle = db();
  taskTransaction(handle, () => {
    handle.prepare("UPDATE observations SET packed_at = NULL WHERE conversation_id = ?").run(conversationId);
    handle.prepare("UPDATE agent_state SET memory = '', omitted_ids = '[]', compaction = ? WHERE conversation_id = ?").run(JSON.stringify(record), conversationId);
  });
}

/** JSON per bot (lib/prompt/promptHead.ts); empty until a run of the new layout starts. */
export function getHeadSnapshot(conversationId: string): string {
  const row = db().prepare("SELECT head_snapshot FROM agent_state WHERE conversation_id = ?").get(conversationId) as { head_snapshot: string } | undefined;
  return row?.head_snapshot ?? "";
}

export function saveHeadSnapshot(conversationId: string, snapshot: string) {
  db().prepare(`INSERT INTO agent_state (conversation_id, head_snapshot) VALUES (?, ?)
    ON CONFLICT(conversation_id) DO UPDATE SET head_snapshot = excluded.head_snapshot`).run(conversationId, snapshot);
}

export function saveObservationSummary(handle: string, summary: string) {
  db().prepare("UPDATE observations SET summary = ? WHERE handle = ?").run(summary, handle);
}

export function saveContract(conversationId: string, contract: TaskContract | null) {
  db().prepare(`INSERT INTO agent_state (conversation_id, contract) VALUES (?, ?)
    ON CONFLICT(conversation_id) DO UPDATE SET contract = excluded.contract, verification = ''`).run(conversationId, contract ? JSON.stringify(contract) : "");
}

export function saveVerification(conversationId: string, verification: Verification | null) {
  db().prepare(`INSERT INTO agent_state (conversation_id, verification) VALUES (?, ?)
    ON CONFLICT(conversation_id) DO UPDATE SET verification = excluded.verification`).run(conversationId, verification ? JSON.stringify(verification) : "");
}

export function saveReceipt(runId: string, receipt: RunReceipt) {
  db().prepare("UPDATE runs SET receipt = ? WHERE id = ?").run(JSON.stringify(receipt), runId);
}

/** Why the run's answer was not sent to Jev. Its receipt reads this rather than judging the run again, so it says
 * "not checked" only where the run's completion decided so (review 2026-10-21: failed and stopped runs said it too). */
export function saveJevSkip(runId: string, reason: NonNullable<RunReceipt["jevReview"]>["reason"]) {
  db().prepare("UPDATE runs SET jev_skip = ? WHERE id = ?").run(reason, runId);
}
export function jevSkip(runId: string): string {
  return (db().prepare("SELECT jev_skip FROM runs WHERE id = ?").get(runId) as { jev_skip?: string } | undefined)?.jev_skip ?? "";
}

export function getJudgment(runId: string, inputHash?: string): { request: string; response: string } | null {
  return (inputHash ? db().prepare("SELECT request, response FROM judgments WHERE run_id = ? AND input_hash = ?").get(runId, inputHash)
    : db().prepare("SELECT request, response FROM judgments WHERE run_id = ? ORDER BY rowid DESC LIMIT 1").get(runId)) as { request: string; response: string } | null ?? null;
}

export function saveJudgment(runId: string, inputHash: string, request: unknown, response: unknown) {
  db().prepare("INSERT OR REPLACE INTO judgments (id, run_id, input_hash, request, response, created) VALUES (?, ?, ?, ?, ?, ?)")
    .run(newId(), runId, inputHash, JSON.stringify(request), JSON.stringify(response), Date.now());
}
