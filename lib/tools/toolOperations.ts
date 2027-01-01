import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { BACKGROUND_OPERATION, db, getConversation, getRun } from "../storage/db";
import { ActionNotStarted, NO_ACCEPTANCE_CHECKS } from "./failures";
import { toolExecutionPolicy } from "./toolRegistry";
import { boundedNumber } from "../platform/limits";
import { log } from "../platform/log";
import { ensureWorkspace } from "./workspace";
import { settledCancelledImageOperations } from "./cancelledImageOperations";
import { assertRunMayAct } from "../agent/runLifecycle";
import { taskTransaction } from "../storage/taskSchema";
import { operationEffects, withOperationCommitScope, type OperationResource } from "./operationEffects";
import { runOwnerAlive } from "../platform/processOwner";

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
  if (!columns.has("resource_kind")) store.exec("ALTER TABLE tool_operations ADD COLUMN resource_kind TEXT NOT NULL DEFAULT ''");
  if (!columns.has("resource_pid")) store.exec("ALTER TABLE tool_operations ADD COLUMN resource_pid INTEGER");
  if (!columns.has("resource_started")) store.exec("ALTER TABLE tool_operations ADD COLUMN resource_started TEXT NOT NULL DEFAULT ''");
  if (!columns.has("resource_host_pid")) store.exec("ALTER TABLE tool_operations ADD COLUMN resource_host_pid INTEGER");
  if (!columns.has("resource_host_started")) store.exec("ALTER TABLE tool_operations ADD COLUMN resource_host_started TEXT NOT NULL DEFAULT ''");
  if (!columns.has("resource_role")) store.exec("ALTER TABLE tool_operations ADD COLUMN resource_role TEXT NOT NULL DEFAULT ''");
  if (!columns.has("lifecycle_version")) store.exec("ALTER TABLE tool_operations ADD COLUMN lifecycle_version INTEGER NOT NULL DEFAULT 0");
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
  const candidates = store.prepare("SELECT id FROM tool_operations WHERE lifecycle_version=0 AND tool='generate_image' AND state='outcome_unknown' AND ended IS NOT NULL").all() as { id: string }[];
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
    WHERE r.status<>'running' AND o.lifecycle_version=0 AND o.tool='verify_task' AND o.state='outcome_unknown' AND o.ended IS NOT NULL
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

/**
 * What one write of a teammate with assigned files reserves: that file, not the workspace. Such a teammate can write
 * nothing else (assertSpecialistWrite in tools.ts) and no two teammates of a batch are assigned the same file
 * (delegation.ts), so several of them work in one workspace at the same time. The file's scope lies under the
 * workspace's, so a run that reserves the whole workspace and a teammate's write still exclude each other.
 *
 * One file is one reservation by any spelling of its name (2026-12-18). Until then the name was taken as written and
 * lower-cased on Windows only. A Mac's usual file system keeps a name's case and Unicode form and tells neither
 * apart, so there "Notes.md" and "notes.md", or a composed and a decomposed "é", were one file and two reservations:
 * teammates of two chats could write it at the same time. The part of the path below the workspace is now folded on
 * every system (fileSpelling). Where the file system does tell such names apart (Linux, and Windows for the Unicode
 * form), two files that differ only so take turns: a wait, and nothing lost. A "./" before the name, ".." and either
 * separator were already one (resolve and relative). The workspace's own path is compared as before (canonical).
 */
function fileScope(root: string, file: string): string {
  const inside = relative(resolve(root), resolve(root, file));
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) {
    throw new ActionNotStarted("The file to reserve is not inside the workspace; nothing was written.");
  }
  const scope = join(canonical(root), fileSpelling(inside));
  return process.platform === "win32" ? scope.toLowerCase() : scope;
}
/** A name without what a file system may ignore: its Unicode form, then its case (upper first, so that "ß" and "SS",
 * or a final and a medial sigma, are one), then the form again, which a change of case can alter. */
const fileSpelling = (inside: string) => inside.normalize("NFD").toUpperCase().toLowerCase().normalize("NFD");

/**
 * `file`: reserve that one file instead of the workspace (fileScope). The scope returned is the workspace's, which the
 * operation is recorded under either way.
 */
export function acquireWorkspaceWriter(runId: string, root: string, file?: string) {
  const store = schema(), scope = canonical(root), lease = file ? fileScope(root, file) : scope;
  store.exec("SAVEPOINT workspace_writer");
  try {
    // Acquire SQLite's write lock before inspecting owners (also across processes).
    store.prepare("UPDATE workspace_write_owners SET acquired=acquired WHERE scope=?").run(lease);
    recoverWorkspaceWriters();
    // A returned but unsettled effect cannot admit another writer merely
    // because it belongs to this same attempt. Managed executing background
    // processes remain usable; only an explicitly uncertain local result blocks.
    const uncertain = store.prepare("SELECT scope FROM tool_operations WHERE run_id=? AND state='outcome_unknown' AND local_settled=0").all(runId) as { scope: string }[];
    if (uncertain.some(operation => overlaps(operation.scope, scope))) throw new ActionNotStarted(
      "An earlier operation in this run has an unknown outcome and its local execution has not settled. No new workspace write was started; wait for termination proof before continuing.");
    const owners = store.prepare("SELECT scope,run_id FROM workspace_write_owners").all() as { scope: string; run_id: string }[];
    const conflict = owners.find(owner => owner.run_id !== runId && overlaps(owner.scope, lease));
    if (conflict) throw busy(conflict.run_id, runId);
    assertRunMayAct(store, runId);
    store.prepare("INSERT OR IGNORE INTO workspace_write_owners VALUES (?,?,?)").run(lease, runId, Date.now());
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
  let waits = false;
  const limit = Math.min(boundedNumber(process.env.AGENT_WRITER_WAIT_MS, 60_000, 0, 600_000), until === undefined ? Infinity : Math.max(0, until - started));
  for (;;) {
    signal?.throwIfAborted();
    try {
      const lease = admit ? admit() : acquireWorkspaceWriter(runId, root);
      // The wait is over and the action begins, so its step stops saying what it waits for.
      if (waits) progress?.("");
      return lease;
    } catch (error) {
      if (!(error instanceof WorkspaceBusyError) || !error.waitable) throw error;
      const waited = Date.now() - started;
      if (waited >= limit) {
        log("warn", "workspace.busy", { runId, ownerRunId: error.ownerRunId, waitedMs: waited });
        throw new WorkspaceBusyError(`Workspace busy: ${error.who} was still changing files in this workspace after a ${Math.round(waited / 1000)} s wait, so this action was not run. Do not repeat it right away: continue with work that changes no files, or tell the user it can continue once that chat has finished.`,
          { runId: error.ownerRunId, waitable: false, who: error.who, title: error.title });
      }
      waits = true;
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
  if (store.prepare(`SELECT 1 FROM tool_operations WHERE run_id=? AND lifecycle_version>=1 AND local_settled=0
    AND state IN ('executing','outcome_unknown') AND resource_kind='' LIMIT 1`).get(runId)) {
    throw new Error("Local execution has no termination evidence. Reviewing its result cannot release the workspace until local execution is confirmed stopped.");
  }
  // Reviewing an external result is not proof that a local writer stopped. In
  // particular, the app can die before its job host/group finishes cleanup.
  const resources = store.prepare(`SELECT resource_kind,resource_pid,resource_started,resource_host_pid,resource_host_started FROM tool_operations
    WHERE run_id=? AND state IN ('executing','outcome_unknown') AND local_settled=0 AND resource_kind<>''`).all(runId) as
    { resource_kind: string; resource_pid: number | null; resource_started: string; resource_host_pid: number | null; resource_host_started: string }[];
  for (const resource of resources) {
    let gone = false;
    if (resource.resource_kind === "posix-process-group" && resource.resource_pid) {
      try { process.kill(-resource.resource_pid, 0); }
      catch (error) { gone = (error as NodeJS.ErrnoException).code === "ESRCH"; }
    } else if (resource.resource_kind === "windows-job" && resource.resource_host_pid && resource.resource_pid) {
      gone = !runOwnerAlive({ owner_pid: resource.resource_host_pid, owner_started: resource.resource_host_started })
        && !runOwnerAlive({ owner_pid: resource.resource_pid, owner_started: resource.resource_started });
    }
    if (!gone) throw new Error("A local process may still be writing. Reviewing its result cannot release the workspace until process termination is confirmed.");
  }
  if (store.prepare("SELECT 1 FROM tool_operations WHERE run_id=? AND state='executing' LIMIT 1").get(runId)) {
    const owner = store.prepare("SELECT owner_pid,owner_instance,owner_started FROM runs WHERE id=?").get(runId) as { owner_pid: number; owner_instance: string; owner_started: string };
    const alive = runOwnerAlive(owner);
    if (alive) throw new Error("An operation is still executing in its owning app. Stop it there and wait for confirmation before releasing this workspace.");
  }
  const changed = Number(store.prepare(`UPDATE tool_operations SET state='reviewed', ended=COALESCE(ended, ?), detail=detail || ?
    WHERE run_id=? AND state IN ('executing','outcome_unknown','remote_outcome_unknown')`).run(Date.now(), " Released by the user after review; the original uncertain outcome was not confirmed and the action was not repeated.", runId).changes);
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

export type { OperationResource } from "./operationEffects";
export function attachOperationResource(id: string, resource: OperationResource) {
  schema().prepare("UPDATE tool_operations SET resource_kind=?,resource_pid=?,resource_started=?,resource_host_pid=?,resource_host_started=?,resource_role=?,local_write_started=CASE WHEN ?>0 THEN 1 ELSE local_write_started END WHERE id=? AND state='executing'")
    .run(resource.kind, resource.pid, resource.started, resource.hostPid ?? null, resource.hostStarted ?? "", resource.role, resource.pid, id);
}
export function recordOperationDispatch(id: string) {
  const store = schema();
  taskTransaction(store, () => {
    const operation = store.prepare("SELECT run_id FROM tool_operations WHERE id=? AND state='executing'").get(id) as { run_id: string } | undefined;
    if (!operation) throw new ActionNotStarted("The operation is no longer executing; nothing was dispatched.");
    assertRunMayAct(store, operation.run_id);
    store.prepare("UPDATE tool_operations SET dispatch_state='dispatched_unknown' WHERE id=?").run(id);
  });
}

function operationHash(name: string, args: Record<string, unknown>) {
  // Previewing returned pixels changes presentation only. Keep the existing identity for uncertain writes.
  if (name === "mcp_call" && Object.hasOwn(args, "inspect")) {
    args = { ...args };
    delete args.inspect;
  }
  return createHash("sha256").update(JSON.stringify({ name, args })).digest("hex");
}

/** Browser requests can leave the machine without owning a workspace writer.
 * Keep the effect receipt after Stop, independently of the cancelled tool result. */
export function recordExternalOperation(runId: string | undefined, root: string, name: string, args: Record<string, unknown>, detail: string) {
  if (!runId) return;
  const store = schema(), hash = operationHash(name, args), scope = canonical(root), now = Date.now();
  if (store.prepare("SELECT 1 FROM tool_operations WHERE run_id=? AND tool=? AND input_hash=? AND state='remote_outcome_unknown'").get(runId, name, hash)) return;
  store.prepare(`INSERT INTO tool_operations(id,run_id,scope,tool,input_hash,state,started,ended,detail,dispatch_state,local_settled,local_write_started)
    VALUES (?,?,?,?,?,'remote_outcome_unknown',?,?,?,'dispatched_unknown',1,0)`).run(randomUUID(), runId, scope, name, hash, now, now, detail.slice(0, 3000));
}

export function assertExternalOperationReplayAllowed(root: string, name: string, args: Record<string, unknown>) {
  if (schema().prepare("SELECT 1 FROM tool_operations WHERE scope=? AND tool=? AND input_hash=? AND state='remote_outcome_unknown' LIMIT 1").get(canonical(root), name, operationHash(name, args))) {
    throw new Error("This browser action previously sent a request before it was stopped; its remote outcome is unknown. Inspect the destination before repeating the action.");
  }
}

/** An action that outlived its tool call (a background process) settles its operation when it has ended. */
export function settleOperation(id: string, unknown: boolean, detail: string) {
  const store = schema();
  store.prepare("UPDATE tool_operations SET state=?,ended=?,detail=?,local_settled=? WHERE id=? AND state='executing'").run(unknown ? "outcome_unknown" : "completed", Date.now(), detail, unknown ? 0 : 1, id);
  const operation = store.prepare("SELECT run_id FROM tool_operations WHERE id=?").get(id) as { run_id: string } | undefined;
  if (operation) releaseWorkspaceWriter(operation.run_id);
}

/** `holdOperation`: the action keeps running after this call returns (a background process). Its operation stays
 * executing, so the run keeps the writer and an identical action is not replayed, until settleOperation. */
export async function runToolOperation<T extends { result: unknown; holdOperation?: (id: string) => void }>(name: string, args: Record<string, unknown>, runId: string | undefined, root: string, perform: () => Promise<T>,
  wait: { signal?: AbortSignal; progress?: (detail: string) => void; until?: number; admit?: () => void; file?: string } = {}): Promise<T> {
  let operationId: string | undefined;
  const execute = () => withOperationCommitScope({ runId, operationId, signal: wait.signal,
    ...(operationId ? { recordResource: (resource: OperationResource) => attachOperationResource(operationId!, resource) } : {}),
    ...(runId ? { assertMayAct: () => assertRunMayAct(db(), runId) } : {}) }, () => {
    wait.signal?.throwIfAborted();
    if (runId) assertRunMayAct(db(), runId);
    return perform();
  });
  const policy = toolExecutionPolicy(name);
  if (!policy.tracksWorkspaceOperation || !runId) return execute();
  const store = schema(), id = randomUUID();
  operationId = id;
  // Arguments can contain private data: persist a fingerprint, never a second raw copy.
  const inputHash = operationHash(name, args);
  await waitForWorkspaceWriter(runId, root, wait.signal, wait.progress, wait.until, () => taskTransaction(store, () => {
    wait.signal?.throwIfAborted();
    assertRunMayAct(store, runId);
    const scope = acquireWorkspaceWriter(runId, root, wait.file);
    const prior = store.prepare("SELECT run_id,state,ended FROM tool_operations WHERE scope=? AND tool=? AND input_hash=? AND state IN ('executing','outcome_unknown','remote_outcome_unknown')").all(scope, name, inputHash) as { run_id: string; state: string; ended: number | null }[];
    const uncertain = prior.some(operation => operation.state !== "remote_outcome_unknown" || name !== "generate_image" || !explicitImageRetry(store, runId, operation));
    if (uncertain) throw new Error("The same operation has an unknown outcome. Inspect the original result; automatic replay is blocked.");
    wait.admit?.();
    store.prepare("INSERT INTO tool_operations(id,run_id,scope,tool,input_hash,state,started,lifecycle_version) VALUES (?,?,?,?,?,'executing',?,1)").run(id, runId, scope, name, inputHash, Date.now());
    return scope;
  }));
  let invoked = false;
  try {
    wait.signal?.throwIfAborted();
    assertRunMayAct(store, runId);
    invoked = true;
    const outcome = await execute();
    if (outcome.holdOperation) {
      // The common launcher already journaled identity at launch. The adapter
      // retains the same identity if invoked without an operation scope.
      store.prepare("UPDATE tool_operations SET detail=? WHERE id=?").run(`${BACKGROUND_OPERATION}; it is stopped when its run ends.`, id);
      outcome.holdOperation(id);
      return outcome;
    }
    const value = outcome.result as { terminationError?: string; error?: string; verification?: { terminationError?: string }; results?: { evidence?: { terminationError?: string } }[] } | null;
    const unknown = Boolean(value?.terminationError || value?.verification?.terminationError || (name === "verify_task" && value?.results?.some(check => check.evidence?.terminationError)));
    store.prepare("UPDATE tool_operations SET state=?,ended=?,detail=?,local_settled=?,dispatch_state=CASE WHEN dispatch_state='dispatched_unknown' THEN 'succeeded' ELSE dispatch_state END WHERE id=?").run(unknown ? "outcome_unknown" : "completed", Date.now(), unknown ? "Process termination was not confirmed; writer ownership retained." : "Action returned; consult its recorded result for success or failure.", unknown ? 0 : 1, id);
    releaseWorkspaceWriter(runId);
    return outcome;
  } catch (error) {
    // File primitives perform bounded atomic local actions; their errors are definitive, and so is an action that failed
    // before it started anything. Network/shell failures may occur after dispatch and must not be replayed blindly.
    const effects = operationEffects(error);
    if (effects) {
      const uncertain = effects.dispatch === "dispatched_unknown" || effects.dispatch === "succeeded";
      // Only fixed host actions, never arbitrary IDs, raw arguments, stdout or endpoint strings.
      const probe = name === "mcp_call" && typeof args.tool === "string"
        && /^relay\.(?:unreal\.(?:preview|preflight)|blender\.(?:inspect|measure))$/.test(args.tool) ? args.tool : "";
      const prefix = probe ? probe + (error instanceof Error && /fetch failed/i.test(error.message) ? " (connection failed)" : "") + ". " : "";
      const detail = !effects.localExecutionSettled ? "Local execution termination is not confirmed; writer ownership retained."
        : uncertain ? "Local execution settled; no further adapter workspace write can occur. The external action may have completed; automatic replay of this operation is blocked."
        : effects.dispatch === "not_dispatched" ? effects.localWriteStarted ? "Local execution settled without an external dispatch. Inspect recorded files before retrying." : "Action failed before external dispatch or local writes; nothing was sent or written."
        : "The external service rejected the action; local execution settled.";
      store.prepare("UPDATE tool_operations SET state=?,ended=?,detail=?,dispatch_state=?,local_settled=?,local_write_started=? WHERE id=?")
        .run(!effects.localExecutionSettled ? "outcome_unknown" : uncertain ? "remote_outcome_unknown" : "failed", Date.now(),
          prefix + detail, effects.dispatch, effects.localExecutionSettled ? 1 : 0, effects.localWriteStarted ? 1 : 0, id);
      releaseWorkspaceWriter(runId);
      throw error;
    }
    const before = !invoked || error instanceof ActionNotStarted,
      definitive = before || policy.failureSettlement === "bounded-local";
    store.prepare("UPDATE tool_operations SET state=?,ended=?,detail=?,local_settled=? WHERE id=?").run(definitive ? "failed" : "outcome_unknown", Date.now(),
      before ? "Action failed before it started; nothing ran." : definitive ? "Local action failed; read the file before retrying." : "Action interrupted or failed after intent was recorded. Its outcome needs review.", definitive ? 1 : 0, id);
    releaseWorkspaceWriter(runId);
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
