import { createHash } from "node:crypto";
import { addMessage, appendRuntimeNote, getAgentState, getRun, listMessages, nextRequestIndex, saveJevSkip } from "./db";
import { codingReviewState, type CodingReviewState } from "./codingOrchestration";
import { codingTask } from "./codingOrchestrationState";
import { artifactManifest, hasVerifiableArtifacts, verificationWithSourcesIsCurrent } from "./artifactVerification";
import { prepareVerificationPlan, verificationForModel } from "./verification";
import { projectCheckInputsCurrent } from "./projectChecks";
import { sourceReadEvidence } from "./sourceReadEvidence";
import { acceptanceCommandSyntax } from "./acceptanceCommandSyntax";
import { requiresContractCoverage, VERIFICATION_EXTENSION_GUIDANCE } from "./contractCoverage";
import { invalidCheckerReason } from "./verificationFailure";
import type { Verification } from "./types";
import type { ReviewCorrection, ReviewRevision } from "./answerRevision";
import { isPendingHandoffReply } from "./handoffContinuation";
import { jevEnabled } from "./harnessSettings";
import { reviewAnswer } from "./typesafe";
import { reviewAnswers, reviewReason, reviewRoute } from "./reviewPresentation";
import { codingReviewApplicability, screenReviewApplicability } from "./reviewApplicability";
import { hasGoogleSources } from "./googleWorkspacePolicy";
import { dispatchToolCall, type RecordedToolOutcome } from "./runLoopDispatch";
import { log } from "./log";
import { addTime } from "./runTelemetry";
import { activateReviewRecovery, currentReviewRecovery, decideReviewRecovery, reviewRecoveryInstruction, reviewRecoveryIntent } from "./reviewRecovery";
import { hasQueuedMessages } from "./steering";
import { CODING_WORKER_BATCH_TURNS, executionPolicy, executionRole, requiresArtifactVerification } from "./workerPolicy";
import { quiesceRunResources } from "./runResources";
import { finalReviewEvidence } from "./finalReviewEvidence";
import { operationsForRun } from "./toolOperations";
import { recordedTaskPlan, taskRequestAllowance } from "./taskCoordinator";
import { type HandoffGuard, type LoopVerdict, type RecoveryCounters, type RunContext, type RunLedger, type Speaker } from "./runLoopState";

/**
 * What happens when the model answers without tool calls, and the Continue-time
 * verification prologue. The three completion gates run in a fixed order with
 * the same writes as before: a stale handoff acknowledgement, the automatic
 * verify_task when a contract or verifiable artifact exists without a current
 * verification, then optional Jev review. A specific evidence-backed finding may
 * request bounded recovery; generic uncertainty and outages retain advisory routing.
 * The function tells the loop whether to keep going or to end the run.
 *
 * Explicit, automatic and resume checks all execute and record through the same
 * dispatch path; only the resume intent and display label differ.
 */
export type CompletionDeps = { ctx: RunContext; speaker: Speaker; guard: HandoffGuard; counters: RecoveryCounters; verdict: LoopVerdict; ledger: RunLedger; identity: () => void };
export type FinalAnswerRound = { round: number; storedId: string; content: string; retractCandidate: (reason?: string) => void;
  markCorrected: (reason: string, reviewCorrection?: ReviewCorrection) => void; markRevision?: (revision: ReviewRevision) => void;
  /** Evaluate a complete bounded summary/worker handback using current evidence only; no new checks, review calls or recovery rounds. */
  recordedOnly?: boolean };
const codingReminders = new WeakMap<RunContext, Set<string>>();
const verificationReminders = new WeakMap<RunContext, Map<string, { reason: string; checkedAt?: number }>>();
const planReminders = new WeakSet<RunContext>();
const criteriaReminders = new WeakSet<RunContext>();
const inspectedVerifications = new WeakMap<RunContext, Set<string>>();
const reconciledVerifications = new WeakMap<RunContext, Set<string>>();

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

/** Reconcile the owner's journal once after a successful verification. This is
 * a planning turn, not completion: the model may retain a concrete unfinished
 * obligation and the normal tool catalog returns on the following turn. No
 * plan, verdict, acceptance criterion or saved evidence is changed here. */
export async function codingClosureCheckpoint(ctx: RunContext, speaker: Speaker, signal = ctx.signal): Promise<string | undefined> {
  if (!ctx.runId || !executionPolicy().mayDelegate || !requiresArtifactVerification(speaker.bot)
    || codingTask(ctx.runId)?.orchestratorBotId !== speaker.bot.id || hasQueuedMessages(ctx.runId)) return;
  const plan = recordedTaskPlan(ctx.conversationId, ctx.runId);
  const verification = getAgentState(ctx.conversationId).verification;
  if (!plan?.steps.some(step => step.status !== "completed") || !verification?.passed || verification.cancelled
    || !verification.results.length || verification.checkedAt < (getRun(ctx.runId)?.started ?? Infinity)) return;
  const version = verificationForModel(verification).evidenceVersion;
  const seen = reconciledVerifications.get(ctx) ?? new Set<string>();
  if (!version || seen.has(version)) return;
  if (operationsForRun(ctx.runId).some(operation => ["executing", "outcome_unknown", "remote_outcome_unknown"].includes(operation.state))
    || codingReviewState(ctx.runId) || !finalReviewEvidence(ctx.runId).complete
    || !(await verificationWithSourcesIsCurrent(ctx.conversationId, ctx.root, signal))) return;
  signal?.throwIfAborted();
  if (hasQueuedMessages(ctx.runId) || codingReviewState(ctx.runId, true, true)) return;
  seen.add(version); reconciledVerifications.set(ctx, seen);
  return `RECONCILE VERIFIED WORK: The owner's current verification passed ${verification.results.length} checks; required source exposure and any named teammate reviews are recorded. The saved plan still has unfinished steps and may contain older failure notes. This turn offers update_plan to reconcile those notes with the latest recorded results. Mark only work actually finished, retain genuine unresolved findings as open steps, and state the next concrete action in notes. If the user requested a delivered work log or status report, its latest summary must also agree with these actual results. Older batch entries remain history; an obsolete pending-review summary is still a documentation obligation. Retain that obligation in the plan and dispatch a documentation-only update with the recorded review/check facts. Do not invent a work-log file when none was requested. The update should identify the reviewed implementation and measured checks, preserve failures/history and describe only real remaining work; it must not claim future verification of its own edit or add a perpetual pending-review note. Inspect the updated report and verify normally before finishing. The successful receipt is already established: do not add a step or recall its pages merely to reconfirm that it passed. If a real remaining obligation requires a file change, dispatch that bounded repair on the next normal turn, then inspect and verify it. Otherwise mark the finished steps completed and deliver the supported result; a final answer does not silently complete an in_progress step. Passing checks do not prove untested behavior. Do not reconstruct already reviewed source merely because it was compacted. Normal tools return next turn for any remaining work. This checkpoint does not complete the task; the ordinary completion gates still apply.`;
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
  if (operationsForRun(ctx.runId).some(operation => ["executing", "outcome_unknown", "remote_outcome_unknown"].includes(operation.state))) return;
  const cleanup = await quiesceRunResources(ctx.runId, new Error("Settle owned resources before inspecting coding results."),
    Math.min(20_000, Math.max(1, (ctx.remainingMs?.() ?? Infinity) - ctx.summaryReserveMs)));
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

/** A conversation-wide plan may belong to another task. Only the newest
 * recorded plan from this durable task can inform this task's completion. */
export function unfinishedTaskPlan(conversationId: string, runId?: string): number {
  const plan = recordedTaskPlan(conversationId, runId);
  return plan?.steps.filter(step => step.status !== "completed").length ?? 0;
}


/** A failed result never proves success. These hashes only prevent retrying unchanged inputs automatically. */
async function verificationInputs(ctx: RunContext, signal = ctx.signal) {
  try {
    const plan = prepareVerificationPlan(ctx.conversationId, ctx.root, ctx.runId);
    const files = plan.paths.map(path => {
      try { return artifactManifest([path], ctx.root)[0]; }
      catch { return { path, missingOrUnreadable: true }; }
    });
    const sourceChecks = plan.contract?.checks.some(check => check.kind === "source_url" || check.kind === "source_read");
    const sources: unknown[] = sourceChecks ? listMessages(ctx.conversationId).filter(row => row.name === "fetch_page" && row.state === "done").map(row => row.content) : [];
    // Receipt IDs are not changed evidence: rereading an unrelated or already
    // covered source must not restart the same failed project tests. Reuse the
    // source check's actual content/coverage result, including current versions
    // and missing pages. This is read-only; it does not record a passing verdict.
    for (const check of plan.contract?.checks ?? []) if (check.kind === "source_read")
      sources.push(await sourceReadEvidence(check, ctx.root, ctx.runId, signal));
    const fingerprint = createHash("sha256").update(JSON.stringify({ contract: plan.contractHash, files,
      projectChecks: plan.projectChecks.checks, projectInputs: plan.projectChecks.inputs, sources })).digest("hex");
    const verification = getAgentState(ctx.conversationId).verification;
    const started = ctx.runId ? getRun(ctx.runId)?.started : undefined;
    const recordedInputsCurrent = Boolean(verification && started !== undefined && verification.checkedAt >= started
      && verification.contractHash === plan.contractHash && verification.artifacts
      && JSON.stringify(files) === JSON.stringify(verification.artifacts)
      && (!verification.projectChecks || projectCheckInputsCurrent(verification.projectChecks.configFiles, ctx.root)));
    // File identity can suppress a duplicate failed check, never grant
    // acceptance. Newly read source evidence may still justify owner rechecks.
    const currentFailure = recordedInputsCurrent && !verification!.passed && !sourceChecks;
    return { fingerprint, currentFailure };
  } catch { signal?.throwIfAborted(); return { fingerprint: "unreadable-inputs", currentFailure: false }; }
}

function verificationFailureReason(verification: Verification | null, error?: string): string {
  if (error) return `Verification incomplete: ${error.slice(0, 500)}`;
  const failed = verification?.results.filter(result => !result.passed) ?? [];
  const coverage = verification?.acceptanceCoverage;
  if (!failed.length && coverage && !coverage.complete) {
    const missing = coverage.requirements.filter(requirement => requirement.status !== "covered");
    const detail = [...coverage.errors, ...missing.slice(0, 3).map(requirement => `${requirement.acceptanceIndex + 1}. ${requirement.requirement}: ${requirement.detail}`)].join("; ").slice(0, 900);
    const next = missing.some(requirement => requirement.limitation === "source_read_collection_unsupported")
      ? "The application cannot currently verify the full collection of individual reads. Do not repeat or alter the contract to claim it has; explain this limitation and preserve the results."
      : executionPolicy().repairsFailedVerification
      ? VERIFICATION_EXTENSION_GUIDANCE
      : "Return the missing coverage and actual results to the parent; do not change inherited criteria or expand the assigned batch.";
    return `Verification incomplete: the executed checks passed, but full task acceptance is unverified. ${detail} ${next}`;
  }
  const summary = failed.slice(0, 3).map(result => {
    const evidence = result.evidence as { stderr?: unknown; error?: unknown } | null;
    const diagnostic = typeof evidence?.stderr === "string" ? evidence.stderr : typeof evidence?.error === "string" ? evidence.error : "";
    const detail = [result.detail, diagnostic.trim().split(/\r?\n/)[0]].filter(Boolean).join("; ").slice(0, 350);
    return `${result.check.description}: ${detail}`;
  }).join(" | ");
  return `Verification incomplete: ${summary || "The required checks did not pass."}${failed.length > 3 ? ` (${failed.length - 3} more failed checks)` : ""}`;
}

/** One opportunity to repair or explain each unchanged failed input set; never withdraw a factual blocker explanation. */
function requirePassingVerification(deps: CompletionDeps, round: FinalAnswerRound, fingerprint: string, error?: string): "continue" | "break" {
  const { ctx, verdict } = deps, reminders = verificationReminders.get(ctx) ?? new Map<string, { reason: string; checkedAt?: number }>();
  const verification = getAgentState(ctx.conversationId).verification;
  const prior = reminders.get(fingerprint);
  const reason = !error && prior && prior.checkedAt === verification?.checkedAt ? prior.reason : verificationFailureReason(verification, error);
  round.markCorrected(reason);
  const checkerFailure = invalidCheckerReason(verification);
  if (checkerFailure) {
    verdict.status = "needs_review"; verdict.closingStatus = "needs_review";
    verdict.finalReason = `Verification incomplete: ${checkerFailure}. The saved checker could not run. Automatic repair stopped; do not manufacture a passing wrapper. The application result is retained with this verification limit.`;
    ctx.emit({ type: "error", message: verdict.finalReason });
    return "break";
  }
  // An implementation batch inherits the whole task's fixed criteria. Its
  // handback must retain their failures, not start owner-level repair of future
  // batches outside the assignment. The parent decides what to dispatch next.
  if (!executionPolicy().repairsFailedVerification) {
    verdict.status = "needs_review"; verdict.closingStatus = "needs_review";
    verdict.finalReason = `${reason} Worker handback: the parent must review these results and decide the next batch or repair. The whole task is not complete.`;
    ctx.emit({ type: "error", message: verdict.finalReason });
    log("info", "run.guard", { runId: ctx.runId, guard: "worker-verification-handback", fingerprint });
    return "break";
  }
  if (!round.recordedOnly && !reminders.has(fingerprint) && !verdict.stagnating && round.round + 1 < ctx.maxRounds && !ctx.summaryTimeReached()) {
    reminders.set(fingerprint, { reason, checkedAt: verification?.checkedAt }); verificationReminders.set(ctx, reminders);
    appendRuntimeNote(round.storedId, `VERIFICATION INCOMPLETE: ${reason}\nOne recovery opportunity remains for these unchanged inputs. Repair the work and run verify_task, or explain the exact blocker and unfinished checks. Do not claim all checks passed. Do not weaken or replace frozen acceptance criteria. Repeating the same explanation or failed checks without changed inputs will end this attempt as needs_review.`);
    ctx.emit({ type: "stage", id: `verification_recovery_${round.storedId}`, label: "Verification incomplete", icon: "chart", state: "warning", detail: reason });
    log("info", "run.guard", { runId: ctx.runId, guard: "verification-recovery", fingerprint });
    return "continue";
  }
  verdict.status = "needs_review"; verdict.closingStatus = "needs_review";
  verdict.finalReason = `${reason} The task remains unfinished. Automatic verification stopped because no changed check inputs were available or this attempt has no recovery time left.`;
  ctx.emit({ type: "error", message: verdict.finalReason });
  log("info", "run.guard", { runId: ctx.runId, guard: "verification-incomplete", fingerprint });
  return "break";
}

function requireCodingReview(deps: CompletionDeps, round: FinalAnswerRound, review: CodingReviewState): "continue" | "break" {
  const reminders = codingReminders.get(deps.ctx) ?? new Set<string>(), phase = `${review.phase}:${review.childRunId ?? ""}`;
  const reason = `Coding review incomplete: ${review.reason}`;
  round.markCorrected(reason);
  if (!round.recordedOnly && !reminders.has(phase) && round.round + 1 < deps.ctx.maxRounds && !deps.ctx.summaryTimeReached()) {
    reminders.add(phase); codingReminders.set(deps.ctx, reminders);
    appendRuntimeNote(round.storedId, review.phase === "implementation"
      ? `CODING IMPLEMENTATION INCOMPLETE: ${review.reason} Continue with the next bounded coding assignment; missing outputs do not require user approval.`
      : `CODING REVIEW REQUIRED: ${review.reason} Do not claim completion. Inspect the real files and verify, or state the remaining blocker.`);
    return "continue";
  }
  deps.verdict.status = "needs_review"; deps.verdict.finalReason = reason;
  deps.ctx.emit({ type: "error", message: reason });
  return "break";
}

/** The owner dispatches a required review; its designated read-only child finishes
 * missing current source pages in its own loop. Both use the same evidence
 * obligation. Only changed inputs/inspection reopen a previously explained gap. */
function requireFinalReviews(deps: CompletionDeps, round: FinalAnswerRound, evidence: ReturnType<typeof finalReviewEvidence>): "continue" | "break" {
  const { ctx, verdict } = deps;
  const ownSource = executionRole() === "consultation";
  const missing = evidence.reviews.filter(review => review.status !== "current");
  const reason = `${ownSource ? "Final review source incomplete" : "Final teammate review incomplete"}: ${missing.map(review => `${ctx.roster.find(bot => bot.id === review.botId)?.name ?? review.botId}: ${review.reason}`).join("; ")}`;
  const reminders = codingReminders.get(ctx) ?? new Set<string>(), key = `final:${evidence.fingerprint}`;
  round.markCorrected(reason);
  if (!round.recordedOnly && !reminders.has(key) && !verdict.stagnating && round.round + 1 < ctx.maxRounds && !ctx.summaryTimeReached()) {
    reminders.add(key); codingReminders.set(ctx, reminders);
    const gaps = ownSource ? missing.flatMap(review => review.sourceGaps ?? []) : [];
    appendRuntimeNote(round.storedId, ownSource
      ? `FINAL REVIEW SOURCE INCOMPLETE: ${reason}\n${gaps.length ? `The canonical task names you as a final reviewer of these entire current files. Finish the missing inspection in this consultation. ${gaps.length} file(s) still need source inspection; next source read: ${JSON.stringify(gaps[0])}. Use only read_file or view_image as indicated.` : "No additional source read is identified. Return the specific evidence/declared-path blocker to the owner with your existing findings; rereading inspected files cannot fix it."} Do not delegate, edit, run browser actions or execute verification. Source exposure is not correctness or approval. Preserve genuine findings and limitations. Repeating unchanged findings ends this attempt as needs_review.`
      : `${reason}\nThe task is not complete. Use delegate_tasks with the declared reviewer bot_id and finalReviews paths to obtain findings on current files after the last repair. Read their actual result, address remaining findings, and verify. Do not replace this with your own review or a passing test, invent a review round, or remove the obligation. If the reviewer cannot run, explain the precise remaining blocker.`);
    ctx.emit({ type: "stage", id: `final_review_${round.storedId}`, label: ownSource ? "Final review source incomplete" : "Final teammate review required", taskPhase: "review", icon: "chart", state: "warning", detail: reason });
    return "continue";
  }
  verdict.status = "needs_review"; verdict.closingStatus = "needs_review"; verdict.finalReason = reason;
  ctx.emit({ type: "error", message: reason });
  return "break";
}

export async function evaluateFinalAnswer(deps: CompletionDeps, round: FinalAnswerRound): Promise<"continue" | "break"> {
  const { ctx, speaker, guard, verdict, ledger } = deps;
  const { content, storedId } = round;
  if (!content.trim()) throw new Error("The model returned no answer.");
  ctx.signal?.throwIfAborted();
  if (round.recordedOnly && hasQueuedMessages(ctx.runId)) {
    verdict.status = "needs_review"; verdict.finalReason = "The user added work before the closing answer. Queued work remains available; this summary does not complete the new request.";
    return "break";
  }
  if (guard.pendingReply && guard.approved && isPendingHandoffReply(content, guard.approved)) {
    // The runtime already obtained consent and switched models. A stale
    // transfer acknowledgement is not a completed task or a new approval.
    round.retractCandidate("Replaced: the transfer was already approved and this reply repeated it.");
    if (!round.recordedOnly && guard.repairs < 1 && round.round + 1 < ctx.maxRounds && !ctx.summaryTimeReached()) {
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
  // A direct owner can have a multi-step implementation plan without entering
  // orchestrated coding mode. A discovered build then proves only compilation,
  // not every planned outcome. Do not let marking the plan green bypass the
  // explicit requirements/coverage used by the ordinary completion gates.
  const planned = recordedTaskPlan(ctx.conversationId, ctx.runId);
  if (executionPolicy().mayDelegate && requiresArtifactVerification(speaker.bot)
    && (planned?.steps.length ?? 0) > 1 && !getAgentState(ctx.conversationId).contract
    && hasVerifiableArtifacts(ctx.conversationId, ctx.runId)) {
    const reason = "Verification requirements are missing for this multi-step artifact task. A passing build and completed plan labels do not establish that the requested behavior was tested.";
    round.markCorrected(reason);
    if (!round.recordedOnly && !verdict.stagnating && !criteriaReminders.has(ctx)
      && round.round + 1 < ctx.maxRounds && !ctx.summaryTimeReached()
      && (taskRequestAllowance(ctx.runId)?.usableRequests ?? Infinity) > 1) {
      criteriaReminders.add(ctx);
      appendRuntimeNote(storedId, `${reason} Use set_task_contract to register the original requested outcomes and concrete checks, recovering the original brief when necessary. This first registration is allowed when no contract was ever recorded; existing criteria cannot be replaced. Verify the actual requirements and keep unavailable checks and missing credentials explicitly unfinished. Do not reduce the task to the build that already passed or substitute completed plan labels for evidence.`);
      ctx.emit({ type: "stage", id: `criteria_recovery_${storedId}`, label: "Recording missing verification requirements", icon: "list", state: "warning", detail: reason });
      return "continue";
    }
    verdict.status = "needs_review"; verdict.closingStatus = "needs_review";
    verdict.finalReason = round.recordedOnly || verdict.stagnating
      ? [verdict.finalReason, reason].filter(Boolean).join(" ") : reason;
    return "break";
  }
  const unfinished = unfinishedTaskPlan(ctx.conversationId, ctx.runId);
  if (unfinished) {
    const reason = `The task's recorded plan still has ${unfinished} unfinished ${unfinished === 1 ? "step" : "steps"}. A final answer alone does not establish that the work is complete.`;
    if (round.recordedOnly) {
      verdict.status = "needs_review"; verdict.closingStatus = "needs_review";
      verdict.finalReason = [verdict.finalReason, reason].filter(Boolean).join(" ");
      return "break";
    }
    const remaining = taskRequestAllowance(ctx.runId)?.usableRequests ?? Infinity;
    if (!round.recordedOnly && !verdict.stagnating && !planReminders.has(ctx) && round.round + 1 < ctx.maxRounds && !ctx.summaryTimeReached() && remaining > 1) {
      planReminders.add(ctx);
      appendRuntimeNote(storedId, `UNFINISHED TASK PLAN: ${reason} Continue the original task if the remaining work is feasible. Update the plan only to reflect work actually completed. If a prerequisite or budget blocks the work, give the user the precise blocker and unfinished steps; do not claim completion.`);
      ctx.emit({ type: "stage", id: `plan_recovery_${storedId}`, label: "Continuing unfinished work", icon: "list", state: "warning", detail: reason });
      return "continue";
    }
    verdict.status = "needs_review"; verdict.closingStatus = "needs_review"; verdict.finalReason = reason;
    ctx.emit({ type: "error", message: reason });
    return "break";
  }
  // An unconstrained/research summary has no positive recorded completion
  // authority. Do not turn mere absence of checks into success after stagnation.
  const recorded = round.recordedOnly ? getAgentState(ctx.conversationId).verification : undefined;
  if (round.recordedOnly && (!requiresArtifactVerification(speaker.bot) || !recorded?.artifacts?.length || !recorded.results.length)) {
    // No artifact duty/evidence makes this summary ineligible for promotion,
    // not a new failed verification. Preserve the original stagnation reason.
    verdict.status = "needs_review";
    return "break";
  }
  if (round.recordedOnly && (!recorded!.results.every(result => result.passed) || !(await verificationWithSourcesIsCurrent(ctx.conversationId, ctx.root, ctx.signal)))) {
    return requirePassingVerification(deps, round, (await verificationInputs(ctx)).fingerprint,
      recorded?.passed === false ? undefined : "No current successful artifact verification supports completion of this summary.");
  }
  // Computer troubleshooting verifies each repair with explicit approved commands.
  // Never discover and execute unrelated package scripts or replay a coding contract
  // from this workspace automatically for a protected computer-access profile.
  // Read-only consultations can see the shared task's registered artifacts, but
  // return findings rather than verify the parent's deliverable. That executable
  // gate remains the parent/coding worker's responsibility; skipping it neither
  // marks their checks passed nor skips optional answer review below.
  if (requiresArtifactVerification(speaker.bot)) {
  // A background process can change verified bytes while shutting down. Settle
  // owned work before checking freshness, so any change uses this same normal
  // verification/repair loop instead of being discovered after terminal commit.
  const cleanup = ctx.runId ? await quiesceRunResources(ctx.runId, new Error("Settle owned resources before final verification."),
    Math.min(20_000, Math.max(1, (ctx.remainingMs?.() ?? Infinity) - ctx.summaryReserveMs))) : { settled: true };
  ctx.signal?.throwIfAborted();
  if (!cleanup.settled) {
    verdict.status = "needs_review"; verdict.closingStatus = "needs_review";
    verdict.finalReason = "Local process cleanup is not confirmed. Final verification cannot certify files while a process may still change them.";
    round.markCorrected(verdict.finalReason);
    ctx.emit({ type: "error", message: verdict.finalReason });
    return "break";
  }
  const task = getAgentState(ctx.conversationId);
  const recordedCheckerFailure = invalidCheckerReason(task.verification);
  if (recordedCheckerFailure) return requirePassingVerification(deps, round, (await verificationInputs(ctx)).fingerprint);
  // Older runs may already contain a frozen prose placeholder or malformed shell
  // command. Repairing application files cannot fix that contract. Keep the answer
  // visible and stop instead of asking the model to manufacture a passing wrapper.
  const invalidCheck = task.contract?.checks.some(check => check.kind === "command")
    ? (await acceptanceCommandSyntax(task.contract.checks, ctx.signal, ctx.root))[0] : undefined;
  if (invalidCheck) {
    const reason = `Verification incomplete: saved check ${invalidCheck.checkIndex + 1} is not a valid executable check: ${invalidCheck.message}. Automatic repair stopped. Keep the current files; start a new task with a valid check instead of creating a placeholder wrapper or changing frozen criteria.`;
    round.markCorrected(reason);
    verdict.status = "needs_review"; verdict.closingStatus = "needs_review"; verdict.finalReason = reason;
    ctx.emit({ type: "error", message: reason });
    return "break";
  }
  const codingGap = ctx.runId ? codingReviewState(ctx.runId) : null;
  if (codingGap) return requireCodingReview(deps, round, codingGap);
  if ((task.contract?.checks.length || task.contract?.finalReviews?.length || requiresContractCoverage(task.contract, false) || hasVerifiableArtifacts(ctx.conversationId, ctx.runId)) && !(await verificationWithSourcesIsCurrent(ctx.conversationId, ctx.root, ctx.signal))) {
    const inputs = await verificationInputs(ctx);
    // The agent may have explicitly run verify_task already. Its current failed result needs a repair/explanation,
    // not another automatic execution of the same command. A repeated final answer also cannot restart that loop.
    if (round.recordedOnly || inputs.currentFailure || verificationReminders.get(ctx)?.has(inputs.fingerprint)) {
      ctx.signal?.throwIfAborted();
      return requirePassingVerification(deps, round, inputs.fingerprint);
    }
    const checked = await dispatchVerification(deps, `verify_${storedId}`);
    ctx.signal?.throwIfAborted();
    const passed = checked.state === "done" && checked.result.passed === true && (await verificationWithSourcesIsCurrent(ctx.conversationId, ctx.root, ctx.signal));
    // A failed check has precise persisted diagnostics; only a refused or
    // interrupted verification without results should replace those details.
    const verificationError = !Array.isArray(checked.result.results) && typeof checked.result.error === "string" ? checked.result.error : undefined;
    if (!passed) return requirePassingVerification(deps, round, (await verificationInputs(ctx)).fingerprint, verificationError);
  }
  const verificationGap = ctx.runId ? codingReviewState(ctx.runId, true, await verificationWithSourcesIsCurrent(ctx.conversationId, ctx.root, ctx.signal)) : null;
  if (verificationGap) return requireCodingReview(deps, round, verificationGap);
  }
  // The owner settles required participation. A designated consultation checks
  // only its own source duty; implementation workers cannot dispatch reviews.
  if (ctx.runId && executionPolicy().mayDelegate) {
    const reviews = finalReviewEvidence(ctx.runId);
    if (!reviews.complete) return requireFinalReviews(deps, round, reviews);
  } else if (ctx.runId && executionRole() === "consultation") {
    const review = finalReviewEvidence(ctx.runId, { candidateMessageId: storedId });
    if (!review.complete) return requireFinalReviews(deps, round, review);
  }
  // Both actual coding participants use the checks above and the orchestrator's
  // source review. Jev may still classify the initial request; it does not review their answers.
  // Nor an answer that rests on the shared screen alone, which a text-only reviewer cannot see (lib/reviewApplicability.ts).
  // That decision is recorded on the run: its receipt says "not checked" for this reason only where it was made here.
  const previousCandidate = currentReviewRecovery(ctx);
  if (previousCandidate && previousCandidate.candidateId !== storedId && previousCandidate.decision.action !== "needs_review") {
    ctx.signal?.throwIfAborted();
    round.markRevision?.({ source: "jev", action: previousCandidate.decision.action, previousMessageId: previousCandidate.candidateId });
  }
  const reviewable = jevEnabled("review") && ctx.runId && !codingReviewApplicability(ctx.runId) && !hasGoogleSources(ctx.conversationId);
  const screenOnly = reviewable && ctx.runId ? screenReviewApplicability(ctx.runId) : undefined;
  if (screenOnly && ctx.runId) { saveJevSkip(ctx.runId, screenOnly.reason); log("info", "review.finished", { runId: ctx.runId, status: "not_applicable", skipped: screenOnly.reason, ms: 0 }); }
  if (reviewable && ctx.runId && !screenOnly) {
    if (round.recordedOnly) {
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
      const recovery = superseded ? undefined : decideReviewRecovery(ctx, review);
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
      if (route === "needs_review" && !findingsDelivered) { verdict.status = "needs_review"; verdict.finalReason = reason; }
    } catch (error) {
      addMessage(ctx.conversationId, "tool", JSON.stringify({ error: String(error), cancelled: true }), { runId: ctx.runId, toolCallId: id, name: "review_answer", detail: String(error), state: "stopped" });
      throw error;
    }
  }
  if (round.recordedOnly) {
    ctx.signal?.throwIfAborted();
    // Cleanup may await resource settlement. Recheck steering and operation
    // uncertainty before accepting the candidate; terminal fences still apply.
    if (hasQueuedMessages(ctx.runId)) {
      verdict.status = "needs_review"; verdict.finalReason = "The user added work during completion checks. Queued work remains available.";
    } else if (ctx.runId && operationsForRun(ctx.runId).some(operation => ["executing", "outcome_unknown", "remote_outcome_unknown"].includes(operation.state))) {
      verdict.status = "needs_review"; verdict.finalReason = "An operation still has an unresolved outcome. The closing summary does not confirm that action succeeded.";
    }
  }
  return "break";
}

/** Continue reruns the saved checks under the same tool approvals. The actual latest result is appended to history before asking the model to repair it. */
export async function runResumeVerification(deps: { ctx: RunContext; speaker: Speaker; ledger: RunLedger; verdict: LoopVerdict }): Promise<void> {
  const { ctx, speaker } = deps;
  if (!requiresArtifactVerification(speaker.bot)) return;
  await dispatchVerification(deps, `resume_verify_${ctx.runId ?? Date.now()}`, { label: "Checking the unfinished task", verificationIntent: "resume" });
  ctx.signal?.throwIfAborted();
}
