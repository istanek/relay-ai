export type ScheduledTask = {
  cron: string; timezone: string; bot_id: string;
  id: string; name: string; prompt: string; workspace: string; endpoint: string; model: string;
  enabled: number; next_run: number; interval_minutes: number; created: number; run_requested: number;
  active_run: string | null; last_run: string | null; last_error: string;
};
