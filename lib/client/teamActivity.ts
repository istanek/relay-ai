import type { CodingActivityParticipant, Conversation } from "../types";

export type ActivityReadState = { since: number; seen: Record<string, string> };
export type ActivityKind = "working" | "completed" | "attention" | "waiting";
export function codingActivityKind(participant: CodingActivityParticipant): ActivityKind {
  if (["planning", "working", "coding", "reviewing"].includes(participant.phase)) return "working";
  if (participant.phase === "completed") return "completed";
  if (participant.phase === "attention") return "attention";
  return "waiting";
}
export function activityToken(chat: Conversation): string {
  return `${chat.lastRunId ?? ""}:${chat.lastRunEnded ?? ""}:${chat.lastRunStatus ?? ""}`;
}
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
/** One task-level label; a finished worker/review never implies the parent task has finished. */
export function taskActivitySummary(chat: Conversation): { kind: ActivityKind; label: string } | null {
  const state = taskActivity(chat);
  if (chat.activity && state?.kind === "working") return { kind: "working", label: chat.activity.phaseStatus };
  if (state?.kind !== "working" || !chat.codingActivity) return state;
  if (chat.codingActivity.activity) return { kind: "working", label: chat.codingActivity.activity.phaseStatus };
  const { worker, reviewer } = chat.codingActivity;
  if (reviewer.phase === "reviewing") return { kind: "working", label: "Reviewing" };
  if (worker.phase === "coding") return { kind: "working", label: "Coding" };
  if (reviewer.phase === "planning") return { kind: "working", label: "Planning" };
  if (worker.phase === "completed" && reviewer.phase === "completed") return { kind: "working", label: "Finishing" };
  return state;
}
export function unreadActivity(chat: Conversation, read: ActivityReadState): boolean {
  // Worker chats remain inspectable, but their activity belongs to the parent
  // task. Counting them here would turn one team task into dozens of badges.
  if (chat.delegation) return false;
  if (chat.running || chat.awaitingApproval) return true;
  return !!taskActivity(chat) && (chat.lastRunEnded ?? 0) >= read.since && read.seen[chat.id] !== activityToken(chat);
}
export function readActivityState(raw: string | null, now: number): ActivityReadState {
  try {
    const parsed = JSON.parse(raw ?? "null");
    if (parsed && Number.isFinite(parsed.since) && parsed.since >= 0 && parsed.seen && typeof parsed.seen === "object" && !Array.isArray(parsed.seen)) {
      return { since: parsed.since, seen: Object.fromEntries(Object.entries(parsed.seen).filter((entry): entry is [string, string] => typeof entry[1] === "string").slice(-500)) };
    }
  } catch { /* Optional local notification history. */ }
  return { since: now, seen: {} };
}
