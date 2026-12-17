import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { RoutingDecisionMetadata } from "./jevDecisionTelemetry";
import { contractDigest, type TaskContract } from "../harness/contract";

const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const parse = (value: unknown) => { try { return object(typeof value === "string" ? JSON.parse(value) : value); } catch { return {}; } };
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const includes = (values: readonly string[], value: unknown) => typeof value === "string" && values.includes(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const table = (handle: DatabaseSync, name: string) => Boolean(handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
// Bind every field, including browser assertion/selector/animation/count. Key order is not semantic.
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])])) : value;
const fingerprint = (check: unknown) => JSON.stringify(canonical(check));

/** Historical evidence only. This never reopens files, reruns commands or asserts that today's bytes are unchanged. */
export function recordedRunOutcome(run: { status: string; started: number; ended: number | null; receipt?: unknown }) {
  const receipt = parse(run.receipt), verification = object(receipt.verification), review = object(receipt.semanticReview);
  // The declared checks are the active ones: a replaced check stays in the ledger as superseded and is not run.
  // A contract saved before the ledger has no state on its checks, and all of them count.
  const contract = object(receipt.contract), results = array(verification.results);
  const checks = array(contract.checks).filter(check => object(check).state === undefined || object(check).state === "active");
  const resultCoverage = checks.filter(check => results.some(result => fingerprint(object(result).check) === fingerprint(check))).length;
  const timestampValid = finite(verification.checkedAt) && verification.checkedAt >= run.started && run.ended !== null && verification.checkedAt <= run.ended;
  // A verification is saved with the digest of what it ran on (contractDigest: objective, requirements, the check
  // ledger and reviews; run ids do not count). A receipt from before the ledger has the hash of its whole contract.
  const hashes = receipt.contract ? [createHash("sha256").update(JSON.stringify(receipt.contract)).digest("hex"),
    ...(Array.isArray(contract.requirements) && Array.isArray(contract.checks) ? [contractDigest(receipt.contract as TaskContract)] : [])] : [];
  const contractBound = typeof verification.contractHash === "string" && hashes.includes(verification.contractHash);
  const passed = verification.passed === true && results.length > 0 && results.every(result => object(result).passed === true);
  const supportedChecks = checks.length > 0 && resultCoverage === checks.length && timestampValid && contractBound && passed;
  const gaps = array(review.gaps).filter(item => typeof item === "string");
  const semantic = includes(["supported", "concern", "uncertain", "unavailable"], review.status) ? review.status as string
    : object(receipt.jevReview).applicability === "not_applicable" ? "not_applicable" : "not_measured";
  const unsupported = object(object(review.answers).unsupported_completion).decision === "yes";
  const unresolvedFailures = array(receipt.failures).filter(failure => object(failure).recovered !== true).length;
  const unresolvedOperations = array(receipt.operations).filter(operation => includes(["outcome_unknown", "executing"], object(operation).state)).length;
  const remoteOutcomeUnknown = array(receipt.operations).filter(operation => object(operation).state === "remote_outcome_unknown").length;
  const coverage = semantic === "not_measured" || semantic === "not_applicable" ? "not_measured"
    : review.coverage === "complete" && gaps.length === 0 ? "complete" : "partial";
  const completed = run.status === "completed" && run.ended !== null;
  return {
    terminalStatus: run.status, terminalCompleted: completed,
    verification: results.some(result => object(result).passed === false) || verification.passed === false ? "failed_checks"
      : supportedChecks ? "passed_declared_checks" : "unverified",
    declaredChecks: checks.length, checkedCriteria: resultCoverage, timestampValid, contractBound,
    semantic, semanticCoverage: coverage, semanticGapCount: gaps.length, unsupportedCompletion: unsupported,
    unresolvedFailures, unresolvedOperations, remoteOutcomeUnknown,
    // Even this is a recorded scope-specific result, not a human label or proof of whole-task correctness.
    recordedVerifiedCompletion: completed && supportedChecks && !unsupported && semantic !== "concern" && unresolvedFailures === 0 && unresolvedOperations === 0,
    evidenceScope: "saved_declared_checks_only" as const,
    elapsedMs: run.ended === null ? null : Math.max(0, run.ended - run.started),
  };
}

type UsageRow = { prompt_tokens: unknown; completion_tokens: unknown; quality?: unknown; error?: unknown; purpose?: unknown };
type DecisionRow = { id: string; batch_id: string | null; run_id: string | null; created: number; metadata: string };
type RunRow = { id: string; status: string; started: number; ended: number | null; receipt: string | Record<string, unknown>; parent_run_id: string | null };
export function measuredUsage(rows: UsageRow[]) {
  const sum = (key: "prompt_tokens" | "completion_tokens") => rows.some(row => finite(row[key])) ? rows.reduce((total, row) => total + (finite(row[key]) ? row[key] as number : 0), 0) : null;
  return { requests: rows.length, inputTokens: sum("prompt_tokens"), outputTokens: sum("completion_tokens"),
    completeUsage: rows.filter(row => finite(row.prompt_tokens) && finite(row.completion_tokens)).length,
    reportedUsage: rows.filter(row => row.quality === "reported" && finite(row.prompt_tokens) && finite(row.completion_tokens)).length,
    failedRequests: rows.filter(row => Boolean(row.error)).length };
}

function recoveryPlans(handle: DatabaseSync, taskId: string) {
  const actions = { repair: 0, gather_evidence: 0, needs_review: 0 }, fingerprints = new Set<string>();
  let unreadableReviews = 0, recordedPlans = 0;
  const rows = handle.prepare("SELECT content FROM messages WHERE role='tool' AND name='review_answer' AND run_id IN (SELECT run_id FROM task_attempts WHERE task_id=?)").all(taskId) as { content: string }[];
  for (const row of rows) {
    // The persisted observation marker is transport metadata, not review JSON.
    let result: Record<string, unknown>;
    try { result = object(JSON.parse(row.content.replace(/^@@obs:[A-Za-z0-9_]+@@\n/, ""))); } catch { unreadableReviews++; continue; }
    const recovery = object(result.recovery);
    if (!includes(Object.keys(actions), recovery.action)) continue;
    actions[recovery.action as keyof typeof actions]++; recordedPlans++;
    if (typeof recovery.fingerprint === "string" && /^[a-f0-9]{64}$/.test(recovery.fingerprint)) fingerprints.add(recovery.fingerprint);
  }
  return { reviewRows: rows.length, recordedPlans, actions, distinctFindings: fingerprints.size, unreadableReviews,
    executionOrBenefitProven: false };
}

/** Explicit read-only handle. A missing legacy table means unmeasured, never a fabricated zero-success cohort. */
export function readJevOutcomeReport(handle: DatabaseSync, options: { since?: number; limit?: number } = {}) {
  const limit = Math.max(1, Math.min(10000, Math.floor(options.limit ?? 1000))), since = options.since ?? 0;
  if (!finite(since) || !finite(limit)) throw new Error("Use a nonnegative timestamp and finite record limit.");
  const has = (name: string) => table(handle, name);
  const raw = has("jev_route_decisions") ? handle.prepare("SELECT * FROM jev_route_decisions WHERE created>=? ORDER BY created DESC,id LIMIT ?").all(since, limit + 1) as DecisionRow[] : [];
  const taskIds = new Set<string>();
  const decisions = raw.slice(0, limit).map(row => {
    const metadata = parse(row.metadata) as unknown as RoutingDecisionMetadata;
    const attempt = row.run_id && has("task_attempts") ? handle.prepare("SELECT task_id FROM task_attempts WHERE run_id=?").get(row.run_id) as { task_id: string } | undefined : undefined;
    if (attempt) taskIds.add(attempt.task_id);
    const jev = row.batch_id && has("jev_requests") ? handle.prepare("SELECT input_tokens AS prompt_tokens,output_tokens AS completion_tokens,'reported' AS quality,error,duration_ms FROM jev_requests WHERE batch_id=?").all(row.batch_id) as UsageRow[] : [];
    const model = row.batch_id && has("routing_model_requests") ? handle.prepare("SELECT prompt_tokens,completion_tokens,'reported' AS quality,error FROM routing_model_requests WHERE batch_id=?").all(row.batch_id) as UsageRow[] : [];
    return { id: row.id, created: row.created, runId: row.run_id, taskId: attempt?.task_id ?? null, metadata,
      routingUsage: { jev: measuredUsage(jev), currentModel: measuredUsage(model), additiveToTaskLedger: false },
      attribution: row.run_id ? "bound" : "unbound_no_task_outcome" };
  });
  const tasks = [...taskIds].map(taskId => {
    const task = handle.prepare("SELECT state,rounds_used FROM agent_tasks WHERE id=?").get(taskId) as { state: string; rounds_used: number };
    const runs = (handle.prepare("SELECT r.id,r.status,r.started,r.ended,r.receipt,a.parent_run_id FROM runs r JOIN task_attempts a ON a.run_id=r.id WHERE a.task_id=? ORDER BY r.started,r.rowid").all(taskId) as RunRow[]).map(run => {
      if (!has("tool_operations")) return run;
      const receipt = parse(run.receipt), operations = handle.prepare("SELECT id,state FROM tool_operations WHERE run_id=?").all(run.id) as { id: string; state: string }[];
      const current = new Map(operations.map(operation => [operation.id, operation])), seen = new Set<string>();
      // Only settlement is current; historical contract, review and verification remain immutable.
      receipt.operations = [...array(receipt.operations).map(value => { const operation = object(value); if (typeof operation.id !== "string") return value; seen.add(operation.id); return current.get(operation.id) ?? value; }), ...operations.filter(operation => !seen.has(operation.id))];
      return { ...run, receipt };
    });
    const roots = runs.filter(run => !run.parent_run_id), latest = roots.at(-1);
    const ledger = has("task_usage") ? handle.prepare("SELECT prompt_tokens,completion_tokens,quality,error,purpose FROM task_usage WHERE task_id=?").all(taskId) as UsageRow[] : [];
    const jev = has("jev_requests") ? handle.prepare("SELECT input_tokens AS prompt_tokens,output_tokens AS completion_tokens,'reported' AS quality,error FROM jev_requests WHERE run_id IN (SELECT run_id FROM task_attempts WHERE task_id=?)").all(taskId) as UsageRow[] : [];
    const settled = runs.every(run => run.ended !== null);
    return { taskId, state: task.state, rootAttempts: roots.length, workerAttempts: runs.length - roots.length,
      recordedRequestReservations: task.rounds_used, taskLedger: measuredUsage(ledger),
      currentModelRoutingRequestsIncludedInLedger: ledger.filter(row => row.purpose === "start_task_route_current_model").length,
      jevMeter: measuredUsage(jev), metersMayOverlapDoNotAdd: true,
      recoveryPlans: has("messages") ? recoveryPlans(handle, taskId) : null,
      wallElapsedMs: settled && runs.length ? Math.max(...runs.map(run => run.ended!)) - Math.min(...runs.map(run => run.started)) : null,
      latestRootOutcome: latest ? recordedRunOutcome(latest) : null,
      runs: runs.map(run => ({ runId: run.id, parentRunId: run.parent_run_id, ...recordedRunOutcome(run) })) };
  });
  return { schema: "jev-outcomes-v1", provenance: "observational_runtime_metadata", calibration: false, causalBenefitEstablished: false,
    measurementAvailable: has("jev_route_decisions"), truncated: raw.length > limit, decisions, tasks,
    totals: { decisions: decisions.length, unboundDecisions: decisions.filter(row => !row.runId).length, distinctTasks: tasks.length,
      terminalCompleted: tasks.filter(task => task.latestRootOutcome?.terminalCompleted).length,
      recordedVerifiedCompletion: tasks.filter(task => task.latestRootOutcome?.recordedVerifiedCompletion && task.runs.every(run => run.terminalStatus !== "running")).length },
    limits: ["Observed association is not causal benefit or probability calibration.", "Verified means saved declared checks, not whole-task or current-disk verification.",
      "Task ledger includes workers and bound current-model routing once. Jev's separate meter may overlap and is not added.",
      "Missing usage is unknown; token sums are partial when completeUsage is below requests.", "Deleted history and unbound decisions have no recoverable end-to-end outcome."] };
}

// ---------------------------------------------------------------------------------------------------------------------
// The recorded runs of tasks, one row each: what the team outcome report counts (scripts/team-outcomes-core.mjs,
// docs/TEAM-OUTCOMES.md). Bot IDs and names, connection IDs, model names, counts and times: no prompt, answer, path or
// error text.
// ---------------------------------------------------------------------------------------------------------------------
const text = (value: unknown) => typeof value === "string" ? value : "";
const columns = (handle: DatabaseSync, name: string) =>
  new Set((handle.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).map(column => column.name));
/** What a delegated run saved besides browser screenshots and MCP pictures: a specialist's assigned files. */
const filesWritten = (receipt: Record<string, unknown>) =>
  array(receipt.changes).filter(change => !includes(["browser", "mcp_call"], object(change).operation)).length;

export type TeamRunRow = { runId: string; taskId: string; parentRunId: string | null; botId: string; botName: string; endpoint: string; model: string;
  role: "owner" | "implementation" | "specialist" | "consultation" | "worker"; kind: "coding" | "artifact" | "answer"; scheduled: boolean; status: string;
  started: number; ended: number | null; elapsedMs: number | null; verification: ReturnType<typeof recordedRunOutcome>["verification"];
  verified: boolean | null; batchVerified: boolean | null; filesWritten: number; usage: ReturnType<typeof measuredUsage> };

/**
 * One row per recorded run of the newest `limit` tasks created at or after `since` (whole tasks, never half of one).
 * role: owner (the task's own run), implementation (a coding worker), specialist (a delegated run that wrote files),
 * consultation (a delegated run that wrote none; a specialist that failed before its first write looks the same) or
 * worker (a child run recorded in neither table).
 * kind: coding (a coding team was bound to the task), artifact (the task recorded a contract) or answer (it did not).
 */
export function teamRunRows(handle: DatabaseSync, options: { since?: number; limit?: number; conversations?: readonly string[] } = {}):
  { available: boolean; truncated: boolean; rows: TeamRunRow[] } {
  // conversations: every task of these chats instead, whatever its age; what a deletion is about to remove.
  const chats = options.conversations, marks = chats?.map(() => "?").join(","), ofChats = chats ? ` AND t.conversation_id IN (${marks})` : "";
  const limit = Math.max(1, Math.min(10000, Math.floor(options.limit ?? 1000))), since = options.since ?? 0;
  if (!Number.isFinite(since) || since < 0 || !Number.isFinite(limit)) throw new Error("Use a nonnegative timestamp and a finite task limit.");
  const has = (name: string) => table(handle, name);
  if (!has("runs") || !has("task_attempts") || !has("agent_tasks")) return { available: false, truncated: false, rows: [] };
  const run = columns(handle, "runs"), conversationBot = has("conversations") && columns(handle, "conversations").has("bot_id");
  const column = (name: string) => run.has(name) ? `r.${name}` : `'' AS ${name}`;
  const all = <Row>(sql: string, ...values: (string | number)[]) => handle.prepare(sql).all(...values) as Row[];
  if (chats && !chats.length) return { available: true, truncated: false, rows: [] };
  const taskIds = (chats ? all<{ id: string }>(`SELECT id FROM agent_tasks WHERE conversation_id IN (${marks}) ORDER BY created DESC,id`, ...chats)
    : all<{ id: string }>("SELECT id FROM agent_tasks WHERE created>=? ORDER BY created DESC,id LIMIT ?", since, limit + 1)).map(row => row.id);
  const selected = new Set(chats ? taskIds : taskIds.slice(0, limit));
  const ids = (name: string, key: string) =>
    has(name) ? new Set(all<{ id: string }>(`SELECT ${key} AS id FROM ${name}`).map(row => row.id)) : new Set<string>();
  const implementation = ids("coding_workers", "run_id"), delegated = ids("delegated_runs", "run_id");
  const codingTasks = ids("coding_tasks", "task_id"), scheduled = ids("scheduled_task_runs", "run_id");
  const batches = new Map(has("coding_batch_verifications")
    ? all<{ run_id: string; passed: number }>("SELECT run_id,passed FROM coding_batch_verifications")
      .map((row): [string, boolean] => [row.run_id, row.passed === 1]) : []);
  const usage = new Map<string, UsageRow[]>();
  if (has("task_usage")) {
    const used = chats ? all<UsageRow & { run_id: string }>(`SELECT u.run_id,u.prompt_tokens,u.completion_tokens,u.quality,u.error FROM task_usage u
        JOIN task_attempts a ON a.run_id=u.run_id JOIN agent_tasks t ON t.id=a.task_id WHERE 1=1${ofChats}`, ...chats)
      : all<UsageRow & { run_id: string }>("SELECT run_id,prompt_tokens,completion_tokens,quality,error FROM task_usage WHERE created>=?", since);
    for (const row of used) {
      if (!usage.has(row.run_id)) usage.set(row.run_id, []);
      usage.get(row.run_id)!.push(row);
    }
  }
  type Recorded = { id: string; status: string; endpoint: string; model: string; started: number; ended: number | null; receipt: string; bot_snapshot: string;
    conversation_bot: string; task_id: string; parent_run_id: string | null; contract_version: number };
  const rows = all<Recorded>(`SELECT r.id,r.status,r.endpoint,r.model,r.started,r.ended,${column("receipt")},${column("bot_snapshot")},
      ${conversationBot ? "c.bot_id" : "''"} AS conversation_bot,a.task_id,a.parent_run_id,t.contract_version
    FROM runs r JOIN task_attempts a ON a.run_id=r.id JOIN agent_tasks t ON t.id=a.task_id
    ${conversationBot ? "LEFT JOIN conversations c ON c.id=r.conversation_id" : ""}
    WHERE t.created>=?${ofChats} ORDER BY r.started,r.rowid`, chats ? 0 : since, ...(chats ?? []))
    .filter(row => selected.has(row.task_id)).map((row): TeamRunRow => {
    const receipt = parse(row.receipt), snapshot = parse(row.bot_snapshot), written = filesWritten(receipt);
    const role = !row.parent_run_id ? "owner" : implementation.has(row.id) ? "implementation"
      : delegated.has(row.id) ? written ? "specialist" : "consultation" : "worker";
    const outcome = recordedRunOutcome({ status: row.status, started: row.started, ended: row.ended, receipt });
    return { runId: row.id, taskId: row.task_id, parentRunId: row.parent_run_id ?? null,
      botId: text(snapshot.id) || text(row.conversation_bot) || "unknown", botName: text(snapshot.name),
      endpoint: row.endpoint, model: row.model, role, kind: codingTasks.has(row.task_id) ? "coding" : row.contract_version > 0 ? "artifact" : "answer",
      scheduled: scheduled.has(row.id), status: row.status, started: row.started, ended: row.ended, elapsedMs: outcome.elapsedMs,
      // Only an owner completes a task. A worker hands back; an implementation batch has the coordinator's verification.
      verification: outcome.verification, verified: role === "owner" ? outcome.recordedVerifiedCompletion : null,
      batchVerified: role === "implementation" && batches.has(row.id) ? batches.get(row.id)! : null,
      filesWritten: written, usage: measuredUsage(usage.get(row.id) ?? []) };
  });
  return { available: true, truncated: !chats && taskIds.length > limit, rows };
}

/**
 * The rows of a chat that is being deleted, as the app keeps them (team_outcome_archive in lib/storage/db.ts): the counts
 * the report needs and nothing that names the chat, its tasks or its runs. task numbers the tasks from 0.
 * A row that carries what its run met (experienceRows) keeps that too, as keptDifficulties writes it. ownTool says
 * which tool names are the app's own; without it no tool is named.
 */
export function archivableOutcomes(rows: readonly (TeamRunRow & { difficulties?: RunDifficulties | null })[],
  ownTool: (name: string) => boolean = () => false) {
  const tasks = new Map<string, number>();
  return rows.map(row => {
    if (!tasks.has(row.taskId)) tasks.set(row.taskId, tasks.size);
    return { task: tasks.get(row.taskId)!, role: row.role, kind: row.kind, botId: row.botId, botName: row.botName, endpoint: row.endpoint, model: row.model,
      status: row.status, started: row.started, ended: row.ended, verification: row.verification, verified: row.verified, batchVerified: row.batchVerified,
      filesWritten: row.filesWritten, scheduled: row.scheduled, requests: row.usage.requests, inputTokens: row.usage.inputTokens,
      outputTokens: row.usage.outputTokens, completeUsage: row.usage.completeUsage, reportedUsage: row.usage.reportedUsage,
      failedRequests: row.usage.failedRequests, met: row.difficulties ? JSON.stringify(keptDifficulties(row.difficulties, ownTool)) : null };
  });
}

/** The kept runs of deleted chats, started at or after `since`: each as a row of the report, whose IDs are the archive's
 * own, with what was kept of what it met (null in a row kept before that was, and in a database without the column). */
function keptRows(handle: DatabaseSync, since = 0): { row: TeamRunRow; met: string | null }[] {
  if (!table(handle, "team_outcome_archive")) return [];
  type Kept = { id: number; task: number; role: TeamRunRow["role"]; kind: TeamRunRow["kind"]; bot_id: string; bot_name: string; endpoint: string; model: string;
    status: string; started: number; ended: number | null; verification: TeamRunRow["verification"]; verified: number | null; batch_verified: number | null;
    files_written: number; scheduled: number; requests: number; input_tokens: number | null; output_tokens: number | null; complete_usage: number;
    reported_usage: number; failed_requests: number; met?: string | null };
  const flag = (value: number | null) => value === null ? null : value === 1;
  const rows = handle.prepare("SELECT * FROM team_outcome_archive WHERE started>=? ORDER BY started,id").all(since) as Kept[];
  return rows.map(row => ({ met: row.met ?? null, row: {
    runId: `archived-run-${row.id}`, taskId: `archived-task-${row.task}`, parentRunId: row.role === "owner" ? null : `archived-task-${row.task}`,
    botId: row.bot_id, botName: row.bot_name, endpoint: row.endpoint, model: row.model, role: row.role, kind: row.kind, scheduled: row.scheduled === 1,
    status: row.status, started: row.started, ended: row.ended, elapsedMs: row.ended === null ? null : Math.max(0, row.ended - row.started),
    verification: row.verification, verified: flag(row.verified), batchVerified: flag(row.batch_verified), filesWritten: row.files_written,
    usage: { requests: row.requests, inputTokens: row.input_tokens, outputTokens: row.output_tokens, completeUsage: row.complete_usage,
      reportedUsage: row.reported_usage, failedRequests: row.failed_requests } } }));
}
/** The kept runs of deleted chats, started at or after `since`, as rows of the report. */
export function archivedTeamRows(handle: DatabaseSync, options: { since?: number } = {}): TeamRunRow[] {
  return keptRows(handle, options.since).map(kept => kept.row);
}

// ---------------------------------------------------------------------------------------------------------------------
// The experience book's rows (lib/review/experienceBook.ts, docs/EXPERIENCE-BOOK.md): the rows above, each with what
// its run met on the way. Names of guards, tools and failure classes with counts: no argument, path or error text.
// ---------------------------------------------------------------------------------------------------------------------
const FAILURE_CLASSES = ["cancelled", "budget", "invalid_arguments", "environment_changed", "policy", "transient", "verification", "tool_error",
  "workspace_busy", "configuration"];
/** A tool's name as a model wrote it, kept only where it is shaped like one. */
const toolName = (value: unknown) => typeof value === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,47}$/.test(value) ? value : "other";
const counted = (value: unknown) => finite(value) ? value : null;

export type RunDifficulties = {
  /** Guards of the run loop that acted, as "guard" or "guard:case", and how often (run_guards). null: the run is from
   * before guards were counted, which is not a count of zero. */
  guards: Record<string, number> | null;
  /** Tool calls that failed, by tool and failure class: how many, and how many no later call of the run made good. A call
   * the user stopped is not among them. */
  toolFailures: { tool: string; class: string; failed: number; unrecovered: number }[];
  /** Calls to a tool the run was not given, by the name the model called. */
  unknownTools: Record<string, number>;
  /** From the run's speed record, null where it has none: extra model requests (transport and context retries, stream
   * recoveries), responses cut off at the output limit, and compaction steps. */
  retries: number | null; cutoffs: number | null; compactions: number | null;
};
/** semantic: Jev's verdict on the run's answer where it gave one; null for a kept run of a deleted chat. difficulties:
 * null for a run of a deleted chat that was kept before what a run met was (2026-12-15), which has its outcome only. */
export type ExperienceRow = TeamRunRow & { semantic: string | null; difficulties: RunDifficulties | null };

/**
 * What is kept of what a run met once its chat is deleted (owner's decision of 2026-12-15; until then a kept run had its
 * outcome only, and in a profile whose chats are deleted the experience book had nothing else to count). Names that the
 * app's code defines and counts, nothing a model or a user wrote:
 * - guards as the run loop names them, with how often each acted (g; null where they were not counted);
 * - failed tool calls as [tool, class, failed, not made good] (f), a tool that is not the app's own as "other";
 * - how many calls went to tools the run was not given (u), without the names the model called;
 * - the three counts of the speed record (r retries, c cut-offs, k compaction steps; null where there is no record).
 */
type KeptDifficulties = { g: Record<string, number> | null; f: [string, string, number, number][]; u: number;
  r: number | null; c: number | null; k: number | null };
const GUARD_NAME = /^[a-z][a-z0-9-]{0,47}(:[a-z][a-z0-9_-]{0,31})?$/;
const whole = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
export function keptDifficulties(met: RunDifficulties, ownTool: (name: string) => boolean): KeptDifficulties {
  const failures = new Map<string, [string, string, number, number]>();
  for (const failure of met.toolFailures) {
    const tool = ownTool(failure.tool) ? failure.tool : "other", key = `${tool}\0${failure.class}`, entry = failures.get(key) ?? [tool, failure.class, 0, 0];
    entry[2] += failure.failed; entry[3] += failure.unrecovered;
    failures.set(key, entry);
  }
  return { g: met.guards && Object.fromEntries(Object.entries(met.guards).filter(([guard, hits]) => GUARD_NAME.test(guard) && whole(hits))),
    f: [...failures.values()], u: Object.values(met.unknownTools).reduce((sum, calls) => sum + calls, 0),
    r: met.retries, c: met.cutoffs, k: met.compactions };
}
/** What a kept row says its run met, or null where it says nothing that can be read. Every name is checked again on the
 * way out: a row holds what this function accepts, whatever wrote it. */
function difficultiesKept(stored: string | null): RunDifficulties | null {
  if (!stored) return null;
  const kept = parse(stored);
  if (kept.g !== null && (typeof kept.g !== "object" || Array.isArray(kept.g)) || !Array.isArray(kept.f) || !whole(kept.u)) return null;
  const counts = (value: unknown) => Object.fromEntries(Object.entries(object(value)).filter(([guard, hits]) => GUARD_NAME.test(guard) && whole(hits)));
  const toolFailures = array(kept.f).flatMap(item => {
    const [tool, kind, failed, unrecovered] = array(item);
    return toolName(tool) === tool && includes(FAILURE_CLASSES, kind) && whole(failed) && whole(unrecovered)
      ? [{ tool: tool as string, class: kind as string, failed, unrecovered }] : [];
  });
  return { guards: kept.g === null ? null : counts(kept.g) as Record<string, number>, toolFailures, unknownTools: kept.u ? { other: kept.u } : {},
    retries: counted(kept.r), cutoffs: counted(kept.c), compactions: counted(kept.k) };
}

function receiptDifficulties(failures: unknown): Pick<RunDifficulties, "toolFailures" | "unknownTools"> {
  const byTool = new Map<string, RunDifficulties["toolFailures"][number]>(), unknownTools: Record<string, number> = {};
  for (const item of array(failures)) {
    const failure = object(item), tool = toolName(failure.tool);
    if (/^Unknown tool /.test(text(failure.detail))) { unknownTools[tool] = (unknownTools[tool] ?? 0) + 1; continue; }
    const kind = includes(FAILURE_CLASSES, failure.class) ? failure.class as string : "tool_error";
    if (kind === "cancelled") continue;
    const key = `${tool}\0${kind}`, entry = byTool.get(key) ?? { tool, class: kind, failed: 0, unrecovered: 0 };
    entry.failed++; entry.unrecovered += Number(failure.recovered !== true);
    byTool.set(key, entry);
  }
  return { toolFailures: [...byTool.values()], unknownTools };
}

/**
 * The rows of teamRunRows and, of deleted chats, the kept ones, each with what the run met: the one reading behind the
 * experience book. `since` and `limit` as there. A database from before guards were counted reads them as unknown.
 * conversations: the runs of these chats alone, as teamRunRows reads them, without the kept ones: what a deletion is
 * about to keep.
 */
export function experienceRows(handle: DatabaseSync, options: { since?: number; limit?: number; conversations?: readonly string[] } = {}):
  { available: boolean; truncated: boolean; guardsSince: number | null; rows: ExperienceRow[] } {
  const live = teamRunRows(handle, options);
  if (!live.available) return { available: false, truncated: false, guardsSince: null, rows: [] };
  const tracked = table(handle, "run_guards") && table(handle, "run_guard_tracking");
  const tracking = tracked ? handle.prepare("SELECT started FROM run_guard_tracking WHERE id=1").get() as { started: number } | undefined : undefined;
  const guardsSince = tracking?.started ?? null;
  const guards = tracked ? handle.prepare("SELECT guard,variant,hits FROM run_guards WHERE run_id=?") : null;
  const receipt = columns(handle, "runs").has("receipt") ? "receipt" : "''";
  const recorded = handle.prepare(`SELECT CASE WHEN json_valid(${receipt}) THEN json_extract(${receipt},'$.failures') END AS failures,
      CASE WHEN json_valid(${receipt}) THEN json_extract(${receipt},'$.semanticReview.status') END AS semantic,
      CASE WHEN json_valid(stats) THEN json_extract(stats,'$.speed') END AS speed FROM runs WHERE id=?`);
  const rows = live.rows.map((row): ExperienceRow => {
    const run = recorded.get(row.runId) as { failures: string | null; semantic: string | null; speed: string | null } | undefined;
    let failures: unknown = [];
    try { failures = JSON.parse(run?.failures ?? "[]"); } catch { /* A damaged receipt has no failures to count. */ }
    const speed = parse(run?.speed ?? "");
    const acted = guards && guardsSince !== null && row.started >= guardsSince
      ? Object.fromEntries((guards.all(row.runId) as { guard: string; variant: string; hits: number }[])
        .map(guard => [guard.variant ? `${guard.guard}:${guard.variant}` : guard.guard, guard.hits])) : null;
    return { ...row, semantic: includes(["supported", "concern", "uncertain", "unavailable"], run?.semantic) ? run!.semantic : null,
      difficulties: { guards: acted, ...receiptDifficulties(failures), retries: counted(speed.retries), cutoffs: counted(speed.cutoffs),
        compactions: counted(speed.compactions) } };
  });
  if (options.conversations) return { available: true, truncated: live.truncated, guardsSince, rows };
  const archived = keptRows(handle, options.since).map(({ row, met }): ExperienceRow => ({ ...row, semantic: null, difficulties: difficultiesKept(met) }));
  return { available: true, truncated: live.truncated, guardsSince, rows: [...archived, ...rows] };
}
