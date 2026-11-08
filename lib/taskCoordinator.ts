import { createHash } from "node:crypto";
import { db, getAgentState, getConversation, getRun, listMessages, listRuns, newId, saveContract } from "./db";
import { appendTaskEvent, taskTransaction } from "./taskSchema";
import { harnessSettings } from "./harnessSettings";
import type { PlanStep, TaskContract } from "./types";
import { assertRunMayAct } from "./runLifecycle";
import { assertContractStrengthening } from "./contractCoverage";
import { assertCorrectionEvidence, type CheckCorrection } from "./contractCorrection";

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
const digest = (value: unknown): string => createHash("sha256").update(JSON.stringify(value)).digest("hex");
// Tool normalization already fixes the contract's shape. Property insertion
// order and the submitting attempt's ID do not create new acceptance criteria.
// Array order and every actual criterion remain significant.
const orderedContractValue = (value: unknown): unknown => Array.isArray(value) ? value.map(orderedContractValue) : value && typeof value === "object"
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, orderedContractValue(item)])) : value;
const sameContract = (left: TaskContract, right: TaskContract) => JSON.stringify(orderedContractValue({ ...left, runId: undefined })) === JSON.stringify(orderedContractValue({ ...right, runId: undefined }));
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
      if (saved) storeContract(taskId, previous.id, saved);
      const acted = listMessages(run.conversation_id).some(row => row.run_id === previous.id && row.role === "tool" && ["write_file", "edit_file", "generate_image", "run_command", "mcp_call"].includes(row.name));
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

/** The same task-bound plan feeds context recovery and the completion fence.
 * A later task's conversation projection cannot supply this task's plan. */
export const TASK_WORKING_NOTES_CHARS = 3000;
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

/** Reserve before dispatch; parallel children cannot spend the same allowance. */
export type TaskUsage = { purpose: string; endpoint: string; model: string; promptTokens?: number; completionTokens?: number; reported?: boolean; error?: string };
export function reserveTaskRound(runId?: string, options: { allowCompleted?: boolean; reserveClosing?: boolean; request?: TaskUsage } = {}): string | undefined {
  const context = taskContext(runId);
  if (!context || !runId) return;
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

export function recordTaskUsage(runId: string | undefined, usage: TaskUsage) {
  const context = taskContext(runId);
  if (!context || !runId) return;
  const tokens = (value?: number) => Number.isSafeInteger(value) && value! >= 0 ? value! : null;
  const input = tokens(usage.promptTokens), output = tokens(usage.completionTokens);
  const id = newId();
  db().prepare("INSERT INTO task_usage VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(id, context.taskId, runId, usage.purpose, usage.endpoint, usage.model,
    input, output, input === null && output === null ? "unknown" : usage.reported ? "reported" : "estimated", usage.error ?? "", Date.now());
  return id;
}

/** Update only the reservation belonging to this dispatch; absent usage is never zero. */
export function settleTaskUsage(id: string, usage: Pick<TaskUsage, "promptTokens" | "completionTokens" | "reported" | "error">) {
  const tokens = (value?: number) => Number.isSafeInteger(value) && value! >= 0 ? value! : null;
  const input = tokens(usage.promptTokens), output = tokens(usage.completionTokens);
  db().prepare("UPDATE task_usage SET prompt_tokens=coalesce(?,prompt_tokens),completion_tokens=coalesce(?,completion_tokens),quality=CASE WHEN ? IS NOT NULL OR ? IS NOT NULL THEN ? ELSE quality END,error=CASE WHEN ? IS NOT NULL THEN ? ELSE error END WHERE id=?")
    .run(input, output, input, output, usage.reported ? "reported" : "estimated", usage.error ?? null, usage.error ?? null, id);
}

export function assertTaskContractMutable(runId?: string, next?: TaskContract, correction?: CheckCorrection) {
  const context = taskContext(runId);
  if (!context?.actionsStarted && !correction) return;
  if (!context) throw new Error("Check correction requires a durable task.");
  if (!next || !runId) throw new Error("The task's acceptance criteria are frozen after its first action, including across Continue. The owner may only append verification checks and coverage; changed scope requires a new user task.");
  assertRunMayAct(db(), runId);
  const owner = task(context.taskId), run = getRun(runId)!;
  if (context.parentRunId || run.conversation_id !== owner.conversation_id || getConversation(run.conversation_id)?.bot_id !== owner.owner_bot_id)
    throw new Error("The task's acceptance criteria are frozen. Only its active owner may strengthen verification; workers must return findings to the owner.");
  const stored = db().prepare("SELECT payload FROM task_contracts WHERE task_id=? AND version=?").get(context.taskId, context.contractVersion) as { payload: string } | undefined;
  // Older direct-owner tasks could execute before recording any criteria. An
  // absent contract cannot be frozen: permit its first owner registration, but
  // never replace a missing versioned record or an existing legacy contract.
  // After registration the ordinary strengthening-only rule applies, including
  // across Continue. This grants no verification or completion credit.
  if (!stored && context.contractVersion === 0 && !correction && !getAgentState(run.conversation_id).contract) return;
  if (!stored) throw new Error("The task's acceptance criteria are frozen and the original contract is unavailable; no replacement was saved.");
  const previous: TaskContract = JSON.parse(stored.payload);
  if (correction) assertCorrectionEvidence(previous, next, correction, getAgentState(run.conversation_id).verification, run.workspace);
  else if (!sameContract(previous, next)) assertContractStrengthening(previous, next);
}

function storeContract(taskId: string, runId: string, contract: TaskContract, strengthened = false) {
  const row = task(taskId), payload = JSON.stringify(contract), hash = digest({ ...contract, runId: undefined });
  const previous = row.contract_version ? db().prepare("SELECT payload FROM task_contracts WHERE task_id=? AND version=?").get(taskId, row.contract_version) as { payload: string } | undefined : undefined;
  if (previous && sameContract(JSON.parse(previous.payload), contract)) return { version: row.contract_version, unchanged: true };
  const version = row.contract_version + 1;
  db().prepare("INSERT INTO task_contracts VALUES (?,?,?,?,?,?)").run(taskId, version, hash, payload, runId, Date.now());
  db().prepare("UPDATE agent_tasks SET contract_version=? WHERE id=?").run(version, taskId);
  appendTaskEvent(db(), taskId, runId, strengthened ? "contract_strengthened" : "contract_recorded", { version, digest: hash, ...(strengthened ? { previousVersion: row.contract_version, originalCriteriaPreserved: true } : {}) });
  return { version, unchanged: false };
}

/** Both the immutable version and existing conversation projection commit together. */
export function recordTaskContract(runId: string | undefined, contract: TaskContract, correction?: CheckCorrection) {
  const context = taskContext(runId);
  if (!context || !runId) return;
  return taskTransaction(db(), () => {
    assertRunMayAct(db(), runId);
    const owner = task(context.taskId), run = getRun(runId)!;
    if (context.parentRunId || run.conversation_id !== owner.conversation_id || getConversation(run.conversation_id)?.bot_id !== owner.owner_bot_id)
      throw new Error("Only its active owner may record or strengthen the task's acceptance criteria; workers must return findings to the owner.");
    assertTaskContractMutable(runId, contract, correction);
    const prior = correction ? getAgentState(run.conversation_id) : null;
    const strengthened = !correction && context.contractVersion > 0 && context.actionsStarted;
    const stored = storeContract(context.taskId, runId, contract, strengthened);
    if (correction) appendTaskEvent(db(), context.taskId, runId, "contract_check_corrected", {
      version: stored.version, previousVersion: context.contractVersion, ...correction,
      previousCheck: prior!.contract!.checks[correction.index], correctedCheck: contract.checks[correction.index],
      verificationCheckedAt: prior!.verification!.checkedAt, failedContractHash: prior!.verification!.contractHash,
      userRequirementsPreserved: true, requiresNewVerificationAndReview: true,
    });
    if (!stored.unchanged) saveContract(run.conversation_id, contract);
    return { ...stored, strengthened: strengthened && !stored.unchanged };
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
