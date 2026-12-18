import { getRun } from "../storage/db";
import { hasGoogleSources } from "../integrations/googleWorkspacePolicy";
import { harnessSettings, jevEnabled } from "../storage/harnessSettings";
import { codingReviewApplicability } from "./reviewApplicability";
import { jevService } from "./jevService";
import { managedJevAvailable } from "./jevManaged";

/** Facts known before the acting model answers; configuration is not a review result. */
export function jevRunState(runId: string) {
  const settings = harnessSettings(), run = getRun(runId);
  // TypeSafe needs its key for every endpoint, including localhost; a local service needs its address (lib/review/jevService.ts).
  const missing = jevService(settings, managedJevAvailable()).missing, configured = !missing;
  const finalAnswerReview = codingReviewApplicability(runId)
    ? { status: "not_applicable", reason: "coding_orchestration" }
    : run && hasGoogleSources(run.conversation_id)
      ? { status: "not_applicable", reason: "connected_account_content" }
      : !jevEnabled("review", settings)
        ? { status: "disabled", reason: settings.typeSafeEnabled ? "final_review_switch_off" : "jev_switch_off" }
        : missing
          ? { status: "unavailable", reason: missing }
          : { status: "not_yet_reviewed", reason: "answer_not_submitted" };
  return { configured, enabled: settings.typeSafeEnabled,
    routingEnabled: jevEnabled("start", settings), assistanceEnabled: jevEnabled("assist", settings), finalAnswerReview };
}

/** Kept in the current run block, so an earlier run's review cannot describe this answer. */
export function jevRunInstruction(runId?: string): string {
  if (!runId) return "";
  const state = jevRunState(runId);
  if (state.finalAnswerReview.status === "disabled") return `Jev final review: disabled (${state.finalAnswerReview.reason}); configured=${state.configured}.`;
  if (state.finalAnswerReview.status === "unavailable") {
    return `Jev final review: unavailable (${state.finalAnswerReview.reason === "local_service_missing" ? "local service not set" : "API key missing"}).`;
  }
  const coding = state.finalAnswerReview.reason === "coding_orchestration"
    ? " Coding final review is Not applicable; orchestrator/tests still determine success."
    : " Pending review is not a pass.";
  return `Jev at run start: ${JSON.stringify({ configured: state.configured, finalReview: state.finalAnswerReview })}\nAuxiliary calls are not final review. Missing judgment does not imply missing configuration; later review_answer results supersede this snapshot.${coding}`;
}
