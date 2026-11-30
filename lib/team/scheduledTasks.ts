import { backupDatabaseIfDue, resumeBackupRemoval } from "../storage/dbBackup";
import { drainQueuedContinuations, stopQueuedContinuations } from "../agent/queuedContinuations";
import { addMessage, createConversation, db, getConversation, getRun, newId, recoverInterruptedRuns } from "../storage/db";
import { saveContract, savePlan, saveVerification } from "../storage/db";
import { activeRun, beginRun, stopRun } from "../agent/runs";
import { executeRun } from "../agent/execution";
import { resolveEndpoint } from "../models/provider";
import { ensureWorkspace, workspaceRoot } from "../tools/workspace";
import { llamaPort, localModelChanging, localServerState } from "../models/localModels";
import { classifyFailure } from "../tools/failures";
import type { ScheduledRunInfo, ScheduledTask } from "./taskTypes";
import { getBot } from "./bots";
import { nextCron } from "./cronSchedule";
import { pinGoogleTaskAccounts, bindGoogleTaskConversation } from "../integrations/googleWorkspacePolicy";
import { describeError, log } from "../platform/log";
import { expirePendingApprovals } from "../tools/toolApprovals";

export function scheduledTasks(): ScheduledTask[] {
  return db().prepare("SELECT * FROM scheduled_tasks ORDER BY created DESC, id").all() as ScheduledTask[];
}
export function taskHistory(id: string) {
  return db().prepare(`SELECT r.* FROM scheduled_task_runs t JOIN runs r ON r.id=t.run_id WHERE t.task_id=? ORDER BY r.started DESC LIMIT 20`).all(id);
}
function taskInput(input: Record<string, unknown>) {
  const text = (key: string, max: number) => {
    const value = input[key];
    if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`Enter a valid ${key} (up to ${max} characters).`);
    return value.trim();
  };
  const name = text("name", 100), prompt = text("prompt", 20000), model = text("model", 300);
  const endpoint = resolveEndpoint(text("endpoint", 100));
  const cron = input.cron === undefined ? "" : typeof input.cron === "string" ? input.cron.trim().replace(/\s+/g, " ") : "invalid";
  const timezone = input.timezone === undefined ? "UTC" : text("timezone", 100);
  const botId = getBot(input.bot_id === undefined ? undefined : text("bot_id", 100)).id;
  const next = cron ? nextCron(cron, timezone, Date.now()) : input.next_run, interval = input.interval_minutes;
  if (typeof next !== "number" || !Number.isSafeInteger(next) || (!cron && (next < Date.now() - 60000 || next > Date.now() + 366 * 86400000))) throw new Error("Choose a start time within the next year.");
  if (typeof interval !== "number" || !Number.isInteger(interval) || (interval !== 0 && (interval < 5 || interval > 525600))) throw new Error("Repeat interval must be zero (once), or 5 to 525600 minutes.");
  if (cron && interval) throw new Error("Choose either cron or an interval, not both.");
  // Only the literal true of the task editor's checkbox turns it on: a task a bot schedules (lib/team/agentScheduling.ts)
  // passes named fields and never this one.
  const unattended = input.unattended_commands === true ? 1 : 0;
  return { name, prompt, model, endpoint: endpoint.id, next, interval, cron, timezone, botId, unattended };
}
export function createTask(input: Record<string, unknown>) {
  if (scheduledTasks().length >= 100) throw new Error("The task library is full. Remove a task first.");
  const value = taskInput(input);
  // Capture the selected workspace now; later settings changes must not redirect a task.
  const workspace = ensureWorkspace(workspaceRoot());
  const id = newId();
  db().prepare(`INSERT INTO scheduled_tasks (id,name,prompt,workspace,endpoint,model,next_run,interval_minutes,created,cron,timezone,bot_id,unattended_commands)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, value.name, value.prompt, workspace, value.endpoint, value.model, value.next, value.interval, Date.now(), value.cron, value.timezone, value.botId, value.unattended);
  pinGoogleTaskAccounts(id, value.botId);
  return scheduledTasks().find(task => task.id === id)!;
}
export function updateTask(id: string, input: Record<string, unknown>) {
  db().exec("BEGIN IMMEDIATE");
  try {
    const task = scheduledTasks().find(item => item.id === id);
    if (!task) throw new Error("No such task.");
    if (task.active_run || task.run_requested) throw new Error("Stop or cancel this task before editing it.");
    // An unchanged past start time is valid when only editing instructions.
    const value = taskInput({ ...input, next_run: input.next_run === task.next_run ? Math.max(Date.now(), task.next_run) : input.next_run });
    const sameTiming = value.cron === task.cron && value.timezone === task.timezone && value.interval === task.interval_minutes && (value.cron || input.next_run === task.next_run);
    db().prepare(`UPDATE scheduled_tasks SET name=?,prompt=?,endpoint=?,model=?,next_run=?,interval_minutes=?,cron=?,timezone=?,bot_id=?,unattended_commands=?
      WHERE id=?`)
      .run(value.name, value.prompt, value.endpoint, value.model, sameTiming ? task.next_run : value.next, value.interval, value.cron, value.timezone, value.botId, value.unattended, id);
    pinGoogleTaskAccounts(id, value.botId);
    db().exec("COMMIT");
  } catch (error) { db().exec("ROLLBACK"); throw error; }
}
export function changeTask(id: string, action: "pause" | "resume" | "run" | "stop" | "delete") {
  db().exec("BEGIN IMMEDIATE");
  try {
    const task = scheduledTasks().find(task => task.id === id);
    if (!task) throw new Error("No such task.");
    if (action === "stop") {
      if (task.active_run) stopRun(task.active_run);
      db().prepare("UPDATE scheduled_tasks SET enabled=0,run_requested=0 WHERE id=?").run(id);
    } else if (action === "delete") {
      if (task.active_run && getRun(task.active_run)?.status === "running") throw new Error("Stop this task before deleting it.");
      db().prepare("DELETE FROM scheduled_tasks WHERE id=?").run(id);
    } else if (action === "pause") db().prepare("UPDATE scheduled_tasks SET enabled=0,run_requested=0 WHERE id=?").run(id);
    else if (action === "resume" || action === "run") {
      if (task.active_run) throw new Error("This task already has an active run.");
      if (action === "run") db().prepare("UPDATE scheduled_tasks SET run_requested=?,last_error='' WHERE id=?").run(Date.now(), id);
      else db().prepare("UPDATE scheduled_tasks SET enabled=1, next_run=?, last_error='', consecutive_failures=0 WHERE id=?")
        .run(task.cron ? nextCron(task.cron, task.timezone, Date.now()) : Math.max(Date.now(), task.next_run), id);
    } else throw new Error("Unknown task action.");
    db().exec("COMMIT");
  } catch (error) { db().exec("ROLLBACK"); throw error; }
}

/**
 * The chat a task's occurrences share: the one its last run is in, while that chat exists and still belongs to the
 * task's bot (a handoff gives a chat to another bot, and an edit can give the task another one). Owner's decision of
 * 2026-11-29: until then every occurrence opened a chat of its own, one more in the list for each day of a daily task.
 */
function taskChat(task: ScheduledTask) {
  const last = task.last_run ? getRun(task.last_run) : null;
  const chat = last ? getConversation(last.conversation_id) : null;
  return chat && chat.bot_id === getBot(task.bot_id).id ? chat : null;
}

/** SQLite's write transaction makes claims atomic across server instances.
 * Persist the occurrence and next date before contacting any model. */
function claimTask(id: string, now: number) {
  db().exec("BEGIN IMMEDIATE");
  let entry: ReturnType<typeof beginRun> | undefined;
  try {
    const task = db().prepare("SELECT * FROM scheduled_tasks WHERE id=? AND ((enabled=1 AND next_run<=?) OR run_requested>0) AND active_run IS NULL").get(id, now) as ScheduledTask | undefined;
    if (!task) { db().exec("COMMIT"); return null; }
    // One scheduled task at a time keeps local inference and shared writes predictable.
    if (db().prepare("SELECT 1 FROM scheduled_tasks t JOIN runs r ON r.id=t.active_run WHERE r.status='running'").get()) { db().exec("COMMIT"); return null; }
    const endpoint = resolveEndpoint(task.endpoint);
    if (localModelChanging(endpoint.baseUrl)) { db().exec("COMMIT"); return null; }
    const chat = taskChat(task);
    // A run is working in the task's chat (a follow-up the user sent there, or its Continue): a chat has one run at a
    // time, so the occurrence waits for it and stays due, rather than open a second chat.
    if (chat && activeRun(chat.id)) { db().exec("COMMIT"); return null; }
    const conversation = chat ?? createConversation(`Task: ${task.name}`, getBot(task.bot_id).id);
    bindGoogleTaskConversation(task.id, conversation.id);
    // The run is told when the previous occurrence started, so it can cover the period since then.
    const previous = db().prepare("SELECT r.started FROM scheduled_task_runs t JOIN runs r ON r.id=t.run_id WHERE t.task_id=? ORDER BY r.started DESC LIMIT 1").get(task.id) as { started: number } | undefined;
    entry = beginRun(conversation.id, ensureWorkspace(task.workspace), task.endpoint, task.model);
    // As for any new request in an existing chat (app/api/chat/route.ts): the previous occurrence's contract, plan and
    // verification are about its work, not this one's.
    if (chat) { saveContract(conversation.id, null); savePlan(conversation.id, []); saveVerification(conversation.id, null); }
    addMessage(conversation.id, "user", task.prompt, { runId: entry.run.id });
    const recurring = Boolean(task.cron || task.interval_minutes);
    const next = recurring && task.enabled && task.next_run <= now ? task.cron ? nextCron(task.cron, task.timezone, now) : now + task.interval_minutes * 60000 : task.next_run;
    db().prepare("INSERT INTO scheduled_task_runs VALUES (?,?)").run(task.id, entry.run.id);
    db().prepare("UPDATE scheduled_tasks SET active_run=?,last_run=?,last_error='',next_run=?,enabled=?,run_requested=0 WHERE id=?")
      .run(entry.run.id, entry.run.id, next, recurring ? task.enabled : 0, task.id);
    db().exec("COMMIT");
    log("info", "task.claimed", { taskId: task.id, runId: entry.run.id, conversationId: conversation.id, sameChat: Boolean(chat), botId: task.bot_id, endpoint: task.endpoint, model: task.model });
    const info: ScheduledRunInfo = { name: task.name, recurring, intervalMinutes: task.interval_minutes, cron: task.cron, timezone: task.timezone, startedAt: entry.run.started, previousRunAt: previous?.started ?? null };
    return { entry, info };
  } catch (error) {
    db().exec("ROLLBACK"); entry?.dispose();
    db().prepare("UPDATE scheduled_tasks SET enabled=0,run_requested=0,last_error=? WHERE id=?").run(String(error), id);
    log("error", "task.claim_failed", { taskId: id, ...describeError(error) });
    return null;
  }
}

/** Failed runs in a row before a recurring schedule pauses itself. */
export const SCHEDULE_FAILURE_LIMIT = 3;
/**
 * A finished run either delivered an answer (completed, including an answer Jev
 * could not verify, or needs_review: the answer reached the user with a flag) or
 * it did not. A one-time task pauses on its first failure; a recurring one after
 * three in a row, so one sleeping laptop does not silence an hourly digest.
 */
function reconcileTasks() {
  for (const task of scheduledTasks()) {
    if (!task.active_run) continue;
    const run = getRun(task.active_run);
    if (run?.status === "running") continue;
    const delivered = run?.status === "completed" || run?.status === "needs_review";
    const recurring = Boolean(task.cron || task.interval_minutes);
    const failures = delivered ? 0 : task.consecutive_failures + 1;
    const pause = !delivered && (!recurring || failures >= SCHEDULE_FAILURE_LIMIT);
    const status = run?.status ?? "missing", reason = (run?.error || "").slice(0, 300).replace(/\.\s*$/, "");
    if (!delivered) log(pause ? "warn" : "info", pause ? "task.paused" : "task.run_failed_once", { taskId: task.id, runId: task.active_run, status, failures, error: reason });
    const message = delivered ? "" : pause
      ? (run?.error || `Last run ${status}. Review it before resuming.`)
      : `Last run ${status}${reason ? `: ${reason}` : ""}. ${SCHEDULE_FAILURE_LIMIT - failures} more failure${SCHEDULE_FAILURE_LIMIT - failures === 1 ? "" : "s"} in a row will pause this schedule.`;
    db().prepare("UPDATE scheduled_tasks SET active_run=NULL,consecutive_failures=?,enabled=CASE WHEN ? THEN 0 ELSE enabled END,last_error=? WHERE id=? AND active_run=?")
      .run(failures, pause ? 1 : 0, message, task.id, task.active_run);
    // A schedule that stops itself is the one thing nobody is watching for: the point of an unattended
    // task is that you are not looking at the Tasks panel where it says "Paused". The desktop shell
    // turns this into a notification; everywhere else it stays what it was, a line in the log.
    if (pause) taskPaused({ name: task.name, reason: message });
  }
}
/**
 * Told to the desktop shell, which decides whether to notify (electron/main.js). Nothing here depends on
 * Electron: under `next dev`, in a test or on a server this is simply absent and the pause is logged as before.
 */
function taskPaused(paused: { name: string; reason: string }) {
  try { (globalThis as { __sparkChatTaskPaused?: (paused: { name: string; reason: string }) => void }).__sparkChatTaskPaused?.(paused); }
  catch { /* A notification that cannot be shown must never hold up the scheduler. */ }
}

const shared = globalThis as typeof globalThis & {
  sparkTaskTimer?: ReturnType<typeof setInterval>; sparkTaskStopped?: boolean;
  sparkTaskJobs?: Set<Promise<unknown>>; __sparkStopScheduler?: () => void;
  sparkLocalProbe?: { at: number; running: boolean }; sparkLocalProbeBusy?: boolean; sparkEngineCheckBusy?: boolean;
};

/** Often enough that a model which died is noticed while the user works, rarely enough to stay free. */
const PROBE_EVERY_MS = 30_000;
/** Older than this says nothing about now, and silence is never read as "the server is down". */
const PROBE_FRESH_MS = 60_000;

/**
 * Nothing else asks after the local server unless Settings is open on it, so a model that stopped is discovered when
 * the user next looks rather than when it happens. `localServerState` already reports the loss once and reads the
 * server's own build and window (lib/models/localModels.ts); calling it here is what makes that reporting happen with
 * Settings closed, and leaves an answer for the claim below.
 */
function refreshLocalServer(now: number) {
  if (shared.sparkLocalProbeBusy) return;
  const probe = shared.sparkLocalProbe;
  if (probe && now - probe.at < PROBE_EVERY_MS) return;
  shared.sparkLocalProbeBusy = true;
  void localServerState()
    .then(state => { shared.sparkLocalProbe = { at: Date.now(), running: state.running }; })
    .catch(error => log("warn", "local_model.probe_failed", describeError(error)))
    .finally(() => { shared.sparkLocalProbeBusy = false; });
}

/**
 * The engine itself, once a day. Upstream ships several builds a day, so this is not about being newest: it is so that
 * an install left behind for months is said somewhere the user passes, instead of being found by accident. Imported
 * here rather than at the top, because lib/models/nativeRuntime.ts reaches the tool catalog through its own dynamic imports.
 */
function refreshEngineBuild(now: number) {
  if (shared.sparkEngineCheckBusy) return;
  shared.sparkEngineCheckBusy = true;
  void import("../models/nativeRuntime")
    .then(({ checkEngineUpdate }) => checkEngineUpdate(now))
    .catch(error => log("warn", "runtime.check_failed", describeError(error)))
    .finally(() => { shared.sparkEngineCheckBusy = false; });
}

/** Only a recent probe that found nothing counts. Without one, the task is claimed exactly as it was before. */
function localServerDown(baseUrl: string, now: number) {
  const probe = shared.sparkLocalProbe;
  if (!probe || probe.running || now - probe.at > PROBE_FRESH_MS) return false;
  try {
    const url = new URL(baseUrl);
    return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && Number(url.port) === llamaPort();
  } catch { return false; }
}
export function tickTasks(now = Date.now()) {
  if (shared.sparkTaskStopped) return;
  // The scheduler's tick is the app's regular heartbeat, which is what a daily copy needs: it costs nothing on the
  // ticks where nothing is due, and an app opened once a day keeps a week of its conversations behind it.
  backupDatabaseIfDue(now);
  recoverInterruptedRuns();
  expirePendingApprovals(now);
  reconcileTasks();
  void drainQueuedContinuations().catch(error => log("warn", "steering.tick_failed", describeError(error)));
  refreshLocalServer(now);
  refreshEngineBuild(now);
  const due = (task: ScheduledTask) => Math.min(task.run_requested || Infinity, task.enabled ? task.next_run : Infinity);
  for (const task of scheduledTasks().sort((a, b) => due(a) - due(b) || a.created - b.created)) {
    // A task whose model is not loaded is left where it is rather than started and failed: its occurrence is not
    // consumed, nothing is written, and it runs by itself when the model is back.
    if (localServerDown(resolveEndpoint(task.endpoint).baseUrl, now)) { log("info", "task.waiting_for_model", { taskId: task.id }); continue; }
    const claimed = claimTask(task.id, now);
    if (!claimed) continue;
    const { entry, info } = claimed;
    const jobs = shared.sparkTaskJobs ??= new Set();
    const work = executeRun(entry, undefined, { scheduled: info }).catch(error => {
      const detail = String(error);
      log("error", "task.run_failed", { taskId: task.id, runId: entry.run.id, ...describeError(error) });
      // A service that was not there is not a reason to throw the schedule away: the task keeps its next occurrence
      // and says what happened. Everything else still disables it, because a task that cannot work should not keep
      // trying on its own.
      if (classifyFailure(detail).class === "transient") db().prepare("UPDATE scheduled_tasks SET last_error=? WHERE id=?").run(detail, task.id);
      else db().prepare("UPDATE scheduled_tasks SET enabled=0,last_error=? WHERE id=?").run(detail, task.id);
    }).finally(() => { jobs.delete(work); reconcileTasks(); });
    jobs.add(work);
    break;
  }
}
/** Whether the interval that claims due tasks is armed in this process (Diagnostics). */
export function schedulerRunning() { return Boolean(shared.sparkTaskTimer) && !shared.sparkTaskStopped; }
export function startScheduler() {
  if (shared.sparkTaskTimer || shared.sparkTaskStopped) return;
  db();
  // Before the first tick's daily copy: what a removal from the backups left when the app quit in its middle.
  resumeBackupRemoval();
  shared.sparkTaskTimer = setInterval(() => { try { tickTasks(); } catch (error) { console.error("Task scheduler:", String(error)); log("error", "task.tick_failed", describeError(error)); } }, 5000);
  shared.sparkTaskTimer.unref();
  shared.__sparkStopScheduler = stopScheduler;
}
export function stopScheduler() {
  shared.sparkTaskStopped = true;
  stopQueuedContinuations();
  clearInterval(shared.sparkTaskTimer); shared.sparkTaskTimer = undefined;
}
export async function settleTasks() { await Promise.allSettled([...(shared.sparkTaskJobs ?? [])]); }
