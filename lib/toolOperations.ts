import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { sep } from "node:path";
import { BACKGROUND_OPERATION, db, getConversation, getRun } from "./db";
import { ActionNotStarted, NO_ACCEPTANCE_CHECKS } from "./failures";
import { toolExecutionPolicy } from "./toolExecutionPolicy";
import { imageGenerationFailure } from "./imageGenerationError";
import { boundedNumber } from "./limits";
import { log } from "./log";
import { ensureWorkspace } from "./workspace";
import { settledCancelledImageOperations } from "./cancelledImageOperations";
import { assertRunMayAct } from "./runLifecycle";
import { taskTransaction } from "./taskSchema";
import { operationEffects } from "./operationEffects";
import { currentProcessOwner, runOwnerAlive } from "./processOwner";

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
  const columns = new Set((store.prepare("PRAGMA table_info(tool_operations)").all() as { name: string }[]).map(row => row.name));
  if (!columns.has("dispatch_state")) store.exec("ALTER TABLE tool_operations ADD COLUMN dispatch_state TEXT NOT NULL DEFAULT ''");
  if (!columns.has("local_settled")) store.exec("ALTER TABLE tool_operations ADD COLUMN local_settled INTEGER NOT NULL DEFAULT 0");
  if (!columns.has("local_write_started")) store.exec("ALTER TABLE tool_operations ADD COLUMN local_write_started INTEGER NOT NULL DEFAULT 0");
  store.exec(`CREATE TABLE IF NOT EXISTS background_operation_handoffs (
    source_operation_id TEXT PRIMARY KEY REFERENCES tool_operations(id) ON DELETE CASCADE,
    target_operation_id TEXT NOT NULL UNIQUE REFERENCES tool_operations(id) ON DELETE CASCADE,
    child_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    parent_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    pid INTEGER NOT NULL, created INTEGER NOT NULL)`);
  return store;
}

/** A terminal run plus definitive operation results is sufficient to release an
 * abandoned owner. Dead PIDs, missing runs and elapsed time alone never are. */
export function recoverWorkspaceWriters() {
  const store = schema();
  recoverRejectedVerifications(store);
  recoverCancelledImages(store);
  return store.prepare(`DELETE FROM workspace_write_owners
    WHERE EXISTS (SELECT 1 FROM runs WHERE runs.id=workspace_write_owners.run_id AND runs.status<>'running')
    AND NOT EXISTS (SELECT 1 FROM tool_operations WHERE tool_operations.run_id=workspace_write_owners.run_id AND tool_operations.state IN ('executing','outcome_unknown'))`).run().changes;
}

const REMOTE_IMAGE_UNKNOWN = "Image generation stopped locally; no further workspace write can occur. The provider may still finish or charge for the request. It was not retried.";

function recoverCancelledImages(store: ReturnType<typeof schema>) {
  const candidates = store.prepare("SELECT id FROM tool_operations WHERE tool='generate_image' AND state='outcome_unknown' AND ended IS NOT NULL").all() as { id: string }[];
  for (const { id } of candidates) {
    if (!settledCancelledImageOperations(store, [id])) continue;
    store.prepare("UPDATE tool_operations SET state='remote_outcome_unknown',detail=? WHERE id=? AND state='outcome_unknown'").run(REMOTE_IMAGE_UNKNOWN, id);
  }
}

/** Older versions recorded this precondition as an uncertain effect. Only repair
 * a terminal owner with one unambiguous operation/result pair proving that no
 * check started. Generic errors, missing evidence and live operations stay held. */
function recoverRejectedVerifications(store: ReturnType<typeof schema>) {
  const candidates = store.prepare(`SELECT o.id,o.run_id,o.started,o.ended FROM tool_operations o
    JOIN runs r ON r.id=o.run_id JOIN workspace_write_owners w ON w.run_id=o.run_id
    WHERE r.status<>'running' AND o.tool='verify_task' AND o.state='outcome_unknown' AND o.ended IS NOT NULL
    AND (SELECT count(*) FROM tool_operations other WHERE other.run_id=o.run_id AND other.tool='verify_task')=1
    AND (SELECT count(*) FROM messages m WHERE m.run_id=o.run_id AND m.role='tool' AND m.name='verify_task')=1`)
    .all() as { id: string; run_id: string; started: number; ended: number }[];
  for (const operation of candidates) {
    const message = store.prepare("SELECT state,content,detail,created FROM messages WHERE run_id=? AND role='tool' AND name='verify_task'").get(operation.run_id) as { state: string; content: string; detail: string; created: number };
    if (message.state !== "error" || message.created < operation.ended || operation.ended < operation.started || message.detail !== NO_ACCEPTANCE_CHECKS) continue;
    let result: { error?: unknown; cancelled?: unknown };
    try { result = JSON.parse(message.content); } catch { continue; }
    if (result?.error !== NO_ACCEPTANCE_CHECKS || result.cancelled === true) continue;
    store.prepare("UPDATE tool_operations SET state='failed',detail=? WHERE id=? AND state='outcome_unknown'")
      .run("Recovered a recorded preflight refusal: no acceptance checks were defined and no check or command was started. Original tool error is preserved.", operation.id);
    log("info", "workspace.preflight_recovered", { runId: operation.run_id, operationId: operation.id });
  }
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
    assertRunMayAct(store, runId);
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
export async function waitForWorkspaceWriter(runId: string, root: string, signal?: AbortSignal, progress?: (detail: string) => void, until?: number, admit?: () => string): Promise<string> {
  const started = Date.now();
  const limit = Math.min(boundedNumber(process.env.AGENT_WRITER_WAIT_MS, 60_000, 0, 600_000), until === undefined ? Infinity : Math.max(0, until - started));
  for (;;) {
    signal?.throwIfAborted();
    try { return admit ? admit() : acquireWorkspaceWriter(runId, root); }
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
  const run = getRun(runId);
  if (!run) throw new Error("No such run.");
  if (run.status === "running") throw new Error("Stop the running agent and wait for it to finish before reviewing and releasing its actions.");
  if (store.prepare("SELECT 1 FROM tool_operations WHERE run_id=? AND state='executing' LIMIT 1").get(runId)) {
    const owner = store.prepare("SELECT owner_pid,owner_instance,owner_started FROM runs WHERE id=?").get(runId) as { owner_pid: number; owner_instance: string; owner_started: string };
    const alive = runOwnerAlive(owner);
    if (alive) throw new Error("An operation is still executing in its owning app. Stop it there and wait for confirmation before releasing this workspace.");
  }
  const changed = Number(store.prepare(`UPDATE tool_operations SET state='reviewed', ended=COALESCE(ended, ?), detail=?
    WHERE run_id=? AND state IN ('executing','outcome_unknown')`).run(Date.now(), "Released by the user after review; the outcome was never confirmed.", runId).changes);
  if (changed) { releaseWorkspaceWriter(runId); log("info", "workspace.released_by_user", { runId, operations: changed }); }
  return changed;
}

/** Local UI only: never attach another chat's title or history to model context. */
export function workspaceBlockers(runId: string) {
  const run = getRun(runId);
  if (!run) return [];
  const store = schema(), scope = canonical(run.workspace);
  recoverWorkspaceWriters();
  const owners = store.prepare("SELECT scope,run_id FROM workspace_write_owners").all() as { scope: string; run_id: string }[];
  return owners.filter(owner => owner.run_id !== runId && overlaps(owner.scope, scope)).map(owner => {
    const heldRun = getRun(owner.run_id);
    return { runId: owner.run_id, conversationId: heldRun?.conversation_id ?? null, title: heldRun ? chatName(heldRun.conversation_id).slice(0, 160) : "Unavailable earlier chat",
      status: heldRun?.status ?? "unknown", operations: operationsForRun(owner.run_id).filter(operation => ["executing", "outcome_unknown"].includes(operation.state)) };
  });
}
export function operationsForRun(runId: string) {
  return schema().prepare("SELECT id,tool,state,started,ended,detail,dispatch_state,local_settled,local_write_started FROM tool_operations WHERE run_id=? ORDER BY started,id").all(runId) as { id: string; tool: string; state: string; started: number; ended: number | null; detail: string; dispatch_state: string; local_settled: number; local_write_started: number }[];
}

/** An action that outlived its tool call (a background process) settles its operation when it has ended. */
export function settleOperation(id: string, unknown: boolean, detail: string) {
  schema().prepare("UPDATE tool_operations SET state=?,ended=?,detail=? WHERE id=? AND state='executing'").run(unknown ? "outcome_unknown" : "completed", Date.now(), detail, id);
}

/** Transfer only already-running, app-owned coding processes. The child keeps its provenance;
 * the parent gets a linked executing operation and the writer in the same transaction. */
export function handoffCodingBackgroundOperations(childRunId: string, parentRunId: string,
  processes: { operationId: string; pid: number }[]): { sourceOperationId: string; targetOperationId: string }[] {
  if (!processes.length) return [];
  const store = schema(), owner = currentProcessOwner();
  return taskTransaction(store, () => {
    assertRunMayAct(store, childRunId); assertRunMayAct(store, parentRunId);
    if (!store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='coding_workers'").get()) throw new Error("Background handoff requires a recorded coding worker.");
    const relationship = store.prepare(`SELECT c.workspace AS child_workspace,p.workspace AS parent_workspace FROM coding_workers w
      JOIN task_attempts a ON a.run_id=w.run_id JOIN task_attempts b ON b.run_id=w.parent_run_id
      JOIN runs c ON c.id=w.run_id JOIN runs p ON p.id=w.parent_run_id
      WHERE w.run_id=? AND w.parent_run_id=? AND a.parent_run_id=p.id AND a.task_id=w.task_id AND b.task_id=w.task_id AND b.parent_run_id IS NULL
        AND c.owner_pid=? AND p.owner_pid=? AND c.owner_instance=? AND p.owner_instance=?`).get(childRunId, parentRunId,
      process.pid, process.pid, owner.instance, owner.instance) as { child_workspace: string; parent_workspace: string } | undefined;
    if (!relationship || canonical(relationship.child_workspace) !== canonical(relationship.parent_workspace)) throw new Error("Background handoff requires this app's active coding child and parent in the same workspace.");
    const scope = canonical(relationship.child_workspace);
    if (!store.prepare("SELECT 1 FROM workspace_write_owners WHERE scope=? AND run_id=?").get(scope, childRunId)) throw new Error("The coding child no longer owns its workspace.");
    const unique = new Set(processes.map(item => item.operationId));
    if (unique.size !== processes.length || processes.some(item => !Number.isSafeInteger(item.pid) || item.pid <= 0)) throw new Error("Invalid background handoff process identity.");
    const active = store.prepare("SELECT id,tool,state,scope,input_hash,detail FROM tool_operations WHERE run_id=? AND state IN ('executing','outcome_unknown')")
      .all(childRunId) as { id: string; tool: string; state: string; scope: string; input_hash: string; detail: string }[];
    if (active.length !== processes.length || active.some(operation => {
      const live = processes.find(item => item.operationId === operation.id);
      return !live || operation.tool !== "run_command" || operation.state !== "executing" || operation.scope !== scope
        || !operation.detail.startsWith(`${BACKGROUND_OPERATION} (pid ${live.pid});`);
    })) throw new Error("The worker has an unowned or uncertain operation; background handoff was refused.");
    // Do not hide an earlier parent operation behind the transferred writer.
    if (store.prepare("SELECT 1 FROM tool_operations WHERE run_id=? AND state IN ('executing','outcome_unknown')").get(parentRunId)) throw new Error("The parent has an unsettled operation; background handoff was refused.");
    const now = Date.now(), transferred = active.map(operation => {
      const targetOperationId = randomUUID(), live = processes.find(item => item.operationId === operation.id)!;
      store.prepare("INSERT INTO tool_operations(id,run_id,scope,tool,input_hash,state,started,detail) VALUES (?,?,?,'run_command',?,'executing',?,?)")
        .run(targetOperationId, parentRunId, scope, operation.input_hash, now,
          `${BACKGROUND_OPERATION} (pid ${live.pid}); transferred from coding worker ${childRunId}, operation ${operation.id}; stops with the coordinator.`);
      store.prepare("INSERT INTO background_operation_handoffs VALUES (?,?,?,?,?,?)").run(operation.id, targetOperationId, childRunId, parentRunId, live.pid, now);
      store.prepare("UPDATE tool_operations SET state='transferred',ended=?,detail=? WHERE id=? AND state='executing'")
        .run(now, `Live background process transferred to coordinator ${parentRunId}, operation ${targetOperationId}; it has not stopped.`, operation.id);
      return { sourceOperationId: operation.id, targetOperationId };
    });
    store.prepare("UPDATE workspace_write_owners SET run_id=?,acquired=? WHERE scope=? AND run_id=?").run(parentRunId, now, scope, childRunId);
    return transferred;
  });
}

/** `holdOperation`: the action keeps running after this call returns (a background process). Its operation stays
 * executing, so the run keeps the writer and an identical action is not replayed, until settleOperation. */
export async function runToolOperation<T extends { result: unknown; holdOperation?: (id: string) => void }>(name: string, args: Record<string, unknown>, runId: string | undefined, root: string, perform: () => Promise<T>,
  wait: { signal?: AbortSignal; progress?: (detail: string) => void; until?: number; admit?: () => void } = {}): Promise<T> {
  if (!toolExecutionPolicy(name).tracksWorkspaceOperation || !runId) return perform();
  const store = schema(), id = randomUUID();
  // Arguments can contain private data: persist a fingerprint, never a second raw copy.
  const inputHash = createHash("sha256").update(JSON.stringify({ name, args })).digest("hex");
  await waitForWorkspaceWriter(runId, root, wait.signal, wait.progress, wait.until, () => taskTransaction(store, () => {
    wait.signal?.throwIfAborted();
    assertRunMayAct(store, runId);
    const scope = acquireWorkspaceWriter(runId, root);
    const prior = store.prepare("SELECT run_id,state,ended FROM tool_operations WHERE scope=? AND tool=? AND input_hash=? AND state IN ('executing','outcome_unknown','remote_outcome_unknown')").all(scope, name, inputHash) as { run_id: string; state: string; ended: number | null }[];
    const uncertain = prior.some(operation => operation.state !== "remote_outcome_unknown" || !explicitImageRetry(store, runId, operation));
    if (uncertain) throw new Error("The same operation has an unknown outcome. Inspect the original result; automatic replay is blocked.");
    wait.admit?.();
    store.prepare("INSERT INTO tool_operations(id,run_id,scope,tool,input_hash,state,started) VALUES (?,?,?,?,?,'executing',?)").run(id, runId, scope, name, inputHash, Date.now());
    return scope;
  }));
  let invoked = false;
  try {
    wait.signal?.throwIfAborted();
    assertRunMayAct(store, runId);
    invoked = true;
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
    store.prepare("UPDATE tool_operations SET state=?,ended=?,detail=?,local_settled=? WHERE id=?").run(unknown ? "outcome_unknown" : "completed", Date.now(), unknown ? "Process termination was not confirmed; writer ownership retained." : "Action returned; consult its recorded result for success or failure.", unknown ? 0 : 1, id);
    return outcome;
  } catch (error) {
    // File primitives perform bounded atomic local actions; their errors are definitive, and so is an action that failed
    // before it started anything. Network/shell failures may occur after dispatch and must not be replayed blindly.
    const imageFailure = name === "generate_image" ? imageGenerationFailure(error) : null;
    const effects = name === "generate_image" ? operationEffects(error) : null;
    if (effects?.localExecutionSettled) {
      const uncertain = effects.dispatch === "dispatched_unknown" || effects.dispatch === "succeeded";
      const detail = uncertain ? "Image execution settled locally; no future workspace write can occur. The remote request may have completed or been charged; automatic replay is blocked."
        : effects.dispatch === "not_dispatched" ? "Image request was not dispatched; no provider or workspace effect occurred." : "The image service rejected the request; no local image write occurred.";
      store.prepare("UPDATE tool_operations SET state=?,ended=?,detail=?,dispatch_state=?,local_settled=1,local_write_started=? WHERE id=?")
        .run(uncertain ? "remote_outcome_unknown" : "failed", Date.now(), detail, effects.dispatch, effects.localWriteStarted ? 1 : 0, id);
      throw error;
    }
    const locallyStoppedImage = imageFailure?.code === "cancelled" && ["dispatch", "reading_response", "downloading", "decoding"].includes(imageFailure.stage);
    const before = !invoked || error instanceof ActionNotStarted || imageFailure?.stage === "configuration",
      definitive = before || name === "write_file" || name === "edit_file";
    store.prepare("UPDATE tool_operations SET state=?,ended=?,detail=?,local_settled=? WHERE id=?").run(locallyStoppedImage ? "remote_outcome_unknown" : definitive ? "failed" : "outcome_unknown", Date.now(),
      locallyStoppedImage ? REMOTE_IMAGE_UNKNOWN : before ? "Action failed before it started; nothing ran." : definitive ? "Local action failed; read the file before retrying." : "Action interrupted or failed after intent was recorded. Its outcome needs review.", definitive || locallyStoppedImage ? 1 : 0, id);
    throw error;
  }
}

/** Only a later explicit chat request may retry a remotely uncertain image.
 * A specialist may act for that new request, but creating another worker under
 * the original root is not user authorization. Scheduler/worker prompts alone
 * never grant a retry. All ancestry is server-owned and bounded. */
function explicitImageRetry(store: ReturnType<typeof schema>, runId: string, prior: { run_id: string; ended: number | null }) {
  if (prior.run_id === runId || prior.ended === null) return false;
  const previous = getRun(prior.run_id);
  if (!previous || previous.status === "running" || previous.ended === null) return false;
  const root = imageRequestRoot(store, runId, true), previousRoot = imageRequestRoot(store, prior.run_id, false);
  if (!root || !previousRoot || root.id === previousRoot.id || root.started < prior.ended) return false;
  return Boolean(store.prepare(`SELECT 1 FROM messages WHERE run_id=? AND role='user' AND created>=?
    AND conversation_id=(SELECT conversation_id FROM runs WHERE id=?)
    AND NOT EXISTS (SELECT 1 FROM scheduled_task_runs WHERE run_id=?)
    AND NOT EXISTS (SELECT 1 FROM delegated_runs WHERE run_id=?) LIMIT 1`).get(root.id, root.started, root.id, root.id, root.id));
}

function imageRequestRoot(store: ReturnType<typeof schema>, runId: string, active: boolean): { id: string; started: number } | null {
  const visited = new Set<string>();
  for (let depth = 0; depth < 32; depth++) {
    if (visited.has(runId)) return null;
    visited.add(runId);
    const row = store.prepare(`SELECT r.id,r.started,r.status,a.run_id AS bound,a.parent_run_id AS task_parent,d.parent_run_id AS delegated_parent
      FROM runs r LEFT JOIN task_attempts a ON a.run_id=r.id LEFT JOIN delegated_runs d ON d.run_id=r.id WHERE r.id=?`).get(runId) as {
        id: string; started: number; status: string; bound: string | null; task_parent: string | null; delegated_parent: string | null;
      } | undefined;
    if (!row || (active && (row.status !== "running" || !row.bound)) || (row.task_parent && row.delegated_parent && row.task_parent !== row.delegated_parent)) return null;
    const parent = row.task_parent || row.delegated_parent;
    if (!parent) return { id: row.id, started: row.started };
    runId = parent;
  }
  return null;
}
