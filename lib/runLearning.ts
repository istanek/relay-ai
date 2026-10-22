import { addMessage, getRun } from "./db";
import { recordAgentJournal } from "./agentMemory";
import { backupAgentRun } from "./obsidian";
import { learnFromSnapshot, type LearningSnapshot } from "./learning";
import { withTaskUsageContext, withTaskUsagePhase } from "./taskUsageContext";
import { describeError, log } from "./log";

type Job = { conversationId: string; controller: AbortController; done: Promise<void> };
// One owner across Next server chunks. These jobs never count as active chat runs.
const shared = globalThis as typeof globalThis & { sparkRunLearning?: Map<string, Job> };
const jobs = () => shared.sparkRunLearning ??= new Map<string, Job>();
export const pendingRunLearning = () => jobs().size;

export function cancelRunLearning(options: { runId?: string; conversationId?: string } = {}) {
  for (const [runId, job] of jobs()) if ((!options.runId || options.runId === runId) && (!options.conversationId || options.conversationId === job.conversationId)) {
    job.controller.abort(new DOMException("Optional learning was superseded or the app is closing.", "AbortError"));
  }
}
export async function settleRunLearning(runId?: string) {
  await Promise.allSettled([...jobs()].filter(([id]) => !runId || id === runId).map(([, job]) => job.done));
}

/** Starts only with captured evidence/configuration, after the run's receipt and ownership are settled. */
export function startRunLearning(plans: LearningSnapshot[]) {
  if (!plans.length) return;
  const { runId, conversationId } = plans[0];
  if (jobs().has(runId)) return;
  const controller = new AbortController(), started = performance.now();
  const timer = setTimeout(() => controller.abort(new DOMException("Optional learning reached its time limit.", "TimeoutError")), 45_000);
  timer.unref?.();
  const job: Job = { conversationId, controller, done: Promise.resolve() };
  jobs().set(runId, job);
  job.done = withTaskUsageContext(runId, async () => {
    let status = "finished";
    try {
      for (const plan of plans) {
        controller.signal.throwIfAborted();
        const learned = await withTaskUsagePhase("learning", () => learnFromSnapshot(plan, controller.signal), true);
        if (["nothing-to-learn", "disabled", "history-only", "account-history-only"].includes(learned.status)) continue;
        // A deletion can occur while the provider is answering. Never recreate its rows or exported journal.
        const run = getRun(runId);
        if (!run || run.status !== "completed" || run.conversation_id !== conversationId) break;
        const id = `learn_${runId}_${plan.botId}`, detail = learned.status === "unavailable" ? "No lesson saved; memory extraction was unavailable."
          : [`${learned.saved} source-linked lesson${learned.saved === 1 ? "" : "s"} saved for this bot`, learned.retired ? `${learned.retired} contradicted note${learned.retired === 1 ? "" : "s"} retired` : ""].filter(Boolean).join("; ");
        addMessage(conversationId, "assistant", "", { runId, botSnapshot: JSON.stringify({ id: plan.botId }), toolCalls: JSON.stringify([{ id, type: "function", function: { name: "learn_run", arguments: "{}" } }]) });
        addMessage(conversationId, "tool", JSON.stringify(learned), { runId, botSnapshot: JSON.stringify({ id: plan.botId }), toolCallId: id, name: "learn_run", detail, state: "done" });
      }
      // Journals read this run's rows and the already frozen receipt, never the next turn's contract/verification.
      if (getRun(runId)?.status === "completed") {
        try { recordAgentJournal(runId); } catch { /* Original history remains in SQLite. */ }
        try { backupAgentRun(runId); } catch { /* Optional backup cannot change task completion. */ }
      }
    } catch (error) {
      status = controller.signal.aborted ? "cancelled" : "unavailable";
      log("warn", "run.learning_failed", { runId, status, ...describeError(error) });
    } finally {
      clearTimeout(timer);
      if (jobs().get(runId) === job) jobs().delete(runId);
      log("info", "run.learning_finished", { runId, status, ms: Math.round(performance.now() - started) });
    }
  });
}
