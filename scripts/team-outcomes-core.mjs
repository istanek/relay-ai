// How each bot and model did, by role and kind of task, read from recorded runs. Observational only: it calls no
// model, writes nothing and never searches for a profile; the caller hands it an explicit database handle.
// Reports hold bot IDs and names, connection IDs, model names, counts and times: no prompt, answer, path or error text.
import { measuredUsage, recordedRunOutcome } from "../lib/review/jevOutcomeEvaluation.ts";

const object = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};
const parse = value => { try { return object(typeof value === "string" ? JSON.parse(value || "{}") : value); } catch { return {}; } };
const array = value => Array.isArray(value) ? value : [];
const text = value => typeof value === "string" ? value : "";
const table = (handle, name) => Boolean(handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
const columns = (handle, name) => new Set(handle.prepare(`PRAGMA table_info(${name})`).all().map(column => column.name));
const median = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
};
/** A sum that stays unknown (null) when no row reported the value; a reported zero stays zero. */
const known = values => values.some(Number.isFinite) ? values.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0) : null;

/** What a delegated run saved besides browser screenshots and MCP pictures: a specialist's assigned files. */
const filesWritten = receipt => array(receipt.changes).filter(change => !["browser", "mcp_call"].includes(object(change).operation)).length;

/**
 * A delegated run handed back when it ended on its own: with its answer (completed) or for its parent's review
 * (needs_review). A coding worker's batch ends the second way when its checks pass while the contract still lacks a
 * check only the owner may add (closeVerifiedWorkerBatch, lib/agent/runLoopCompletion.ts); whether the batch was good
 * is the coordinator's verification, batchVerified. A run that failed, was stopped or ran out of budget did not.
 */
export const handedBack = row => row.status === "completed" || row.status === "needs_review";

/**
 * One row per recorded run of the newest `limit` tasks created at or after `since` (whole tasks, never half of one).
 * role: owner (the task's own run), implementation (a coding worker), specialist (a delegated run that wrote files),
 * consultation (a delegated run that wrote none; a specialist that failed before its first write looks the same) or
 * worker (a child run recorded in neither table).
 * kind: coding (a coding team was bound to the task), artifact (the task recorded a contract) or answer (it did not).
 */
export function teamRunRows(handle, options = {}) {
  const limit = Math.max(1, Math.min(10000, Math.floor(options.limit ?? 1000))), since = options.since ?? 0;
  if (!Number.isFinite(since) || since < 0 || !Number.isFinite(limit)) throw new Error("Use a nonnegative timestamp and a finite task limit.");
  const has = name => table(handle, name);
  if (!has("runs") || !has("task_attempts") || !has("agent_tasks")) return { available: false, truncated: false, rows: [] };
  const run = columns(handle, "runs"), conversationBot = has("conversations") && columns(handle, "conversations").has("bot_id");
  const column = name => run.has(name) ? `r.${name}` : `'' AS ${name}`;
  const all = (sql, ...values) => handle.prepare(sql).all(...values);
  const taskIds = all("SELECT id FROM agent_tasks WHERE created>=? ORDER BY created DESC,id LIMIT ?", since, limit + 1).map(row => row.id);
  const selected = new Set(taskIds.slice(0, limit));
  const ids = (name, key) => has(name) ? new Set(all(`SELECT ${key} AS id FROM ${name}`).map(row => row.id)) : new Set();
  const implementation = ids("coding_workers", "run_id"), delegated = ids("delegated_runs", "run_id");
  const codingTasks = ids("coding_tasks", "task_id"), scheduled = ids("scheduled_task_runs", "run_id");
  const batches = new Map(has("coding_batch_verifications") ? all("SELECT run_id,passed FROM coding_batch_verifications").map(row => [row.run_id, row.passed === 1]) : []);
  const usage = new Map();
  if (has("task_usage")) for (const row of all("SELECT run_id,prompt_tokens,completion_tokens,quality,error FROM task_usage WHERE created>=?", since)) {
    if (!usage.has(row.run_id)) usage.set(row.run_id, []);
    usage.get(row.run_id).push(row);
  }
  const rows = all(`SELECT r.id,r.status,r.endpoint,r.model,r.started,r.ended,${column("receipt")},${column("bot_snapshot")},
      ${conversationBot ? "c.bot_id" : "''"} AS conversation_bot,a.task_id,a.parent_run_id,t.contract_version
    FROM runs r JOIN task_attempts a ON a.run_id=r.id JOIN agent_tasks t ON t.id=a.task_id
    ${conversationBot ? "LEFT JOIN conversations c ON c.id=r.conversation_id" : ""}
    WHERE t.created>=? ORDER BY r.started,r.rowid`, since).filter(row => selected.has(row.task_id)).map(row => {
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
      batchVerified: role === "implementation" && batches.has(row.id) ? batches.get(row.id) : null,
      filesWritten: written, usage: measuredUsage(usage.get(row.id) ?? []) };
  });
  return { available: true, truncated: taskIds.length > limit, rows };
}

const count = (target, key) => { target[key] = (target[key] ?? 0) + 1; };
function usageTotals(rows) {
  return { requests: rows.reduce((sum, row) => sum + row.usage.requests, 0), inputTokens: known(rows.map(row => row.usage.inputTokens)),
    outputTokens: known(rows.map(row => row.usage.outputTokens)), requestsWithCompleteUsage: rows.reduce((sum, row) => sum + row.usage.completeUsage, 0),
    failedRequests: rows.reduce((sum, row) => sum + row.usage.failedRequests, 0) };
}

/** Pure: the rows of teamRunRows grouped by bot, model, role and kind, and the tasks grouped by kind and staffing. */
export function aggregateTeamOutcomes(rows) {
  const groups = new Map(), tasks = new Map();
  for (const row of rows) {
    const key = [row.botId, row.endpoint, row.model, row.role, row.kind].join("\0");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
    if (!tasks.has(row.taskId)) tasks.set(row.taskId, []);
    tasks.get(row.taskId).push(row);
  }
  const grouped = [...groups.values()].map(members => {
    const first = members[0], statuses = {}, owner = first.role === "owner", coder = first.role === "implementation";
    for (const row of members) count(statuses, row.status);
    const ended = members.map(row => row.elapsedMs).filter(Number.isFinite);
    return { botId: first.botId, botName: members.findLast(row => row.botName)?.botName ?? "", endpoint: first.endpoint, model: first.model,
      role: first.role, kind: first.kind, runs: members.length, statuses,
      verifiedCompletions: owner ? members.filter(row => row.verified === true).length : null,
      failedChecks: owner ? members.filter(row => row.verification === "failed_checks").length : null,
      batchesVerified: coder ? members.filter(row => row.batchVerified === true).length : null,
      batchesFailed: coder ? members.filter(row => row.batchVerified === false).length : null,
      scheduledRuns: members.filter(row => row.scheduled).length, filesWritten: members.reduce((sum, row) => sum + row.filesWritten, 0),
      ...usageTotals(members), elapsedMs: { runsEnded: ended.length, total: ended.reduce((sum, value) => sum + value, 0), median: median(ended) } };
  }).sort((a, b) => b.runs - a.runs || a.botId.localeCompare(b.botId) || a.role.localeCompare(b.role) || a.kind.localeCompare(b.kind) || a.model.localeCompare(b.model));
  const staffed = new Map();
  for (const members of tasks.values()) {
    const roots = members.filter(row => row.role === "owner"), workers = members.filter(row => row.role !== "owner"), latest = roots.at(-1);
    const staffing = workers.some(row => row.role === "implementation") ? "coding_team" : workers.some(row => row.role === "specialist") ? "specialists"
      : workers.length ? "consultations" : "solo";
    const settled = members.every(row => row.ended !== null && row.ended !== undefined);
    const key = `${members[0].kind}\0${staffing}`;
    if (!staffed.has(key)) staffed.set(key, { kind: members[0].kind, staffing, tasks: 0, completed: 0, verified: 0, unsettled: 0, workerRuns: 0, requests: [], wallMs: [] });
    const entry = staffed.get(key);
    entry.tasks++; entry.workerRuns += workers.length;
    entry.completed += Number(latest?.status === "completed"); entry.verified += Number(settled && latest?.verified === true); entry.unsettled += Number(!settled);
    entry.requests.push(members.reduce((sum, row) => sum + row.usage.requests, 0));
    if (settled) entry.wallMs.push(Math.max(...members.map(row => row.ended)) - Math.min(...members.map(row => row.started)));
  }
  const staffing = [...staffed.values()].map(entry => ({ ...entry, requests: { total: entry.requests.reduce((sum, value) => sum + value, 0), medianPerTask: median(entry.requests) },
    wallMs: { tasksSettled: entry.wallMs.length, medianPerTask: median(entry.wallMs) } }))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.staffing.localeCompare(b.staffing));
  return { groups: grouped, staffing,
    totals: { tasks: tasks.size, runs: rows.length, ownerRuns: rows.filter(row => row.role === "owner").length, workerRuns: rows.filter(row => row.role !== "owner").length } };
}

export const TEAM_OUTCOME_LIMITS = [
  "Observed association, not cause: tasks are not assigned at random, so a bot that gets the hard ones looks worse.",
  "Verified means the saved declared checks of the task's latest own run passed, not whole-task or current-disk correctness.",
  "Only an owner run can be verified. A worker run shows how it ended; an implementation batch shows the coordinator's verification of it.",
  "A delegated run that wrote no file counts as a consultation, a specialist that failed before its first write included.",
  "Kind is the recorded workflow (coding team, contract, neither), not a judgment of what the request was about.",
  "Missing usage is unknown, not zero; token sums are partial when requestsWithCompleteUsage is below requests.",
  "Deleted chats take their runs with them, so the history a user tidied is not in the numbers.",
];

/** Explicit read-only handle. A database without the task tables is reported as unmeasured, never as zero runs. */
export function readTeamOutcomes(handle, options = {}) {
  const { available, truncated, rows } = teamRunRows(handle, options);
  return { schema: "team-outcomes-v1", provenance: "observational_runtime_metadata", causalBenefitEstablished: false,
    measurementAvailable: available, truncated, ...aggregateTeamOutcomes(rows), limits: TEAM_OUTCOME_LIMITS };
}

const share = (part, whole) => whole ? `${part}/${whole}` : "0/0";
const plural = (number, noun) => `${number} ${noun}${number === 1 ? "" : "s"}`;
const cell = value => String(value ?? "unknown").replaceAll("|", "\\|").replace(/[\r\n]+/g, " ");
const seconds = value => value === null ? "unknown" : (value / 1000).toFixed(1);
/** The same report as a table a person reads; the JSON has every field. */
export function teamOutcomesMarkdown(report) {
  if (!report.measurementAvailable) return "# Team outcomes\n\nThis database has no task records, so nothing was measured.\n";
  const outcome = group => group.role === "owner" ? `${share(group.verifiedCompletions, group.runs)} verified`
    : group.role === "implementation" ? `${share(group.batchesVerified, group.runs)} batches verified` : `${share(group.statuses.completed ?? 0, group.runs)} handed back`;
  const ends = group => Object.entries(group.statuses).sort(([a], [b]) => a.localeCompare(b)).map(([status, runs]) => `${status} ${runs}`).join(", ");
  return ["# Team outcomes", "",
    `${plural(report.totals.tasks, "task")}, ${plural(report.totals.ownerRuns, "owner run")} and ${plural(report.totals.workerRuns, "worker run")}${report.truncated ? " (older tasks left out by the limit)" : ""}.`,
    "Recorded runs only; an association here is not a cause.", "",
    "## By bot, model, role and kind", "",
    "| bot | model | role | kind | runs | outcome | ended as | requests | median s |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...report.groups.map(group => `| ${cell(group.botName || group.botId)} | ${cell(group.model)} | ${group.role} | ${group.kind} | ${group.runs} | ${outcome(group)} | ${ends(group)} | ${group.requests} | ${seconds(group.elapsedMs.median)} |`),
    "", "## By kind of task and staffing", "",
    "| kind | staffing | tasks | verified | completed | worker runs | median requests | median s |", "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...report.staffing.map(row => `| ${row.kind} | ${row.staffing} | ${row.tasks} | ${row.verified} | ${row.completed} | ${row.workerRuns} | ${row.requests.medianPerTask ?? "unknown"} | ${seconds(row.wallMs.medianPerTask)} |`),
    "", ...report.limits.map(limit => `- ${limit}`), ""].join("\n");
}
