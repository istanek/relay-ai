export type ScheduledTask = {
  cron: string; timezone: string; bot_id: string;
  id: string; name: string; prompt: string; workspace: string; endpoint: string; model: string;
  enabled: number; next_run: number; interval_minutes: number; created: number; run_requested: number;
  active_run: string | null; last_run: string | null; last_error: string;
  /** Runs in a row that ended without delivering an answer; a recurring schedule pauses at three. */
  consecutive_failures: number;
};

/** What an unattended run is told about itself (lib/team/scheduledTasks.ts → runChat options). */
export type ScheduledRunInfo = { name: string; recurring: boolean; intervalMinutes: number; cron: string; timezone: string; startedAt: number; previousRunAt: number | null };
