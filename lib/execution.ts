import { addMessage, finishRun, getJudgment, getRun, listMessages, saveReceipt, touchConversation } from "./db";
import { reviewRoute, type ReviewRoute } from "./reviewPresentation";
import { runChat, resolveEndpoint } from "./llm";
import { beginRun } from "./runs";
import { buildReceipt } from "./receipts";
import { recordAgentJournal, runMemoryBots } from "./agentMemory";
import { learnFromRun, learningEnabled } from "./learning";
import { backupAgentRun } from "./obsidian";
import { isWorker } from "./workerPolicy";
import type { ScheduledRunInfo } from "./taskTypes";
import { getBot } from "./bots";
import type { Emit, RunStats } from "./types";
import type { ModelReasoning } from "./uiPreferenceTypes";
import { bindRunToTask, isTaskBudgetError } from "./taskCoordinator";
import { withTaskUsageContext, withTaskUsagePhase } from "./taskUsageContext";
import { describeError, log } from "./log";
import { runFinishedFields } from "./runTelemetry";
import { stopBackgroundCommands } from "./backgroundCommands";
import { closeBrowserSession } from "./browserTool";
import { maskKnownSecrets } from "./secretValues";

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
  let stats: RunStats | undefined, learnMs: number | undefined;
  emit({ type: "run", run });
  log("info", "run.started", { runId: run.id, conversationId: run.conversation_id, endpoint: run.endpoint, model: run.model, resume: Boolean(options.resume), worker: isWorker() });
  try {
    bindRunToTask(run.id, { resume: options.resume });
    // The agent can no longer use a background process once its loop has ended, whichever way: it is stopped
    // here, before the title, lessons and receipt, and before the run releases its workspace writer.
    const outcome = await runChat(run.conversation_id, event => {
      if (event.type === "stats") stats = event.stats;
      emit(event);
    }, { endpoint: run.endpoint, model: run.model, workspace: run.workspace, runId: run.id,
      signal: controller.signal, remainingMs: entry.remainingMs, resume: options.resume, maxRounds: options.maxRounds, bot: run.bot_snapshot ? JSON.parse(run.bot_snapshot) : undefined, scheduled: options.scheduled,
      modelReasoning: options.modelReasoning }).finally(() => stopBackgroundCommands(run.id));
    controller.signal.throwIfAborted();
    if (["completed", "needs_review"].includes(outcome.status)) await options.beforeFinish?.();
    controller.signal.throwIfAborted();
    finishRun(run.id, outcome.status, outcome.reason, outcome.stats);
    // A recurring digest would fill a bot's memory with research trivia; one-time and interactive runs still learn. An
    // answer Jev could not verify completes, but lessons never come from unverified claims (as when it ended needs_review).
    if (outcome.status === "completed" && !isWorker() && !options.scheduled?.recurring && lastReviewRoute(run.id) !== "not_verified") {
      // This optional post-task request cannot rewrite the already recorded outcome.
      // It holds the run open until it ends, so its time is logged with the run.
      const learnStarted = performance.now();
      try {
      for (const botId of runMemoryBots(run.id)) {
        if (controller.signal.aborted) break;
        if (!learningEnabled(botId)) continue;
        const bot = getBot(botId);
        const learned = await withTaskUsagePhase("learning", () => learnFromRun(run.conversation_id, run.id, run.workspace, resolveEndpoint(bot.endpoint || run.endpoint), bot.model || run.model, controller.signal, botId), true);
        if (["nothing-to-learn", "disabled", "history-only", "account-history-only"].includes(learned.status)) continue;
        const id = `learn_${run.id}_${botId}`, detail = learned.status === "unavailable" ? "No lesson saved; memory extraction was unavailable."
          : [`${learned.saved} source-linked lesson${learned.saved === 1 ? "" : "s"} saved for this bot`, learned.retired ? `${learned.retired} contradicted note${learned.retired === 1 ? "" : "s"} retired` : ""].filter(Boolean).join("; ");
        addMessage(run.conversation_id, "assistant", "", { runId: run.id, botSnapshot: JSON.stringify({ id: botId }), toolCalls: JSON.stringify([{ id, type: "function", function: { name: "learn_run", arguments: "{}" } }]) });
        addMessage(run.conversation_id, "tool", JSON.stringify(learned), { runId: run.id, botSnapshot: JSON.stringify({ id: botId }), toolCallId: id, name: "learn_run", detail, state: "done" });
        emit({ type: "stage", id, label: "Remembering useful lessons", icon: "list", detail, state: "done" });
      }
      } catch (error) { log("warn", "run.learning_failed", { runId: run.id, ...describeError(error) }); /* Task history and completion remain valid if learning is stopped or unavailable. */ }
      learnMs = Math.round(performance.now() - learnStarted);
    }
  } catch (error) {
    const reason = controller.signal.aborted ? controller.signal.reason : error;
    const message = maskKnownSecrets(reason instanceof Error ? reason.message : String(reason));
    const status = controller.signal.aborted ? (reason?.name === "TimeoutError" ? "budget_exhausted" : "stopped") : isTaskBudgetError(error) ? "budget_exhausted" : "failed";
    finishRun(run.id, status, message, stats);
    if (status === "failed") emit({ type: "error", message });
  } finally {
    try {
      let label = run.endpoint;
      try { label = resolveEndpoint(run.endpoint).label; } catch { /* Connection may have been removed during the run. */ }
      touchConversation(run.conversation_id, run.model, label);
      try { saveReceipt(run.id, buildReceipt(run.id)); } catch { /* Raw evidence is retained. */ }
      try { recordAgentJournal(run.id); } catch { /* Full history is retained in SQLite. */ }
      try { backupAgentRun(run.id); } catch { /* Optional backups must not affect task completion. */ }
      const finished = getRun(run.id);
      if (finished) {
        let usage: Partial<RunStats> = {};
        try { usage = JSON.parse(finished.stats || "{}"); } catch { /* Stats are optional in the log line. */ }
        // review: "completed" alone does not say whether Jev verified the answer.
        const review = lastReviewRoute(run.id);
        log(finished.status === "failed" ? "error" : "info", "run.finished", { runId: run.id, conversationId: run.conversation_id, status: finished.status, ...(review ? { review } : {}), ms: (finished.ended ?? Date.now()) - finished.started,
          rounds: usage.rounds ?? null, toolCalls: usage.toolCalls ?? null, promptTokens: usage.promptTokens ?? null, completionTokens: usage.completionTokens ?? null,
          ...runFinishedFields(usage), ...(learnMs === undefined ? {} : { learnMs }), error: finished.error.slice(0, 300) });
        emit({ type: "run", run: finished });
      }
      emit({ type: "done" });
    } finally {
      // The run's browser session ends with it, however the run ended; nothing else may hold its offscreen window.
      try { await closeBrowserSession(run.id); } catch { /* Main closes an idle session after 10 minutes anyway. */ }
      try { const { releaseWorkspaceWriter } = await import("./toolOperations"); releaseWorkspaceWriter(run.id); }
      finally { dispose(); }
    }
  }
  return { run: getRun(run.id)!, answer: listMessages(run.conversation_id)
    .filter(row => row.run_id === run.id && row.role === "assistant" && row.state === "done" && row.content).map(row => row.content).join("\n\n") };
  });
}
