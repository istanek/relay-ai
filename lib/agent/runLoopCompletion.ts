import { createHash } from "node:crypto";
import { addMessage, appendRuntimeNote, listMessages, getAgentState, getRun, guardFired, nextRequestIndex, saveJevSkip, saveVerification } from "../storage/db";
import { codingReviewState } from "../team/codingOrchestration";
import { codingTask } from "../team/codingOrchestrationState";
import { artifactPaths, comparisonReceipt, completionFailures, hasVerifiableArtifacts, sourceComparisonJob,
  verificationWithSourcesIsCurrent } from "../review/artifactVerification";
import { readWorkspaceFile } from "../tools/workspace";
import { originalInputs } from "../review/sourceReadEvidence";
import { compareSources } from "../review/sourceComparison";
import { hybridTarget } from "../team/hybridAgents";
import { runReasoning } from "../models/modelReasoning";
import { completeText, readConfig, resolveEndpoint } from "../models/provider";
import { withTaskUsagePhase } from "../team/taskUsageContext";
import { claimsSceneSuccess, completionFailure } from "../harness/sceneRequirements";
import { prepareVerificationPlan, sceneChecks, verificationForModel, verificationInputsDigest } from "../review/verification";
import { invalidCheckerReason } from "../review/verificationFailure";
import type { ReviewCorrection, ReviewRevision } from "./answerRevision";
import { isPendingHandoffReply } from "../team/handoffContinuation";
import { harnessSettings, jevEnabled } from "../storage/harnessSettings";
import { reviewAnswer } from "../review/typesafe";
import { delegatorsRemainingMs } from "./runs";
import { reviewAnswers, reviewReason, reviewRoute } from "../review/reviewPresentation";
import { codingReviewApplicability, scheduledTaskApplicability, screenReviewApplicability } from "../review/reviewApplicability";
import { hasGoogleSources } from "../integrations/googleWorkspacePolicy";
import { dispatchToolCall, recordRunCall, type RecordedToolOutcome } from "./runLoopDispatch";
import { log } from "../platform/log";
import { addTime } from "./runTelemetry";
import { activateReviewRecovery, currentReviewRecovery, decideReviewRecovery, reviewRecoveryInstruction, reviewRecoveryIntent } from "../review/reviewRecovery";
import { hasQueuedMessages } from "./steering";
import { CODING_WORKER_BATCH_TURNS, executionPolicy, executionRole, requiresArtifactVerification, specialistOutputs } from "../team/workerPolicy";
import { artifactPathKey, writtenByRun } from "../review/artifactRegistry";
import { quiesceRunResources } from "./runResources";
import { finalReviewEvidence } from "../review/finalReviewEvidence";
import { operationsForRun } from "../tools/toolOperations";
import { markGuardMoment, type ModelCall } from "../models/sentRequest";
import { usableRequests } from "../team/taskCoordinator";
import { memoryObligation } from "../memory/memoryRecall";
import { pendingInstructionEdit } from "../team/botBuilding";
import { availableTools } from "../tools/tools";
import { contradictsDelivery, evaluateCompletion, type CompletionSnapshot } from "../harness/completion";
import { BATCH_REPEATED_FAILURE_LIMIT, failedChecks, failureStreak, type VerificationOutcome } from "../harness/codingDeadEnd";
import { closeRun, endRun, reviewDeadline, roomForAnotherRound, roundAndTimeLeft, type HandoffGuard, type LoopVerdict, type RecoveryCounters,
  type RunContext, type RunLedger, type Speaker } from "./runLoopState";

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
  recordedOnly?: boolean;
  /** The model call the answer is the response of, which is how its request is found for a recorded moment. */
  call?: ModelCall };
const inspectedVerifications = new WeakMap<RunContext, Set<string>>();
/** What each explicit verify_task of a worker's batch found, oldest first (closeVerifiedWorkerBatch). */
const batchOutcomes = new WeakMap<RunContext, VerificationOutcome[]>();

/** Cooperatively return control after a bounded implementation slice. This does
 * not stop the parent or spend a fresh task allowance, and never grants success.
 * The normal recorded-evidence gates decide the handback status; the parent then
 * reviews actual files/results before continuing. Check only between complete
 * rounds, so no tool is interrupted to enforce the scheduling boundary. */
export function checkpointCodingWorker(ctx: RunContext, verdict: LoopVerdict, turns: number): void {
  if (executionRole() !== "implementation" || !ctx.runId || turns < CODING_WORKER_BATCH_TURNS
    || verdict.finalReason || ctx.signal?.aborted || hasQueuedMessages(ctx.runId)) return;
  closeRun(verdict, "worker_handback", `Worker checkpoint: this implementation batch is returning control to the parent after ${turns} turns. Give a concise handback of changed paths, actual check results, remaining work and the next concrete repair. Do not claim unperformed verification or whole-task completion. The parent will inspect this partial result and schedule continuation within the same task; no user Continue is required.`);
  guardFired(ctx.runId, "worker-scheduling-checkpoint", { turns });
}

type VerificationDeps = Pick<CompletionDeps, "ctx" | "speaker" | "ledger" | "verdict">;
async function dispatchVerification(deps: VerificationDeps, kind: "verify" | "inspect_verify" | "resume_verify", key: string,
  options: { verificationIntent?: "resume" } = {}) {
  const { ctx, ledger } = deps;
  ctx.signal?.throwIfAborted();
  const call = recordRunCall(ctx, deps.speaker, kind, "verify_task", key);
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
    || usableRequests(ctx.runId) < 1;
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
  await dispatchVerification({ ...deps, ctx: { ...ctx, signal } }, "inspect_verify", batchId);
  ctx.signal?.throwIfAborted();
}

/** Explicit passing verification (or coverage-only gap, which only the owner can fix)
 * is the batch's handback boundary. When checks fail, the worker keeps its tools to fix
 * in-batch defects and re-verify (audit D2), or answers in prose to hand out-of-batch or
 * wrong-check failures back to the parent. An answer given at once runs nothing again: the
 * saved result carries the digest of its inputs, and they have not changed (verificationInputs).
 * The same failure BATCH_REPEATED_FAILURE_LIMIT times in a row also ends the batch: the repair
 * changed nothing about what fails, and trying further is the parent's decision. Without that
 * bound a worker whose check kept failing ran verify_task 64 times in one batch, until the
 * scheduling slice ended it (review 2026-11-24). */
export async function closeVerifiedWorkerBatch(deps: VerificationDeps, outcome: RecordedToolOutcome | undefined, signal = deps.ctx.signal): Promise<void> {
  const { ctx, verdict } = deps;
  if (executionRole() !== "implementation" || !ctx.runId || !outcome || outcome.state === "stopped"
    || verdict.finalReason || signal?.aborted || hasQueuedMessages(ctx.runId)) return;
  const saved = getAgentState(ctx.conversationId).verification;
  const version = saved && verificationForModel(saved).evidenceVersion;
  if (!saved || saved.cancelled || !version || outcome.result.evidenceVersion !== version
    || outcome.result.passed !== saved.passed || !Array.isArray(outcome.result.results)
    || !outcome.result.results.length || saved.checkedAt < (getRun(ctx.runId)?.started ?? Infinity)) return;
  const outcomes = [...(batchOutcomes.get(ctx) ?? []),
    { contractHash: saved.contractHash ?? "", passed: saved.passed, failedChecks: failedChecks(saved.results) }];
  batchOutcomes.set(ctx, outcomes);
  const coverageGapOnly = saved.checksPassed === true && saved.acceptanceCoverage?.complete === false;
  const failed = !saved.passed && !coverageGapOnly;
  if (failed && failureStreak(outcomes) < BATCH_REPEATED_FAILURE_LIMIT) return;
  const current = !saved.passed || await verificationWithSourcesIsCurrent(ctx.conversationId, ctx.root, signal);
  ctx.signal?.throwIfAborted();
  if (!current || signal?.aborted || hasQueuedMessages(ctx.runId)) return;
  const reason = saved.passed
    ? "Worker handback: explicit verify_task passed on the current files. Return changed paths and recorded results to the parent now. "
      + "The parent owns source review, independent verification and whole-task completion."
    : failed
      ? "Worker handback: verify_task failed the same checks again, so this batch ends here. Return changed paths, the actual failures "
        + "and what you tried to the parent now. The parent assigns the next repair or corrects a check that is wrong."
      : "Worker handback: all active checks passed, and only owner-managed contract coverage remains incomplete. "
        + "Return changed paths, recorded results and the uncovered requirements to the parent now. Only the owner may add checks.";
  closeRun(verdict, "worker_handback", reason);
  guardFired(ctx.runId, "worker-verification-boundary", { receipt: outcome.messageId, passed: saved.passed,
    ...(failed ? { sameFailureInARow: failureStreak(outcomes) } : {}) });
}

/**
 * The inputs as they are now, and whether this run's saved verification failed on exactly these (`currentFailure`):
 * then running the checks again would only repeat the failure. One comparison answers that, of the digest each
 * verification is saved with (verificationInputsDigest). It can keep a failed check from being repeated and never
 * grants acceptance.
 */
async function verificationInputs(ctx: RunContext, signal = ctx.signal) {
  try {
    const plan = prepareVerificationPlan(ctx.conversationId, ctx.root, ctx.runId);
    const fingerprint = await verificationInputsDigest(plan, ctx.conversationId, ctx.root, ctx.runId, signal);
    const verification = getAgentState(ctx.conversationId).verification;
    const started = ctx.runId ? getRun(ctx.runId)?.started : undefined;
    const currentFailure = Boolean(verification && !verification.passed && started !== undefined && verification.checkedAt >= started
      && verification.inputs === fingerprint);
    return { fingerprint, currentFailure };
  } catch { signal?.throwIfAborted(); return { fingerprint: "unreadable-inputs", currentFailure: false }; }
}

const unresolvedOperation = (runId?: string) => Boolean(runId)
  && operationsForRun(runId!).some(operation => ["executing", "outcome_unknown", "remote_outcome_unknown"].includes(operation.state));

/** A passing verification is about the current artifacts. An interrupted write can still require the user's review. */
export function pendingActionMessage(operations: ReturnType<typeof operationsForRun>, fallback: string) {
  const unknown = operations.filter(item => item.state === "remote_outcome_unknown");
  if (!unknown.length || operations.some(item => item.state === "executing" || item.state === "outcome_unknown")) return fallback;
  const last = unknown.at(-1)!;
  const probe = last.detail.match(/^relay\.(?:unreal\.(?:preview|preflight)|blender\.(?:inspect|measure))(?: \(connection failed\))?/);
  const title = probe?.[0] ?? last.tool;
  const when = new Date(last.started).toISOString().slice(11, 19);
  return fallback + " " + title + " at " + when + " UTC has no confirmed external result. "
    + "The check count describes current outputs. Inspect the external state in Run details before repeating any action.";
}

/** How long the run's own processes get to settle before a check: at most 20 s, and never into the closing reserve. */
const settleBudgetMs = (ctx: RunContext) => Math.min(20_000, Math.max(1, (ctx.remainingMs?.() ?? Infinity) - ctx.summaryReserveMs));

/** Assigned files this specialist run has not written yet. An older file it never touched is not its work. */
const missingSpecialistOutputs = (runId?: string) => {
  const written = new Set(writtenByRun(runId, specialistOutputs()));
  return specialistOutputs().filter(path => !written.has(path));
};

async function unverifiedSceneClaim(ctx: RunContext, content: string) {
  if (!ctx.runId || !claimsSceneSuccess(content)) return false;
  const state = getAgentState(ctx.conversationId);
  const checks = await sceneChecks(listMessages(ctx.conversationId), state.contract, ctx.runId, ctx.root, ctx.signal);
  return checks.some(c => !c.passed);
}

/** One snapshot of the recorded evidence, for lib/harness/completion.ts. Settles owned processes first. */
async function completionSnapshot(deps: CompletionDeps, round: FinalAnswerRound): Promise<CompletionSnapshot> {
  const { ctx, speaker } = deps;
  const artifactDuty = requiresArtifactVerification(speaker.bot);
  const memory = executionRole() === "owner"
    ? memoryObligation(ctx.conversationId, ctx.runId, ctx.root, speaker.bot.id, round.content) : undefined;
  // A background process can change verified bytes while shutting down: settle owned work before judging freshness.
  const cleanup = artifactDuty && ctx.runId ? await quiesceRunResources(ctx.runId, new Error("Settle owned resources before final verification."),
    settleBudgetMs(ctx)) : { settled: true };
  ctx.signal?.throwIfAborted();
  const state = getAgentState(ctx.conversationId), saved = state.verification;
  let fresh = saved ? await verificationWithSourcesIsCurrent(ctx.conversationId, ctx.root, ctx.signal) : false;
  if (fresh && ctx.runId && saved?.results.some(r => r.checkId?.startsWith("scene-"))) {
    const current = await sceneChecks(listMessages(ctx.conversationId), state.contract, ctx.runId, ctx.root, ctx.signal);
    fresh = current.length > 0 && current.every(c => c.passed && saved.results.some(r =>
      r.checkId === c.checkId && JSON.stringify(r.evidence) === JSON.stringify(c.evidence)));
  }
  const inputs = saved && !fresh ? await verificationInputs(ctx) : { currentFailure: false };
  const codingGap = artifactDuty && ctx.runId ? codingReviewState(ctx.runId) ?? (fresh ? codingReviewState(ctx.runId, true, true) : null) : null;
  const reviews = ctx.runId && executionPolicy().mayDelegate ? finalReviewEvidence(ctx.runId).reviews.filter(review => review.status !== "current") : [];
  const name = (id: string) => ctx.roster.find(bot => bot.id === id)?.name ?? id;
  return {
    role: executionRole(),
    artifactDuty,
    pendingInstructionEdit: executionRole() === "owner" && availableTools(speaker.bot, ctx.conversationId)
      .some(tool => tool.function.name === "read_bot_instructions")
      ? pendingInstructionEdit(ctx.conversationId, ctx.runId, speaker.bot, ctx.roster) : undefined,
    memory: memory === "search" && !availableTools(speaker.bot, ctx.conversationId).some(tool => tool.function.name === "session_search")
      ? undefined : memory,
    verificationRequired: Boolean(state.contract) || hasVerifiableArtifacts(ctx.conversationId, ctx.runId),
    verification: saved ? {
      fresh, passed: saved.passed,
      ...(invalidCheckerReason(saved) ? { checkerProblem: invalidCheckerReason(saved)! } : {}),
      failures: saved.results.filter(result => !result.passed).map(completionFailure),
      ...(saved.acceptanceCoverage ? { requirements: saved.acceptanceCoverage } : {}),
    } : null,
    inputsUnchangedSinceVerification: inputs.currentFailure,
    codingReview: codingGap ? { reason: codingGap.reason, phase: codingGap.phase } : null,
    pendingReviews: reviews.map(review => ({ reviewer: name(review.reviewer), reason: review.reason,
      ...(review.status === "stale" && review.runId ? { after: review.runId } : {}) })),
    missingOutputs: missingSpecialistOutputs(ctx.runId),
    candidateAnswer: round.content,
    ...await completionFailures(ctx.conversationId, ctx.runId, ctx.root, Boolean(state.contract), fresh && saved ? saved : undefined, ctx.signal),
    outputs: artifactPaths(ctx.conversationId, ctx.runId),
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
function handleBlocked(deps: CompletionDeps, round: FinalAnswerRound, decision: { reason: string; actions: string[]; state: string },
  rejectUndelivered: boolean): "continue" | "break" {
  const { ctx, verdict } = deps;
  const seen = blockedAnswers.get(ctx) ?? new Map<string, number>();
  const fingerprint = createHash("sha256").update(decision.state).digest("hex");
  const count = seen.get(fingerprint) ?? 0;
  const room = !verdict.stagnating && roomForAnotherRound(ctx, round.round, usableRequests(ctx.runId));
  if (room && count < SAME_BLOCK_LIMIT) {
    round.markCorrected(decision.reason);
    seen.set(fingerprint, count + 1); blockedAnswers.set(ctx, seen);
    appendRuntimeNote(round.storedId, `TASK NOT FINISHED. ${decision.reason}\nWhat you can do:\n${decision.actions.map(action => `- ${action}`).join("\n")}`);
    ctx.emit({ type: "stage", id: `completion_blocked_${round.storedId}`, label: "Task not finished yet", icon: "chart", state: "warning", detail: decision.reason });
    guardFired(ctx.runId, "completion-blocked", { repeat: count + 1 });
    // The request the held answer came from is marked for a recorded moment (lib/review/recordedMoments.ts). It is
    // found by the answer's call, so an answer whose request is not held marks nothing.
    markGuardMoment(ctx.runId, { conversationId: ctx.conversationId, botId: deps.speaker.bot.id, endpoint: deps.speaker.endpoint.id,
      model: deps.speaker.model, guard: "completion-blocked", variant: "" }, round.call);
    return "continue";
  }
  guardFired(ctx.runId, "completion-stopped", { repeat: count });
  return stopUnfinished(deps, round,
    `${decision.reason} The task is unfinished: ${room ? "the same state was reported again without changes" : "no time or requests are left to continue"}.`,
    rejectUndelivered);
}

function stopUnfinished(deps: CompletionDeps, round: FinalAnswerRound, reason: string, reject: boolean): "break" {
  const { ctx, verdict } = deps;
  if (reject) round.retractCandidate(reason);
  else round.markCorrected(reason);
  endRun(verdict, "needs_review", round.recordedOnly && verdict.finalReason ? `${verdict.finalReason} ${reason}` : reason);
  ctx.emit({ type: "error", message: verdict.finalReason });
  return "break";
}

/** An approved transfer followed by the recipient repeating "shall I take over?" is a stale reply, not an answer. */
function staleHandoffReply(deps: CompletionDeps, round: FinalAnswerRound): "continue" | "break" | undefined {
  const { ctx, speaker, guard, verdict } = deps;
  if (!(guard.pendingReply && guard.approved && isPendingHandoffReply(round.content, guard.approved))) return undefined;
  round.retractCandidate("Replaced: the transfer was already approved and this reply repeated it.");
  if (!round.recordedOnly && guard.repairs < 1 && roundAndTimeLeft(ctx, round.round)) {
    guard.repairs++; guard.repair = true; deps.identity();
    guardFired(ctx.runId, "handoff-repair", { bot: speaker.bot.id });
    ctx.emit({ type: "stage", id: `handoff_continue_${round.storedId}`, label: `Continuing with ${speaker.bot.name}`, icon: "list", state: "done",
      detail: "The transfer is already approved. Correcting the recipient's pending-transfer reply once." });
    return "continue";
  }
  endRun(verdict, "needs_review", `The transfer to ${speaker.bot.name} was approved, but the recipient did not continue the task and repeated an outdated transfer acknowledgement. The task is unfinished; no further transfer approval is pending.`);
  ctx.emit({ type: "error", message: verdict.finalReason });
  return "break";
}

/** A closing summary can be promoted only on positive recorded evidence of delivered work. */
async function stopUnverifiedClosing({ ctx, speaker, verdict }: CompletionDeps, round: FinalAnswerRound) {
  const recorded = getAgentState(ctx.conversationId).verification;
  if (requiresArtifactVerification(speaker.bot) && recorded?.artifacts?.length && recorded.results.length) return false;
  const failures = await completionFailures(ctx.conversationId, ctx.runId, ctx.root, false, undefined, ctx.signal);
  if (contradictsDelivery(failures, round.content) || await unverifiedSceneClaim(ctx, round.content)) {
    round.retractCandidate(verdict.finalReason || "Delivery remains unverified.");
  }
  verdict.status = verdict.closingStatus;
  return true;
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
  const { ctx, verdict } = deps;
  if (!round.content.trim()) throw new Error("The model returned no answer.");
  ctx.signal?.throwIfAborted();
  if (round.recordedOnly && hasQueuedMessages(ctx.runId)) {
    endRun(verdict, "needs_review", "The user added work before the closing answer. Queued work remains available; this summary does not complete the new request.");
    return "break";
  }
  const handoff = staleHandoffReply(deps, round);
  if (handoff) return handoff;

  if (round.recordedOnly && await stopUnverifiedClosing(deps, round)) return "break";

  const initial = await completionSnapshot(deps, round);
  let evidence = initial;
  let decision = evaluateCompletion(initial);
  if (decision.outcome === "verify") {
    const before = getAgentState(ctx.conversationId).verification?.checkedAt;
    const checked = await dispatchVerification(deps, "verify", round.storedId);
    ctx.signal?.throwIfAborted();
    const snapshot = await completionSnapshot(deps, round);
    evidence = snapshot;
    // It just ran on exactly these inputs, so its result stands: running it again would only repeat it.
    // (A failed run is never "fresh", and a result whose inputs could not be read is saved without their digest.)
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
  if (decision.outcome === "compare") {
    const result = await independentComparison(deps, round, decision.paths);
    if (result) return result;
    evidence = await completionSnapshot(deps, round);
    decision = evaluateCompletion(evidence);
  }
  const unverified = await unverifiedSceneClaim(ctx, round.content);
  const reject = contradictsDelivery(evidence, round.content) || unverified;
  if (unverified && decision.outcome === "completed") {
    return stopUnfinished(deps, round, "Scene behavior remains unverified. Inspect the active scene before claiming success.", true);
  }
  if (decision.outcome === "stop") {
    const reason = evidence.unresolvedOperation && ctx.runId
      ? pendingActionMessage(operationsForRun(ctx.runId), decision.reason) : decision.reason;
    return stopUnfinished(deps, round, reason, reject);
  }
  if (decision.outcome === "blocked") {
    const first = !blockedAnswers.has(ctx);
    const next = handleBlocked(deps, round, decision, reject);
    // A prose-only claim on an explicit save can otherwise repeat until the
    // repair budget expires. Never force another action after a tool refusal.
    if (first && next === "continue" && initial.memory === "save" && !deps.ledger.toolCount && !hasQueuedMessages(ctx.runId)
      && /\b(?:sav(?:e|ed|ing)|stor(?:e|ed|ing)|remember(?:ed)?|updated)\b/i.test(round.content)
      && !/\b(?:cannot|unable|refuse|denied|sensitive|secret|password|credential|private key)\b/i.test(round.content)) {
      verdict.repairTool = "memory";
    }
    // Ask for one action after discovery or a complete read. Normal tool policies still apply.
    if (initial.role === "owner" && next === "continue" && !initial.unresolvedOperation
      && !round.recordedOnly && !hasQueuedMessages(ctx.runId)) {
      if (initial.resumeRead) verdict.repairTool = "read_file";
      else if (initial.pendingCreation) verdict.repairTool = "write_file";
      else if (initial.pendingInstructionEdit) verdict.repairTool = initial.pendingInstructionEdit.read ? "update_bot" : "read_bot_instructions";
    }
    return next;
  }
  if (decision.outcome !== "completed") return stopUnfinished(deps, round, "Verification is still pending.", true);
  if (decision.notes.length) {
    ctx.emit({ type: "stage", id: `completion_notes_${round.storedId}`, label: "About the checks", icon: "chart", state: "warning", detail: decision.notes.join(" ") });
  }
  if (decision.unverified) {
    ctx.emit({ type: "stage", id: `completion_unverified_${round.storedId}`, label: "Result not verified", icon: "chart", state: "unverified",
      detail: decision.unverified });
  }
  if (decision.untested) {
    ctx.emit({ type: "stage", id: `completion_untested_${round.storedId}`, label: "Result not tested", icon: "chart", state: "unverified",
      detail: decision.untested });
  }
  const reviewed = await reviewAnswerWithJev(deps, round);
  if (reviewed) return reviewed;
  // Said under the answer itself, where it is read: the steps are folded. After the review, which may ask for another answer.
  if (decision.untested) round.markCorrected(decision.untested);
  if (round.recordedOnly) {
    ctx.signal?.throwIfAborted();
    if (hasQueuedMessages(ctx.runId)) {
      endRun(verdict, "needs_review", "The user added work during completion checks. Queued work remains available.");
    } else if (unresolvedOperation(ctx.runId)) {
      endRun(verdict, "needs_review", "An operation still has an unresolved outcome. The closing summary does not confirm that action succeeded.");
    }
  }
  return "break";
}

/** A source check is mandatory for self-authored comparisons. No calls on the recorded-only closing path. */
async function independentComparison(deps: CompletionDeps, round: FinalAnswerRound, paths: string[]) {
  const { ctx, speaker } = deps;
  const { conversationId, runId, root } = ctx;
  const saved = getAgentState(conversationId).verification;
  const unavailable = "An independent check could not establish the requested result from the original inputs.";
  if (!runId || !saved?.passed || hasQueuedMessages(runId)) return stopUnfinished(deps, round, unavailable, true);
  const remaining = Math.min(ctx.remainingMs?.() ?? Infinity, delegatorsRemainingMs(runId));
  const budget = Math.min(60_000, Math.floor(remaining - Math.max(3000, ctx.summaryReserveMs)));
  if (budget < 500) return stopUnfinished(deps, round, unavailable, true);
  const timeout = AbortSignal.timeout(budget);
  const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
  const job = sourceComparisonJob(conversationId, runId, root, paths, saved);
  const input = await originalInputs(job, signal).catch(() => undefined);
  ctx.signal?.throwIfAborted();
  const delivered = new Map<string, string>();
  for (const path of paths) {
    const file = saved.artifacts?.find(item => artifactPathKey(item.path) === artifactPathKey(path));
    if (file) delivered.set(path, file.sha256);
  }
  if (!input || delivered.size !== paths.length) return stopUnfinished(deps, round, unavailable, true);
  let reviewer = "";
  const outcome = await compareSources(ctx, input, delivered, async (system, payload, stop) => {
    if (usableRequests(runId) < 1) throw new Error("No request left for a source comparison.");
    const settings = harnessSettings().hybridAgents;
    const target = settings.enabled && settings.review && !hasGoogleSources(conversationId)
      ? hybridTarget(settings, resolveEndpoint(speaker.endpoint.id), readConfig().endpoints) : undefined;
    const { endpoint, model } = target ?? speaker;
    if (target && !reviewer) {
      reviewer = [endpoint.label, model].join(" · ");
      ctx.emit({ type: "stage", id: "source_check_" + round.storedId, label: "Independent source check",
        icon: "chart", state: "active", detail: reviewer,
        participant: { role: "reviewer", name: speaker.bot.name, model, connection: endpoint.label } });
    }
    const reasoning = { enableThinking: ctx.settings.enableThinking,
      ...runReasoning(endpoint, model, ctx.modelReasoning ?? [], target ? "delegated" : "own") };
    return withTaskUsagePhase("source_verification", () =>
      completeText(endpoint, model, system, payload, stop, Math.min(4096, ctx.settings.maxTokens), { reasoning }));
  }, signal, path => readWorkspaceFile(path, root).content);
  ctx.signal?.throwIfAborted();
  const matched = outcome === "agreed" || outcome === "equivalent";
  if (reviewer) ctx.emit({ type: "stage", id: "source_check_" + round.storedId, label: "Independent source check",
    icon: "chart", state: matched ? "done" : "warning", detail: reviewer + " · " + outcome });
  if (outcome === "unavailable" || signal.aborted || hasQueuedMessages(runId)) return stopUnfinished(deps, round, unavailable, true);
  if (outcome === "disagreed") {
    return handleBlocked(deps, round, {
      state: "source-comparison-mismatch",
      reason: "An independent reconstruction from the original inputs disagrees with the delivered text. The discrepancy needs review.",
      actions: ["Recheck the original instructions, inputs and output formatting. Correct only confirmed errors and verify the files again.",
        "If the discrepancy cannot be resolved, report the uncertainty. Do not change the inputs or weaken the checks."],
    }, true);
  }
  if (!await verificationWithSourcesIsCurrent(conversationId, root, ctx.signal)
    || getAgentState(conversationId).verification?.checkedAt !== saved.checkedAt) {
    return stopUnfinished(deps, round, "Files or verification changed during independent comparison.", true);
  }
  if (outcome === "equivalent") guardFired(runId, "source-layout-equivalent");
  saveVerification(conversationId, { ...saved, sourceComparison: comparisonReceipt(runId, job.requests, paths, saved) });
}

/** Optional Jev review of the answer. Advisory, except that a specific, fixable finding asks for one repair. */
async function reviewAnswerWithJev(deps: CompletionDeps, round: FinalAnswerRound): Promise<"continue" | "break" | undefined> {
  const { ctx, verdict, ledger, speaker } = deps;
  const { content, storedId } = round;
  const previousCandidate = currentReviewRecovery(ctx);
  if (previousCandidate && previousCandidate.candidateId !== storedId && previousCandidate.decision.action !== "needs_review") {
    ctx.signal?.throwIfAborted();
    round.markRevision?.({ source: "jev", action: previousCandidate.decision.action, previousMessageId: previousCandidate.candidateId });
  }
  const reviewable = jevEnabled("review") && ctx.runId && !codingReviewApplicability(ctx.runId) && !hasGoogleSources(ctx.conversationId);
  // An answer Jev cannot judge by its text: one that rests on pixels, or the notice of a task the user confirmed.
  const screenOnly = reviewable && ctx.runId ? screenReviewApplicability(ctx.runId) ?? scheduledTaskApplicability(ctx.runId) : undefined;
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
      endRun(verdict, "needs_review", "The closing answer still requires answer review. No new review was run after the repetition guard; earlier findings and judgments remain recorded.");
      return "break";
    }
    const intent = reviewRecoveryIntent(ctx), previous = currentReviewRecovery(ctx);
    const { id } = recordRunCall(ctx, speaker, "jev", "review_answer", storedId);
    ctx.emit({ type: "stage", id, label: "Reviewing the answer with Jev", icon: "chart", state: "active", taskPhase: "review" });
    try {
      const reviewStarted = performance.now();
      const review = await reviewAnswer(ctx.conversationId, ctx.runId, content, ctx.signal,
        previous ? { previousCandidate: previous.candidate, previousCandidateId: previous.candidateId } : undefined,
        reviewDeadline(ctx, ctx.runId ? delegatorsRemainingMs(ctx.runId) : Infinity));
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
      const mayContinue = !verdict.stagnating && roundAndTimeLeft(ctx, round.round);
      if (recovery && recovery.action !== "needs_review" && !mayContinue) {
        recovery.action = "needs_review";
        recovery.reason = "A specific review finding remains, but this attempt cannot continue within its existing progress, request or time allowance.";
      }
      // A consultant delivers findings, including defects for the owner to repair.
      // An uncertain advisory about those delivered findings does not mean that
      // the consultation failed to return. Keep the raw judgment and warning;
      // concrete recovery above and confirmed concerns still prevent completion.
      // The owner's current-source review and acceptance gates remain separate.
      const findingsDelivered = executionRole() === "consultation" && review.status === "uncertain"
        && reviewAnswers(review).addresses_request?.decision === "provides_outcome";
      const holds = route === "needs_review" && !findingsDelivered;
      // On verified work a review that would hold the answer back is a warning, and the review step says so itself: one
      // line, recorded and streamed alike, so Run details shows what the chat showed.
      const detail = holds && advisoryOnly && !superseded ? `${reason} The verified result stands; this is a warning for the reader.` : reason;
      // The model sees the outcome and the decisions, not the full receipt; the complete review stays in the judgments table for the receipt.
      addMessage(ctx.conversationId, "tool", JSON.stringify({ status: review.status, detail: review.detail, coverage: review.coverage,
        decisions: Object.fromEntries(Object.entries(reviewAnswers(review)).map(([key, answer]) => [key, answer.decision])),
        ...(recovery ? { recovery } : {}), ...(superseded ? { superseded_by_user_message: true } : {}) }),
      { runId: ctx.runId, toolCallId: id, name: "review_answer", detail, state: reviewState });
      ctx.emit({ type: "stage", id, label: "Reviewing the answer with Jev", detail, icon: "chart", state: reviewState });
      if (superseded) {
        if (mayContinue) return "continue";
        endRun(verdict, "needs_review", "The user changed the request while review was running. The earlier review does not decide the new request; queued work remains available.");
        return "break";
      }
      if (recovery) {
        if (recovery.action === "needs_review") {
          endRun(verdict, "needs_review", recovery.reason);
          return "break";
        }
        activateReviewRecovery(ctx, recovery, content, storedId);
        deps.counters.semanticRepairs += 1;
        // Told by the next request's note (tellInNote in lib/agent/llm.ts), which writes it on the row the model reads, keeps
        // to the room the window has and tells it again after a compaction. Until 2026-12-17 it was also written on the
        // withdrawn answer here, so the model read the whole instruction twice.
        verdict.repairNote = reviewRecoveryInstruction(recovery);
        round.markCorrected(`${recovery.reason} The original answer is retained; a complete revised answer is requested.`, { source: "jev", action: recovery.action });
        ctx.emit({ type: "stage", id: `review_recovery_${storedId}`, label: recovery.action === "gather_evidence" ? "Missing evidence identified" : "Review recovery requested", icon: "chart", state: "warning", detail: recovery.reason });
        return "continue";
      }
      if (holds && !advisoryOnly) endRun(verdict, "needs_review", reason);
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
  await dispatchVerification(deps, "resume_verify", `${ctx.runId ?? Date.now()}`, { verificationIntent: "resume" });
  ctx.signal?.throwIfAborted();
}
