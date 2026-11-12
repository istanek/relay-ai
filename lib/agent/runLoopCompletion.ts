import { createHash } from "node:crypto";
import { addMessage, appendRuntimeNote, getAgentState, getRun, listMessages, nextRequestIndex, saveJevSkip } from "../storage/db";
import { codingReviewState } from "../team/codingOrchestration";
import { codingTask } from "../team/codingOrchestrationState";
import { artifactManifest, hasVerifiableArtifacts, verificationWithSourcesIsCurrent } from "../review/artifactVerification";
import { prepareVerificationPlan, verificationForModel } from "../review/verification";
import { projectCheckInputsCurrent } from "../review/projectChecks";
import { sourceReadEvidence } from "../review/sourceReadEvidence";
import { invalidCheckerReason } from "../review/verificationFailure";
import type { ReviewCorrection, ReviewRevision } from "./answerRevision";
import { isPendingHandoffReply } from "../team/handoffContinuation";
import { jevEnabled } from "../storage/harnessSettings";
import { reviewAnswer } from "../review/typesafe";
import { reviewAnswers, reviewReason, reviewRoute } from "../review/reviewPresentation";
import { codingReviewApplicability, screenReviewApplicability } from "../review/reviewApplicability";
import { hasGoogleSources } from "../integrations/googleWorkspacePolicy";
import { dispatchToolCall, type RecordedToolOutcome } from "./runLoopDispatch";
import { log } from "../platform/log";
import { addTime } from "./runTelemetry";
import { activateReviewRecovery, currentReviewRecovery, decideReviewRecovery, reviewRecoveryInstruction, reviewRecoveryIntent } from "../review/reviewRecovery";
import { hasQueuedMessages } from "./steering";
import { CODING_WORKER_BATCH_TURNS, executionPolicy, executionRole, requiresArtifactVerification, specialistOutputs } from "../team/workerPolicy";
import { writtenByRun } from "../review/artifactRegistry";
import { quiesceRunResources } from "./runResources";
import { finalReviewEvidence } from "../review/finalReviewEvidence";
import { operationsForRun } from "../tools/toolOperations";
import { taskRequestAllowance } from "../team/taskCoordinator";
import { activeChecks } from "../harness/contract";
import { evaluateCompletion, type CompletionSnapshot } from "../harness/completion";
import { type HandoffGuard, type LoopVerdict, type RecoveryCounters, type RunContext, type RunLedger, type Speaker } from "./runLoopState";

/**
 * The app side of completion: what happens when the model answers without tool calls.
 *
 * The decision itself is lib/harness/completion.ts, a pure function over one snapshot of recorded evidence. This
 * file collects that snapshot, runs verify_task when the decision says it is due, tells the agent what is still
 * missing when it is blocked, and ends the run as needs_review only when nothing it does changes the state.
 * The coding-worker scheduling boundaries and the optional Jev answer review also live here.
 */
export type CompletionDeps = { ctx: RunContext; speaker: Speaker; guard: HandoffGuard; counters: RecoveryCounters; verdict: LoopVerdict; ledger: RunLedger; identity: () => void };
export type FinalAnswerRound = { round: number; storedId: string; content: string; retractCandidate: (reason?: string) => void;
  markCorrected: (reason: string, reviewCorrection?: ReviewCorrection) => void; markRevision?: (revision: ReviewRevision) => void;
  /** A closing summary: judged on current recorded evidence only; no new checks, reviews or recovery rounds. */
  recordedOnly?: boolean };
const inspectedVerifications = new WeakMap<RunContext, Set<string>>();

/** Cooperatively return control after a bounded implementation slice. This does
 * not stop the parent or spend a fresh task allowance, and never grants success.
 * The normal recorded-evidence gates decide the handback status; the parent then
 * reviews actual files/results before continuing. Check only between complete
 * rounds, so no tool is interrupted to enforce the scheduling boundary. */
export function checkpointCodingWorker(ctx: RunContext, verdict: LoopVerdict, turns: number): void {
  if (executionRole() !== "implementation" || !ctx.runId || turns < CODING_WORKER_BATCH_TURNS
    || verdict.finalReason || ctx.signal?.aborted || hasQueuedMessages(ctx.runId)) return;
  verdict.closingCause = "worker_handback";
  verdict.closingStatus = "needs_review";
  verdict.finalReason = `Worker checkpoint: this implementation batch is returning control to the parent after ${turns} turns. Give a concise handback of changed paths, actual check results, remaining work and the next concrete repair. Do not claim unperformed verification or whole-task completion. The parent will inspect this partial result and schedule continuation within the same task; no user Continue is required.`;
  log("info", "run.guard", { runId: ctx.runId, guard: "worker-scheduling-checkpoint", turns });
}

type VerificationDeps = Pick<CompletionDeps, "ctx" | "speaker" | "ledger" | "verdict">;
async function dispatchVerification(deps: VerificationDeps, id: string, options: { label?: string; verificationIntent?: "resume" } = {}) {
  const { ctx, ledger } = deps;
  ctx.signal?.throwIfAborted();
  const call = { id, type: "function" as const, function: { name: "verify_task", arguments: "{}" } };
  addMessage(ctx.conversationId, "assistant", "", { runId: ctx.runId, toolCalls: JSON.stringify([call]) });
  const started = performance.now();
  try {
    return await dispatchToolCall(call, { ...deps, ...options, requestIndex: nextRequestIndex(ctx.conversationId),
      handoff: async () => { throw new Error("Verification cannot transfer a task."); } });
  } finally { addTime(ledger.speed, "toolsMs", started); }
}

/** Source inspection is an executable phase boundary, not a request for the
 * model to eventually say "done". Verify the owner's current bytes once; the
 * next normal turn receives the real results and still owns repairs/final prose.
 * This never marks completion or changes the frozen acceptance criteria. */
export async function runInspectedCodingVerification(deps: VerificationDeps, batchId: string, signal = deps.ctx.signal): Promise<void> {
  const { ctx, speaker, verdict } = deps;
  const config = codingTask(ctx.runId);
  if (!ctx.runId || !config || config.orchestratorBotId !== speaker.bot.id || !executionPolicy().mayDelegate || !requiresArtifactVerification(speaker.bot)) return;
  const deferred = () => signal?.aborted || hasQueuedMessages(ctx.runId) || verdict.stagnating || ctx.summaryTimeReached()
    || (taskRequestAllowance(ctx.runId)?.usableRequests ?? Infinity) < 1;
  ctx.signal?.throwIfAborted();
  const awaitingSource = () => { const review = codingReviewState(ctx.runId!); return review && review.phase !== "implementation"; };
  if (deferred() || awaitingSource()) return;
  const task = getAgentState(ctx.conversationId);
  if (!task.contract || invalidCheckerReason(task.verification)) return;
  const attempts = inspectedVerifications.get(ctx) ?? new Set<string>();
  let inputs = await verificationInputs(ctx, signal);
  if (inputs.currentFailure || attempts.has(inputs.fingerprint) || await verificationWithSourcesIsCurrent(ctx.conversationId, ctx.root, signal)) return;
  if (unresolvedOperation(ctx.runId)) return;
  const cleanup = await quiesceRunResources(ctx.runId, new Error("Settle owned resources before inspecting coding results."), settleBudgetMs(ctx));
  ctx.signal?.throwIfAborted();
  if (!cleanup.settled || deferred() || awaitingSource()) return;
  // Shutdown may change bytes: recheck both source coverage and input identity.
  inputs = await verificationInputs(ctx, signal);
  if (inputs.currentFailure || attempts.has(inputs.fingerprint)) return;
  attempts.add(inputs.fingerprint); inspectedVerifications.set(ctx, attempts);
  await dispatchVerification({ ...deps, ctx: { ...ctx, signal } }, `inspect_verify_${batchId}`,
    { label: "Verifying inspected work" });
  ctx.signal?.throwIfAborted();
}

/** Explicit worker verification is the batch's handback boundary. Debugging
 * checks belong before it; the owner receives failures as well as successes.
 * This only requests one non-action summary. The ordinary recorded-evidence
 * completion gates still decide its status; no plan/check is marked complete.
 * Refused/cancelled checks and a later effect in the same tool group cannot
 * close a worker on an old receipt. The caller clears that intermediate receipt.
 * Failed evidence can be returned without a complete artifact manifest (future
 * batch files may not exist); it cannot grant acceptance. Automatic/resume
 * verification never calls this boundary. */
export async function closeVerifiedWorkerBatch(deps: VerificationDeps, outcome: RecordedToolOutcome | undefined, signal = deps.ctx.signal): Promise<void> {
  const { ctx, verdict } = deps;
  if (executionRole() !== "implementation" || !ctx.runId || !outcome || outcome.state === "stopped"
    || verdict.finalReason || signal?.aborted || hasQueuedMessages(ctx.runId)) return;
  const saved = getAgentState(ctx.conversationId).verification;
  const version = saved && verificationForModel(saved).evidenceVersion;
  if (!saved || saved.cancelled || !version || outcome.result.evidenceVersion !== version
    || outcome.result.passed !== saved.passed || !Array.isArray(outcome.result.results)
    || !outcome.result.results.length || saved.checkedAt < (getRun(ctx.runId)?.started ?? Infinity)) return;
  // Failure delivery and successful acceptance have different obligations.
  // Requiring a complete manifest to return a failure traps partial workers
  // whenever a later batch's output is missing. Retain the actual failed receipt;
  // the normal closing gates and parent review cannot turn it into completion.
  const current = !saved.passed || await verificationWithSourcesIsCurrent(ctx.conversationId, ctx.root, signal);
  ctx.signal?.throwIfAborted();
  if (!current || signal?.aborted || hasQueuedMessages(ctx.runId)) return;
  verdict.closingCause = "worker_handback";
  verdict.closingStatus = "needs_review";
  verdict.finalReason = "Worker handback: explicit verify_task recorded this batch's actual results. Return changed paths, findings and remaining failed or uncovered criteria to the parent now. The parent owns the next batch or repair and whole-task completion.";
  log("info", "run.guard", { runId: ctx.runId, guard: "worker-verification-boundary", receipt: outcome.messageId, passed: saved.passed });
}

/** A failed result never proves success. These hashes only prevent retrying unchanged inputs automatically. */
async function verificationInputs(ctx: RunContext, signal = ctx.signal) {
  try {
    const plan = prepareVerificationPlan(ctx.conversationId, ctx.root, ctx.runId);
    const files = plan.paths.map(path => {
      try { return artifactManifest([path], ctx.root)[0]; }
      catch { return { path, missingOrUnreadable: true }; }
    });
    const checks = plan.contract ? activeChecks(plan.contract) : [];
    const sourceChecks = checks.some(check => check.kind === "source_url" || check.kind === "source_read");
    const sources: unknown[] = sourceChecks ? listMessages(ctx.conversationId).filter(row => row.name === "fetch_page" && row.state === "done").map(row => row.content) : [];
    // Rereading an unrelated source must not restart the same failed checks: use the source checks' actual results.
    for (const check of checks) if (check.kind === "source_read") sources.push(await sourceReadEvidence(check, ctx.root, ctx.runId, signal));
    const fingerprint = createHash("sha256").update(JSON.stringify({ contract: plan.contractHash, files,
      projectChecks: plan.projectChecks.checks, projectInputs: plan.projectChecks.inputs, sources })).digest("hex");
    const verification = getAgentState(ctx.conversationId).verification;
    const started = ctx.runId ? getRun(ctx.runId)?.started : undefined;
    const recordedInputsCurrent = Boolean(verification && started !== undefined && verification.checkedAt >= started
      && verification.contractHash === plan.contractHash && verification.artifacts
      && JSON.stringify(files) === JSON.stringify(verification.artifacts)
      && (!verification.projectChecks || projectCheckInputsCurrent(verification.projectChecks.configFiles, ctx.root)));
    // File identity can suppress a duplicate failed check, never grant acceptance.
    const currentFailure = recordedInputsCurrent && !verification!.passed && !sourceChecks;
    return { fingerprint, currentFailure };
  } catch { signal?.throwIfAborted(); return { fingerprint: "unreadable-inputs", currentFailure: false }; }
}

const unresolvedOperation = (runId?: string) => Boolean(runId)
  && operationsForRun(runId!).some(operation => ["executing", "outcome_unknown", "remote_outcome_unknown"].includes(operation.state));

/** How long the run's own processes get to settle before a check: at most 20 s, and never into the closing reserve. */
const settleBudgetMs = (ctx: RunContext) => Math.min(20_000, Math.max(1, (ctx.remainingMs?.() ?? Infinity) - ctx.summaryReserveMs));

/** Assigned files this specialist run has not written yet. An older file it never touched is not its work. */
const missingSpecialistOutputs = (runId?: string) => {
  const written = new Set(writtenByRun(runId, specialistOutputs()));
  return specialistOutputs().filter(path => !written.has(path));
};

/** One snapshot of the recorded evidence, for lib/harness/completion.ts. Settles owned processes first. */
async function completionSnapshot(deps: CompletionDeps, round: FinalAnswerRound): Promise<CompletionSnapshot> {
  const { ctx, speaker } = deps;
  const artifactDuty = requiresArtifactVerification(speaker.bot);
  // A background process can change verified bytes while shutting down: settle owned work before judging freshness.
  const cleanup = artifactDuty && ctx.runId ? await quiesceRunResources(ctx.runId, new Error("Settle owned resources before final verification."),
    settleBudgetMs(ctx)) : { settled: true };
  ctx.signal?.throwIfAborted();
  const state = getAgentState(ctx.conversationId), saved = state.verification;
  const fresh = saved ? await verificationWithSourcesIsCurrent(ctx.conversationId, ctx.root, ctx.signal) : false;
  const inputs = saved && !fresh ? await verificationInputs(ctx) : { currentFailure: false };
  const codingGap = artifactDuty && ctx.runId ? codingReviewState(ctx.runId) ?? (fresh ? codingReviewState(ctx.runId, true, true) : null) : null;
  const reviews = ctx.runId && executionPolicy().mayDelegate ? finalReviewEvidence(ctx.runId).reviews.filter(review => review.status !== "current") : [];
  const name = (id: string) => ctx.roster.find(bot => bot.id === id)?.name ?? id;
  return {
    role: executionRole(),
    artifactDuty,
    verificationRequired: Boolean(state.contract) || hasVerifiableArtifacts(ctx.conversationId, ctx.runId),
    verification: saved ? {
      fresh, passed: saved.passed,
      ...(invalidCheckerReason(saved) ? { checkerProblem: invalidCheckerReason(saved)! } : {}),
      failures: saved.results.filter(result => !result.passed).map(result => `${result.checkId ? `${result.checkId} ` : ""}${result.check.description}: ${result.detail}`.slice(0, 300)),
      ...(saved.acceptanceCoverage ? { requirements: saved.acceptanceCoverage } : {}),
    } : null,
    inputsUnchangedSinceVerification: inputs.currentFailure,
    codingReview: codingGap ? { reason: codingGap.reason, phase: codingGap.phase } : null,
    pendingReviews: reviews.map(review => ({ reviewer: name(review.reviewer), reason: review.reason,
      ...(review.status === "stale" && review.runId ? { after: review.runId } : {}) })),
    missingOutputs: missingSpecialistOutputs(ctx.runId),
    unresolvedOperation: unresolvedOperation(ctx.runId),
    cleanupSettled: cleanup.settled,
    recordedOnly: Boolean(round.recordedOnly),
  };
}

/** How many times the same unfinished state may be pointed out before the run ends as needs_review. */
const SAME_BLOCK_LIMIT = 2;
const blockedAnswers = new WeakMap<RunContext, Map<string, number>>();

/**
 * The answer cannot end the task yet. Tell the agent why and what it can do, and let it continue while the unfinished
 * state keeps changing. The same state (the decision's `state`, not its wording) repeated SAME_BLOCK_LIMIT times, or no
 * time/requests left, ends the run as needs_review with the same reason the agent saw. A check that keeps failing the
 * same way is one state however the files changed in between; a review that went stale after a newer review is a new
 * one (a task that asked for the review after each of three repairs was stopped on the third: live run, 2026-11-12).
 */
function handleBlocked(deps: CompletionDeps, round: FinalAnswerRound, decision: { reason: string; actions: string[]; state: string }): "continue" | "break" {
  const { ctx, verdict } = deps;
  const seen = blockedAnswers.get(ctx) ?? new Map<string, number>();
  const fingerprint = createHash("sha256").update(decision.state).digest("hex");
  const count = seen.get(fingerprint) ?? 0;
  round.markCorrected(decision.reason);
  const room = !verdict.stagnating && round.round + 1 < ctx.maxRounds && !ctx.summaryTimeReached()
    && (taskRequestAllowance(ctx.runId)?.usableRequests ?? Infinity) > 1;
  if (room && count < SAME_BLOCK_LIMIT) {
    seen.set(fingerprint, count + 1); blockedAnswers.set(ctx, seen);
    appendRuntimeNote(round.storedId, `TASK NOT FINISHED. ${decision.reason}\nWhat you can do:\n${decision.actions.map(action => `- ${action}`).join("\n")}`);
    ctx.emit({ type: "stage", id: `completion_blocked_${round.storedId}`, label: "Task not finished yet", icon: "chart", state: "warning", detail: decision.reason });
    log("info", "run.guard", { runId: ctx.runId, guard: "completion-blocked", repeat: count + 1 });
    return "continue";
  }
  verdict.status = "needs_review"; verdict.closingStatus = "needs_review";
  verdict.finalReason = `${decision.reason} The task is unfinished: ${room ? "the same state was reported again without changes" : "no time or requests are left to continue"}.`;
  ctx.emit({ type: "error", message: verdict.finalReason });
  log("info", "run.guard", { runId: ctx.runId, guard: "completion-stopped", repeat: count });
  return "break";
}

function stopUnfinished(deps: CompletionDeps, round: FinalAnswerRound, reason: string): "break" {
  const { ctx, verdict } = deps;
  round.markCorrected(reason);
  verdict.status = "needs_review"; verdict.closingStatus = "needs_review";
  verdict.finalReason = round.recordedOnly && verdict.finalReason ? `${verdict.finalReason} ${reason}` : reason;
  ctx.emit({ type: "error", message: verdict.finalReason });
  return "break";
}

/** An approved transfer followed by the recipient repeating "shall I take over?" is a stale reply, not an answer. */
function staleHandoffReply(deps: CompletionDeps, round: FinalAnswerRound): "continue" | "break" | undefined {
  const { ctx, speaker, guard, verdict } = deps;
  if (!(guard.pendingReply && guard.approved && isPendingHandoffReply(round.content, guard.approved))) return undefined;
  round.retractCandidate("Replaced: the transfer was already approved and this reply repeated it.");
  if (!round.recordedOnly && guard.repairs < 1 && round.round + 1 < ctx.maxRounds && !ctx.summaryTimeReached()) {
    guard.repairs++; guard.repair = true; deps.identity();
    log("info", "run.guard", { runId: ctx.runId, guard: "handoff-repair", bot: speaker.bot.id });
    ctx.emit({ type: "stage", id: `handoff_continue_${round.storedId}`, label: `Continuing with ${speaker.bot.name}`, icon: "list", state: "done",
      detail: "The transfer is already approved. Correcting the recipient's pending-transfer reply once." });
    return "continue";
  }
  verdict.status = "needs_review";
  verdict.finalReason = `The transfer to ${speaker.bot.name} was approved, but the recipient did not continue the task and repeated an outdated transfer acknowledgement. The task is unfinished; no further transfer approval is pending.`;
  ctx.emit({ type: "error", message: verdict.finalReason });
  return "break";
}

/**
 * The model answered without tool calls. Decide whether that answer ends the task:
 *  1. a stale handoff reply is corrected once;
 *  2. lib/harness/completion.ts decides over the recorded evidence (running verify_task itself when it is due);
 *  3. an optional Jev review of the answer (advisory unless it finds a specific, fixable gap).
 * A closing summary (recordedOnly) is judged on recorded evidence only and can be promoted to completed only when
 * the work has a current, passing verification.
 */
export async function evaluateFinalAnswer(deps: CompletionDeps, round: FinalAnswerRound): Promise<"continue" | "break"> {
  const { ctx, speaker, verdict } = deps;
  if (!round.content.trim()) throw new Error("The model returned no answer.");
  ctx.signal?.throwIfAborted();
  if (round.recordedOnly && hasQueuedMessages(ctx.runId)) {
    verdict.status = "needs_review"; verdict.finalReason = "The user added work before the closing answer. Queued work remains available; this summary does not complete the new request.";
    return "break";
  }
  const handoff = staleHandoffReply(deps, round);
  if (handoff) return handoff;

  // A closing summary can be promoted only on positive recorded evidence: a verification of delivered work.
  if (round.recordedOnly) {
    const recorded = getAgentState(ctx.conversationId).verification;
    if (!requiresArtifactVerification(speaker.bot) || !recorded?.artifacts?.length || !recorded.results.length) {
      verdict.status = verdict.closingStatus;
      return "break";
    }
  }

  let decision = evaluateCompletion(await completionSnapshot(deps, round));
  if (decision.outcome === "verify") {
    const before = getAgentState(ctx.conversationId).verification?.checkedAt;
    const checked = await dispatchVerification(deps, `verify_${round.storedId}`);
    ctx.signal?.throwIfAborted();
    const snapshot = await completionSnapshot(deps, round);
    // It just ran on exactly these inputs, so its result stands: running it again would only repeat it.
    // (A failed run is never "fresh", and a deliverable that does not exist yet keeps the input comparison unequal.)
    const ran = getAgentState(ctx.conversationId).verification?.checkedAt !== before;
    if (ran) snapshot.inputsUnchangedSinceVerification = true;
    decision = evaluateCompletion(snapshot);
    if (decision.outcome === "verify") {
      // verify_task refused to start (a precondition, a denied approval) or its inputs changed while it ran.
      const error = typeof checked.result.error === "string" ? checked.result.error
        : ran ? "the checked files changed while verify_task ran" : "verify_task did not produce a result";
      const reason = `Verification did not reach a result: ${error.slice(0, 500)}`;
      decision = snapshot.role === "implementation" ? { outcome: "stop", reason: `Worker handback: ${reason}` }
        : { outcome: "blocked", reason, state: reason, actions: ["Resolve what verify_task reported, then run it again."] };
    }
  }
  if (decision.outcome === "stop") return stopUnfinished(deps, round, decision.reason);
  if (decision.outcome === "blocked") return handleBlocked(deps, round, decision);
  if (decision.notes.length) {
    ctx.emit({ type: "stage", id: `completion_notes_${round.storedId}`, label: "Checks were revised", icon: "chart", state: "warning", detail: decision.notes.join(" ") });
  }
  const reviewed = await reviewAnswerWithJev(deps, round);
  if (reviewed) return reviewed;
  if (round.recordedOnly) {
    ctx.signal?.throwIfAborted();
    if (hasQueuedMessages(ctx.runId)) {
      verdict.status = "needs_review"; verdict.finalReason = "The user added work during completion checks. Queued work remains available.";
    } else if (unresolvedOperation(ctx.runId)) {
      verdict.status = "needs_review"; verdict.finalReason = "An operation still has an unresolved outcome. The closing summary does not confirm that action succeeded.";
    }
  }
  return "break";
}

/** Optional Jev review of the answer. Advisory, except that a specific, fixable finding asks for one repair. */
async function reviewAnswerWithJev(deps: CompletionDeps, round: FinalAnswerRound): Promise<"continue" | "break" | undefined> {
  const { ctx, verdict, ledger } = deps;
  const { content, storedId } = round;
  const previousCandidate = currentReviewRecovery(ctx);
  if (previousCandidate && previousCandidate.candidateId !== storedId && previousCandidate.decision.action !== "needs_review") {
    ctx.signal?.throwIfAborted();
    round.markRevision?.({ source: "jev", action: previousCandidate.decision.action, previousMessageId: previousCandidate.candidateId });
  }
  const reviewable = jevEnabled("review") && ctx.runId && !codingReviewApplicability(ctx.runId) && !hasGoogleSources(ctx.conversationId);
  const screenOnly = reviewable && ctx.runId ? screenReviewApplicability(ctx.runId) : undefined;
  if (screenOnly && ctx.runId) { saveJevSkip(ctx.runId, screenOnly.reason); log("info", "review.finished", { runId: ctx.runId, status: "not_applicable", skipped: screenOnly.reason, ms: 0 }); }
  if (reviewable && ctx.runId && !screenOnly) {
    // Work whose current verification passed stands on that verification: an uncertain Jev review is then only a
    // warning (the user's decision, 2026-11-10). A confirmed concern still holds the answer back.
    const saved = getAgentState(ctx.conversationId).verification;
    // A specialist's work is the files it delivered; the coordinator verifies them against the contract.
    const delivered = executionRole() === "specialist" && specialistOutputs().length > 0 && !missingSpecialistOutputs(ctx.runId).length;
    const verifiedWork = delivered || Boolean(saved?.passed && saved.results.length && await verificationWithSourcesIsCurrent(ctx.conversationId, ctx.root, ctx.signal));
    if (round.recordedOnly) {
      if (verifiedWork) {
        log("info", "review.finished", { runId: ctx.runId, status: "not_run", skipped: "verified_closing", ms: 0 });
        ctx.emit({ type: "stage", id: `jev_skipped_${storedId}`, label: "Answer not reviewed by Jev", icon: "chart", state: "unverified",
          detail: "The closing summary was not sent to Jev; the result rests on its passing verification." });
        return undefined;
      }
      verdict.status = "needs_review";
      verdict.finalReason = "The closing answer still requires answer review. No new review was run after the repetition guard; earlier findings and judgments remain recorded.";
      return "break";
    }
    const intent = reviewRecoveryIntent(ctx), previous = currentReviewRecovery(ctx);
    const id = `jev_${storedId}`;
    addMessage(ctx.conversationId, "assistant", "", { runId: ctx.runId, toolCalls: JSON.stringify([{ id, type: "function", function: { name: "review_answer", arguments: "{}" } }]) });
    ctx.emit({ type: "stage", id, label: "Reviewing the answer with Jev", icon: "chart", state: "active", taskPhase: "review" });
    try {
      const reviewStarted = performance.now();
      const review = await reviewAnswer(ctx.conversationId, ctx.runId, content, ctx.signal,
        previous ? { previousCandidate: previous.candidate, previousCandidateId: previous.candidateId } : undefined);
      ctx.signal?.throwIfAborted();
      if (getRun(ctx.runId)?.cancel_requested) throw new DOMException("The run was stopped during review.", "AbortError");
      addTime(ledger.speed, "reviewMs", reviewStarted);
      // The step says what the run's badge says: ✓ only when Jev supported the answer, a neutral "?" when it could not verify
      // it (not a warning: an abstention is no concern), "!" when it found a problem or did not run. Its line is the review's
      // reason, which for an abstention leaning toward a problem says where it leans (reviewReason), as the banner does.
      const route = reviewRoute(review), reviewState = route === "supported" ? "done" : route === "not_verified" ? "unverified" : "warning", reason = reviewReason(review);
      const superseded = reviewRecoveryIntent(ctx) !== intent || hasQueuedMessages(ctx.runId);
      const advisoryOnly = verifiedWork && review.status === "uncertain";
      const recovery = superseded || advisoryOnly ? undefined : decideReviewRecovery(ctx, review);
      const mayContinue = !verdict.stagnating && round.round + 1 < ctx.maxRounds && !ctx.summaryTimeReached();
      if (recovery && recovery.action !== "needs_review" && !mayContinue) {
        recovery.action = "needs_review";
        recovery.reason = "A specific review finding remains, but this attempt cannot continue within its existing progress, request or time allowance.";
      }
      // The model sees the outcome and the decisions, not the full receipt; the complete review stays in the judgments table for the receipt.
      addMessage(ctx.conversationId, "tool", JSON.stringify({ status: review.status, detail: review.detail, coverage: review.coverage,
        decisions: Object.fromEntries(Object.entries(reviewAnswers(review)).map(([key, answer]) => [key, answer.decision])),
        ...(recovery ? { recovery } : {}), ...(superseded ? { superseded_by_user_message: true } : {}) }),
      { runId: ctx.runId, toolCallId: id, name: "review_answer", detail: reason, state: reviewState });
      ctx.emit({ type: "stage", id, label: "Reviewing the answer with Jev", detail: reason, icon: "chart", state: reviewState });
      if (superseded) {
        if (mayContinue) return "continue";
        verdict.status = "needs_review";
        verdict.finalReason = "The user changed the request while review was running. The earlier review does not decide the new request; queued work remains available.";
        return "break";
      }
      if (recovery) {
        if (recovery.action === "needs_review") {
          verdict.status = "needs_review"; verdict.finalReason = recovery.reason;
          return "break";
        }
        activateReviewRecovery(ctx, recovery, content, storedId);
        deps.counters.semanticRepairs += 1;
        verdict.repairNote = reviewRecoveryInstruction(recovery);
        appendRuntimeNote(storedId, verdict.repairNote);
        round.markCorrected(`${recovery.reason} The original answer is retained; a complete revised answer is requested.`, { source: "jev", action: recovery.action });
        ctx.emit({ type: "stage", id: `review_recovery_${storedId}`, label: recovery.action === "gather_evidence" ? "Missing evidence identified" : "Review recovery requested", icon: "chart", state: "warning", detail: recovery.reason });
        return "continue";
      }
      // A consultant delivers findings, including defects for the owner to repair.
      // An uncertain advisory about those delivered findings does not mean that
      // the consultation failed to return. Keep the raw judgment and warning;
      // concrete recovery above and confirmed concerns still prevent completion.
      // The owner's current-source review and acceptance gates remain separate.
      const findingsDelivered = executionRole() === "consultation" && review.status === "uncertain"
        && reviewAnswers(review).addresses_request?.decision === "provides_outcome";
      if (route === "needs_review" && !findingsDelivered) {
        if (advisoryOnly) {
          ctx.emit({ type: "stage", id: `jev_advisory_${storedId}`, label: "Jev could not confirm the answer", icon: "chart", state: "warning",
            detail: `${reason} The verified result stands; this is a warning for the reader.` });
        } else { verdict.status = "needs_review"; verdict.finalReason = reason; }
      }
    } catch (error) {
      addMessage(ctx.conversationId, "tool", JSON.stringify({ error: String(error), cancelled: true }), { runId: ctx.runId, toolCallId: id, name: "review_answer", detail: String(error), state: "stopped" });
      throw error;
    }
  }
  return undefined;
}

/** Continue reruns the saved checks under the same tool approvals. The actual latest result is appended to history before asking the model to repair it. */
export async function runResumeVerification(deps: VerificationDeps): Promise<void> {
  const { ctx, speaker } = deps;
  if (!requiresArtifactVerification(speaker.bot)) return;
  await dispatchVerification(deps, `resume_verify_${ctx.runId ?? Date.now()}`, { label: "Checking the unfinished task", verificationIntent: "resume" });
  ctx.signal?.throwIfAborted();
}
