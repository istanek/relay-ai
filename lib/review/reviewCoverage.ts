import type { CoverageGap } from "../types";

/**
 * What the reviewer did not see whole, as a canonical ordered list instead of
 * one boolean. A gap blocks "supported" only for the questions it can change:
 * a shortened answer or tool result can hide the decisive sentence, while a
 * trimmed chat history, an omitted image or a shortened requested action are
 * reported but never decide a status (model-jaggedness: irrelevant context is a
 * distractor, so trimming it is the recommended practice, not a defect).
 */
export const GAP_ORDER: readonly CoverageGap[] = ["answer_truncated", "request_truncated", "evidence_truncated", "tools_omitted", "criteria_omitted", "actions_truncated", "context_trimmed", "context_omitted", "earlier_runs_omitted", "attachment_truncated", "images_omitted"];

/** Question ids (or the criterion_* wildcard) whose decision a gap can invalidate; an empty list means informational only.
 * earlier_runs_omitted is informational: a follow-up's review got no earlier-run results at all before they were added,
 * and a gap in what it now gets must not route a run differently from then. */
export const GAP_EFFECTS: Record<CoverageGap, readonly string[]> = {
  answer_truncated: ["addresses_request", "unsupported_completion", "research_grounded", "criterion_*"],
  request_truncated: ["addresses_request"],
  evidence_truncated: ["unsupported_completion", "research_grounded", "criterion_*"],
  tools_omitted: ["unsupported_completion", "research_grounded", "criterion_*"],
  criteria_omitted: ["criterion_*"],
  actions_truncated: [], context_trimmed: [], context_omitted: [], earlier_runs_omitted: [], attachment_truncated: [], images_omitted: [],
};

/** Gaps in the tool results themselves; they set the Jev-facing `evidence_coverage` and raise the flag threshold of unsupported_completion. A shortened requested_action is not one: the completion question already treats the action text as intent, not evidence. */
export const EVIDENCE_GAPS: ReadonlySet<CoverageGap> = new Set<CoverageGap>(["evidence_truncated", "tools_omitted"]);

/** The single place that turns per-cause booleans into the canonical ordered list. */
export function reviewGaps(facts: Partial<Record<CoverageGap, boolean>>): CoverageGap[] {
  return GAP_ORDER.filter(gap => facts[gap]);
}

export function gapAffects(gap: CoverageGap, questionId: string): boolean {
  // A receipt written by a later build may name a gap this build does not know; it renders as informational instead of throwing.
  return (GAP_EFFECTS[gap] ?? []).some(target => target === questionId || (target === "criterion_*" && questionId.startsWith("criterion_")));
}

/** Gaps that can change the status of at least one question that was actually asked. */
export function blockingGaps(gaps: readonly CoverageGap[], askedIds: readonly string[]): CoverageGap[] {
  return gaps.filter(gap => askedIds.some(id => gapAffects(gap, id)));
}

/** Jev-facing description of the `evidence` array only; the review's own `coverage` covers every input. */
export function evidenceCoverage(gaps: readonly CoverageGap[]): "complete" | "excerpted" {
  return gaps.some(gap => EVIDENCE_GAPS.has(gap)) ? "excerpted" : "complete";
}
