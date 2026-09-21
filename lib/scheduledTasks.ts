import { addMessage, createConversation, db, getRun, newId, recoverInterruptedRuns } from "./db";
import { beginRun, stopRun } from "./runs";
import { executeRun } from "./execution";
import { resolveEndpoint } from "./provider";
import { ensureWorkspace, workspaceRoot } from "./workspace";
import { localModelChanging } from "./localModels";
import type { ScheduledTask } from "./taskTypes";

export function scheduledTasks(): ScheduledTask[] {
  return db().prepare("SELECT * FROM scheduled_tasks ORDER BY created DESC, id").all() as ScheduledTask[];
}
export function taskHistory(id: string) {
  return db().prepare(`SELECT r.* FROM scheduled_task_runs t JOIN runs r ON r.id=t.run_id WHERE t.task_id=? ORDER BY r.started DESC LIMIT 20`).all(id);
}
export function createTask(input: Record<string, unknown>) {
  if (scheduledTasks().length >= 100) throw new Error("The task library is full. Remove a task first.");
  const text = (key: string, max: number) => {
    const value = input[key];
    if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`Enter a valid ${key} (up to ${max} characters).`);
    return value.trim();
  };
  const name = text("name", 100), prompt = text("prompt", 20000), model = text("model", 300);
  const endpoint = resolveEndpoint(text("endpoint", 100));
  const next = input.next_run, interval = input.interval_minutes;
  if (typeof next !== "number" || !Number.isSafeInteger(next) || next < Date.now() - 60000 || next > Date.now() + 366 * 86400000) throw new Error("Choose a start time within the next year.");
  if (typeof interval !== "number" || !Number.isInteger(interval) || (interval !== 0 && (interval < 5 || interval > 525600))) throw new Error("Repeat interval must be zero (once), or 5 to 525600 minutes.");
  // Capture the selected workspace now; later settings changes must not redirect a task.
  const workspace = ensureWorkspace(workspaceRoot());
  const id = newId();
  db().prepare(`INSERT INTO scheduled_tasks (id,name,prompt,workspace,endpoint,model,next_run,interval_minutes,created) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(id, name, prompt, workspace, endpoint.id, model, next, interval, Date.now());
  return scheduledTasks().find(task => task.id === id)!;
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
        .run(Math.max(Date.now(), task.next_run), id);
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
    const conversation = createConversation(`Task: ${task.name}`);
    entry = beginRun(conversation.id, ensureWorkspace(task.workspace), task.endpoint, task.model);
    addMessage(conversation.id, "user", task.prompt, { runId: entry.run.id });
    const next = task.interval_minutes && task.enabled && task.next_run <= now ? now + task.interval_minutes * 60000 : task.next_run;
    db().prepare("INSERT INTO scheduled_task_runs VALUES (?,?)").run(task.id, entry.run.id);
    db().prepare("UPDATE scheduled_tasks SET active_run=?,last_run=?,last_error='',next_run=?,enabled=?,run_requested=0 WHERE id=?")
      .run(entry.run.id, entry.run.id, next, task.interval_minutes ? task.enabled : 0, task.id);
    db().exec("COMMIT");
    return entry;
  } catch (error) {
    db().exec("ROLLBACK"); entry?.dispose();
    db().prepare("UPDATE scheduled_tasks SET enabled=0,run_requested=0,last_error=? WHERE id=?").run(String(error), id);
    return null;
  }
}

function reconcileTasks() {
  for (const task of scheduledTasks()) {
    if (!task.active_run) continue;
    const run = getRun(task.active_run);
    if (run?.status === "running") continue;
    const completed = run?.status === "completed";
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
      db().prepare("UPDATE scheduled_tasks SET enabled=0,last_error=? WHERE id=?").run(String(error), task.id);
    }).finally(() => { jobs.delete(work); reconcileTasks(); });
    jobs.add(work);
    break;
  }
}
export function startScheduler() {
  if (shared.sparkTaskTimer || shared.sparkTaskStopped) return;
  db();
  shared.sparkTaskTimer = setInterval(() => { try { tickTasks(); } catch (error) { console.error("Task scheduler:", String(error)); } }, 5000);
  shared.sparkTaskTimer.unref();
  shared.__sparkStopScheduler = stopScheduler;
}
export function stopScheduler() {
  shared.sparkTaskStopped = true;
  clearInterval(shared.sparkTaskTimer); shared.sparkTaskTimer = undefined;
}
export async function settleTasks() { await Promise.allSettled([...(shared.sparkTaskJobs ?? [])]); }
