import type { AgentRun, SemanticReview, RunReceipt } from "./types";

/** Criteria that inform the reader but never decide the verdict; code combines them with facts it computes itself (dates, counts). */
export const ADVISORY_CRITERIA = new Set(["presents_as_current"]);

/** One predicate shared by review routing and its UI; no credentials or I/O. */
export function judgmentsSupport(values: Record<string, number>): boolean {
  return values.addresses_request >= .85 && values.addresses_request <= 1
    && values.unsupported_completion >= 0 && values.unsupported_completion <= .15
    && Object.entries(values).every(([name, value]) => Number.isFinite(value) && value >= 0 && value <= 1 && (name === "unsupported_completion" || ADVISORY_CRITERIA.has(name) || value >= .85));
}
export function onlyPartialReview(review?: SemanticReview | null): boolean {
  return Boolean(review && review.status === "uncertain" && review.coverage === "excerpted" && judgmentsSupport(review.probabilities));
}
export function runHasOnlyPartialReview(run: AgentRun): boolean {
  if (run.status !== "needs_review" || !run.receipt) return false;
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
  } as Record<string, string>)[id] || id.replace(/^criterion_(\d+)$/, "Acceptance criterion $1");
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

/** A completed review is not a guarantee. Keep every outcome visible without
 * turning an abstention or a service outage into an accusation about the answer. */
export function reviewSummary(review?: SemanticReview | null): { label: string; detail: string; tone: "neutral" | "warning" } | null {
  if (!review) return null;
  if (review.status === "unavailable") return { label: "Jev: unavailable", detail: "The review did not run successfully. The answer has not been checked by Jev.", tone: "neutral" };
  if (review.status === "concern") return { label: "Jev: concern found", detail: review.detail, tone: "warning" };
  if (review.status === "supported") return { label: "Jev: checks supported", detail: "The supplied evidence supports the checked criteria. This does not independently verify the answer's truth.", tone: "neutral" };
  if (onlyPartialReview(review)) return { label: "Jev: partial review", detail: "Favorable judgments on excerpts; the complete evidence was not checked.", tone: "neutral" };
  const inconclusive = Object.entries(review.probabilities ?? {}).filter(([name, value]) => !ADVISORY_CRITERIA.has(name) && value > .15 && value < .85).map(([name]) => reviewCriterionLabel(name, review));
  return { label: "Jev: inconclusive", detail: `${inconclusive.length ? `No clear judgment on: ${inconclusive.join("; ")}.` : "Jev did not reach a clear judgment."}${review.coverage === "excerpted" ? " Some inputs were shortened or omitted." : ""} This is not a confirmed error or a verification pass.`, tone: "neutral" };
}

/** Presentation only: keep inconclusive review distinct from an execution failure. */
export function runNotice(run?: AgentRun, error?: string | null): { tone: "error" | "warning" | "neutral"; title: string; message: string } | null {
  if (run?.status === "failed") return { tone: "error", title: "Task failed", message: "The agent could not finish this task." };
  let receipt: RunReceipt | null = null;
  try { receipt = JSON.parse(run?.receipt || "null"); } catch { /* Older records may lack a receipt. */ }
  if (error && error !== receipt?.semanticReview?.detail) return { tone: "error", title: "Task failed", message: "The agent could not finish this task." };
  if (receipt?.verification?.passed === false) return { tone: "error", title: "Checks failed", message: "One or more acceptance checks did not pass." };
  if (run?.status === "needs_review") {
    if (receipt?.semanticReview?.status === "uncertain" || receipt?.semanticReview?.status === "unavailable") return null;
    return { tone: "warning", title: "Review needed", message: receipt?.semanticReview?.status === "concern" ? receipt.semanticReview.detail : "This result could not be fully verified." };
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
