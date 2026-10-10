import { addMessage, getAgentState, nextRequestIndex } from "./db";
import { archiveIfLarge, withHandle } from "./observations";
import { executeTool } from "./tools";
import { hasVerifiableArtifacts, verificationIsCurrent } from "./artifactVerification";
import { isPendingHandoffReply } from "./handoffContinuation";
import { harnessSettings } from "./harnessSettings";
import { reviewAnswer } from "./typesafe";
import { reviewAnswers, reviewReason, reviewRoute } from "./reviewPresentation";
import { hasGoogleSources } from "./googleWorkspacePolicy";
import { classifyFailure } from "./failures";
import { observeProgress } from "./runLoopDispatch";
import { log } from "./log";
import { addTime } from "./runTelemetry";
import { waitDeadline, type HandoffGuard, type LoopVerdict, type RecoveryCounters, type RunContext, type RunLedger, type Speaker } from "./runLoopState";

/**
 * What happens when the model answers without tool calls, and the Continue-time
 * verification prologue. The three completion gates run in a fixed order with
 * the same writes as before: a stale handoff acknowledgement, the automatic
 * verify_task when a contract or verifiable artifact exists without a current
 * verification, then the optional Jev review, whose route (reviewRoute in
 * lib/reviewPresentation.ts) is the only way a review changes the final status.
 * The function tells the loop whether to keep going or to end the run.
 *
 * The two verify_task variants are intentionally different and stay so: the
 * resume variant emits its own stage events, archives with a fresh request
 * index and derives its state from verificationIsCurrent alone; the in-loop
 * variant emits no stage, stores raw JSON and needs both a passed result and a
 * current verification.
 */
export type CompletionDeps = { ctx: RunContext; speaker: Speaker; guard: HandoffGuard; counters: RecoveryCounters; verdict: LoopVerdict; ledger: RunLedger; identity: () => void };
export type FinalAnswerRound = { round: number; storedId: string; content: string; retractCandidate: (reason?: string) => void; markCorrected: (reason: string) => void };

export async function evaluateFinalAnswer(deps: CompletionDeps, round: FinalAnswerRound): Promise<"continue" | "break"> {
  const { ctx, speaker, guard, counters, verdict, ledger } = deps;
  const { content, storedId } = round;
  if (!content.trim()) throw new Error("The model returned no answer.");
  if (guard.pendingReply && guard.approved && isPendingHandoffReply(content, guard.approved)) {
    // The runtime already obtained consent and switched models. A stale
    // transfer acknowledgement is not a completed task or a new approval.
    round.retractCandidate("Replaced: the transfer was already approved and this reply repeated it.");
    if (guard.repairs < 1 && round.round + 1 < ctx.maxRounds && !ctx.summaryTimeReached()) {
      guard.repairs++; guard.repair = true; deps.identity();
      log("info", "run.guard", { runId: ctx.runId, guard: "handoff-repair", bot: speaker.bot.id });
      ctx.emit({ type: "stage", id: `handoff_continue_${storedId}`, label: `Continuing with ${speaker.bot.name}`, icon: "list", state: "done",
        detail: "The transfer is already approved. Correcting the recipient's pending-transfer reply once." });
      return "continue";
    }
    verdict.status = "needs_review";
    verdict.finalReason = `The transfer to ${speaker.bot.name} was approved, but the recipient did not continue the task and repeated an outdated transfer acknowledgement. The task is unfinished; no further transfer approval is pending.`;
    ctx.emit({ type: "error", message: verdict.finalReason });
    return "break";
  }
  const task = getAgentState(ctx.conversationId);
  if ((task.contract?.checks.length || hasVerifiableArtifacts(ctx.conversationId, ctx.runId)) && !verificationIsCurrent(ctx.conversationId, ctx.root)) {
    const id = `verify_${storedId}`;
    addMessage(ctx.conversationId, "assistant", "", { runId: ctx.runId, toolCalls: JSON.stringify([{ id, type: "function", function: { name: "verify_task", arguments: "{}" } }]) });
    let passed = false;
    try {
      ledger.toolCount += 1;
      const verifyStarted = performance.now();
      const check = await executeTool("verify_task", {}, { conversationId: ctx.conversationId, workspace: ctx.root, signal: ctx.signal, emit: ctx.emit, runId: ctx.runId, bot: speaker.bot, endpoint: speaker.endpoint.id, model: speaker.model, waitUntil: waitDeadline(ctx) });
      addTime(ledger.speed, "toolsMs", verifyStarted);
      passed = Boolean((check.result as { passed: boolean }).passed) && verificationIsCurrent(ctx.conversationId, ctx.root);
      addMessage(ctx.conversationId, "tool", JSON.stringify(check.result), { toolCallId: id, name: "verify_task", detail: check.detail, runId: ctx.runId, state: passed ? "done" : "error" });
      observeProgress(ctx, verdict, "verify_task", {}, check.result, passed ? "done" : "error", id);
    } catch (error) {
      addMessage(ctx.conversationId, "tool", JSON.stringify({ error: String(error), ...classifyFailure(String(error)) }), { toolCallId: id, name: "verify_task", detail: String(error), runId: ctx.runId, state: ctx.signal?.aborted ? "stopped" : "error" });
      ctx.signal?.throwIfAborted();
      observeProgress(ctx, verdict, "verify_task", {}, { error: String(error) }, "error", id);
    }
    if (!passed) {
      round.retractCandidate("Replaced: the automatic check of the work did not pass.");
      if (verdict.stagnating) { verdict.closingStatus = "needs_review"; verdict.finalReason = ctx.progress.reason(); }
      return "continue";
    }
  }
  if (harnessSettings().typeSafeEnabled && ctx.runId && !hasGoogleSources(ctx.conversationId)) {
    const id = `jev_${storedId}`;
    addMessage(ctx.conversationId, "assistant", "", { runId: ctx.runId, toolCalls: JSON.stringify([{ id, type: "function", function: { name: "review_answer", arguments: "{}" } }]) });
    ctx.emit({ type: "stage", id, label: "Reviewing the answer with Jev", icon: "chart", state: "active" });
    try {
      const reviewStarted = performance.now();
      const review = await reviewAnswer(ctx.conversationId, ctx.runId, content, ctx.signal);
      addTime(ledger.speed, "reviewMs", reviewStarted);
      // The step says what the run's badge says: ✓ only when Jev supported the answer, a neutral "?" when it could not verify
      // it (not a warning: an abstention is no concern), "!" when it found a problem or did not run. Its line is the review's
      // reason, which for an abstention leaning toward a problem says where it leans (reviewReason), as the banner does.
      const route = reviewRoute(review), reviewState = route === "supported" ? "done" : route === "not_verified" ? "unverified" : "warning", reason = reviewReason(review);
      // The model sees the outcome and the decisions, not the full receipt; the complete review stays in the judgments table for the receipt.
      addMessage(ctx.conversationId, "tool", JSON.stringify({ status: review.status, detail: review.detail, coverage: review.coverage, decisions: Object.fromEntries(Object.entries(reviewAnswers(review)).map(([key, answer]) => [key, answer.decision])) }), { runId: ctx.runId, toolCallId: id, name: "review_answer", detail: reason, state: reviewState });
      ctx.emit({ type: "stage", id, label: "Reviewing the answer with Jev", detail: reason, icon: "chart", state: reviewState });
      // Same gate as the handoff repair: a repair round must still fit before the closing turn, otherwise the flagged answer goes to the user as it is.
      // A concern still buys one more round, but it no longer takes the answer away first.
      //
      // Retracting it was the owner's "the model wrote something, it vanished, and it was typed again". Measured over
      // his own log: 52 reviewed runs, 8 concerns, 8 retractions - and not one repaired answer came back clean. Six
      // were flagged again and two improved only as far as "not verified". So the retraction cost a reader his answer
      // every time and bought nothing; the correction is appended underneath instead, where it reads as a correction.
      if (review.status === "concern" && counters.semanticRepairs < 1 && round.round + 1 < ctx.maxRounds && !ctx.summaryTimeReached()) {
        counters.semanticRepairs++;
        verdict.repairNote = `The independent reviewer flagged your previous answer: ${review.detail} That answer stays on the user's screen - do not write it again. Add a correction below it: name what was flagged, correct it against the recorded tool results, and say plainly what could not be verified.`;
        round.markCorrected(`Jev flagged this answer; the correction follows. ${review.detail}`);
        return "continue";
      }
      // Jev is evidence, never authorization (reviewRoute, owner decision 2026-09-25): a concern, an explained blocker or an
      // abstention that leans toward a problem routes the answer to the user as needs_review. Any other abstention, also on
      // the answer repaired after a concern, and favorable judgments on excerpts complete the run as "Jev: not verified";
      // an outage completes it as "Jev: unavailable". The run's reason (run.error, the run record, run.finished, a worker's
      // result for its parent) names a lean as such, not as "no clear judgment".
      if (route === "needs_review") { verdict.status = "needs_review"; verdict.finalReason = reason; }
    } catch (error) {
      addMessage(ctx.conversationId, "tool", JSON.stringify({ error: String(error), cancelled: true }), { runId: ctx.runId, toolCallId: id, name: "review_answer", detail: String(error), state: "stopped" });
      throw error;
    }
  }
  return "break";
}

/** Continue reruns the saved checks under the same tool approvals. The actual latest result is appended to history before asking the model to repair it. */
export async function runResumeVerification(deps: { ctx: RunContext; speaker: Speaker; ledger: RunLedger; verdict: LoopVerdict }): Promise<void> {
  const { ctx, speaker, ledger, verdict } = deps;
  const id = `resume_verify_${ctx.runId ?? Date.now()}`;
  addMessage(ctx.conversationId, "assistant", "", { runId: ctx.runId, toolCalls: JSON.stringify([{ id, type: "function", function: { name: "verify_task", arguments: "{}" } }]) });
  ctx.emit({ type: "stage", id, label: "Checking the unfinished task", icon: "chart", state: "active" });
  let result: unknown, detail: string, state: "done" | "error" | "stopped";
  try {
    ledger.toolCount++;
    const verifyStarted = performance.now();
    const check = await executeTool("verify_task", {}, { conversationId: ctx.conversationId, workspace: ctx.root, signal: ctx.signal, emit: ctx.emit, runId: ctx.runId, bot: speaker.bot, endpoint: speaker.endpoint.id, model: speaker.model, waitUntil: waitDeadline(ctx) });
    addTime(ledger.speed, "toolsMs", verifyStarted);
    result = check.result; detail = check.detail;
    state = verificationIsCurrent(ctx.conversationId, ctx.root) ? "done" : "error";
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error);
    state = ctx.signal?.aborted ? "stopped" : "error";
    result = { error: detail, ...classifyFailure(detail) };
  }
  const payload = JSON.stringify(result), packed = archiveIfLarge(ctx.conversationId, "verify_task", payload, nextRequestIndex(ctx.conversationId));
  addMessage(ctx.conversationId, "tool", withHandle(payload, packed.handle), { toolCallId: id, name: "verify_task", detail, runId: ctx.runId, state });
  ctx.emit({ type: "stage", id, label: "Checking the unfinished task", icon: "chart", state, detail });
  observeProgress(ctx, verdict, "verify_task", {}, result, state, id);
  ctx.signal?.throwIfAborted();
}
