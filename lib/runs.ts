import { db, getRun, getConversation, insertRun, listRuns, newId, repairInterruptedCalls } from "./db";
import { getBot } from "./bots";
import { harnessSettings } from "./harnessSettings";
import type { AgentRun } from "./types";
import { bindRunToTask, resumeTaskOwner } from "./taskCoordinator";
import { taskTransaction } from "./taskSchema";
import { log } from "./log";
import { codingParentRun } from "./codingOrchestrationState";
import { cancelRunLearning, pendingRunLearning } from "./runLearning";
import { assertRunMayAct, requestRunCancellation } from "./runLifecycle";
import { remoteModelPolicy, withRemoteConversationPolicy } from "./remoteModelPolicy";

type ActiveRun = { run: AgentRun; controller: AbortController; dispose: () => void; pauseTimeout: () => () => void; remainingMs: () => number };
const shared = globalThis as typeof globalThis & { sparkChatRuns?: Map<string, ActiveRun> };
const active = () => shared.sparkChatRuns ??= new Map();

export function activeRun(conversationId: string): AgentRun | undefined {
  return [...active().values()].find(entry => entry.run.conversation_id === conversationId)?.run
    ?? listRuns(conversationId).find(run => run.status === "running");
}

export function beginRun(conversationId: string, workspace: string, endpoint: string, model: string, maxSeconds?: number, taskOptions: { resume?: boolean; parentRunId?: string; botId?: string } = {}): ActiveRun {
  return withRemoteConversationPolicy(conversationId, () => {
  db();
  if (activeRun(conversationId)) throw new Error("This conversation already has a running agent.");
  if (taskOptions.parentRunId) assertRunMayAct(db(), taskOptions.parentRunId);
  if (db().prepare("SELECT 1 FROM delegated_runs d JOIN runs r ON r.id=d.run_id WHERE r.conversation_id=? LIMIT 1").get(conversationId)) {
    throw new Error("Delegated worker chats are read-only. Continue the parent task instead.");
  }
  repairInterruptedCalls(conversationId);
  const bot = getBot(taskOptions.botId ?? (taskOptions.resume ? resumeTaskOwner(conversationId) : undefined) ?? getConversation(conversationId)?.bot_id);
  if (remoteModelPolicy()) { endpoint = bot.endpoint; model = bot.model; }
  const run: AgentRun = {
    id: newId(), conversation_id: conversationId, workspace, endpoint, model,
    status: "running", started: Date.now(), ended: null, error: "", stats: "",
    bot_snapshot: JSON.stringify(bot),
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
  const entry: ActiveRun = { run, controller, dispose: () => { clearTimeout(timer); active().delete(run.id); },
    remainingMs: () => Math.max(0, paused ? remaining : deadline - Date.now()),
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
  });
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

/** User review time does not consume the agent's execution budget. */
export function pauseRunForApproval(id: string): { signal: AbortSignal; resume: () => void } {
  const entry = active().get(id);
  if (!entry || entry.controller.signal.aborted) throw new Error("This run cannot request approval because it is no longer active.");
  assertRunMayAct(db(), id);
  const parentId = codingParentRun(id), parent = parentId ? active().get(parentId) : undefined;
  const resume = entry.pauseTimeout();
  let resumeParent: (() => void) | undefined;
  try { resumeParent = parent?.pauseTimeout(); } catch (error) { resume(); throw error; }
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

export function stopAllRuns() {
  for (const entry of active().values()) stopRun(entry.run.id, "The app is closing.");
  cancelRunLearning();
}

(globalThis as typeof globalThis & { __sparkChatStopRuns?: () => void }).__sparkChatStopRuns = stopAllRuns;

const BACKUP_REMOVAL_GRACE_MS = 30_000;
async function shutdown() {
  const quitting = Date.now();
  log("info", "app.shutdown", { activeRuns: active().size });
  (globalThis as typeof globalThis & { __sparkStopScheduler?: () => void }).__sparkStopScheduler?.();
  await (globalThis as typeof globalThis & { __sparkStopRemoteControl?: () => Promise<void> }).__sparkStopRemoteControl?.();
  stopAllRuns();
  const { stopModelDownloads } = await import("./modelLibrary");
  await stopModelDownloads();
  const deadline = Date.now() + 10000;
  while ((active().size || pendingRunLearning()) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
  // A chat deleted within its Undo time, from a window that has just closed (lib/heldDeletions.ts). After the runs:
  // the deletion refuses a chat whose task is still running.
  try { const { deleteHeldChats } = await import("./heldDeletions"); await deleteHeldChats(quitting); } catch { /* The chat stays, as before. */ }
  // A removal from the backups, asked for by one of those or still at work, runs on a worker thread (lib/dbBackup.ts).
  // It gets a while to finish; what it has not finished by then, the next start does.
  try {
    const { settleBackupRemoval } = await import("./dbBackup");
    await Promise.race([settleBackupRemoval(), new Promise(resolve => setTimeout(resolve, BACKUP_REMOVAL_GRACE_MS).unref())]);
  } catch { /* The next start finishes it. */ }
  // A run that did not end in time still loses its background processes before the app goes.
  const { stopAllBackgroundCommands } = await import("./backgroundCommands");
  await stopAllBackgroundCommands();
  const { disconnectMcp } = await import("./mcpServers");
  await disconnectMcp();
}
(globalThis as typeof globalThis & { __sparkChatShutdown?: () => Promise<void> }).__sparkChatShutdown = shutdown;
