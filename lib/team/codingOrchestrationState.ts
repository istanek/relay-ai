import { createHash } from "node:crypto";
import type { TaskContract } from "../types";
import { db, getAgentState, getRun, getSetting, listMessages, listRuns, setSetting } from "../storage/db";
import { getBot } from "./bots";
import { resolveEndpoint } from "../models/provider";
import { recordedTaskPlan, taskContext } from "./taskCoordinator";
import { splitHandle } from "../prompt/observations";
import { deliverableArtifactPaths, registeredArtifacts } from "../review/artifactRegistry";
import type { BotProfile } from "./botTypes";
import { activeChecks } from "../harness/contract";
import { INSPECTION_STALL_REASON } from "../agent/runProgress";
import { planProjectChecks } from "../review/projectChecks";
import { appendTaskEvent, taskTransaction } from "../storage/taskSchema";
import { CODE_CHANGING_TOOLS } from "../tools/toolRegistry";

export type CodingOrchestrationConfig = { orchestratorBotId: string; workerBotId: string; maxRepairs: number; autoRouting: boolean };
type Pinned = CodingOrchestrationConfig & { worker: BotProfile; endpoint: string; model: string; connectionHash: string; repairPolicy?: "budget" };
const defaults: CodingOrchestrationConfig = { orchestratorBotId: "spark", workerBotId: "spark", maxRepairs: 1, autoRouting: false };
export function codingOrchestrationConfig(): CodingOrchestrationConfig {
  const raw = getSetting("coding.orchestration");
  return raw ? { autoRouting: true, ...JSON.parse(raw) } : { ...defaults };
}
export function validateCodingConfig(value: unknown): CodingOrchestrationConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Choose a coding orchestrator and worker.");
  const v = value as Record<string, unknown>;
  if (Object.keys(v).some(key => !["orchestratorBotId", "workerBotId", "maxRepairs", "autoRouting"].includes(key))) throw new Error("Unknown coding setting.");
  if (v.autoRouting !== undefined && typeof v.autoRouting !== "boolean") throw new Error("Choose whether to route coding requests automatically.");
  if (![v.orchestratorBotId, v.workerBotId].every(id => typeof id === "string" && id.length > 0 && id.length <= 100)) throw new Error("Choose both coding bots.");
  if (!Number.isInteger(v.maxRepairs) || Number(v.maxRepairs) < 0 || Number(v.maxRepairs) > 2) throw new Error("Choose zero to two coding repair attempts.");
  const config = v as CodingOrchestrationConfig, main = getBot(config.orchestratorBotId), worker = getBot(config.workerBotId);
  if (main.computerAccess || worker.computerAccess) throw new Error("Protected computer-assistance bots cannot be a coding orchestrator or worker.");
  for (const name of ["set_task_contract", "read_file", "verify_task"]) if (main.tools && !main.tools.includes(name)) throw new Error(`${main.name} needs ${name} for coding orchestration.`);
  if (worker.tools && !worker.tools.some(name => CODE_CHANGING_TOOLS.includes(name))) throw new Error(`${worker.name} needs file editing or command tools.`);
  return { orchestratorBotId: main.id, workerBotId: worker.id, maxRepairs: config.maxRepairs, autoRouting: v.autoRouting !== false };
}
export function saveCodingOrchestrationConfig(value: unknown) {
  const config = validateCodingConfig(value); setSetting("coding.orchestration", JSON.stringify(config)); return config;
}
export const codingConnectionHash = (endpoint: ReturnType<typeof resolveEndpoint>) => createHash("sha256").update(JSON.stringify(endpoint)).digest("hex");
export function prepareCodingConfig(value = codingOrchestrationConfig(), fallback?: { endpoint?: string; model?: string }, automatic = false): Pinned {
  const config = validateCodingConfig(value), worker = getBot(config.workerBotId);
  const endpoint = resolveEndpoint(worker.endpoint || fallback?.endpoint), model = worker.model || fallback?.model || "";
  if (!model) throw new Error("Choose a model for the coding worker.");
  return { ...config, worker, endpoint: endpoint.id, model, connectionHash: codingConnectionHash(endpoint), ...(automatic ? { repairPolicy: "budget" as const } : {}) };
}
export function codingStore() {
  const handle = db();
  handle.exec(`CREATE TABLE IF NOT EXISTS coding_tasks (
    task_id TEXT PRIMARY KEY REFERENCES agent_tasks(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, config TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS coding_workers (
    run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
    task_id TEXT NOT NULL REFERENCES coding_tasks(task_id) ON DELETE CASCADE,
    parent_run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE, ordinal INTEGER NOT NULL,
    UNIQUE(task_id,ordinal));
    CREATE TABLE IF NOT EXISTS coding_worker_budgets (
    run_id TEXT PRIMARY KEY REFERENCES coding_workers(run_id) ON DELETE CASCADE,
    parent_reserve INTEGER NOT NULL CHECK(parent_reserve BETWEEN 3 AND 24));`);
  return handle;
}
export function pinCodingConfig(runId: string, config: Pinned) {
  const task = taskContext(runId), run = getRun(runId);
  if (!task || !run || task.parentRunId) throw new Error("Coding mode requires a root run.");
  codingStore().prepare("INSERT INTO coding_tasks VALUES (?,?,?)").run(task.taskId, run.conversation_id, JSON.stringify(config));
  db().prepare("UPDATE agent_tasks SET owner_bot_id=? WHERE id=?").run(config.orchestratorBotId, task.taskId);
}
export function codingTask(runId?: string): (Pinned & { taskId: string; conversationId: string }) | null {
  const task = taskContext(runId); if (!task || task.parentRunId) return null;
  const row = codingStore().prepare("SELECT * FROM coding_tasks WHERE task_id=?").get(task.taskId) as { config: string; conversation_id: string } | undefined;
  return row ? { ...JSON.parse(row.config), taskId: task.taskId, conversationId: row.conversation_id } : null;
}
/** Continue a stalled, multi-step software implementation through the existing
 * serial worker path. This is a fresh implementation context for the SAME bot,
 * not team selection, a new task, a budget reset or independent peer review.
 * Only an explicit Continue after measured inspection stagnation qualifies. */
export function recoverStalledCodingContinuation(runId: string): boolean {
  const run = getRun(runId), task = taskContext(runId);
  if (!run || run.status !== "running" || !task?.previousRunId || task.parentRunId || codingTask(runId)) return false;
  const previous = getRun(task.previousRunId);
  if (previous?.status !== "needs_review" || !previous.error?.startsWith(INSPECTION_STALL_REASON)) return false;
  const plan = recordedTaskPlan(run.conversation_id, runId);
  if (!plan || plan.steps.length < 2 || !plan.steps.some(step => step.status !== "completed")) return false;
  const contract = getAgentState(run.conversation_id).contract;
  // A frozen command-based or non-file contract cannot be converted to the
  // coordinator's structured criteria. Preserve it and the direct mode.
  if (contract && codingContractRequirement(contract)) return false;
  let worker: BotProfile, config: CodingOrchestrationConfig;
  try {
    worker = getBot(task.ownerBotId);
    if (JSON.stringify(worker) !== run.bot_snapshot) return false;
    config = validateCodingConfig({ orchestratorBotId: worker.id, workerBotId: worker.id, maxRepairs: 1, autoRouting: false });
  } catch { return false; } // Deleted/restricted bots never gain new permissions.
  const paths = registeredArtifacts(runId, true).filter(item => !item.temporary && ["write_file", "edit_file"].includes(item.producer)).map(item => item.path);
  // Recorded source mutations AND an actual software project are required;
  // a research plan, PDF helper or arbitrary workspace files are insufficient.
  if (!planProjectChecks(paths, run.workspace).checks.some(check => check.kind === "project")) return false;
  const endpoint = resolveEndpoint(run.endpoint);
  return taskTransaction(db(), () => {
    if (getRun(runId)?.status !== "running" || codingTask(runId)) return false;
    pinCodingConfig(runId, { ...config, worker, endpoint: endpoint.id, model: run.model,
      connectionHash: codingConnectionHash(endpoint), repairPolicy: "budget" });
    appendTaskEvent(db(), task.taskId, runId, "coding_continuation_recovered", {
      previousRunId: previous.id, botId: worker.id, endpoint: endpoint.id, model: run.model,
      reason: "inspection_stagnation", strategy: "same_bot_serial_implementation_batches",
    });
    return true;
  });
}
export function codingConversation(conversationId?: string) {
  return conversationId ? codingTask(listRuns(conversationId).find(run => run.status === "running")?.id) : null;
}
export function codingChildren(runId: string) {
  const task = codingTask(runId); if (!task) return [];
  return codingStore().prepare("SELECT r.*,w.ordinal FROM coding_workers w JOIN runs r ON r.id=w.run_id WHERE w.task_id=? ORDER BY w.ordinal").all(task.taskId) as (NonNullable<ReturnType<typeof getRun>> & { ordinal: number })[];
}
/** A worker batch that ended because its model did not answer (HTTP 5xx/429, a connection that failed or dropped, no output). */
export function workerModelUnavailable(run: { status: string; error?: string | null }): boolean {
  return run.status === "failed"
    && /returned (?:429|5\d\d)\b|fetch failed|ECONNRE(?:SET|FUSED)|Could not reach the model connection|stopped producing output|produced no output/i.test(run.error ?? "");
}
/** Batches that count against the repair limit: one whose model never answered did no work, so it is not an attempt. */
export const repairAttempts = <Batch extends { status: string; error?: string | null }>(children: readonly Batch[]) =>
  children.filter(child => !workerModelUnavailable(child));
export function codingParentRun(childRunId: string): string | undefined {
  return (codingStore().prepare("SELECT parent_run_id FROM coding_workers WHERE run_id=?").get(childRunId) as { parent_run_id: string } | undefined)?.parent_run_id;
}
/**
 * Whether the contract a run works under takes command checks. A coding task's does not: its coordinator proves the
 * work with file, browser and project checks, and its workers read the same contract.
 */
export function contractTakesCommands(runId?: string): boolean {
  return !runId || !codingTask(codingParentRun(runId) ?? runId);
}
/** Current intake facts for the ordinary checkpoint and bounded progress
 * correction. No new workflow state, implicit contract or automatic dispatch. */
export function codingIntakeInstruction(runId?: string): string {
  const config = codingTask(runId);
  if (!config || !runId || codingChildren(runId).length) return "";
  const requirement = codingContractRequirement(getAgentState(config.conversationId).contract);
  const next = requirement
    ? `Next action: set_task_contract from the original request and requirements. ${requirement} Preserve the full task scope; do not invent or weaken checks.`
    : `Next action: dispatch_coding_worker with a bounded first implementation batch for ${config.worker.name}, the original requirement paths and the requested baseline command. The worker receives the original user request as well as your assignment.`;
  return `\nCoding intake: no coding worker has run. ${next} The worker can run the baseline and inspect implementation details; you need not read every source/test file before dispatch. If a specific requirement is still missing, read that page once. Owner source review and verify_task follow the worker handback, not intake. This guidance does not change permissions, frozen criteria or approval requirements.`;
}
/** What a coding task's contract still lacks before a worker can start; null when it is ready. */
export function codingContractRequirement(contract: TaskContract | null | undefined): string | null {
  if (!contract) return "Record the task contract (set_task_contract) before dispatching the coding worker.";
  if (activeChecks(contract).some(check => check.kind === "command"))
    return "The coding coordinator's contract has command checks; replace them with revise_checks (file, browser or project checks).";
  return null;
}
/** Product mutations; browser captures remain evidence, not automatic source-review obligations. */
export function codingArtifactPaths(runId?: string): string[] {
  if (!runId) return [];
  const paths = new Set<string>(), children = codingChildren(runId);
  for (const child of children) for (const artifact of registeredArtifacts(child.id)) {
    // Explicit contract targets are added by artifactPaths (lib/review/artifactVerification.ts), including requested screenshots.
    if (artifact.producer !== "browser") paths.add(artifact.path);
  }
  for (const child of children) for (const row of listMessages(child.conversation_id)) {
    if (row.run_id !== child.id || row.role !== "tool" || !["write_file", "edit_file"].includes(row.name)) continue;
    try { const value = JSON.parse(splitHandle(row.content).content); if (typeof value.path === "string") paths.add(value.path); } catch { /* Missing evidence stays missing. */ }
  }
  return deliverableArtifactPaths(runId, [...paths]);
}
/**
 * The coordinator's instruction. It is the one place that says when the contract's parts are written: the requirements
 * before dispatch, the browser checks of a page once the page exists. The contract tools take a check at any time.
 * Asked for browser assertions before dispatch, a coordinator invented the page's ids and structure for them: 11 of 28
 * checks of one task were wrong, the worker spent its batch on them, and a page whose items were all struck through
 * passed, because the assignment asked for an element a check could find. With the checks written after the handback
 * the same task had 9 wrong of 25, corrected by the coordinator alone, and the worker's batch took 9 rounds, not 14
 * (live runs of 2026-11-25). Reading the page first does not make the checks right; it keeps the wrong ones from the
 * worker and from the page.
 */
export function codingInstruction(runId?: string): string {
  const config = codingTask(runId); if (!config) return "";
  const repairs = config.repairPolicy === "budget"
    ? "You decide whether another repair is needed from source inspection and test results. Continue repairs until the original checks pass, a real blocker prevents progress, or the shared request/time budget is exhausted; there is no separate fixed repair count."
    : `Use at most ${config.maxRepairs} repair attempts across this entire task including Continue.`;
  return `\n\nCODING ORCHESTRATION: You plan and review; ${config.worker.name} implements. Briefly announce delegation, then use dispatch_coding_worker for implementation and code repairs. You cannot write files, run arbitrary shell, install runtimes/tools or call arbitrary MCP tools. Define the original contract BEFORE dispatch: the requirements, with structured file_exists/file_contains output paths and source_url criteria; do not supply command checks. Write the browser checks of a page once it exists: for a page the worker creates, after its handback, when you have read the source, with the selectors that are in it; for a page already in the workspace, read it first and they may come before dispatch. verify_task runs harness-owned syntax/page-load checks and project tests pinned to the worker handoff. Project test runners are executable project code, not an OS sandbox. Use structured browser checks for visible/hidden elements, text/value, loaded images and WebGL. Declare click/fill/reload steps for interactive acceptance; each scenario starts empty and reload preserves its own storage. Remaining semantic requirements still need actual evidence. Assign one coherent, verifiable batch: one behavior or a small set of directly related modules. Start with a foundation needed by later batches; do not assign every unfinished module at once. Include relevant paths and a check command, not a copy of the whole specification. The original request and frozen whole-task contract are inherited. After each handback, inspect changed source (every needed page/line), recorded workerEvidence and verify_task results, then assign the next unfinished batch or concrete repair. A partial batch may finish with inherited whole-task checks still failing; those failures remain yours to resolve. Review all resulting source and run verify_task BEFORE your final answer. Worker prose, hashes and its checks cannot replace your source inspection or verification. Use browser observations to target missing or risky behavior instead of blindly repeating every worker interaction; excerpts and stale evidence do not prove coverage. Send concrete defects back for repair, then review again. ${repairs} Retain frozen checks. Announce completion only after review and checks pass; otherwise state precisely what remains unverified. A worker handback is not task completion. Shared budgets and approvals still apply.`;
}
