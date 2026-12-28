import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { isAbsolute, join, posix, relative, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { db, getRun } from "../storage/db";
import { splitHandle } from "../prompt/observations";
import { taskContext } from "../team/taskCoordinator";
import { sourceReadPosition } from "./sourceReadCoverage";
import type { AcceptanceCheck, CheckResult, Verification } from "../types";

const MAX_FILES = 10000, MAX_BYTES = 32 * 1024 * 1024;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const key = (value: string) => process.platform === "win32" ? value.replaceAll("\\", "/").toLowerCase() : value.replaceAll("\\", "/");
const object = (text: string): Record<string, unknown> => {
  try { const value = JSON.parse(text); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; } catch { return {}; }
};
type Source = { path: string; identity: string; sha256: string; text: string };
async function inside(path: string, root: string) {
  const actual = await realpath(resolve(root, path)), rel = relative(root, actual);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)) throw new Error("Source path leaves the workspace.");
  return actual;
}
async function collection(target: string, root: string, signal?: AbortSignal) {
  if (!target.trim() || isAbsolute(target) || target.replaceAll("\\", "/").split("/").includes("..")) throw new Error("Use a workspace-relative source file or directory.");
  const stack = [resolve(root, target)], files: Source[] = [];
  let visited = 0, bytes = 0;
  while (stack.length) {
    signal?.throwIfAborted();
    if (++visited > 20000) throw new Error("Source collection exceeds 20000 directory entries.");
    const path = stack.pop()!, info = await lstat(path);
    if (info.isSymbolicLink()) throw new Error("Source collections cannot contain symlinks or junctions.");
    const actual = await inside(path, root);
    if (info.isDirectory()) {
      const entries = await readdir(path);
      if (entries.length + visited + stack.length > 20000) throw new Error("Source collection exceeds 20000 directory entries.");
      stack.push(...entries.map(entry => join(path, entry))); continue;
    }
    if (!info.isFile() || info.size > 2 * 1024 * 1024) throw new Error("Source inspection requires ordinary text files of at most 2 MiB.");
    if (files.length >= MAX_FILES || (bytes += info.size) > MAX_BYTES) throw new Error("Source collection exceeds 10000 files or 32 MiB.");
    const text = await readFile(actual, { encoding: "utf8", signal });
    if (text.includes("\0")) throw new Error("Source inspection requires text files.");
    files.push({ path: key(relative(root, path)), identity: key(actual), sha256: hash(text), text });
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}
const fingerprint = (files: Source[]) => hash(JSON.stringify(files.map(({ path, sha256 }) => ({ path, sha256 }))));

/** Real read_file receipts, scoped to the same durable task/workspace. No model
 * prose, output count, other task or partial old version proves source exposure.
 * Filesystem work is asynchronous; bounded journal pages yield to Stop/UI. */
export async function sourceReadEvidence(check: AcceptanceCheck, root: string, runId?: string, signal?: AbortSignal,
  onComplete?: (files: readonly Pick<Source, "path" | "text">[]) => void): Promise<CheckResult> {
  try {
    signal?.throwIfAborted();
    if (!runId || !/^[1-9]\d{0,4}$/.test(check.expected ?? "") || Number(check.expected) > MAX_FILES) throw new Error("source_read requires a run and an exact expected file count from 1 to 10000.");
    const workspace = await realpath(root), run = getRun(runId), task = taskContext(runId);
    if (!run || key(await realpath(run.workspace)) !== key(workspace)) throw new Error("The current run belongs to another workspace.");
    const files = await collection(check.target, workspace, signal);
    if (files.length !== Number(check.expected)) throw new Error(`Found ${files.length} source files; expected ${check.expected}.`);
    const identities = new Map(files.map(file => [file.identity, file]));
    const runs = task ? db().prepare("SELECT run_id FROM task_attempts WHERE task_id=?").all(task.taskId) as { run_id: string }[] : [{ run_id: runId }];
    const pages = new Map<string, Record<string, unknown>[]>();
    let journalBytes = 0;
    for (const item of runs) {
      signal?.throwIfAborted();
      const member = getRun(item.run_id);
      if (!member || key(await realpath(member.workspace)) !== key(workspace)) continue;
      type Row = { ordering: number; id: string; role: string; name: string; content: string; state: string; tool_calls: string; tool_call_id: string };
      const calls = new Map<string, { path: string; resultSeen: boolean; results: { identity: string; page: Record<string, unknown> }[] } | null>();
      let cursor = 0;
      for (;;) {
        signal?.throwIfAborted();
        const rows = db().prepare("SELECT rowid AS ordering,id,role,name,content,state,tool_calls,tool_call_id FROM messages WHERE run_id=? AND conversation_id=? AND rowid>? AND (role='assistant' OR (role='tool' AND name='read_file')) ORDER BY rowid LIMIT 128").all(member.id, member.conversation_id, cursor) as Row[];
        if (!rows.length) break;
        for (const row of rows) {
          cursor = row.ordering;
          if ((journalBytes += row.content.length + row.tool_calls.length) > 256 * 1024 * 1024) throw new Error("Source journal exceeds the bounded inspection size.");
          if (row.role === "assistant") {
            let values; try { values = JSON.parse(row.tool_calls || "[]"); } catch { continue; }
            if (!Array.isArray(values)) continue;
            for (const call of values) if (typeof call?.id === "string") {
              const args = object(call.function?.arguments ?? "");
              calls.set(call.id, calls.has(call.id) || call.function?.name !== "read_file" || typeof args.path !== "string" ? null : { path: args.path, resultSeen: false, results: [] });
            }
          } else {
            const call = calls.get(row.tool_call_id), value = object(splitHandle(row.content).content);
            if (!call) continue;
            if (call.resultSeen) { calls.set(row.tool_call_id, null); continue; }
            call.resultSeen = true;
            if (row.state !== "done" || value.error || typeof value.path !== "string") continue;
            try {
              const identity = key(await inside(value.path, workspace));
              const file = identities.get(identity);
              if (!file || file.sha256 !== value.sha256 || identity !== key(await inside(call.path, workspace))) continue;
              call.results.push({ identity, page: value });
            } catch { /* Unavailable/outside evidence proves no read. */ }
          }
        }
        await setImmediate();
      }
      for (const call of calls.values()) if (call) for (const value of call.results) {
        const existing = pages.get(value.identity) ?? []; existing.push(value.page); pages.set(value.identity, existing);
      }
    }
    const missing: { path: string; next?: unknown }[] = [];
    for (const file of files) {
      signal?.throwIfAborted();
      const position = sourceReadPosition(pages.get(file.identity) ?? [], file.text);
      if (!position.complete) missing.push({ path: file.path, next: position.next });
    }
    const sourceVersion = fingerprint(files);
    if (sourceVersion !== fingerprint(await collection(check.target, workspace, signal))) throw new Error("Source collection changed during verification. Inspect and verify the current versions.");
    // Keep source text out of stored receipts. Only an in-process comparison can consume the fully covered snapshot.
    if (!missing.length && onComplete) onComplete(files.map(({ path, text }) => ({ path, text })));
    return { check, passed: !missing.length,
      detail: missing.length ? `${missing.length}/${files.length} files lack complete current read_file evidence.` : `All ${files.length} current files were exposed through read_file. Interpretation and derived output require separate checks.`,
      evidence: { sourceVersion, ...(files.length === 1 ? { sha256: files[0].sha256 } : {}),
        files: files.length, read: files.length - missing.length, missing: missing.slice(0, 20), sourceExposureOnly: true } };
  } catch (error) {
    signal?.throwIfAborted();
    return { check, passed: false, detail: String(error), evidence: { sourceInspectionIncomplete: true } };
  }
}

const sourceKey = (path: string) => {
  const relative = posix.normalize(path.replaceAll("\\", "/"));
  return process.platform === "win32" ? relative.toLowerCase() : relative;
};
const MAX_INPUT_BYTES = 48 * 1024;
type Comparison = {
  runId: string; root: string; requests: string[]; paths: string[]; excluded: Iterable<string>; verification: Verification;
};

/** Reuse the read verifier's bounded snapshot. An unchanged path alone never authorizes sending file contents. */
export async function originalInputs(job: Comparison, signal: AbortSignal) {
  const excluded = new Set([...job.excluded, ...job.paths].map(sourceKey));
  const sources = new Map<string, string>();
  let bytes = 0;
  for (const { check, checkId, passed, evidence } of job.verification.results) {
    if (!passed || !checkId || (check.kind !== "source_read" && check.kind !== "file_unchanged")) continue;
    if (excluded.has(sourceKey(check.target))) return;
    const read = check.kind === "source_read" ? check : { ...check, kind: "source_read" as const, expected: "1" };
    const current = await sourceReadEvidence(read, job.root, job.runId, signal, files => {
      for (const { path, text } of files) {
        if (excluded.has(sourceKey(path)) || sources.has(path) && sources.get(path) !== text) throw new Error("Overlapping source or output.");
        if (!sources.has(path)) bytes += Buffer.byteLength(text);
        if (bytes > MAX_INPUT_BYTES) throw new Error("Source set too large.");
        sources.set(path, text);
      }
    });
    const recorded = evidence as { sourceVersion?: string; current?: string } | undefined;
    const now = current.evidence as { sourceVersion?: string; sha256?: string } | undefined;
    if (!current.passed || !now?.sourceVersion) return;
    if (check.kind === "source_read" ? now.sourceVersion !== recorded?.sourceVersion : !now.sha256 || now.sha256 !== recorded?.current) return;
  }
  if (!sources.size) return;
  const input = JSON.stringify({ requests: job.requests, outputs: job.paths,
    sources: [...sources].sort(([a], [b]) => a.localeCompare(b)).map(([path, text]) => ({ path, text })) });
  if (Buffer.byteLength(input) <= MAX_INPUT_BYTES) return input;
}
