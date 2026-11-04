import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { db, getRun, saveVerification } from "./db";
import { taskContext } from "./taskCoordinator";
import { appendTaskEvent, taskTransaction } from "./taskSchema";
import { assertRunMayAct } from "./runLifecycle";
import { resolveInside } from "./workspace";

export type RegisteredArtifact = { runId: string; path: string; producer: string; sha256: string | null; bytes: number | null; temporary?: boolean };
function store() {
  const handle = db();
  handle.exec(`CREATE TABLE IF NOT EXISTS run_artifacts (
    run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, path TEXT NOT NULL,
    producer TEXT NOT NULL, sha256 TEXT, bytes INTEGER, recorded INTEGER NOT NULL,
    PRIMARY KEY(run_id,path))`);
  handle.exec(`CREATE TABLE IF NOT EXISTS run_artifact_scopes (
    run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE, unresolved INTEGER NOT NULL)`);
  handle.exec(`CREATE TABLE IF NOT EXISTS run_temporary_artifacts (
    run_id TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY(run_id,path),
    FOREIGN KEY(run_id,path) REFERENCES run_artifacts(run_id,path) ON DELETE CASCADE)`);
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
    if (existsSync(resolveInside(path, root)) && statSync(resolveInside(path, root)).isDirectory())
      throw new Error(`Output ${path} is a directory. List its individual output files instead; no file declaration was saved.`);
    return path;
  }))];
}
function boundRoot(runId: string, root: string) {
  if (resolve(getRun(runId)?.workspace ?? "") !== resolve(root)) throw new Error("Artifact registration requires its run's workspace.");
}

/** Repair an old non-file declaration through explicit output files, before the
 * source-review gate reads the registry. Never retire a missing/previously hashed
 * file, scan the whole workspace, or grant completion. Old records stay in the
 * task event; every current file under the named folder must be supplied. */
export function reconcileDirectoryDeclarations(runId: string | undefined, root: string, paths: string[]): string[] {
  if (!runId) return [];
  assertRunMayAct(db(), runId);
  boundRoot(runId, root);
  const task = taskContext(runId);
  if (!task || task.parentRunId) return [];
  const handle = store();
  const rows = handle.prepare(`SELECT a.* FROM run_artifacts a JOIN runs r ON r.id=a.run_id
    JOIN task_attempts t ON t.run_id=a.run_id WHERE t.task_id=? AND r.workspace=?`).all(task.taskId, getRun(runId)!.workspace) as
    { run_id: string; path: string; producer: string; sha256: string | null; bytes: number | null; recorded: number }[];
  const keys = new Set(paths.map(artifactPathKey)), corrections: { path: string; files: string[]; records: typeof rows }[] = [];
  for (const key of new Set(rows.map(row => artifactPathKey(row.path)))) {
    const records = rows.filter(row => artifactPathKey(row.path) === key), path = records[0].path;
    if (records.some(row => row.sha256 !== null || row.bytes !== null || !["run_command", "mcp_call", "declared_output"].includes(row.producer))) continue;
    const full = resolveInside(path, root);
    if (!existsSync(full) || !lstatSync(full).isDirectory()) continue;
    const files: string[] = []; let visited = 0;
    const walk = (folder: string, depth: number) => {
      if (depth > 8) throw new Error(`Directory output ${path} exceeds the bounded declaration scan.`);
      // Stop before accepting an unbounded directory as a replacement file list.
      const entries = readdirSync(folder, { withFileTypes: true });
      visited += entries.length;
      if (entries.length > 32 || visited > 256) throw new Error(`Directory output ${path} exceeds the bounded entry count; it cannot be corrected with this file list.`);
      for (const entry of entries) {
        const child = join(folder, entry.name), rel = relative(resolve(root), child).replaceAll("\\", "/");
        if (entry.isSymbolicLink()) throw new Error(`Directory output ${path} contains a link; inspect and declare actual workspace files.`);
        resolveInside(rel, root);
        if (entry.isDirectory()) walk(child, depth + 1);
        else if (entry.isFile()) {
          files.push(rel);
          if (files.length > 32 || !keys.has(artifactPathKey(rel))) throw new Error(`Replace directory output ${path} with all its individual files, including ${rel}. Existing declarations were retained.`);
        } else throw new Error(`Directory output ${path} contains a non-file entry.`);
      }
    };
    walk(full, 0);
    if (!files.length) throw new Error(`Directory output ${path} is empty; no delivered file can replace it.`);
    corrections.push({ path, files, records });
  }
  if (!corrections.length) return [];
  // Validate every supplied replacement before any registry mutation.
  for (const path of paths) {
    const info = statSync(resolveInside(path, root));
    if (!info.isFile() || info.size > 64 * 1024 * 1024) throw new Error(`Replacement output ${path} must be a readable file of at most 64 MiB.`);
    readFileSync(resolveInside(path, root));
  }
  taskTransaction(handle, () => {
    recordRunArtifacts(runId, root, paths, "declared_output");
    for (const correction of corrections) {
      for (const row of correction.records) handle.prepare("DELETE FROM run_artifacts WHERE run_id=? AND path=? AND sha256 IS NULL AND bytes IS NULL").run(row.run_id, row.path);
      appendTaskEvent(handle, task.taskId, runId, "artifact_directory_declaration_corrected", { ...correction, acceptanceUnchanged: true, requiresVerification: true });
    }
    saveVerification(getRun(runId)!.conversation_id, null);
  });
  return corrections.map(item => item.path);
}
/** Admission records expected outputs even if a command later fails or creates no file. */
export function declareRunArtifacts(runId: string | undefined, root: string, paths: string[], producer: string) {
  if (!runId || !paths.length) return;
  boundRoot(runId, root);
  const statement = store().prepare(`INSERT INTO run_artifacts VALUES (?,?,?,NULL,NULL,?)
    ON CONFLICT(run_id,path) DO UPDATE SET producer=excluded.producer,sha256=NULL,bytes=NULL,recorded=excluded.recorded`);
  for (const path of paths) {
    statement.run(runId, path, producer, Date.now());
    // An explicit output declaration promotes a helper to a required output.
    store().prepare("DELETE FROM run_temporary_artifacts WHERE run_id=? AND path=?").run(runId, path);
  }
}
/** Register actual bytes after an action returns. A hash is provenance, not acceptance. */
export function recordRunArtifacts(runId: string | undefined, root: string, paths: string[], producer: string, temporary?: boolean): RegisteredArtifact[] {
  if (!runId || !paths.length) return [];
  boundRoot(runId, root);
  const statement = store().prepare(`INSERT INTO run_artifacts VALUES (?,?,?,?,?,?)
    ON CONFLICT(run_id,path) DO UPDATE SET producer=excluded.producer,sha256=excluded.sha256,bytes=excluded.bytes,recorded=excluded.recorded`);
  return paths.map(path => {
    const helper = temporary === true || temporary === undefined && producer !== "declared_output" && registeredArtifacts(runId, true).some(row => artifactPathKey(row.path) === artifactPathKey(path) && row.temporary);
    let sha256: string | null = null, bytes: number | null = null;
    try {
      const file = resolveInside(path, root), info = statSync(file);
      if (!info.isFile() || info.size > 64 * 1024 * 1024) throw new Error("Not a bounded file");
      const data = readFileSync(file); sha256 = createHash("sha256").update(data).digest("hex"); bytes = data.length;
    } catch { /* Missing/unreadable outputs remain declared and must fail actual verification. */ }
    statement.run(runId, path, producer, sha256, bytes, Date.now());
    if (helper) store().prepare("INSERT OR IGNORE INTO run_temporary_artifacts VALUES (?,?)").run(runId, path);
    if (producer === "declared_output" || temporary === false) store().prepare("DELETE FROM run_temporary_artifacts WHERE run_id=? AND path=?").run(runId, path);
    return { runId, path, producer, sha256, bytes, ...(helper ? { temporary: true } : {}) };
  });
}
export function registeredArtifacts(runId: string, includeTask = false): RegisteredArtifact[] {
  const run = getRun(runId); if (!run) return [];
  const task = includeTask ? taskContext(runId) : null;
  const rows = store().prepare(`SELECT a.run_id AS runId,a.path,a.producer,a.sha256,a.bytes,r.workspace,
    EXISTS(SELECT 1 FROM run_temporary_artifacts t WHERE t.run_id=a.run_id AND t.path=a.path) AS temporary FROM run_artifacts a
    JOIN runs r ON r.id=a.run_id WHERE ${task ? "a.run_id IN (SELECT run_id FROM task_attempts WHERE task_id=?)" : "a.run_id=?"}
    ORDER BY a.recorded,a.rowid`).all(task?.taskId ?? runId) as (Omit<RegisteredArtifact, "temporary"> & { temporary: number; workspace: string })[];
  const latest = new Map<string, RegisteredArtifact>();
  for (const { workspace, ...row } of rows) if (resolve(workspace) === resolve(run.workspace)) {
    const key = artifactPathKey(row.path), earlier = latest.get(key);
    // A required output cannot be downgraded by a later worker/attempt.
    latest.set(key, { ...row, temporary: Boolean(row.temporary && (!earlier || earlier.temporary)) });
  }
  return [...latest.values()];
}

export const artifactPathKey = (path: string) => process.platform === "win32" ? path.replaceAll("\\", "/").toLowerCase() : path.replaceAll("\\", "/");
export function deliverableArtifactPaths(runId: string | undefined, paths: string[]): string[] {
  if (!runId) return paths;
  const temporary = new Set(registeredArtifacts(runId, true).filter(row => row.temporary).map(row => artifactPathKey(row.path)));
  return paths.filter(path => !temporary.has(artifactPathKey(path)));
}

/** Only an explicitly new helper can be temporary; no reclassification of
 * pre-existing project files or previously required outputs after a failure. */
export function assertTemporaryArtifact(runId: string | undefined, root: string, path: string) {
  if (!runId) throw new Error("Temporary files require a tracked run.");
  if (existsSync(resolveInside(path, root))) throw new Error("Temporary helpers must be NEW files. Existing project files cannot be reclassified; edit an existing helper normally.");
  const key = artifactPathKey(declaredArtifactPaths([path], root)[0]);
  if (registeredArtifacts(runId, true).some(row => artifactPathKey(row.path) === key && !row.temporary))
    throw new Error("A declared output cannot be reclassified as temporary.");
}
