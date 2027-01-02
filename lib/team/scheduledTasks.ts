import { backupDatabaseIfDue, resumeBackupRemoval } from "../storage/dbBackup";
import { drainQueuedContinuations, stopQueuedContinuations } from "../agent/queuedContinuations";
import { continueChatsAfterRestart } from "../agent/restartContinuations";
import { addMessage, createConversation, db, getConversation, getJudgment, getRun, newId, recoverInterruptedRuns, saveVerification } from "../storage/db";
import { continueCarriedReport, lastDeliveredTaskRun, listMessages, listRuns, saveCarriedReport } from "../storage/db";
import { allowedTaskCommands, forgetTaskCommands, releaseTaskCommands, taskCommandHold } from "../storage/db";
import { storedFiles } from "../tools/taskCommands";
import { allowedForTask } from "../tools/untrustedContent";
import { harnessSettings } from "../storage/harnessSettings";
import { keepRecordedMoments } from "../review/recordedMoments";
import { appendTaskEvent } from "../storage/taskSchema";
import { operationsForRun } from "../tools/toolOperations";
import { continuationBrief } from "../review/reviewPresentation";
import { CONTINUE_PROMPT } from "../agent/continuePrompt";
import { beginTaskInChat, taskContext } from "./taskCoordinator";
import type { AgentRun } from "../types";
import { beginRun, stopRun } from "../agent/runs";
import { executeRun } from "../agent/execution";
import { resolveEndpoint } from "../models/provider";
import { ensureWorkspace, workspaceRoot } from "../tools/workspace";
import { llamaPort, localModelChanging, localServerState } from "../models/localModels";
import { classifyFailure } from "../tools/failures";
import type { ScheduledRunInfo, ScheduledTask } from "./taskTypes";
import { getBot } from "./bots";
import { nextCron } from "./cronSchedule";
import { pinGoogleTaskAccounts, bindGoogleTaskConversation, googleAccountsForBot } from "../integrations/googleWorkspacePolicy";
import { cleanupInput } from "../integrations/googleCleanup";
import { saveCleanup, taskCleanup } from "../storage/db";
import { taskTransaction } from "../storage/taskSchema";
import { describeError, log } from "../platform/log";
import { needsAttention } from "../platform/attention";
import { autonomyState } from "./autonomy";
import { reviewSelfAdjustmentsIfDue } from "../review/selfAdjust";
import { memoryUpkeepIfDue } from "../memory/memoryUpkeep";
import { memoryMergeIfDue } from "../memory/memoryMerge";
import { keepDecisionServer } from "../review/jevLocalServer";
import { expirePendingApprovals } from "../tools/toolApprovals";
import { checkTrigger, folderState, triggerFolder, triggerInput, type TriggerCheck } from "./taskTrigger";
import { lastReport } from "./lastReport";

export function scheduledTasks(): ScheduledTask[] {
  return db().prepare("SELECT * FROM scheduled_tasks ORDER BY created DESC, id").all() as ScheduledTask[];
}
/**
 * What Tasks shows of the commands the user allowed a task (lib/tools/untrustedContent.ts): each command's text, the
 * files it stays bound to, and the hold on them with the file that caused it.
 */
export function taskCommands(taskId: string) {
  const commands = allowedTaskCommands(taskId).map(row => ({ id: row.id, command: row.command, created: row.created,
    files: storedFiles(row.files).filter(file => file.sha256 !== null).map(file => file.path) }));
  const hold = commands.length ? taskCommandHold(taskId) : undefined;
  return { allowed_commands: commands, commands_hold: hold ? { path: hold.path, at: hold.at } : null,
    google_cleanup: taskCleanup(db(), taskId) };
}
/**
 * The user's hand on that list, in Tasks: one command removed, or the hold lifted. Neither waits for a running task
 * to end; a command that is removed waits from the run's next call. A list that is emptied has no hold left to keep.
 */
export function changeTaskCommands(taskId: string, change: { forget: string } | { release: true }) {
  if (!scheduledTasks().some(task => task.id === taskId)) throw new Error("No such task.");
  if ("forget" in change) {
    if (!forgetTaskCommands(taskId, change.forget)) throw new Error("This command is no longer on the task's list.");
    if (!allowedTaskCommands(taskId).length) releaseTaskCommands(taskId);
  } else releaseTaskCommands(taskId);
}
/** How much of a task's list one run is told: so many commands, none longer than this, and so many characters in all. */
const TOLD_COMMANDS = 12, TOLD_COMMAND_CHARS = 300, TOLD_CHARS = 1200;
/**
 * The commands a run of the task is told it may run without waiting after outside content (the owner's word of
 * 2026-12-18: asked "Smí naplánovaný běh dostat ve svém zadání seznam příkazů, které má povolené?", he answered "Ano,
 * smí"). Until then the run did not know its task's list, and a model that wrote its command a little differently
 * waited as if nothing were allowed.
 *
 * Only what would run now, as lib/tools/untrustedContent.ts judges it for this very run: a command bound to another
 * bot or folder, one whose file changed and all of them under a hold are not told. None in Ask mode, which asks about
 * every command, and none for a task whose switch lifts the rule. A command with a line break or another control
 * character, or a long one, stays allowed and is not told: it could not be stated as one plain string. Telling
 * allows nothing: what runs is still decided at the call.
 */
export function commandsToTell(task: Pick<ScheduledTask, "id" | "workspace" | "unattended_commands">, runId: string): string[] {
  if (task.unattended_commands || harnessSettings().approvalMode !== "auto") return [];
  const told: string[] = [];
  let used = 0;
  for (const { command } of allowedTaskCommands(task.id)) {
    if (command.length > TOLD_COMMAND_CHARS || /[\u0000-\u001f\u007f]/.test(command)) continue;
    if (told.length >= TOLD_COMMANDS || used + command.length > TOLD_CHARS) break;
    if (allowedForTask("run_command", { command }, runId, task.workspace)?.waits !== null) continue;
    told.push(command); used += command.length;
  }
  return told;
}
export function taskHistory(id: string) {
  return db().prepare(`SELECT r.* FROM scheduled_task_runs t JOIN runs r ON r.id=t.run_id WHERE t.task_id=? ORDER BY r.started DESC LIMIT 20`).all(id);
}
/**
 * The chats the chat list leaves out (app/api/conversations/route.ts): those of a task's earlier runs. Every occurrence
 * opens a chat of its own, and the list has one entry for the task, the chat of its last run (scheduled_tasks.last_run),
 * however often the task has run. Owner's decision of 2026-11-30: until then each of them stayed in the list, one more
 * for each day of a daily task.
 *
 * Only the list changes. An earlier run's chat is stored and opens like any chat: from the task's Recent runs
 * (taskHistory, the last twenty), from chat search (any of them), and it is listed again while a run is working in it,
 * so that nothing runs out of sight. Deleting a task archives its generated chats, including the last one.
 *
 * Only a chat that a task opened is left out: one whose first run was a task's. A task can also run in a chat the
 * user started (a bot's follow-up in its own chat, taskChat below), and that chat stays in the list whatever the
 * task does afterwards.
 */
export function unlistedTaskChats(): Set<string> {
  const rows = db().prepare(`SELECT DISTINCT r.conversation_id FROM scheduled_task_runs s JOIN scheduled_tasks t ON t.id=s.task_id
    JOIN runs r ON r.id=s.run_id LEFT JOIN runs last ON last.id=t.last_run
    WHERE (last.conversation_id IS NULL OR r.conversation_id<>last.conversation_id)
      AND EXISTS (SELECT 1 FROM scheduled_task_runs opened
        WHERE opened.run_id=(SELECT first.id FROM runs first WHERE first.conversation_id=r.conversation_id ORDER BY first.rowid LIMIT 1))
      AND NOT EXISTS (SELECT 1 FROM runs working WHERE working.conversation_id=r.conversation_id AND working.status='running')
    UNION SELECT a.conversation_id FROM archived_task_chats a
    WHERE NOT EXISTS (SELECT 1 FROM runs working WHERE working.conversation_id=a.conversation_id AND working.status='running')`).all();
  return new Set((rows as { conversation_id: string }[]).map(row => row.conversation_id));
}
function taskInput(input: Record<string, unknown>, workspace: string) {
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
  // The editor's field, like the switch above: a task a bot schedules has no condition (lib/team/taskTrigger.ts).
  const trigger = triggerInput({ folder: input.trigger_folder, page: input.trigger_page, mail: input.trigger_mail }, workspace, Boolean(cron || interval));
  // The editor's switch too, and for a repeating task only: a task that runs once has no earlier run (lib/team/lastReport.ts).
  const report = input.last_report === true && Boolean(cron || interval) ? 1 : 0;
  // The editor's switch as well, for a repeating task: one that runs once has a chat only when a bot scheduled it from
  // one (createTask's second argument), which no field of this input can say.
  const sameChat = input.same_chat === true && Boolean(cron || interval) ? 1 : 0;
  const cleanup = input.google_cleanup == null ? undefined : cleanupInput(input.google_cleanup, googleAccountsForBot(botId));
  return { name, prompt, model, endpoint: endpoint.id, next, interval, cron, timezone, botId, unattended, trigger, report, sameChat, cleanup };
}
/**
 * The chat the next occurrence of a task that keeps to one chat works in, or null when it opens one (N6 and N9 of the
 * owner's plan for persistent agents; his "ano" of 2026-12-17). Until then every occurrence had a chat of its own, so
 * a standing goal started from its instructions each time, and a bot could not come back to its own conversation.
 *
 * - The chat the task was scheduled from or last worked in (chat_id); otherwise the chat of its last run, so a task
 *   that is switched over continues where the chat list shows it.
 * - Not a chat that is gone, and not one that belongs to another bot than the task's: the occurrence then opens a
 *   chat as any task does, and the task continues there.
 * - Each occurrence is a new task in that chat and not a Continue: Continue shares one task's budget, which a goal
 *   would use up within days. The chat's history, with its compaction, is what carries the work on. The plan, the
 *   contract and the saved checks of the task before it do not: the claim starts the occurrence without them, as a
 *   new message by the user does (beginTaskInChat in lib/team/taskCoordinator.ts). Until 2026-12-18 it kept them, and
 *   a follow-up that only asked a question was checked against the earlier task's file and ended needing review.
 * - A run nobody watches now has a whole chat before it. What follows for commands is in lib/tools/untrustedContent.ts
 *   (EARLIER_IN_CHAT); the rules for Google content go with the chat as they always did.
 */
function taskChat(task: ScheduledTask): string | null {
  if (!task.same_chat) return null;
  const last = task.last_run ? getRun(task.last_run)?.conversation_id : undefined, owner = getBot(task.bot_id).id;
  for (const id of [task.chat_id, last]) {
    const chat = id ? getConversation(id) : null;
    if (chat && chat.bot_id === owner) return chat.id;
  }
  return null;
}
/** What a new condition starts from: the folder as it is now, so that files already there start nothing. A page has
 * no reading yet; its first check records it (lib/team/pageTrigger.ts). */
function baseline(workspace: string, trigger: { kind: string; config: string }): string {
  const path = triggerFolder({ trigger_kind: trigger.kind, trigger_config: trigger.config });
  return path === null ? "" : JSON.stringify(folderState(workspace, path));
}
/** `chat`: the chat a bot scheduled the task from, to run in (lib/team/agentScheduling.ts). The Tasks panel passes none. */
export function createTask(input: Record<string, unknown>, chat?: string) {
  return taskTransaction(db(), () => insertSchedule(input, chat));
}
function insertSchedule(input: Record<string, unknown>, chat?: string) {
  if (scheduledTasks().length >= 100) throw new Error("The task library is full. Remove a task first.");
  // Capture the selected workspace now; later settings changes must not redirect a task.
  const workspace = ensureWorkspace(workspaceRoot());
  const value = taskInput(input, workspace);
  const id = newId();
  db().prepare(`INSERT INTO scheduled_tasks (id,name,prompt,workspace,endpoint,model,next_run,interval_minutes,created,cron,timezone,bot_id,unattended_commands,
    trigger_kind,trigger_config,trigger_state,last_report,same_chat,chat_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, value.name, value.prompt, workspace, value.endpoint, value.model, value.next, value.interval, Date.now(), value.cron, value.timezone, value.botId, value.unattended,
      value.trigger.kind, value.trigger.config, baseline(workspace, value.trigger), value.report, chat ? 1 : value.sameChat, chat ?? "");
  pinGoogleTaskAccounts(id, value.botId);
  if (value.cleanup) saveCleanup(db(), id, value.botId, value.cleanup);
  return scheduledTasks().find(task => task.id === id)!;
}
export function updateTask(id: string, input: Record<string, unknown>) {
  db().exec("BEGIN IMMEDIATE");
  try {
    const task = scheduledTasks().find(item => item.id === id);
    if (!task) throw new Error("No such task.");
    if (task.active_run || task.run_requested) throw new Error("Stop or cancel this task before editing it.");
    // An unchanged past start time is valid when only editing instructions.
    const value = taskInput({ ...input, next_run: input.next_run === task.next_run ? Math.max(Date.now(), task.next_run) : input.next_run }, task.workspace);
    // A condition that stays as it was keeps what its last check saw; a new one starts from what is there now.
    const sameTrigger = value.trigger.kind === task.trigger_kind && value.trigger.config === task.trigger_config;
    const sameTiming = value.cron === task.cron && value.timezone === task.timezone && value.interval === task.interval_minutes && (value.cron || input.next_run === task.next_run);
    // The editor offers the switch for a repeating task. One that runs once keeps the chat it was scheduled from.
    const sameChat = value.cron || value.interval ? value.sameChat : task.same_chat;
    db().prepare(`UPDATE scheduled_tasks SET name=?,prompt=?,endpoint=?,model=?,next_run=?,interval_minutes=?,cron=?,timezone=?,bot_id=?,unattended_commands=?,
      trigger_kind=?,trigger_config=?,trigger_state=?,last_report=?,same_chat=?,chat_id=? WHERE id=?`)
      .run(value.name, value.prompt, value.endpoint, value.model, sameTiming ? task.next_run : value.next, value.interval, value.cron, value.timezone, value.botId, value.unattended,
        value.trigger.kind, value.trigger.config, sameTrigger ? task.trigger_state : baseline(task.workspace, value.trigger), value.report,
        sameChat, sameChat ? task.chat_id : "", id);
    // The commands the user allowed were allowed for the task's bot (lib/tools/untrustedContent.ts): another bot has none.
    if (value.botId !== task.bot_id) { forgetTaskCommands(id); releaseTaskCommands(id); }
    // New instructions are a new goal: what the bot reported of the old one no longer stands on the task's card.
    if (value.prompt !== task.prompt) db().prepare("UPDATE scheduled_tasks SET goal_reached=0 WHERE id=?").run(id);
    pinGoogleTaskAccounts(id, value.botId);
    saveCleanup(db(), id, value.botId, value.cleanup);
    db().exec("COMMIT");
  } catch (error) { db().exec("ROLLBACK"); throw error; }
}
/** Commit exactly the approved edit. Keep the existing owner, chat, permissions, triggers, pinned accounts and history.
 * A concurrent editor or scheduler claim invalidates the preview, even if the task is idle again by approval time. */
export function applyScheduleEdit(before: ScheduledTask, next: ScheduledTask) {
  db().exec("BEGIN IMMEDIATE");
  try {
    const current = scheduledTasks().find(task => task.id === before.id);
    if (!current || current.active_run || current.run_requested || JSON.stringify(current) !== JSON.stringify(before)) {
      throw new Error("The task changed or is no longer available. Review it again before updating. Do not create a replacement.");
    }
    db().prepare(`UPDATE scheduled_tasks SET name=?,prompt=?,next_run=?,interval_minutes=?,cron=?,timezone=?,
      goal_reached=CASE WHEN prompt<>? THEN 0 ELSE goal_reached END WHERE id=?`)
      .run(next.name, next.prompt, next.next_run, next.interval_minutes, next.cron, next.timezone, next.prompt, before.id);
    // A bot cannot carry a deletion exception over to a different prompt or schedule.
    if (before.prompt !== next.prompt || before.next_run !== next.next_run || before.cron !== next.cron
      || before.interval_minutes !== next.interval_minutes || before.timezone !== next.timezone) saveCleanup(db(), before.id, before.bot_id);
    db().exec("COMMIT");
  } catch (error) { db().exec("ROLLBACK"); throw error; }
}

export function changeTask(id: string, action: "pause" | "resume" | "run" | "stop" | "delete") {
  db().exec("BEGIN IMMEDIATE");
  try {
    const task = scheduledTasks().find(task => task.id === id);
    if (!task) throw new Error("No such task.");
    // A task the user stops or pauses does not continue by itself afterwards (continuation).
    if ((action === "stop" || action === "pause") && task.active_run) (shared.sparkTaskNoContinue ??= new Set()).add(task.active_run);
    if (action === "stop") {
      if (task.active_run) stopRun(task.active_run);
      db().prepare("UPDATE scheduled_tasks SET enabled=0,run_requested=0 WHERE id=?").run(id);
    } else if (action === "delete") {
      if (task.active_run && getRun(task.active_run)?.status === "running") throw new Error("Stop this task before deleting it.");
      // Remember the generated chats before the schedule's foreign-key cascade drops the run links.
      db().prepare("INSERT OR IGNORE INTO archived_task_chats (conversation_id) "
        + "SELECT r.conversation_id FROM scheduled_task_runs s JOIN runs r ON r.id=s.run_id WHERE s.task_id=? "
        + "AND r.rowid=(SELECT first.rowid FROM runs first WHERE first.conversation_id=r.conversation_id ORDER BY first.rowid LIMIT 1)").run(id);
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
  // An occurrence that was waiting to continue is counted as it ended, now.
  if (action === "stop" || action === "pause") reconcileTasks();
}

/** SQLite's write transaction makes claims atomic across server instances.
 * Persist the occurrence and next date before contacting any model. */
function claimTask(id: string, now: number, trigger?: TriggerCheck | null) {
  db().exec("BEGIN IMMEDIATE");
  let entry: ReturnType<typeof beginRun> | undefined;
  try {
    const task = db().prepare("SELECT * FROM scheduled_tasks WHERE id=? AND ((enabled=1 AND next_run<=?) OR run_requested>0) AND active_run IS NULL").get(id, now) as ScheduledTask | undefined;
    if (!task) { db().exec("COMMIT"); return null; }
    // One scheduled task at a time keeps local inference and shared writes predictable.
    if (db().prepare("SELECT 1 FROM scheduled_tasks t JOIN runs r ON r.id=t.active_run WHERE r.status='running'").get()) { db().exec("COMMIT"); return null; }
    const endpoint = resolveEndpoint(task.endpoint);
    if (localModelChanging(endpoint.baseUrl)) { db().exec("COMMIT"); return null; }
    const home = taskChat(task);
    // A chat holds one run at a time: an occurrence whose chat is working waits for it and is not consumed.
    if (home && db().prepare("SELECT 1 FROM runs WHERE conversation_id=? AND status='running'").get(home)) { db().exec("COMMIT"); return null; }
    const conversation = home ? { id: home } : createConversation(`Task: ${task.name}`, getBot(task.bot_id).id);
    // A chat that exists keeps the Google accounts it has; one the task opens gets the task's, as before.
    if (!home) bindGoogleTaskConversation(task.id, conversation.id);
    // The run is told when the previous occurrence started, so it can cover the period since then.
    const previous = db().prepare("SELECT r.started FROM scheduled_task_runs t JOIN runs r ON r.id=t.run_id WHERE t.task_id=? ORDER BY r.started DESC LIMIT 1").get(task.id) as { started: number } | undefined;
    entry = beginRun(conversation.id, ensureWorkspace(task.workspace), task.endpoint, task.model);
    // Every occurrence is a new task. In a chat that exists it has the chat's messages before it and not the plan, the
    // contract and the saved checks of the task that worked there last; a chat this claim opened holds none.
    beginTaskInChat(conversation.id);
    addMessage(conversation.id, "user", task.prompt, { runId: entry.run.id });
    const recurring = Boolean(task.cron || task.interval_minutes);
    // What the task last reported, where the user asked for each run to be told (lib/team/lastReport.ts). Read before this
    // run is one of the task's runs, and recorded with it: the outside-content rule reads that record.
    // A run in the task's own chat has the answer above it and is told none.
    const report = task.last_report && recurring && !home ? lastReport(lastDeliveredTaskRun(task.id), listMessages) : null;
    if (report) saveCarriedReport(entry.run.id, report.runId, report.outside);
    const next = recurring && task.enabled && task.next_run <= now ? task.cron ? nextCron(task.cron, task.timezone, now) : now + task.interval_minutes * 60000 : task.next_run;
    db().prepare("INSERT INTO scheduled_task_runs VALUES (?,?)").run(task.id, entry.run.id);
    // Read now that the run is one of the task's runs: the list is judged for this run.
    const allowed = commandsToTell(task, entry.run.id);
    // The condition's state moves with the claim: what this run is told about is not told again.
    db().prepare("UPDATE scheduled_tasks SET active_run=?,last_run=?,last_error='',next_run=?,enabled=?,run_requested=0,trigger_state=?,chat_id=? WHERE id=?")
      .run(entry.run.id, entry.run.id, next, recurring ? task.enabled : 0, trigger ? trigger.state : task.trigger_state,
        task.same_chat ? conversation.id : "", task.id);
    db().exec("COMMIT");
    log("info", "task.claimed", { taskId: task.id, runId: entry.run.id, conversationId: conversation.id, botId: task.bot_id, endpoint: task.endpoint, model: task.model });
    const cleanup = taskCleanup(db(), task.id);
    const info: ScheduledRunInfo = { name: task.name, recurring, intervalMinutes: task.interval_minutes, cron: task.cron, timezone: task.timezone, startedAt: entry.run.started,
      previousRunAt: previous?.started ?? null,
      ...(cleanup && { cleanup: cleanup.rules }),
      ...(trigger ? { trigger: trigger.change ?? trigger.unchanged } : {}),
      ...(report ? { previousReport: { at: report.at, text: report.text, total: report.total } } : {}),
      ...(allowed.length ? { allowedCommands: allowed } : {}),
      ...(home ? { sameChat: true as const } : {}),
      ...(task.same_chat && recurring ? { standing: true as const } : {}) };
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
    // An occurrence that was interrupted or ended needing attention may go on once by itself (continuation).
    const next = continuation(task, run, Date.now());
    if (next === "wait" || (next === "start" && continueTask(task, run!))) continue;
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
    // turns this into a notification; everywhere else it stays what it was, a line in the log (lib/platform/attention.ts).
    if (pause) needsAttention({ kind: "schedule_paused", title: `Schedule paused: ${task.name}`, reason: message });
  }
}

const shared = globalThis as typeof globalThis & {
  /** Since when an ended run has been waiting for the model's server to continue; and the runs the user stopped or paused. */
  sparkTaskContinueSeen?: Map<string, number>; sparkTaskNoContinue?: Set<string>;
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

function isLocalServer(baseUrl: string) {
  try {
    const url = new URL(baseUrl);
    return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && Number(url.port) === llamaPort();
  } catch { return false; }
}
/** Only a recent probe that found nothing counts. Without one, the task is claimed exactly as it was before. */
function localServerDown(baseUrl: string, now: number) {
  const probe = shared.sparkLocalProbe;
  if (!probe || probe.running || now - probe.at > PROBE_FRESH_MS) return false;
  return isLocalServer(baseUrl);
}
/** For a chat that goes on after a start: there the last model may still be on its way, so no probe yet means not ready. */
const localServerNotReady = (baseUrl: string) => localModelChanging(baseUrl) || (isLocalServer(baseUrl) && !shared.sparkLocalProbe?.running);
/** How long an ended run waits for the model's server before it is counted as it ended. */
export const CONTINUE_WAIT_MS = 10 * 60_000;

/**
 * Whether an occurrence that ended goes on by itself (owner's word of 2026-12-13; the setting continueUnattendedRuns, off
 * unless turned on). A scheduled run that the app's end interrupted, or that ended needing attention, otherwise stays
 * where it stopped: nobody is there to press Continue. "start": continue now. "wait": its model's server is not ready,
 * or another scheduled run is working; look again at the next tick, for ten minutes at most. null: count the run as it ended.
 *
 * - Only the occurrence's first run. A continuation is never continued, so an occurrence runs twice at most.
 * - Only while that run is the newest of its chat, the rule messages queued for a run follow too (eligible in
 *   lib/agent/queuedContinuations.ts). A Continue continues the chat's newest run (bindRunToTask in
 *   lib/team/taskCoordinator.ts). A run that started there since has begun a task of its own, by a message of the user's
 *   or for another task (beginTaskInChat), and the continuation would be an attempt of that task and not of the
 *   occurrence's; or the user has continued the occurrence already, and it is continued once. Until 2026-12-19 the
 *   continuation started all the same, as the next attempt of whatever task the chat's newest run belonged to.
 * - Never a run that was stopped, failed or ran out of its budget, and never past an action whose outcome is unknown.
 * - Not while work without the user is paused or its hour is full, not a task the user stopped or paused meanwhile, and
 *   not when a recurring task's next occurrence is already due: that one starts in its place.
 */
function continuation(task: ScheduledTask, run: AgentRun | null, now: number): "start" | "wait" | null {
  const waiting = shared.sparkTaskContinueSeen ??= new Map<string, number>();
  const decide = (): "start" | "wait" | null => {
    if (!run || !["interrupted", "needs_review"].includes(run.status) || !harnessSettings().continueUnattendedRuns) return null;
    if (shared.sparkTaskNoContinue?.has(run.id)) return null;
    const attempt = db().prepare("SELECT attempt_no,parent_run_id FROM task_attempts WHERE run_id=?").get(run.id) as
      { attempt_no: number; parent_run_id: string | null } | undefined;
    if (attempt?.attempt_no !== 1 || attempt.parent_run_id) return null;
    // The chat has gone on: the run that started there since is another task's, or has continued this one already.
    if (listRuns(run.conversation_id).at(-1)?.id !== run.id) return null;
    if (operationsForRun(run.id).some(operation => ["executing", "outcome_unknown", "remote_outcome_unknown"].includes(operation.state))) return null;
    const autonomy = autonomyState(now), recurring = Boolean(task.cron || task.interval_minutes);
    if (autonomy.paused || autonomy.limitReached || (recurring && (!task.enabled || task.next_run <= now))) return null;
    let server: string;
    try { server = resolveEndpoint(task.endpoint).baseUrl; } catch { return null; }
    const since = waiting.get(run.id) ?? now;
    waiting.set(run.id, since);
    const busy = localModelChanging(server) || localServerDown(server, now)
      || Boolean(db().prepare("SELECT 1 FROM scheduled_tasks t JOIN runs r ON r.id=t.active_run WHERE r.status='running'").get());
    return !busy ? "start" : now - since < CONTINUE_WAIT_MS ? "wait" : null;
  };
  const next = decide();
  if (next !== "wait" && run) { waiting.delete(run.id); shared.sparkTaskNoContinue?.delete(run.id); }
  return next;
}

/**
 * Starts the one continuation of an occurrence: a new run in the same chat that continues the same task, as the Continue
 * button would, with the reviewer's points where Jev held the answer back. The task stays on it, so it is counted when
 * it ends. False when it could not be started; the ended run is then counted as it ended.
 */
function continueTask(task: ScheduledTask, run: AgentRun): boolean {
  db().exec("BEGIN IMMEDIATE");
  let entry: ReturnType<typeof beginRun> | undefined;
  try {
    let brief: string | null = null;
    try { brief = run.status === "needs_review" ? continuationBrief(JSON.parse(getJudgment(run.id)?.response ?? "null")) : null; }
    catch { /* The plain Continue stands. */ }
    entry = beginRun(run.conversation_id, ensureWorkspace(run.workspace), task.endpoint, task.model, undefined, { resume: true });
    saveVerification(run.conversation_id, null);
    addMessage(run.conversation_id, "user", brief ?? CONTINUE_PROMPT, { runId: entry.run.id });
    db().prepare("INSERT INTO scheduled_task_runs VALUES (?,?)").run(task.id, entry.run.id);
    // The chat holds what the first run answered from the report it was given: the continuation is marked as that run was.
    continueCarriedReport(run.id, entry.run.id);
    const moved = db().prepare("UPDATE scheduled_tasks SET active_run=?,last_run=?,last_error='' WHERE id=? AND active_run=?")
      .run(entry.run.id, entry.run.id, task.id, run.id);
    if (!moved.changes) throw new Error("The task is no longer on this run.");
    const context = taskContext(entry.run.id);
    if (context) appendTaskEvent(db(), context.taskId, entry.run.id, "continued_unattended", { after: run.id, ended: run.status });
    db().exec("COMMIT");
  } catch (error) {
    db().exec("ROLLBACK"); entry?.dispose();
    log("warn", "task.continue_failed", { taskId: task.id, runId: run.id, ...describeError(error) });
    return false;
  }
  log("info", "task.continued", { taskId: task.id, runId: entry.run.id, after: run.id, ended: run.status });
  const before = db().prepare(`SELECT r.started FROM scheduled_task_runs t JOIN runs r ON r.id=t.run_id
    WHERE t.task_id=? AND r.started<? ORDER BY r.started DESC LIMIT 1`).get(task.id, run.started) as { started: number } | undefined;
  const allowed = commandsToTell(task, entry.run.id);
  launchRun(task.id, entry, { name: task.name, recurring: Boolean(task.cron || task.interval_minutes), intervalMinutes: task.interval_minutes, cron: task.cron,
    timezone: task.timezone, startedAt: entry.run.started, previousRunAt: before?.started ?? null,
    ...(allowed.length ? { allowedCommands: allowed } : {}) }, true);
  return true;
}

/** Runs a claimed occurrence, or its continuation, in the background, where the scheduler's own settling (settleTasks) finds it. */
function launchRun(taskId: string, entry: ReturnType<typeof beginRun>, info: ScheduledRunInfo, resume = false) {
  const jobs = shared.sparkTaskJobs ??= new Set();
  const work = executeRun(entry, undefined, resume ? { scheduled: info, resume: true } : { scheduled: info }).catch(error => {
    const detail = String(error);
    log("error", "task.run_failed", { taskId, runId: entry.run.id, ...describeError(error) });
    // A service that was not there is not a reason to throw the schedule away: the task keeps its next occurrence
    // and says what happened. Everything else still disables it, because a task that cannot work should not keep
    // trying on its own.
    if (classifyFailure(detail).class === "transient") db().prepare("UPDATE scheduled_tasks SET last_error=? WHERE id=?").run(detail, taskId);
    else db().prepare("UPDATE scheduled_tasks SET enabled=0,last_error=? WHERE id=?").run(detail, taskId);
  }).finally(() => { jobs.delete(work); reconcileTasks(); });
  jobs.add(work);
}
/** An occurrence whose condition does not hold: the task moves to its next date and nothing else happens. */
function passOver(task: ScheduledTask, now: number, state: string) {
  // Five minutes at least, the shortest interval a task can have: a task saved without one would be checked every tick.
  const next = task.cron ? nextCron(task.cron, task.timezone, now) : now + Math.max(5, task.interval_minutes) * 60000;
  db().prepare("UPDATE scheduled_tasks SET next_run=?,trigger_state=? WHERE id=? AND active_run IS NULL AND next_run=?")
    .run(next, state, task.id, task.next_run);
  log("info", "task.trigger_unchanged", { taskId: task.id, next });
}
export function tickTasks(now = Date.now()) {
  if (shared.sparkTaskStopped) return;
  // The scheduler's tick is the app's regular heartbeat, which is what a daily copy needs: it costs nothing on the
  // ticks where nothing is due, and an app opened once a day keeps a week of its conversations behind it.
  backupDatabaseIfDue(now);
  // The requests a guard acted on since the last tick become recorded moments (lib/review/recordedMoments.ts).
  keepRecordedMoments(now, runId => Boolean(getRun(runId)));
  recoverInterruptedRuns();
  expirePendingApprovals(now);
  reconcileTasks();
  void drainQueuedContinuations().catch(error => log("warn", "steering.tick_failed", describeError(error)));
  refreshLocalServer(now);
  void continueChatsAfterRestart(now, localServerNotReady).catch(error => log("warn", "chat.continue_after_restart_failed", describeError(error)));
  refreshEngineBuild(now);
  // The decision model the app runs for Jev: warmed once after the start, stopped when no question came for a while.
  keepDecisionServer(now);
  // Work without the user starts only while autonomy is not paused and its hour has room (lib/team/autonomy.ts). The
  // housekeeping above goes on either way; a due task keeps its date and its requested run, and starts afterwards.
  const autonomy = autonomyState(now);
  // What the app changes by itself from the experience book, and takes back (lib/review/selfAdjust.ts). Paused
  // autonomy changes nothing new; a change that made runs worse still goes back.
  reviewSelfAdjustmentsIfDue(db(), now, { paused: autonomy.paused });
  // The daily upkeep of the bots' memory, in a quiet moment (lib/memory/memoryUpkeep.ts), and after a pass, where the
  // user turned it on, one request to a bot's model about notes that say nearly the same (lib/memory/memoryMerge.ts).
  memoryMergeIfDue(memoryUpkeepIfDue(now, { paused: autonomy.paused }), now, autonomy);
  if (autonomy.paused || autonomy.limitReached) return;
  const due = (task: ScheduledTask) => Math.min(task.run_requested || Infinity, task.enabled ? task.next_run : Infinity);
  for (const task of scheduledTasks().sort((a, b) => due(a) - due(b) || a.created - b.created)) {
    // A task whose model is not loaded is left where it is rather than started and failed: its occurrence is not
    // consumed, nothing is written, and it runs by itself when the model is back.
    // A task with a condition runs only when it holds (lib/team/taskTrigger.ts). A due occurrence where nothing changed
    // is passed over here, before any chat or model request; a run the user asked for by hand starts either way.
    const trigger = !task.active_run && due(task) <= now ? checkTrigger(task, now, Boolean(task.run_requested)) : null;
    // A page is being read: this task is looked at again on a later tick, and the others are not kept waiting.
    if (trigger === "wait") continue;
    if (trigger && !trigger.change && !task.run_requested) { passOver(task, now, trigger.state); continue; }
    if (localServerDown(resolveEndpoint(task.endpoint).baseUrl, now)) { log("info", "task.waiting_for_model", { taskId: task.id }); continue; }
    const claimed = claimTask(task.id, now, trigger);
    if (!claimed) continue;
    launchRun(task.id, claimed.entry, claimed.info);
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
