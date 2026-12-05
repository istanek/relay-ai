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
