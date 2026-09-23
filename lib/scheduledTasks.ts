import { addMessage, createConversation, db, getRun, newId, recoverInterruptedRuns } from "./db";
import { beginRun, stopRun } from "./runs";
import { executeRun } from "./execution";
import { resolveEndpoint } from "./provider";
import { ensureWorkspace, workspaceRoot } from "./workspace";
import { localModelChanging } from "./localModels";
import type { ScheduledTask } from "./taskTypes";
import { getBot } from "./bots";
import { nextCron } from "./cronSchedule";
import { pinGoogleTaskAccounts, bindGoogleTaskConversation } from "./googleWorkspacePolicy";
import { describeError, log } from "./log";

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
  return { name, prompt, model, endpoint: endpoint.id, next, interval, cron, timezone, botId };
}
export function createTask(input: Record<string, unknown>) {
  if (scheduledTasks().length >= 100) throw new Error("The task library is full. Remove a task first.");
  const value = taskInput(input);
  // Capture the selected workspace now; later settings changes must not redirect a task.
  const workspace = ensureWorkspace(workspaceRoot());
  const id = newId();
  db().prepare(`INSERT INTO scheduled_tasks (id,name,prompt,workspace,endpoint,model,next_run,interval_minutes,created,cron,timezone,bot_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, value.name, value.prompt, workspace, value.endpoint, value.model, value.next, value.interval, Date.now(), value.cron, value.timezone, value.botId);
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
    db().prepare(`UPDATE scheduled_tasks SET name=?,prompt=?,endpoint=?,model=?,next_run=?,interval_minutes=?,cron=?,timezone=?,bot_id=? WHERE id=?`)
      .run(value.name, value.prompt, value.endpoint, value.model, sameTiming ? task.next_run : value.next, value.interval, value.cron, value.timezone, value.botId, id);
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
      else db().prepare("UPDATE scheduled_tasks SET enabled=1, next_run=?, last_error='' WHERE id=?")
        .run(task.cron ? nextCron(task.cron, task.timezone, Date.now()) : Math.max(Date.now(), task.next_run), id);
    } else throw new Error("Unknown task action.");
    db().exec("COMMIT");
  } catch (error) { db().exec("ROLLBACK"); throw error; }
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
    const conversation = createConversation(`Task: ${task.name}`, getBot(task.bot_id).id);
    bindGoogleTaskConversation(task.id, conversation.id);
    entry = beginRun(conversation.id, ensureWorkspace(task.workspace), task.endpoint, task.model);
    addMessage(conversation.id, "user", task.prompt, { runId: entry.run.id });
    const recurring = Boolean(task.cron || task.interval_minutes);
    const next = recurring && task.enabled && task.next_run <= now ? task.cron ? nextCron(task.cron, task.timezone, now) : now + task.interval_minutes * 60000 : task.next_run;
    db().prepare("INSERT INTO scheduled_task_runs VALUES (?,?)").run(task.id, entry.run.id);
    db().prepare("UPDATE scheduled_tasks SET active_run=?,last_run=?,last_error='',next_run=?,enabled=?,run_requested=0 WHERE id=?")
      .run(entry.run.id, entry.run.id, next, recurring ? task.enabled : 0, task.id);
    db().exec("COMMIT");
    log("info", "task.claimed", { taskId: task.id, runId: entry.run.id, conversationId: conversation.id, botId: task.bot_id, endpoint: task.endpoint, model: task.model });
    return entry;
  } catch (error) {
    db().exec("ROLLBACK"); entry?.dispose();
    db().prepare("UPDATE scheduled_tasks SET enabled=0,run_requested=0,last_error=? WHERE id=?").run(String(error), id);
    log("error", "task.claim_failed", { taskId: id, ...describeError(error) });
    return null;
  }
}

function reconcileTasks() {
  for (const task of scheduledTasks()) {
    if (!task.active_run) continue;
    const run = getRun(task.active_run);
    if (run?.status === "running") continue;
    const completed = run?.status === "completed";
    if (!completed) log("warn", "task.paused", { taskId: task.id, runId: task.active_run, status: run?.status ?? "missing", error: (run?.error || "").slice(0, 300) });
    db().prepare("UPDATE scheduled_tasks SET active_run=NULL,enabled=CASE WHEN ? THEN enabled ELSE 0 END,last_error=? WHERE id=? AND active_run=?")
      .run(completed ? 1 : 0, completed ? "" : (run?.error || `Last run ${run?.status ?? "missing"}. Review it before resuming.`), task.id, task.active_run);
  }
}
const shared = globalThis as typeof globalThis & {
  sparkTaskTimer?: ReturnType<typeof setInterval>; sparkTaskStopped?: boolean;
  sparkTaskJobs?: Set<Promise<unknown>>; __sparkStopScheduler?: () => void;
};
export function tickTasks(now = Date.now()) {
  if (shared.sparkTaskStopped) return;
  recoverInterruptedRuns();
  reconcileTasks();
  const due = (task: ScheduledTask) => Math.min(task.run_requested || Infinity, task.enabled ? task.next_run : Infinity);
  for (const task of scheduledTasks().sort((a, b) => due(a) - due(b) || a.created - b.created)) {
    const entry = claimTask(task.id, now);
    if (!entry) continue;
    const jobs = shared.sparkTaskJobs ??= new Set();
    const work = executeRun(entry).catch(error => {
      log("error", "task.run_failed", { taskId: task.id, runId: entry.run.id, ...describeError(error) });
      db().prepare("UPDATE scheduled_tasks SET enabled=0,last_error=? WHERE id=?").run(String(error), task.id);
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
  shared.sparkTaskTimer = setInterval(() => { try { tickTasks(); } catch (error) { console.error("Task scheduler:", String(error)); log("error", "task.tick_failed", describeError(error)); } }, 5000);
  shared.sparkTaskTimer.unref();
  shared.__sparkStopScheduler = stopScheduler;
}
export function stopScheduler() {
  shared.sparkTaskStopped = true;
  clearInterval(shared.sparkTaskTimer); shared.sparkTaskTimer = undefined;
}
export async function settleTasks() { await Promise.allSettled([...(shared.sparkTaskJobs ?? [])]); }
