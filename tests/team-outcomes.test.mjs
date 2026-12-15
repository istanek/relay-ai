// The read-only overview of how bots and models did (scripts/team-outcomes-core.mjs): which role and kind a recorded
// run counts as, what counts as verified, and that the report carries no text of the work.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb, createConversation, db, finishRun, insertRun, saveReceipt, addMessage } from "../lib/storage/db.ts";
import { clearTeamOutcomeArchive, delegatedRunEndings, deleteConversation, getConversation, TEAM_OUTCOME_ARCHIVE_RUNS } from "../lib/storage/db.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { archivableOutcomes, archivedTeamRows } from "../lib/review/jevOutcomeEvaluation.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { getBot } from "../lib/team/bots.ts";
import { bindRunToTask, recordTaskContract, recordTaskUsage, taskContext } from "../lib/team/taskCoordinator.ts";
import { codingStore } from "../lib/team/codingOrchestrationState.ts";
import { coordinatorVerification } from "../lib/review/codingVerification.ts";
import { contractDigest, defineContract } from "../lib/harness/contract.ts";
import { aggregateTeamOutcomes, readTeamOutcomes, teamOutcomesMarkdown, teamRunRows } from "../scripts/team-outcomes-core.mjs";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const done of cleanups.splice(0).reverse()) done();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  const temp = tempWorkspace();
  useProvider("http://127.0.0.1:9/v1", { SPARK_CHAT_DB: join(temp.path, "history.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  cleanups.push(() => { closeDb(); temp.cleanup(); });
  return temp;
}
const contractInput = { objective: "PRIVATE objective", requirements: [{ requirement: "PRIVATE requirement", kind: "artifact",
  checks: [{ kind: "file_contains", target: "private/path.txt", expected: "PRIVATE expected", description: "PRIVATE check" }] }] };
const defined = runId => defineContract(contractInput, null, { runId, policy: { allowCommands: false }, frozen: false }).contract;
/** A receipt whose saved checks all passed inside the run, under the contract the run recorded, as the app saves it. */
function verifiedReceipt(runId, changes = []) {
  const run = db().prepare("SELECT started,ended FROM runs WHERE id=?").get(runId), contract = defined(runId);
  return { status: "completed", contract, changes, failures: [], operations: [], semanticReview: { status: "supported", coverage: "complete", gaps: [] },
    verification: { passed: true, checkedAt: run.ended, contractHash: contractDigest(contract),
      results: contract.checks.map(check => ({ check, passed: true, detail: "PRIVATE detail", evidence: {} })) } };
}
/** An owner run of `bot`, as the app starts it; `contract` records a task contract, which makes the task an artifact task. */
function owner(temp, bot, model, { contract = false } = {}) {
  const conversation = createConversation("PRIVATE title", bot), entry = beginRun(conversation.id, temp.path, "test", model);
  cleanups.push(() => entry.dispose());
  addMessage(conversation.id, "user", "PRIVATE request", { runId: entry.run.id });
  if (contract) recordTaskContract(entry.run.id, defined(entry.run.id));
  return { conversation, runId: entry.run.id, taskId: taskContext(entry.run.id).taskId };
}
/** A child run of `parent` by `bot`, recorded the way delegation and coding dispatch record theirs. */
function worker(temp, parent, id, bot, model, { coding = false, status = "completed", changes = [], requests = 1 } = {}) {
  const conversation = createConversation("PRIVATE worker title", bot);
  insertRun({ id, conversation_id: conversation.id, status: "running", workspace: temp.path, endpoint: "test", model, started: Date.now() });
  db().prepare("UPDATE runs SET bot_snapshot=? WHERE id=?").run(JSON.stringify(getBot(bot)), id);
  bindRunToTask(id, { parentRunId: parent.runId });
  if (coding) {
    const store = codingStore();
    store.prepare("INSERT OR IGNORE INTO coding_tasks VALUES (?,?,?)").run(parent.taskId, parent.conversation.id, "{}");
    store.prepare("INSERT INTO coding_workers VALUES (?,?,?,?)").run(id, parent.taskId, parent.runId, 1 + store.prepare("SELECT count(*) AS n FROM coding_workers WHERE task_id=?").get(parent.taskId).n);
  } else db().prepare("INSERT INTO delegated_runs VALUES (?,?,?)").run(id, parent.runId, "PRIVATE worker task");
  for (let index = 0; index < requests; index++) recordTaskUsage(id, { purpose: "model", endpoint: "test", model, promptTokens: 20, completionTokens: 5, reported: true });
  finishRun(id, status, status === "failed" ? "PRIVATE error" : "");
  saveReceipt(id, { status, changes, failures: [], operations: [] });
}
function finishOwner(run, model, status, { verified = false, requests = 2 } = {}) {
  for (let index = 0; index < requests; index++) recordTaskUsage(run.runId, { purpose: "model", endpoint: "test", model, promptTokens: 100, completionTokens: 10, reported: true });
  finishRun(run.runId, status);
  saveReceipt(run.runId, verified ? verifiedReceipt(run.runId) : { status, changes: [], failures: [], operations: [] });
}
const group = (report, botId, role, kind) => report.groups.find(row => row.botId === botId && row.role === role && row.kind === kind);

test("recorded runs are grouped by bot, model, role and kind; only an owner is verified and a worker hands back", () => {
  const temp = setup();
  // An artifact task with two consultants and a specialist, verified.
  const staffed = owner(temp, "spark", "model-a", { contract: true });
  worker(temp, staffed, "consult-scout", "researcher", "model-a");
  worker(temp, staffed, "consult-sage", "reviewer", "model-b", { status: "failed" });
  worker(temp, staffed, "specialist-forge", "coder", "model-a", { changes: [{ path: "private/path.txt", sha256: "0".repeat(64), operation: "write_file" }] });
  finishOwner(staffed, "model-a", "completed", { verified: true });
  // A consultant's browser screenshot is a saved file, but not a specialist's work.
  const browsing = owner(temp, "spark", "model-a");
  worker(temp, browsing, "consult-browser", "researcher", "model-a", { changes: [{ path: "screenshots/private.png", sha256: "1".repeat(64), operation: "browser" }] });
  finishOwner(browsing, "model-a", "completed");
  // A plain answer, alone.
  const alone = owner(temp, "reviewer", "model-b");
  finishOwner(alone, "model-b", "completed", { requests: 1 });
  // A coding team whose batch the coordinator verified, while the task itself ended unfinished.
  const coding = owner(temp, "spark", "model-a", { contract: true });
  worker(temp, coding, "batch-forge", "coder", "model-c", { coding: true, requests: 3 });
  assert.equal(coordinatorVerification("batch-forge"), null);
  db().prepare("INSERT INTO coding_batch_verifications VALUES (?,?,?,?,?)").run("batch-forge", "hash", 1, "[]", Date.now());
  finishOwner(coding, "model-a", "needs_review");

  const reader = new DatabaseSync(join(temp.path, "history.db"), { readOnly: true });
  let report, before, after;
  try {
    before = reader.prepare("SELECT count(*) AS n FROM sqlite_master").get().n;
    report = readTeamOutcomes(reader);
    after = reader.prepare("SELECT count(*) AS n FROM sqlite_master").get().n;
  } finally { reader.close(); }
  assert.equal(before, after, "reading creates no table");
  assert.equal(report.measurementAvailable, true); assert.equal(report.causalBenefitEstablished, false);
  assert.deepEqual(report.totals, { tasks: 4, runs: 9, ownerRuns: 4, workerRuns: 5 });

  const artifactOwner = group(report, "spark", "owner", "artifact");
  assert.equal(artifactOwner.runs, 1); assert.equal(artifactOwner.verifiedCompletions, 1); assert.equal(artifactOwner.botName, "Spark");
  assert.equal(artifactOwner.requests, 2); assert.equal(artifactOwner.inputTokens, 200); assert.equal(artifactOwner.model, "model-a");
  const answerOwner = group(report, "spark", "owner", "answer");
  assert.equal(answerOwner.verifiedCompletions, 0, "completed without recorded checks is not verified"); assert.deepEqual(answerOwner.statuses, { completed: 1 });
  const codingOwner = group(report, "spark", "owner", "coding");
  assert.deepEqual(codingOwner.statuses, { needs_review: 1 }); assert.equal(codingOwner.verifiedCompletions, 0);

  const scout = report.groups.filter(row => row.botId === "researcher");
  assert.deepEqual(scout.map(row => [row.role, row.kind, row.runs]).sort(), [["consultation", "answer", 1], ["consultation", "artifact", 1]]);
  assert.equal(scout[0].verifiedCompletions, null, "a worker run has no verified completion of its own");
  assert.equal(group(report, "reviewer", "consultation", "artifact").statuses.failed, 1);
  const specialist = group(report, "coder", "specialist", "artifact");
  assert.equal(specialist.runs, 1); assert.equal(specialist.filesWritten, 1);
  const implementation = group(report, "coder", "implementation", "coding");
  assert.equal(implementation.model, "model-c"); assert.equal(implementation.batchesVerified, 1); assert.equal(implementation.batchesFailed, 0);
  assert.equal(implementation.requests, 3);

  const staffing = Object.fromEntries(report.staffing.map(row => [`${row.kind}/${row.staffing}`, row]));
  assert.deepEqual(Object.keys(staffing).sort(), ["answer/consultations", "answer/solo", "artifact/specialists", "coding/coding_team"]);
  assert.equal(staffing["artifact/specialists"].verified, 1); assert.equal(staffing["artifact/specialists"].workerRuns, 3);
  assert.equal(staffing["artifact/specialists"].requests.total, 5);
  assert.equal(staffing["coding/coding_team"].verified, 0); assert.equal(staffing["coding/coding_team"].completed, 0);
  assert.equal(staffing["answer/solo"].requests.medianPerTask, 1);

  const text = JSON.stringify(report) + teamOutcomesMarkdown(report);
  assert.doesNotMatch(text, /PRIVATE|private\/path|screenshots/, "no title, request, objective, path, detail or error text");
  assert.match(teamOutcomesMarkdown(report), /\| Spark \| model-a \| owner \| artifact \| 1 \| 1\/1 verified \|/);
  assert.match(teamOutcomesMarkdown(report), /\| Forge \| model-c \| implementation \| coding \| 1 \| 1\/1 batches verified \|/);
});

test("the limit keeps whole tasks, and a task still running is not counted as verified", () => {
  const temp = setup();
  const first = owner(temp, "spark", "model-a");
  worker(temp, first, "old-worker", "researcher", "model-a");
  finishOwner(first, "model-a", "completed");
  db().prepare("UPDATE agent_tasks SET created=created-1000 WHERE id=?").run(first.taskId);
  const second = owner(temp, "spark", "model-a", { contract: true });
  worker(temp, second, "new-worker", "researcher", "model-a");

  const limited = teamRunRows(db(), { limit: 1 });
  assert.equal(limited.truncated, true);
  assert.deepEqual(limited.rows.map(row => row.runId).sort(), ["new-worker", second.runId].sort(), "the newest task with all its runs");
  const report = readTeamOutcomes(db());
  assert.equal(report.truncated, false);
  const running = report.staffing.find(row => row.kind === "artifact");
  assert.equal(running.unsettled, 1); assert.equal(running.verified, 0); assert.equal(running.wallMs.medianPerTask, null);
  assert.equal(group(report, "spark", "owner", "artifact").elapsedMs.median, null, "a running run has no elapsed time yet");
  assert.throws(() => readTeamOutcomes(db(), { since: -1 }), /nonnegative/);
});

test("aggregation is a pure function of the rows: unknown usage stays unknown and medians are per task", () => {
  const usage = (requests, inputTokens = null) => ({ requests, inputTokens, outputTokens: null, completeUsage: 0, reportedUsage: 0, failedRequests: 0 });
  const row = (runId, taskId, role, extra = {}) => ({ runId, taskId, parentRunId: role === "owner" ? null : "parent", botId: "spark", botName: "Spark", endpoint: "e", model: "m", role, kind: "answer",
    scheduled: false, status: "completed", started: 0, ended: 1000, elapsedMs: 1000, verification: "unverified", verified: role === "owner" ? false : null, batchVerified: null, filesWritten: 0, usage: usage(1), ...extra });
  const report = aggregateTeamOutcomes([
    row("a", "t1", "owner", { usage: usage(4), scheduled: true }), row("b", "t2", "owner", { usage: usage(2, 50), ended: 3000, elapsedMs: 3000 }),
    row("c", "t3", "owner", { usage: usage(10), ended: 9000, elapsedMs: 9000 }), row("d", "t3", "consultation", { botId: "researcher", botName: "" }),
  ]);
  const owners = report.groups.find(item => item.role === "owner");
  assert.equal(owners.runs, 3); assert.equal(owners.scheduledRuns, 1); assert.equal(owners.inputTokens, 50); assert.equal(owners.outputTokens, null);
  assert.equal(owners.elapsedMs.median, 3000); assert.equal(owners.requests, 16);
  assert.equal(report.staffing.find(item => item.staffing === "solo").requests.medianPerTask, 3);
  assert.equal(report.staffing.find(item => item.staffing === "consultations").requests.total, 11);
  assert.match(teamOutcomesMarkdown({ measurementAvailable: true, truncated: true, limits: [], ...report }), /\| researcher \| m \| consultation \| answer \| 1 \| 1\/1 handed back \|/);
});

test("a database without task records is unmeasured, and the command reads only the file it is given", () => {
  const legacy = new DatabaseSync(":memory:");
  try {
    const report = readTeamOutcomes(legacy);
    assert.equal(report.measurementAvailable, false); assert.deepEqual(report.groups, []);
    assert.equal(legacy.prepare("SELECT count(*) AS n FROM sqlite_master").get().n, 0);
    assert.match(teamOutcomesMarkdown(report), /nothing was measured/);
  } finally { legacy.close(); }
  const temp = setup(), run = owner(temp, "spark", "model-a");
  finishOwner(run, "model-a", "completed");
  closeDb();
  const node = process.env.SPARK_TEST_NODE || process.execPath, out = join(temp.path, "team.json");
  const command = spawnSync(node, ["scripts/team-outcomes-report.mjs", "--db", join(temp.path, "history.db"), "--out", out],
    { cwd: process.cwd(), encoding: "utf8", windowsHide: true, timeout: 30000, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
  assert.equal(command.status, 0, command.stderr);
  assert.match(command.stdout, /\| Spark \| model-a \| owner \| answer \| 1 \| 0\/1 verified \|/);
  assert.equal(JSON.parse(readFileSync(out, "utf8")).totals.ownerRuns, 1);
  const refused = spawnSync(node, ["scripts/team-outcomes-report.mjs"], { cwd: process.cwd(), encoding: "utf8", windowsHide: true, timeout: 30000, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
  assert.equal(refused.status, 2, "no database is looked up when none is named");
});

// What a deleted chat leaves for the report (owner decision 2026-12-06): until then "Deleted chats take their runs with
// them", and a user who tidies trial chats away had nothing left to measure a team by.
const keep = family => archivableOutcomes(teamRunRows(db(), { conversations: family }).rows);
const numbers = report => ({
  groups: report.groups.map(({ botId, botName, endpoint, model, role, kind, runs, statuses, verifiedCompletions, failedChecks, batchesVerified, scheduledRuns,
    filesWritten, requests, inputTokens, outputTokens, requestsWithCompleteUsage, failedRequests, elapsedMs }) => ({ botId, botName, endpoint, model, role, kind, runs,
    statuses, verifiedCompletions, failedChecks, batchesVerified, scheduledRuns, filesWritten, requests, inputTokens, outputTokens, requestsWithCompleteUsage,
    failedRequests, elapsedMs })),
  staffing: report.staffing, totals: report.totals });

test("deleting a chat keeps how its runs went as counts: the report has the same numbers, and nothing kept names the chat", () => {
  const temp = setup();
  const task = owner(temp, "spark", "model-a", { contract: true });
  worker(temp, task, "worker-consult", "researcher", "model-b", { requests: 2 });
  worker(temp, task, "worker-writer", "coder", "model-b", { changes: [{ path: "PRIVATE/file.md", operation: "write" }] });
  finishOwner(task, "model-a", "completed", { verified: true });
  const other = owner(temp, "reviewer", "model-c"); finishOwner(other, "model-c", "needs_review");
  const before = readTeamOutcomes(db());
  assert.equal(before.archivedRuns, 0); assert.equal(before.totals.runs, 4);

  const deleted = deleteConversation(task.conversation.id, { outcomes: keep });
  assert.equal(deleted.deletedConversationIds.length, 3, "the chat and its two worker chats");
  assert.equal(getConversation(task.conversation.id), null);
  assert.deepEqual(teamRunRows(db()).rows.map(row => row.botId), ["reviewer"], "the deleted chat's runs are gone from the live records");

  const after = readTeamOutcomes(db());
  assert.equal(after.archivedRuns, 3);
  assert.deepEqual(numbers(after), numbers(before), "every number of the report is as it was before the deletion");
  assert.equal(group(after, "spark", "owner", "artifact").verifiedCompletions, 1);
  assert.equal(group(after, "coder", "specialist", "artifact").filesWritten, 1);
  assert.match(teamOutcomesMarkdown({ measurementAvailable: true, truncated: false, ...after }), /3 runs of these are from deleted chats, kept as counts\./);

  // What is kept: no ID of the chat, a task or a run, no title, request, path, error or other text of the work.
  const kept = db().prepare("SELECT * FROM team_outcome_archive ORDER BY id").all(), text = JSON.stringify(kept);
  assert.equal(kept.length, 3); assert.equal(new Set(kept.map(row => row.task)).size, 1, "one task");
  for (const secret of ["PRIVATE", task.conversation.id, task.runId, task.taskId, "worker-consult", "worker-writer"]) assert.ok(!text.includes(secret), secret);
  // 2026-12-15: one column more, "met", for what a run met on its way (the owner's decision of that day; names of the
  // app's code and counts, tests/experience-book.test.mjs). A deletion that reads only the report's rows, as this one
  // does, keeps none of it.
  assert.deepEqual(Object.keys(kept[0]).sort(), ["archived", "batch_verified", "bot_id", "bot_name", "complete_usage", "ended", "endpoint", "failed_requests",
    "files_written", "id", "input_tokens", "kind", "met", "model", "output_tokens", "reported_usage", "requests", "role", "scheduled", "started", "status", "task",
    "verification", "verified"]);
  assert.ok(kept.every(row => row.met === null));
  // The rows of the report carry the archive's own IDs, never one that existed.
  assert.ok(archivedTeamRows(db()).every(row => /^archived-run-\d+$/.test(row.runId) && /^archived-task-\d+$/.test(row.taskId)));
  assert.equal(archivedTeamRows(db(), { since: Date.now() + 1000 }).length, 0, "since counts for the kept runs too");

  // A second deletion is another task of the archive.
  deleteConversation(other.conversation.id, { outcomes: keep });
  assert.deepEqual(db().prepare("SELECT DISTINCT task FROM team_outcome_archive ORDER BY task").all().map(row => row.task), [1, 2]);
  assert.equal(readTeamOutcomes(db()).totals.tasks, 2);
  assert.ok(TEAM_OUTCOME_ARCHIVE_RUNS >= 10000);
});

test("nothing is kept of a chat deleted with what the bots learned from it, without the record, or when counting fails; switching it off clears it", () => {
  const temp = setup();
  const finished = () => { const run = owner(temp, "spark", "model-a"); finishOwner(run, "model-a", "completed"); return run; };
  assert.equal(harnessSettings().keepTeamOutcomes, true, "on unless turned off");

  deleteConversation(finished().conversation.id, { forgetMemories: true, outcomes: keep });
  assert.equal(archivedTeamRows(db()).length, 0, "forgetting what the bots learned keeps no counts either");
  deleteConversation(finished().conversation.id);
  assert.equal(archivedTeamRows(db()).length, 0, "a deletion that is given no counts keeps none");
  const failing = finished();
  deleteConversation(failing.conversation.id, { outcomes: () => { throw new Error("no counts"); } });
  assert.equal(getConversation(failing.conversation.id), null, "the chat is deleted whether or not its counts could be kept");
  assert.equal(archivedTeamRows(db()).length, 0);

  deleteConversation(finished().conversation.id, { outcomes: keep });
  deleteConversation(finished().conversation.id, { outcomes: keep });
  assert.equal(archivedTeamRows(db()).length, 2);
  saveHarnessSettings({ ...harnessSettings(), keepTeamOutcomes: false });
  assert.equal(harnessSettings().keepTeamOutcomes, false);
  assert.equal(archivedTeamRows(db()).length, 0, "switching the record off deletes what was kept");
  saveHarnessSettings({ ...harnessSettings(), keepTeamOutcomes: true });
  deleteConversation(finished().conversation.id, { outcomes: keep });
  assert.equal(clearTeamOutcomeArchive(), 1); assert.equal(archivedTeamRows(db()).length, 0);
});


// What an owner's team card reads (lib/team/teamCard.ts, owner decision 2026-12-10): how the delegated runs of the last
// while ended, by bot and model. The same runs the report counts as worker runs, and the kept counts of deleted chats.
test("the endings of delegated runs are counted by bot, model and status, and a deleted chat's counts stay in them", () => {
  const temp = setup();
  const task = owner(temp, "spark", "model-a");
  worker(temp, task, "w1", "researcher", "model-b"); worker(temp, task, "w2", "researcher", "model-b");
  worker(temp, task, "w3", "researcher", "model-b", { status: "failed" });
  worker(temp, task, "w4", "coder", "model-c", { coding: true, status: "needs_review" });
  finishOwner(task, "model-a", "completed");
  const other = owner(temp, "spark", "model-a");
  worker(temp, other, "w5", "researcher", "model-b");
  // A delegated run that is still going has not ended any way yet.
  const going = createConversation("PRIVATE worker title", "reviewer");
  insertRun({ id: "w6", conversation_id: going.id, status: "running", workspace: temp.path, endpoint: "test", model: "model-b", started: Date.now() });
  db().prepare("UPDATE runs SET bot_snapshot=? WHERE id=?").run(JSON.stringify(getBot("reviewer")), "w6");
  bindRunToTask("w6", { parentRunId: other.runId });
  const counted = [{ botId: "coder", model: "model-c", status: "needs_review", runs: 1 }, { botId: "researcher", model: "model-b", status: "completed", runs: 3 },
    { botId: "researcher", model: "model-b", status: "failed", runs: 1 }];
  assert.deepEqual(delegatedRunEndings(0).map(row => ({ ...row })), counted, "an owner's own run is not a delegated one, and a run still going is not counted");
  assert.deepEqual(delegatedRunEndings(Date.now() + 60_000), [], "only runs that ended at or after the given time");

  deleteConversation(task.conversation.id, { outcomes: keep });
  assert.equal(archivedTeamRows(db()).filter(row => row.role !== "owner").length, 4);
  assert.deepEqual(delegatedRunEndings(0).map(row => ({ ...row })), counted, "the deleted chat's delegated runs are counted from what the app kept of them");
  assert.deepEqual(delegatedRunEndings(Date.now() + 60_000), []);
});
