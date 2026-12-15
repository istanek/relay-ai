// The experience book (lib/review/experienceBook.ts over experienceRows in lib/review/jevOutcomeEvaluation.ts): what a
// recorded run met on its way, counted by bot, model and role, and what the counts are allowed to say.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, db, deleteConversation, finishRun, guardFired, insertRun, saveReceipt } from "../lib/storage/db.ts";
import { archivableOutcomes, archivedTeamRows, experienceRows, teamRunRows } from "../lib/review/jevOutcomeEvaluation.ts";
import { toolNames } from "../lib/tools/toolRegistry.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { DELETE } from "../app/api/conversations/[id]/route.ts";
import { experienceBook, experienceMarkdown, guardWords, OBSERVE_FROM } from "../lib/review/experienceBook.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { getBot } from "../lib/team/bots.ts";
import { bindRunToTask, recordTaskUsage, taskContext } from "../lib/team/taskCoordinator.ts";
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
/** An owner run of `bot`, as the app starts it. */
function owner(temp, bot, model) {
  const conversation = createConversation("PRIVATE title", bot), entry = beginRun(conversation.id, temp.path, "test", model);
  cleanups.push(() => entry.dispose());
  addMessage(conversation.id, "user", "PRIVATE request", { runId: entry.run.id });
  return { conversation, runId: entry.run.id, taskId: taskContext(entry.run.id).taskId };
}
function finish(run, status, { failures = [], speed, review } = {}) {
  recordTaskUsage(run.runId, { purpose: "model", endpoint: "test", model: "model-a", promptTokens: 100, completionTokens: 10, reported: true });
  finishRun(run.runId, status, "", speed ? { ms: 1000, completionTokens: 10, promptTokens: 100, tokensPerSecond: 10, estimated: false, model: "model-a", endpoint: "test", speed } : undefined);
  saveReceipt(run.runId, { status, changes: [], failures, operations: [], ...(review ? { semanticReview: { status: review, coverage: "complete", gaps: [] } } : {}) });
}
/** A delegated run of `parent` by `bot`, recorded the way delegation records it. */
function teammate(temp, parent, id, bot, model, status = "completed") {
  const conversation = createConversation("PRIVATE worker title", bot);
  insertRun({ id, conversation_id: conversation.id, status: "running", workspace: temp.path, endpoint: "test", model, started: Date.now() });
  db().prepare("UPDATE runs SET bot_snapshot=? WHERE id=?").run(JSON.stringify(getBot(bot)), id);
  bindRunToTask(id, { parentRunId: parent.runId });
  db().prepare("INSERT INTO delegated_runs VALUES (?,?,?)").run(id, parent.runId, "PRIVATE worker task");
  finishRun(id, status);
  saveReceipt(id, { status, changes: [], failures: [], operations: [] });
}
const rowOf = (rows, runId) => rows.find(row => row.runId === runId);

test("a run's row says which guards acted, which tool calls failed and which tools it called without having them, and holds no text", () => {
  const temp = setup(), run = owner(temp, "spark", "model-a");
  guardFired(run.runId, "output-recovery", { kind: "reasoning" }, "info", "reasoning");
  guardFired(run.runId, "output-recovery", { kind: "reasoning" }, "info", "reasoning");
  guardFired(run.runId, "stagnation", { rounds: 9 }, "warn");
  finish(run, "needs_review", { review: "concern", speed: { retries: 2, cutoffs: 1, compactions: 0 }, failures: [
    { tool: "edit_file", class: "invalid_arguments", detail: "PRIVATE old_string matches more than once", recovered: true },
    { tool: "edit_file", class: "invalid_arguments", detail: "PRIVATE old_string is required" },
    { tool: "fetch_page", class: "transient", detail: "PRIVATE fetch failed" },
    { tool: "execute_code", class: "invalid_arguments", detail: "Unknown tool execute_code. Available: read_file, write_file." },
    { tool: "execute_code", class: "invalid_arguments", detail: "Unknown tool execute_code. Available: read_file, write_file." },
    { tool: "run_command", class: "cancelled", detail: "The command was stopped." },
    { tool: "PRIVATE not a tool name", class: "made up", detail: "PRIVATE" },
  ] });
  const read = experienceRows(db()), row = rowOf(read.rows, run.runId);
  assert.equal(read.available, true); assert.ok(read.guardsSince <= Date.now());
  assert.equal(row.semantic, "concern"); assert.equal(row.status, "needs_review"); assert.equal(row.role, "owner");
  assert.deepEqual(row.difficulties, {
    guards: { "output-recovery:reasoning": 2, stagnation: 1 },
    toolFailures: [{ tool: "edit_file", class: "invalid_arguments", failed: 2, unrecovered: 1 }, { tool: "fetch_page", class: "transient", failed: 1, unrecovered: 1 },
      { tool: "other", class: "tool_error", failed: 1, unrecovered: 1 }],
    unknownTools: { execute_code: 2 }, retries: 2, cutoffs: 1, compactions: 0,
  });
  const book = experienceBook(read.rows, { guardsSince: read.guardsSince });
  for (const text of [JSON.stringify(read.rows), JSON.stringify(book), experienceMarkdown(book)]) assert.doesNotMatch(text, /PRIVATE|matches more than once/);
});

test("a run from before guards were counted, and a run without a speed record, read as unknown and not as none", () => {
  const temp = setup(), run = owner(temp, "spark", "model-a");
  finish(run, "completed");
  // Counting began after this run started: what its guards did is not known.
  db().prepare("UPDATE run_guard_tracking SET started=?").run(Date.now() + 60_000);
  const read = experienceRows(db()), row = rowOf(read.rows, run.runId);
  assert.equal(row.difficulties.guards, null);
  assert.deepEqual([row.difficulties.retries, row.difficulties.cutoffs, row.difficulties.compactions, row.semantic], [null, null, null, null]);
  const book = experienceBook(read.rows, { guardsSince: read.guardsSince });
  assert.equal(book.runs, 1); assert.equal(book.guardedRuns, 0); assert.equal(book.groups[0].guardedRuns, 0); assert.equal(book.groups[0].troubledRuns, 0);
  assert.match(experienceMarkdown(book), /Guards were counted in 0 of them/);
});

// What the app's deletion keeps (app/api/conversations/[id]/route.ts): the rows with what their runs met, and a tool by
// its name only where it is the app's own.
const ownTools = new Set(toolNames(() => true));
const keepWithMet = family => archivableOutcomes(experienceRows(db(), { conversations: family }).rows, name => ownTools.has(name));

// The owner's decision of 2026-12-15. Until then a kept run had its outcome only, and in a profile whose chats are
// deleted (the owner's: 95 of the last 101 runs) the book had nothing else to count and no rule could read a guard.
test("a deleted chat's runs keep what they met: guards, failed calls of the app's own tools and how many calls went to tools not given, no text", () => {
  const temp = setup(), kept = owner(temp, "spark", "model-a");
  teammate(temp, kept, "worker-1", "researcher", "model-b");
  guardFired(kept.runId, "output-recovery", { kind: "reasoning" }, "info", "reasoning");
  guardFired(kept.runId, "output-recovery", { kind: "reasoning" }, "info", "reasoning");
  guardFired(kept.runId, "stagnation", { rounds: 9 }, "warn");
  finish(kept, "needs_review", { review: "concern", speed: { retries: 2, cutoffs: 1, compactions: 0 }, failures: [
    { tool: "edit_file", class: "invalid_arguments", detail: "PRIVATE old_string matches more than once", recovered: true },
    { tool: "edit_file", class: "invalid_arguments", detail: "PRIVATE old_string is required" },
    // Shaped like a tool's name, but not the app's own: a tool of a server the user installed is not named.
    { tool: "private_server_search", class: "transient", detail: "PRIVATE fetch failed" },
    { tool: "private_server_send", class: "transient", detail: "PRIVATE fetch failed", recovered: true },
    // A name a model made up for a tool the run was not given: counted, not kept.
    { tool: "secret_plan_tool", class: "invalid_arguments", detail: "Unknown tool secret_plan_tool. Available: read_file, write_file." },
    { tool: "secret_plan_tool", class: "invalid_arguments", detail: "Unknown tool secret_plan_tool. Available: read_file, write_file." },
    { tool: "PRIVATE not a tool name", class: "made up", detail: "PRIVATE" },
  ] });
  const ids = [kept.conversation.id, kept.runId, kept.taskId];
  deleteConversation(kept.conversation.id, { outcomes: keepWithMet });

  const read = experienceRows(db()), ownerRow = read.rows.find(row => row.role === "owner"), mate = read.rows.find(row => row.role !== "owner");
  assert.equal(read.rows.length, 2); assert.match(ownerRow.runId, /^archived-run-\d+$/);
  assert.deepEqual(ownerRow.difficulties, {
    guards: { "output-recovery:reasoning": 2, stagnation: 1 },
    toolFailures: [{ tool: "edit_file", class: "invalid_arguments", failed: 2, unrecovered: 1 }, { tool: "other", class: "transient", failed: 2, unrecovered: 1 },
      { tool: "other", class: "tool_error", failed: 1, unrecovered: 1 }],
    unknownTools: { other: 2 }, retries: 2, cutoffs: 1, compactions: 0,
  });
  assert.equal(ownerRow.semantic, null, "Jev's verdict is not among what is kept");
  assert.deepEqual(mate.difficulties, { guards: {}, toolFailures: [], unknownTools: {}, retries: null, cutoffs: null, compactions: null },
    "a run that met nothing says so: none is not unknown");
  // The kept row itself: short keys, names of the app's code and numbers.
  const stored = db().prepare("SELECT * FROM team_outcome_archive ORDER BY id").all(), text = JSON.stringify(stored);
  assert.equal(stored.find(row => row.role === "owner").met, '{"g":{"output-recovery:reasoning":2,"stagnation":1},'
    + '"f":[["edit_file","invalid_arguments",2,1],["other","transient",2,1],["other","tool_error",1,1]],"u":2,"r":2,"c":1,"k":0}');
  for (const secret of ["PRIVATE", "private_server", "secret_plan_tool", "matches more than once", "worker-1", ...ids]) assert.ok(!text.includes(secret), secret);
  // The book counts them as it counts the runs of a chat that exists.
  const book = experienceBook(read.rows, { guardsSince: read.guardsSince });
  assert.equal(book.keptRuns, 0, "no run here has its outcome only"); assert.equal(book.guardedRuns, 2);
  assert.deepEqual(book.guards.map(guard => [guard.guard, guard.hits, guard.runs]), [["output-recovery:reasoning", 2, 1], ["stagnation", 1, 1]]);
  assert.deepEqual(book.unknownTools.map(tool => [tool.tool, tool.calls]), [["other", 2]]);
  assert.doesNotMatch(experienceMarkdown(book), /kept from deleted chats/);
});

test("a kept row holds what the reading accepts, whatever wrote it: a name that is not one, or a row that cannot be read, says nothing", () => {
  const temp = setup(), kept = owner(temp, "spark", "model-a");
  finish(kept, "completed");
  deleteConversation(kept.conversation.id, { outcomes: keepWithMet });
  const met = stored => { db().prepare("UPDATE team_outcome_archive SET met=?").run(stored); return experienceRows(db()).rows[0].difficulties; };
  assert.deepEqual(met('{"g":{"PRIVATE guard":1,"stagnation":"many","context-retry":3},"f":[["PRIVATE tool","transient",1,1],["read_file","made up",1,1],'
    + '["read_file","transient",2,-1],["read_file","transient",2,1]],"u":1,"r":null,"c":"x","k":4}'),
    { guards: { "context-retry": 3 }, toolFailures: [{ tool: "read_file", class: "transient", failed: 2, unrecovered: 1 }], unknownTools: { other: 1 },
      retries: null, cutoffs: null, compactions: 4 });
  for (const unreadable of ["not JSON", '{"g":[],"f":[],"u":0}', '{"g":null,"f":"none","u":0}', '{"g":null,"f":[],"u":-1}', "", null]) {
    assert.equal(met(unreadable), null, String(unreadable));
  }
  assert.deepEqual(met('{"g":null,"f":[],"u":0,"r":null,"c":null,"k":null}').guards, null, "guards that were not counted stay unknown");
  // An archive from before the column existed reads as it did.
  const older = new DatabaseSync(":memory:");
  older.exec(`CREATE TABLE team_outcome_archive (id INTEGER PRIMARY KEY, archived INTEGER, task INTEGER, role TEXT, kind TEXT, bot_id TEXT, bot_name TEXT,
    endpoint TEXT, model TEXT, status TEXT, started INTEGER, ended INTEGER, verification TEXT, verified INTEGER, batch_verified INTEGER, files_written INTEGER,
    scheduled INTEGER, requests INTEGER, input_tokens INTEGER, output_tokens INTEGER, complete_usage INTEGER, reported_usage INTEGER, failed_requests INTEGER);
    INSERT INTO team_outcome_archive VALUES (1, 1, 1, 'owner', 'answer', 'spark', 'Spark', 'test', 'model-a', 'completed', 10, 20, 'unverified', 0, NULL, 0, 0, 1, 1, 1, 1, 1, 0)`);
  assert.deepEqual(archivedTeamRows(older).map(row => [row.botId, row.status]), [["spark", "completed"]]);
  older.close();
});

test("the app's own deletion keeps what the chat's runs met, and nothing of a chat that is forgotten or while the record is off", async () => {
  const temp = setup();
  // A chat whose run has ended and is no longer held by the app: the route refuses one that is still working.
  const chat = () => {
    const conversation = createConversation("PRIVATE title", "spark"), entry = beginRun(conversation.id, temp.path, "test", "model-a");
    addMessage(conversation.id, "user", "PRIVATE request", { runId: entry.run.id });
    guardFired(entry.run.id, "stagnation", { rounds: 9 }, "warn");
    finish({ runId: entry.run.id }, "needs_review", { failures: [{ tool: "edit_file", class: "invalid_arguments", detail: "PRIVATE" },
      { tool: "private_server_search", class: "transient", detail: "PRIVATE" }] });
    entry.dispose();
    return conversation.id;
  };
  const remove = (id, query = "") => DELETE(new Request(`http://localhost/api/conversations/${id}${query}`, { method: "DELETE" }), { params: Promise.resolve({ id }) });
  const kept = () => experienceRows(db()).rows.map(row => row.difficulties);
  assert.equal((await remove(chat())).status, 200);
  assert.deepEqual(kept(), [{ guards: { stagnation: 1 }, toolFailures: [{ tool: "edit_file", class: "invalid_arguments", failed: 1, unrecovered: 1 },
    { tool: "other", class: "transient", failed: 1, unrecovered: 1 }], unknownTools: {}, retries: null, cutoffs: null, compactions: null }]);
  assert.ok(!JSON.stringify(db().prepare("SELECT * FROM team_outcome_archive").all()).match(/PRIVATE|private_server/));
  assert.equal((await remove(chat(), "?forget=1")).status, 200);
  assert.equal(kept().length, 1, "a chat deleted with what the bots learned from it leaves nothing");
  saveHarnessSettings({ ...harnessSettings(), keepTeamOutcomes: false });
  assert.equal(kept().length, 0, "switching the record off deletes what the runs met with their counts");
  assert.equal((await remove(chat())).status, 200);
  assert.equal(kept().length, 0, "and nothing is kept while it is off");
});

test("a run kept without what it met stays in the book with its outcome only, and a database without tasks is unmeasured", () => {
  const temp = setup(), kept = owner(temp, "spark", "model-a"), other = owner(temp, "reviewer", "model-b");
  teammate(temp, kept, "worker-1", "researcher", "model-b");
  guardFired(kept.runId, "stagnation");
  finish(kept, "completed"); finish(other, "completed");
  // As a chat was deleted before 2026-12-15: the report's rows alone.
  deleteConversation(kept.conversation.id, { outcomes: family => archivableOutcomes(teamRunRows(db(), { conversations: family }).rows) });
  const read = experienceRows(db()), book = experienceBook(read.rows);
  assert.equal(read.rows.length, 3);
  assert.deepEqual(read.rows.filter(row => row.difficulties === null).map(row => row.botId).sort(), ["researcher", "spark"]);
  assert.equal(book.keptRuns, 2); assert.equal(book.guardedRuns, 1); assert.deepEqual(book.guards, [], "the deleted run's guard went with it");
  assert.match(experienceMarkdown(book), /2 are kept from deleted chats and have outcomes only/);

  const empty = new DatabaseSync(":memory:");
  assert.deepEqual(experienceRows(empty), { available: false, truncated: false, guardsSince: null, rows: [] });
  empty.close();
});

// Rows as experienceRows returns them, for the counting alone.
let serial = 0;
function row({ bot = "spark", model = "model-a", role = "owner", status = "completed", task, guards = {}, toolFailures = [], unknownTools = {}, verified = null,
  semantic = null, kept = false } = {}) {
  const id = ++serial;
  return { runId: `run-${id}`, taskId: task ?? `task-${id}`, parentRunId: role === "owner" ? null : "parent", botId: bot, botName: bot.toUpperCase(), endpoint: "conn", model,
    role, kind: "answer", scheduled: false, status, started: id, ended: id + 1000, elapsedMs: 1000, verification: "unverified", verified: role === "owner" ? verified : null,
    batchVerified: null, filesWritten: 0, usage: { requests: 2, inputTokens: 10, outputTokens: 5, completeUsage: 2, reportedUsage: 2, failedRequests: 0 }, semantic,
    difficulties: kept ? null : { guards, toolFailures, unknownTools, retries: 0, cutoffs: 0, compactions: 0 } };
}
const texts = book => book.observations.map(item => item.text);

test("the book counts by bot, model and role: outcomes in the words of the role, attempts per task, and the runs a guard acted in", () => {
  const rows = [
    row({ task: "t1", status: "needs_review", guards: { stagnation: 1 } }), row({ task: "t1", verified: true }),
    row({ task: "t2", verified: true, guards: { "worker-scheduling-checkpoint": 3 } }), row({ task: "t3", status: "stopped", semantic: "concern" }),
    row({ bot: "elon", role: "consultation", model: "model-b" }), row({ bot: "elon", role: "consultation", model: "model-b", status: "failed" }),
    row({ bot: "elon", role: "consultation", model: "model-b", status: "needs_review", kept: true }),
  ];
  const book = experienceBook(rows, { since: 5 }), [own, team] = book.groups;
  assert.deepEqual([book.schema, book.since, book.runs, book.tasks, book.keptRuns, book.guardedRuns], ["experience-book-v1", 5, 7, 6, 1, 6],
    "seven runs of six tasks: t1 had two attempts, and each teammate row here is a task of its own");
  assert.deepEqual({ ...own, medianMs: undefined }, { botId: "spark", botName: "SPARK", endpoint: "conn", model: "model-a", role: "owner", runs: 4,
    statuses: { needs_review: 1, completed: 2, stopped: 1 }, verified: 2, handedBack: null, tasks: 3, continued: 1, concerns: 1, requests: 8, medianMs: undefined,
    guardedRuns: 4, troubledRuns: 1, toolFailures: 0, unrecoveredFailures: 0, unknownToolCalls: 0 });
  assert.deepEqual([team.botId, team.role, team.runs, team.handedBack, team.verified, team.tasks, team.continued, team.guardedRuns],
    ["elon", "consultation", 3, 2, null, null, null, 2]);
  assert.deepEqual(book.guards.map(guard => [guard.guard, guard.routine, guard.hits, guard.runs]),
    [["stagnation", false, 1, 1], ["worker-scheduling-checkpoint", true, 3, 1]], "a routine guard is counted and listed last");
  assert.deepEqual(book.guards[0].models, [{ endpoint: "conn", model: "model-a", runs: 1, of: 4 }]);
  assert.deepEqual(texts(book), [], "nothing here has five runs");
});

test("an observation needs five runs and three in ten of them, and says a count, never a cause", () => {
  const cut = { "output-recovery:reasoning": 1 };
  const few = [row({ guards: cut }), row({ guards: cut }), row(), row()];
  assert.deepEqual(texts(experienceBook(few)), [], `${few.length} runs are fewer than ${OBSERVE_FROM}`);
  const thin = [row({ guards: cut }), row(), row(), row(), row()];
  assert.deepEqual(texts(experienceBook(thin)), [], "one run in five is under the share");
  const enough = [row({ guards: cut }), row({ guards: { ...cut, "worker-verification-boundary": 2 } }), row(), row(), row(), row({ model: "model-b", guards: cut })];
  assert.deepEqual(texts(experienceBook(enough)), [`On model-a through conn, ${guardWords("output-recovery:reasoning")} in 2 of 5 runs.`],
    "by model, of the runs whose guards were counted; a routine guard is never observed");
  assert.equal(guardWords("output-recovery:reasoning"), "a response spent its whole limit on thinking");
  assert.equal(guardWords("unusable-response:empty"), "the run was closed after responses it could not use", "a case without words of its own has its guard's");
  assert.equal(guardWords("a-guard-added-later"), "a-guard-added-later");
});

test("observations about a bot: tasks that took more than one attempt, runs that did not complete, teammates that did not come back, tools it lacks", () => {
  const attempts = ["a", "a", "b", "b", "c", "d", "e"].map((task, index) => row({ task, status: index % 2 ? "completed" : "needs_review" }));
  const teammates = ["completed", "failed", "failed", "budget_exhausted", "needs_review", "running"].map(status => row({ bot: "mia", role: "specialist", model: "model-c", status }));
  const lacking = [row({ bot: "elon", unknownTools: { write_file: 2, execute_code: 1 } }), row({ bot: "elon", unknownTools: { write_file: 1 } })];
  assert.deepEqual(texts(experienceBook([...attempts, ...teammates, ...lacking])), [
    "ELON called write_file, a tool it is not given, 3 times in 2 runs.",
    "MIA on model-c as a teammate that writes files: 3 of 5 tasks did not come back with a result.",
    "SPARK on model-a: 4 of 7 own runs ended without completing.",
    "SPARK on model-a: 2 of 5 own tasks took more than one attempt.",
  ], "the largest share first; a run still going and a run the user stopped are not counted against a bot");
  const book = experienceBook(lacking);
  assert.deepEqual(book.unknownTools, [{ tool: "write_file", calls: 3, runs: 2, bots: [{ botId: "elon", botName: "ELON", calls: 3, runs: 2 }] },
    { tool: "execute_code", calls: 1, runs: 1, bots: [{ botId: "elon", botName: "ELON", calls: 1, runs: 1 }] }]);
  assert.equal(book.groups[0].unknownToolCalls, 4);
});

test("observations about a tool: failed calls that no later call made good, with the class they most often had", () => {
  const failing = [1, 2, 3].map(() => row({ toolFailures: [{ tool: "edit_file", class: "invalid_arguments", failed: 2, unrecovered: 1 },
    { tool: "edit_file", class: "environment_changed", failed: 1, unrecovered: 0 }, { tool: "fetch_page", class: "transient", failed: 1, unrecovered: 0 }] }));
  const book = experienceBook(failing);
  assert.deepEqual(book.tools, [{ tool: "edit_file", failed: 9, unrecovered: 3, runs: 3, classes: { invalid_arguments: 6, environment_changed: 3 } },
    { tool: "fetch_page", failed: 3, unrecovered: 0, runs: 3, classes: { transient: 3 } }]);
  assert.deepEqual(texts(book), ["edit_file failed 9 times in 3 runs and 3 of the failures were not made good; most often arguments the tool could not use."]);
  assert.deepEqual([book.groups[0].toolFailures, book.groups[0].unrecoveredFailures], [12, 3]);
  const page = experienceMarkdown(book);
  for (const part of ["## Observations", "## By bot, model and role", "## What the runs met", "No guard acted in the counted runs.", "| edit_file | 9 | 3 | 3 | invalid_arguments 6, environment_changed 3 |"]) assert.ok(page.includes(part), part);
});

test("the report script reads a database it is given, read-only, and prints the book", () => {
  const temp = setup(), run = owner(temp, "spark", "model-a");
  guardFired(run.runId, "context-retry");
  finish(run, "completed");
  const path = join(temp.path, "history.db"), out = join(temp.path, "book.json");
  db().exec("PRAGMA wal_checkpoint(TRUNCATE)"); closeDb();
  const command = (...args) => spawnSync(process.execPath, ["scripts/experience-report.mjs", ...args], { encoding: "utf8", windowsHide: true });
  const page = command("--db", path, "--days", "30", "--out", out);
  assert.equal(page.status, 0, page.stderr);
  assert.match(page.stdout, /^# Experience book\n\n1 run of 1 task\. Guards were counted in 1 of them\./);
  assert.match(page.stdout, /the server refused a request as too long for its window \| 1 \| 1 \| model-a 1\/1 \|/);
  const json = JSON.parse(command("--db", path, "--json").stdout);
  assert.equal(json.measurementAvailable, true); assert.equal(json.guards[0].guard, "context-retry");
  assert.equal(command("--db", path, "--days", "30", "--since", "0").status, 2, "days and since exclude each other");
  assert.equal(command().status, 2, "no default profile is ever looked for");
});
