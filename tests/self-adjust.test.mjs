// The first change the app makes by itself from the experience book (lib/review/selfAdjust.ts): a model that keeps
// spending whole responses on thinking thinks one step lower in new runs. The change is a record laid over the user's
// setting (lib/storage/selfAdjustments.ts), which the user can undo and the app takes back when runs end worse.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, db, deleteConversation, finishRun, guardFired, saveReceipt } from "../lib/storage/db.ts";
import { archivableOutcomes, experienceRows, teamRunRows } from "../lib/review/jevOutcomeEvaluation.ts";
import { toolNames } from "../lib/tools/toolRegistry.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { ADJUST_FROM, ADJUST_HITS, ADJUST_SETTLED, ADJUST_WINDOW, REVIEW_EVERY_MS, REVIEW_FIRST_MS, decideAdjustments, forgetSelfAdjustment, lowerStep,
  reviewSelfAdjustments, reviewSelfAdjustmentsIfDue, undoSelfAdjustment } from "../lib/review/selfAdjust.ts";
import { ADJUSTMENT_LIMIT, adjustmentEvidence, adjustmentTitle, parseAdjustments, serializeAdjustments } from "../lib/storage/selfAdjustments.ts";
import { harnessSettings, saveHarnessSettings, saveSelfAdjustments, selfAdjustments, versionSince } from "../lib/storage/harnessSettings.ts";
import { saveUiPreferences } from "../lib/storage/uiPreferences.ts";
import { modelReasoningSnapshot, runReasoning } from "../lib/models/modelReasoning.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { reasoningFor, thinkingLimitFor } from "../lib/models/reasoning.ts";
import { diagnosticsReport } from "../lib/agent/diagnostics.ts";
import { POST } from "../app/api/tasks/route.ts";
import { stopScheduler } from "../lib/team/scheduledTasks.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { runChat } from "../lib/agent/llm.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { getBot } from "../lib/team/bots.ts";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const done of cleanups.splice(0).reverse()) done();
  closeDb();
  delete globalThis.__sparkChatAttention; delete globalThis.sparkSelfAdjustNext;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

// Rows as experienceRows returns them. `at` is when the run started; a row without it is older than every dated one.
let serial = 0;
function row({ model = "model-a", endpoint = "conn", status = "completed", spent = false, guards, semantic = null, verification = "unverified", at,
  kept = false, role = "owner" } = {}) {
  const id = ++serial;
  return { runId: `run-${id}`, taskId: `task-${id}`, parentRunId: null, botId: "spark", botName: "Spark", endpoint, model, role, kind: "answer", scheduled: false,
    status, started: at ?? id, ended: (at ?? id) + 1000, elapsedMs: 1000, verification, verified: false, batchVerified: null, filesWritten: 0,
    usage: { requests: 2, inputTokens: 10, outputTokens: 5, completeUsage: 2, reportedUsage: 2, failedRequests: 0 }, semantic,
    difficulties: kept ? null : { guards: guards === undefined ? (spent ? { "output-recovery:reasoning": 1 } : {}) : guards, toolFailures: [], unknownTools: {},
      retries: 0, cutoffs: 0, compactions: 0 } };
}
const many = (count, fields = {}) => Array.from({ length: count }, () => row(fields));
/** What the user has set: the connection's Auto unless said otherwise. */
const subject = ({ choice, source = "connection", effective, adjustable = true } = {}) => () =>
  ({ own: { reasoningChoice: choice, reasoningSource: source }, effective: effective ?? choice ?? "auto", adjustable });
const record = (fields = {}) => ({ id: "a1", kind: "reasoning", endpoint: "conn", model: "model-a", from: "auto", source: "connection", to: "medium", made: 1000,
  evidence: { runs: 10, hits: 3, bad: 1 }, state: "active", ...fields });

test("one step lower, never Off: Medium from a level without a cap, Low from Medium, and nothing below Low", () => {
  assert.deepEqual(["auto", "on", "high", "max", "medium", "low", "off", "other"].map(lowerStep), ["medium", "medium", "medium", "medium", "low", null, null, null]);
});

test("a change is made when a response spent its whole limit on thinking in three of a model's ten newest counted runs", () => {
  const rows = [...many(7), ...many(3, { spent: true })];
  assert.deepEqual(decideAdjustments(rows, [], subject()), [{ act: "make", endpoint: "conn", model: "model-a", role: "own", from: "auto", source: "connection",
    to: "medium", evidence: { runs: 10, hits: 3, bad: 0 } }]);
  assert.deepEqual([ADJUST_WINDOW, ADJUST_HITS, ADJUST_FROM, ADJUST_SETTLED], [10, 3, 5, 20], "the numbers the sentences in the app and the documents state");
  // The model's own choice from the model menu is what the change is laid over, and Medium goes to Low.
  assert.deepEqual(decideAdjustments(rows, [], subject({ choice: "medium", source: "model" })).map(item => [item.from, item.source, item.to]),
    [["medium", "model", "low"]]);
  // Auto under LLM_ENABLE_THINKING=false is Off: the record would be laid over "auto", but there is nothing to lower.
  assert.deepEqual(decideAdjustments(rows, [], subject({ effective: "off" })), []);
});

test("too little to act on changes nothing: few runs, few of them, old ones, or runs whose guards were never counted", () => {
  assert.deepEqual(decideAdjustments([...many(8), ...many(2, { spent: true })], [], subject()), [], "two of ten");
  assert.deepEqual(decideAdjustments([row(), ...many(3, { spent: true })], [], subject()), [], "three of four: fewer runs than a judgement needs");
  assert.deepEqual(decideAdjustments([...many(3, { spent: true }), ...many(10)], [], subject()), [], "the three are older than the ten newest runs");
  assert.deepEqual(decideAdjustments([...many(7, { kept: true }), ...many(3, { spent: true })], [], subject()), [],
    "runs kept of deleted chats have outcomes only: they are not counted runs");
  assert.deepEqual(decideAdjustments([...many(7, { model: "other" }), ...many(3, { spent: true })], [], subject()), [], "each model is counted by itself");
});

test("nothing is changed where the app has no step, does not know the server's parameter, or the connection is gone", () => {
  const rows = [...many(7), ...many(3, { spent: true })];
  for (const choice of ["low", "off"]) assert.deepEqual(decideAdjustments(rows, [], subject({ choice })), [], choice);
  assert.deepEqual(decideAdjustments(rows, [], subject({ adjustable: false })), [], "a hosted API that gets no reasoning parameter by default, or Anthropic");
  assert.deepEqual(decideAdjustments(rows, [], () => null), [], "the connection is no longer configured");
});

test("a model's own tasks and its work as a teammate are counted apart, and each has a record of its own", () => {
  const teammate = role => [...many(7, { role }), ...many(3, { role, spent: true })];
  // Thinking is wasted on the small tasks it gets as a teammate, and not on its own tasks: only the first is changed.
  const rows = [...many(10), ...teammate("consultation")];
  assert.deepEqual(decideAdjustments(rows, [], subject()).map(item => [item.act, item.role, item.to, item.evidence]),
    [["make", "delegated", "medium", { runs: 10, hits: 3, bad: 0 }]]);
  // Every kind of delegated run is delegated work; three of the ten newest of them is the same count.
  const mixed = [...many(4, { role: "specialist" }), ...many(3, { role: "implementation" }), ...many(3, { role: "worker", spent: true })];
  assert.deepEqual(decideAdjustments(mixed, [], subject()).map(item => item.role), ["delegated"]);
  // Two of the owner's and two of the teammate's runs are four in all, and still not three of either.
  assert.deepEqual(decideAdjustments([...many(8), ...many(2, { spent: true }), ...many(8, { role: "consultation" }), ...many(2, { role: "consultation", spent: true })],
    [], subject()), []);
  // A record for one says nothing about the other, and its runs since are that role's runs.
  const both = [...many(7), ...many(3, { spent: true }), ...teammate("consultation")];
  assert.deepEqual(decideAdjustments(both, [record({ role: "delegated", state: "undone" })], subject()).map(item => [item.act, item.role]), [["make", "own"]]);
  const since = [...many(5, { at: 2000, status: "failed" }), ...many(2, { at: 2000, role: "consultation" })];
  assert.deepEqual(decideAdjustments(since, [record({ role: "delegated" })], subject()), [{ act: "count", id: "a1", since: { runs: 2, hits: 0, bad: 0 } }],
    "the owner's failed runs are not held against a change made for the teammate");
  // A record from before roles were told apart covers both: nothing new for either, and it is judged on all the runs.
  assert.deepEqual(decideAdjustments(both, [record({ state: "undone" })], subject()), []);
  assert.deepEqual(decideAdjustments(since, [record()], subject()).map(item => item.act), ["return"]);
  assert.equal(adjustmentTitle(record({ role: "delegated" })), "Thinking of model-a as a teammate: Medium instead of Auto");
  assert.equal(adjustmentTitle(record({ role: "own" })), "Thinking of model-a on its own tasks: Medium instead of Auto");
});

test("one record a model: a change the user undid, or the app took back, is not made again while its record is there", () => {
  const rows = [...many(7), ...many(3, { spent: true })];
  for (const state of ["undone", "returned", "ended", "kept"]) {
    assert.deepEqual(decideAdjustments(rows, [record({ state, since: { runs: 20, hits: 0, bad: 0 } })], subject()).filter(item => item.act === "make"), [], state);
  }
  assert.equal(decideAdjustments(rows, [record({ state: "undone", model: "other" })], subject()).length, 1, "another model's record says nothing here");
});

test("the runs since a change are counted, and only they: a run that started before it is not among them", () => {
  const before = many(6, { at: 500 }), after = [row({ at: 1000 }), row({ at: 1500, status: "failed" }), row({ at: 2000, spent: true })];
  assert.deepEqual(decideAdjustments([...before, ...after], [record()], subject()), [{ act: "count", id: "a1", since: { runs: 3, hits: 1, bad: 1 } }]);
  assert.deepEqual(decideAdjustments([...before, ...after], [record({ since: { runs: 3, hits: 1, bad: 1 } })], subject()), [], "nothing new to write down");
});

test("the app takes a change back by itself when the runs since ended worse than those before it", () => {
  // Before: 1 of 10 ended badly. Since: 3 of 5, each a different way a run ends badly.
  const since = [row({ at: 2000 }), row({ at: 2001 }), row({ at: 2002, status: "failed" }), row({ at: 2003, semantic: "concern" }),
    row({ at: 2004, verification: "failed_checks" })];
  assert.deepEqual(decideAdjustments(since, [record()], subject()), [{ act: "return", id: "a1", since: { runs: 5, hits: 0, bad: 3 },
    reason: "Runs since ended worse: 3 of 5, against 1 of 10 before." }]);
  // Two bad runs are enough once their share is a quarter above the one before; the judgement does not wait for five runs.
  assert.equal(decideAdjustments([row({ at: 2000, status: "needs_review" }), row({ at: 2001, status: "budget_exhausted" })], [record()], subject())[0].act, "return");
  // One bad run is not, and a run the user stopped or the app's end interrupted is not a bad one.
  assert.deepEqual(decideAdjustments([row({ at: 2000, status: "failed" }), row({ at: 2001, status: "stopped" }), row({ at: 2002, status: "interrupted" })],
    [record()], subject()).map(item => item.act), ["count"]);
  // As bad as before is not worse: 2 of 5 against 4 of 10.
  assert.deepEqual(decideAdjustments([...many(3, { at: 2000 }), ...many(2, { at: 2000, status: "failed" })], [record({ evidence: { runs: 10, hits: 3, bad: 4 } })],
    subject()).map(item => item.act), ["count"]);
});

test("a change that did not help goes one step further, and at its lowest step it is taken back", () => {
  const since = [...many(2, { at: 2000 }), ...many(3, { at: 2000, spent: true })];
  assert.deepEqual(decideAdjustments(since, [record()], subject()), [{ act: "step", id: "a1", to: "low", evidence: { runs: 5, hits: 3, bad: 0 } }]);
  assert.deepEqual(decideAdjustments(since, [record({ to: "low" })], subject()), [{ act: "return", id: "a1", since: { runs: 5, hits: 3, bad: 0 },
    reason: "It did not help: a response still spent its whole limit on thinking in 3 of 5 runs." }]);
  assert.deepEqual(decideAdjustments([...many(3, { at: 2000, spent: true }), row({ at: 2000 })], [record()], subject()).map(item => item.act), ["count"],
    "three of four: judged from five runs");
});

test("a change that did no harm in twenty runs is kept, and is no longer watched", () => {
  const since = [...many(18, { at: 2000 }), row({ at: 2000, spent: true }), row({ at: 2000, status: "failed" })];
  assert.deepEqual(decideAdjustments(since, [record()], subject()), [{ act: "keep", id: "a1", since: { runs: 20, hits: 1, bad: 1 } }]);
  assert.deepEqual(decideAdjustments([...since, ...many(5, { at: 3000, status: "failed" })], [record({ state: "kept" })], subject()), [], "kept is kept");
});

test("a level the user chooses afterwards is the user's word: the record ends, whether it was watched or kept", () => {
  for (const state of ["active", "kept"]) {
    assert.deepEqual(decideAdjustments(many(5, { at: 2000, status: "failed" }), [record({ state })], subject({ choice: "high", source: "model" })),
      [{ act: "end", id: "a1", reason: "You chose another level." }], state);
  }
  assert.deepEqual(decideAdjustments([], [record({ from: "high", source: "model" })], subject({ choice: "high", source: "connection" })).map(item => item.act), ["end"],
    "the same level from the connection is not the choice the record was laid over");
});

test("while work without the user is paused nothing new is changed, and a change that made runs worse still goes back", () => {
  const evidence = [...many(7), ...many(3, { spent: true })], paused = { paused: true };
  assert.deepEqual(decideAdjustments(evidence, [], subject(), paused), []);
  assert.deepEqual(decideAdjustments([...many(2, { at: 2000 }), ...many(3, { at: 2000, spent: true })], [record()], subject(), paused), [], "no further step");
  assert.deepEqual(decideAdjustments(many(2, { at: 2000, status: "failed" }), [record()], subject(), paused).map(item => item.act), ["return"]);
  assert.deepEqual(decideAdjustments([], [record()], subject({ choice: "low" }), paused).map(item => item.act), ["end"]);
});

test("the stored list drops what it cannot read and stays within its limit, losing closed records before ones that apply", () => {
  const good = record();
  assert.deepEqual(parseAdjustments(JSON.stringify([good, { ...good, id: "" }, { ...good, kind: "model" }, { ...good, state: "maybe" }, { ...good, evidence: { runs: -1 } },
    "junk", null])), [good]);
  for (const damaged of ["", "{not json", "7", "{}"]) assert.deepEqual(parseAdjustments(damaged), []);
  const list = [record({ id: "old-closed", state: "undone" }), ...Array.from({ length: ADJUSTMENT_LIMIT }, (_, index) => record({ id: `a${index}`, model: `m${index}` }))];
  const kept = parseAdjustments(serializeAdjustments(list));
  assert.equal(kept.length, ADJUSTMENT_LIMIT);
  assert.ok(!kept.some(item => item.id === "old-closed") && kept.every(item => item.state === "active"));
  assert.equal(adjustmentTitle(good), "Thinking of model-a: Medium instead of Auto");
  assert.equal(adjustmentEvidence(good), "a response spent its whole limit on thinking in 3 of 10 runs");
});

function setup() {
  const temp = tempWorkspace();
  useProvider("http://127.0.0.1:9/v1", { SPARK_CHAT_DB: join(temp.path, "history.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  cleanups.push(() => { closeDb(); temp.cleanup(); });
  const notices = [];
  globalThis.__sparkChatAttention = item => notices.push(item);
  return { temp, notices };
}
/** A finished run on the test connection, as the app records it; `spent`: a response of it went on thinking alone. */
function run(temp, { model = "model-a", status = "completed", spent = false } = {}) {
  const conversation = createConversation("PRIVATE title", "spark"), entry = beginRun(conversation.id, temp.path, "test", model);
  cleanups.push(() => entry.dispose());
  addMessage(conversation.id, "user", "PRIVATE request", { runId: entry.run.id });
  if (spent) guardFired(entry.run.id, "output-recovery", { kind: "reasoning" }, "info", "reasoning");
  finishRun(entry.run.id, status);
  saveReceipt(entry.run.id, { status, changes: [], failures: [], operations: [] });
  return entry.run.id;
}
const used = model => runReasoning(resolveEndpoint("test"), model, modelReasoningSnapshot());

test("from recorded runs to the next run: the change is made, announced, used by new runs, and holds no text of a task", () => {
  const { temp, notices } = setup();
  for (let index = 0; index < 4; index++) run(temp);
  for (let index = 0; index < 3; index++) run(temp, { spent: true });
  assert.deepEqual(used("model-a"), { reasoningChoice: undefined, reasoningSource: "connection" }, "before: the connection's Auto");
  const now = Date.now() + 1000;
  assert.deepEqual(reviewSelfAdjustments(db(), now).map(item => item.act), ["make"]);
  const [item] = selfAdjustments();
  assert.deepEqual({ ...item, id: "" }, { id: "", kind: "reasoning", endpoint: "test", model: "model-a", role: "own", from: "auto", source: "connection", to: "medium",
    made: now, evidence: { runs: 7, hits: 3, bad: 0 }, state: "active" });
  assert.deepEqual(used("model-a"), { reasoningChoice: "medium", reasoningSource: "experience" });
  assert.deepEqual(runReasoning(resolveEndpoint("test"), "model-a", modelReasoningSnapshot(), "delegated"), { reasoningChoice: undefined, reasoningSource: "connection" },
    "the change is for the model's own tasks: as a teammate it thinks as before");
  assert.deepEqual(used("model-b"), { reasoningChoice: undefined, reasoningSource: "connection" }, "another model of the connection is not touched");
  // What Medium is on a llama.cpp-style server that takes no thinking budget: the app ends the thinking at 2,048 tokens.
  const cfg = model => ({ endpoint: resolveEndpoint("test"), model, enableThinking: true, temperature: .3, maxTokens: 512, ...used(model) });
  assert.equal(reasoningFor(cfg("model-a")).level, "medium"); assert.equal(thinkingLimitFor(cfg("model-a")), 2048);
  assert.equal(reasoningFor(cfg("model-b")).level, "default"); assert.equal(thinkingLimitFor(cfg("model-b")), undefined);
  // Undo now lives with the other recovery actions. The notice must lead there.
  assert.deepEqual(notices, [{ kind: "self_adjusted", title: "Thinking of model-a on its own tasks: Medium instead of Auto",
    reason: "A response spent its whole limit on thinking in 3 of its last 7 runs. Undo in Settings > Backup & restore." }]);
  assert.ok(!JSON.stringify([selfAdjustments(), notices]).includes("PRIVATE"));
  // The second reading has nothing to add, and the report lists the change.
  assert.deepEqual(reviewSelfAdjustments(db(), now + 1), []);
  assert.deepEqual(diagnosticsReport().adjustments, { enabled: true, items: selfAdjustments() });
});

// The owner's decision of 2026-12-15: what a run met is kept with its outcome when its chat is deleted. In the owner's own
// profile 95 of the last 101 runs were of deleted chats and not one guard was left, so this rule had nothing to count.
test("the runs of deleted chats still count: the change is made from what was kept of them, and not from an outcome alone", () => {
  const { temp } = setup(), ownTools = new Set(toolNames(() => true));
  const finished = (model, spent) => {
    const conversation = createConversation("PRIVATE title", "spark"), entry = beginRun(conversation.id, temp.path, "test", model);
    cleanups.push(() => entry.dispose());
    addMessage(conversation.id, "user", "PRIVATE request", { runId: entry.run.id });
    if (spent) guardFired(entry.run.id, "output-recovery", { kind: "reasoning" }, "info", "reasoning");
    finishRun(entry.run.id, "completed");
    saveReceipt(entry.run.id, { status: "completed", changes: [], failures: [], operations: [] });
    return conversation.id;
  };
  const withMet = family => archivableOutcomes(experienceRows(db(), { conversations: family }).rows, name => ownTools.has(name));
  const outcomeOnly = family => archivableOutcomes(teamRunRows(db(), { conversations: family }).rows);
  // The same seven runs on two models; one model's chats are deleted as the app deletes them now, the other's as before.
  for (const [model, outcomes] of [["model-a", withMet], ["model-b", outcomeOnly]]) {
    const chats = [...Array.from({ length: 4 }, () => finished(model, false)), ...Array.from({ length: 3 }, () => finished(model, true))];
    for (const id of chats) deleteConversation(id, { outcomes });
  }
  assert.equal(db().prepare("SELECT count(*) AS n FROM runs").get().n, 0, "no chat is left, and no run of one");
  assert.equal(db().prepare("SELECT count(*) AS n FROM run_guards").get().n, 0, "the guards' own rows went with the runs");
  const decisions = reviewSelfAdjustments(db(), Date.now() + 1000);
  assert.deepEqual(decisions.map(item => [item.act, item.model, item.evidence]), [["make", "model-a", { runs: 7, hits: 3, bad: 0 }]]);
  assert.deepEqual(used("model-a"), { reasoningChoice: "medium", reasoningSource: "experience" });
  assert.deepEqual(used("model-b"), { reasoningChoice: undefined, reasoningSource: "connection" }, "an outcome alone is not a counted run");
});

// Experience has an age. In the owner's own profile (2026-12-15) eight unfinished runs of one evening, of a fault of Relay
// that was fixed the next day, still stood against a bot a week later. A rule reads the runs since the app became the
// version it is now (versionSince in lib/storage/harnessSettings.ts).
test("after an update of Relay only the runs since are read: what an earlier version met does not stand against a model", () => {
  const { temp } = setup(), ownTools = new Set(toolNames(() => true)), base = Date.now(), minute = 60_000;
  process.env.SPARK_APP_VERSION = "1.0.0";
  assert.deepEqual([versionSince(base - 30 * minute), versionSince(base - 20 * minute)], [0, 0], "the first version a profile sees leaves nothing out");
  // Seven runs, three of them with a response spent on thinking, kept of their deleted chats: their time can be set.
  for (const spent of [false, false, false, false, true, true, true]) {
    const conversation = createConversation("PRIVATE title", "spark"), entry = beginRun(conversation.id, temp.path, "test", "model-a");
    addMessage(conversation.id, "user", "PRIVATE request", { runId: entry.run.id });
    if (spent) guardFired(entry.run.id, "output-recovery", { kind: "reasoning" }, "info", "reasoning");
    finishRun(entry.run.id, "completed");
    saveReceipt(entry.run.id, { status: "completed", changes: [], failures: [], operations: [] });
    entry.dispose();
    deleteConversation(conversation.id, { outcomes: family => archivableOutcomes(experienceRows(db(), { conversations: family }).rows, name => ownTools.has(name)) });
  }
  const made = time => db().prepare("UPDATE team_outcome_archive SET started=?, ended=?").run(time, time + 1000);
  made(base - 10 * minute);
  process.env.SPARK_APP_VERSION = "1.1.0";
  assert.deepEqual(reviewSelfAdjustments(db(), base), [], "the three were met by the earlier version");
  assert.deepEqual([versionSince(base + minute), versionSince(base + 5 * minute)], [base, base], "noted once, at the first reading after the update");
  // The same seven runs, had the new version made them.
  made(base + minute);
  assert.deepEqual(reviewSelfAdjustments(db(), base + 2 * minute).map(item => [item.act, item.evidence]), [["make", { runs: 7, hits: 3, bad: 0 }]]);
  // Going back to the earlier version is a change of version too, and a note that cannot be read is no note.
  process.env.SPARK_APP_VERSION = "1.0.0";
  assert.equal(versionSince(base + 10 * minute), base + 10 * minute);
  db().prepare("UPDATE settings SET value='not JSON' WHERE key='app.version_seen'").run();
  assert.equal(versionSince(base + 20 * minute), 0);
});

test("Undo brings the user's setting back and the change is not made again; Forget lets the app decide afresh", async () => {
  const { temp, notices } = setup();
  for (let index = 0; index < 5; index++) run(temp, { spent: true });
  reviewSelfAdjustments(db(), Date.now() + 1000);
  const id = selfAdjustments()[0].id;
  // Through the tasks route, where the other controls over what the app does by itself are.
  cleanups.push(() => { stopScheduler(); delete globalThis.sparkTaskStopped; });
  const post = (body, origin = "http://127.0.0.1:3211") => POST(new Request("http://localhost:3211/api/tasks", { method: "POST",
    headers: { host: "127.0.0.1:3211", origin, "content-type": "application/json" }, body: JSON.stringify(body) }));
  const refused = async response => [response.status, (await response.json()).error];
  assert.equal((await post({ id, action: "adjustment_undo" }, "https://other.example")).status, 403, "same-origin JSON only");
  assert.deepEqual(await refused(await post({ id, action: "adjustment_erase" })), [400, "Unknown task action."]);
  assert.deepEqual(await refused(await post({ id, action: "adjustment_forget" })), [400, "Undo this change before forgetting it."],
    "a change that applies is undone first");
  assert.equal((await post({ id, action: "adjustment_undo" })).status, 200);
  assert.equal(selfAdjustments()[0].state, "undone");
  assert.deepEqual(used("model-a"), { reasoningChoice: undefined, reasoningSource: "connection" });
  assert.deepEqual(await refused(await post({ id, action: "adjustment_undo" })), [400, "This change no longer applies."]);
  assert.deepEqual(reviewSelfAdjustments(db(), Date.now() + 2000), [], "the user said no");
  assert.equal(notices.length, 1);
  assert.equal((await post({ id, action: "adjustment_forget" })).status, 200);
  assert.deepEqual(selfAdjustments(), []);
  assert.deepEqual(reviewSelfAdjustments(db(), Date.now() + 3000).map(item => item.act), ["make"]);
  assert.equal(undoSelfAdjustment("no-such-id"), false); assert.equal(forgetSelfAdjustment("no-such-id"), false);
});

test("the user's own choice wins: a level picked afterwards is used at once, and the record ends at the next reading", () => {
  const { temp } = setup();
  for (let index = 0; index < 5; index++) run(temp, { spent: true });
  reviewSelfAdjustments(db(), Date.now() + 1000);
  saveUiPreferences({ modelReasoning: [{ endpoint: "test", model: "model-a", reasoning: "high" }] });
  assert.deepEqual(used("model-a"), { reasoningChoice: "high", reasoningSource: "model" });
  assert.deepEqual(reviewSelfAdjustments(db(), Date.now() + 2000).map(item => item.act), ["end"]);
  assert.deepEqual([selfAdjustments()[0].state, selfAdjustments()[0].reason], ["ended", "You chose another level."]);
});

test("the app takes its change back and says so when the runs after it end worse", () => {
  const { temp, notices } = setup();
  for (let index = 0; index < 5; index++) run(temp, { spent: true });
  reviewSelfAdjustments(db(), Date.now());
  const made = selfAdjustments()[0].made;
  // Runs are dated by their start; these are after the change.
  for (const status of ["failed", "failed", "completed"]) db().prepare("UPDATE runs SET started=? WHERE id=?").run(made + 1000, run(temp, { status }));
  assert.deepEqual(reviewSelfAdjustments(db(), made + 5000).map(item => item.act), ["return"]);
  const [item] = selfAdjustments();
  assert.deepEqual([item.state, item.ended, item.since, item.reason], ["returned", made + 5000, { runs: 3, hits: 0, bad: 2 },
    "Runs since ended worse: 2 of 3, against 0 of 5 before."]);
  assert.deepEqual(used("model-a"), { reasoningChoice: undefined, reasoningSource: "connection" });
  assert.deepEqual(notices.at(-1), { kind: "self_adjusted", title: "Thinking of model-a is back at Auto",
    reason: "Relay took its change back. Runs since ended worse: 2 of 3, against 0 of 5 before." });
});

test("the switch: off, nothing is changed and no record applies; on again, the record applies as before", () => {
  const { temp } = setup();
  assert.equal(harnessSettings().adjustFromExperience, true, "on unless turned off");
  for (let index = 0; index < 5; index++) run(temp, { spent: true });
  saveHarnessSettings({ ...harnessSettings(), adjustFromExperience: false });
  assert.deepEqual(reviewSelfAdjustments(db(), Date.now() + 1000), []);
  assert.deepEqual(selfAdjustments(), []);
  saveSelfAdjustments([record({ endpoint: "test" })]);
  assert.deepEqual(used("model-a"), { reasoningChoice: undefined, reasoningSource: "connection" });
  assert.deepEqual(diagnosticsReport().adjustments.enabled, false);
  saveHarnessSettings({ ...harnessSettings(), adjustFromExperience: true });
  assert.deepEqual(used("model-a"), { reasoningChoice: "medium", reasoningSource: "experience" });
});

test("the scheduler's tick reads the book a minute after the app's start and then every ten minutes, and a failed reading changes nothing", () => {
  const { temp } = setup();
  for (let index = 0; index < 5; index++) run(temp, { spent: true });
  const start = Date.now() + 10_000;
  reviewSelfAdjustmentsIfDue(db(), start);
  reviewSelfAdjustmentsIfDue(db(), start + REVIEW_FIRST_MS - 1);
  assert.deepEqual(selfAdjustments(), [], "not in the first minute");
  reviewSelfAdjustmentsIfDue(db(), start + REVIEW_FIRST_MS);
  assert.equal(selfAdjustments().length, 1);
  forgetSelfAdjustment((undoSelfAdjustment(selfAdjustments()[0].id), selfAdjustments()[0].id));
  reviewSelfAdjustmentsIfDue(db(), start + REVIEW_FIRST_MS + REVIEW_EVERY_MS - 1);
  assert.deepEqual(selfAdjustments(), [], "not again within ten minutes");
  reviewSelfAdjustmentsIfDue(db(), start + REVIEW_FIRST_MS + REVIEW_EVERY_MS);
  assert.equal(selfAdjustments().length, 1);
  assert.doesNotThrow(() => reviewSelfAdjustmentsIfDue({ prepare() { throw new Error("closed"); } }, start + REVIEW_FIRST_MS + 2 * REVIEW_EVERY_MS));
});

test("through a run: a change made for a model's work as a teammate reaches the teammate's requests and not the owner's", async () => {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider((_body, response) => reply(response, { content: "Done." })); cleanups.push(() => provider.close());
  useProvider(provider.url, { SPARK_CHAT_DB: join(temp.path, "history.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), AGENT_WORKSPACE: temp.path,
    SPARK_AGENT_HOME: join(temp.path, "agent"), LLM_MAX_ROUNDS: "0", SPARK_TASK_MAX_ROUNDS: "0", AGENT_MAX_RUN_SECONDS: "0", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  saveSelfAdjustments([record({ endpoint: "test", model: "test-model", role: "delegated" })]);
  const conversation = createConversation("Owner"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => entry.dispose());
  addMessage(conversation.id, "user", "Coordinate the team.", { runId: entry.run.id });
  const delegated = await executeTool("delegate_tasks", { tasks: [{ bot_id: "spark", title: "One", prompt: "Task one: report." }] },
    { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal, bot: getBot("spark") });
  assert.equal(delegated.result.workers[0].status, "completed", delegated.result.workers[0].error);
  const outcome = await runChat(conversation.id, () => {}, { endpoint: "test", model: "test-model", workspace: temp.path, runId: entry.run.id, signal: entry.controller.signal });
  assert.equal(outcome.status, "completed");
  const isTeammate = body => body.messages.some(message => message.role === "user" && typeof message.content === "string" && message.content.includes("Task one: report."));
  const efforts = wanted => provider.requests.filter(body => isTeammate(body) === wanted).map(body => body.reasoning_effort);
  assert.deepEqual([efforts(true), efforts(false)], [["medium"], [undefined]], "Medium for the teammate, the connection's Auto for the owner");
});
