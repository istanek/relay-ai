import { addMessage, db, getRun } from "../storage/db";
import { recordAgentJournal } from "./agentMemory";
import { backupAgentRun } from "../integrations/obsidian";
import { learnFromSnapshot, type LearningOutcome, type LearningSnapshot, type LeftOutReason } from "./learning";
import { withTaskUsageContext, withTaskUsagePhase } from "../team/taskUsageContext";
import { describeError, log } from "../platform/log";
import { runFamilyIds } from "../agent/runFamily";
import { harnessSettings, jevEnabled } from "../storage/harnessSettings";
import { loopbackName } from "../models/serverRole";

type Job = { conversationId: string; controller: AbortController; done: Promise<void> };
const WHY_LEFT_OUT: Record<LeftOutReason, string> = { known: "already known", cue: "without a situation", procedure: "said by the procedure",
  unsupported: "not supported by its quote", kind: "of a kind its evidence does not allow", invalid: "not well-formed",
  unwritten: "not written: memory is full" };
/** What did not become a note, in the words of the lesson check's record in the chat: so that learning cannot get smaller unseen. */
function leftOutDetail(leftOut: LearningOutcome["leftOut"]): string {
  const reasons = (Object.keys(WHY_LEFT_OUT) as LeftOutReason[]).filter(why => leftOut?.lessons?.[why]);
  const lessons = reasons.reduce((sum, why) => sum + (leftOut?.lessons?.[why] ?? 0), 0), outside = leftOut?.outside ?? 0;
  const why = reasons.map(reason => `${leftOut?.lessons?.[reason]} ${WHY_LEFT_OUT[reason]}`).join(", ");
  return [lessons ? `${lessons} proposed lesson${lessons === 1 ? "" : "s"} left out (${why})` : "",
    outside ? `${outside} result${outside === 1 ? "" : "s"} from outside the conversation not learned from` : ""].filter(Boolean).join("; ");
}
// One owner across Next server chunks. These jobs never count as active chat runs.
const shared = globalThis as typeof globalThis & { sparkRunLearning?: Map<string, Job>; sparkLearningWaits?: Set<() => void>;
  sparkLearningTurn?: Promise<void> };
const jobs = () => shared.sparkRunLearning ??= new Map<string, Job>();

/**
 * Lessons that would be read on the GPU Jev's decision model answers on: the settings name this computer for Jev, and
 * a lesson is asked of a model on this computer.
 *
 * Such a learning step waits until no run of its task is at work, and then goes one step at a time (afterTheTask). In
 * the owner's trial of 2026-12-20 a teammate on a 95B chat model on this computer ended its run in the middle of a
 * team task, and its learning step read on that model for its whole 45 s while the task went on: the decision model
 * beside it lost three content checks and the review of the task's own answer in that time, and the learning step
 * itself ran out of time with nothing learned. What the task still asks Jev, its review last, now comes first; the
 * lessons are asked when the task has ended, each with the GPU to itself and its own 45 s. A learning step asked of a
 * model elsewhere, or with Jev answered by TypeSafe, starts at once as before.
 *
 * The price, which an independent review of 2026-12-20 set out in full: a step that waits has learned nothing yet,
 * so what ends the learning of a task ends it for every teammate whose run was already over. In 3.3.0 such a
 * teammate's step had usually run by then, though on the owner's computer both of that day's steps ran out of their
 * 45 s with nothing learned. A waiting step is lost
 * - when the task is stopped (stopRun ends the learning of the whole family);
 * - when a new request comes in the chat, also one that was still queued when the run ended and begins a run at
 *   once (beginRun ends the learning of the turn before it, as it always did);
 * - when the app quits or ends unexpectedly, since the steps wait in this process only.
 * Such a lesson is also not there for a later run of the same task. And where the owner of the task is on this
 * computer's model too, its own step comes after its teammates' steps, each of which may take 45 s, and a reply in
 * that time ends it. Whether a waiting step should outlive a new request or a Stop is the owner's to decide: it
 * would run while the next task works, or after the user said stop.
 */
function besideJev(plans: LearningSnapshot[]): boolean {
  const settings = harnessSettings();
  if (settings.jevService !== "local" || !(["start", "assist", "review"] as const).some(part => jevEnabled(part, settings))) return false;
  return plans.some(plan => { try { return loopbackName(new URL(plan.endpoint.baseUrl).hostname); } catch { return false; } });
}
/** Whether a run of the task that `runId` belongs to is at work: the run that delegated it, a teammate, a reader of its own. */
const taskAtWork = (runId: string) => Boolean(db().prepare(`SELECT 1 FROM task_attempts a JOIN runs r ON r.id=a.run_id
  WHERE a.task_id=(SELECT task_id FROM task_attempts WHERE run_id=?) AND r.status='running' LIMIT 1`).get(runId));
/** The learning steps that wait for their task, in the order they were asked for: each looks whether its task is still at work. */
const waits = () => shared.sparkLearningWaits ??= new Set<() => void>();
/**
 * Until no run of `runId`'s task is at work. It looks when a run ends (startRunLearning is called at the end of every
 * run), and every two seconds for an end that did not pass there.
 */
function taskAtRest(runId: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const settle = (end: () => void) => { clearInterval(timer); waits().delete(look); signal.removeEventListener("abort", stopped); end(); };
    const look = () => {
      try { if (!taskAtWork(runId)) settle(resolve); } catch (error) { settle(() => reject(error)); }
    };
    const stopped = () => settle(() => reject(signal.reason));
    const timer = setInterval(look, 2000);
    timer.unref?.();
    waits().add(look);
    signal.addEventListener("abort", stopped, { once: true });
    look();
  });
}
/**
 * Waits until no run of `runId`'s task is at work and the learning steps that waited before this one are over. What
 * it returns ends this step's turn: the next one begins after it, and never before the steps ahead of this one are
 * over, also when this one is cancelled while it waits.
 */
async function afterTheTask(runId: string, signal: AbortSignal): Promise<() => void> {
  signal.throwIfAborted();
  await taskAtRest(runId, signal);
  const before = shared.sparkLearningTurn ?? Promise.resolve();
  let over = () => {};
  shared.sparkLearningTurn = new Promise<void>(resolve => { over = resolve; });
  const endTurn = () => { void before.then(over); };
  try {
    await Promise.race([before, new Promise<never>((_resolve, reject) => {
      if (signal.aborted) reject(signal.reason); else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    })]);
  } catch (error) { endTurn(); throw error; }
  return endTurn;
}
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

/**
 * Starts only with captured evidence/configuration, after the run's receipt and ownership are settled. Called at the
 * end of every run, with no plans when the run has nothing to learn from: a learning step that waits for its task
 * (besideJev) looks again then.
 */
export function startRunLearning(plans: LearningSnapshot[]) {
  for (const look of [...waits()]) look();
  if (!plans.length) return;
  const { runId, conversationId } = plans[0];
  if (jobs().has(runId)) return;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined, started = performance.now(), waitedMs = 0, endTurn = () => {};
  const job: Job = { conversationId, controller, done: Promise.resolve() };
  for (const plan of plans) recordLearningState(runId, plan.botId, { status: "pending" });
  jobs().set(runId, job);
  job.done = withTaskUsageContext(runId, async () => {
    let status = "finished";
    try {
      if (besideJev(plans)) {
        endTurn = await afterTheTask(runId, controller.signal);
        waitedMs = Math.round(performance.now() - started);
        started = performance.now();
      }
      // The 45 s are the learning's own: a step that waited has them from the moment it begins.
      timer = setTimeout(() => controller.abort(new DOMException("Optional learning reached its time limit.", "TimeoutError")), 45_000);
      timer.unref?.();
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
      endTurn();
      if (jobs().get(runId) === job) jobs().delete(runId);
      // ms is the learning's own time; waitedMs is how long it waited for its task and for the steps before it.
      log("info", "run.learning_finished", { runId, status, ms: Math.round(performance.now() - started), ...(waitedMs ? { waitedMs } : {}) });
    }
  });
}
