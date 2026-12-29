import { db, getAgentState, getConversation, getRun, listMessages, listRuns, newId, saveContract, savePlan, saveVerification } from "../storage/db";
import type { MessageRow } from "../storage/db";
import { appendTaskEvent, taskTransaction } from "../storage/taskSchema";
import { harnessSettings } from "../storage/harnessSettings";
import type { PlanStep, TaskContract } from "../types";
import { assertRunMayAct } from "../agent/runLifecycle";
import { isContinuePrompt } from "../agent/continuePrompt";
import { contractDigest, readContract, type CorrectedKind, type Revision } from "../harness/contract";
import { FILE_WRITERS } from "../tools/toolRegistry";
import { needsAttention } from "../platform/attention";

type Binding = { run_id: string; task_id: string; work_key: string; attempt_no: number; previous_run_id: string | null; parent_run_id: string | null; resume_bound: number; state: string };
type TaskRow = { id: string; conversation_id: string; owner_bot_id: string; objective: string; state: string; round_limit: number; request_limit_unlimited: number; rounds_used: number; action_started: number; contract_version: number; event_sequence: number };
/** A zero limit and null remaining count mean unlimited; consumed usage is always counted. */
export type TaskContext = { taskId: string; runId: string; attempt: number; attemptState: string; previousRunId: string | null; parentRunId: string | null; ownerBotId: string; state: string; objective: string; roundLimit: number; roundsUsed: number; roundsRemaining: number | null; contractVersion: number; actionsStarted: boolean };
export class TaskBudgetError extends Error {
  closingReserved: boolean;
  constructor(limit: number, closingReserved = false, parentReserve = 0, ownClosingReserve = 1) {
    super(closingReserved ? parentReserve > 0 ? `The task is reserving ${parentReserve} shared model requests for the parent's artifact review and closing answer${ownClosingReserve ? ", plus one request for the worker's closing handback" : ""}. No further worker or auxiliary request was dispatched.` : "The task is reserving its last shared model request for the parent's closing answer. No further action or auxiliary request was dispatched."
      : `The task reached its shared limit of ${limit} model requests across attempts and consultations. Continue does not reset this limit. Start a new task only for a new authorized scope.`);
    this.name = "TaskBudgetError"; this.closingReserved = closingReserved;
  }
}
// Server chunks may instantiate separate copies of this class in one process.
export const isTaskBudgetError = (error: unknown): error is TaskBudgetError => error instanceof Error && error.name === "TaskBudgetError";

const binding = (runId: string) => db().prepare("SELECT * FROM task_attempts WHERE run_id=?").get(runId) as Binding | undefined;
const task = (id: string) => db().prepare("SELECT * FROM agent_tasks WHERE id=?").get(id) as TaskRow;
const requestLimit = () => harnessSettings().maxTaskRequests;

/** Creates only explicit relationships. Legacy history is attached only on an explicit Continue. */
export function bindRunToTask(runId: string, options: { resume?: boolean; parentRunId?: string } = {}): TaskContext {
  const handle = db(), run = getRun(runId);
  if (!run) throw new Error("Cannot bind a missing run to a task.");
  return taskTransaction(handle, () => {
    let current = binding(runId);
    const previous = options.resume ? listRuns(run.conversation_id).filter(item => item.id !== runId).at(-1) : undefined;
    // beginRun can precede executeRun's explicit resume option. Rebind only a
    // pristine provisional identity, before any request, contract or action.
    if (current && options.resume && previous && !current.resume_bound && !current.parent_run_id) {
      const original = task(current.task_id);
      const count = handle.prepare("SELECT count(*) n FROM task_attempts WHERE task_id=?").get(original.id) as { n: number };
      if (original.rounds_used || original.action_started || original.contract_version || original.event_sequence > 1 || count.n !== 1) throw new Error("Cannot change task identity after execution has started.");
      handle.prepare("DELETE FROM agent_tasks WHERE id=?").run(original.id); current = undefined;
    }
    if (current) {
      if (options.parentRunId && current.parent_run_id !== options.parentRunId) throw new Error("A run cannot change its parent task.");
      return contextOf(current);
    }
    let taskId: string;
    if (options.parentRunId) {
      const parent = getRun(options.parentRunId);
      if (!parent || parent.status !== "running") throw new Error("A delegated task requires a running parent.");
      taskId = bindRunToTask(parent.id).taskId;
    } else if (previous) {
      taskId = bindRunToTask(previous.id).taskId;
    } else {
      taskId = newId();
      const objective = listMessages(run.conversation_id).find(row => row.run_id === run.id && row.role === "user")?.content ?? "";
      const limit = requestLimit();
      handle.prepare("INSERT INTO agent_tasks (id,conversation_id,owner_bot_id,objective,state,round_limit,request_limit_unlimited,created,updated) VALUES (?,?,?,?,?,?,?,?,?)")
        .run(taskId, run.conversation_id, getConversation(run.conversation_id)?.bot_id ?? "spark", objective, run.status, limit || 1000, limit === 0 ? 1 : 0, Date.now(), Date.now());
    }
    const last = handle.prepare("SELECT attempt_no FROM task_attempts WHERE task_id=? AND work_key=? ORDER BY attempt_no DESC LIMIT 1").get(taskId, run.conversation_id) as { attempt_no: number } | undefined;
    handle.prepare("INSERT INTO task_attempts (run_id,task_id,work_key,attempt_no,previous_run_id,parent_run_id,resume_bound,state,error,started,ended) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
      .run(run.id, taskId, run.conversation_id, (last?.attempt_no ?? 0) + 1, previous?.id ?? null, options.parentRunId ?? null, options.resume ? 1 : 0, run.status, run.error, run.started, run.ended);
    if (!options.parentRunId) handle.prepare("UPDATE agent_tasks SET state=? WHERE id=?").run(run.status, taskId);
    // Do not pretend legacy requests were free. We only import the one explicit
    // predecessor, not a guessed task graph for every historical conversation.
    if (run.status !== "running" && run.stats) {
      try { const rounds = JSON.parse(run.stats).rounds; if (Number.isInteger(rounds) && rounds > 0) handle.prepare("UPDATE agent_tasks SET rounds_used=rounds_used+? WHERE id=?").run(rounds, taskId); } catch { /* Unknown legacy usage stays unknown. */ }
    }
    appendTaskEvent(handle, taskId, run.id, "attempt_bound", { attempt: (last?.attempt_no ?? 0) + 1, previousRunId: previous?.id ?? null, parentRunId: options.parentRunId ?? null, legacy: run.status !== "running" });
    if (previous && !task(taskId).contract_version) {
      const saved = getAgentState(run.conversation_id).contract;
      // A contract saved before task records existed becomes the task's first version.
      if (saved) {
        handle.prepare("INSERT INTO task_contracts VALUES (?,?,?,?,?,?)").run(taskId, 1, contractDigest(saved), JSON.stringify(saved), previous.id, Date.now());
        handle.prepare("UPDATE agent_tasks SET contract_version=1 WHERE id=?").run(taskId);
        appendTaskEvent(handle, taskId, previous.id, "contract_recorded", { version: 1, imported: true });
      }
      const acted = listMessages(run.conversation_id).some(row => row.run_id === previous.id && row.role === "tool" && [...FILE_WRITERS, "run_command", "mcp_call"].includes(row.name));
      if (acted) handle.prepare("UPDATE agent_tasks SET action_started=1 WHERE id=?").run(taskId);
    }
    return contextOf(binding(runId)!);
  });
}

function contextOf(attempt: Binding): TaskContext {
  const row = task(attempt.task_id);
  if (!row.objective && !attempt.parent_run_id) {
    const first = db().prepare("SELECT m.content FROM messages m JOIN task_attempts a ON a.run_id=m.run_id WHERE a.task_id=? AND a.parent_run_id IS NULL AND m.role='user' ORDER BY m.created,m.rowid LIMIT 1").get(row.id) as { content: string } | undefined;
    if (first) { row.objective = first.content; db().prepare("UPDATE agent_tasks SET objective=? WHERE id=? AND objective=''").run(first.content, row.id); }
  }
  return { taskId: row.id, runId: attempt.run_id, attempt: attempt.attempt_no, attemptState: attempt.state, previousRunId: attempt.previous_run_id, parentRunId: attempt.parent_run_id,
    ownerBotId: row.owner_bot_id, state: row.state, objective: row.objective, roundLimit: row.request_limit_unlimited ? 0 : row.round_limit, roundsUsed: row.rounds_used,
    roundsRemaining: row.request_limit_unlimited ? null : Math.max(0, row.round_limit - row.rounds_used), contractVersion: row.contract_version, actionsStarted: Boolean(row.action_started) };
}

export function taskContext(runId?: string): TaskContext | null {
  if (!runId) return null;
  const linked = binding(runId);
  return linked ? contextOf(linked) : null;
}

/** Explicit Continue links only. Workers share a budget but have separate work keys and instructions. */
export function taskAttempts(conversationId: string, runId: string) {
  const rows = db().prepare("SELECT run_id FROM task_attempts WHERE task_id=(SELECT task_id FROM task_attempts WHERE run_id=?) AND work_key=?")
    .all(runId, conversationId) as { run_id: string }[];
  return new Set([runId, ...rows.map(row => row.run_id)]);
}

export function taskMessages(conversationId: string, runId?: string, rows = listMessages(conversationId)) {
  const attempts = runId && taskAttempts(conversationId, runId);
  // Continue and the app's review brief can quote filenames. Neither is a user amendment.
  return rows.filter(row => row.conversation_id === conversationId && (attempts ? attempts.has(row.run_id) : !row.run_id)
    && !(row.role === "user" && isContinuePrompt(row.content)));
}

/** What every run of the task did in this run's workspace: its earlier attempts and its teammates'. No user text of theirs. */
export function taskWorkRows(runId: string): MessageRow[] {
  return db().prepare(`SELECT m.* FROM messages m JOIN runs r ON r.id=m.run_id
    WHERE m.role IN ('assistant','tool') AND r.workspace=(SELECT workspace FROM runs WHERE id=?)
      AND (r.id=? OR r.id IN (SELECT run_id FROM task_attempts WHERE task_id=(SELECT task_id FROM task_attempts WHERE run_id=?)))
    ORDER BY m.rowid`).all(runId, runId, runId) as unknown as MessageRow[];
}

export const TASK_WORKING_NOTES_CHARS = 3000;
/** The same task-bound plan feeds context recovery and the completion fence.
 * A later task's conversation projection cannot supply this task's plan. */
export function recordedTaskPlan(conversationId: string, runId?: string): { messageId: string; steps: PlanStep[]; notes?: string } | null {
  const context = taskContext(runId);
  if (!context || !runId || getRun(runId)?.conversation_id !== conversationId) return null;
  const row = db().prepare(`SELECT m.id,a.task_id,m.content FROM messages m LEFT JOIN task_attempts a ON a.run_id=m.run_id
    WHERE m.conversation_id=? AND m.role='tool' AND m.name='update_plan' AND m.state='done' ORDER BY m.rowid DESC LIMIT 1`)
    .get(conversationId) as { id: string; task_id: string | null; content: string } | undefined;
  if (!row || row.task_id !== context.taskId) return null;
  try {
    const value = JSON.parse(row.content), steps: unknown = value.steps;
    if (!Array.isArray(steps) || !steps.every(step => step && typeof step === "object" && typeof step.step === "string"
      && ["pending", "in_progress", "completed"].includes(step.status))) return null;
    return { messageId: row.id, steps, ...(typeof value.notes === "string" ? { notes: value.notes.slice(0, TASK_WORKING_NOTES_CHARS) } : {}) };
  } catch { return null; }
}

/** The durable child allocation applies across server chunks and retries; older children keep their three-slot reserve. */
export function taskRequestAllowance(runId?: string): { remainingRequests: number | null; parentReserve: number; usableRequests: number | null } | null {
  const context = taskContext(runId);
  if (!context || !runId) return null;
  if (context.roundsRemaining === null) return { remainingRequests: null, parentReserve: 0, usableRequests: null };
  const handle = db();
  const codingChild = context.parentRunId && handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='coding_workers'").get()
    && handle.prepare("SELECT 1 FROM coding_workers WHERE run_id=?").get(runId);
  let parentReserve = codingChild ? 3 : 0;
  if (codingChild && handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='coding_worker_budgets'").get()) {
    const saved = handle.prepare("SELECT parent_reserve FROM coding_worker_budgets WHERE run_id=?").get(runId) as { parent_reserve: number } | undefined;
    if (saved) parentReserve = saved.parent_reserve;
  }
  return { remainingRequests: context.roundsRemaining, parentReserve, usableRequests: Math.max(0, context.roundsRemaining - parentReserve) };
}
/** The requests this run may still spend; Infinity without a task or a limit. */
export const usableRequests = (runId?: string): number => taskRequestAllowance(runId)?.usableRequests ?? Infinity;

/**
 * A new task begins in this chat. The chat keeps its messages, which the task's run reads as its history. The plan, the
 * contract and the saved verification were the task's before it and go, because each is read by the chat and not by
 * the task:
 * - Completion and the receipt read the contract and the saved verification (completionSnapshot in
 *   lib/agent/runLoopCompletion.ts, buildReceipt in lib/storage/receipts.ts), and verification runs the contract's
 *   checks and saves their result (lib/review/verification.ts). A task that kept them would be held to checks of work
 *   it was never asked for, and its receipt would show them as its own.
 * - None of those reads the saved plan: an unfinished step holds no answer back. It is told to the model: the next run
 *   starts with it in its context block, beside the contract (lib/prompt/runContext.ts), and the summary of a
 *   compacted history and a handoff's packet carry it. The chat shows it. A task that kept it would be told the earlier
 *   task's plan as its own.
 *
 * Whoever starts a run that is not a continuation calls this in the transaction that starts the run: the chat route
 * for a message by the user, and the scheduler for an occurrence of a task (claimTask in lib/team/scheduledTasks.ts),
 * which may run in a chat that exists. A Continue does not, whether the user asks for it or the scheduler continues an
 * occurrence (continueTask): it is another attempt of the same task and keeps its plan and its contract. Only its
 * saved verification goes, because its checks run again.
 */
export function beginTaskInChat(conversationId: string) {
  saveContract(conversationId, null);
  savePlan(conversationId, []);
  saveVerification(conversationId, null);
}

/** Continue inherits the approved task owner. A confirmed handoff also moves
 * the active chat to that bot; historical sender views cannot start work. */
export function resumeTaskOwner(conversationId: string): string | undefined {
  const previous = listRuns(conversationId).at(-1);
  return previous ? taskContext(previous.id)?.ownerBotId : undefined;
}

export function recordTaskHandoff(runId: string | undefined, handoff: { fromBotId: string; toBotId: string; endpoint: string; model: string }) {
  const context = taskContext(runId);
  if (!context || !runId) return;
  taskTransaction(db(), () => {
    const attempt = binding(runId);
    if (getRun(runId)?.status !== "running" || attempt?.state !== "running" || attempt.parent_run_id) throw new Error("Only an active parent attempt can transfer task responsibility.");
    const changed = db().prepare("UPDATE agent_tasks SET owner_bot_id=? WHERE id=? AND owner_bot_id=?")
      .run(handoff.toBotId, context.taskId, handoff.fromBotId);
    if (!changed.changes) throw new Error("The responsible bot changed before this transfer. No task ownership was changed.");
    db().prepare("UPDATE conversations SET bot_id=?, model=?, endpoint=?, updated=? WHERE id=?")
      .run(handoff.toBotId, handoff.model, handoff.endpoint, Date.now(), getRun(runId)!.conversation_id);
    appendTaskEvent(db(), context.taskId, runId, "task_owner_transferred", { ...handoff, approved: true });
  });
}

/** atRunStart: a snapshot taken once per run, so the prompt head does not change with every request; the allowance itself is enforced live by reserveTaskRound. */
export function taskRecoveryInstruction(runId?: string, options: { atRunStart?: boolean } = {}): string {
  const context = taskContext(runId);
  if (!context) return "";
  const remaining = options.atRunStart ? { remainingModelRequestsAtRunStart: context.roundsRemaining } : { remainingModelRequests: context.roundsRemaining };
  const allowance = taskRequestAllowance(runId);
  return `\n\nServer-owned task state: ${JSON.stringify({ taskId: context.taskId, attempt: context.attempt, previousRunId: context.previousRunId, parentRunId: context.parentRunId,
    ...remaining, ...(allowance?.parentReserve ? { parentReviewReserve: allowance.parentReserve, [options.atRunStart ? "usableModelRequestsAtRunStart" : "usableModelRequests"]: allowance.usableRequests } : {}), totalModelRequestLimit: context.roundLimit, contractVersion: context.contractVersion, criteriaFrozen: context.actionsStarted && context.contractVersion > 0 })}. A zero request limit and null remaining count mean there is no fixed request cap. Continue and consultation share this task's request allowance. Stop, permissions, repetition guards and verification still apply. A completed attempt is not independent evidence that the user's goal is satisfied. Preserve the original criteria; use actual tools to verify current artifacts.${context.actionsStarted && context.contractVersion === 0 && !context.parentRunId ? " No versioned acceptance criteria were recorded. Before continuing multi-step implementation, recover the original requested outcomes and register them with set_task_contract if no saved contract exists. Do not reduce the goal to checks that already pass." : ""}`;
}

export type TaskUsage = { purpose: string; endpoint: string; model: string; promptTokens?: number; completionTokens?: number; reported?: boolean; error?: string };

/**
 * The hourly brake on work that runs without the user (owner decision 2026-12-10). A scheduled run and the workers
 * below it may have no request limit, no time limit and Auto approvals, as the owner's own settings did: a run that
 * loops where nobody watches then ran until someone noticed. unattendedRequestsPerHour (lib/storage/harnessSettings.ts)
 * bounds the model requests such work makes in any hour; a chat a person started is neither counted nor limited.
 */
const HOUR_MS = 3_600_000;
/** A run the scheduler started, or a worker directly below one: the same runs untrustedContent.ts calls unattended. */
const UNATTENDED = "(a.run_id IN (SELECT run_id FROM scheduled_task_runs) OR a.parent_run_id IN (SELECT run_id FROM scheduled_task_runs))";
/** Whether a run works without the user, by the same rule. */
export function runsUnattended(runId: string): boolean {
  return Boolean(db().prepare(`SELECT 1 FROM task_attempts a WHERE a.run_id = ? AND ${UNATTENDED}`).get(runId));
}
/** Model requests made since `since` by work that runs without the user: its runs' requests, and the app's own outside a run. */
export function unattendedRequestsSince(since: number): number {
  const runs = (db().prepare(`SELECT count(*) AS n FROM task_usage u JOIN task_attempts a ON a.run_id = u.run_id WHERE u.created >= ? AND ${UNATTENDED}`)
    .get(since) as { n: number }).n;
  return runs + (upkeepStore().prepare("SELECT count(*) AS n FROM upkeep_requests WHERE created >= ?").get(since) as { n: number }).n;
}

/**
 * Model requests the app makes by itself outside any run: the memory upkeep's merge of notes (lib/memory/memoryMerge.ts)
 * is the first. No run, so no task to charge: each is a row here with what it was for, whose bot, the connection and
 * model, the tokens the server reported and how it failed. No prompt and no answer. The rows count toward the hour of
 * work without the user (unattendedRequestsSince), and nothing of a run's own accounting reads or writes them.
 * The table is made on first use, as routing_model_requests is (lib/team/routingModelUsage.ts).
 */
export type UpkeepRequest = { purpose: string; botId: string; endpoint: string; model: string };
const upkeepTables = new WeakSet<object>();
function upkeepStore() {
  const handle = db();
  if (upkeepTables.has(handle)) return handle;
  handle.exec(`CREATE TABLE IF NOT EXISTS upkeep_requests (
    id TEXT PRIMARY KEY, purpose TEXT NOT NULL, bot_id TEXT NOT NULL, endpoint TEXT NOT NULL, model TEXT NOT NULL,
    prompt_tokens INTEGER, completion_tokens INTEGER, error TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL)`);
  upkeepTables.add(handle);
  return handle;
}
/** Before the request is sent. Rows older than thirty days go: the hour's count needs one hour of them. */
export function reserveUpkeepRequest(request: UpkeepRequest, now = Date.now()): string {
  const handle = upkeepStore(), id = newId();
  handle.prepare("DELETE FROM upkeep_requests WHERE created < ?").run(now - 30 * 24 * HOUR_MS);
  handle.prepare("INSERT INTO upkeep_requests(id,purpose,bot_id,endpoint,model,created) VALUES (?,?,?,?,?,?)")
    .run(id, request.purpose, request.botId, request.endpoint, request.model, now);
  return id;
}
/** What the server reported for it, or how it failed; absent usage is never zero. */
export function settleUpkeepRequest(id: string, usage: Pick<TaskUsage, "promptTokens" | "completionTokens" | "error">) {
  upkeepStore().prepare(`UPDATE upkeep_requests SET prompt_tokens=coalesce(?,prompt_tokens),completion_tokens=coalesce(?,completion_tokens),
    error=coalesce(?,error) WHERE id=?`).run(tokenCount(usage.promptTokens), tokenCount(usage.completionTokens), usage.error ?? null, id);
}
export type UpkeepRequestRow = UpkeepRequest & { promptTokens: number | null; completionTokens: number | null; error: string; created: number };
/** The requests the app made by itself since `since`, newest first. */
export function upkeepRequestsSince(since: number): UpkeepRequestRow[] {
  return upkeepStore().prepare(`SELECT purpose, bot_id AS botId, endpoint, model, prompt_tokens AS promptTokens,
    completion_tokens AS completionTokens, error, created FROM upkeep_requests WHERE created >= ? ORDER BY created DESC, rowid DESC`)
    .all(since) as UpkeepRequestRow[];
}
/** Ends the run as any exhausted budget does (isTaskBudgetError), with the reason a user can act on. */
export class UnattendedCapError extends TaskBudgetError {
  constructor(cap: number) {
    super(cap);
    this.message = `Work that runs without you reached its limit of ${cap} model requests in an hour, so this run stopped. `
      + "The limit is a brake on a run that loops where nobody watches. Raise it or turn it off in Settings > Agent, or continue this task yourself.";
  }
}
const capNotice = globalThis as typeof globalThis & { sparkUnattendedCapNoticeAt?: number };
/** Refuses a request of unattended work once the hour's limit is used, and says so once an hour (lib/platform/attention.ts). */
function assertUnattendedAllowance(context: TaskContext, runId: string) {
  const cap = harnessSettings().unattendedRequestsPerHour;
  if (!cap || !runsUnattended(runId)) return;
  const now = Date.now();
  if (unattendedRequestsSince(now - HOUR_MS) < cap) return;
  taskTransaction(db(), () => appendTaskEvent(db(), context.taskId, runId, "unattended_cap_reached", { cap }));
  if (now - (capNotice.sparkUnattendedCapNoticeAt ?? 0) >= HOUR_MS) {
    capNotice.sparkUnattendedCapNoticeAt = now;
    needsAttention({ kind: "autonomy_cap", title: "Work without you reached its hourly limit", conversationId: getRun(runId)?.conversation_id,
      reason: `It made ${cap} model requests in an hour, so a run stopped and scheduled tasks wait. Change the limit in Settings > Agent.` });
  }
  throw new UnattendedCapError(cap);
}
/** Reserve before dispatch; parallel children cannot spend the same allowance. */
export function reserveTaskRound(runId?: string, options: { allowCompleted?: boolean; reserveClosing?: boolean; request?: TaskUsage } = {}): string | undefined {
  const context = taskContext(runId);
  if (!context || !runId) return;
  assertUnattendedAllowance(context, runId);
  const parentReserve = taskRequestAllowance(runId)!.parentReserve;
  // Actions, reducers and transport retries leave the child's own closing slot above the parent's reserve.
  // Its explicitly labelled closing request may spend that one slot; ordinary delegated workers keep existing policy.
  const ownClosingReserve = options.reserveClosing && !(parentReserve && options.request?.purpose === "closing_summary") ? 1 : 0;
  const reserved = parentReserve + ownClosingReserve;
  const reservation = taskTransaction(db(), () => {
    if (getRun(runId)?.status === "running") assertRunMayAct(db(), runId);
    const allowedStates = options.allowCompleted ? ["running", "completed", ...(options.request?.purpose === "learning" ? ["failed"] : [])] : ["running"];
    if (!allowedStates.includes(getRun(runId)?.status ?? "") || !allowedStates.includes(binding(runId)?.state ?? "")) throw new Error("This task attempt is no longer running.");
    const changed = db().prepare("UPDATE agent_tasks SET rounds_used=rounds_used+1 WHERE id=? AND (request_limit_unlimited=1 OR rounds_used<round_limit-?)").run(context.taskId, reserved);
    const requestId = changed.changes && options.request ? recordTaskUsage(runId, options.request) : undefined;
    appendTaskEvent(db(), context.taskId, runId, changed.changes ? "model_request_reserved" : options.reserveClosing ? "closing_request_preserved" : "model_budget_exhausted", requestId ? { requestId, purpose: options.request!.purpose } : {});
    return { allowed: Boolean(changed.changes), requestId };
  });
  if (!reservation.allowed) throw new TaskBudgetError(context.roundLimit, Boolean(reserved && (taskContext(runId)!.roundsRemaining ?? Infinity) > 0), parentReserve, ownClosingReserve);
  return reservation.requestId;
}

/** Explicit settings action only; never reopen a task or reset its accumulated usage. */
export function updatePendingTaskRequestLimits(limit: number): number {
  if (!Number.isInteger(limit) || limit < 0 || limit > 1000) throw new Error("Task request limit must be from 0 to 1000; 0 means unlimited.");
  const handle = db();
  return taskTransaction(handle, () => {
    if (handle.prepare("SELECT 1 FROM runs WHERE status='running' LIMIT 1").get()) throw new Error("Stop active runs before changing existing task limits.");
    const rows = handle.prepare("SELECT * FROM agent_tasks WHERE state IN ('failed','interrupted','needs_review','budget_exhausted')").all() as TaskRow[];
    let updated = 0;
    for (const row of rows) {
      const previousLimit = row.request_limit_unlimited ? 0 : row.round_limit;
      if (previousLimit === limit) continue;
      // Preserve a useful fallback for an older app that does not know the flag.
      handle.prepare("UPDATE agent_tasks SET round_limit=?,request_limit_unlimited=? WHERE id=?").run(limit || row.round_limit, limit === 0 ? 1 : 0, row.id);
      appendTaskEvent(handle, row.id, null, "task_request_limit_changed", { previousLimit, limit, roundsUsed: row.rounds_used });
      updated++;
    }
    return updated;
  });
}

/** A token count as it is stored: null when none was given or it is not a usable number. */
const tokenCount = (value?: number) => Number.isSafeInteger(value) && value! >= 0 ? value! : null;

export function recordTaskUsage(runId: string | undefined, usage: TaskUsage) {
  const context = taskContext(runId);
  if (!context || !runId) return;
  const input = tokenCount(usage.promptTokens), output = tokenCount(usage.completionTokens);
  const id = newId();
  db().prepare("INSERT INTO task_usage VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(id, context.taskId, runId, usage.purpose, usage.endpoint, usage.model,
    input, output, input === null && output === null ? "unknown" : usage.reported ? "reported" : "estimated", usage.error ?? "", Date.now());
  return id;
}

/** Update only the reservation belonging to this dispatch; absent usage is never zero. */
export function settleTaskUsage(id: string, usage: Pick<TaskUsage, "promptTokens" | "completionTokens" | "reported" | "error">) {
  const input = tokenCount(usage.promptTokens), output = tokenCount(usage.completionTokens);
  db().prepare("UPDATE task_usage SET prompt_tokens=coalesce(?,prompt_tokens),completion_tokens=coalesce(?,completion_tokens),quality=CASE WHEN ? IS NOT NULL OR ? IS NOT NULL THEN ? ELSE quality END,error=CASE WHEN ? IS NOT NULL THEN ? ELSE error END WHERE id=?")
    .run(input, output, input, output, usage.reported ? "reported" : "estimated", usage.error ?? null, usage.error ?? null, id);
}

/** The task's latest contract or the version referenced by a successful tool receipt. */
export function savedTaskContract(runId?: string, version?: number): TaskContract | null {
  const context = taskContext(runId);
  if (!context?.contractVersion) return null;
  const row = db().prepare("SELECT payload FROM task_contracts WHERE task_id=? AND version=?")
    .get(context.taskId, version ?? context.contractVersion) as { payload: string } | undefined;
  return row ? readContract(JSON.parse(row.payload)) : null;
}

/**
 * Records a contract version. Only the task's active owner may do it; workers return findings instead.
 * What may change is decided by lib/harness/contract.ts before this is called; a contract that did not change
 * is not a new version, so retries never look like progress. `changes` are what this version revised: the checks it
 * replaced after work started and the requirement kinds it corrected. They are recorded with it and shown with the result.
 *
 * The active owner is the task's own root run in the task's chat, acting for the bot that owns the task.
 * `actingBotId` is the bot that speaks in the run now. The owner is who acts, not whose chat it is: a coding task is
 * owned by its coordinator while the chat stays with the bot the user addressed (pinCodingConfig in
 * lib/team/codingOrchestrationState.ts), and a handoff inside a run moves the owner to the next speaker
 * (recordTaskHandoff). Compared with the chat's bot, a coordinator in a colleague's chat could never record its
 * contract, and no worker would start. A call that names no bot is judged by the chat's bot.
 */
export function recordTaskContract(runId: string | undefined, contract: TaskContract,
  changes: { revisions?: Revision[]; kinds?: CorrectedKind[] } = {}, actingBotId?: string) {
  const revisions = changes.revisions ?? [], kinds = changes.kinds ?? [];
  const context = taskContext(runId);
  if (!context || !runId) return;
  return taskTransaction(db(), () => {
    assertRunMayAct(db(), runId);
    const owner = task(context.taskId), run = getRun(runId)!;
    const acting = actingBotId ?? getConversation(run.conversation_id)?.bot_id;
    if (context.parentRunId || run.conversation_id !== owner.conversation_id || acting !== owner.owner_bot_id)
      throw new Error("Only the task's active owner may record or change its contract; workers return findings to the owner.");
    const hash = contractDigest(contract);
    const previous = owner.contract_version
      ? db().prepare("SELECT digest FROM task_contracts WHERE task_id=? AND version=?").get(context.taskId, owner.contract_version) as { digest: string } | undefined
      : undefined;
    if (previous?.digest === hash) return { version: owner.contract_version, unchanged: true };
    const version = owner.contract_version + 1;
    db().prepare("INSERT INTO task_contracts VALUES (?,?,?,?,?,?)").run(context.taskId, version, hash, JSON.stringify(contract), runId, Date.now());
    db().prepare("UPDATE agent_tasks SET contract_version=? WHERE id=?").run(version, context.taskId);
    appendTaskEvent(db(), context.taskId, runId, revisions.length ? "checks_revised" : kinds.length ? "kinds_corrected" : "contract_recorded",
      { version, digest: hash, ...(owner.contract_version ? { previousVersion: owner.contract_version } : {}), ...(revisions.length ? { revisions } : {}),
        ...(kinds.length ? { kinds } : {}) });
    saveContract(run.conversation_id, contract);
    return { version, unchanged: false };
  });
}

export function markTaskAction(runId?: string) {
  const context = taskContext(runId);
  if (!context || !runId) return;
  taskTransaction(db(), () => {
    if (getRun(runId)?.status !== "running") throw new Error("This task attempt is no longer running.");
    const changed = db().prepare("UPDATE agent_tasks SET action_started=1 WHERE id=? AND action_started=0").run(context.taskId);
    if (changed.changes) appendTaskEvent(db(), context.taskId, runId, "task_criteria_frozen", {});
  });
}

export function taskEvents(runId: string, afterSequence = 0) {
  const context = taskContext(runId);
  return context ? db().prepare("SELECT sequence,run_id,type,payload,created FROM task_events WHERE task_id=? AND sequence>? ORDER BY sequence LIMIT 500")
    .all(context.taskId, Math.max(0, Math.floor(afterSequence))) : [];
}
