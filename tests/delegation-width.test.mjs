// How many delegated workers of one parent may be active at once (lib/team/delegationWidth.ts): three as before, and
// more only on a connection the user set to serve several requests at once. The first step of stage 4 of the swarm
// plan (owner's go-ahead 2026-12-06): until then the limit was three whatever the connections could serve.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, db, finishRun, getRun } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { delegateTasks, delegatedRuns } from "../lib/team/delegation.ts";
import { recordRunContext } from "../lib/agent/runContextEvents.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { clearModelContextCache } from "../lib/models/modelContext.ts";
import { availableTools, executeTool, tools } from "../lib/tools/tools.ts";
import { getBot } from "../lib/team/bots.ts";
import { BASE_WIDTH, MAX_WIDTH, placesServed, widthLine, widthProblem, widthStated, withoutPlace } from "../lib/team/delegationWidth.ts";
import { TEAM_CARD_LABEL, teamCardText } from "../lib/team/teamCard.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals; clearModelContextCache();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

const plain = connection => ({ connection, label: connection, serves: null });
const wide = (connection, serves, label = connection) => ({ connection, label, serves });
const many = (count, seat) => Array.from({ length: count }, () => seat);
const THREE_A_BATCH = "Delegate one to three independent tasks per batch.";
const THREE_AT_ONCE = "At most three delegated workers may run concurrently. Wait for the active batch before assigning another.";

test("with nothing set the limit is three a batch and three at once, in the words delegation always used", () => {
  assert.equal(BASE_WIDTH, 3); assert.equal(MAX_WIDTH, 8);
  for (const count of [1, 2, 3]) assert.equal(widthProblem([], many(count, plain("local"))), "");
  assert.equal(widthProblem([], []), THREE_A_BATCH);
  assert.equal(widthProblem([], many(4, plain("local"))), THREE_A_BATCH);
  assert.equal(widthProblem(many(2, plain("local")), many(2, plain("local"))), THREE_AT_ONCE);
  assert.equal(widthProblem(many(1, plain("local")), many(2, plain("remote"))), "", "three in all, whatever their connections");
  // Different connections alone widen nothing: the app does not guess what an unset server can serve.
  assert.equal(widthProblem([], [plain("a"), plain("b"), plain("c"), plain("d")]), THREE_A_BATCH);
});

test("a setting of one gives a turn, not a place; two or more give that many places", () => {
  assert.equal(placesServed(null), null); assert.equal(placesServed(1), null);
  assert.equal(placesServed(2), 2); assert.equal(placesServed(8), 8);
});

test("more than three work at once only when each has a place of its own on a connection set to serve several requests", () => {
  const spark = wide("tailscale", 6, "Spark 2X");
  assert.equal(withoutPlace(many(6, spark)), 0);
  assert.equal(withoutPlace([...many(7, spark), plain("local")]), 2, "one beyond what the connection serves, and one with nothing set");
  assert.equal(widthProblem([], many(6, spark)), "", "as many as the connection serves");
  assert.equal(widthProblem(many(4, spark), many(2, spark)), "", "what is active counts with what is added");
  assert.equal(widthProblem([], [...many(2, spark), plain("local")]), "", "three in all need no place, as before");

  // A wider batch in which someone would wait is refused: one more than the connection serves, or one with no place.
  const seventh = widthProblem([], many(7, spark));
  assert.equal(seventh, "At most three delegated workers may run concurrently, unless each has a place of its own on a connection "
    + "set to serve several requests at once (\"Spark 2X\" serves 6), 8 at most. This would make 7, 1 without a place. "
    + "Delegate fewer tasks now and the rest when these return.");
  assert.match(widthProblem([], [...many(3, spark), plain("local")]), /^At most three delegated workers .* This would make 4, 1 without a place\./);
  assert.match(widthProblem(many(6, spark), many(3, spark)), / This would make 9, 6 of them still active, 3 without a place\./);
  assert.equal(widthProblem(many(2, spark), []), "Delegate at least one task.");
  // A connection set to serve three has three workers at most, as it always had.
  const three = wide("test", 3, "Test");
  assert.equal(widthProblem([], many(3, three)), "");
  assert.match(widthProblem(many(3, three), many(1, three)), /\("Test" serves 3\), 8 at most\. This would make 4, 3 of them still active, 1 without a place\./);
  // Two connections each give their own places; one does not lend places to the other. Eight is the most in all.
  const pair = wide("cloud", 2, "Cloud"), eight = wide("big", 8, "Big");
  assert.equal(widthProblem([], [...many(3, spark), ...many(2, pair)]), "", "five, each with a place");
  assert.match(widthProblem([], [...many(1, spark), ...many(4, pair)]), /\("Spark 2X" serves 6, "Cloud" serves 2\), 8 at most\. This would make 5, 2 without a place\./);
  assert.equal(widthProblem([], many(8, eight)), "");
  assert.match(widthProblem(many(6, spark), many(3, eight)), / This would make 9, 6 of them still active\. Delegate fewer/, "all nine have a place, and nine is too many");
});

test("delegate_tasks reads as it always did with nothing set; where a connection is set to serve several requests it takes a wider batch", async () => {
  const offered = () => availableTools(getBot("spark")).find(item => item.function.name === "delegate_tasks").function;
  const listed = tools.find(item => item.function.name === "delegate_tasks").function;
  await fixture();
  assert.equal(widthStated(), false);
  assert.equal(offered(), listed, "the very definition, so the prompt head keeps its bytes");
  assert.equal(listed.parameters.properties.tasks.maxItems, 3);
  assert.ok(listed.description.startsWith("Await 1–3 teammates working on parts of the task; self only deliberately. "));

  process.env.LLM_TEST_MAX_CONCURRENT_REQUESTS = "1";
  assert.equal(widthStated(), false); assert.equal(offered(), listed, "a setting of one widens nothing");
  process.env.LLM_OTHER_MAX_CONCURRENT_REQUESTS = "6";
  assert.equal(widthStated(), true, "any connection that serves several");
  const wider = offered();
  assert.equal(wider.parameters.properties.tasks.maxItems, MAX_WIDTH);
  assert.ok(wider.description.startsWith("Await teammates working on parts of the task: 1–3 per batch, or as many as your run context says a connection serves at once; self only deliberately. "));
  assert.equal(wider.description.slice(wider.description.indexOf("self only")), listed.description.slice(listed.description.indexOf("self only")), "the rest is the same text");
  assert.equal(listed.parameters.properties.tasks.maxItems, 3, "the listed definition is not changed by the wider one");
});

test("a batch of five reaches delegation through the tool only where the wider definition is read", async () => {
  const narrow = await fixture();
  const context = setup => ({ conversationId: setup.conversation.id, runId: setup.entry.run.id, workspace: process.env.AGENT_WORKSPACE, signal: setup.entry.controller.signal });
  await assert.rejects(executeTool("delegate_tasks", { tasks: notes(5) }, context(narrow)), /at most 3 items/);
  assert.equal(delegatedRuns(narrow.entry.run.id).length, 0);
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); clearModelContextCache();

  const wide = await fixture({ LLM_TEST_MAX_CONCURRENT_REQUESTS: "5" }, 60);
  const outcome = await executeTool("delegate_tasks", { tasks: notes(5) }, context(wide));
  assert.deepEqual(outcome.result.workers.map(worker => worker.status), Array(5).fill("completed"));
});

test("the team card names the teammates of a connection that serves several requests, and is as before without one", () => {
  const mate = (id, name, extra = {}) => ({ id, name, own: true, model: "glm", connection: "Spark 2X", ...extra });
  const before = teamCardText([mate("researcher", "Scout"), mate("coder", "Forge")]);
  assert.equal(before, `${TEAM_CARD_LABEL}\n- Scout (researcher): "glm" on "Spark 2X".\n- Forge (coder): "glm" on "Spark 2X".`);
  const line = widthLine("Spark 2X", 6, ["Scout", "Forge"]);
  assert.equal(line, "\"Spark 2X\" serves 6 requests at once: up to 6 tasks given together to Scout and Forge run at the same time. "
    + "A delegate_tasks batch may hold more than three tasks only when each of them has such a place, 8 at most.");
  assert.equal(teamCardText([mate("researcher", "Scout", { serves: 6 }), mate("coder", "Forge", { serves: 6 })]), `${before}\n${line}`);
  // A teammate whose task would fail is not promised a place; one on another connection is not named.
  const mixed = teamCardText([mate("researcher", "Scout", { serves: 6 }), mate("coder", "Forge", { serves: 6, state: "not_offered" }),
    mate("reviewer", "Sage", { connection: "NV PAIR" })]);
  assert.ok(mixed.endsWith(widthLine("Spark 2X", 6, ["Scout"])), mixed);
});

/** A profile with the preset team and a model that answers every request after `delayMs`, counting how many it holds at once. */
async function fixture(env = {}, delayMs = 250) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const load = { now: 0, peak: 0 };
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Fixture" } }] }));
    load.peak = Math.max(load.peak, ++load.now);
    setTimeout(() => { load.now--; reply(response, { content: "Read it: 30 days." }); }, delayMs);
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", ...env });
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  const conversation = createConversation("Width fixture", "spark");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", "Work on this with your teammates.", { runId: entry.run.id });
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
  const delegate = tasks => delegateTasks(tasks, { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal });
  return { conversation, entry, delegate, load };
}
const notes = count => Array.from({ length: count }, (_, index) => ({ bot_id: ["researcher", "coder", "reviewer"][index % 3], title: `Note ${index + 1}`,
  prompt: `Report what note ${index + 1} says. Do not change any file.` }));

test("with nothing set a batch of four is refused before any worker starts", async () => {
  const { entry, delegate, load } = await fixture();
  await assert.rejects(delegate(notes(4)), { message: THREE_A_BATCH });
  assert.equal(delegatedRuns(entry.run.id).length, 0); assert.equal(load.peak, 0);
  const three = await delegate(notes(3));
  assert.deepEqual(three.map(worker => worker.status), ["completed", "completed", "completed"]);
});

test("on a connection set to serve five requests, five teammates of one batch work at the same time and all report", async () => {
  const { conversation, entry, delegate, load } = await fixture({ LLM_TEST_MAX_CONCURRENT_REQUESTS: "5" });
  await assert.rejects(delegate(notes(9)), { message: "Delegate at most 8 tasks per batch." });
  assert.equal(delegatedRuns(entry.run.id).length, 0);

  const workers = await delegate(notes(5));
  assert.deepEqual(workers.map(worker => worker.status), Array(5).fill("completed"));
  assert.deepEqual(workers.map(worker => worker.title), ["Note 1", "Note 2", "Note 3", "Note 4", "Note 5"]);
  assert.equal(new Set(workers.map(worker => worker.runId)).size, 5);
  assert.ok(load.peak > BASE_WIDTH, `more than three were answered at once: ${load.peak}`);
  assert.ok(load.peak <= 5, `never more than the connection serves: ${load.peak}`);

  // Every result of the wide batch is recorded as delivered to the owner, which is what the Team panel draws.
  const delivery = addMessage(conversation.id, "tool", JSON.stringify({ workers }), { runId: entry.run.id, toolCallId: "call_wide", name: "delegate_tasks", state: "done" });
  recordRunContext(entry.run.id, delivery.id, "delegate_tasks", { workers });
  const delivered = db().prepare("SELECT source_run_id FROM run_context_events WHERE run_id=? AND kind='result'").all(entry.run.id).map(row => row.source_run_id);
  assert.deepEqual(delivered.sort(), workers.map(worker => worker.runId).sort());
});

test("a connection set to serve two widens nothing: four at once are refused, and three take their turns two at a time", async () => {
  const { entry, delegate, load } = await fixture({ LLM_TEST_MAX_CONCURRENT_REQUESTS: "2" }, 60);
  await assert.rejects(delegate(notes(4)), /^Error: At most three delegated workers may run concurrently, unless .*\("Test" serves 2\), 8 at most\. This would make 4, 2 without a place\./);
  assert.equal(delegatedRuns(entry.run.id).length, 0);
  const workers = await delegate(notes(3));
  assert.deepEqual(workers.map(worker => worker.status), Array(3).fill("completed"));
  assert.ok(load.peak <= 2, `the connection still answers two at a time: ${load.peak}`);
});
