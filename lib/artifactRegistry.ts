import { createHash } from "node:crypto";
import { lstatSync, readFileSync, statSync } from "node:fs";
import { normalize, relative, resolve } from "node:path";
import { db, getAgentState, getRun } from "./db";
import { taskContext } from "./taskCoordinator";
import { resolveInside } from "./workspace";

export type RegisteredArtifact = { runId: string; path: string; producer: string; sha256: string | null; bytes: number | null };
export type ArtifactRemoval = { runId: string; path: string; previousHash: string; previousBytes: number; reason: string };
const artifactKey = (path: string) => process.platform === "win32" ? normalize(path).replaceAll("\\", "/").toLowerCase() : normalize(path);
function store() {
  const handle = db();
  handle.exec(`CREATE TABLE IF NOT EXISTS run_artifacts (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, path TEXT NOT NULL,
    producer TEXT NOT NULL, sha256 TEXT, bytes INTEGER, recorded INTEGER NOT NULL,
    PRIMARY KEY(run_id,path))`);
  handle.exec(`CREATE TABLE IF NOT EXISTS run_artifact_scopes (
    run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, unresolved INTEGER NOT NULL)`);
  handle.exec(`CREATE TABLE IF NOT EXISTS run_artifact_removals (
    id INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, path TEXT NOT NULL,
    previous_hash TEXT NOT NULL, previous_bytes INTEGER NOT NULL, reason TEXT NOT NULL, recorded INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1)`);
  return handle;
}

/** Only an explicit, hash-bound declaration can retire a historical temporary output.
 * A missing file by itself remains a verification failure; this function never deletes a file. */
export function recordArtifactRemovals(runId: string, root: string, values: unknown, protectedPaths: readonly string[] = []): ArtifactRemoval[] {
  boundRoot(runId, root);
  if (!Array.isArray(values) || values.length > 32) throw new Error("Declare at most 32 removed output files.");
  const task = taskContext(runId), family = task ? store().prepare("SELECT run_id FROM task_attempts WHERE task_id=?").all(task.taskId) as { run_id: string }[] : [{ run_id: runId }];
  const required = family.flatMap(row => {
    const run = getRun(row.run_id); if (!run || resolve(run.workspace) !== resolve(root)) return [];
    return (getAgentState(run.conversation_id).contract?.checks ?? []).filter(check => ["file_exists", "file_contains", "browser"].includes(check.kind)
      && !/^https?:\/\//i.test(check.target)).map(check => check.target);
  });
  const protectedKeys = new Set([...protectedPaths, ...required].map(path => artifactKey(declaredArtifactPaths([path], root)[0])));
  const recorded = new Map(registeredArtifacts(runId, true, true).map(row => [artifactKey(row.path), row]));
  const existing = new Map(artifactRemovals(runId).map(row => [artifactKey(row.path), row]));
  const removals = values.map(value => {
    if (!value || typeof value !== "object" || typeof value.previous_hash !== "string" || !/^[a-f0-9]{64}$/i.test(value.previous_hash)
      || typeof value.reason !== "string" || !value.reason.trim() || value.reason.length > 500) throw new Error("A removed output needs path, its recorded previous_hash, and a short cleanup reason.");
    const path = declaredArtifactPaths([value.path], root)[0], key = artifactKey(path);
    if (protectedKeys.has(key)) throw new Error(`Cannot retire ${path}: it is required by the fixed contract or pinned project checks. Keep the check and report the blocker; do not create a placeholder.`);
    const prior = recorded.get(key);
    if (!prior?.sha256 || prior.bytes === null || prior.sha256.toLowerCase() !== value.previous_hash.toLowerCase()) throw new Error(`Cannot retire ${path}: previous_hash must match this task's recorded artifact. Unknown or changed artifacts remain required.`);
    assertArtifactAbsent(path, root);
    return existing.get(key) ?? { runId, path, previousHash: prior.sha256, previousBytes: prior.bytes, reason: value.reason.trim() };
  });
  // Validate the entire batch before writing any evidence.
  const statement = store().prepare("INSERT INTO run_artifact_removals (run_id,path,previous_hash,previous_bytes,reason,recorded) VALUES (?,?,?,?,?,?)");
  for (const removal of removals) if (!existing.has(artifactKey(removal.path))) {
    statement.run(runId, removal.path, removal.previousHash, removal.previousBytes, removal.reason, Date.now());
    existing.set(artifactKey(removal.path), removal);
  }
  return removals;
}
function assertArtifactAbsent(path: string, root: string) {
  const target = resolveInside(path, root);
  try { lstatSync(target); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  throw new Error(`Removed output ${path} exists again. Review its current bytes; removal evidence cannot hide an existing file.`);
}
export function artifactRemovals(runId?: string, includeTask = true): ArtifactRemoval[] {
  if (!runId) return [];
  const run = getRun(runId); if (!run) return [];
  const task = includeTask ? taskContext(runId) : null;
  const rows = store().prepare(`SELECT a.run_id AS runId,a.path,a.previous_hash AS previousHash,a.previous_bytes AS previousBytes,a.reason,r.workspace
    FROM run_artifact_removals a JOIN runs r ON r.id=a.run_id WHERE a.active=1 AND
    ${task ? "a.run_id IN (SELECT run_id FROM task_attempts WHERE task_id=?)" : "a.run_id=?"} ORDER BY a.id`).all(task?.taskId ?? runId) as (ArtifactRemoval & { workspace: string })[];
  const latest = new Map<string, ArtifactRemoval>();
  for (const { workspace, ...row } of rows) if (resolve(workspace) === resolve(run.workspace)) latest.set(artifactKey(row.path), row);
  return [...latest.values()].sort((a, b) => a.path.localeCompare(b.path));
}
export function assertArtifactRemovals(removals: readonly ArtifactRemoval[], root: string) {
  for (const removal of removals) assertArtifactAbsent(removal.path, root);
}
/** Historical write logs cannot resurrect a properly recorded cleanup. */
export function activeArtifactPaths(runId: string | undefined, paths: readonly string[]): string[] {
  const removed = new Set(artifactRemovals(runId).map(row => artifactKey(row.path)));
  return paths.filter(path => !removed.has(artifactKey(path)));
}
export function missingArtifactRemovalHint(runId: string | undefined, root: string, paths: readonly string[]): string {
  if (!runId) return "";
  const keys = new Set(paths.map(artifactKey)), candidates = registeredArtifacts(runId, true, true).filter(row => {
    if (!row.sha256 || !keys.has(artifactKey(row.path))) return false;
    try { assertArtifactAbsent(row.path, root); return true; } catch { return false; }
  }).slice(0, 8);
  if (!candidates.length) return "";
  return ` If these are deliberately removed temporary outputs, record the real cleanup using verify_task removed_outputs with path, previous_hash and reason; required outputs/check inputs cannot be retired. Do not recreate placeholder files to satisfy historical writes. Recorded hashes: ${JSON.stringify(candidates.map(row => ({ path: row.path, previous_hash: row.sha256 })))}`;
}
function cancelArtifactRemovals(runId: string, root: string, path: string) {
  const active = artifactRemovals(runId).filter(row => artifactKey(row.path) === artifactKey(path));
  for (const row of active) if (resolve(getRun(row.runId)?.workspace ?? "") === resolve(root)) {
    store().prepare("UPDATE run_artifact_removals SET active=0 WHERE run_id=? AND path=? AND active=1").run(row.runId, row.path);
  }
}
/** Missing output declarations are unknown scope, not proof that no file was produced. */
export function noteArtifactScope(runId: string | undefined, declared: boolean) {
  if (!runId) return;
  store().prepare(`INSERT INTO run_artifact_scopes VALUES (?,?) ON CONFLICT(run_id)
    DO UPDATE SET unresolved=max(unresolved,excluded.unresolved)`).run(runId, declared ? 0 : 1);
}
export function acknowledgeArtifactScope(runId: string, root: string) {
  const task = taskContext(runId);
  const candidates = task ? store().prepare("SELECT run_id FROM task_attempts WHERE task_id=?").all(task.taskId) as { run_id: string }[] : [{ run_id: runId }];
  for (const row of candidates) if (resolve(getRun(row.run_id)?.workspace ?? "") === resolve(root)) {
    store().prepare("UPDATE run_artifact_scopes SET unresolved=0 WHERE run_id=?").run(row.run_id);
  }
}
export function unresolvedArtifactScope(runId?: string): boolean {
  if (!runId) return false;
  const run = getRun(runId), task = taskContext(runId); if (!run) return false;
  const rows = store().prepare(`SELECT r.workspace FROM run_artifact_scopes a JOIN runs r ON r.id=a.run_id
    WHERE a.unresolved=1 AND ${task ? "a.run_id IN (SELECT run_id FROM task_attempts WHERE task_id=?)" : "a.run_id=?"}`).all(task?.taskId ?? runId) as { workspace: string }[];
  return rows.some(row => resolve(row.workspace) === resolve(run.workspace));
}
export function artifactScopeAcknowledged(runId?: string): boolean {
  if (!runId) return false;
  return Boolean(store().prepare("SELECT 1 FROM run_artifact_scopes WHERE run_id=? AND unresolved=0").get(runId));
}
/** Explicit, bounded workspace outputs. No stdout parsing, filename guessing or recursive scan. */
export function declaredArtifactPaths(values: unknown, root: string): string[] {
  if (values === undefined) return [];
  if (!Array.isArray(values) || values.length > 32) throw new Error("Declare at most 32 workspace output files.");
  return [...new Set(values.map(value => {
    if (typeof value !== "string" || !value.trim() || value.length > 512 || /[\x00-\x1f]/.test(value)) throw new Error("An output must be a relative workspace file path.");
    const path = relative(resolve(root), resolveInside(value, root)).replaceAll("\\", "/");
    if (!path || path === ".") throw new Error("Declare an output file, not the workspace directory.");
    return path;
  }))];
}
function boundRoot(runId: string, root: string) {
  if (resolve(getRun(runId)?.workspace ?? "") !== resolve(root)) throw new Error("Artifact registration requires its run's workspace.");
}
/** Admission records expected outputs even if a command later fails or creates no file. */
export function declareRunArtifacts(runId: string | undefined, root: string, paths: string[], producer: string) {
  if (!runId || !paths.length) return;
  boundRoot(runId, root);
  const statement = store().prepare(`INSERT INTO run_artifacts VALUES (?,?,?,NULL,NULL,?)
    ON CONFLICT(run_id,path) DO UPDATE SET producer=excluded.producer,sha256=NULL,bytes=NULL,recorded=excluded.recorded`);
  for (const path of paths) {
    statement.run(runId, path, producer, Date.now());
    // Declaring a new output makes it required again even if its producer later fails.
    cancelArtifactRemovals(runId, root, path);
  }
}
/** Register actual bytes after an action returns. A hash is provenance, not acceptance. */
export function recordRunArtifacts(runId: string | undefined, root: string, paths: string[], producer: string): RegisteredArtifact[] {
  if (!runId || !paths.length) return [];
  boundRoot(runId, root);
  const statement = store().prepare(`INSERT INTO run_artifacts VALUES (?,?,?,?,?,?)
    ON CONFLICT(run_id,path) DO UPDATE SET producer=excluded.producer,sha256=excluded.sha256,bytes=excluded.bytes,recorded=excluded.recorded`);
  return paths.map(path => {
    let sha256: string | null = null, bytes: number | null = null;
    try {
      const file = resolveInside(path, root), info = statSync(file);
      if (!info.isFile() || info.size > 64 * 1024 * 1024) throw new Error("Not a bounded file");
      const data = readFileSync(file); sha256 = createHash("sha256").update(data).digest("hex"); bytes = data.length;
    } catch { /* Missing/unreadable outputs remain declared and must fail actual verification. */ }
    statement.run(runId, path, producer, sha256, bytes, Date.now());
    if (sha256 || producer === "declared_output") cancelArtifactRemovals(runId, root, path);
    return { runId, path, producer, sha256, bytes };
  });
}
export function registeredArtifacts(runId: string, includeTask = false, includeRemoved = false): RegisteredArtifact[] {
  const run = getRun(runId); if (!run) return [];
  const task = includeTask ? taskContext(runId) : null;
  const rows = store().prepare(`SELECT a.run_id AS runId,a.path,a.producer,a.sha256,a.bytes,r.workspace FROM run_artifacts a
    JOIN runs r ON r.id=a.run_id WHERE ${task ? "a.run_id IN (SELECT run_id FROM task_attempts WHERE task_id=?)" : "a.run_id=?"}
    ORDER BY a.recorded,a.rowid`).all(task?.taskId ?? runId) as (RegisteredArtifact & { workspace: string })[];
  const latest = new Map<string, RegisteredArtifact>();
  for (const { workspace, ...row } of rows) if (resolve(workspace) === resolve(run.workspace)) latest.set(artifactKey(row.path), row);
  const removed = new Set(includeRemoved ? [] : artifactRemovals(runId).map(row => artifactKey(row.path)));
  return [...latest.values()].filter(row => !removed.has(artifactKey(row.path)));
}
