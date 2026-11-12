import type { Conversation } from "../types";
import { codingActivityKind, taskActivity, type ActivityKind } from "./teamActivity";

export type BotActivity = { kind: ActivityKind; label: string };
type LiveConversation = { conversationId: string | null; botId: string; runId: string | null; running: boolean };

/** A hosted coding chat belongs to its worker, but its parent run belongs to the reviewer. */
export function botActivity(botId: string, conversations: Conversation[], live?: LiveConversation): BotActivity | null {
  const candidates: { activity: BotActivity | null; active: boolean; ended: number }[] = [];
  let projectedLiveRun = false;
  for (const chat of conversations) {
    const isLive = live?.running && chat.id === live.conversationId;
    // A local new send may precede the next list poll. Never reuse the preceding task's roles for it.
    const previousTask = isLive && (live.runId ? chat.codingActivity?.runId !== live.runId : !chat.running);
    const coding = chat.codingActivity && !previousTask ? chat.codingActivity : undefined;
    if (isLive && coding) projectedLiveRun = true;
    if (coding) {
      for (const participant of [coding.worker, coding.reviewer]) if (participant.bot.id === botId) {
        candidates.push({ activity: { kind: codingActivityKind(participant), label: participant.label }, active: !!chat.running || !!chat.awaitingApproval, ended: chat.lastRunEnded ?? 0 });
      }
    } else if (chat.bot_id === botId) {
      const state = taskActivity({ ...chat, codingActivity: undefined });
      candidates.push({ activity: state ? { kind: state.kind, label: state.kind === "working" ? "Working" : state.kind === "completed" ? "Completed" : "Needs attention" } : null,
        active: !!chat.running || !!chat.awaitingApproval, ended: chat.lastRunEnded ?? 0 });
    }
  }
  // Preserve immediate feedback before the first list poll, but never override known coding roles.
  if (live?.running && live.botId === botId && !projectedLiveRun) candidates.push({ activity: { kind: "working", label: "Working" }, active: true, ended: 0 });
  const priority: Record<ActivityKind, number> = { attention: 3, working: 2, waiting: 1, completed: 0 };
  const active = candidates.filter(item => item.active && item.activity).sort((a, b) => priority[b.activity!.kind] - priority[a.activity!.kind]);
  if (active.length) return active[0].activity;
  // Completion badges retain the existing latest-result behavior, independently of unread notifications.
  return candidates.sort((a, b) => b.ended - a.ended)[0]?.activity ?? null;
}
