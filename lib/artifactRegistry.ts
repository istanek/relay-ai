import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";
import { db, getRun } from "./db";
import { taskContext } from "./taskCoordinator";
import { resolveInside } from "./workspace";

export type RegisteredArtifact = { runId: string; path: string; producer: string; sha256: string | null; bytes: number | null };
function store() {
  const handle = db();
  handle.exec(`CREATE TABLE IF NOT EXISTS run_artifacts (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, path TEXT NOT NULL,
    producer TEXT NOT NULL, sha256 TEXT, bytes INTEGER, recorded INTEGER NOT NULL,
    PRIMARY KEY(run_id,path))`);
  handle.exec(`CREATE TABLE IF NOT EXISTS run_artifact_scopes (
    run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, unresolved INTEGER NOT NULL)`);
  return handle;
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
  for (const path of paths) statement.run(runId, path, producer, Date.now());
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
    return { runId, path, producer, sha256, bytes };
  });
}
export function registeredArtifacts(runId: string, includeTask = false): RegisteredArtifact[] {
  const run = getRun(runId); if (!run) return [];
  const task = includeTask ? taskContext(runId) : null;
  const rows = store().prepare(`SELECT a.run_id AS runId,a.path,a.producer,a.sha256,a.bytes,r.workspace FROM run_artifacts a
    JOIN runs r ON r.id=a.run_id WHERE ${task ? "a.run_id IN (SELECT run_id FROM task_attempts WHERE task_id=?)" : "a.run_id=?"}
    ORDER BY a.recorded,a.rowid`).all(task?.taskId ?? runId) as (RegisteredArtifact & { workspace: string })[];
  const latest = new Map<string, RegisteredArtifact>();
  for (const { workspace, ...row } of rows) if (resolve(workspace) === resolve(run.workspace)) latest.set(row.path, row);
  return [...latest.values()];
}
