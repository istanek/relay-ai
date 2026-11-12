import { db } from "../storage/db";
import type { RunStatus, RunTaskPhase } from "../types";

export type AttemptActivity = {
  runId: string; status: RunStatus; running: boolean; stopping: boolean;
  phase: RunTaskPhase | "done" | null; phaseStatus: string;
  totalRuns: number; activeRuns: number; pendingApprovals: number; stoppingRuns: number;
};
export const terminalRunLabel: Record<Exclude<RunStatus, "running">, string> = {
  completed: "Run completed", stopped: "Stopped", failed: "Run failed", interrupted: "Interrupted", budget_exhausted: "Limit reached", needs_review: "Needs attention",
};
export function recordedTaskPhase(row: { task_phase?: string | null; phase?: string | null }): RunTaskPhase {
  if (["intake", "assign", "work", "review"].includes(row.task_phase || "")) return row.task_phase as RunTaskPhase;
  return !row.phase || row.phase === "preparing" ? "intake" : "work";
}
type Aggregate = { id: string; status: RunStatus; cancel_requested: number | null; phase: string | null; task_phase: string | null;
  total: number; active: number; approvals: number; stopping: number; child_active: number; child_work: number; child_review: number };
function project(row: Aggregate): AttemptActivity {
  let phase: AttemptActivity["phase"] = recordedTaskPhase(row), phaseStatus: string;
  const running = row.active > 0;
  const stopping = running && (row.cancel_requested !== null || row.stopping === row.active);
  if (stopping) { phase = null; phaseStatus = "Stop accepted · finishing cleanup"; }
  else if (!running) { phase = row.status === "completed" ? "done" : null; phaseStatus = row.status === "running" ? "Finishing" : terminalRunLabel[row.status]; }
  else {
    if (row.child_active) phase = row.child_work || phase === "work" ? "work" : row.child_review === row.child_active ? "review" : "assign";
    if (row.status !== "running" && !row.child_active) phase = null;
    const labels = { intake: "Receiving the task", assign: "Assigning work", work: "Work in progress", review: "Reviewing results", done: "Run completed" };
    phaseStatus = row.approvals ? "Waiting for your approval" : row.status !== "running" ? "Assigned work still running" : phase ? labels[phase] : "Work in progress";
  }
  return { runId: row.id, status: row.status, running, stopping, phase, phaseStatus, totalRuns: row.total,
    activeRuns: row.active, pendingApprovals: stopping ? 0 : row.approvals, stoppingRuns: row.stopping };
}

/** Aggregate the complete current-attempt family. A card/history limit must never
 * decide whether work is running or finished. No transcript or model calls. */
export function attemptActivities(runIds: readonly string[], now = Date.now()): Map<string, AttemptActivity> {
  if (!runIds.length) return new Map();
  const rows = db().prepare(`WITH RECURSIVE family(root,id) AS (
    SELECT value,value FROM json_each(?)
    UNION SELECT f.root,a.run_id FROM task_attempts a JOIN family f ON a.parent_run_id=f.id
    UNION SELECT f.root,d.run_id FROM delegated_runs d JOIN family f ON d.parent_run_id=f.id
  ), summary AS (
    SELECT f.root,count(*) total,sum(r.status='running') active,
      sum(r.status='running' AND r.cancel_requested IS NOT NULL) stopping,
      sum(r.status='running' AND r.cancel_requested IS NULL AND EXISTS(SELECT 1 FROM task_approvals p WHERE p.run_id=r.id AND p.state='pending' AND p.expires>?)) approvals,
      sum(r.status='running' AND r.cancel_requested IS NULL AND r.id<>f.root) child_active,
      sum(r.status='running' AND r.cancel_requested IS NULL AND r.id<>f.root AND coalesce(a.task_phase,CASE WHEN a.phase IS NULL OR a.phase='preparing' THEN 'intake' ELSE 'work' END)='work') child_work,
      sum(r.status='running' AND r.cancel_requested IS NULL AND r.id<>f.root AND a.task_phase='review') child_review
    FROM family f JOIN runs r ON r.id=f.id LEFT JOIN run_activity a ON a.run_id=r.id GROUP BY f.root
  ) SELECT r.id,r.status,r.cancel_requested,a.phase,a.task_phase,s.total,s.active,s.stopping,s.approvals,s.child_active,s.child_work,s.child_review
    FROM summary s JOIN runs r ON r.id=s.root LEFT JOIN run_activity a ON a.run_id=r.id`).all(JSON.stringify([...new Set(runIds)]), now) as Aggregate[];
  return new Map(rows.map(row => [row.id, project(row)]));
}
