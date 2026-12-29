import { db, delegatedParentRun, getRun, getConversation, insertRun, listRuns, newId, repairInterruptedCalls, runsEndedWithApp } from "../storage/db";
import { getBot } from "../team/bots";
import { harnessSettings } from "../storage/harnessSettings";
import type { AgentRun } from "../types";
import { bindRunToTask, resumeTaskOwner } from "../team/taskCoordinator";
import { taskTransaction } from "../storage/taskSchema";
import { log } from "../platform/log";
import { cancelRunLearning, pendingRunLearning } from "../memory/runLearning";
import { assertRunMayAct, requestRunCancellation } from "./runLifecycle";

type ActiveRun = { run: AgentRun; controller: AbortController; dispose: () => void; pauseTimeout: () => () => void; remainingMs: () => number;
  /** Notifies local observers after the owner has committed the outcome and released the run. */
  closed: AbortSignal;
  /** The time limit is for the agent's work. Once its loop has returned an outcome, finishing up (title, cleanup, the
   *  final freshness check) must not be cut off by it; Stop still aborts the controller. */
  stopClock: () => void;
  /** Rests this run's clock while a run it delegated waits for the user. Parallel teammates may ask at once: the clock
   *  starts again when the last of them has its answer. */
  restForTeammate: () => () => void };
const shared = globalThis as typeof globalThis & { sparkChatRuns?: Map<string, ActiveRun> };
const active = () => shared.sparkChatRuns ??= new Map();

export function runClosedSignal(runId: string) {
  return active().get(runId)?.closed;
}

export function activeRun(conversationId: string): AgentRun | undefined {
  return [...active().values()].find(entry => entry.run.conversation_id === conversationId)?.run
    ?? listRuns(conversationId).find(run => run.status === "running");
}

export function beginRun(conversationId: string, workspace: string, endpoint: string, model: string, maxSeconds?: number, taskOptions: { resume?: boolean; parentRunId?: string; botId?: string } = {}): ActiveRun {
  db();
  if (activeRun(conversationId)) throw new Error("This conversation already has a running agent.");
  if (taskOptions.parentRunId) assertRunMayAct(db(), taskOptions.parentRunId);
  if (db().prepare("SELECT 1 FROM delegated_runs d JOIN runs r ON r.id=d.run_id WHERE r.conversation_id=? LIMIT 1").get(conversationId)) {
    throw new Error("Delegated worker chats are read-only. Continue the parent task instead.");
  }
  repairInterruptedCalls(conversationId);
  const run: AgentRun = {
    id: newId(), conversation_id: conversationId, workspace, endpoint, model,
    status: "running", started: Date.now(), ended: null, error: "", stats: "",
    bot_snapshot: JSON.stringify(getBot(taskOptions.botId ?? (taskOptions.resume ? resumeTaskOwner(conversationId) : undefined) ?? getConversation(conversationId)?.bot_id)),
  };
  const controller = new AbortController();
  const configuredSeconds = harnessSettings().maxRunSeconds;
  const seconds = Math.min(configuredSeconds === 0 ? Infinity : configuredSeconds, maxSeconds ?? Infinity);
  taskTransaction(db(), () => {
    insertRun(run);
    db().prepare("UPDATE runs SET bot_snapshot=? WHERE id=?").run(run.bot_snapshot!, run.id);
    bindRunToTask(run.id, taskOptions);
  });
  const expire = () => controller.abort(new DOMException(`Run reached its ${seconds}s time limit.`, "TimeoutError"));
  let remaining = seconds * 1000, deadline = Date.now() + remaining, paused = false;
  // Never pass Infinity to setTimeout: Node would turn it into a 1 ms timer.
  let timer = Number.isFinite(remaining) ? setTimeout(expire, remaining) : undefined;
  let teammatesWaiting = 0, resumeAfterTeammates = () => {};
  const closed = new AbortController();
  const entry: ActiveRun = { run, controller, closed: closed.signal,
    dispose: () => { clearTimeout(timer); active().delete(run.id); closed.abort(); },
    remainingMs: () => Math.max(0, paused ? remaining : deadline - Date.now()),
    stopClock: () => { clearTimeout(timer); timer = undefined; },
    restForTeammate: () => {
      if (!teammatesWaiting) resumeAfterTeammates = entry.pauseTimeout();
      teammatesWaiting++;
      let answered = false;
      return () => { if (answered) return; answered = true; if (!--teammatesWaiting) resumeAfterTeammates(); };
    },
    pauseTimeout: () => {
      if (paused) throw new Error("This run is already waiting for approval.");
      paused = true; remaining = Math.max(1, deadline - Date.now()); clearTimeout(timer);
      let resumed = false;
      return () => { if (resumed) return; resumed = true; paused = false;
        if (!controller.signal.aborted && active().has(run.id)) { deadline = Date.now() + remaining; timer = Number.isFinite(remaining) ? setTimeout(expire, remaining) : undefined; }
      };
    } };
  active().set(run.id, entry);
  // A new user request takes priority over optional learning from an earlier completed turn.
  cancelRunLearning({ conversationId });
  return entry;
}

/**
 * The time left to the runs that delegated `id`, the least of them; Infinity when none of them has a limit or is of
 * this process. A teammate's run has a limit of its own, counted from its own beginning, and is ended before that
 * by the limit of the run above it (lib/team/delegation.ts).
 *
 * A run above whose clock rests, while a teammate of its waits for the user, counts with the time it has when the
 * clock goes on. No limit of its can end anything meanwhile, so a review below may be given up sooner than it had
 * to be; the other way a review could outlast the run above once the user has answered.
 */
export function delegatorsRemainingMs(id: string): number {
  let least = Infinity;
  for (let above = delegatedParentRun(id), depth = 0; above && depth < 8; above = delegatedParentRun(above), depth++) {
    least = Math.min(least, active().get(above)?.remainingMs() ?? Infinity);
  }
  return least;
}

/** A session grant still requires a live attempt in this process and chat. */
export function activeRunSignal(id: string | undefined, conversationId: string): AbortSignal {
  const entry = id ? active().get(id) : undefined;
  const stored = id ? getRun(id) : undefined;
  if (!entry || !stored || stored.status !== "running" || stored.conversation_id !== conversationId || entry.run.conversation_id !== conversationId) {
    throw new Error("Window control requires an active agent run in this chat; no action was executed.");
  }
  entry.controller.signal.throwIfAborted();
  assertRunMayAct(db(), id!);
  return entry.controller.signal;
}

/** The signal of a run that lives in this process: Stop, its time limit and the app's end abort it, a step of it that the
 * user interrupts does not (lib/agent/steering.ts). undefined for a run this process does not hold. */
export const ownRunSignal = (id: string): AbortSignal | undefined => active().get(id)?.controller.signal;

/** User review time does not consume the agent's execution budget, nor that of the run that delegated it. */
export function pauseRunForApproval(id: string): { signal: AbortSignal; resume: () => void } {
  const entry = active().get(id);
  if (!entry || entry.controller.signal.aborted) throw new Error("This run cannot request approval because it is no longer active.");
  assertRunMayAct(db(), id);
  const resume = entry.pauseTimeout();
  let resumeParent: (() => void) | undefined;
  try { resumeParent = active().get(delegatedParentRun(id) ?? "")?.restForTeammate(); } catch (error) { resume(); throw error; }
  return { signal: entry.controller.signal, resume: () => { resume(); resumeParent?.(); } };
}

export function stopRun(id: string, reason = "Stopped by the user."): AgentRun | null {
  const stored = getRun(id);
  if (stored?.status === "running" && !active().has(id)) throw new Error("This run belongs to another app process. Stop it in that window.");
  for (const runId of requestRunCancellation(db(), id, reason)) {
    active().get(runId)?.controller.abort(new DOMException(reason, "AbortError"));
    cancelRunLearning({ runId });
  }
  // A terminal/missing durable row must not leave an owned controller alive
  // during disposal. This cannot rewrite an already committed terminal state.
  active().get(id)?.controller.abort(new DOMException(reason, "AbortError"));
  cancelRunLearning({ runId: id });
  return getRun(id);
}

/** The recorded reason of a run that ended because the app was closed (./restartContinuations.ts goes by it). */
const APP_CLOSING = "The app is closing.";
/** The chats whose newest run ended because the app was closed or died, or that one run if it is such a one. */
export const chatsEndedWithApp = (runId?: string) => runsEndedWithApp(APP_CLOSING, runId);
/** Stops every run of this process and returns how many there were. The reason is recorded with each. */
export function stopAllRuns(reason = APP_CLOSING): number {
  const running = [...active().values()];
  for (const entry of running) stopRun(entry.run.id, reason);
  cancelRunLearning();
  return running.length;
}

(globalThis as typeof globalThis & { __sparkChatStopRuns?: () => void }).__sparkChatStopRuns = stopAllRuns;

const BACKUP_REMOVAL_GRACE_MS = 30_000;
async function shutdown() {
  const quitting = Date.now();
  log("info", "app.shutdown", { activeRuns: active().size });
  (globalThis as typeof globalThis & { __sparkStopScheduler?: () => void }).__sparkStopScheduler?.();
  stopAllRuns();
  const { stopModelDownloads } = await import("../models/modelLibrary");
  await stopModelDownloads();
  const deadline = Date.now() + 10000;
  while ((active().size || pendingRunLearning()) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  // A chat deleted within its Undo time, from a window that has just closed (lib/storage/heldDeletions.ts). After the runs:
  // the deletion refuses a chat whose task is still running.
  try { const { deleteHeldChats } = await import("../storage/heldDeletions"); await deleteHeldChats(quitting); } catch { /* The chat stays, as before. */ }
  // A removal from the backups, asked for by one of those or still at work, runs on a worker thread (lib/storage/dbBackup.ts).
  // It gets a while to finish; what it has not finished by then, the next start does.
  try {
    const { settleBackupRemoval } = await import("../storage/dbBackup");
    await Promise.race([settleBackupRemoval(), new Promise(resolve => setTimeout(resolve, BACKUP_REMOVAL_GRACE_MS).unref())]);
  } catch { /* The next start finishes it. */ }
  // A run that did not end in time still loses its background processes before the app goes.
  const { stopAllBackgroundCommands } = await import("../tools/backgroundCommands");
  await stopAllBackgroundCommands();
  const { disconnectMcp } = await import("../integrations/mcpServers");
  await disconnectMcp();
}
(globalThis as typeof globalThis & { __sparkChatShutdown?: () => Promise<void> }).__sparkChatShutdown = shutdown;
