import { realpathSync } from "node:fs";
import { dirname, extname } from "node:path";
import { db, listRuns } from "../storage/db";
import { splitHandle } from "../prompt/observations";
import { displayPath, resolveInside } from "../tools/workspace";

export type HtmlVersionBinding = { originalPath: string; path: string; changeId: string; runId: string };
export type HtmlVersionEvidence = { bindings: HtmlVersionBinding[]; issues: string[] };
const key = (path: string) => process.platform === "win32" ? path.toLowerCase() : path;
const normalized = (path: string, root: string) => displayPath(resolveInside(path, root), root);

/** Bind only machine-recorded successful creations in this task, including its
 * coding children and Continue attempts. A model's prose or another chat's
 * similarly named file cannot redirect the immutable acceptance criteria. */
export function htmlVersionEvidence(conversationId: string, root: string, runId?: string): HtmlVersionEvidence {
  const handle = db(), active = runId ?? listRuns(conversationId).at(-1)?.id;
  if (!active) return { bindings: [], issues: [] };
  const task = handle.prepare("SELECT task_id FROM task_attempts WHERE run_id=?").get(active) as { task_id: string } | undefined;
  const runs = task ? (handle.prepare("SELECT run_id FROM task_attempts WHERE task_id=?").all(task.task_id) as { run_id: string }[]).map(row => row.run_id) : [active];
  const rows = handle.prepare(`SELECT run_id,content FROM messages WHERE run_id IN (${runs.map(() => "?").join(",")})
    AND role='tool' AND name='write_file' AND state='done' ORDER BY created,rowid`).all(...runs) as { run_id: string; content: string }[];
  const bindings: HtmlVersionBinding[] = [], issues: string[] = [];
  const hasChanges = Boolean(handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='file_changes'").get());
  const canonicalRoot = key(realpathSync(root));
  for (const row of rows) {
    let value;
    try { value = JSON.parse(splitHandle(row.content).content); } catch { continue; }
    if (value?.versionCreated !== true) continue;
    try {
      if (value.originalPreserved !== true || value.verified !== true || typeof value.originalPath !== "string" || typeof value.path !== "string"
        || typeof value.changeId !== "string" || typeof value.sha256 !== "string" || !hasChanges) throw new Error("Missing creation evidence");
      const originalPath = normalized(value.originalPath, root), path = normalized(value.path, root);
      if (!/^\.html?$/i.test(extname(originalPath)) || key(extname(path)) !== key(extname(originalPath))
        || key(dirname(path)) !== key(dirname(originalPath)) || key(path) === key(originalPath)) throw new Error("Not an HTML sibling");
      const change = handle.prepare("SELECT metadata,state,undone_at FROM file_changes WHERE id=? AND run_id=?").get(value.changeId, row.run_id) as { metadata: string; state: string; undone_at: number | null } | undefined;
      if (!change || change.state !== "completed" || change.undone_at !== null) throw new Error("Creation is missing or undone");
      const record = JSON.parse(change.metadata);
      if (record.operation !== "write_file" || record.kind !== "created" || record.before?.exists !== false || record.after?.exists !== true
        || record.after.sha256 !== value.sha256 || key(record.canonicalRoot) !== canonicalRoot || key(normalized(record.path, root)) !== key(path)) throw new Error("Creation does not match the result");
      bindings.push({ originalPath, path, changeId: value.changeId, runId: row.run_id });
    } catch {
      issues.push("A recorded HTML version has missing, changed or undone creation evidence. Review the actual files before reporting the original criteria as passed.");
    }
  }
  return { bindings, issues };
}

/** Later creations supersede earlier ones; chained v2 → v3 keeps the original
 * criterion's expected text and only changes the file it must actually test. */
export function htmlVerificationTarget(declaredTarget: string, root: string, evidence: HtmlVersionEvidence): string {
  if (!evidence.bindings.length) return declaredTarget;
  let target = normalized(declaredTarget, root);
  const seen = new Set<string>();
  while (!seen.has(key(target))) {
    seen.add(key(target));
    const next = [...evidence.bindings].reverse().find(binding => key(binding.originalPath) === key(target));
    if (!next) return target;
    target = next.path;
  }
  throw new Error("HTML version evidence contains a cycle. Review the actual target before verification.");
}

export const HTML_VERSION_COMMAND_BLOCKER = "An HTML deliverable was saved under a new version filename. This saved command has no proven binding to that new file, so it was not run or counted as verification. The original criteria were retained. Review the new file with an explicitly applicable check; do not rewrite the frozen command or claim the old file's result verifies its sibling.";
