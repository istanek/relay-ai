import { db, finishRun, getAgentState, getJudgment, getRun, listMessages, saveReceipt, touchConversation, updateMessage, type MessageRow } from "../storage/db";
import { reviewRoute, type ReviewRoute } from "../review/reviewPresentation";
import { runChat } from "./llm";
import { isRunRecord } from "./runLoopDispatch";
import { resolveEndpoint } from "../models/provider";
import { beginRun } from "./runs";
import { buildReceipt } from "../storage/receipts";
import { recordAgentJournal, runMemoryBots } from "../memory/agentMemory";
import { prepareRunLearning, type LearningSnapshot } from "../memory/learning";
import { startRunLearning, recordLearningState } from "../memory/runLearning";
import { backupAgentRun } from "../integrations/obsidian";
import { isWorker, requiresArtifactVerification } from "../team/workerPolicy";
import { deliveryIsCurrent, verificationWithSourcesIsCurrent } from "../review/artifactVerification";
import type { ScheduledRunInfo } from "../team/taskTypes";
import { getBot } from "../team/bots";
import type { Emit, RunStats, RunStatus } from "../types";
import type { ModelReasoning } from "../storage/uiPreferenceTypes";
import { bindRunToTask, isTaskBudgetError } from "../team/taskCoordinator";
import { withTaskUsageContext } from "../team/taskUsageContext";
import { describeError, log } from "../platform/log";
import { runFinishedFields } from "./runTelemetry";
import { closeBrowserSession } from "../integrations/browserTool";
import { maskKnownSecrets } from "../security/secretValues";
import { releaseWorkspaceWriter } from "../tools/toolOperations";
import { finalRunOutcome } from "./runLifecycle";
import { startRunActivity } from "./runActivity";
import { bindRunResources, quiesceRunResources } from "./runResources";
import { drainQueuedContinuations } from "./queuedContinuations";
import { finalReviewEvidence } from "../review/finalReviewEvidence";
import { PROSE_CONTINUATION_HINT } from "./outputBudget";
import { textToolCalls } from "./answerRevision";
import { recoverStalledCodingContinuation } from "../team/codingOrchestrationState";

/** How the run's last Jev review routed it (reviewRoute); null when no review ran. */
function lastReviewRoute(runId: string): ReviewRoute | null {
  try { const judgment = getJudgment(runId); return judgment ? reviewRoute(JSON.parse(judgment.response)) : null; } catch { return null; }
}

/** Hand back the terminal response, not the transcript of working notes. Notes
 * stay in the journal. Only an explicit prose continuation joins earlier chunks;
 * interrupted/rejected/tool-only responses cannot revive an older verdict. */
export function runAnswer(rows: readonly MessageRow[], runId: string): string {
  const own = rows.filter(row => row.run_id === runId);
  const learningRecord = (row: MessageRow) => {
    if (row.content.trim()) return false;
    try {
      const calls = JSON.parse(row.tool_calls || "[]");
      return Array.isArray(calls) && calls.length === 1 && calls[0]?.function?.name === "learn_run"
        && typeof calls[0]?.id === "string" && calls[0].id.startsWith(`learn_${runId}_`);
    } catch { return false; }
  };
  // The run's own rows after the answer (verification, Jev's review) are not a response. They carry the speaker's bot like
  // every round, so they are known by their calls (isRunRecord); such a row of an older run has neither bot nor text.
  const responds = (row: MessageRow) => row.role === "assistant" && Boolean(row.bot_snapshot || row.content.trim())
    && !learningRecord(row) && !isRunRecord(row);
  let index = own.length - 1;
  while (index >= 0 && !responds(own[index])) index--;
  const response = own[index];
  const noCalls = (row: MessageRow) => {
    try { const calls = JSON.parse(row.tool_calls || "[]"); return Array.isArray(calls) && calls.length === 0; }
    catch { return false; }
  };
  if (!response || response.state !== "done" || !response.content.trim() || !noCalls(response)) return "";
  const parts = [response.content];
  while (index >= 3) {
    const prior = own[index - 3], request = own[index - 2], result = own[index - 1];
    if (prior.role !== "assistant" || prior.state !== "done" || !prior.content.trim() || !noCalls(prior)
      || request.role !== "assistant" || result.role !== "tool" || result.name !== "recover_output" || result.state !== "done") break;
    try {
      const calls = JSON.parse(request.tool_calls || "[]"), recovery = JSON.parse(result.content);
      if (!Array.isArray(calls) || calls.length !== 1 || calls[0]?.id !== result.tool_call_id
        || calls[0]?.function?.name !== "recover_output" || recovery.instruction !== PROSE_CONTINUATION_HINT) break;
    } catch { break; }
    parts.unshift(prior.content); index -= 3;
  }
  return withoutTextToolCalls(parts.join("\n\n"));
}

/** What a handback says in place of a closing response that was nothing but a tool call written as text. */
export const NO_SUMMARY = "(No summary: the closing response was only a tool call written as text, which ran nothing.)";

/**
 * A tool call the model wrote as text (Qwen's <tool_call><function=...>, Hermes' <tool_call>{...}) ran nothing: local
 * models do it in a closing turn that offers no tools. In a handback it reads like an action taken, so the parent
 * gets the prose only, and NO_SUMMARY when there is none: after a batch of 64 turns a coordinator was handed
 * "<function=browser> click e48" as the worker's answer (live run, 2026-11-12). The stored message keeps every byte.
 */
function withoutTextToolCalls(answer: string): string {
  if (!answer.includes("<tool_call>")) return answer;
  return answer.replace(textToolCalls(), "").replace(/\n{3,}/g, "\n\n").trim() || NO_SUMMARY;
}

/** Shared lifecycle for interactive chats, scheduled tasks and delegated work. */
export async function executeRun(entry: ReturnType<typeof beginRun>, emit: Emit = () => {}, options: {
  resume?: boolean; maxRounds?: number; beforeFinish?: () => Promise<void>; scheduled?: ScheduledRunInfo; modelReasoning?: readonly ModelReasoning[];
} = {}) {
  return withTaskUsageContext(entry.run.id, async () => {
  const { run, controller, dispose } = entry;
  const releaseResources = bindRunResources(run.id, controller.signal);
  const activity = startRunActivity(run.id);
  let stats: RunStats | undefined;
  let terminal: { status: RunStatus; reason?: string } = { status: "failed", reason: "The run did not finish." };
  let learn = false;
  let verificationFence = false;
  const learning: LearningSnapshot[] = [];
  try {
    emit({ type: "run", run });
    log("info", "run.started", { runId: run.id, conversationId: run.conversation_id, endpoint: run.endpoint, model: run.model, resume: Boolean(options.resume), worker: isWorker() });
    bindRunToTask(run.id, { resume: options.resume });
    if (options.resume && !isWorker() && !options.scheduled && recoverStalledCodingContinuation(run.id)) {
      log("info", "run.coding_continuation_recovered", { runId: run.id });
    }
    const outcome = await runChat(run.conversation_id, event => {
      activity.recorder.event(event);
      if (event.type === "stats") stats = event.stats;
      emit(event);
    }, { endpoint: run.endpoint, model: run.model, workspace: run.workspace, runId: run.id,
      signal: controller.signal, remainingMs: entry.remainingMs, resume: options.resume, maxRounds: options.maxRounds, bot: run.bot_snapshot ? JSON.parse(run.bot_snapshot) : undefined, scheduled: options.scheduled,
      modelReasoning: options.modelReasoning }).finally(() => { activity.recorder.finish(); });
    controller.signal.throwIfAborted();
    // The loop returned its outcome inside the limit. What follows is bookkeeping: a limit firing during the title or
    // the cleanup used to turn a judged, verified result into "time limit" or a false "files changed" (audit 2026-11-11).
    entry.stopClock();
    verificationFence = outcome.status === "completed"
      && requiresArtifactVerification(run.bot_snapshot ? JSON.parse(run.bot_snapshot) : getBot())
      && getAgentState(run.conversation_id).verification?.passed === true;
    if (["completed", "needs_review"].includes(outcome.status)) await options.beforeFinish?.();
    controller.signal.throwIfAborted();
    terminal = outcome; stats = outcome.stats;
    // A recurring digest would fill a bot's memory with research trivia; one-time and interactive runs still learn.
    // A run Jev found a problem in (needs_review) teaches nothing. One Jev reached no conclusion about (not_verified)
    // is learned from, as a run without Jev is (owner's decision of 2026-12-18): until then it was not, and with Jev
    // undecided about most answers his bots learned from one completed run in four. A lesson rests on an exact quote
    // of what a tool returned, not on the answer's claims, and says "recheck before reuse".
    const review = lastReviewRoute(run.id);
    learn = outcome.status === "completed" && !options.scheduled?.recurring && review !== "needs_review";
  } catch (error) {
    const reason = controller.signal.aborted ? controller.signal.reason : error;
    const message = maskKnownSecrets(reason instanceof Error ? reason.message : String(reason));
    const status = controller.signal.aborted ? (reason?.name === "TimeoutError" ? "budget_exhausted" : "stopped") : isTaskBudgetError(error) ? "budget_exhausted" : "failed";
    terminal = { status, reason: message };
  } finally {
    try {
      // Keep the durable run running during asynchronous resource cleanup. Once completed is visible to a
      // polling client, its evidence and ownership must also be settled, with no later await reopening this gap.
      try {
        // The agent can no longer use a background process once its loop has ended, whichever way: it is stopped here,
        // after the title (beforeFinish), before the receipt and the lessons and before the run releases its workspace writer.
        const cleanup = await quiesceRunResources(run.id, controller.signal.reason ?? new Error("Run finished; settle owned resources."));
        if (!cleanup.settled) {
          terminal = { status: "needs_review", reason: "Local process cleanup is not yet confirmed. Its writer ownership remains held; inspect the run before starting another write." };
          learn = false;
        }
        try { await closeBrowserSession(run.id); } catch { /* Main closes an idle session after 10 minutes anyway. */ }
        // Owned writers were quiesced before final checks in the normal loop. An
        // external edit during title/cleanup can still invalidate the result; never
        // commit a stale success after the last asynchronous boundary.
        const delivered = terminal.status !== "completed" || isWorker()
          || await deliveryIsCurrent(run.conversation_id, run.id, run.workspace, controller.signal).catch(() => false);
        const verifiedCurrent = terminal.status === "completed" && verificationFence
          ? await verificationWithSourcesIsCurrent(run.conversation_id, run.workspace, controller.signal).catch(() => false) : true;
        const reviewChanged = terminal.status === "completed" && !isWorker() && getAgentState(run.conversation_id).contract?.reviews.length
          && !finalReviewEvidence(run.id).complete;
        if (terminal.status === "completed" && (!delivered || !verifiedCurrent || reviewChanged)) {
          terminal = { status: "needs_review", reason: reviewChanged
            ? "The final reviewed files or review evidence changed before completion was committed. The required teammate must inspect the current version before this task is complete."
            : "The verified files or check inputs changed before completion was committed. The earlier checks do not verify the current output. Continue to inspect and verify the changed version." };
          learn = false;
          const answer = listMessages(run.conversation_id).reverse().find(row => row.run_id === run.id && row.role === "assistant" && row.state === "done" && row.content);
          if (answer) updateMessage(answer.id, answer.content, answer.reasoning, answer.tool_calls, "corrected", terminal.reason);
        }
      } catch (error) {
        // The result could not be confirmed, but the run still ends: one left "running" holds its chat until a restart.
        log("error", "run.finish_failed", { runId: run.id, ...describeError(error) });
        if (terminal.status === "completed") {
          terminal = { status: "needs_review",
            reason: "Finishing this run failed before its result could be confirmed. Inspect the result before relying on it." };
          learn = false;
        }
      }
      // A Stop accepted during cleanup wins over a result computed earlier. The
      // database repeats this decision inside its terminal CAS transaction.
      terminal = finalRunOutcome(db(), run.id, terminal.status, terminal.reason);
      learn = learn && terminal.status === "completed";
      finishRun(run.id, terminal.status, terminal.reason, stats);
      let label = run.endpoint;
      try { label = resolveEndpoint(run.endpoint).label; } catch { /* Connection may have been removed during the run. */ }
      touchConversation(run.conversation_id, run.model, label);
      try { saveReceipt(run.id, buildReceipt(run.id)); } catch { /* Raw evidence is retained. */ }
      try { recordAgentJournal(run.id); } catch { /* Full history is retained in SQLite. */ }
      try { backupAgentRun(run.id); } catch { /* Optional backups must not affect task completion. */ }
      // The harness may learn observations after worker completion; workers still cannot mutate memory through tools.
      // A failed run contributes observed failures only. Stop and budget exhaustion never start background learning.
      if ((learn || terminal.status === "failed") && !options.scheduled?.recurring && !controller.signal.aborted) {
        try {
          for (const botId of runMemoryBots(run.id)) {
            const bot = getBot(botId);
            const plan = prepareRunLearning(run.conversation_id, run.id, run.workspace, resolveEndpoint(bot.endpoint || run.endpoint), bot.model || run.model, botId);
            if (!("status" in plan)) learning.push(plan);
            else recordLearningState(run.id, botId, plan);
          }
        } catch (error) {
          for (const botId of runMemoryBots(run.id)) if (!learning.some(plan => plan.botId === botId)) recordLearningState(run.id, botId, { status: "unavailable" });
          log("warn", "run.learning_failed", { runId: run.id, ...describeError(error) });
        }
      } else for (const botId of runMemoryBots(run.id)) recordLearningState(run.id, botId, { status: terminal.status === "stopped" ? "cancelled" : "history-only" });
      const finished = getRun(run.id);
      if (finished) {
        let usage: Partial<RunStats> = {};
        try { usage = JSON.parse(finished.stats || "{}"); } catch { /* Stats are optional in the log line. */ }
        // review: "completed" alone does not say whether Jev verified the answer.
        const review = lastReviewRoute(run.id);
        log(finished.status === "failed" ? "error" : "info", "run.finished", { runId: run.id, conversationId: run.conversation_id, status: finished.status, ...(review ? { review } : {}), ms: (finished.ended ?? Date.now()) - finished.started,
          rounds: usage.rounds ?? null, toolCalls: usage.toolCalls ?? null, promptTokens: usage.promptTokens ?? null, completionTokens: usage.completionTokens ?? null,
          ...runFinishedFields(usage), ...(learning.length ? { learningPending: true } : {}), error: finished.error.slice(0, 300) });
      }
    } finally {
      try { releaseWorkspaceWriter(run.id); }
      finally { releaseResources(); activity.close(); dispose(); }
    }
  }
  // No observer can see terminal/done while the conversation is still owned by this run. Learning has separate
  // cancellation/usage and only immutable inputs; it never rebuilds the receipt from a later turn's agent_state.
  startRunLearning(learning);
  if (terminal.status === "failed") emit({ type: "error", message: terminal.reason || "The run failed." });
  const finished = getRun(run.id);
  if (finished) emit({ type: "run", run: finished });
  emit({ type: "done" });
  void drainQueuedContinuations(run.conversation_id).catch(error => log("warn", "run.continuation_failed", { runId: run.id, ...describeError(error) }));
  return { run: getRun(run.id)!, answer: runAnswer(listMessages(run.conversation_id), run.id) };
  });
}
