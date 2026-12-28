import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { isAbsolute, join, relative, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { db, getRun } from "../storage/db";
import { splitHandle } from "../prompt/observations";
import { taskContext } from "../team/taskCoordinator";
import { sourceReadPosition } from "./sourceReadCoverage";
import type { AcceptanceCheck, CheckResult } from "../types";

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
export async function sourceReadEvidence(check: AcceptanceCheck, root: string, runId?: string, signal?: AbortSignal): Promise<CheckResult> {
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
    return { check, passed: !missing.length,
      detail: missing.length ? `${missing.length}/${files.length} files lack complete current read_file evidence.` : `All ${files.length} current files were exposed through read_file. Interpretation and derived output require separate checks.`,
      evidence: { sourceVersion, ...(files.length === 1 ? { sha256: files[0].sha256 } : {}),
        files: files.length, read: files.length - missing.length, missing: missing.slice(0, 20), sourceExposureOnly: true } };
  } catch (error) {
    signal?.throwIfAborted();
    return { check, passed: false, detail: String(error), evidence: { sourceInspectionIncomplete: true } };
  }
}
