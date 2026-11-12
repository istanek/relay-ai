/**
 * Whether the teammate reviews the user asked for have happened on the current files.
 *
 * A review obligation (contract.reviews) names a teammate and the workspace files it reads. It is current when that
 * teammate, as a read-only consultation within this task, returned an answer after the last change to those files.
 * The answer itself is the evidence; its findings are for the owner and the user to weigh, not a verdict here.
 *
 * Deliberately not required: line-by-line proof of what the reviewer read, or a clean Jev judgment of the reviewer's
 * answer (Jev is advisory). Listing a file that does not exist does not block: the reviewer reads what exists, and the
 * missing path is reported. A reviewer that ran out of output or failed is reported with what to do next.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { db, getAgentState, getRun, type MessageRow } from "../storage/db";
import { readContract, type ReviewObligation, type TaskContract } from "../harness/contract";
import { artifactManifest } from "./artifactVerification";
import { splitHandle } from "../prompt/observations";
import { taskContext } from "../team/taskCoordinator";
import { resolveInside } from "../tools/workspace";
import { executionPolicy } from "../team/workerPolicy";

export type ReviewState = {
  reviewer: string;
  paths: string[];
  status: "current" | "missing" | "stale" | "incomplete";
  runId?: string;
  reason: string;
  /** Listed paths that do not exist; the reviewer cannot create them. */
  missingPaths?: string[];
};

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const parse = (text: string): Record<string, unknown> => {
  try { const value = JSON.parse(text); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; }
  catch { return {}; }
};
const hasTable = (name: string) => Boolean(db().prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
const samePath = (a: string, b: string, root: string) => {
  try { return resolveInside(a, root).toLowerCase() === resolveInside(b, root).toLowerCase(); } catch { return false; }
};

export function finalReviewEvidence(runId: string): { complete: boolean; fingerprint: string; reviews: ReviewState[] } {
  const parent = getRun(runId), task = taskContext(runId);
  const none = { complete: true, fingerprint: hash([]), reviews: [] };
  if (!parent) return none;
  const contract = taskReviewContract(runId, parent.conversation_id);
  if (!contract?.reviews.length) return none;
  const family = task
    ? db().prepare("SELECT r.* FROM runs r JOIN task_attempts a ON a.run_id=r.id WHERE a.task_id=?").all(task.taskId) as NonNullable<ReturnType<typeof getRun>>[]
    : [parent];
  const ids = new Set(family.map(run => run.id));
  const consultations = consultationRuns(ids, family);
  const reviews = contract.reviews.map(obligation => reviewState(obligation, parent.workspace, family, consultations));
  const fingerprint = hash(reviews.map(({ reviewer, paths, status, runId: reviewRun, missingPaths }) => ({ reviewer, paths, status, reviewRun, missingPaths })));
  return { complete: reviews.every(review => review.status === "current"), fingerprint, reviews };
}

/** The task's latest contract version, or this run's own contract when there is no task record. */
function taskReviewContract(runId: string, conversationId: string): TaskContract | null {
  const task = taskContext(runId);
  if (task?.contractVersion) {
    const row = db().prepare("SELECT payload FROM task_contracts WHERE task_id=? AND version=?").get(task.taskId, task.contractVersion) as { payload: string } | undefined;
    return row ? readContract(JSON.parse(row.payload)) : null;
  }
  const saved = getAgentState(conversationId).contract;
  return saved && saved.runId === runId ? saved : null;
}

type Run = NonNullable<ReturnType<typeof getRun>>;

/** Read-only consultations (delegate_tasks children) of this task; coding workers are not reviewers. */
function consultationRuns(ids: Set<string>, family: Run[]): Run[] {
  const delegated = new Set((db().prepare("SELECT run_id,parent_run_id FROM delegated_runs").all() as { run_id: string; parent_run_id: string }[])
    .filter(row => ids.has(row.run_id) && ids.has(row.parent_run_id)).map(row => row.run_id));
  const coding = hasTable("coding_workers") ? new Set((db().prepare("SELECT run_id FROM coding_workers").all() as { run_id: string }[]).map(row => row.run_id)) : new Set<string>();
  return family.filter(run => delegated.has(run.id) && !coding.has(run.id)).sort((a, b) => b.started - a.started);
}

function reviewState(obligation: ReviewObligation, workspace: string, family: Run[], consultations: Run[]): ReviewState {
  const base = { reviewer: obligation.reviewer, paths: obligation.paths };
  const existing: string[] = [], missingPaths: string[] = [];
  // A read-only projection: a workspace that was moved or deleted is reported, never recreated.
  const workspacePresent = existsSync(workspace);
  for (const path of obligation.paths) {
    if (!workspacePresent) { missingPaths.push(path); continue; }
    try { artifactManifest([path], workspace); existing.push(path); } catch { missingPaths.push(path); }
  }
  const missing = missingPaths.length ? { missingPaths } : {};
  const changedAt = lastChange(existing, workspace, family);
  const reviewer = consultations.filter(run => parse(run.bot_snapshot ?? "").id === obligation.reviewer);
  if (!reviewer.length) return { ...base, ...missing, status: "missing", reason: `${obligation.reviewer} has not been asked for this review yet (delegate_tasks).` };
  for (const run of reviewer) {
    if (run.status === "running") return { ...base, ...missing, status: "incomplete", runId: run.id, reason: `${obligation.reviewer} is still reviewing.` };
    // A run that failed, ran out of budget or was stopped did not finish its review, even if it left a summary.
    // needs_review counts: there it is Jev's advisory judgment of the answer, not an unfinished review.
    if (!["completed", "needs_review"].includes(run.status)) continue;
    const answer = finalAnswer(run);
    if (!answer || !run.ended) continue;
    if (wroteOutsideConsultation(run)) {
      return { ...base, ...missing, status: "incomplete", runId: run.id, reason: `${obligation.reviewer}'s run used tools outside a read-only review; ask again for a read-only review.` };
    }
    if (run.started < changedAt) {
      return { ...base, ...missing, status: "stale", runId: run.id, reason: `The files changed after ${obligation.reviewer}'s last review; ask for a review of the current version.` };
    }
    return { ...base, ...missing, status: "current", runId: run.id,
      reason: `${obligation.reviewer} reviewed the current version and answered.${missingPaths.length ? ` Listed paths that do not exist: ${missingPaths.join(", ")}.` : ""}` };
  }
  const last = reviewer[0];
  const why = last.status === "budget_exhausted" ? "ran out of its output or request budget before finishing the review; ask again with fewer or smaller files"
    : last.status === "failed" ? `failed (${(last.error || "no detail").slice(0, 200)}); ask again`
      : last.status === "stopped" ? "was stopped before finishing the review; ask again"
        : "returned no answer; ask again";
  return { ...base, ...missing, status: "incomplete", runId: last.id, reason: `${obligation.reviewer} ${why}.` };
}

/** When the reviewed files last changed in this task: a write, edit or generated image of one of them. */
function lastChange(paths: string[], workspace: string, family: Run[]): number {
  let latest = 0;
  for (const run of family) {
    const rows = db().prepare("SELECT name,content,created,state FROM messages WHERE run_id=? AND role='tool' AND name IN ('write_file','edit_file','generate_image') AND state='done'")
      .all(run.id) as Pick<MessageRow, "name" | "content" | "created" | "state">[];
    for (const row of rows) {
      const path = parse(splitHandle(row.content).content).path;
      if (typeof path === "string" && paths.some(subject => samePath(subject, path, workspace))) latest = Math.max(latest, row.created);
    }
  }
  return latest;
}

/** The reviewer's last assistant message without tool calls: its findings. */
function finalAnswer(run: Run): string {
  const rows = db().prepare("SELECT content,tool_calls FROM messages WHERE run_id=? AND role='assistant' AND state='done' ORDER BY created DESC, rowid DESC")
    .all(run.id) as { content: string; tool_calls: string | null }[];
  const answer = rows.find(row => row.content.trim() && (!row.tool_calls || row.tool_calls === "[]"));
  return answer?.content.trim() ?? "";
}

/** A review must not change anything: every tool it ran is one a read-only consultation may use. */
function wroteOutsideConsultation(run: Run): boolean {
  const allowed = executionPolicy("consultation").tools;
  if (!allowed) return false;
  const bookkeeping = new Set(["review_answer", "recover_output", "recover_stream", "learn_run"]);
  const tools = db().prepare("SELECT DISTINCT name FROM messages WHERE run_id=? AND role='tool'").all(run.id) as { name: string }[];
  // The operation journal records actions even when no message row was written for them.
  const operations = hasTable("tool_operations") ? db().prepare("SELECT DISTINCT tool AS name FROM tool_operations WHERE run_id=?").all(run.id) as { name: string }[] : [];
  return [...tools, ...operations].some(row => !allowed.has(row.name) && !bookkeeping.has(row.name));
}
