import { createHash } from "node:crypto";
import { addMessage, appendRuntimeNote, db, getAgentState, getRun, listMessages, nextRequestIndex, saveJevSkip } from "./db";
import { codingReviewState, type CodingReviewState } from "./codingOrchestration";
import { archiveIfLarge, withHandle } from "./observations";
import { executeTool } from "./tools";
import { artifactManifest, hasVerifiableArtifacts, verificationIsCurrent } from "./artifactVerification";
import { prepareVerificationPlan } from "./verification";
import { projectCheckInputsCurrent } from "./projectChecks";
import { acceptanceCommandSyntax } from "./acceptanceCommandSyntax";
import { invalidCheckerReason } from "./verificationFailure";
import type { Verification } from "./types";
import type { ReviewCorrection, ReviewRevision } from "./answerRevision";
import { isPendingHandoffReply } from "./handoffContinuation";
import { jevEnabled } from "./harnessSettings";
import { reviewAnswer } from "./typesafe";
import { reviewAnswers, reviewReason, reviewRoute } from "./reviewPresentation";
import { codingReviewApplicability, screenReviewApplicability } from "./reviewApplicability";
import { hasGoogleSources } from "./googleWorkspacePolicy";
import { classifyFailure } from "./failures";
import { observeProgress } from "./runLoopDispatch";
import { log } from "./log";
import { addTime } from "./runTelemetry";
import { activateReviewRecovery, currentReviewRecovery, decideReviewRecovery, reviewRecoveryInstruction, reviewRecoveryIntent } from "./reviewRecovery";
import { hasQueuedMessages } from "./steering";
import { workerToolAllowed } from "./workerPolicy";
import { taskContext } from "./taskCoordinator";
import { withReviewRecoveryScope } from "./reviewRecoveryScope";
import { waitDeadline, type HandoffGuard, type LoopVerdict, type RecoveryCounters, type RunContext, type RunLedger, type Speaker } from "./runLoopState";

/**
 * What happens when the model answers without tool calls, and the Continue-time
 * verification prologue. The three completion gates run in a fixed order with
 * the same writes as before: a stale handoff acknowledgement, the automatic
 * verify_task when a contract or verifiable artifact exists without a current
 * verification, then optional Jev review. A specific evidence-backed finding may
 * request bounded recovery; generic uncertainty and outages retain advisory routing.
 * The function tells the loop whether to keep going or to end the run.
 *
 * The two verify_task variants are intentionally different and stay so: the
 * resume variant emits its own stage events, archives with a fresh request
 * index and derives its state from verificationIsCurrent alone; the in-loop
 * variant emits no stage, stores raw JSON and needs both a passed result and a
 * current verification.
 */
export type CompletionDeps = { ctx: RunContext; speaker: Speaker; guard: HandoffGuard; counters: RecoveryCounters; verdict: LoopVerdict; ledger: RunLedger; identity: () => void };
export type FinalAnswerRound = { round: number; storedId: string; content: string; retractCandidate: (reason?: string) => void;
  markCorrected: (reason: string, reviewCorrection?: ReviewCorrection) => void; markRevision?: (revision: ReviewRevision) => void };
const codingReminders = new WeakMap<RunContext, Set<string>>();
const verificationReminders = new WeakMap<RunContext, Map<string, { reason: string; checkedAt?: number }>>();

/** Keep a rejected first contract visible across Continue; unrelated tasks and later rejected revisions do not count. */
function originalAcceptanceWasRejected(runId?: string): boolean {
  const task = taskContext(runId);
  if (!task || task.contractVersion || !task.actionsStarted) return false;
  const rows = db().prepare(`SELECT m.content,m.detail FROM messages m JOIN task_attempts a ON a.run_id=m.run_id
    WHERE a.task_id=? AND a.parent_run_id IS NULL AND m.role='tool' AND m.name='set_task_contract' AND m.state='error'`).all(task.taskId) as { content: string; detail: string }[];
  const frozen = (value: unknown) => typeof value === "string" && (value.startsWith("The task's acceptance criteria are frozen after its first action")
    || value.startsWith("The task contract is frozen after action execution."));
  return rows.some(row => {
    if (frozen(row.detail)) return true;
    try { return frozen(JSON.parse(row.content)?.error); } catch { return false; }
  });
}

/** A failed result never proves success. These hashes only prevent retrying unchanged inputs automatically. */
function verificationInputs(ctx: RunContext) {
  try {
    const plan = prepareVerificationPlan(ctx.conversationId, ctx.root, ctx.runId);
    const files = plan.paths.map(path => {
      try { return artifactManifest([path], ctx.root)[0]; }
      catch { return { path, missingOrUnreadable: true }; }
    });
    const sourceChecks = plan.contract?.checks.some(check => check.kind === "source_url");
    const sources = sourceChecks ? listMessages(ctx.conversationId).filter(row => row.name === "fetch_page" && row.state === "done").map(row => row.content) : [];
    const fingerprint = createHash("sha256").update(JSON.stringify({ contract: plan.contractHash, files,
      projectChecks: plan.projectChecks.checks, projectInputs: plan.projectChecks.inputs, removedArtifacts: plan.removedArtifacts, sources })).digest("hex");
    const verification = getAgentState(ctx.conversationId).verification;
    const started = ctx.runId ? getRun(ctx.runId)?.started : undefined;
    const currentFailure = Boolean(verification && !verification.passed && started !== undefined && verification.checkedAt >= started
      && verification.contractHash === plan.contractHash && verification.artifacts && !sourceChecks
      && JSON.stringify(files) === JSON.stringify(verification.artifacts)
      && (!verification.projectChecks || projectCheckInputsCurrent(verification.projectChecks.configFiles, ctx.root)));
    return { fingerprint, currentFailure };
  } catch { return { fingerprint: "unreadable-inputs", currentFailure: false }; }
}

function verificationFailureReason(verification: Verification | null, error?: string): string {
  if (error) return `Verification incomplete: ${error.slice(0, 500)}`;
  const failed = verification?.results.filter(result => !result.passed) ?? [];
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
  if (!reminders.has(fingerprint) && !verdict.stagnating && round.round + 1 < ctx.maxRounds && !ctx.summaryTimeReached()) {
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
  if (!reminders.has(phase) && reminders.size < 3 && round.round + 1 < deps.ctx.maxRounds && !deps.ctx.summaryTimeReached()) {
    reminders.add(phase); codingReminders.set(deps.ctx, reminders);
    appendRuntimeNote(round.storedId, `CODING REVIEW REQUIRED: ${review.reason} Do not claim completion. Inspect the real files and verify, or state the remaining blocker.`);
    return "continue";
  }
  deps.verdict.status = "needs_review"; deps.verdict.finalReason = reason;
  deps.ctx.emit({ type: "error", message: reason });
  return "break";
}

export async function evaluateFinalAnswer(deps: CompletionDeps, round: FinalAnswerRound): Promise<"continue" | "break"> {
  const { ctx, speaker, guard, verdict, ledger } = deps;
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
  // Computer troubleshooting verifies each repair with explicit approved commands.
  // Never discover and execute unrelated package scripts or replay a coding contract
  // from this workspace automatically for a protected computer-access profile.
  // Read-only consultations can see their parent's artifacts, but cannot execute
  // its checks. Their findings return to the parent; coding workers still verify.
  if (!speaker.bot.computerAccess && workerToolAllowed("verify_task")) {
  const task = getAgentState(ctx.conversationId);
  if (!task.contract && originalAcceptanceWasRejected(ctx.runId) && hasVerifiableArtifacts(ctx.conversationId, ctx.runId)) {
    const reason = "Original acceptance criteria were not recorded before work started; generated checks do not establish all requested behavior. Existing test results are retained, but completion needs review. Keep the frozen task history; a new scope requires a new user task.";
    round.markCorrected(reason);
    verdict.status = "needs_review"; verdict.closingStatus = "needs_review"; verdict.finalReason = reason;
    ctx.emit({ type: "error", message: reason });
    log("info", "run.guard", { runId: ctx.runId, guard: "missing-original-acceptance" });
    return "break";
  }
  const recordedCheckerFailure = invalidCheckerReason(task.verification);
  if (recordedCheckerFailure) return requirePassingVerification(deps, round, verificationInputs(ctx).fingerprint);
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
  if ((task.contract?.checks.length || hasVerifiableArtifacts(ctx.conversationId, ctx.runId)) && !verificationIsCurrent(ctx.conversationId, ctx.root)) {
    const inputs = verificationInputs(ctx);
    // The agent may have explicitly run verify_task already. Its current failed result needs a repair/explanation,
    // not another automatic execution of the same command. A repeated final answer also cannot restart that loop.
    if (inputs.currentFailure || verificationReminders.get(ctx)?.has(inputs.fingerprint)) {
      ctx.signal?.throwIfAborted();
      return requirePassingVerification(deps, round, inputs.fingerprint);
    }
    const id = `verify_${storedId}`;
    addMessage(ctx.conversationId, "assistant", "", { runId: ctx.runId, toolCalls: JSON.stringify([{ id, type: "function", function: { name: "verify_task", arguments: "{}" } }]) });
    let passed = false, verificationError: string | undefined;
    try {
      ledger.toolCount += 1;
      const verifyStarted = performance.now();
      const check = await withReviewRecoveryScope(Boolean(currentReviewRecovery(ctx)), () => executeTool("verify_task", {}, { conversationId: ctx.conversationId, workspace: ctx.root, signal: ctx.signal, emit: ctx.emit, runId: ctx.runId, bot: speaker.bot, endpoint: speaker.endpoint.id, model: speaker.model, waitUntil: waitDeadline(ctx) }));
      addTime(ledger.speed, "toolsMs", verifyStarted);
      passed = Boolean((check.result as { passed: boolean }).passed) && verificationIsCurrent(ctx.conversationId, ctx.root);
      addMessage(ctx.conversationId, "tool", JSON.stringify(check.result), { toolCallId: id, name: "verify_task", detail: check.detail, runId: ctx.runId, state: passed ? "done" : "error" });
      observeProgress(ctx, verdict, "verify_task", {}, check.result, passed ? "done" : "error", id);
    } catch (error) {
      verificationError = error instanceof Error ? error.message : String(error);
      addMessage(ctx.conversationId, "tool", JSON.stringify({ error: String(error), ...classifyFailure(String(error)) }), { toolCallId: id, name: "verify_task", detail: String(error), runId: ctx.runId, state: ctx.signal?.aborted ? "stopped" : "error" });
      ctx.signal?.throwIfAborted();
      observeProgress(ctx, verdict, "verify_task", {}, { error: String(error) }, "error", id);
    }
    if (!passed) return requirePassingVerification(deps, round, verificationInputs(ctx).fingerprint, verificationError);
  }
  const verificationGap = ctx.runId ? codingReviewState(ctx.runId, true) : null;
  if (verificationGap) return requireCodingReview(deps, round, verificationGap);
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
    const intent = reviewRecoveryIntent(ctx), previous = currentReviewRecovery(ctx);
    const id = `jev_${storedId}`;
    addMessage(ctx.conversationId, "assistant", "", { runId: ctx.runId, toolCalls: JSON.stringify([{ id, type: "function", function: { name: "review_answer", arguments: "{}" } }]) });
    ctx.emit({ type: "stage", id, label: "Reviewing the answer with Jev", icon: "chart", state: "active" });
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
      // A generic concern is still advisory: it cannot identify an action to repeat.
      // Uncertain/outage results alone never start semantic recovery or switch models.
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
  if (speaker.bot.computerAccess || !workerToolAllowed("verify_task")) return;
  const id = `resume_verify_${ctx.runId ?? Date.now()}`;
  addMessage(ctx.conversationId, "assistant", "", { runId: ctx.runId, toolCalls: JSON.stringify([{ id, type: "function", function: { name: "verify_task", arguments: "{}" } }]) });
  ctx.emit({ type: "stage", id, label: "Checking the unfinished task", icon: "chart", state: "active" });
  let result: unknown, detail: string, state: "done" | "error" | "stopped";
  try {
    ledger.toolCount++;
    const verifyStarted = performance.now();
    const check = await executeTool("verify_task", {}, { conversationId: ctx.conversationId, workspace: ctx.root, signal: ctx.signal, emit: ctx.emit, runId: ctx.runId, bot: speaker.bot, endpoint: speaker.endpoint.id, model: speaker.model, waitUntil: waitDeadline(ctx), verificationIntent: "resume" });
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
