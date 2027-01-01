import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { db, getAgentState, getRun, saveVerification } from "../storage/db";
import { taskContext } from "../team/taskCoordinator";
import { appendTaskEvent, taskTransaction } from "../storage/taskSchema";
import { assertRunMayAct } from "../agent/runLifecycle";
import { resolveInside } from "../tools/workspace";
import { splitHandle } from "../prompt/observations";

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

const FILE_DECLARATION = " Before replying in chat, call verify_task with outputs: delivered file paths or [] for none.";

/**
 * What a command or MCP call that gave no outputs is told with its result (lib/agent/runLoopDispatch.ts), where its
 * run has to verify its files. The scope it left unknown fails the "Declared output scope" check of the verification
 * a final answer starts (lib/review/verification.ts), and until 2026-12-18 that refusal was the first the model heard
 * of it: it answered, the answer was withdrawn, it called verify_task with outputs and wrote the same answer again
 * (finding 3 of the report the owner's bot made of its own runs). Told with the result, the model can declare the
 * scope before it answers. The check itself is unchanged: a model that does not follow this is stopped as before.
 * Distinguish the local check from an optional service reply at the point of use. In a long run the
 * next tool call can be many thousands of tokens away from the original request.
 */
export const UNDECLARED_OUTPUTS_HINT = "Relay needs a local file list." + FILE_DECLARATION
  + " Do not repeat this call. Include outputs on later commands and MCP calls."
  + " Keep completion summaries in chat. For an action alone, omit optional replies to the service, even in code.";
/**
 * The same, said with the result of a later call of another tool while the scope is still open. In a trial with two
 * real models on 2026-12-18 the note above was followed every time it stood in the latest result (8 of 8 on each
 * server) and less once another result came after it: the model then answered at once in 1 to 3 requests of 8, and
 * in none of 8 with this line in that later result.
 */
export const UNDECLARED_OUTPUTS_REMINDER = "An earlier command or MCP call left the local file list open."
  + FILE_DECLARATION;
/**
 * What a command or MCP call is told when it made a folder under a name it gave as an output (folderOutputs in its
 * result, withdrawFolderOutputs below), where its run has to verify its files. The scope is open then, as after a
 * call that named no outputs.
 */
export const FOLDER_OUTPUTS_HINT = "Relay skipped a folder in outputs (folderOutputs). Only files count."
  + " Before replying in chat, call verify_task with outputs: up to 32 delivered file paths or [] for none. Do not repeat the call.";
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
export function declaredArtifactPaths(values: unknown, root: string, options: { existingFiles?: boolean } = {}): string[] {
  if (values === undefined) return [];
  if (!Array.isArray(values) || values.length > 32) throw new Error("Declare at most 32 workspace output files.");
  return [...new Set(values.map(value => {
    if (typeof value !== "string" || !value.trim() || value.length > 512 || /[\x00-\x1f]/.test(value)) throw new Error("An output must be a relative workspace file path.");
    const path = relative(resolve(root), resolveInside(value, root)).replaceAll("\\", "/");
    if (!path || path === ".") throw new Error("Declare an output file, not the workspace directory.");
    if (existsSync(resolveInside(path, root)) && statSync(resolveInside(path, root)).isDirectory())
      throw new Error(`Output ${path} is a directory. List its individual output files instead; no file declaration was saved.`);
    // Verification describes work already delivered. Validate the entire list
    // before any registration/reconciliation: a typo must not become an output
    // obligation. Command admission still permits future files and retains them
    // if the command fails to produce them.
    if (options.existingFiles) try {
      const file = resolveInside(path, root), info = statSync(file);
      if (!info.isFile() || info.size > 64 * 1024 * 1024) throw new Error("Not a bounded file");
      readFileSync(file);
    } catch {
      throw new Error(`Output ${path} must be an existing readable file of at most 64 MiB; no output declarations were saved. Correct the list using actual delivered file paths. Do not create an extra file just to satisfy a misspelled declaration. Existing output obligations and acceptance checks are unchanged.`);
    }
    return path;
  }))];
}
function boundRoot(runId: string, root: string) {
  if (resolve(getRun(runId)?.workspace ?? "") !== resolve(root)) throw new Error("Artifact registration requires its run's workspace.");
}

/** Repair a non-file declaration the registry holds (one recorded before withdrawFolderOutputs, or a name the task
 * already knew when a call made a folder under it) through explicit output files, before the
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
/** The names among `paths` the run's task has no record of yet: what a call's outputs bring. Read as the call is
 * admitted, before its names are recorded (declareRunArtifacts). */
export function newOutputNames(runId: string | undefined, paths: string[]): string[] {
  if (!runId || !paths.length) return [];
  const known = new Set(registeredArtifacts(runId, true).map(row => artifactPathKey(row.path)));
  return paths.filter(path => !known.has(artifactPathKey(path)));
}
/**
 * A folder is not an output. One that exists is refused when the call is admitted (declaredArtifactPaths). One the
 * call itself makes, an unpacked archive or a build tree, does not exist yet, so its name was taken and then stood
 * in the registry without a hash: up to 32 files it could be corrected by a list of every file in it
 * (reconcileDirectoryDeclarations), and beyond that no verify_task with outputs was taken at all, for that folder or
 * any other file. In Terminal-Bench on 2026-12-20 (build-pov-ray) a run whose task had passed ended needs_review after
 * 11 such refusals.
 *
 * Owner's decision of 2026-12-20: asked "Mám nález 3 (složka jako výstup) opravit podle možnosti A?", the owner
 * answered "Ano, možnost A". When the call has returned, a name under which there is a folder now is not kept: its
 * record is removed, the task's events keep what was withdrawn, and the run's output scope is open again, as after a
 * call that named no outputs. The "Declared output scope" check therefore holds a final answer until the model
 * declares files, or none, with verify_task; the check itself is unchanged. Only a name this call brought
 * (`brought`, newOutputNames), and a call that failed after it made the folder is treated as one that returned. A
 * name the task already had a record of, with a hash or without, is not withdrawn: it stays in the registry and goes
 * through reconcileDirectoryDeclarations like any folder without a hash. That covers a file that was delivered and is
 * a folder now, and also a name an earlier call gave and did not make: a retry that makes a folder under it is back
 * in the old dead end when the folder is too large to list. Counting such a name as new would let a later call
 * retire an output the run still owes by making a folder under its name, which is the owner's to decide.
 * Returns the names withdrawn.
 */
export function withdrawFolderOutputs(runId: string | undefined, root: string, brought: string[], producer: string): string[] {
  if (!runId || !brought.length) return [];
  boundRoot(runId, root);
  const folders = brought.filter(path => { try { return statSync(resolveInside(path, root)).isDirectory(); } catch { return false; } });
  if (!folders.length) return [];
  const handle = store(), task = taskContext(runId);
  const withdraw = () => {
    for (const path of folders) handle.prepare("DELETE FROM run_artifacts WHERE run_id=? AND path=? AND sha256 IS NULL AND bytes IS NULL").run(runId, path);
    noteArtifactScope(runId, false);
    if (task) appendTaskEvent(handle, task.taskId, runId, "artifact_folder_declaration_withdrawn", { paths: folders, producer, acceptanceUnchanged: true });
  };
  if (task) taskTransaction(handle, withdraw); else withdraw();
  return folders;
}
/** Correct a mistaken output label on a proven unchanged input. An omitted file
 * is NOT generally retracted: created/edited files, command outputs, missing files
 * and files without a pre-action baseline remain mandatory. Contract checks and
 * their hash manifest are unchanged, including explicit browser/review targets. */
export function reconcileInputDeclarations(runId: string | undefined, root: string, paths: string[]): string[] {
  if (!runId) return [];
  assertRunMayAct(db(), runId);
  boundRoot(runId, root);
  const task = taskContext(runId), run = getRun(runId)!;
  if (!task || task.parentRunId) return [];
  const handle = store(), contract = getAgentState(run.conversation_id).contract;
  const frozen = handle.prepare("SELECT min(created) AS created FROM task_events WHERE task_id=? AND type='task_criteria_frozen'").get(task.taskId) as { created: number | null };
  if (!frozen.created) return [];
  const key = (path: string) => artifactPathKey(relative(resolve(root), resolveInside(path, root)));
  const supplied = new Set(paths.map(key));
  const checks = (contract?.checks ?? []).filter(check => check.state === "active");
  const inputs = new Set(checks.filter(check => ["file_exists", "file_contains", "file_not_contains"].includes(check.kind)).map(check => key(check.target)));
  for (const check of checks) if (check.kind === "browser") inputs.delete(key(check.target));
  for (const review of contract?.reviews ?? []) for (const path of review.paths) inputs.delete(key(path));
  const rows = handle.prepare(`SELECT a.* FROM run_artifacts a JOIN runs r ON r.id=a.run_id
    JOIN task_attempts t ON t.run_id=a.run_id WHERE t.task_id=? AND r.workspace=?`).all(task.taskId, run.workspace) as
    { run_id: string; path: string; producer: string; sha256: string | null; bytes: number | null; recorded: number }[];
  if (!rows.some(row => row.producer === "declared_output" && inputs.has(key(row.path)) && !supplied.has(key(row.path)))) return [];
  // The mutation journal is installed only on the first file-edit operation.
  const changed = (handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='file_changes'").get()
    ? handle.prepare(`SELECT f.path FROM file_changes f JOIN task_attempts t ON t.run_id=f.run_id
      JOIN runs r ON r.id=f.run_id WHERE t.task_id=? AND r.workspace=?`).all(task.taskId, run.workspace) : []) as { path: string }[];
  const mutations = new Set(changed.map(row => key(row.path)));
  // Older registries replaced the producer with declared_output at verification.
  // Retain explicit command/MCP output admissions from their original calls too.
  const calls = handle.prepare(`SELECT m.tool_calls FROM messages m JOIN task_attempts t ON t.run_id=m.run_id
    JOIN runs r ON r.id=m.run_id WHERE t.task_id=? AND r.workspace=? AND m.tool_calls<>''`).all(task.taskId, run.workspace) as { tool_calls: string }[];
  for (const row of calls) try {
    for (const call of JSON.parse(row.tool_calls)) if (["run_command", "mcp_call"].includes(call.function?.name)) {
      const args = JSON.parse(call.function.arguments);
      for (const path of args.outputs ?? []) if (typeof path === "string") mutations.add(key(path));
    }
  } catch { return []; } // Incomplete provenance cannot justify reclassification.
  const reads = handle.prepare(`SELECT m.id,m.content FROM messages m JOIN task_attempts t ON t.run_id=m.run_id
    JOIN runs r ON r.id=m.run_id WHERE t.task_id=? AND r.workspace=? AND m.role='tool' AND m.name='read_file'
    AND m.state='done' AND m.created<? ORDER BY m.created`).all(task.taskId, run.workspace, frozen.created) as { id: string; content: string }[];
  const baselines = new Map<string, { messageId: string; sha256: string }>();
  for (const row of reads) try {
    const value = JSON.parse(splitHandle(row.content).content);
    if (typeof value.path === "string" && /^[a-f0-9]{64}$/.test(value.sha256))
      baselines.set(key(value.path), { messageId: row.id, sha256: value.sha256 });
  } catch { /* A missing read is never fabricated. */ }
  const corrections: { path: string; baseline: { messageId: string; sha256: string }; records: typeof rows }[] = [];
  for (const pathKey of new Set(rows.map(row => key(row.path)))) {
    const baseline = baselines.get(pathKey);
    if (!baseline || supplied.has(pathKey) || !inputs.has(pathKey) || mutations.has(pathKey)) continue;
    const records = rows.filter(row => key(row.path) === pathKey), path = records[0].path;
    if (records.some(row => row.producer !== "declared_output" || row.sha256 !== baseline.sha256)) continue;
    try {
      const file = resolveInside(path, root), info = statSync(file);
      if (!info.isFile() || info.size > 64 * 1024 * 1024 || createHash("sha256").update(readFileSync(file)).digest("hex") !== baseline.sha256) continue;
    } catch { continue; }
    corrections.push({ path, baseline, records });
  }
  if (!corrections.length) return [];
  taskTransaction(handle, () => {
    for (const correction of corrections) {
      for (const row of correction.records) handle.prepare("DELETE FROM run_artifacts WHERE run_id=? AND path=? AND producer='declared_output'").run(row.run_id, row.path);
      appendTaskEvent(handle, task.taskId, runId, "artifact_input_declaration_corrected", { ...correction, acceptanceUnchanged: true, requiresVerification: true });
    }
    saveVerification(run.conversation_id, null);
  });
  return corrections.map(item => item.path);
}
/** Admission records expected outputs even if a command later fails or creates no file. */
export function declareRunArtifacts(runId: string | undefined, root: string, paths: string[], producer: string) {
  if (!runId || !paths.length) return;
  boundRoot(runId, root);
  assertOutputArtifactRoles(runId, paths);
  const statement = store().prepare(`INSERT INTO run_artifacts VALUES (?,?,?,NULL,NULL,?)
    ON CONFLICT(run_id,path) DO UPDATE SET producer=excluded.producer,sha256=NULL,bytes=NULL,recorded=excluded.recorded`);
  for (const path of paths) {
    statement.run(runId, path, producer, Date.now());
  }
}
/** Register actual bytes after an action returns. A hash is provenance, not acceptance. */
export function recordRunArtifacts(runId: string | undefined, root: string, paths: string[], producer: string, temporary?: boolean): RegisteredArtifact[] {
  if (!runId || !paths.length) return [];
  boundRoot(runId, root);
  if (producer === "declared_output") assertOutputArtifactRoles(runId, paths);
  const statement = store().prepare(`INSERT INTO run_artifacts VALUES (?,?,?,?,?,?)
    ON CONFLICT(run_id,path) DO UPDATE SET producer=CASE WHEN excluded.producer='declared_output' THEN run_artifacts.producer ELSE excluded.producer END,
    sha256=excluded.sha256,bytes=excluded.bytes,recorded=excluded.recorded`);
  return paths.map(path => {
    const helper = temporary === true || temporary === undefined && registeredArtifacts(runId, true).some(row => artifactPathKey(row.path) === artifactPathKey(path) && row.temporary);
    let sha256: string | null = null, bytes: number | null = null;
    try {
      const file = resolveInside(path, root), info = statSync(file);
      if (!info.isFile() || info.size > 64 * 1024 * 1024) throw new Error("Not a bounded file");
      const data = readFileSync(file); sha256 = createHash("sha256").update(data).digest("hex"); bytes = data.length;
    } catch { /* Missing/unreadable outputs remain declared and must fail actual verification. */ }
    statement.run(runId, path, producer, sha256, bytes, Date.now());
    if (helper) store().prepare("INSERT OR IGNORE INTO run_temporary_artifacts VALUES (?,?)").run(runId, path);
    if (temporary === false) store().prepare("DELETE FROM run_temporary_artifacts WHERE run_id=? AND path=?").run(runId, path);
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

/** Historical receipts for named outputs across the owner's attempts and delegated work.
 * The caller still needs to check live bytes at completion. */
export function outputReceipts(runId: string, paths: readonly string[]) {
  const wanted = new Set(paths.map(artifactPathKey));
  return wanted.size ? registeredArtifacts(runId, true).filter(item => wanted.has(artifactPathKey(item.path))
    && !item.temporary && item.producer !== "declared_output" && item.sha256) : [];
}

/** The files among `paths` that this run itself wrote (its write_file, edit_file and generate_image results); a file that merely exists is not one. */
export function writtenByRun(runId: string | undefined, paths: readonly string[]): string[] {
  if (!runId) return [];
  const own = registeredArtifacts(runId).filter(row => !["browser", "declared_output"].includes(row.producer));
  const written = new Set(own.map(row => artifactPathKey(row.path)));
  return paths.filter(path => written.has(artifactPathKey(path)));
}

export const artifactPathKey = (path: string) => process.platform === "win32" ? path.replaceAll("\\", "/").toLowerCase() : path.replaceAll("\\", "/");
/** Output lists describe deliverables; they never change a helper's lifecycle.
 * Validate the whole list before command admission, scope updates or registration.
 * Explicit write_file purpose=deliverable is the existing promotion mechanism. */
export function assertOutputArtifactRoles(runId: string | undefined, paths: string[]) {
  if (!runId || !paths.length) return;
  const temporary = new Set(registeredArtifacts(runId, true).filter(row => row.temporary).map(row => artifactPathKey(row.path)));
  const helper = paths.find(path => temporary.has(artifactPathKey(path)));
  if (helper) throw new Error(`Temporary helper ${helper} cannot be listed in outputs. No action was started and no output declarations were saved. Remove temporary helpers from outputs and retry with only delivered files (or [] for none). If this file is intentionally becoming a deliverable, first read it and use write_file with purpose="deliverable" and its expected_hash. Existing output obligations and acceptance checks are unchanged.`);
}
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
