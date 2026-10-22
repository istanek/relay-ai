import type { DatabaseSync } from "node:sqlite";
import type { RunStatus } from "./types";
import { appendTaskEvent, taskTransaction } from "./taskSchema";

type RunControl = { status: string; cancel_requested: number | null; cancel_reason: string };

/** A cancellation is a committed user intent, not a best-effort signal. Descendants
 * inherit it atomically; their AbortControllers are only the local delivery path. */
export function requestRunCancellation(handle: DatabaseSync, runId: string, reason = "Stopped by the user."): string[] {
  return taskTransaction(handle, () => {
    const rows = handle.prepare(`WITH RECURSIVE edges(child,parent) AS (
      SELECT run_id,parent_run_id FROM task_attempts WHERE parent_run_id IS NOT NULL
      UNION SELECT run_id,parent_run_id FROM delegated_runs
    ), family(id) AS (
      SELECT id FROM runs WHERE id=?
      UNION SELECT e.child FROM edges e JOIN family f ON e.parent=f.id
    ) SELECT r.id,r.cancel_requested,a.task_id FROM runs r JOIN family f ON r.id=f.id
      LEFT JOIN task_attempts a ON a.run_id=r.id WHERE r.status='running'`).all(runId) as { id: string; cancel_requested: number | null; task_id: string | null }[];
    const now = Date.now();
    for (const row of rows) {
      const changed = handle.prepare("UPDATE runs SET cancel_requested=?,cancel_reason=? WHERE id=? AND status='running' AND cancel_requested IS NULL")
        .run(now, reason, row.id);
      if (changed.changes && row.task_id) appendTaskEvent(handle, row.task_id, row.id, "cancel_requested", { rootRunId: runId });
    }
    return rows.map(row => row.id);
  });
}

export function assertRunMayAct(handle: DatabaseSync, runId: string): void {
  const row = handle.prepare("SELECT status,cancel_requested,cancel_reason FROM runs WHERE id=?").get(runId) as RunControl | undefined;
  if (!row || row.status !== "running") throw new Error("This task attempt is no longer running; no action was started.");
  if (row.cancel_requested !== null) throw new DOMException(row.cancel_reason || "Stopped by the user.", "AbortError");
}

/** Call inside the terminal CAS transaction, after asynchronous cleanup. Stop
 * wins until that commit; a later Stop cannot rewrite an already terminal run. */
export function finalRunOutcome(handle: DatabaseSync, runId: string, status: RunStatus, reason = ""): { status: RunStatus; reason: string } {
  const row = handle.prepare("SELECT status,cancel_requested,cancel_reason FROM runs WHERE id=?").get(runId) as RunControl | undefined;
  return row?.status === "running" && row.cancel_requested !== null
    ? { status: "stopped", reason: row.cancel_reason || "Stopped by the user." } : { status, reason };
}
