import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { sep } from "node:path";
import { BACKGROUND_OPERATION, db, getConversation, getRun } from "./db";
import { ActionNotStarted } from "./failures";
import { boundedNumber } from "./limits";
import { log } from "./log";
import { ensureWorkspace } from "./workspace";

/** Durable exclusion is deliberately conservative after an uncertain side effect.
 * This coordinates this application's writers; a shell is not an OS sandbox. */
function schema() {
  const store = db();
  store.exec(`CREATE TABLE IF NOT EXISTS workspace_write_owners (
    scope TEXT PRIMARY KEY, run_id TEXT NOT NULL, acquired INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tool_operations (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL, scope TEXT NOT NULL, tool TEXT NOT NULL,
    input_hash TEXT NOT NULL, state TEXT NOT NULL, started INTEGER NOT NULL,
    ended INTEGER, detail TEXT NOT NULL DEFAULT '');
    CREATE INDEX IF NOT EXISTS operations_run ON tool_operations(run_id, state);`);
  return store;
}

/** A terminal run plus definitive operation results is sufficient to release an
 * abandoned owner. Dead PIDs, missing runs and elapsed time alone never are. */
export function recoverWorkspaceWriters() {
  const store = schema();
  return store.prepare(`DELETE FROM workspace_write_owners
    WHERE EXISTS (SELECT 1 FROM runs WHERE runs.id=workspace_write_owners.run_id AND runs.status<>'running')
    AND NOT EXISTS (SELECT 1 FROM tool_operations WHERE tool_operations.run_id=workspace_write_owners.run_id AND tool_operations.state IN ('executing','outcome_unknown'))`).run().changes;
}

function canonical(root: string) {
  const path = realpathSync(ensureWorkspace(root));
  return process.platform === "win32" ? path.toLowerCase() : path;
}
const overlaps = (a: string, b: string) => a === b || a.startsWith(b.endsWith(sep) ? b : b + sep) || b.startsWith(a.endsWith(sep) ? a : a + sep);

/**
 * Another run holds an overlapping workspace. `waitable` while that run is still working; a finished run keeps
 * the reservation only for an action with an unknown outcome, which waiting does not resolve. The message reaches
 * the model, so it says who only as "another chat" (`who`): a title can carry another bot's or a Google-derived
 * chat's content. `title` names the chat for the user, in the waiting line of the tool row.
 */
export class WorkspaceBusyError extends Error {
  ownerRunId: string; waitable: boolean; who: string; title: string;
  constructor(message: string, owner: { runId: string; waitable: boolean; who: string; title: string }) {
    super(message); this.name = "WorkspaceBusyError";
    this.ownerRunId = owner.runId; this.waitable = owner.waitable; this.who = owner.who; this.title = owner.title;
  }
}

export function acquireWorkspaceWriter(runId: string, root: string) {
  const store = schema(), scope = canonical(root);
  store.exec("SAVEPOINT workspace_writer");
  try {
    // Acquire SQLite's write lock before inspecting owners (also across processes).
    store.prepare("UPDATE workspace_write_owners SET acquired=acquired WHERE scope=?").run(scope);
    recoverWorkspaceWriters();
    const owners = store.prepare("SELECT scope,run_id FROM workspace_write_owners").all() as { scope: string; run_id: string }[];
    const conflict = owners.find(owner => owner.run_id !== runId && overlaps(owner.scope, scope));
    if (conflict) throw busy(conflict.run_id, runId);
    if (getRun(runId)?.status !== "running") throw new Error("A workspace action requires an active run.");
    store.prepare("INSERT OR IGNORE INTO workspace_write_owners VALUES (?,?,?)").run(scope, runId, Date.now());
    store.exec("RELEASE workspace_writer");
    return scope;
  } catch (error) { store.exec("ROLLBACK TO workspace_writer; RELEASE workspace_writer"); throw error; }
}

/** How the waiting line names another chat: its title, or while its first run has not named it yet (every new chat is
 * "New chat"), the start of its first message, which the chat route also falls back to. */
function chatName(conversationId: string): string {
  const title = getConversation(conversationId)?.title.trim() ?? "";
  if (title && title !== "New chat") return title;
  const first = db().prepare("SELECT content FROM messages WHERE conversation_id=? AND role='user' AND trim(content)<>'' ORDER BY rowid LIMIT 1").get(conversationId) as { content: string } | undefined;
  return first?.content.replace(/\s+/g, " ").trim() ?? "";
}

function busy(ownerRunId: string, runId: string): WorkspaceBusyError {
  const owner = getRun(ownerRunId), sameChat = Boolean(owner) && owner!.conversation_id === getRun(runId)?.conversation_id;
  const who = sameChat ? "an earlier run in this chat" : "another chat";
  const title = owner && !sameChat ? chatName(owner.conversation_id) : "";
  // Cut on a code point: a lone high surrogate before the ellipsis would render as U+FFFD.
  const details = { runId: ownerRunId, who, title: title.length > 60 ? `${title.slice(0, 59).replace(/[\uD800-\uDBFF]$/, "")}…` : title };
  if (owner?.status === "running") return new WorkspaceBusyError(`Workspace busy: ${who} has reserved this workspace and is still changing files, so this action was not run. Do not repeat it right away.`, { ...details, waitable: true });
  return new WorkspaceBusyError(`Workspace busy: ${who} reserved this workspace because one of its actions has an unknown outcome, so this action was not run. Do not repeat it; tell the user that action must be reviewed first.`, { ...details, waitable: false });
}

const pause = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(signal!.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  signal?.addEventListener("abort", stop, { once: true });
});

/**
 * One writer per workspace, and a second chat waits for it: up to a minute, polled every second, and Stop or
 * Send now end the wait (both abort the step's signal). Before this, the conflict failed at once and a model in
 * another chat repeated the same write until the identical-calls guard ended its run (2026-09-25). `until`
 * shortens the wait so the run keeps the time it needs for its closing answer.
 */
export async function waitForWorkspaceWriter(runId: string, root: string, signal?: AbortSignal, progress?: (detail: string) => void, until?: number): Promise<string> {
  const started = Date.now();
  const limit = Math.min(boundedNumber(process.env.AGENT_WRITER_WAIT_MS, 60_000, 0, 600_000), until === undefined ? Infinity : Math.max(0, until - started));
  for (;;) {
    signal?.throwIfAborted();
    try { return acquireWorkspaceWriter(runId, root); }
    catch (error) {
      if (!(error instanceof WorkspaceBusyError) || !error.waitable) throw error;
      const waited = Date.now() - started;
      if (waited >= limit) {
        log("warn", "workspace.busy", { runId, ownerRunId: error.ownerRunId, waitedMs: waited });
        throw new WorkspaceBusyError(`Workspace busy: ${error.who} was still changing files in this workspace after a ${Math.round(waited / 1000)} s wait, so this action was not run. Do not repeat it right away: continue with work that changes no files, or tell the user it can continue once that chat has finished.`,
          { runId: error.ownerRunId, waitable: false, who: error.who, title: error.title });
      }
      progress?.(`Waiting for ${error.title ? `“${error.title}”` : error.who} to finish changing files in this workspace · ${Math.round(waited / 1000)} s`);
      await pause(Math.min(1000, limit - waited), signal);
    }
  }
}

export function releaseWorkspaceWriter(runId: string) {
  const store = schema();
  // A dead/terminal parent does not prove its descendants or remote action stopped.
  if (store.prepare("SELECT 1 FROM tool_operations WHERE run_id=? AND state IN ('executing','outcome_unknown') LIMIT 1").get(runId)) return false;
  store.prepare("DELETE FROM workspace_write_owners WHERE run_id=?").run(runId);
  return true;
}

/**
 * The user's way out of a reservation nothing else can clear. An action whose outcome was never confirmed holds the
 * workspace on purpose, and `settleOperation` only ever hears from a background command that finished: when that
 * confirmation never comes, nothing else releases it. The user says they have looked at what the action did, the rows
 * stop blocking, and the record keeps that they were released rather than confirmed.
 */
export function releaseReviewedOperations(runId: string) {
  const store = schema();
  const changed = Number(store.prepare(`UPDATE tool_operations SET state='reviewed', ended=COALESCE(ended, ?), detail=?
    WHERE run_id=? AND state IN ('executing','outcome_unknown')`).run(Date.now(), "Released by the user after review; the outcome was never confirmed.", runId).changes);
  if (changed) { releaseWorkspaceWriter(runId); log("info", "workspace.released_by_user", { runId, operations: changed }); }
  return changed;
}
export function operationsForRun(runId: string) {
  return schema().prepare("SELECT id,tool,state,started,ended,detail FROM tool_operations WHERE run_id=? ORDER BY started,id").all(runId) as { id: string; tool: string; state: string; started: number; ended: number | null; detail: string }[];
}

/** An action that outlived its tool call (a background process) settles its operation when it has ended. */
export function settleOperation(id: string, unknown: boolean, detail: string) {
  schema().prepare("UPDATE tool_operations SET state=?,ended=?,detail=? WHERE id=? AND state='executing'").run(unknown ? "outcome_unknown" : "completed", Date.now(), detail, id);
}

const actions = new Set(["write_file", "edit_file", "generate_image", "run_command", "mcp_call", "ensure_runtime", "install_skill", "install_mcp_server", "verify_task"]);

/** `holdOperation`: the action keeps running after this call returns (a background process). Its operation stays
 * executing, so the run keeps the writer and an identical action is not replayed, until settleOperation. */
export async function runToolOperation<T extends { result: unknown; holdOperation?: (id: string) => void }>(name: string, args: Record<string, unknown>, runId: string | undefined, root: string, perform: () => Promise<T>,
  wait: { signal?: AbortSignal; progress?: (detail: string) => void; until?: number } = {}): Promise<T> {
  if (!actions.has(name) || !runId) return perform();
  const scope = await waitForWorkspaceWriter(runId, root, wait.signal, wait.progress, wait.until);
  const store = schema(), id = randomUUID();
  // Arguments can contain private data: persist a fingerprint, never a second raw copy.
  const inputHash = createHash("sha256").update(JSON.stringify({ name, args })).digest("hex");
  const uncertain = store.prepare("SELECT id FROM tool_operations WHERE scope=? AND tool=? AND input_hash=? AND state IN ('executing','outcome_unknown') LIMIT 1").get(scope, name, inputHash);
  if (uncertain) throw new Error("The same operation has an unknown outcome. Inspect the original result; automatic replay is blocked.");
  store.prepare("INSERT INTO tool_operations(id,run_id,scope,tool,input_hash,state,started) VALUES (?,?,?,?,?,'executing',?)").run(id, runId, scope, name, inputHash, Date.now());
  try {
    const outcome = await perform();
    if (outcome.holdOperation) {
      // The marker and pid let lib/db.ts settle the operation after the app that ran the process died.
      const pid = (outcome.result as { pid?: unknown } | null)?.pid;
      store.prepare("UPDATE tool_operations SET detail=? WHERE id=?").run(`${BACKGROUND_OPERATION}${typeof pid === "number" ? ` (pid ${pid})` : ""}; it is stopped when its run ends.`, id);
      outcome.holdOperation(id);
      return outcome;
    }
    const value = outcome.result as { terminationError?: string; error?: string; verification?: { terminationError?: string }; results?: { evidence?: { terminationError?: string } }[] } | null;
    const unknown = Boolean(value?.terminationError || value?.verification?.terminationError || (name === "verify_task" && value?.results?.some(check => check.evidence?.terminationError)));
    store.prepare("UPDATE tool_operations SET state=?,ended=?,detail=? WHERE id=?").run(unknown ? "outcome_unknown" : "completed", Date.now(), unknown ? "Process termination was not confirmed; writer ownership retained." : "Action returned; consult its recorded result for success or failure.", id);
    return outcome;
  } catch (error) {
    // File primitives perform bounded atomic local actions; their errors are definitive, and so is an action that failed
    // before it started anything. Network/shell failures may occur after dispatch and must not be replayed blindly.
    const before = error instanceof ActionNotStarted, definitive = before || name === "write_file" || name === "edit_file";
    store.prepare("UPDATE tool_operations SET state=?,ended=?,detail=? WHERE id=?").run(definitive ? "failed" : "outcome_unknown", Date.now(),
      before ? "Action failed before it started; nothing ran." : definitive ? "Local action failed; read the file before retrying." : "Action interrupted or failed after intent was recorded. Its outcome needs review.", id);
    throw error;
  }
}
