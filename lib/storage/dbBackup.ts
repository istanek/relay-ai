import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, utimesSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { closeDb, conversationFamily, conversationRowDeletes, db, dbPath, getSetting, setSetting, type SqlStatement } from "./db";
import { log } from "../platform/log";
import { replaceFile } from "../platform/replaceFile";
import { BACKUP_REMOVAL_PENDING } from "./deletionOutboxSchema";

/**
 * A daily copy of the conversations, because losing them is the one thing in this app that cannot be undone.
 *
 * The file has been corrupted once already, by the app being killed hard, repeatedly, mid-write; closing cleanly
 * (lib/storage/db.ts) narrowed that window rather than removing it. The only automatic backup before this one saved each
 * bot's history and notes to Obsidian, which is opt-in and is not the chats.
 *
 * `VACUUM INTO` is SQLite's own answer: a consistent copy taken while the database is in use, with no locking of
 * the live file and no half-written page. Not a file copy, which would catch the WAL mid-flight.
 */
export const BACKUP_FOLDER = "backups";
/**
 * A week back for an app started daily. Enough to notice that something is wrong and still have a copy from before it
 * was. A count, not an age: copies are taken at start, at most one a day, so with fewer starts they reach back further,
 * which the delete dialog says (app/page.tsx).
 */
export const KEEP = 7;
const DAY = 86_400_000;
/** What the daily copy and a restore answer while a removal from the backups is at work (requestBackupRemoval). */
export const BACKUP_REMOVAL_BUSY = "A deleted chat is being removed from the backups. Try again when that is done.";
const SETTING = "db.backup";

const stamp = (when: Date) => `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, "0")}-${String(when.getDate()).padStart(2, "0")}`;
const backupName = (when: Date) => `spark-chat-${stamp(when)}.db`;

export function backupFolder(): string {
  return join(dirname(dbPath()), BACKUP_FOLDER);
}

/** What is there now, newest first. Anything else in the folder is left alone. */
export function listBackups(): { name: string; bytes: number; created: number }[] {
  try { return readBackups(); } catch { return []; }
}

/** Display may be unavailable; cleanup must distinguish that from no backups. */
function readBackups(): { name: string; bytes: number; created: number }[] {
  let names: string[];
  try { names = readdirSync(backupFolder()); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  return names.filter(name => /^spark-chat-\d{4}-\d{2}-\d{2}\.db$/.test(name))
    .map(name => { const info = statSync(join(backupFolder(), name)); return { name, bytes: info.size, created: info.mtimeMs }; })
    .sort((a, b) => b.name.localeCompare(a.name));
}

/**
 * Takes today's copy unless one exists, then drops all but the newest KEEP.
 *
 * Never throws: a backup that cannot be written is a line in the log, not a reason for the app not to start or for
 * a run to fail. `force` is for the button in Settings, which should copy even if today's is already there.
 */
export function backupDatabase(options: { force?: boolean; now?: number } = {}): { status: "saved" | "skipped" | "failed"; file?: string; removed?: number; reason?: string } {
  const now = options.now ?? Date.now();
  if (dbPath() === ":memory:") return { status: "skipped", reason: "in-memory database" };
  // A removal from the backups is rewriting them on its worker (requestBackupRemoval): the scheduler's next tick
  // takes the copy instead, and the button in Settings says to wait.
  if (backupRemovalPending()) return { status: "skipped", reason: BACKUP_REMOVAL_BUSY };
  try {
    const folder = backupFolder(), file = backupName(new Date(now));
    const existing = listBackups();
    if (!options.force && existing.some(backup => backup.name === file)) return { status: "skipped", reason: "today's copy exists" };

    mkdirSync(folder, { recursive: true });
    // Into a temporary name first: an interrupted VACUUM leaves a short file, and a short file under today's name
    // would be taken for a good copy tomorrow.
    const target = join(folder, file), partial = `${target}.partial`;
    try { unlinkSync(partial); } catch { /* Nothing to clear. */ }
    db().exec(`VACUUM INTO ${quote(partial)}`);
    try { unlinkSync(target); } catch { /* No copy from today to replace. */ }
    renameSync(partial, target);

    const stale = listBackups().slice(KEEP);
    for (const backup of stale) { try { unlinkSync(join(folder, backup.name)); } catch { /* Keep going; the copy is what matters. */ } }
    clearInterruptedRemovals();
    setSetting(SETTING, String(now));
    log("info", "db.backup", { file, kept: Math.min(listBackups().length, KEEP), removed: stale.length });
    return { status: "saved", file, removed: stale.length };
  } catch (error) {
    log("warn", "db.backup_failed", { error: String((error as Error)?.message ?? error).slice(0, 200) });
    return { status: "failed", reason: "The copy could not be written. The database itself is untouched." };
  }
}


/**
 * Put a backup back.
 *
 * Taking copies and having no way to use them is a hope, not a safety net: 1.3.0 shipped the saving side and
 * stopped there, so seven good copies could sit beside a database the app refused to open. This is the way back.
 *
 * Nothing is deleted. The database in place is moved aside under a dated name first, so a restore of the wrong
 * day is itself undoable, and the restore is a plain file copy because the source is already a consistent
 * `VACUUM INTO` image. The database is closed first and left closed: the next db() opens the restored file.
 */
export function restoreDatabase(name: string): { status: "restored" | "failed"; replaced?: string; reason?: string } {
  if (dbPath() === ":memory:") return { status: "failed", reason: "This run uses an in-memory database." };
  if (!/^spark-chat-\d{4}-\d{2}-\d{2}\.db$/.test(name)) return { status: "failed", reason: "Choose one of the listed backups." };
  const source = join(backupFolder(), name);
  if (!existsSync(source)) return { status: "failed", reason: `${name} is no longer there. Refresh the list.` };
  // The backup may be the one being rewritten, or still hold the chat being taken out of them.
  if (backupRemovalPending()) return { status: "failed", reason: BACKUP_REMOVAL_BUSY };
  try {
    const live = dbPath(), aside = `${live}.replaced-${stamp(new Date())}-${Date.now()}`;
    closeDb();
    // The write-ahead log and shared-memory file belong to the database being replaced; left behind, SQLite would
    // read them against the restored pages.
    if (existsSync(live)) renameSync(live, aside);
    for (const suffix of ["-wal", "-shm"]) { try { if (existsSync(live + suffix)) renameSync(live + suffix, aside + suffix); } catch { /* Gone already. */ } }
    copyFileSync(source, live);
    log("warn", "db.restored", { from: name, replaced: aside.split(/[\\/]/).pop() });
    return { status: "restored", replaced: aside };
  } catch (error) {
    log("warn", "db.restore_failed", { from: name, error: String((error as Error)?.message ?? error).slice(0, 200) });
    return { status: "failed", reason: "The database could not be replaced. Close the app and try again; nothing was deleted." };
  }
}

export type BackupRemoval = { checked: number; removed: string[]; failed: { name: string; reason: string }[] };
/** One pass over the backups, finished: `upTo` is the last request it covered. */
export type BackupRemovalPass = BackupRemoval & { upTo: number; finished: number };
/** What GET /api/backups says of the removals, for the page that asked for one and for Settings > Backup & restore. */
export type BackupRemovalStatus = {
  /** The last request taken since the app started, and the last one finished: a page follows its own until `done` reaches it. */
  requested: number; done: number;
  /** The pass at work: backups checked of those there are. */
  running: { checked: number; total: number } | null;
  /** The latest finished passes, oldest first. */
  passes: BackupRemovalPass[];
};
/** The temporary files of a removal the app was killed in the middle of. They hold the chat that was being removed. */
const LEFTOVER = /^spark-chat-\d{4}-\d{2}-\d{2}\.db\.removing(\.partial)?(-journal|-wal|-shm)?$/;
/** Removals asked for and not finished, saved so that one the app quits or is killed in the middle of is done at the next start. */
const PENDING = BACKUP_REMOVAL_PENDING;
type RemovalRequest = { ids: string[]; forget: boolean };
const PASSES_KEPT = 10;
const shared = globalThis as typeof globalThis & { sparkBackupRemoval?: { status: BackupRemovalStatus; work: Promise<void> | null } };
const removal = () => shared.sparkBackupRemoval ??= { status: { requested: 0, done: 0, running: null, passes: [] }, work: null };

/**
 * Take a deleted chat out of the daily copies too, when the user ticks "Also remove it from backups" in the delete
 * dialog or the Undo toast (audit item 41, 2026-10-21).
 *
 * Never without that: the copies exist to recover from mistakes, and a chat deleted by one is among them. But a chat
 * deleted because it held a pasted key or personal data stayed in up to KEEP copies, and a restore brought it back.
 *
 * A backup is never edited where it lies. One that holds the chat is copied, the chat's rows are deleted from the copy
 * exactly as from the live database (conversationRowDeletes), and the result is written out with VACUUM INTO - which
 * carries no free page, so none of the deleted text - under a temporary name. Only that complete file is renamed over
 * the backup, keeping its date. An interruption anywhere leaves the backup as it was. The copy's rollback journal is
 * kept in memory, so the chat's pages are not written out again.
 *
 * Not in the request that asks for it: that is up to KEEP copies and rewrites of the whole file, and the server runs
 * inside the desktop app's main process, so a long history froze every window and every other request for as long
 * (review 2026-10-21). The request is saved, the work is done in the background on a worker thread
 * (rewriteOffThread), and backupRemovalStatus() says how far it is; what a quit or a crash interrupts, the next start
 * finishes (resumeBackupRemoval). A backup without the chat is only read. One that cannot be read or rewritten is
 * reported, never guessed at.
 *
 * Returns the request's number for backupRemovalStatus(), or null when there is nothing to take it out of.
 */
export function requestBackupRemoval(conversationIds: readonly string[], options: { forgetMemories?: boolean } = {}): number | null {
  if (dbPath() === ":memory:" || !conversationIds.length) return null;
  // Never throws: the chat itself is already deleted, and this is what is left to say about its copies.
  try { setSetting(PENDING, JSON.stringify([...pendingRemovals(), { ids: [...conversationIds], forget: Boolean(options.forgetMemories) }])); }
  catch (error) { log("warn", "db.backup_chat_remove_failed", { error: String((error as Error)?.message ?? error).slice(0, 200) }); return null; }
  const job = ++removal().status.requested;
  startRemovals();
  return job;
}

export function backupRemovalStatus(): BackupRemovalStatus {
  const { status } = removal();
  return { ...status, passes: [...status.passes] };
}

/** A caller already committed the request together with its deletion. Never saves a second request. */
export function startCommittedBackupRemoval(): number | null {
  if (dbPath() === ":memory:" || !pendingRemovals().length) return null;
  const job = ++removal().status.requested;
  startRemovals();
  return job;
}

/** Resolves once no removal is at work: the app's shutdown gives it a while (lib/agent/runs.ts), and the tests wait for it. */
export async function settleBackupRemoval(): Promise<void> {
  for (let work = removal().work; work; work = removal().work) await work;
}

/**
 * At start, before anything else touches the backups. A removal the app quit or was killed in the middle of left the
 * copy it was editing - the deleted chat, readable - beside the backups, and its request saved. The files go now,
 * whether or not a daily copy is due, and the removal is done again from the start.
 */
export function resumeBackupRemoval() {
  if (dbPath() === ":memory:" || removing()) return;
  clearInterruptedRemovals();
  const left = pendingRemovals();
  if (!left.length) return;
  log("info", "db.backup_chat_removal_resumed", { requests: left.length });
  startRemovals();
}

/** A failed run is tried again after 2, 4, 8, 16 and 32 s; after that the request waits for the next start. */
const RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 16_000, 32_000];
const retries = shared as typeof shared & { sparkBackupRemovalRetry?: { attempts: number; timer?: ReturnType<typeof setTimeout> } };
const retry = () => retries.sparkBackupRemovalRetry ??= { attempts: 0 };

function startRemovals() {
  const state = removal();
  if (state.work) return;
  const again = retry(); clearTimeout(again.timer); again.timer = undefined;
  state.work = runRemovals().then(succeeded => {
    state.work = null;
    if (!succeeded) {
      // Never straight away: a write that failed (a locked or closed database, a full disk) fails again at once, and a
      // run without a backup to rewrite never yields, so restarting from here spun the event loop - and with it every
      // window - until the app was killed (review 2026-10-21). The request stays saved for the next start either way.
      const delay = RETRY_DELAYS_MS[again.attempts++];
      if (delay !== undefined) { again.timer = setTimeout(startRemovals, delay); again.timer.unref?.(); }
      return;
    }
    again.attempts = 0;
    // Asked for in the moment between the last pass and this.
    if (state.status.requested > state.status.done) startRemovals();
  });
}

/** Whether every request it found was taken out; false when a step failed and the requests are still saved. */
async function runRemovals(): Promise<boolean> {
  const state = removal();
  try {
    for (let requests = pendingRemovals(); requests.length; requests = pendingRemovals()) {
      const upTo = state.status.requested, result = await removalPass(requests, state.status);
      if (result.failed.length) {
        // Keep the durable request until every copy was handled. Successful files
        // are idempotent on retry; a temporarily locked copy must not lose intent.
        state.status = { ...state.status, passes: [...state.status.passes, { ...result, upTo, finished: Date.now() }].slice(-PASSES_KEPT) };
        return false;
      }
      // Those just done; one asked for during the pass is left for the next.
      setSetting(PENDING, JSON.stringify(pendingRemovals().slice(requests.length)));
      state.status = { ...state.status, done: upTo, passes: [...state.status.passes, { ...result, upTo, finished: Date.now() }].slice(-PASSES_KEPT) };
      log("info", "db.backup_chat_removed", { conversations: requests.reduce((sum, request) => sum + request.ids.length, 0), checked: result.checked, removed: result.removed.length, failed: result.failed.length });
    }
    // Nothing is saved any more, so every request numbered so far is settled - also one whose saved list could not be
    // read, which the next start picks up. Synchronous with the read above, so no new request falls in between.
    state.status = { ...state.status, done: state.status.requested };
    return true;
  } catch (error) {
    log("warn", "db.backup_chat_remove_failed", { error: String((error as Error)?.message ?? error).slice(0, 200) });
    return false;
  } finally { state.status = { ...state.status, running: null }; }
}

async function removalPass(requests: readonly RemovalRequest[], status: BackupRemovalStatus): Promise<BackupRemoval> {
  const result: BackupRemoval = { checked: 0, removed: [], failed: [] }, backups = readBackups();
  clearInterruptedRemovals();
  status.running = { checked: 0, total: backups.length };
  for (const { name } of backups) {
    const target = join(backupFolder(), name), work = `${target}.removing`, partial = `${work}.partial`;
    try {
      const plan = removalPlan(target, requests);
      if (!plan) continue;
      try { unlinkSync(partial); } catch { /* Nothing to clear. */ }
      await rewriteOffThread(REWRITE, { target, work, setup: plan.setup, statements: plan.statements, vacuum: `VACUUM INTO ${quote(partial)}` });
      if (holdsAny(partial, plan.family)) throw new Error("the rewritten copy still holds the chat");
      const { atime, mtime } = statSync(target);
      replaceFile(partial, target);
      // Settings > Backup & restore shows a backup's date from its file: it is still the day the copy was taken.
      try { utimesSync(target, atime, mtime); } catch { /* Only the date shown. */ }
      result.removed.push(name);
    } catch (error) {
      const reason = String((error as Error)?.message ?? error).slice(0, 200);
      result.failed.push({ name, reason });
      log("warn", "db.backup_chat_remove_failed", { file: name, error: reason });
    } finally {
      for (const file of [work, partial, `${work}-journal`, `${partial}-journal`]) { try { unlinkSync(file); } catch { /* Not there. */ } }
      status.running = { checked: ++result.checked, total: backups.length };
    }
  }
  return result;
}

/**
 * What a backup needs done, read from it without changing it, or null when it holds none of the chats. Quick, and on
 * the main thread: the copy, the deletion and VACUUM INTO, which take as long as the file is big, are the worker's.
 */
function removalPlan(file: string, requests: readonly RemovalRequest[]) {
  const handle = new DatabaseSync(file, { readOnly: true });
  try {
    const ids = requests.flatMap(request => request.ids);
    if (!holds(handle, ids)) return null;
    // The worker chats are found in the backup itself as well as taken from the live database: either may know one more.
    const familyOf = (roots: readonly string[]) => [...new Set(roots.flatMap(id => [id, ...conversationFamily(id, handle)]))];
    const family = familyOf(ids), forgotten = familyOf(requests.filter(request => request.forget).flatMap(request => request.ids));
    const setup = ["PRAGMA journal_mode = MEMORY", "PRAGMA foreign_keys = ON", "PRAGMA secure_delete = ON"];
    // A copy taken before 2026-10-21 has the search index's own secure delete off, and its index would keep the
    // deleted words in the segments VACUUM INTO carries over.
    if (hasTable(handle, "session_fts")) setup.push("INSERT INTO session_fts(session_fts, rank) VALUES ('secure-delete', 1)");
    const statements: SqlStatement[] = [];
    // As the DELETE route does before deleting (lib/memory/agentMemory.ts forgetConversationMemories): with the chat gone,
    // nothing else would find them.
    if (forgotten.length && hasTable(handle, "project_knowledge")) {
      statements.push({ sql: `DELETE FROM project_knowledge WHERE source_conversation_id IN (${marks(forgotten)})`, params: forgotten });
    }
    if (forgotten.length && hasTable(handle, "agent_memories")) {
      statements.push({ sql: `DELETE FROM agent_memories WHERE source_conversation_id IN (${marks(forgotten)})`, params: forgotten });
    }
    if (forgotten.length && hasTable(handle, "agent_memory_archive")) {
      statements.push({ sql: `DELETE FROM agent_memory_archive WHERE source_conversation_id IN (${marks(forgotten)})`, params: forgotten });
    }
    if (forgotten.length && hasTable(handle, "agent_procedures")) {
      statements.push({ sql: `DELETE FROM agent_procedures WHERE id IN (SELECT v.procedure_id FROM agent_procedure_versions v
        JOIN runs r ON r.id=v.source_run_id WHERE r.conversation_id IN (${marks(forgotten)}))`, params: forgotten });
    }
    statements.push(...conversationRowDeletes(handle, family, true));
    return { family, setup, statements };
  } finally { handle.close(); }
}

type RewriteJob = { target: string; work: string; setup: string[]; statements: SqlStatement[]; vacuum: string };
/**
 * The worker's code: copy the backup, run the plan on the copy in one transaction, write it out with VACUUM INTO.
 * Plain JavaScript with no import of the app's, because a file beside this one would not survive the bundler; what it
 * runs comes from removalPlan.
 */
const REWRITE = `
const { parentPort, workerData: job } = require("node:worker_threads");
const { copyFileSync } = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
let copy;
try {
  copyFileSync(job.target, job.work);
  copy = new DatabaseSync(job.work);
  for (const sql of job.setup) copy.exec(sql);
  copy.exec("BEGIN IMMEDIATE");
  try {
    for (const statement of job.statements) copy.prepare(statement.sql).run(...statement.params);
    copy.exec("COMMIT");
  } catch (error) { copy.exec("ROLLBACK"); throw error; }
  copy.exec(job.vacuum);
  parentPort.postMessage({});
} catch (error) {
  parentPort.postMessage({ error: String((error && error.message) || error) });
} finally {
  try { if (copy) copy.close(); } catch {}
}`;

/** The source is passed in, never named at the constructor, so no bundler takes it for a file to resolve. */
function rewriteOffThread(source: string, job: RewriteJob): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(source, { eval: true, workerData: job });
    let answered = false;
    worker.once("message", (answer: { error?: string }) => { answered = true; if (answer?.error) reject(new Error(answer.error)); else resolve(); });
    worker.once("error", reject);
    worker.once("exit", code => { if (!answered) reject(new Error(`the rewrite stopped (exit code ${code})`)); });
  });
}

function pendingRemovals(): RemovalRequest[] {
  const saved: unknown = JSON.parse(getSetting(PENDING) || "[]");
  if (!Array.isArray(saved) || saved.some(request => !Array.isArray(request?.ids) || !request.ids.length
    || request.ids.some((id: unknown) => typeof id !== "string" || !id))) {
    throw new Error("The saved backup cleanup queue is invalid; cleanup remains pending.");
  }
  return saved as RemovalRequest[];
}

function clearInterruptedRemovals() {
  let names: string[];
  try { names = readdirSync(backupFolder()); } catch { return; }
  for (const name of names) if (LEFTOVER.test(name)) { try { unlinkSync(join(backupFolder(), name)); } catch { /* The next time. */ } }
}

/** Whether a removal is at work: the daily copy and a restore wait for it (backupDatabase, restoreDatabase). */
const removing = () => Boolean(removal().work);

/** Retry delays and restart do not discharge a committed deletion request.
 * Refuse restore while it remains, otherwise the restored DB erases its intent. */
export function backupRemovalPending(): boolean {
  if (removing()) return true;
  try { return pendingRemovals().length > 0; }
  catch { return true; }
}

const holds = (handle: DatabaseSync, conversationIds: readonly string[]) =>
  Boolean(handle.prepare(`SELECT 1 FROM conversations WHERE id IN (${marks(conversationIds)}) LIMIT 1`).get(...conversationIds));

/** Read-only: whether the file holds any of these chats. Throws for a file that is not a database. */
function holdsAny(file: string, conversationIds: readonly string[]): boolean {
  const handle = new DatabaseSync(file, { readOnly: true });
  try { return holds(handle, conversationIds); }
  finally { handle.close(); }
}

const marks = (values: readonly unknown[]) => values.map(() => "?").join(",");
const hasTable = (handle: DatabaseSync, name: string) => Boolean(handle.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(name));

/** When the last copy was taken, for Settings to show. */
export function lastBackupAt(): number | null {
  const saved = Number(getSetting(SETTING) || 0);
  return saved > 0 ? saved : null;
}

/** Called at start: takes one if a day has passed, so an app opened daily keeps a week of history behind it. */
export function backupDatabaseIfDue(now = Date.now()): ReturnType<typeof backupDatabase> {
  const last = lastBackupAt();
  if (last && now - last < DAY) return { status: "skipped", reason: "taken within the last day" };
  return backupDatabase({ now });
}

/** SQLite takes the destination as a string literal; a path with a quote in it would otherwise end the statement. */
function quote(path: string): string { return `'${path.replaceAll("'", "''")}'`; }
