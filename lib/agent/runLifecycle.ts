import type { DatabaseSync } from "node:sqlite";
import type { RunStatus } from "../types";
import { appendTaskEvent, taskTransaction } from "../storage/taskSchema";

type RunControl = { status: string; cancel_requested: number | null; cancel_reason: string };

/** A cancellation is a committed user intent, not a best-effort signal. Descendants
 * inherit it atomically; their AbortControllers are only the local delivery path. */
export function requestRunCancellation(handle: DatabaseSync, runId: string, reason = "Stopped by the user."): string[] {
  return taskTransaction(handle, () => {
    const commands = Boolean(handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='user_commands'").get());
    const rows = handle.prepare(`WITH RECURSIVE edges(child,parent) AS (
      SELECT run_id,parent_run_id FROM task_attempts WHERE parent_run_id IS NOT NULL
      UNION SELECT run_id,parent_run_id FROM delegated_runs
      ${commands ? "UNION SELECT consumed_run_id,run_id FROM user_commands WHERE kind='steering' AND consumed_run_id IS NOT NULL AND consumed_run_id<>run_id" : ""}
    ), family(id) AS (
      SELECT id FROM runs WHERE id=?
      UNION SELECT e.child FROM edges e JOIN family f ON e.parent=f.id
    ) SELECT r.id,r.status,r.cancel_requested,a.task_id FROM runs r JOIN family f ON r.id=f.id
      LEFT JOIN task_attempts a ON a.run_id=r.id`).all(runId) as { id: string; status: string; cancel_requested: number | null; task_id: string | null }[];
    const now = Date.now();
    for (const row of rows) {
      // Stop after terminal delivery still withdraws automatic continuation.
      // If admission won first, the consumed-command edge fences its new run.
      if (commands) handle.prepare("UPDATE user_commands SET state='retained',updated=? WHERE run_id=? AND kind='steering' AND state='queued'").run(now, row.id);
      const changed = handle.prepare("UPDATE runs SET cancel_requested=?,cancel_reason=? WHERE id=? AND status='running' AND cancel_requested IS NULL")
        .run(now, reason, row.id);
      if (changed.changes && row.task_id) appendTaskEvent(handle, row.task_id, row.id, "cancel_requested", { rootRunId: runId });
    }
    return rows.filter(row => row.status === "running").map(row => row.id);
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
  if (row?.status === "running" && row.cancel_requested !== null)
    return { status: "stopped", reason: row.cancel_reason || "Stopped by the user." };
  if (row?.status === "running" && status === "completed"
    && handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tool_operations'").get()) {
    // Durable evidence wins even when a foreground adapter has returned or the
    // in-memory resource registry is empty. Old rows without settlement fields
    // remain conservative; remote-only uncertainty does not reserve local work.
    const columns = new Set((handle.prepare("PRAGMA table_info(tool_operations)").all() as { name: string }[]).map(column => column.name));
    const unsettled = handle.prepare(`SELECT 1 FROM tool_operations WHERE run_id=? AND state IN ('executing','outcome_unknown')
      ${columns.has("local_settled") ? "AND local_settled=0" : ""} LIMIT 1`).get(runId);
    if (unsettled) return { status: "needs_review", reason: "Local execution has not been confirmed stopped. The task cannot be marked completed while an operation may still write; its evidence and workspace reservation are retained." };
  }
  return { status, reason };
}
