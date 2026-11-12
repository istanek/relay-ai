import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { addMessage, closeDb, createConversation, db, finishRun, getRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { codingStore } from "../lib/team/codingOrchestrationState.ts";
import { codingParentReviewReserve } from "../lib/team/codingReviewBudget.ts";
import { reserveTaskRound, taskContext, taskRequestAllowance } from "../lib/team/taskCoordinator.ts";
import { withTaskUsageContext, withTaskUsagePhase } from "../lib/team/taskUsageContext.ts";
import { completeText, resolveEndpoint } from "../lib/models/provider.ts";
import { asCodingWorker } from "../lib/team/workerPolicy.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

async function fixture(handler, reserve = 24) {
  const tmp = tempWorkspace(); cleanup.push(() => { closeDb(); tmp.cleanup(); });
  const provider = await fakeProvider(handler); cleanup.push(() => provider.close());
  useProvider(provider.url, { LLM_CONTEXT_TOKENS: "65536", LLM_MAX_ROUNDS: "24", SPARK_TASK_MAX_ROUNDS: "80" });
  Object.assign(process.env, { SPARK_CHAT_DB: join(tmp.path, "budget.db"), SPARK_AGENT_HOME: join(tmp.path, "agent"),
    SPARK_CHAT_CONFIG_FILE: join(tmp.path, "config.env"), AGENT_WORKSPACE: tmp.path, SPARK_MCP_SERVERS: "" });
  const parent = beginRun(createConversation("Budget fixture").id, tmp.path, "test", "fixture", 60);
  const child = beginRun(createConversation("Worker fixture").id, tmp.path, "test", "fixture", 60, { parentRunId: parent.run.id });
  cleanup.push(() => { for (const entry of [child, parent]) { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); } });
  const taskId = taskContext(parent.run.id).taskId;
  codingStore().prepare("INSERT INTO coding_tasks VALUES (?,?,?)").run(taskId, parent.run.conversation_id, "{}");
  codingStore().prepare("INSERT INTO coding_workers VALUES (?,?,?,?)").run(child.run.id, taskId, parent.run.id, 1);
  if (reserve !== null) codingStore().prepare("INSERT INTO coding_worker_budgets VALUES (?,?)").run(child.run.id, reserve);
  addMessage(child.run.conversation_id, "user", "Inspect the supplied reference and report what remains unverified.", { runId: child.run.id });
  writeFileSync(join(tmp.path, "reference.txt"), "A fixture reference, not proof that acceptance checks passed.");
  return { tmp, provider, parent, child, taskId };
}
const request = purpose => ({ purpose, endpoint: "test", model: "fixture" });
const leave = (taskId, remaining) => db().prepare("UPDATE agent_tasks SET rounds_used=round_limit-? WHERE id=?").run(remaining, taskId);

test("review allocation scales with remaining requests and stays within three to twenty-four", () => {
  assert.deepEqual([5, 9, 10, 30, 60, 71, 72, 80, 1000].map(codingParentReviewReserve), [3, 3, 4, 10, 20, 24, 24, 24, 24]);
});

test("persisted coding reserve survives reopening and Continue without resetting the root allowance", async () => {
  const f = await fixture((_body, response) => reply(response, { content: "Unused" }), 20);
  leave(f.taskId, 22); closeDb();
  assert.deepEqual(taskRequestAllowance(f.child.run.id), { remainingRequests: 22, parentReserve: 20, usableRequests: 2 });
  reserveTaskRound(f.child.run.id, { reserveClosing: true, request: request("auxiliary") });
  assert.throws(() => reserveTaskRound(f.child.run.id, { reserveClosing: true, request: request("auxiliary") }), /reserving 20.*worker's closing/s);
  reserveTaskRound(f.child.run.id, { reserveClosing: true, request: request("closing_summary") });
  assert.throws(() => reserveTaskRound(f.child.run.id, { reserveClosing: true, request: request("closing_summary") }), /reserving 20/);
  assert.equal(taskContext(f.parent.run.id).roundsRemaining, 20);
  finishRun(f.child.run.id, "budget_exhausted"); finishRun(f.parent.run.id, "budget_exhausted");
  f.child.dispose(); f.parent.dispose();
  const resumed = beginRun(f.parent.run.conversation_id, f.tmp.path, "test", "fixture", 60, { resume: true });
  try {
    assert.equal(taskContext(resumed.run.id).taskId, f.taskId);
    assert.equal(taskContext(resumed.run.id).roundsRemaining, 20);
    reserveTaskRound(resumed.run.id, { reserveClosing: true, request: request("chat") });
    assert.equal(taskContext(resumed.run.id).roundsRemaining, 19);
    assert.equal(taskRequestAllowance(f.child.run.id).parentReserve, 20);
  } finally { finishRun(resumed.run.id, "stopped"); resumed.dispose(); }
});

test("legacy coding children retain three parent requests and still reserve their own closing slot", async () => {
  const f = await fixture((_body, response) => reply(response, { content: "Unused" }), null);
  leave(f.taskId, 4);
  assert.deepEqual(taskRequestAllowance(f.child.run.id), { remainingRequests: 4, parentReserve: 3, usableRequests: 1 });
  assert.throws(() => reserveTaskRound(f.child.run.id, { reserveClosing: true, request: request("chat") }), /reserving 3/);
  reserveTaskRound(f.child.run.id, { reserveClosing: true, request: request("closing_summary") });
  assert.equal(taskContext(f.parent.run.id).roundsRemaining, 3);
  assert.throws(() => reserveTaskRound(f.child.run.id, { request: request("auxiliary") }), /reserving 3/);
});

test("a transport retry cannot spend the worker's closing handback or the parent's durable reserve", async () => {
  const f = await fixture((body, response, n) => {
    if (n === 1) { response.writeHead(503, { "retry-after": "0.1" }); response.end("Temporary fixture outage"); }
    else { assert.equal(body.tools, undefined); reply(response, { content: "The request failed; no acceptance checks were completed." }); }
  });
  leave(f.taskId, 26);
  const result = await asCodingWorker(() => executeRun(f.child));
  assert.equal(result.run.status, "budget_exhausted");
  assert.match(result.answer, /no acceptance checks were completed/);
  assert.equal(f.provider.requests.length, 2, "one failed action and one closing request; no HTTP retry steals the reserve");
  assert.equal(taskContext(f.parent.run.id).roundsRemaining, 24);
  assert.deepEqual(db().prepare("SELECT purpose FROM task_usage ORDER BY rowid").all().map(row => row.purpose), ["chat", "closing_summary"]);
});

test("an auxiliary request spent during a worker round triggers closing before another tool-enabled request", async () => {
  // The HTTP fixture calls itself before replying; model a concurrent service.
  process.env.LLM_TEST_MAX_CONCURRENT_REQUESTS = "2";
  let f;
  f = await fixture(async (body, response, n) => {
    if (!body.stream) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ choices: [{ message: { content: "Fixture summary" }, finish_reason: "stop" }] })); return;
    }
    if (n === 1) {
      await withTaskUsageContext(f.child.run.id, () => withTaskUsagePhase("fixture_auxiliary", () => completeText(resolveEndpoint("test"), "fixture", "Summarize", "Fixture evidence")), true);
      reply(response, { calls: [{ name: "read_file", args: { path: "reference.txt" } }] });
    } else { assert.equal(body.tools, undefined); reply(response, { content: "Reference inspected. Behavior tests remain for the main bot." }); }
  });
  leave(f.taskId, 27);
  const result = await asCodingWorker(() => executeRun(f.child));
  assert.equal(result.run.status, "budget_exhausted");
  assert.match(result.run.error, /leaving 24 shared requests/);
  assert.match(result.answer, /Behavior tests remain/);
  assert.equal(f.provider.requests.length, 3);
  assert.equal(taskContext(f.parent.run.id).roundsRemaining, 24);
  assert.deepEqual(db().prepare("SELECT purpose FROM task_usage ORDER BY rowid").all().map(row => row.purpose), ["chat", "fixture_auxiliary", "closing_summary"]);
});
