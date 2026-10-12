import { codingParentRun, codingTask } from "./codingOrchestrationState";
import type { RunReceipt } from "./types";

/** Coding review belongs to the registered orchestrator and deterministic checks.
 * Names, prompt keywords and the selected bot alone never opt a run out of Jev. */
export function codingReviewApplicability(runId?: string): RunReceipt["jevReview"] {
  if (!runId) return undefined;
  const parent = codingParentRun(runId);
  if (!codingTask(runId) && !(parent && codingTask(parent))) return undefined;
  return { applicability: "not_applicable", reason: "coding_orchestration" };
}
