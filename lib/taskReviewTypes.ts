export type TaskReviewDraft = {
  bot_id: string; name: string; prompt: string; endpoint: string; model: string;
  workspace: string;
  schedule: { kind: "once" | "interval" | "cron"; start: string; interval: number; cron: string; timezone: string };
};
export type TaskReview = {
  status: "clear" | "needs_clarification";
  explanation: string;
  suggestion: string | null;
  questions: string[];
};
