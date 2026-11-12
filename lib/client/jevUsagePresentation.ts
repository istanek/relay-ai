import type { JevUsageSummary, JevUsageTotals } from "../review/jevUsageTypes";

const count = (value: number) => value.toLocaleString("en-US");
const PURPOSE_LABELS: Record<string, string> = {
  start_task_route: "Task routing", start_specialist: "Specialist selection",
  start_coding_intent: "Coding intent",
  start_checkable: "Task checkability", start_request_brief: "New chat clarification", plan_review: "Plan review",
  research_relevance: "Search relevance", semantic_review: "Answer and source review",
  skill_shortlist: "Skill and tool suggestions", skill_recheck: "Skill comparison", external_content: "External content check",
};

/** Purpose values are internal telemetry labels, not provider text or task content. */
export function jevPurposeLabel(purpose: string): string {
  return PURPOSE_LABELS[purpose] ?? "Other judgment";
}

export function jevUsageScope(scope: JevUsageSummary["scope"]): string {
  return scope === "task" ? "Whole task, including workers and Continue."
    : scope === "week" ? "Requests recorded in this time window." : "This run only.";
}

export function jevRequestLine(usage: JevUsageTotals): string {
  if (usage.requests === 0) return "No recorded requests";
  if (usage.requests === 0) return "No recorded requests";
  const statuses = [
    usage.succeeded > 0 ? `${count(usage.succeeded)} received` : "",
    usage.failed > 0 ? `${count(usage.failed)} failed` : "",
    usage.pending > 0 ? `${count(usage.pending)} unfinished` : "",
  ].filter(Boolean);
  return `${count(usage.requests)} request${usage.requests === 1 ? "" : "s"}${statuses.length ? ` · ${statuses.join(" · ")}` : ""}`;
}

/** Known subtotals remain visibly partial; a missing provider figure is never displayed as zero. */
export function jevTokenFigure(value: number | null, usage: JevUsageTotals): string {
  return value === null ? "Not reported" : `${count(value)}${usage.usageReported < usage.requests ? " (partial)" : ""}`;
}

export function jevDurationFigure(usage: JevUsageTotals): string {
  if (usage.durationMs === null) return "Not measured";
  const duration = usage.durationMs < 1000 ? `${Math.round(usage.durationMs)} ms` : `${(usage.durationMs / 1000).toFixed(1)} s`;
  return `${duration}${usage.timedRequests < usage.requests ? " (partial)" : ""}`;
}

export function jevTrackingNote(trackingSince: number): string {
  const date = new Date(trackingSince);
  return Number.isFinite(date.getTime())
    ? `All-purpose tracking began ${date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" })}. Earlier requests may be missing.`
    : "Earlier requests may be missing from this record.";
}
