import { addMessage, db, getRun } from "../storage/db";
import { recordAgentJournal } from "./agentMemory";
import { backupAgentRun } from "../integrations/obsidian";
import { learnFromSnapshot, type LearningOutcome, type LearningSnapshot, type LeftOutReason } from "./learning";
import { withTaskUsageContext, withTaskUsagePhase } from "../team/taskUsageContext";
import { describeError, log } from "../platform/log";
import { runFamilyIds } from "../agent/runFamily";

type Job = { conversationId: string; controller: AbortController; done: Promise<void> };
const WHY_LEFT_OUT: Record<LeftOutReason, string> = { known: "already known", cue: "without a situation", procedure: "said by the procedure",
  unsupported: "not supported by its quote", kind: "of a kind its evidence does not allow", invalid: "not well-formed",
  unwritten: "not written: memory is full or has a note of that name" };
/** What did not become a note, in the words of the lesson check's record in the chat: so that learning cannot get smaller unseen. */
function leftOutDetail(leftOut: LearningOutcome["leftOut"]): string {
  const reasons = (Object.keys(WHY_LEFT_OUT) as LeftOutReason[]).filter(why => leftOut?.lessons?.[why]);
  const lessons = reasons.reduce((sum, why) => sum + (leftOut?.lessons?.[why] ?? 0), 0), outside = leftOut?.outside ?? 0;
  const why = reasons.map(reason => `${leftOut?.lessons?.[reason]} ${WHY_LEFT_OUT[reason]}`).join(", ");
  return [lessons ? `${lessons} proposed lesson${lessons === 1 ? "" : "s"} left out (${why})` : "",
    outside ? `${outside} result${outside === 1 ? "" : "s"} from outside the conversation not learned from` : ""].filter(Boolean).join("; ");
}
// One owner across Next server chunks. These jobs never count as active chat runs.
const shared = globalThis as typeof globalThis & { sparkRunLearning?: Map<string, Job> };
const jobs = () => shared.sparkRunLearning ??= new Map<string, Job>();
export const pendingRunLearning = (runId?: string) => runId ? Number(jobs().has(runId)) : jobs().size;
export function recordLearningState(runId: string, botId: string, outcome: object) {
  if (!getRun(runId)) return;
  db().prepare(`INSERT INTO agent_memory_activity(run_id,bot_id,learning) VALUES(?,?,?)
    ON CONFLICT(run_id,bot_id) DO UPDATE SET learning=excluded.learning`).run(runId, botId, JSON.stringify({ saved: 0, retired: 0, ...outcome, at: Date.now() }));
}

export function cancelRunLearning(options: { runId?: string; conversationId?: string } = {}) {
  if (!jobs().size) return;
  const roots = options.runId ? [options.runId] : options.conversationId
    ? (db().prepare("SELECT id FROM runs WHERE conversation_id=?").all(options.conversationId) as { id: string }[]).map(row => row.id) : null;
  const family = roots ? new Set(roots.flatMap(runFamilyIds)) : null;
  for (const [runId, job] of jobs()) if (!family || family.has(runId)) {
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
  for (const plan of plans) recordLearningState(runId, plan.botId, { status: "pending" });
  jobs().set(runId, job);
  job.done = withTaskUsageContext(runId, async () => {
    let status = "finished";
    try {
      for (const plan of plans) {
        controller.signal.throwIfAborted();
        const learned = await withTaskUsagePhase("learning", () => learnFromSnapshot(plan, controller.signal), true);
        recordLearningState(runId, plan.botId, learned);
        if (["nothing-to-learn", "disabled", "history-only", "account-history-only"].includes(learned.status)) continue;
        // A deletion can occur while the provider is answering. Never recreate its rows or exported journal.
        const run = getRun(runId);
        if (!run || !["completed", "failed"].includes(run.status) || run.conversation_id !== conversationId) break;
        const id = `learn_${runId}_${plan.botId}`, detail = learned.status === "unavailable" ? "No lesson saved; memory extraction was unavailable."
          : [`${learned.saved} source-linked lesson${learned.saved === 1 ? "" : "s"} saved for this bot`,
            learned.procedures ? `${learned.procedures} procedure proposed` : "",
            learned.retired ? `${learned.retired} contradicted note${learned.retired === 1 ? "" : "s"} retired` : "",
            // A retirement waits for the lessons of its answer: one of them may be the correction (keepAnswer in learning.ts).
            learned.retirementsHeld ? `${learned.retirementsHeld} contradicted note${learned.retirementsHeld === 1 ? "" : "s"} not retired, `
              + "because a lesson could not be written" : "",
            leftOutDetail(learned.leftOut)].filter(Boolean).join("; ");
        addMessage(conversationId, "assistant", "", { runId, botSnapshot: JSON.stringify({ id: plan.botId }), toolCalls: JSON.stringify([{ id, type: "function", function: { name: "learn_run", arguments: "{}" } }]) });
        addMessage(conversationId, "tool", JSON.stringify(learned), { runId, botSnapshot: JSON.stringify({ id: plan.botId }), toolCallId: id, name: "learn_run", detail, state: "done" });
      }
      // Journals read this run's rows and the already frozen receipt, never the next turn's contract/verification.
      if (["completed", "failed"].includes(getRun(runId)?.status ?? "")) {
        try { recordAgentJournal(runId); } catch { /* Original history remains in SQLite. */ }
        try { backupAgentRun(runId); } catch { /* Optional backup cannot change task completion. */ }
      }
    } catch (error) {
      status = controller.signal.aborted ? "cancelled" : "unavailable";
      if (getRun(runId)) for (const plan of plans) {
        const stored = db().prepare("SELECT learning FROM agent_memory_activity WHERE run_id=? AND bot_id=?").get(runId, plan.botId) as { learning: string } | undefined;
        if (stored && JSON.parse(stored.learning).status === "pending") recordLearningState(runId, plan.botId, { status });
      }
      log("warn", "run.learning_failed", { runId, status, ...describeError(error) });
    } finally {
      clearTimeout(timer);
      if (jobs().get(runId) === job) jobs().delete(runId);
      log("info", "run.learning_finished", { runId, status, ms: Math.round(performance.now() - started) });
    }
  });
}
