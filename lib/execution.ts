import { finishRun, getJudgment, getRun, listMessages, saveReceipt, touchConversation } from "./db";
import { reviewRoute, type ReviewRoute } from "./reviewPresentation";
import { runChat, resolveEndpoint } from "./llm";
import { beginRun } from "./runs";
import { buildReceipt } from "./receipts";
import { recordAgentJournal, runMemoryBots } from "./agentMemory";
import { prepareRunLearning, type LearningSnapshot } from "./learning";
import { startRunLearning, recordLearningState } from "./runLearning";
import { backupAgentRun } from "./obsidian";
import { isWorker } from "./workerPolicy";
import type { ScheduledRunInfo } from "./taskTypes";
import { getBot } from "./bots";
import type { Emit, RunStats, RunStatus } from "./types";
import type { ModelReasoning } from "./uiPreferenceTypes";
import { bindRunToTask, isTaskBudgetError } from "./taskCoordinator";
import { withTaskUsageContext } from "./taskUsageContext";
import { describeError, log } from "./log";
import { runFinishedFields } from "./runTelemetry";
import { stopBackgroundCommands } from "./backgroundCommands";
import { closeBrowserSession } from "./browserTool";
import { maskKnownSecrets } from "./secretValues";
import { releaseWorkspaceWriter } from "./toolOperations";
import { finalRunOutcome } from "./runLifecycle";
import { db } from "./db";
import { startRunActivity } from "./runActivity";

/** How the run's last Jev review routed it (reviewRoute); null when no review ran. */
function lastReviewRoute(runId: string): ReviewRoute | null {
  try { const judgment = getJudgment(runId); return judgment ? reviewRoute(JSON.parse(judgment.response)) : null; } catch { return null; }
}

/** Shared lifecycle for interactive chats, scheduled tasks and delegated work. */
export async function executeRun(entry: ReturnType<typeof beginRun>, emit: Emit = () => {}, options: {
  resume?: boolean; maxRounds?: number; beforeFinish?: () => Promise<void>; scheduled?: ScheduledRunInfo; modelReasoning?: readonly ModelReasoning[];
} = {}) {
  return withTaskUsageContext(entry.run.id, async () => {
  const { run, controller, dispose } = entry;
  const activity = startRunActivity(run.id);
  let stats: RunStats | undefined;
  let terminal: { status: RunStatus; reason?: string } = { status: "failed", reason: "The run did not finish." };
  let learn = false;
  const learning: LearningSnapshot[] = [];
  try {
    emit({ type: "run", run });
    log("info", "run.started", { runId: run.id, conversationId: run.conversation_id, endpoint: run.endpoint, model: run.model, resume: Boolean(options.resume), worker: isWorker() });
    bindRunToTask(run.id, { resume: options.resume });
    // The agent can no longer use a background process once its loop has ended, whichever way: it is stopped
    // here, before the title, lessons and receipt, and before the run releases its workspace writer.
    const outcome = await runChat(run.conversation_id, event => {
      activity.recorder.event(event);
      if (event.type === "stats") stats = event.stats;
      emit(event);
    }, { endpoint: run.endpoint, model: run.model, workspace: run.workspace, runId: run.id,
      signal: controller.signal, remainingMs: entry.remainingMs, resume: options.resume, maxRounds: options.maxRounds, bot: run.bot_snapshot ? JSON.parse(run.bot_snapshot) : undefined, scheduled: options.scheduled,
      modelReasoning: options.modelReasoning }).finally(() => { activity.recorder.finish(); return stopBackgroundCommands(run.id); });
    controller.signal.throwIfAborted();
    if (["completed", "needs_review"].includes(outcome.status)) await options.beforeFinish?.();
    controller.signal.throwIfAborted();
    terminal = outcome; stats = outcome.stats;
    // A recurring digest would fill a bot's memory with research trivia; one-time and interactive runs still learn. An
    // answer Jev could not verify completes, but lessons never come from unverified claims (as when it ended needs_review).
    learn = outcome.status === "completed" && !options.scheduled?.recurring && lastReviewRoute(run.id) !== "not_verified";
  } catch (error) {
    const reason = controller.signal.aborted ? controller.signal.reason : error;
    const message = maskKnownSecrets(reason instanceof Error ? reason.message : String(reason));
    const status = controller.signal.aborted ? (reason?.name === "TimeoutError" ? "budget_exhausted" : "stopped") : isTaskBudgetError(error) ? "budget_exhausted" : "failed";
    terminal = { status, reason: message };
  } finally {
    try {
      // Keep the durable run running during asynchronous resource cleanup. Once completed is visible to a
      // polling client, its evidence and ownership must also be settled, with no later await reopening this gap.
      try { await closeBrowserSession(run.id); } catch { /* Main closes an idle session after 10 minutes anyway. */ }
      // A Stop accepted during cleanup wins over a result computed earlier. The
      // database repeats this decision inside its terminal CAS transaction.
      terminal = finalRunOutcome(db(), run.id, terminal.status, terminal.reason);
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
      finally { activity.close(); dispose(); }
    }
  }
  // No observer can see terminal/done while the conversation is still owned by this run. Learning has separate
  // cancellation/usage and only immutable inputs; it never rebuilds the receipt from a later turn's agent_state.
  startRunLearning(learning);
  if (terminal.status === "failed") emit({ type: "error", message: terminal.reason || "The run failed." });
  const finished = getRun(run.id);
  if (finished) emit({ type: "run", run: finished });
  emit({ type: "done" });
  return { run: getRun(run.id)!, answer: listMessages(run.conversation_id)
    .filter(row => row.run_id === run.id && row.role === "assistant" && row.state === "done" && row.content).map(row => row.content).join("\n\n") };
  });
}
