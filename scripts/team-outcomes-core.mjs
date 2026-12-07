// How each bot and model did, by role and kind of task, read from recorded runs. Observational only: it calls no
// model, writes nothing and never searches for a profile; the caller hands it an explicit database handle.
// Reports hold bot IDs and names, connection IDs, model names, counts and times: no prompt, answer, path or error text.
import { archivedTeamRows, teamRunRows } from "../lib/review/jevOutcomeEvaluation.ts";

// One row per recorded run of a task, computed in the app's library so that the app can count the same way.
export { teamRunRows };

const median = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
};
/** A sum that stays unknown (null) when no row reported the value; a reported zero stays zero. */
const known = values => values.some(Number.isFinite) ? values.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0) : null;

/**
 * A delegated run handed back when it ended on its own: with its answer (completed) or for its parent's review
 * (needs_review). A coding worker's batch ends the second way when its checks pass while the contract still lacks a
 * check only the owner may add (closeVerifiedWorkerBatch, lib/agent/runLoopCompletion.ts); whether the batch was good
 * is the coordinator's verification, batchVerified. A run that failed, was stopped or ran out of budget did not.
 */
export const handedBack = row => row.status === "completed" || row.status === "needs_review";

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
  "Runs of deleted chats are counted from what the app kept of them at deletion: counts, no text. A chat deleted together with what the bots learned from it, "
    + "with that record switched off, or before it existed, is not in the numbers.",
];

/** Explicit read-only handle. A database without the task tables is reported as unmeasured, never as zero runs. */
export function readTeamOutcomes(handle, options = {}) {
  const live = teamRunRows(handle, options), { available, truncated } = live;
  // The kept runs of deleted chats, by the same `since`; the task limit is for the chats that still exist.
  const archived = available ? archivedTeamRows(handle, { since: options.since }) : [], rows = [...archived, ...live.rows];
  return { schema: "team-outcomes-v1", provenance: "observational_runtime_metadata", causalBenefitEstablished: false,
    measurementAvailable: available, truncated, ...aggregateTeamOutcomes(rows), archivedRuns: archived.length, limits: TEAM_OUTCOME_LIMITS };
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
    "Recorded runs only; an association here is not a cause.",
    ...(report.archivedRuns ? [`${plural(report.archivedRuns, "run")} of these are from deleted chats, kept as counts.`] : []), "",
    "## By bot, model, role and kind", "",
    "| bot | model | role | kind | runs | outcome | ended as | requests | median s |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...report.groups.map(group => `| ${cell(group.botName || group.botId)} | ${cell(group.model)} | ${group.role} | ${group.kind} | ${group.runs} | ${outcome(group)} | ${ends(group)} | ${group.requests} | ${seconds(group.elapsedMs.median)} |`),
    "", "## By kind of task and staffing", "",
    "| kind | staffing | tasks | verified | completed | worker runs | median requests | median s |", "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...report.staffing.map(row => `| ${row.kind} | ${row.staffing} | ${row.tasks} | ${row.verified} | ${row.completed} | ${row.workerRuns} | ${row.requests.medianPerTask ?? "unknown"} | ${seconds(row.wallMs.medianPerTask)} |`),
    "", ...report.limits.map(limit => `- ${limit}`), ""].join("\n");
}
