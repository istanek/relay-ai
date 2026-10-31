import { db } from "./db";
import type { RunActivitySnapshot } from "./runActivity";
import type { RunStatus } from "./types";
import { agentCommunicationView } from "./agentCommunicationView";

export const QUIET_RUN_MS = 5 * 60 * 1000;
export const LONG_MODEL_RESPONSE_MS = 5 * 60 * 1000;
type RunRow = { id: string; conversation_id: string; status: RunStatus; started: number; ended: number | null; cancel_requested: number | null };
type ObservedRun = RunRow & Partial<RunActivitySnapshot>;
export type RunHealthIssue = { id: string; runId: string; code: "quiet" | "long_response" | "repetition" | "unknown_action" | "team_reply"; title: string; detail: string; since: number };
export type RunHealthReport = {
  checkedAt: number; code: string; label: string; detail: string; lastSignalAt: number | null; lastEvidenceAt: number | null;
  activeWorkers: number; issues: RunHealthIssue[]; limited: boolean;
};

const terminal: Record<Exclude<RunStatus, "running">, [string, string]> = {
  completed: ["Run finished", "See the result and verification in this run's record."],
  stopped: ["Stopped", "This run has stopped. No automatic restart is scheduled."],
  failed: ["Run failed", "Check the recorded error before continuing."],
  interrupted: ["Run interrupted", "The app could not finish this run. Review recorded actions before continuing."],
  budget_exhausted: ["Run limit reached", "The run stopped at its configured limit. Review the unfinished work before continuing."],
  needs_review: ["Review needed", "The run ended with work that needs review. Check its findings before continuing."],
};

/** Read-only, per-attempt diagnosis. Never infer failure from elapsed time, release a lock,
 * reopen a run or replay an action. Worker activity belongs only to this attempt's descendants;
 * an old failed child from an earlier Continue must not diagnose the current attempt.
 * Unsettled side effects are the exception: Continue cannot erase their uncertainty. */
export function runHealth(runId: string, now = Date.now()): RunHealthReport | null {
  const store = db();
  const root = store.prepare("SELECT id,conversation_id,status,started,ended,cancel_requested FROM runs WHERE id=?").get(runId) as RunRow | undefined;
  if (!root) return null;
  const rows = store.prepare(`WITH RECURSIVE family(id) AS (
      SELECT ?
      UNION SELECT a.run_id FROM task_attempts a JOIN family f ON a.parent_run_id=f.id
      UNION SELECT d.run_id FROM delegated_runs d JOIN family f ON d.parent_run_id=f.id
    )
    SELECT r.id,r.conversation_id,r.status,r.started,r.ended,r.cancel_requested,a.phase,a.phase_since,a.last_signal,a.last_evidence,a.stalled_steps,a.step_label
    FROM runs r JOIN family f ON f.id=r.id LEFT JOIN run_activity a ON a.run_id=r.id
    ORDER BY (r.id=?) DESC,r.started DESC,r.id LIMIT 101`).all(runId, runId) as ObservedRun[];
  const limited = rows.length > 100, family = rows.slice(0, 100), own = family[0];
  const live = family.filter(row => row.status === "running");
  const workers = live.filter(row => row.id !== runId), liveIds = live.map(row => row.id);
  const slots = (ids: string[]) => ids.map(() => "?").join(",");
  const ids = family.map(row => row.id);
  const communication = agentCommunicationView(ids, now);
  const questions = communication.messages.filter(message => message.kind === "question");
  const waiting = questions.filter(message => message.waiting && liveIds.includes(message.senderRunId));
  const decisions = new Map((store.prepare(`SELECT run_id,max(decided) AS decided FROM task_approvals
    WHERE run_id IN (${slots(ids)}) AND decided IS NOT NULL GROUP BY run_id`).all(...ids) as { run_id: string; decided: number }[])
    .map(row => [row.run_id, row.decided]));
  // Time spent waiting for the user must not trigger a silence finding as soon as approval resumes work.
  const signalAt = (row: ObservedRun) => row.last_signal == null && !decisions.has(row.id) ? null : Math.max(row.last_signal ?? 0, decisions.get(row.id) ?? 0);
  const approvals = liveIds.length ? store.prepare(`SELECT run_id,min(created) AS created FROM task_approvals
    WHERE run_id IN (${slots(liveIds)}) AND state='pending' AND expires>? GROUP BY run_id ORDER BY created`).all(...liveIds, now) as { run_id: string; created: number }[] : [];
  const approval = approvals[0];
  const issues: RunHealthIssue[] = [];
  let operationsLimited = false;
  if (root.status === "running" && root.cancel_requested === null) for (const question of questions) {
    if (liveIds.includes(question.senderRunId) && ["Question expired", "Reply unavailable"].includes(question.status)) {
      issues.push({ id: `${question.id}:team_reply`, runId: question.senderRunId, code: "team_reply", since: question.created,
        title: "A worker question has no confirmed reply", detail: "The worker must stay within its assigned scope or report the blocker. No permission, automatic retry or task completion follows from this message." });
    }
  }
  // tool_operations is installed lazily. Inspection must not create it or run its recovery routines.
  if (store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tool_operations'").get()) {
    const task = root.status === "running" ? store.prepare(`SELECT a.task_id FROM task_attempts a JOIN agent_tasks t ON t.id=a.task_id
      WHERE a.run_id=? AND a.parent_run_id IS NULL AND t.conversation_id=?`).get(runId, root.conversation_id) as { task_id: string } | undefined : undefined;
    const unknown = store.prepare(`SELECT o.run_id,min(o.started) AS since FROM tool_operations o JOIN runs r ON r.id=o.run_id
      LEFT JOIN task_attempts a ON a.run_id=o.run_id
      WHERE (o.run_id IN (${slots(ids)}) OR a.task_id=?) AND (o.state='outcome_unknown' OR (o.state='executing' AND r.status<>'running'))
      GROUP BY o.run_id ORDER BY since LIMIT 101`).all(...ids, task?.task_id ?? null) as { run_id: string; since: number }[];
    operationsLimited = unknown.length > 100;
    for (const row of unknown.slice(0, 100)) issues.push({ id: `${row.run_id}:unknown_action`, runId: row.run_id, code: "unknown_action", since: row.since,
      title: ids.includes(row.run_id) ? "An action's result needs review" : "An earlier attempt still has an uncertain action",
      detail: "An action has no confirmed outcome. Continue does not resolve it. Review its record before repeating it or releasing the workspace." });
  }
  const observed = workers.length ? workers : [own];
  // Approval and Stop are deliberate waits. A working child also explains a silent parent.
  if (root.status === "running" && root.cancel_requested === null) {
    for (const row of observed) {
      if (row.status !== "running" || row.cancel_requested !== null || approvals.some(item => item.run_id === row.id) || waiting.some(item => item.senderRunId === row.id)) continue;
      if ((row.stalled_steps ?? 0) >= 4) issues.push({ id: `${row.id}:repetition`, runId: row.id, code: "repetition",
        since: row.last_evidence ?? row.started, title: "Repeated steps without new evidence",
        detail: "Recent steps returned no new evidence or changed result. The existing progress guard asks the agent to change approach and can stop continued repetition." });
      const signal = signalAt(row);
      if (signal !== null && now - signal >= QUIET_RUN_MS) issues.push({ id: `${row.id}:quiet`, runId: row.id, code: "quiet",
        since: signal, title: row.id === runId ? "No recent update" : "A worker has no recent update",
        detail: row.phase === "model_wait" || row.phase === "model_output"
          ? "The model has sent no new update for at least 5 minutes. Loading or processing a large prompt can take time. Keep waiting, or use Stop if you want to end the run."
          : "No new activity was recorded for at least 5 minutes. A long command can be quiet. Check the current step before deciding whether to use Stop." });
      // A stream can stay busy for minutes without completing a response or a tool step.
      // Diagnose that separately from silence; output is not measured task evidence.
      // New requests, evidence and approval decisions each start a fresh interval.
      else if (row.phase === "model_output" && row.phase_since != null && signal !== null) {
        const since = Math.max(row.phase_since, row.last_evidence ?? 0, decisions.get(row.id) ?? 0);
        if (now - since >= LONG_MODEL_RESPONSE_MS) issues.push({ id: `${row.id}:long_response`, runId: row.id, code: "long_response", since,
          title: row.id === runId ? "Long model response without new evidence" : "A worker has a long model response without new evidence",
          detail: "The model is still sending output, but this response has not finished and no new task evidence has been recorded for at least 5 minutes. Complex work can take time; inspect the current step or use Stop. This finding does not prove a failure or stop the run automatically." });
      }
    }
  }
  const latest = (field: "last_signal" | "last_evidence") => {
    const values = (root.status === "running" ? [own, ...workers] : [own]).map(row => field === "last_signal" ? signalAt(row) : row.last_evidence).filter((value): value is number => value != null);
    return values.length ? Math.max(...values) : null;
  };
  let code: string, label: string, detail: string;
  if (root.status !== "running") { code = root.status; [label, detail] = terminal[root.status]; }
  else if (root.cancel_requested !== null) { code = "stopping"; label = "Stopping"; detail = "Stop was received. Waiting for running work to settle."; }
  else if (approval) { code = "approval"; label = "Waiting for approval"; detail = approval.run_id === runId ? "Review the pending action in this chat. Waiting for your decision is expected." : "A worker is waiting for your approval. Review its pending action in this task."; }
  else if (waiting.length) { code = "team_question"; label = "Clarifying worker questions"; detail = "A worker is waiting for its coordinator. Replies share this task's model-request allowance and do not change permissions."; }
  else if (workers.length) { code = "workers"; label = workers.length === 1 ? "Waiting for a worker" : `${workers.length} workers running`; detail = "The parent is waiting while its workers carry out their steps. Activity below includes those workers."; }
  else if (own.phase === "model_wait") { code = own.phase; label = "Waiting for the model"; detail = "A model request is open. The model may be loading or processing the prompt."; }
  else if (own.phase === "model_output") { code = own.phase; label = "Model responding"; detail = "The model is sending an answer, reasoning or tool-call arguments. Output alone does not confirm task progress."; }
  else if (own.phase === "step") { code = own.phase; label = own.step_label || "Step running"; detail = "This step is active. Its output and result appear in the tool history."; }
  else if (own.phase === "finishing") { code = own.phase; label = "Finishing the run"; detail = "The agent loop has ended. Cleanup and the final record are still being completed."; }
  else { code = own.phase || "unavailable"; label = own.phase ? "Preparing the next step" : "Live activity unavailable"; detail = own.phase ? "The run is preparing its next step." : "This run has no detailed activity record. Its saved status and approvals are still shown."; }
  return { checkedAt: now, code, label, detail, lastSignalAt: latest("last_signal"), lastEvidenceAt: latest("last_evidence"), activeWorkers: workers.length, issues, limited: limited || communication.limited || operationsLimited };
}
