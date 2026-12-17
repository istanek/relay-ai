import { log } from "./log";

/**
 * One way for the app to say that something waits for the user, when nobody is looking at where it says so.
 *
 * Work that runs without the user (a schedule, and later a goal or a trigger) stops in places the user is not
 * watching: the Tasks panel says "Paused", an approval card sits in a chat nobody has open. Until 2026-12-10 the one
 * such case with a way out of the app, a schedule that paused itself, had a hook of its own. Each further case would
 * have added another, so they share this one (owner decision of that day).
 *
 * The desktop shell installs `__sparkChatAttention` and turns an item into a notification (electron/main.js). Under
 * `next dev`, in a test or on a server the hook is absent and the item is a line in the log, which it always is.
 *
 * - schedule_paused: a schedule stopped itself after its failures (lib/team/scheduledTasks.ts).
 * - unattended_approval: a run that nobody started by hand waits for an approval, and has only minutes for it
 *   (lib/tools/toolApprovals.ts UNATTENDED_APPROVAL_MS).
 * - autonomy_cap: work without the user reached its hourly limit of model requests and a run of it stopped
 *   (lib/team/taskCoordinator.ts reserveTaskRound).
 * - self_adjusted: the app changed a setting by itself from the experience book, or took such a change back
 *   (lib/review/selfAdjust.ts). Nothing waits here; the user is told what changed and where to undo it.
 * - goal_reached: the bot of a repeating task that keeps to one chat says the task's goal is reached (report_goal_reached
 *   in lib/tools/tools.ts). The schedule goes on: pausing it is the user's, and this is how they learn it is time.
 */
export type Attention = { kind: "schedule_paused" | "unattended_approval" | "autonomy_cap" | "self_adjusted" | "goal_reached"; title: string; reason: string;
  conversationId?: string };

export function needsAttention(item: Attention) {
  log("warn", "attention", { kind: item.kind, title: item.title.slice(0, 120), reason: item.reason.slice(0, 300), conversationId: item.conversationId });
  try { (globalThis as { __sparkChatAttention?: (item: Attention) => void }).__sparkChatAttention?.(item); }
  catch { /* A notification that cannot be shown must never hold up the work that raised it. */ }
}
