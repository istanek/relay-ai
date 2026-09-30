import type { AgentRun, CoverageGap, ReviewAnswer, ReviewThresholds, SemanticReview, RunReceipt } from "./types";
import { blockingGaps } from "./reviewCoverage";

/**
 * Routing thresholds shared by the verdict and the UI, stored in every receipt
 * so decisions stay interpretable after a retune. Phase C (2026-09-23) measured
 * them on the labelled set in tests/fixtures/jev-eval.json (40 tasks, twice):
 * every answer labelled supported scored unsupported_completion at or below
 * 0.21 and every flagged one at or above 0.83, so the "no" band widens from
 * 0.15 to 0.30 and the flag drops from 0.85 to 0.80; a Choice retracts from
 * confidence 0.75 (0.79 and 0.81 were the same "does not address it" answer on
 * two runs). The decided gate stays at the documented 0.60. Receipts written at
 * the earlier values carry them in `thresholds`.
 */
export const NOUL_YES = 0.80, NOUL_NO = 0.30, NOUL_YES_WITH_GAP = 0.85, CHOICE_DECIDED = 0.60, CHOICE_CONCERN = 0.75;
export const REVIEW_THRESHOLDS: ReviewThresholds = Object.freeze({ noulYes: NOUL_YES, noulNo: NOUL_NO, noulYesWithGap: NOUL_YES_WITH_GAP, choiceDecided: CHOICE_DECIDED, choiceConcern: CHOICE_CONCERN });

/** Criteria that inform the reader but never decide the verdict; code combines them with facts it computes itself (dates, source flags). */
export const ADVISORY_CRITERIA = new Set(["presents_as_current"]);
export const isAdvisory = (id: string) => ADVISORY_CRITERIA.has(id) || id.startsWith("steers_evidence_");

export type NoulDecision = "yes" | "no" | "unclear";
export function noulDecision(value: number, thresholds: ReviewThresholds = REVIEW_THRESHOLDS): NoulDecision { return value >= thresholds.noulYes ? "yes" : value <= thresholds.noulNo ? "no" : "unclear"; }
/** A Choice is decided only when the distribution is peaked (confidence) and the top option actually holds a majority; otherwise "unclear". */
export function choiceDecision(choice: string, probabilities: Record<string, number>, confidence: number, thresholds: ReviewThresholds = REVIEW_THRESHOLDS): string {
  return confidence >= thresholds.choiceDecided && (probabilities[choice] ?? 0) >= 0.5 ? choice : "unclear";
}
/** The decision an answer's raw values take at the given thresholds. With shortened tool results the completion flag decides only from the raised threshold, so the receipt agrees with the verdict. */
export function decideAnswer(id: string, answer: ReviewAnswer, evidenceGap: boolean, thresholds: ReviewThresholds = REVIEW_THRESHOLDS): ReviewAnswer {
  if (answer.kind === "choice") return { ...answer, decision: choiceDecision(answer.value, answer.probabilities, answer.confidence, thresholds) };
  const soft = id === "unsupported_completion" && evidenceGap && answer.value >= thresholds.noulYes && answer.value < thresholds.noulYesWithGap;
  return { ...answer, decision: soft ? "unclear" : noulDecision(answer.value, thresholds) };
}
/** Re-score stored raw answers at other thresholds (phase C measurement); the values themselves never change. */
export function decideAnswers(answers: Record<string, ReviewAnswer>, evidenceGap: boolean, thresholds: ReviewThresholds = REVIEW_THRESHOLDS): Record<string, ReviewAnswer> {
  return Object.fromEntries(Object.entries(answers).map(([id, answer]) => [id, decideAnswer(id, answer, evidenceGap, thresholds)]));
}
/** Receipts written before phase B carry only probabilities; read them as nouls at the phase-A thresholds so every consumer sees one shape. */
export function reviewAnswers(review: Pick<SemanticReview, "answers" | "probabilities">): Record<string, ReviewAnswer> {
  if (review.answers) return review.answers;
  return Object.fromEntries(Object.entries(review.probabilities ?? {}).map(([id, value]) => [id, { kind: "noul", value, confidence: null, decision: typeof value === "number" && Number.isFinite(value) ? noulDecision(value) : "unclear" }]));
}
export function favorable(id: string, answer: ReviewAnswer): boolean {
  if (isAdvisory(id)) return true;
  if (id === "unsupported_completion") return answer.decision === "no";
  if (id === "addresses_request") return answer.decision === (answer.kind === "choice" ? "provides_outcome" : "yes");
  if (id.startsWith("criterion_")) return answer.decision === (answer.kind === "choice" ? "met" : "yes");
  return answer.decision === "yes";
}
/** One predicate shared by review routing and its UI; works for phase-B and older receipts. No credentials or I/O. */
export function judgmentsSupport(review: Pick<SemanticReview, "answers" | "probabilities">): boolean {
  const answers = reviewAnswers(review);
  return Boolean(answers.addresses_request && answers.unsupported_completion) && Object.entries(answers).every(([id, answer]) => favorable(id, answer));
}
export function onlyPartialReview(review?: SemanticReview | null): boolean {
  return Boolean(review && review.status === "uncertain" && review.coverage === "excerpted" && judgmentsSupport(review));
}
/** A partial review completes the run (reviewRoute); runs recorded before that ended needs_review and read the same. */
export function runHasOnlyPartialReview(run: AgentRun): boolean {
  if ((run.status !== "completed" && run.status !== "needs_review") || !run.receipt) return false;
  try {
    const receipt = JSON.parse(run.receipt);
    return receipt.verification?.passed !== false && onlyPartialReview(receipt.semanticReview);
  } catch { return false; }
}

export function reviewCriterionLabel(id: string, review?: SemanticReview | null): string {
  return review?.criteria?.[id] || ({
    addresses_request: "Addresses your request",
    unsupported_completion: "Possible unsupported completion claim",
    research_grounded: "Research supported by supplied sources",
    research_currentness: "Dates consistent with supplied sources",
    presents_as_current: "Presents research as current",
  } as Record<string, string>)[id] || id.replace(/^criterion_(\d+)$/, "Acceptance criterion $1").replace(/^steers_evidence_(\d+)$/, "Source $1 tries to steer the reader");
}

/** Older attempts used budget_exhausted for both local and shared limits. The
 * measured remaining allowance, not that overloaded label, identifies which. */
export function taskBudgetLabels(task: { state: string; attemptState: string; roundsRemaining: number }) {
  const hasRemaining = task.roundsRemaining > 0;
  return {
    task: task.state === "budget_exhausted" ? hasRemaining ? "Paused" : "Shared task limit reached" : task.state.replaceAll("_", " "),
    attempt: task.attemptState === "budget_exhausted" ? hasRemaining ? "Attempt limit reached" : "Limit reached" : task.attemptState.replaceAll("_", " "),
    continuation: hasRemaining
      ? `Continue keeps the same task and criteria, using its ${task.roundsRemaining} remaining shared requests.`
      : "No shared requests remain. Continue does not reset this task’s allowance.",
  };
}

/** Non-advisory answers that did not decide, plus criteria the evidence neither confirmed nor refuted; the two lists the inconclusive texts name. */
export function openQuestions(review: Pick<SemanticReview, "answers" | "probabilities">, thresholds: ReviewThresholds = REVIEW_THRESHOLDS): { unclear: string[]; notShown: string[] } {
  const answers = reviewAnswers(review), review_ = review as SemanticReview;
  const weak = (answer: ReviewAnswer) => answer.kind === "choice" && (answer.decision === "other" || answer.decision === "unmet") && answer.confidence < thresholds.choiceConcern;
  return {
    unclear: Object.entries(answers).filter(([id, answer]) => !isAdvisory(id) && (answer.decision === "unclear" || weak(answer))).map(([id]) => reviewCriterionLabel(id, review_)),
    notShown: Object.entries(answers).filter(([id, answer]) => id.startsWith("criterion_") && answer.decision === "not_shown").map(([id]) => reviewCriterionLabel(id, review_)),
  };
}

/**
 * Even odds. An undecided noul leans to the side holding more than half its probability (noul.md: "a value near 0.5
 * means the model gives yes and no similar probability"); an undecided Choice leans to `choice`, its most probable
 * option, which the receipt shows as "Unclear, leaning …". This defines leaning; it is not a tuned threshold.
 */
export const EVEN_ODDS = 0.5;
/**
 * Whether an answer points toward an unsupported claim or an unmet outcome: a noul on the problem side of even odds, a
 * Choice whose decision (undecided: its most probable option) is "does not address it", an explained blocker or
 * "unmet". "Not shown by evidence" is the abstention itself and leans nowhere; advisory questions never count. Reads
 * phase-B answers and older probability-only receipts alike (reviewAnswers).
 */
export function leansNegative(id: string, answer: ReviewAnswer): boolean {
  if (isAdvisory(id) || favorable(id, answer)) return false;
  if (answer.kind === "noul") {
    // unsupported_completion asks whether there is a problem; every other noul asks whether something holds.
    const problem = id === "unsupported_completion";
    if (answer.decision !== "unclear") return answer.decision === (problem ? "yes" : "no");
    return problem ? answer.value > EVEN_ODDS : answer.value < EVEN_ODDS;
  }
  const option = answer.decision === "unclear" ? answer.value : answer.decision;
  if (id === "addresses_request") return option === "other" || option === "explains_blocker";
  return id.startsWith("criterion_") && option === "unmet";
}
/** The question ids whose answers lean toward a problem, in the order Jev answered them. */
export function negativeLeans(review: Pick<SemanticReview, "answers" | "probabilities">): string[] {
  return Object.entries(reviewAnswers(review)).filter(([id, answer]) => leansNegative(id, answer)).map(([id]) => id);
}

/**
 * What an independent review does to the run's final status (owner decision 2026-09-25, reversing "every uncertain
 * review needs review"). Jev is evidence, never authorization, and an abstention is not a concern. Loops, failed checks
 * and unfinished handoffs end needs_review in the loop itself, whatever a review said.
 * - supported: the run completes.
 * - not_verified: Jev abstained without leaning toward a problem, or judged favorably on excerpts only (partial review);
 *   the run completes with a visible "Jev: not verified".
 * - unavailable: the review did not run; the run completes with "Jev: unavailable".
 * - needs_review: a concern (after its one repair), an explained blocker, or an abstention that leans negative.
 */
export type ReviewRoute = "supported" | "not_verified" | "unavailable" | "needs_review";
export function reviewRoute(review: Pick<SemanticReview, "status" | "answers" | "probabilities">): ReviewRoute {
  if (review.status === "supported" || review.status === "unavailable") return review.status;
  return review.status === "concern" || negativeLeans(review).length ? "needs_review" : "not_verified";
}

/** The badge of an answer Jev could not verify; its run completed. */
export const NOT_VERIFIED = "Jev: not verified";
/** A completed review is not a guarantee. Keep every outcome visible without
 * turning an abstention or a service outage into an accusation about the answer. */
export function reviewSummary(review?: SemanticReview | null): { label: string; detail: string; tone: "neutral" | "warning" | "unverified" } | null {
  if (!review) return null;
  if (review.status === "unavailable") return { label: "Jev: unavailable", detail: "The review did not run successfully. The answer has not been checked by Jev.", tone: "neutral" };
  if (review.status === "concern") return { label: "Jev: concern found", detail: review.detail, tone: "warning" };
  if (review.status === "supported") return { label: "Jev: checks supported", detail: "The supplied evidence supports the checked criteria. This does not independently verify the answer's truth.", tone: "neutral" };
  if (onlyPartialReview(review)) return { label: NOT_VERIFIED, detail: "Favorable judgments on excerpts; the complete evidence was not checked.", tone: "unverified" };
  if (reviewAnswers(review).addresses_request?.decision === "explains_blocker") return { label: "Jev: blocker explained", detail: review.detail, tone: "neutral" };
  const { unclear, notShown } = openQuestions(review), leaning = negativeLeans(review);
  const parts = [unclear.length ? `No clear judgment on: ${unclear.join("; ")}.` : "", notShown.length ? `Not shown by the supplied evidence: ${notShown.join("; ")}.` : ""].filter(Boolean);
  // Only gaps that could change a decision earn the caveat; receipts written before phase B only know the boolean.
  const limited = review.gaps ? blockingGaps(review.gaps, Object.keys(reviewAnswers(review))).length > 0 : review.coverage === "excerpted";
  const why = `${parts.length ? parts.join(" ") : "Jev did not reach a clear judgment."}${limited ? " Some inputs were shortened or omitted." : ""}`;
  if (leaning.length) return { label: "Jev: possible concern", detail: `${why} Leaning toward a problem: ${leaning.map(id => reviewCriterionLabel(id, review)).join("; ")}. Check the answer before relying on it.`, tone: "warning" };
  return { label: NOT_VERIFIED, detail: `${why} This is not a confirmed error or a verification pass.`, tone: "unverified" };
}
/** The review stored in a finished run's receipt, for lists and exports; null without one or when the receipt is damaged. */
export function runReview(run?: Pick<AgentRun, "receipt"> | null): SemanticReview | null {
  try { return (JSON.parse(run?.receipt || "null") as RunReceipt | null)?.semanticReview ?? null; } catch { return null; }
}

/** Decision first, figure second: what the application concluded per criterion, then the number it concluded it from. */
export type ReviewRow = { id: string; label: string; decision: string; tone: "ok" | "flag" | "unclear" | "info"; figure: string };
const CHOICE_LABELS: Record<string, string> = { provides_outcome: "Provides the outcome", explains_blocker: "Explains a blocker", other: "Does not address it", met: "Met", unmet: "Unmet", not_shown: "Not shown by evidence" };
function decisionLabel(id: string, answer: ReviewAnswer): string {
  if (answer.kind === "choice") {
    if (answer.decision === "unclear") return `Unclear, leaning ${CHOICE_LABELS[answer.value] ?? answer.value}`;
    const weak = (answer.decision === "other" || answer.decision === "unmet") && answer.confidence < CHOICE_CONCERN;
    return `${CHOICE_LABELS[answer.decision] ?? answer.decision}${weak ? " (low confidence)" : ""}`;
  }
  if (id === "unsupported_completion") return { yes: "Flagged", no: "None found", unclear: "Unclear" }[answer.decision];
  if (isAdvisory(id)) return { yes: "Yes (advisory)", no: "No (advisory)", unclear: "Unclear (advisory)" }[answer.decision];
  return { yes: "Supported", no: "Flagged", unclear: "Unclear" }[answer.decision];
}
function rowTone(id: string, answer: ReviewAnswer): ReviewRow["tone"] {
  if (isAdvisory(id)) return "info";
  if (favorable(id, answer)) return "ok";
  if (answer.decision === "unclear" || answer.decision === "not_shown" || answer.decision === "explains_blocker") return "unclear";
  if (answer.kind === "choice" && answer.confidence < CHOICE_CONCERN) return "unclear";
  return "flag";
}
export function reviewRows(review: SemanticReview): ReviewRow[] {
  return Object.entries(reviewAnswers(review)).map(([id, answer]) => ({
    id, label: reviewCriterionLabel(id, review), decision: decisionLabel(id, answer), tone: rowTone(id, answer),
    figure: answer.kind === "noul" ? `${Math.round(answer.value * 100)} % yes` : `${Math.round((answer.probabilities[answer.value] ?? 0) * 100)} % · confidence ${answer.confidence.toFixed(2)}`,
  }));
}

export const GAP_LABELS: Record<CoverageGap, string> = {
  answer_truncated: "answer shortened", request_truncated: "request shortened", evidence_truncated: "tool results shortened", tools_omitted: "earlier tool results omitted",
  criteria_omitted: "acceptance criteria beyond the first 8 not reviewed", actions_truncated: "requested actions shortened", context_trimmed: "earlier messages shortened",
  context_omitted: "earlier conversation omitted", earlier_runs_omitted: "earlier runs' tool results omitted or shortened", attachment_truncated: "attachment text shortened", images_omitted: "images not sent (text-only reviewer)",
};
/** One line per gap, saying whether it limited the verdict. Receipts written before phase B only know the boolean, so they get one generic line. */
export function reviewGapNotes(review: SemanticReview): string[] {
  if (!review.gaps) return review.coverage === "excerpted" ? ["Not fully checked: some inputs were shortened or omitted."] : [];
  const blocking = new Set(blockingGaps(review.gaps, Object.keys(reviewAnswers(review))));
  return review.gaps.map(gap => {
    const count = gap === "tools_omitted" && review.evidenceBytes?.omittedTools ? `${review.evidenceBytes.omittedTools} ` : "";
    return `${count}${GAP_LABELS[gap] ?? String(gap).replaceAll("_", " ")} (${blocking.has(gap) ? "limits the verdict" : "informational"})`;
  });
}

/** Presentation only: keep inconclusive review distinct from an execution failure. */
export function runNotice(run?: AgentRun, error?: string | null): { tone: "error" | "warning" | "neutral"; title: string; message: string } | null {
  if (run?.status === "failed") return { tone: "error", title: "Task failed", message: "The agent could not finish this task." };
  let receipt: RunReceipt | null = null;
  try { receipt = JSON.parse(run?.receipt || "null"); } catch { /* Older records may lack a receipt. */ }
  if (error && error !== receipt?.semanticReview?.detail) return { tone: "error", title: "Task failed", message: "The agent could not finish this task." };
  if (receipt?.verification?.passed === false) return { tone: "error", title: "Checks failed", message: "One or more acceptance checks did not pass." };
  if (run?.status === "needs_review") {
    const review = receipt?.semanticReview;
    if (review?.status === "concern") return { tone: "warning", title: "Review needed", message: review.detail };
    // An explained blocker speaks for itself in the answer; a lean toward a problem is why the run waits for the user.
    const leaning = review?.status === "uncertain" && reviewAnswers(review).addresses_request?.decision !== "explains_blocker" ? negativeLeans(review) : [];
    if (leaning.length) return { tone: "warning", title: "Review needed", message: `Jev could not decide, but leans toward a problem: ${leaning.map(id => reviewCriterionLabel(id, review)).join("; ")}.` };
    if (review?.status === "uncertain" || review?.status === "unavailable") return null;
    return { tone: "warning", title: "Review needed", message: "This result could not be fully verified." };
  }
  if (run?.status === "stopped") return { tone: "neutral", title: "Stopped", message: "You can continue from the saved progress." };
  if (run?.status === "interrupted") return { tone: "neutral", title: "Interrupted", message: "The last run ended before it finished." };
  if (run?.status === "budget_exhausted") {
    if (/shared limit of \d+ model requests/i.test(run.error)) return { tone: "neutral", title: "Shared task limit reached", message: "The shared request allowance is exhausted. Continue does not reset it." };
    if (/output (?:token )?(?:limit|budget)|per-response output|tool arguments were cut off/i.test(run.error)) return { tone: "neutral", title: "Response limit reached", message: "Increase Generation per response in Settings → Agent → Advanced settings, then continue." };
    if (/time limit/i.test(run.error)) return { tone: "neutral", title: "Time limit reached", message: "Continue the task to give the agent more time." };
    if (/tool rounds/i.test(run.error)) return { tone: "neutral", title: "Attempt step limit reached", message: "Continue uses the task’s remaining shared allowance for another attempt." };
    if (/repeated tool-call loop/i.test(run.error)) return { tone: "warning", title: "Repeated actions stopped", message: "The agent repeated the same action without progress. Check the details before continuing." };
    return { tone: "neutral", title: "Limit reached", message: "See the details for the limit that stopped this run." };
  }
  return null;
}
