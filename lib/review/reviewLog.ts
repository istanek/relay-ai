import type { ReviewAnswer, SemanticReview } from "../types";
import { reviewAnswers } from "./reviewPresentation";

/**
 * The review.finished log line: what the Jev review decided, as ids and numbers only, so the causes of needs_review can be
 * counted and the thresholds re-scored on real runs (the log alone could only guess them from the detail text). Never
 * criterion labels, detail text or evidence: labels can quote the user. Bounded to REVIEW_LOG_BYTES per line.
 *
 * Per question id: "<decision> <p>" for a noul (its probability), "<decision> <p> <confidence>" for a choice (the chosen
 * option's probability); an undecided choice is "unclear/<its most probable option>". A choice whose lean its split
 * decides (undecided, or "not shown by evidence": leansNegative) adds the whole split in its question's option order,
 * provides_outcome/explains_blocker/other or met/unmet/not_shown: "unclear/not_shown .41 .10 .19/.40/.41". So the lean
 * margin and deciding mass can be re-scored from the log alone. Rounded to two decimals. A line over the bound lists its
 * criteria in id order, first with all numbers, then with the split alone ("unclear .19/.40/.41"), then bare.
 */
export const REVIEW_LOG_BYTES = 650;
const figure = (value: number) => (Math.round(value * 100) / 100).toFixed(2).replace(/^0(?=\.)/, "");
/** The option order of a logged split: each question's own, so three figures name their options without the names. */
const SPLIT_ORDER = ["provides_outcome", "explains_blocker", "other", "met", "unmet", "not_shown"];
const rank = (option: string) => { const index = SPLIT_ORDER.indexOf(option); return index < 0 ? SPLIT_ORDER.length : index; };
const split = (probabilities: Record<string, number>) => Object.keys(probabilities).sort((a, b) => rank(a) - rank(b)).map(option => figure(probabilities[option])).join("/");
/** One question's code: with its numbers, with only the split that decides its lean (a long line's criteria), or the decision alone. */
function code(answer: ReviewAnswer, detail: "numbers" | "split" | "decision" = "numbers"): string {
  const decision = answer.kind === "choice" && answer.decision === "unclear" ? `unclear/${answer.value}` : answer.decision;
  const splits = answer.kind === "choice" && (answer.decision === "unclear" || answer.decision === "not_shown") ? split(answer.probabilities) : "";
  if (detail === "decision") return decision;
  // The split names the most probable option itself.
  if (detail === "split") return splits ? `${answer.decision} ${splits}` : decision;
  if (answer.kind === "noul") return `${decision} ${figure(answer.value)}`;
  return `${decision} ${figure(answer.probabilities[answer.value] ?? 0)} ${figure(answer.confidence)}${splits ? ` ${splits}` : ""}`;
}
/** What log() adds around the fields, at its longest (a ten-digit pid). */
const lineBytes = (fields: Record<string, unknown>) => Buffer.byteLength(JSON.stringify({ ts: new Date(0).toISOString(), level: "info", event: "review.finished", pid: 4294967295, ...fields })) + 1;

export function reviewLogFields(runId: string, review: SemanticReview, extra: { cached?: boolean } = {}): Record<string, unknown> {
  const answers = Object.entries(reviewAnswers(review));
  const steers = answers.filter(([id]) => id.startsWith("steers_")), criteria = answers.filter(([id]) => /^criterion_\d+$/.test(id));
  const build = (level: number) => {
    // Too long (research with six sources, eight criteria, every gap): the advisory steering questions become a count,
    // then the criteria a list in id order, then that list keeps only the splits that decide a lean, then only the
    // decisions, then the gaps lose their ids.
    const q: Record<string, string> = {};
    for (const [id, answer] of answers) if ((level < 1 || !id.startsWith("steers_")) && (level < 2 || !/^criterion_\d+$/.test(id))) q[id] = code(answer);
    if (level >= 1 && steers.length) q.steers = `${steers.filter(([, answer]) => answer.decision === "yes").length}/${steers.length} yes`;
    const list = level >= 2 && criteria.length ? { criteria: criteria.sort(([a], [b]) => Number(a.slice(10)) - Number(b.slice(10))).map(([, answer]) => code(answer, level < 3 ? "numbers" : level < 4 ? "split" : "decision")) } : {};
    const gaps = review.gaps ?? [];
    return { runId, status: review.status, ...(extra.cached ? { cached: true } : {}), q, ...list, gaps: level >= 5 ? gaps.length : gaps,
      evidenceBytes: review.evidenceBytes?.supplied ?? 0, originalBytes: review.evidenceBytes?.original ?? 0, omittedTools: review.evidenceBytes?.omittedTools ?? 0,
      earlierRuns: review.evidenceBytes?.earlierRuns ?? 0, ...(review.language ? { lang: review.language } : {}), ms: review.ms };
  };
  for (let level = 0; level <= 5; level++) { const fields = build(level); if (lineBytes(fields) <= REVIEW_LOG_BYTES) return fields; }
  // Only a question set larger than this build asks can get here; the bound still holds.
  return { runId, status: review.status, shortened: true, gaps: (review.gaps ?? []).length, earlierRuns: review.evidenceBytes?.earlierRuns ?? 0, ms: review.ms };
}
