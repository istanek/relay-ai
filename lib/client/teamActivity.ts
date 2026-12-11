import type { CodingActivityParticipant, Conversation } from "../types";

export type ActivityKind = "working" | "completed" | "attention" | "waiting";
export function codingActivityKind(participant: CodingActivityParticipant): ActivityKind {
  if (["planning", "working", "coding", "reviewing"].includes(participant.phase)) return "working";
  if (participant.phase === "completed") return "completed";
  if (participant.phase === "attention") return "attention";
  return "waiting";
}
/** What a chat's task is doing, for the status of each bot in the bot menu (botActivity.ts). */
export function taskActivity(chat: Conversation): { kind: ActivityKind; label: string } | null {
  const activity = chat.activity ?? chat.codingActivity?.activity;
  if (activity?.stopping) return { kind: "waiting", label: "Stopping" };
  if (activity?.pendingApprovals) return { kind: "attention", label: "Approval needed" };
  if (activity?.running) return { kind: "working", label: "Working" };
  if (chat.codingActivity?.reviewer.phase === "stopping" || chat.codingActivity?.worker.phase === "stopping") return { kind: "waiting", label: "Stopping" };
  if (chat.codingActivity && [chat.codingActivity.worker, chat.codingActivity.reviewer].some(role => role.label === "Approval needed")) return { kind: "attention", label: "Approval needed" };
  if (chat.awaitingApproval) return { kind: "attention", label: "Approval needed" };
  if (chat.running) return { kind: "working", label: "Working" };
  switch (chat.lastRunStatus) {
    case "completed": return { kind: "completed", label: "Completed" };
    case "failed": return { kind: "attention", label: "Failed" };
    case "interrupted": return { kind: "attention", label: "Interrupted" };
    case "budget_exhausted": return { kind: "attention", label: "Request limit reached" };
    case "needs_review": return { kind: "attention", label: "Needs attention" };
    default: return null;
  }
}
