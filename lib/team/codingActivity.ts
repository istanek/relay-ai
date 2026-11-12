import { codingStore } from "./codingOrchestrationState";
import { getBot } from "./bots";
import { botIdentity, type BotIdentity } from "./botTypes";
import type { CodingActivity, CodingActivityParticipant, RunStatus } from "../types";
import { attemptActivities, type AttemptActivity } from "../agent/attemptActivity";

type ActivityRun = { id: string; status: RunStatus; cancel_requested: number | null; bot_snapshot: string; approval: number };
type ActivityRow = ActivityRun & { config: string; child_id: string | null; child_status: RunStatus | null; child_cancel: number | null; child_bot: string | null; child_approval: number };
type PinnedIdentities = { orchestratorBotId: string; workerBotId: string; worker?: BotIdentity };

function identity(snapshot: string | null, id: string, fallback?: BotIdentity): BotIdentity {
  try {
    const saved = JSON.parse(snapshot || "null");
    if (saved?.id === id && typeof saved.name === "string" && typeof saved.avatar === "string" && typeof saved.color === "string") return botIdentity(saved);
  } catch { /* Older runs may not have a snapshot. */ }
  if (fallback?.id === id) return botIdentity(fallback);
  try { const bot = getBot(id); if (bot.id === id) return botIdentity(bot); } catch { /* Removed bot: retain its actual ID. */ }
  return { id, name: id, avatar: "◇", color: "#888888" };
}

function terminalReviewer(status: RunStatus): Pick<CodingActivityParticipant, "phase" | "label"> {
  if (status === "completed") return { phase: "completed", label: "Review complete" };
  if (status === "stopped") return { phase: "stopped", label: "Stopped" };
  return { phase: "attention", label: status === "budget_exhausted" ? "Request limit reached" : status === "failed" ? "Failed" : status === "interrupted" ? "Interrupted" : "Needs attention" };
}

/** One bounded metadata query, without scanning transcripts, reading artifacts or contacting a model. */
export function codingActivities(runIds: string[], activities: Map<string, AttemptActivity> = attemptActivities(runIds)): Map<string, CodingActivity> {
  const result = new Map<string, CodingActivity>();
  if (!runIds.length) return result;
  const rows = codingStore().prepare(`SELECT r.id,r.status,r.cancel_requested,r.bot_snapshot,t.config,
    EXISTS(SELECT 1 FROM task_approvals a WHERE a.run_id=r.id AND a.state='pending' AND a.expires>?) approval,
    c.id child_id,c.status child_status,c.cancel_requested child_cancel,c.bot_snapshot child_bot,
    EXISTS(SELECT 1 FROM task_approvals a WHERE a.run_id=c.id AND a.state='pending' AND a.expires>?) child_approval
    FROM runs r JOIN task_attempts a ON a.run_id=r.id AND a.parent_run_id IS NULL
    JOIN coding_tasks t ON t.task_id=a.task_id
    LEFT JOIN coding_workers w ON w.run_id=(SELECT latest.run_id FROM coding_workers latest
      WHERE latest.task_id=t.task_id ORDER BY latest.ordinal DESC LIMIT 1)
    LEFT JOIN runs c ON c.id=w.run_id
    WHERE r.id IN (SELECT value FROM json_each(?))`).all(Date.now(), Date.now(), JSON.stringify(runIds)) as ActivityRow[];
  for (const row of rows) {
    let config: PinnedIdentities;
    try { config = JSON.parse(row.config); } catch { continue; }
    if (typeof config?.orchestratorBotId !== "string" || typeof config?.workerBotId !== "string") continue;
    const reviewer: CodingActivityParticipant = { bot: identity(row.bot_snapshot, config.orchestratorBotId), runId: row.id, phase: "planning", label: "Planning" };
    const worker: CodingActivityParticipant = { bot: identity(row.child_bot, config.workerBotId, config.worker), ...(row.child_id ? { runId: row.child_id } : {}), phase: "waiting", label: "Waiting for assignment" };
    const parentRunning = row.status === "running", childRunning = row.child_status === "running";
    if (row.child_id) {
      if (childRunning) Object.assign(worker, row.cancel_requested || row.child_cancel ? { phase: "stopping", label: "Stopping" }
        : row.child_approval ? { phase: "attention", label: "Approval needed" }
        : parentRunning ? { phase: "coding", label: "Coding" } : { phase: "attention", label: "Worker still active" });
      else Object.assign(worker, row.child_status === "completed"
        ? row.status === "completed" ? { phase: "completed", label: "Implementation completed" } : { phase: "returned", label: "Implementation returned" }
        : row.child_status === "stopped" ? { phase: "stopped", label: "Implementation stopped" } : { phase: "attention", label: "Partial implementation returned" });
    }
    if (!parentRunning) Object.assign(reviewer, terminalReviewer(row.status));
    else if (row.cancel_requested) Object.assign(reviewer, { phase: "stopping", label: "Stopping" });
    else if (row.approval) Object.assign(reviewer, { phase: "attention", label: "Approval needed" });
    else if (childRunning) Object.assign(reviewer, { phase: "waiting", label: row.child_cancel ? "Waiting for worker cleanup" : row.child_approval ? "Waiting for approval" : "Review pending" });
    else {
      const activity = activities.get(row.id);
      Object.assign(reviewer, activity?.phase === "review" ? { phase: "reviewing", label: "Reviewing" }
        : activity?.phase === "assign" ? { phase: "working", label: "Assigning work" }
        : activity?.phase === "work" ? { phase: "working", label: "Working" } : { phase: "planning", label: "Planning" });
    }
    // A terminal parent before its first dispatch never has a queued worker.
    if (!parentRunning && !row.child_id) Object.assign(worker, { phase: "stopped", label: "Not started" });
    result.set(row.id, { runId: row.id, reviewer, worker, activity: activities.get(row.id) });
  }
  return result;
}
