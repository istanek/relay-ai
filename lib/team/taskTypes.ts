import type { GoogleCleanupRules } from "../integrations/googleWorkspaceTypes";
export type ScheduledTask = {
  cron: string; timezone: string; bot_id: string;
  id: string; name: string; prompt: string; workspace: string; endpoint: string; model: string;
  enabled: number; next_run: number; interval_minutes: number; created: number; run_requested: number;
  active_run: string | null; last_run: string | null; last_error: string;
  /** Runs in a row that ended without delivering an answer; a recurring schedule pauses at three. */
  consecutive_failures: number;
  /** 1: after its runs have read outside content, commands and installs follow the approval mode instead of always
   * waiting for the user (lib/tools/untrustedContent.ts). Set only by the user, in the task editor; 0 for a task a bot
   * scheduled and for an imported one. */
  unattended_commands: number;
  /** 1: each run of a repeating task is told how the task's last delivered answer began (lib/team/lastReport.ts). Set only
   * by the user, in the task editor; 0 for a task a bot scheduled and for an imported one. */
  last_report: number;
  /** 1: every run of the task works in one chat, with what was said there before it, instead of a chat of its own
   * (taskChat in lib/team/scheduledTasks.ts). Set by the user in the editor of a repeating task, or by the bot that
   * schedules a task for its own chat with the user's confirmation; 0 for an imported one. chat_id: that chat, ''
   * until the task has one. */
  same_chat: number; chat_id: string;
  /** When the bot of a repeating task that keeps to one chat last told the user that its goal is reached (GOAL_TOOL);
   * 0 for never, and again once the user changes the task's instructions. The schedule goes on either way. */
  goal_reached: number;
  /** A condition on each occurrence (lib/team/taskTrigger.ts): '' for none, "folder", "page" or "mail". trigger_config: its settings as
   * JSON. trigger_state: what the last check saw, as JSON; the tasks route does not send it to the page. */
  trigger_kind: string; trigger_config: string; trigger_state: string;
};

/** What an unattended run is told about itself (lib/team/scheduledTasks.ts → runChat options). */
export type ScheduledRunInfo = { name: string; recurring: boolean; intervalMinutes: number; cron: string; timezone: string; startedAt: number; previousRunAt: number | null;
  /** How the task's last delivered answer began, when it ended and how long it was in all; absent unless the task's
   * switch is on and there is one to tell (lib/team/lastReport.ts). */
  previousReport?: { at: number; text: string; total: number };
  /** The task's condition and what changed since it was last checked; absent for a task without one. */
  trigger?: TriggerChange;
  /** The run works in a chat that existed before it: the task's own from its earlier runs, or the one it was scheduled from. */
  sameChat?: true;
  /** The run is one of a repeating task that keeps to one chat: it works toward a goal over days and may report it reached. */
  standing?: true;
  /** The commands the user allowed the task that run now without waiting after outside content (commandsToTell in
   * lib/team/scheduledTasks.ts); absent when there is none to tell. */
  cleanup?: GoogleCleanupRules;
  allowedCommands?: string[] };
/** The tool with which the bot of a repeating task that keeps to one chat tells the user that the task's goal is reached. */
export const GOAL_TOOL = "report_goal_reached";
/** What changed in the folder a task watches, as its run is told: names below the folder, at most TRIGGER_NAMES of
 * each, and how many more there are. All three empty: nothing changed, and the user started the run by hand. For a
 * page (lib/team/pageTrigger.ts) the run is told the address and whether a change started it; nothing the page says.
 * For mail (lib/team/mailTrigger.ts) it is told the search and how many new messages matched, `more` when there may be
 * more than that; nothing a message says. A count of 0: the user started the run by hand. */
export type TriggerChange = { kind: "folder"; path: string; added: string[]; changed: string[]; removed: string[]; more: number }
  | { kind: "page"; url: string; changed: boolean }
  | { kind: "mail"; query: string; count: number; more: boolean };
