/** Metadata for actual HTTP attempts, separate from Jev's semantic judgments and task allowances. */
export type JevUsageTotals = {
  requests: number; succeeded: number; failed: number; pending: number;
  inputTokens: number | null; outputTokens: number | null; usageReported: number;
  durationMs: number | null; timedRequests: number;
};
export type JevUsageSummary = JevUsageTotals & {
  scope: "run" | "task" | "week";
  purposes: (JevUsageTotals & { purpose: string })[];
  /** Older calls are not reconstructed as zero usage. */
  trackingSince: number;
};
