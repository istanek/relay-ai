import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import { addMessage, closeDb, createConversation, db, finishRun, getRun, listMessages } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { taskContext } from "../lib/team/taskCoordinator.ts";
import { pendingApprovals } from "../lib/tools/toolApprovals.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
async function setup(handler, { cap = 55, explicit = 0, ask = false } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close());
  useProvider(provider.url, { SPARK_CHAT_DB: join(temp.path, "attempts.db"), AGENT_WORKSPACE: temp.path,
    SPARK_AGENT_HOME: join(temp.path, "agent"), LLM_MAX_ROUNDS: String(explicit), SPARK_TASK_MAX_ROUNDS: String(cap),
    LLM_CONTEXT_TOKENS: "131072", SPARK_MCP_SERVERS: "" });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env");
  saveHarnessSettings({ ...harnessSettings(), approvalMode: ask ? "ask" : "auto" });
  saveBot({ ...getBot(), handoffs: false, teammates: [], tools: ["read_file", "write_file"] });
  const conversation = createConversation("Continuous bounded reads"), entry = beginRun(conversation.id, temp.path, "test", "test-model", 60);
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); });
  addMessage(conversation.id, "user", "Read the numbered reference files in order and report their contents. Do not delegate.", { runId: entry.run.id });
  for (let n = 1; n <= 50; n++) writeFileSync(join(temp.path, `reference-${n}.txt`), `Unique evidence ${n}.\n`);
  return { temp, provider, conversation, entry };
}
const read = (response, n) => reply(response, { calls: [{ name: "read_file", args: { path: `reference-${n}.txt` } }] });
const until = async check => { const end = Date.now() + 10_000; while (!check()) { assert.ok(Date.now() < end, "fixture event must arrive"); await new Promise(done => setTimeout(done, 10)); } };

test("Auto completes beyond forty action rounds in one durable run without a synthetic Continue", async () => {
  const f = await setup((body, response, n) => {
    assert.ok(body.tools, "no artificial closing turn at the old forty-round boundary");
    if (n <= 43) read(response, n); else reply(response, { content: "All forty-three references were inspected in order." });
  });
  const events = [], result = await executeRun(f.entry, event => events.push(event));
  assert.equal(result.run.status, "completed"); assert.equal(f.provider.requests.length, 44);
  const rows = listMessages(f.conversation.id);
  assert.equal(rows.filter(row => row.role === "tool" && row.name === "read_file" && row.state === "done").length, 43);
  assert.equal(rows.filter(row => row.role === "user").length, 1);
  assert.equal(db().prepare("SELECT count(*) n FROM task_attempts").get().n, 1);
  assert.equal(taskContext(f.entry.run.id).roundsUsed, 44); assert.equal(taskContext(f.entry.run.id).roundsRemaining, 11);
  assert.equal(events.filter(event => event.type === "done").length, 1);
  assert.equal(JSON.parse(result.run.stats).toolCalls, 43);
});

test("Auto spends no more than the shared cap and reserves a truthful closing answer", async () => {
  const f = await setup((body, response, n) => {
    if (n < 6) { assert.ok(body.tools); read(response, n); }
    else { assert.equal(body.tools, undefined); reply(response, { content: "Five references were read. Remaining files are unfinished because the shared allowance is exhausted." }); }
  }, { cap: 6 });
  const result = await executeRun(f.entry);
  assert.equal(result.run.status, "budget_exhausted"); assert.match(result.run.error, /last shared model request/);
  assert.equal(f.provider.requests.length, 6); assert.equal(taskContext(f.entry.run.id).roundsRemaining, 0);
  assert.equal(db().prepare("SELECT count(*) n FROM task_attempts").get().n, 1);
});

test("explicit user and requested worker limits still stop before the shared cap", async () => {
  for (const limit of [{ explicit: 3, options: {} }, { explicit: 0, options: { maxRounds: 2 } }]) {
    const actions = limit.explicit || limit.options.maxRounds;
    const f = await setup((body, response, n) => n <= actions ? read(response, n) : (assert.equal(body.tools, undefined), reply(response, { content: "The explicit attempt limit was reached; remaining work was not performed." })), limit);
    const result = await executeRun(f.entry, () => {}, limit.options);
    assert.equal(result.run.status, "budget_exhausted"); assert.match(result.run.error, new RegExp(`limit of ${actions} tool rounds`));
    assert.equal(f.provider.requests.length, actions + 1); assert.ok(taskContext(f.entry.run.id).roundsRemaining > 0);
    // Separate isolated DBs in this test; normal test cleanup still owns files/server handles.
    closeDb();
  }
});

test("Stop beyond forty rounds remains terminal and never starts another attempt", async () => {
  const f = await setup((_body, response, n) => read(response, n));
  let completedReads = 0;
  const result = await executeRun(f.entry, event => {
    if (event.type === "stage" && event.state === "done" && ++completedReads === 41) stopRun(f.entry.run.id);
  });
  assert.equal(result.run.status, "stopped"); assert.ok(result.run.cancel_requested);
  assert.equal(f.provider.requests.length, 41);
  assert.equal(db().prepare("SELECT count(*) n FROM task_attempts").get().n, 1);
});

test("Auto does not reset stagnation", async () => {
  const f = await setup((body, response) => body.tools ? read(response, 1) : reply(response, { content: "Repeated inspection made no progress; the task is unfinished." }));
  const result = await executeRun(f.entry);
  assert.equal(result.run.status, "needs_review"); assert.match(result.run.error, /no progress|repeated inspection|unfinished/);
  assert.ok(f.provider.requests.length < 15); assert.ok(taskContext(f.entry.run.id).roundsRemaining > 0);
});

test("unlimited Auto keeps tool execution beyond forty rounds while still recording every request", async () => {
  const f = await setup((body, response, n) => {
    assert.ok(body.tools);
    if (n <= 43) read(response, n); else reply(response, { content: "All forty-three references were inspected." });
  }, { cap: 0 });
  const result = await executeRun(f.entry);
  assert.equal(result.run.status, "completed"); assert.equal(f.provider.requests.length, 44);
  const task = taskContext(f.entry.run.id);
  assert.equal(task.roundLimit, 0); assert.equal(task.roundsRemaining, null); assert.equal(task.roundsUsed, 44);
  assert.equal(db().prepare("SELECT count(*) n FROM task_usage").get().n, 44);
  assert.equal(db().prepare("SELECT count(*) n FROM task_attempts").get().n, 1);
});

test("approval after forty rounds remains pending until the user decides; Stop refuses the write", async () => {
  const f = await setup((_body, response, n) => n <= 41 ? read(response, n) : reply(response, { calls: [{ name: "write_file", args: { path: "approval-required.txt", content: "Must not be written" } }] }), { ask: true });
  const running = executeRun(f.entry);
  await until(() => pendingApprovals(f.conversation.id).length === 1);
  assert.equal(f.provider.requests.length, 42); assert.equal(existsSync(join(f.temp.path, "approval-required.txt")), false);
  stopRun(f.entry.run.id);
  const result = await running;
  assert.equal(result.run.status, "stopped"); assert.equal(f.provider.requests.length, 42);
  assert.equal(existsSync(join(f.temp.path, "approval-required.txt")), false);
});
