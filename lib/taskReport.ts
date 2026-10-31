import { db } from "./db";
import type { AgentMessage } from "./agentCommunication";
import { agentMessageView } from "./agentCommunicationView";
import type { RunStatus } from "./types";

type Bot = { id: string | null; name: string | null };
type VerificationSummary = { passed: boolean; checkedAt: number; checks: number; passedChecks: number; failedChecks: number };
export type TaskReport = {
  version: 1;
  selectedRunId: string;
  taskId: string | null;
  generatedAt: number;
  coverage: "recorded_task" | "selected_run_only";
  notes: string[];
  attempts: {
    runId: string; conversationId: string; attempt: number | null; parentRunId: string | null; previousRunId: string | null;
    bot: Bot; role: "task_owner" | "worker"; assignment: string | null;
    status: RunStatus; error: string; started: number; ended: number | null; endpoint: string; model: string;
    rounds: number | null; receiptAvailable: boolean; verification: VerificationSummary | null;
  }[];
  messages: (ReturnType<typeof agentMessageView> & {
    taskId: string; state: AgentMessage["state"]; expires: number; reason: string;
    coordinatorContextMessageId: string | null; workerReplyMessageId: string | null; replyReceived: boolean;
  })[];
};

type AttemptRow = {
  id: string; conversation_id: string; bot_snapshot: string; bot_id: string;
  attempt_no: number | null; parent_run_id: string | null; previous_run_id: string | null; assignment: string | null;
  status: RunStatus; error: string; started: number; ended: number | null; endpoint: string; model: string;
  stats: string | null; receipt: string | null;
};
function object(text: string | null): Record<string, unknown> | null {
  try { const value = JSON.parse(text ?? "null"); return value && typeof value === "object" && !Array.isArray(value) ? value : null; }
  catch { return null; }
}
function botIdentity(row: AttemptRow): Bot {
  const snapshot = object(row.bot_snapshot);
  // Do not replace a historical name with today's bot configuration, or export its instructions/avatar.
  return { id: typeof snapshot?.id === "string" ? snapshot.id : row.bot_id || null,
    name: typeof snapshot?.name === "string" ? snapshot.name : null };
}
function verificationSummary(receipt: Record<string, unknown> | null): VerificationSummary | null {
  const value = receipt?.verification;
  if (!value || typeof value !== "object") return null;
  const check = value as Record<string, unknown>;
  if (typeof check.passed !== "boolean" || typeof check.checkedAt !== "number" || !Array.isArray(check.results)
    || !check.results.every(result => result && typeof result.passed === "boolean")) return null;
  const passed = check.results.filter(result => result.passed).length;
  return { passed: check.passed, checkedAt: check.checkedAt, checks: check.results.length, passedChecks: passed, failedChecks: check.results.length - passed };
}

/** Read-only export supplement. Keep saved run evidence intact; gather all
 * explicitly bound attempts, including earlier workers, from the durable ledger.
 * Never infer a task from a conversation or use today's conversation verification. */
export function taskReportForRun(runId: string, now = Date.now()): TaskReport | null {
  const store = db();
  if (!store.prepare("SELECT 1 FROM runs WHERE id=?").get(runId)) return null;
  const binding = store.prepare("SELECT task_id FROM task_attempts WHERE run_id=?").get(runId) as { task_id: string } | undefined;
  const taskId = binding?.task_id ?? null;
  const rows = store.prepare(`SELECT r.id,r.conversation_id,r.bot_snapshot,c.bot_id,r.status,r.error,r.started,r.ended,r.endpoint,r.model,r.stats,r.receipt,
    a.attempt_no,a.previous_run_id,coalesce(a.parent_run_id,d.parent_run_id) AS parent_run_id,d.title AS assignment
    FROM runs r JOIN conversations c ON c.id=r.conversation_id
    LEFT JOIN task_attempts a ON a.run_id=r.id LEFT JOIN delegated_runs d ON d.run_id=r.id
    WHERE ${taskId ? "a.task_id=?" : "r.id=?"} ORDER BY r.started,r.rowid`).all(taskId ?? runId) as AttemptRow[];
  // A task has its own message budget. Query its ledger directly: the panel's
  // newest-run/visible-node limits must never silently trim a downloaded history.
  const messages = taskId ? store.prepare("SELECT * FROM agent_messages WHERE task_id=? ORDER BY created,rowid").all(taskId) as AgentMessage[] : [];
  return {
    version: 1, selectedRunId: runId, taskId, generatedAt: now, coverage: taskId ? "recorded_task" : "selected_run_only",
    notes: [
      taskId ? "All retained attempts explicitly bound to this task, including workers and later continuations, as of generatedAt. Deleted or untracked history cannot be reconstructed."
        : "This run has no durable task binding. Only the selected run is included; earlier attempts and team communication are unknown.",
      "Verification summaries come only from each run's saved receipt. Missing verification is unknown, not a passed check. The selected receipt's original evidence is unchanged.",
      "Team messages are agent reports, not independent verification or user authorization. replyReceived means the reply was committed to the worker's tool history, not understood or acted on.",
    ],
    attempts: rows.map(row => {
      const receipt = object(row.receipt), stats = object(row.stats), rounds = stats?.rounds;
      return { runId: row.id, conversationId: row.conversation_id, attempt: row.attempt_no, parentRunId: row.parent_run_id, previousRunId: row.previous_run_id,
        bot: botIdentity(row), role: row.parent_run_id ? "worker" : "task_owner", assignment: row.assignment,
        status: row.status, error: row.error, started: row.started, ended: row.ended, endpoint: row.endpoint, model: row.model,
        rounds: typeof rounds === "number" && Number.isSafeInteger(rounds) && rounds >= 0 ? rounds : null,
        receiptAvailable: receipt !== null, verification: verificationSummary(receipt) };
    }),
    messages: messages.map(row => ({ ...agentMessageView(row, now), taskId: row.task_id, state: row.state, expires: row.expires, reason: row.reason,
      coordinatorContextMessageId: row.parent_message_id, workerReplyMessageId: row.reply_message_id, replyReceived: Boolean(row.reply_message_id) })),
  };
}
