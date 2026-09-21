import { finishRun, getRun, listMessages, saveReceipt, touchConversation } from "./db";
import { runChat, resolveEndpoint } from "./llm";
import { beginRun } from "./runs";
import { buildReceipt } from "./receipts";
import { recordAgentJournal } from "./agentMemory";
import type { Emit, RunStats } from "./types";

/** Shared lifecycle for interactive chats, scheduled tasks and delegated work. */
export async function executeRun(entry: ReturnType<typeof beginRun>, emit: Emit = () => {}, options: {
  resume?: boolean; maxRounds?: number; beforeFinish?: () => Promise<void>;
} = {}) {
  const { run, controller, dispose } = entry;
  let stats: RunStats | undefined;
  emit({ type: "run", run });
  try {
    const outcome = await runChat(run.conversation_id, event => {
      if (event.type === "stats") stats = event.stats;
      emit(event);
    }, { endpoint: run.endpoint, model: run.model, workspace: run.workspace, runId: run.id,
      signal: controller.signal, resume: options.resume, maxRounds: options.maxRounds, bot: run.bot_snapshot ? JSON.parse(run.bot_snapshot) : undefined });
    controller.signal.throwIfAborted();
    if (["completed", "needs_review"].includes(outcome.status)) await options.beforeFinish?.();
    controller.signal.throwIfAborted();
    finishRun(run.id, outcome.status, outcome.reason, outcome.stats);
  } catch (error) {
    const reason = controller.signal.aborted ? controller.signal.reason : error;
    const message = reason instanceof Error ? reason.message : String(reason);
    const status = controller.signal.aborted ? (reason?.name === "TimeoutError" ? "budget_exhausted" : "stopped") : "failed";
    finishRun(run.id, status, message, stats);
    if (status === "failed") emit({ type: "error", message });
  } finally {
    try {
      let label = run.endpoint;
      try { label = resolveEndpoint(run.endpoint).label; } catch { /* Connection may have been removed during the run. */ }
      touchConversation(run.conversation_id, run.model, label);
      try { saveReceipt(run.id, buildReceipt(run.id)); } catch { /* Raw evidence is retained. */ }
      try { recordAgentJournal(run.id); } catch { /* Full history is retained in SQLite. */ }
      const finished = getRun(run.id);
      if (finished) emit({ type: "run", run: finished });
      emit({ type: "done" });
    } finally { dispose(); }
  }
  return { run: getRun(run.id)!, answer: listMessages(run.conversation_id)
    .filter(row => row.run_id === run.id && row.role === "assistant" && row.state === "done" && row.content).map(row => row.content).join("\n\n") };
}
