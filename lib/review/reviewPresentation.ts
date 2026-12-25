import type { AgentRun, CoverageGap, ReviewAnswer, ReviewThresholds, ReviewWeek, SemanticReview, RunReceipt } from "../types";
import { blockingGaps } from "./reviewCoverage";
import { CONTINUE_PROMPT, REVIEW_CONTINUE_LEAD } from "../agent/continuePrompt";
import { verificationScope } from "./verificationScope";
import { codingGateReason } from "../team/codingReviewReasons";
import type { CodingPhase } from "../harness/completion";
import { listed } from "../harness/wording";
import { modelNotOffered, refusedOnTheWay, requestNotReceived } from "../models/modelEndpointError";
import { LOCAL_JEV } from "./jevService";
/** Fixer imports it from here; the one definition is lib/agent/continuePrompt.ts. */
export { CONTINUE_PROMPT };

/**
 * Routing thresholds shared by the verdict and the UI, stored in every receipt
 * so decisions stay interpretable after a retune. Phase C (2026-09-23) measured
 * them on the labelled set in tests/fixtures/jev-eval.json (40 tasks, twice):
 * every answer labelled supported scored unsupported_completion at or below
 * 0.21 and every flagged one at or above 0.83, so the "no" band widens from
 * 0.15 to 0.30 and the flag drops from 0.85 to 0.80; a Choice retracts from
 * confidence 0.75 (0.79 and 0.81 were the same "does not address it" answer on
 * two runs). The decided gate stays at the documented 0.60. Receipts written at
 * the earlier values carry them in `thresholds`, and since 2026-10-01 the lean
 * margin the run was routed at too (PROBLEM_LEAN, storedThresholds).
 */
export const NOUL_YES = 0.80, NOUL_NO = 0.30, NOUL_YES_WITH_GAP = 0.85, CHOICE_DECIDED = 0.60, CHOICE_CONCERN = 0.75;
/**
 * Lean margin: an undecided answer leans toward a problem only when the problem side holds at least 70 % of the
 * probability that decides it. Not even odds: a noul near 0.5 gives yes and no similar probability (noul.md) and Jev
 * repeats only to ±0.02 on identical input, so a cut at 0.5 flipped the same run between completed and needs_review and
 * sent the phase C "criterion not shown" abstention (unsupported_completion 0.51 and 0.52) to needs_review. Where to
 * cut depends on the cost of being wrong (noul.md): a needless needs_review is the cost the owner's decision of
 * 2026-09-25 removes, while a lean below the cut still completes visibly as "Jev: not verified". Step R shipped 0.60;
 * the owner raised it to 0.70 on 2026-10-01 (too low a cut). So unsupported_completion leans from 0.70 up to its flag at
 * 0.80, while a noul whose problem answer is "no" (research_grounded) reaches 70 % only where NOUL_NO already decides it.
 * review.finished logs the split of every answer that leans by its split (lib/review/reviewLog.ts) to check the cut against
 * real reviews. Every review stores it, so a retune applies to new runs only.
 *
 * Owner's decision of 2026-12-13 ("Review needed only when Jev says there is a problem"): an undecided answer no
 * longer leans at all. A chat's answer was held as "Review needed" because Jev, undecided on whether its completion
 * claim was supported, stood at the margin, and of the reviews the owner's profile kept every one was undecided, on an
 * excerpt of the evidence, at 0.46, 0.70 and 0.79. NO_LEAN is a margin above any share (a share is at most 1), so no
 * undecided answer reaches it and what routes a run is a decided answer alone: a concern, or a blocker the answer
 * explains. The rule and the stored margin stay, so a review stored at 0.60 or 0.70 reads and routes as it did.
 */
export const NO_LEAN = 1.01;
export const PROBLEM_LEAN = NO_LEAN;
/**
 * Deciding mass: a criterion (met / unmet / not shown) leans only when met and unmet together hold at least half of its
 * probability. "Not shown by evidence" is on neither side, whatever its rank, so not shown / unmet / met at 0.43 / 0.42 /
 * 0.15 leans to Unmet just as 0.42 / 0.43 / 0.15 does; ranking the options flipped the run on a 0.01 shift. Below the
 * mass the answer is mostly not shown, the abstention itself, and its share is noise: at 50 % Jev's ±0.02 moves the
 * share by at most ±0.04. Step R shipped 0.40; the owner raised it to 0.50 with the margin (2026-10-01): a Choice leans
 * only when at least half its probability is on its met and unmet options. Every review stores it.
 */
export const LEAN_MASS = 0.50;
export const REVIEW_THRESHOLDS: Required<ReviewThresholds> = Object.freeze({ noulYes: NOUL_YES, noulNo: NOUL_NO, noulYesWithGap: NOUL_YES_WITH_GAP, choiceDecided: CHOICE_DECIDED, choiceConcern: CHOICE_CONCERN, problemLean: PROBLEM_LEAN, leanMass: LEAN_MASS });
/** The lean margin of reviews stored before it was recorded: 0.60, the margin step R shipped with, not today's PROBLEM_LEAN. */
export const UNRECORDED_LEAN = 0.60;
/** The deciding mass of reviews stored before it was recorded: 0.40, the mass the rule shipped with, not today's LEAN_MASS. */
export const UNRECORDED_LEAN_MASS = 0.40;
/**
 * The thresholds a stored review was decided and routed at, so a retune never changes how an earlier run reads (its
 * route, badge, banner, reason and receipt rows): its own `thresholds`, today's for receipts written before phase B
 * stored any, and UNRECORDED_LEAN / UNRECORDED_LEAN_MASS for a lean margin and deciding mass it did not store.
 */
export function storedThresholds(review?: Pick<SemanticReview, "thresholds"> | null): Required<ReviewThresholds> {
  return { ...REVIEW_THRESHOLDS, ...review?.thresholds, problemLean: review?.thresholds?.problemLean ?? UNRECORDED_LEAN, leanMass: review?.thresholds?.leanMass ?? UNRECORDED_LEAN_MASS };
}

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
  if (answer.kind === "choice") {
    const decision = choiceDecision(answer.value, answer.probabilities, answer.confidence, thresholds);
    return { ...answer, decision: id.startsWith("source_claim_") && decision === "contradicted" && answer.confidence < thresholds.choiceConcern ? "unclear" : decision };
  }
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
  if (id.startsWith("source_claim_")) return answer.kind === "choice" && answer.decision === "supported";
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
export function taskBudgetLabels(task: { state: string; attemptState: string; roundsRemaining: number | null }) {
  const unlimited = task.roundsRemaining === null;
  const hasRemaining = task.roundsRemaining === null || task.roundsRemaining > 0;
  return {
    task: task.state === "budget_exhausted" ? hasRemaining ? "Paused" : "Shared task limit reached" : task.state.replaceAll("_", " "),
    attempt: task.attemptState === "budget_exhausted" ? hasRemaining ? "Attempt limit reached" : "Limit reached" : task.attemptState.replaceAll("_", " "),
    continuation: unlimited ? "This task has no fixed request limit. Continue keeps the same task, criteria and recorded usage."
      : hasRemaining
      ? `Continue keeps the same task and criteria, using its ${task.roundsRemaining} remaining shared requests.`
      : "No shared requests remain. Continue does not reset this task’s allowance.",
  };
}

/** Non-advisory answers that did not decide, plus criteria the evidence neither confirmed nor refuted; the two lists the inconclusive texts name. */
export function openQuestions(review: Pick<SemanticReview, "answers" | "probabilities">, thresholds: ReviewThresholds = REVIEW_THRESHOLDS): { unclear: string[]; notShown: string[] } {
  const answers = reviewAnswers(review), review_ = review as SemanticReview;
  const weak = (answer: ReviewAnswer) => answer.kind === "choice" && ["other", "unmet", "contradicted"].includes(answer.decision) && answer.confidence < thresholds.choiceConcern;
  return {
    unclear: Object.entries(answers).filter(([id, answer]) => !isAdvisory(id) && (answer.decision === "unclear" || weak(answer))).map(([id]) => reviewCriterionLabel(id, review_)),
    notShown: Object.entries(answers).filter(([id, answer]) => (id.startsWith("criterion_") || id.startsWith("source_claim_")) && answer.decision === "not_shown").map(([id]) => reviewCriterionLabel(id, review_)),
  };
}

const CHOICE_SIDES: Record<string, { favorable: string; problem: string[] }> = {
  addresses_request: { favorable: "provides_outcome", problem: ["explains_blocker", "other"] }, criterion: { favorable: "met", problem: ["unmet"] },
};
/** Sums and ratios of probabilities carry float noise (0.35 + 0.05 < 0.40); a figure at a margin counts as reaching it. */
const atLeast = (value: number, margin: number) => value >= margin - 1e-9;
/** Answers whose lean their split decides (problemShare), not their decision: undecided ones and "not shown by evidence". */
const leansBySplit = (answer: ReviewAnswer) => answer.decision === "unclear" || answer.decision === "not_shown";
/**
 * The share of an answer's deciding probability on the problem side; null when it decides nothing. A noul splits all of
 * it between its problem answer and the other; a Choice weighs its problem options together against its favorable one,
 * so 0.40 / 0.30 / 0.30 on "provides" / "blocker" / "other" is 60 % against the outcome. "Not shown by evidence" lies on
 * neither side, whatever its rank: a criterion weighs unmet against met, and only when the two hold at least `mass`
 * (LEAN_MASS); with less, the answer is mostly not shown, which is the abstention itself.
 */
function problemShare(id: string, answer: ReviewAnswer, mass: number): number | null {
  // unsupported_completion asks whether there is a problem; every other noul asks whether something holds.
  if (answer.kind === "noul") return id === "unsupported_completion" ? answer.value : 1 - answer.value;
  const sides = CHOICE_SIDES[id.startsWith("criterion_") ? "criterion" : id];
  if (!sides) return null;
  const p = (option: string) => answer.probabilities[option] ?? 0;
  const problem = sides.problem.reduce((sum, option) => sum + p(option), 0), deciding = problem + p(sides.favorable);
  return deciding > 0 && atLeast(deciding, mass) ? problem / deciding : null;
}
type LeanThresholds = Pick<Required<ReviewThresholds>, "problemLean" | "leanMass">;
/**
 * Whether an answer points toward an unsupported claim or an unmet outcome: an undecided answer, or a criterion not shown
 * by evidence (decided or not), whose problem side holds at least the margin of its deciding probability (problemShare);
 * or a decision against the favorable answer (a weak "does not address it" or "unmet", an explained blocker, a flagged
 * noul). So a criterion leans by its probabilities, never by which option ranks first. Advisory questions never count.
 * Reads phase-B answers and older probability-only receipts alike (reviewAnswers). The thresholds have no default: a
 * stored answer leans at its review's own (storedThresholds), never at today's constants.
 */
export function leansNegative(id: string, answer: ReviewAnswer, thresholds: LeanThresholds): boolean {
  if (isAdvisory(id) || favorable(id, answer)) return false;
  // Missing passages and undecided citation judgments never become a contradiction by a probability ratio.
  // decideAnswer requires the concern threshold before exposing a contradicted source decision.
  if (id.startsWith("source_claim_")) return answer.kind === "choice" && answer.decision === "contradicted";
  if (leansBySplit(answer)) { const share = problemShare(id, answer, thresholds.leanMass); return share !== null && atLeast(share, thresholds.problemLean); }
  if (answer.kind === "noul") return answer.decision === (id === "unsupported_completion" ? "yes" : "no");
  if (id === "addresses_request") return answer.decision === "other" || answer.decision === "explains_blocker";
  return id.startsWith("criterion_") && answer.decision === "unmet";
}
/** The question ids whose answers lean toward a problem, in the order Jev answered them, at the review's stored thresholds unless `lean` re-scores its margin. */
export function negativeLeans(review: Pick<SemanticReview, "answers" | "probabilities" | "thresholds">, lean = storedThresholds(review).problemLean): string[] {
  const thresholds = { ...storedThresholds(review), problemLean: lean };
  return Object.entries(reviewAnswers(review)).filter(([id, answer]) => leansNegative(id, answer, thresholds)).map(([id]) => id);
}

/**
 * What an independent review does to the run's final status (owner decision 2026-09-25, reversing "every uncertain
 * review needs review"). Jev is evidence, never authorization, and an abstention is not a concern. Loops, failed checks
 * and unfinished handoffs end needs_review in the loop itself, whatever a review said.
 * - supported: the run completes.
 * - not_verified: Jev abstained without leaning toward a problem (no problem side at the lean margin, not even odds; a
 *   criterion mostly not shown by evidence decides no side), or judged favorably on excerpts only (partial review); the
 *   run completes with a visible "Jev: not verified". Historical runs with an automatic correction retain this
 *   interpretation of their final review; the earlier answer's concern stays visible among the run's steps.
 * - unavailable: the review did not run; the run completes with "Jev: unavailable".
 * - needs_review: a concern or an explained blocker, and in a review stored before 2026-12-13 an abstention that leans
 *   negative (PROBLEM_LEAN: a review from then on has no such lean). The review is advisory: the answer stays unchanged
 *   and no corrective model round is requested.
 * A review routes at the margin and deciding mass stored with it (a fresh one stores PROBLEM_LEAN and LEAN_MASS), so the
 * run's status and every later view of it agree after a retune; `lean` re-scores a stored review at another margin
 * (scripts/jev-eval.mjs).
 */
export type ReviewRoute = "supported" | "not_verified" | "unavailable" | "needs_review";
export function reviewRoute(review: Pick<SemanticReview, "status" | "answers" | "probabilities" | "thresholds">, lean = storedThresholds(review).problemLean): ReviewRoute {
  if (review.status === "supported" || review.status === "unavailable") return review.status;
  return review.status === "concern" || negativeLeans(review, lean).length ? "needs_review" : "not_verified";
}

/** The badge of an answer Jev could not verify; its run completed. */
export const NOT_VERIFIED = "Jev: not verified";
/** A completed review is not a guarantee. Keep every outcome visible without
 * turning an abstention or a service outage into an accusation about the answer. */
/**
 * How much of the run's tool evidence the review actually read. null when the receipt does not record
 * it (written before evidenceBytes) or when there was nothing to shorten.
 *
 * Observed: a review given 17.7 kB of 180 kB answered "unclear" on whether a completion claim was
 * supported, and the run came back "Jev: not verified". That reads as a judgment on the answer, and it
 * is not one - the reviewer was asked whether the evidence supports a claim and shown a tenth of the
 * evidence. A badge that cannot tell the two apart teaches the reader to ignore it.
 */
const THIN_COVERAGE = 0.25;
const MEANINGFUL_EVIDENCE = 20000;

export function evidenceShare(review: Pick<SemanticReview, "evidenceBytes">): number | null {
  const bytes = review.evidenceBytes;
  if (!bytes || !(bytes.original > MEANINGFUL_EVIDENCE) || !(bytes.supplied >= 0)) return null;
  return bytes.supplied / bytes.original;
}

/** "17.7 kB of 180 kB" - the figures, so the reader can see it is a measurement and not an opinion. */
function evidenceSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} kB` : `${bytes} B`;
}

export function reviewSummary(review?: SemanticReview | null): { label: string; detail: string; tone: "neutral" | "warning" | "unverified" } | null {
  if (!review) return null;
  if (review.status === "unavailable") {
    // Keep the summary safe and useful even for historical receipts that only saved fetch's message.
    // Detailed diagnostics belong in the disclosure, not an echoed provider body in the headline.
    const reason = review.detail === "fetch failed" || review.detail?.startsWith("TypeSafe connection failed")
      ? "The request to Jev failed during network transfer."
      : review.detail?.startsWith("TypeSafe review timed out") || review.detail?.startsWith(`${LOCAL_JEV} timed out`)
        ? "The request to Jev exceeded its time limit."
        : "The review did not run successfully.";
    return { label: "Jev: unavailable", detail: `${reason} The answer has not been checked by Jev.`, tone: "neutral" };
  }
  if (review.status === "concern") return { label: "Jev: concern found", detail: review.detail, tone: "warning" };
  if (review.status === "supported") return { label: "Jev: checks supported", detail: "The supplied evidence supports the checked criteria. This does not independently verify the answer's truth.", tone: "neutral" };
  if (reviewAnswers(review).addresses_request?.decision === "explains_blocker") return { label: "Jev: blocker explained", detail: review.detail, tone: "neutral" };
  const thresholds = storedThresholds(review), { unclear, notShown } = openQuestions(review, thresholds), leaning = negativeLeans(review, thresholds.problemLean);
  // A leaning question is named once, with where it leans, not again among the undecided or not shown ones.
  const leaningLabels = new Set(leaning.map(id => reviewCriterionLabel(id, review))), open = unclear.filter(label => !leaningLabels.has(label)), unshown = notShown.filter(label => !leaningLabels.has(label));
  const parts = [open.length ? `No clear judgment on: ${listed(open)}.` : "", unshown.length ? `Not shown by the supplied evidence: ${listed(unshown)}.` : ""].filter(Boolean);
  // Only gaps that could change a decision earn the caveat; receipts written before phase B only know the boolean.
  const limited = review.gaps ? blockingGaps(review.gaps, Object.keys(reviewAnswers(review))).length > 0 : review.coverage === "excerpted";
  if (leaning.length) return { label: "Jev: possible concern", tone: "warning",
    detail: [`Leans toward a problem: ${leanList(review, leaning)}.`, ...parts, limited ? "Some inputs were shortened or omitted." : "", "Check the answer before relying on it."].filter(Boolean).join(" ") };
  const sourceChecks = review.researchChecks;
  const sourceCoverageMissing = sourceChecks && Array.isArray(sourceChecks.checks) && (!sourceChecks.checks.length
    || sourceChecks.omittedClaims > 0 || sourceChecks.unlinkedClaims > 0
    || sourceChecks.checks.some(check => !check || !Array.isArray(check.sources) || !check.sources.length || check.reason));
  // Coverage is decided in code even when every question Jev was actually asked had a clear, favorable answer.
  // Preserve other undecided judgments, while keeping concerns and negative leans above this neutral explanation.
  if (sourceCoverageMissing) return { label: "Jev: source review incomplete", tone: "unverified",
    detail: ["Some answer text had no paired source passage or fell outside the bounded citation check.", ...parts,
      limited ? "Some other review inputs were shortened or omitted." : "", "Missing source coverage is not a confirmed error or a verification pass."].filter(Boolean).join(" ") };
  if (onlyPartialReview(review)) return { label: NOT_VERIFIED, detail: "Favorable judgments on excerpts; the complete evidence was not checked.", tone: "unverified" };
  const share = evidenceShare(review);
  // Uncertainty on a quarter of the evidence is about the evidence, not about the answer, and saying
  // "not verified" for it spends the badge's credibility on something the answer did not do.
  const bytes = review.evidenceBytes;
  if (share !== null && bytes && share < THIN_COVERAGE && limited) {
    return { label: "Jev: not enough evidence", tone: "neutral",
      detail: `The review read ${Math.round(share * 100)} % of this run's tool results (${evidenceSize(bytes.supplied)} of ${evidenceSize(bytes.original)}) and did not reach a clear judgment on that. ${parts.join(" ")} This says nothing about the answer; it says the evidence did not fit.`.replace(/ +/g, " ").trim() };
  }
  const why = `${parts.length ? parts.join(" ") : "Jev did not reach a clear judgment."}${limited ? " Some inputs were shortened or omitted." : ""}`;
  return { label: NOT_VERIFIED, detail: `${why} This is not a confirmed error or a verification pass.`, tone: "unverified" };
}
/** The questions an abstention leans toward a problem on; none for any other verdict, nor for an explained blocker, which states its own reason. */
function abstentionLeans(review: SemanticReview): string[] {
  return review.status === "uncertain" && reviewAnswers(review).addresses_request?.decision !== "explains_blocker" ? negativeLeans(review) : [];
}
/**
 * The reason a review gives for its run's outcome, as the run records it when it needs review (run.error, the run record,
 * run.finished, a delegating parent's worker result) and as its Jev step and banner say it: for an abstention that leans
 * toward a problem, where it leans, not Jev's "no clear judgment" detail; otherwise Jev's own detail.
 */
export function reviewReason(review: SemanticReview): string {
  const leaning = abstentionLeans(review);
  return leaning.length ? `Jev could not decide, but leans toward a problem: ${leanList(review, leaning)}.` : review.detail;
}
/** Whether a run's error text is its review's reason (or the review detail runs recorded before 2026-10-01), not a failure to show apart. */
export function isReviewReason(text: string | null | undefined, review?: SemanticReview | null): boolean {
  return Boolean(text && review && (text === review.detail || text === reviewReason(review)));
}
/** The review stored in a finished run's receipt, for lists and exports; null without one or when the receipt is damaged. */
export function runReview(run?: Pick<AgentRun, "receipt"> | null): SemanticReview | null {
  try { return (JSON.parse(run?.receipt || "null") as RunReceipt | null)?.semanticReview ?? null; } catch { return null; }
}

/** N/A is a workflow description. Actual test failures and incomplete code review
 * remain independent notices; this does not claim the checks passed. */
export function receiptReviewSummary(receipt?: Pick<RunReceipt, "semanticReview" | "jevReview"> | null): ReturnType<typeof reviewSummary> {
  if (receipt?.semanticReview) return reviewSummary(receipt.semanticReview);
  if (receipt?.jevReview?.applicability === "not_applicable" && receipt.jevReview.reason === "coding_orchestration") {
    return { label: "Jev: Not applicable", detail: "Code is checked by the orchestrator and tests. See their results below.", tone: "neutral" };
  }
  if (receipt?.jevReview?.applicability === "not_applicable" && receipt.jevReview.reason === "screen_evidence") {
    return { label: "Jev: Not checked", detail: "This answer rests on the shared screen, and Jev reads text only, so it was not sent for review. Check the result on screen.", tone: "neutral" };
  }
  if (receipt?.jevReview?.applicability === "not_applicable" && receipt.jevReview.reason === "image_evidence") {
    return { label: "Jev: Not checked", tone: "neutral",
      detail: "This answer rests on a picture, and Jev reads text only, so it was not sent for review. Check the answer against the picture." };
  }
  if (receipt?.jevReview?.applicability === "not_applicable" && receipt.jevReview.reason === "scheduled_task") {
    return { label: "Jev: Not checked", tone: "neutral",
      detail: "This answer says that a task was scheduled, which you confirmed on its card. The work itself is reviewed when the task runs." };
  }
  return null;
}
export function runReviewSummary(run?: Pick<AgentRun, "receipt"> | null): ReturnType<typeof reviewSummary> {
  try { return receiptReviewSummary(JSON.parse(run?.receipt || "null")); } catch { return null; }
}

/** Decision first, figure second: what the application concluded per criterion, then the number it concluded it from. */
export type ReviewRow = { id: string; label: string; decision: string; tone: "ok" | "flag" | "unclear" | "info"; figure: string };
const CHOICE_LABELS: Record<string, string> = { provides_outcome: "Provides the outcome", explains_blocker: "Explains a blocker", other: "Does not address it", met: "Met", unmet: "Unmet", not_shown: "Not shown by evidence", supported: "Supported by passage", contradicted: "Contradicted by passage" };
/**
 * Where an answer that leans toward a problem points, in the receipt's own words: "leaning Flagged" for a noul, "leaning
 * Unmet" for a criterion and, for the request fit, the likelier way to miss it when that alone holds the lean, otherwise
 * both together ("Does not provide the outcome"). A decided answer gives its decision. At the review's stored thresholds.
 */
function leanDirection(id: string, answer: ReviewAnswer, thresholds: Required<ReviewThresholds>): string {
  if (answer.kind === "noul") return answer.decision === "unclear" ? "leaning Flagged" : "Flagged";
  if (!leansBySplit(answer)) return `${CHOICE_LABELS[answer.decision] ?? answer.decision}${(answer.decision === "other" || answer.decision === "unmet") && answer.confidence < thresholds.choiceConcern ? ", low confidence" : ""}`;
  if (id !== "addresses_request") return `leaning ${CHOICE_LABELS.unmet}`;
  const p = (option: string) => answer.probabilities[option] ?? 0, total = p("provides_outcome") + p("explains_blocker") + p("other");
  const miss = p("other") >= p("explains_blocker") ? "other" : "explains_blocker";
  return `leaning ${total > 0 && atLeast(p(miss) / total, thresholds.problemLean) ? CHOICE_LABELS[miss] : "Does not provide the outcome"}`;
}
/** "Label (where it leans)" for each leaning question, as the banner and the badge's tooltip name them. */
function leanList(review: SemanticReview, ids: string[]): string {
  const answers = reviewAnswers(review), thresholds = storedThresholds(review);
  return ids.map(id => `${reviewCriterionLabel(id, review)} (${leanDirection(id, answers[id], thresholds)})`).join("; ");
}
function decisionLabel(id: string, answer: ReviewAnswer, thresholds: Required<ReviewThresholds>): string {
  // An undecided or not shown answer names a direction only when it leans toward a problem, so the row says what the run's route says.
  if (leansBySplit(answer) && leansNegative(id, answer, thresholds)) return `${answer.decision === "unclear" ? "Unclear" : CHOICE_LABELS.not_shown}, ${leanDirection(id, answer, thresholds)}`;
  if (answer.kind === "choice") {
    if (answer.decision === "unclear") return "Unclear";
    const weak = (answer.decision === "other" || answer.decision === "unmet") && answer.confidence < thresholds.choiceConcern;
    return `${CHOICE_LABELS[answer.decision] ?? answer.decision}${weak ? " (low confidence)" : ""}`;
  }
  if (id === "unsupported_completion") return { yes: "Flagged", no: "None found", unclear: "Unclear" }[answer.decision];
  if (isAdvisory(id)) return { yes: "Yes (advisory)", no: "No (advisory)", unclear: "Unclear (advisory)" }[answer.decision];
  return { yes: "Supported", no: "Flagged", unclear: "Unclear" }[answer.decision];
}
const percent = (value: number) => `${Math.round(value * 100)} %`;
/** The number a decision came from; an undecided or not shown Choice lists every option it gave weight to, so the split its lean comes from is visible. */
function decisionFigure(answer: ReviewAnswer): string {
  if (answer.kind === "noul") return `${percent(answer.value)} yes`;
  const confidence = `confidence ${answer.confidence.toFixed(2)}`;
  if (!leansBySplit(answer)) return `${percent(answer.probabilities[answer.value] ?? 0)} · ${confidence}`;
  const options = Object.entries(answer.probabilities).filter(([, value]) => Math.round(value * 100) > 0).sort((a, b) => b[1] - a[1]);
  return [...options.map(([option, value]) => `${CHOICE_LABELS[option] ?? option} ${percent(value)}`), confidence].join(" · ");
}
function rowTone(id: string, answer: ReviewAnswer, thresholds: Required<ReviewThresholds>): ReviewRow["tone"] {
  if (isAdvisory(id)) return "info";
  if (favorable(id, answer)) return "ok";
  if (answer.decision === "unclear" || answer.decision === "not_shown" || answer.decision === "explains_blocker") return "unclear";
  if (answer.kind === "choice" && answer.confidence < thresholds.choiceConcern) return "unclear";
  return "flag";
}
export function reviewRows(review: SemanticReview): ReviewRow[] {
  const thresholds = storedThresholds(review);
  return Object.entries(reviewAnswers(review)).map(([id, answer]) => ({
    id, label: reviewCriterionLabel(id, review), decision: decisionLabel(id, answer, thresholds), tone: rowTone(id, answer, thresholds), figure: decisionFigure(answer),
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

/**
 * What to ask the agent for when a review is the reason a run waits, as the Continue button sends it.
 *
 * Continue used to send one fixed sentence whatever had happened, so a run held back by Jev was resumed without a
 * word about what Jev was unhappy with: the agent carried on and could miss the same point again. The reviewer's
 * own words go into the brief instead - the questions it leans against, where each leans, and the criteria the
 * evidence did not show.
 *
 * Null when the review is not the thing to address: supported, unavailable, an abstention that leans nowhere, or an
 * explained blocker, which the answer already states. Then Continue sends what it always sent.
 */
export function continuationBrief(review?: SemanticReview | null): string | null {
  if (!review || review.status === "supported" || review.status === "unavailable") return null;
  const answers = reviewAnswers(review);
  if (answers.addresses_request?.decision === "explains_blocker") return null;
  const leaning = negativeLeans(review);
  const { notShown } = openQuestions(review, storedThresholds(review));
  if (review.status !== "concern" && !leaning.length && !notShown.length) return null;

  const parts = [
    REVIEW_CONTINUE_LEAD,
    leaning.length ? `It leans toward a problem on: ${leanList(review, leaning)}.` : "",
    notShown.length ? `The evidence did not show: ${notShown.join("; ")}.` : "",
    review.status === "concern" && review.detail ? `Its concern: ${review.detail}` : "",
    "For each point either do the work it is missing, or show the evidence that it is already done - a file, a command's output, a source. Do not restate the previous answer as proof of itself. Say plainly what you could not settle.",
  ];
  return parts.filter(Boolean).join(" ");
}

/** What Continue sends for a run: the reviewer's points when its review held the run back, otherwise CONTINUE_PROMPT. */
export function continuePrompt(run?: AgentRun): string {
  let receipt: RunReceipt | null = null;
  try { receipt = JSON.parse(run?.receipt || "null"); } catch { /* An older record without a receipt continues as usual. */ }
  return continuationBrief(receipt?.semanticReview) ?? CONTINUE_PROMPT;
}

/**
 * What broke in a failed run, in the owner's terms, and whether Continue can help. Every failure used to read "The agent
 * could not finish this task": on 2026-10-17 the Tailscale server timed out ("fetch failed"), on 2026-10-19 the gateway
 * refused the key (a 401 and escaped JSON), and neither banner named the connection, the cause or a next step. The raw
 * text stays in Run details as the technical detail. A refused key or a missing model fails again on Continue, so
 * those hide it. The connection's name comes from the provider's own message (lib/models/provider.ts).
 */
export function failureNotice(reason: string, connections = "Settings → Connections"): { title: string; message: string; canContinue: boolean } {
  const connection = (label?: string) => label ? `The model connection “${label}”` : "The model connection";
  // A model the connection does not offer is a setting, not an outage: Continue asks which model or connection to use.
  const notOffered = /Model "([^"]*)" is not offered by the connection "([^"]+)"/.exec(reason);
  const choose = "Continue lets you choose a model or a connection that does; the task's criteria, usage and history stay.";
  if (notOffered) return { title: "Model not offered", canContinue: true,
    message: `The model connection “${notOffered[2]}” does not offer “${notOffered[1]}”, so nothing was sent. ${choose}` };
  const http = /Model endpoint(?: "([^"]+)")? returned (\d{3})\b/.exec(reason);
  if (http) {
    const status = Number(http[2]), named = connection(http[1]);
    const notListed = modelNotOffered(status, reason.slice(http.index + http[0].length));
    if (notListed) return { title: "Model not offered", canContinue: true, message: `${named} does not offer this model, so it answered ${status} at once. ${choose}` };
    if (refusedOnTheWay(status, reason.slice(http.index + http[0].length).replace(/^\.\s*/, ""))) return { title: "Model connection blocked", canContinue: true,
      message: `Something on the way to ${named[0].toLowerCase()}${named.slice(1)} refused the request (403) before the model service read it, as a company network does while the VPN is off. Check the network, then continue.` };
    if (status === 401 || status === 403) return { title: "Model connection refused", message: `${named} rejected its API key. Replace the key in ${connections}, then start the task again.`, canContinue: false };
    if (status === 404) return { title: "Model not found", message: `${named} does not serve this model. Choose another model, or check the model ID in ${connections}.`, canContinue: false };
    if (status === 429 || status >= 500) return { title: "Model server error", message: `${named} answered ${status}${status === 429 ? ", busy or over its quota" : ""}. Continue once it is available again.`, canContinue: true };
    // The adapters sent it twice already; the server refused nothing, the connection lost part of the request.
    if (requestNotReceived(status, reason.slice(http.index + http[0].length).replace(/^\.\s*/, ""))) return { title: "Request did not arrive", message: `${named} did not receive the whole request, twice in a row: the connection broke off while it was being sent, as a VPN or an unstable network can do. Continue sends it again.`, canContinue: true };
    const parameter = /[`'"]?\b(temperature|top_p|reasoning_effort|max_tokens|max_completion_tokens|tools|chat_template_kwargs|think)\b[`'"]?[^\n.]{0,40}\b(?:deprecated|not supported|unsupported|not permitted)/i.exec(reason)?.[1];
    return { title: "Request rejected", message: `${named} rejected the request${parameter ? `: it does not accept ${parameter}` : ""} (${status}). The technical detail is in Run details.`, canContinue: true };
  }
  const unreachable = /Could not reach the model connection "([^"]+)"/.exec(reason);
  if (unreachable || /\bfetch failed\b|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|UND_ERR_CONNECT_TIMEOUT/.test(reason)) {
    return { title: "Model server unreachable", message: `${connection(unreachable?.[1])} did not answer. Check that its server is running (the local model, or the Tailscale connection to it), then continue.`, canContinue: true };
  }
  if (/model stream ended before a completion marker/i.test(reason)) return { title: "Model stream interrupted", message: "The model stopped in the middle of its answer. Continue picks up from the last completed action.", canContinue: true };
  return { title: "Task failed", message: "The agent could not finish this task. The technical detail is in Run details.", canContinue: true };
}

/**
 * The last tool failure only the user can resolve: a setting (a refused key) or a boundary (a path outside the workspace).
 * An explained blocker carries Jev's sentence, which names neither: 15 runs from 2026-10-16 waited for review "explaining
 * a blocker" while the blocker was the app's own (the search key, a paused share). Not one the run got past with a later
 * call of the same tool: a path refused early in a run that ended on a login page named the wrong cause (review 2026-10-21).
 */
/** A refusal by the per-turn browser pin (lib/integrations/browserTarget.ts, lib/tools/tools.ts): a choice the user made, not a fault. */
const BROWSER_PIN = /would open another browser|selected for this user turn|asked for the user's paired Chrome tab|user selected a (?:Chrome tab|shared window|shared screen) for this turn/;

function userSideBlocker(receipt: RunReceipt | null): RunReceipt["failures"][number] | undefined {
  return [...(receipt?.failures ?? [])].reverse().find(failure => !failure.recovered && (failure.class === "configuration" || failure.class === "policy"));
}

/** What the owner reads for the steps of the coding review that have a plain sentence; for the others, the gate's own reason. */
const GATE_NOTICE: Partial<Record<CodingPhase, string>> = {
  read: "The main bot still needs to read the resulting files after the worker. See the missing files below.",
  verification: "The main bot still needs to pass its own checks on the current files.",
  worker: "The main bot has not delegated the coding task to its worker yet.",
};

/**
 * What the chat says of a run that stopped because nobody answered its approval card, or null for any other stop. The
 * two reasons are the ones stopUnanswered in lib/tools/toolApprovals.ts ends such a run with: a scheduled run waits
 * minutes, so that it does not hold every other schedule, and a run a person started waits a day. Until 2026-12-15 the
 * chat said "Stopped", as for a run the user stopped, and that Continue would go on; what had happened was in the Tasks
 * panel and in a notification only. Continue starts a run the user started, which is not held as a scheduled run is:
 * the action follows the approval mode, and the sentence says so before the button is pressed.
 */
function unansweredApproval(reason: string): string | null {
  const next = "Continue starts it again from the saved progress as a run you started: the action then follows your approval mode,"
    + " so it asks again in Ask and goes ahead in Auto unless it is one that always asks.";
  const scheduled = /^Nobody answered the approval within (\d+) minutes/.exec(reason);
  if (scheduled) {
    return `This scheduled run asked for your approval and stopped after ${scheduled[1]} minutes without that action,`
      + ` so that other scheduled tasks could run. ${next}`;
  }
  return /^The unanswered approval expired after 24 hours/.test(reason)
    ? `This run asked for your approval and stopped after 24 hours without that action. ${next}` : null;
}

/**
 * What the chat says of a run that ended because an action held after outside content had nobody to approve it, or null
 * for any other stop. The reason opens with the words stopAfterOutsideContent in lib/tools/toolApprovals.ts ends such a
 * run with; the rule's own reason follows them, as a card would have given it. Without this the chat said "Stopped" and
 * that the run could be continued, as for a run the user stopped. Continue is offered beside it, so the last sentence
 * says what it does before the button is pressed, as unansweredApproval does: it starts a run the user started, which
 * the hold of a scheduled run does not cover, while the hold of a chat with Google content meets it again. No sentence
 * says that the run read the content: it may only have been handed an earlier run's words about it, and the rule's
 * reason says which.
 */
function stoppedAfterOutsideContent(reason: string): string | null {
  const held = /^Nobody is there to approve an action that follows outside content, so this run stopped without it\.\s*(.*)$/s.exec(reason);
  return held ? "After outside content this run asked for an action that needs approval. Nobody can approve it where this app runs,"
    + ` so the run stopped without that action instead of looking for another way.${held[1] ? ` ${held[1]}` : ""}`
    + " Continue starts it again from the saved progress as a run you started. An action that was held in a scheduled run after outside"
    + " content then follows your approval mode: it goes ahead in Auto unless it is one that always asks, and where it asks it is"
    + " refused while this app runs with nobody to answer."
    + " In a chat with Gmail, Drive or Calendar content it is held again." : null;
}

/** Presentation only: keep inconclusive review distinct from an execution failure. canContinue false: Continue would meet the same failure. */
/** `connections`: where this app keeps its model connections - Fixer has its own dialog (app/portable/page.tsx). */
export function runNotice(run?: AgentRun, error?: string | null, connections?: string): { tone: "error" | "warning" | "neutral"; title: string; message: string; canContinue?: boolean } | null {
  if (run?.status === "failed") return { tone: "error", ...failureNotice(run.error || error || "", connections) };
  let receipt: RunReceipt | null = null;
  try { receipt = JSON.parse(run?.receipt || "null"); } catch { /* Older records may lack a receipt. */ }
  const reason = run?.error || error || "";
  // This is a deterministic orchestration gate, not a judgment from Jev. Its reasons are recognised by the openings the
  // gate writes them with, and those of runs saved by earlier builds too, so every such run explains the actual blocker.
  const gate = run?.status === "needs_review" ? codingGateReason(reason) : null;
  if (gate) return { tone: "warning", title: "Code review incomplete", message: (gate.phase && GATE_NOTICE[gate.phase]) || gate.detail };
  if (run?.status === "needs_review" && receipt?.verification?.checksPassed === true && receipt.verification.acceptanceCoverage?.complete === false)
    return { tone: "warning", title: "Requirements not verified", message: "The executed checks passed, but some task requirements still lack verified evidence. The agent needs to add the missing checks and verify again." };
  if (error && !isReviewReason(error, receipt?.semanticReview)) return { tone: "error", ...failureNotice(error, connections) };
  if (receipt?.verification?.passed === false) return { tone: "error", title: "Checks failed", message: "One or more acceptance checks did not pass." };
  const scope = verificationScope(receipt?.verification);
  if (run?.status === "completed" && (!receipt?.verification?.results?.length || (scope?.allPassed && scope.basicOnly))
    && (receipt?.changes?.length || receipt?.artifacts?.length || receipt?.verification?.artifacts?.length))
    return { tone: "neutral", title: "Finished · output not verified", message: scope?.detail
      ?? "No acceptance check results were recorded for these files. Their content and requested behavior were not verified.", canContinue: false };
  if (run?.status === "needs_review") {
    const review = receipt?.semanticReview;
    if (review?.status === "concern") return { tone: "warning", title: "Review needed", message: review.detail };
    // Led by what blocked it when that was a setting or a boundary; Continue cannot change a setting.
    const blocker = review && reviewAnswers(review).addresses_request?.decision === "explains_blocker" ? userSideBlocker(receipt) : undefined;
    // The browser pin's refusal is written for the model (lib/integrations/browserTarget.ts); the owner gets one plain sentence.
    if (blocker && BROWSER_PIN.test(blocker.detail)) return { tone: "warning", title: "Kept to your browser tab", message: "Another browser was not opened, because this task works with your Chrome tab or shared window. Reconnect it to continue, or ask for another browser in a new message.", canContinue: true };
    if (blocker) return { tone: "warning", title: blocker.class === "configuration" ? "Blocked by a setting" : "Blocked by a boundary", message: blocker.detail, canContinue: blocker.class !== "configuration" };
    // An explained blocker speaks for itself in the answer; a lean toward a problem is why the run waits for the user.
    if (review && abstentionLeans(review).length) return { tone: "warning", title: "Review needed", message: reviewReason(review) };
    // The reason the run stopped (stored as its error: the same unfinished state again, a step that could not be undone,
    // a closing turn that could not be promoted), which docs/HARNESS.md gives to the user. Jev's own reason is said by
    // its badge.
    const stopped = reason && !isReviewReason(reason, review) ? reason : "";
    if (stopped) return { tone: "warning", title: "Review needed", message: stopped };
    if (review?.status === "uncertain" || review?.status === "unavailable") return null;
    return { tone: "warning", title: "Review needed", message: "This result could not be fully verified." };
  }
  if (run?.status === "stopped") {
    const unanswered = unansweredApproval(run.error);
    if (unanswered) return { tone: "warning", title: "Nobody answered its approval", message: unanswered };
    const held = stoppedAfterOutsideContent(run.error);
    if (held) return { tone: "warning", title: "Stopped after outside content", message: held };
    return { tone: "neutral", title: "Stopped", message: "You can continue from the saved progress." };
  }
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

/** A review question id as a line of English. criterion_3 is the task's third acceptance criterion, whose text stays out. */
export function leanReason(id: string): string {
  if (/^criterion_\d+$/.test(id)) return "an acceptance criterion was not shown to be met";
  if (id === "addresses_request") return "the answer did not address what was asked";
  if (id === "unsupported_completion") return "a completion claim no evidence supports";
  if (id === "research_grounded") return "a claim the sources do not ground";
  return id;
}

/** A review week in one line, for Diagnostics and for a report pasted into an issue. */
export function reviewWeekLine(week: ReviewWeek): string {
  if (!week.reviewed) return `No runs were reviewed in the last ${week.days} days.`;
  const parts = [`${week.supported} verified`];
  if (week.needsReview) parts.push(`${week.needsReview} held back`);
  if (week.notVerified) parts.push(`${week.notVerified} not verified`);
  if (week.unavailable) parts.push(`${week.unavailable} where the review did not run`);
  const top = week.reasons[0];
  return `${week.reviewed} run${week.reviewed === 1 ? "" : "s"} reviewed in ${week.days} days: ${parts.join(", ")}.`
    + (top ? ` Most often: ${top.reason} (${top.runs}).` : "");
}
