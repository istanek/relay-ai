import { createHash, randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { sep } from "node:path";
import { db, getRun } from "./db";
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

export function acquireWorkspaceWriter(runId: string, root: string) {
  const store = schema(), scope = canonical(root);
  store.exec("SAVEPOINT workspace_writer");
  try {
    // Acquire SQLite's write lock before inspecting owners (also across processes).
    store.prepare("UPDATE workspace_write_owners SET acquired=acquired WHERE scope=?").run(scope);
    recoverWorkspaceWriters();
    const owners = store.prepare("SELECT scope,run_id FROM workspace_write_owners").all() as { scope: string; run_id: string }[];
    const conflict = owners.find(owner => owner.run_id !== runId && overlaps(owner.scope, scope));
    if (conflict) throw new Error(`Workspace is reserved by run ${conflict.run_id}. Wait for it to finish. If its outcome is uncertain, review and resolve that operation before another writer starts.`);
    if (getRun(runId)?.status !== "running") throw new Error("A workspace action requires an active run.");
    store.prepare("INSERT OR IGNORE INTO workspace_write_owners VALUES (?,?,?)").run(scope, runId, Date.now());
    store.exec("RELEASE workspace_writer");
    return scope;
  } catch (error) { store.exec("ROLLBACK TO workspace_writer; RELEASE workspace_writer"); throw error; }
}

export function releaseWorkspaceWriter(runId: string) {
  const store = schema();
  // A dead/terminal parent does not prove its descendants or remote action stopped.
  if (store.prepare("SELECT 1 FROM tool_operations WHERE run_id=? AND state IN ('executing','outcome_unknown') LIMIT 1").get(runId)) return false;
  store.prepare("DELETE FROM workspace_write_owners WHERE run_id=?").run(runId);
  return true;
}

export function operationsForRun(runId: string) {
  return schema().prepare("SELECT id,tool,state,started,ended,detail FROM tool_operations WHERE run_id=? ORDER BY started,id").all(runId) as { id: string; tool: string; state: string; started: number; ended: number | null; detail: string }[];
}

const actions = new Set(["write_file", "edit_file", "generate_image", "run_command", "mcp_call", "ensure_runtime", "install_skill", "install_mcp_server", "verify_task"]);

export async function runToolOperation<T extends { result: unknown }>(name: string, args: Record<string, unknown>, runId: string | undefined, root: string, perform: () => Promise<T>): Promise<T> {
  if (!actions.has(name) || !runId) return perform();
  const store = schema(), scope = acquireWorkspaceWriter(runId, root), id = randomUUID();
  // Arguments can contain private data: persist a fingerprint, never a second raw copy.
  const inputHash = createHash("sha256").update(JSON.stringify({ name, args })).digest("hex");
  const uncertain = store.prepare("SELECT id FROM tool_operations WHERE scope=? AND tool=? AND input_hash=? AND state IN ('executing','outcome_unknown') LIMIT 1").get(scope, name, inputHash);
  if (uncertain) throw new Error("The same operation has an unknown outcome. Inspect the original result; automatic replay is blocked.");
  store.prepare("INSERT INTO tool_operations(id,run_id,scope,tool,input_hash,state,started) VALUES (?,?,?,?,?,'executing',?)").run(id, runId, scope, name, inputHash, Date.now());
  try {
    const outcome = await perform();
    const value = outcome.result as { terminationError?: string; error?: string; verification?: { terminationError?: string }; results?: { evidence?: { terminationError?: string } }[] } | null;
    const unknown = Boolean(value?.terminationError || value?.verification?.terminationError || (name === "verify_task" && value?.results?.some(check => check.evidence?.terminationError)));
    store.prepare("UPDATE tool_operations SET state=?,ended=?,detail=? WHERE id=?").run(unknown ? "outcome_unknown" : "completed", Date.now(), unknown ? "Process termination was not confirmed; writer ownership retained." : "Action returned; consult its recorded result for success or failure.", id);
    return outcome;
  } catch (error) {
    // File primitives perform bounded atomic local actions; their errors are definitive.
    // Network/shell failures may occur after dispatch and must not be replayed blindly.
    const definitive = name === "write_file" || name === "edit_file";
    store.prepare("UPDATE tool_operations SET state=?,ended=?,detail=? WHERE id=?").run(definitive ? "failed" : "outcome_unknown", Date.now(), definitive ? "Local action failed; read the file before retrying." : "Action interrupted or failed after intent was recorded. Its outcome needs review.", id);
    throw error;
  }
}
