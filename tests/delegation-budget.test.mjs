import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { answerAllowance, delegateTasks, delegatedRuns } from "../lib/team/delegation.ts";
import { taskContext } from "../lib/team/taskCoordinator.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
async function setup(handler, settings = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"),
    LLM_MAX_ROUNDS: "0", SPARK_TASK_MAX_ROUNDS: "0", AGENT_MAX_RUN_SECONDS: "0", ...settings });
  const conversation = createConversation("Owner"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", "Review the evidence files.", { runId: entry.run.id });
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const context = { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal };
  return { temp, provider, entry, context };
}
async function until(predicate) {
  for (let n = 0; n < 500; n++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw new Error("The delegated request did not start.");
}

test("the public delegation contract requires an explicit recipient before creating any worker", async () => {
  const s = await setup((_body, response) => reply(response, { content: "Should not run." }));
  const definition = availableTools().find(tool => tool.function.name === "delegate_tasks");
  assert.ok(definition.function.parameters.properties.tasks.items.required.includes("bot_id"));
  const task = { title: "Review", prompt: "Review these sources." };
  await assert.rejects(executeTool("delegate_tasks", { tasks: [task] }, s.context), /delegate_tasks\.tasks\[\]\.bot_id is required/);
  await assert.rejects(executeTool("delegate_tasks", { tasks: [{ ...task, bot_id: "spark" }, task] }, s.context), /bot_id is required/);
  await assert.rejects(executeTool("delegate_tasks", { tasks: [{ ...task, bot_id: "" }] }, s.context), /bot_id.*at least 1 character/);
  assert.equal(delegatedRuns(s.entry.run.id).length, 0); assert.equal(s.provider.requests.length, 0);
});

test("public delegation honors the explicit teammate and allows intentional self-consultation", async () => {
  const s = await setup((_body, response) => reply(response, { content: "Recorded review findings." }));
  saveBot({ ...getBot("reviewer"), endpoint: "test", model: "review-model" });
  const task = { title: "Review", prompt: "Review these sources." };
  const context = { ...s.context, bot: { ...getBot("spark"), teammates: ["reviewer"] } };
  const teammate = await executeTool("delegate_tasks", { tasks: [{ ...task, bot_id: "reviewer" }] }, context);
  assert.equal(teammate.result.workers[0].bot.id, "reviewer");
  assert.equal(s.provider.requests[0].model, "review-model");
  const own = await executeTool("delegate_tasks", { tasks: [{ ...task, bot_id: "spark" }] }, context);
  assert.equal(own.result.workers[0].bot.id, "spark");
  assert.equal(delegatedRuns(s.entry.run.id).length, 2);
  await assert.rejects(executeTool("delegate_tasks", { tasks: [{ ...task, bot_id: "reviewer" }] }, { ...context, bot: { ...context.bot, teammates: [] } }), /allowed teammate/);
  assert.equal(delegatedRuns(s.entry.run.id).length, 2, "An explicit ID does not bypass teammate permissions");
});

test("an unlimited consultation reads more than eight useful sources and returns findings under the shared task", async () => {
  let request = 0;
  const s = await setup((body, response) => {
    assert.ok(!body.tools?.some(tool => ["write_file", "run_command", "verify_task"].includes(tool.function.name)));
    request++;
    reply(response, request <= 10 ? { calls: [{ name: "read_file", args: { path: `source-${request}.txt` } }] } : { content: "Reviewed all ten sources; these are read-only findings." });
  });
  for (let n = 1; n <= 10; n++) writeFileSync(join(s.temp.path, `source-${n}.txt`), `Independent evidence for requirement ${n}.`);
  const [worker] = await delegateTasks([{ title: "Ten-source review", prompt: "Read source-1.txt through source-10.txt and summarize the evidence." }], s.context);
  assert.equal(worker.status, "completed"); assert.equal(request, 11);
  assert.match(worker.answer, /all ten sources/);
  const reads = listMessages(worker.conversationId).filter(row => row.name === "read_file" && row.state === "done");
  assert.equal(reads.length, 10);
  assert.ok(reads.every(row => JSON.parse(row.content).content.includes("Independent evidence")));
  assert.equal(taskContext(worker.runId).taskId, taskContext(s.entry.run.id).taskId);
  assert.equal(taskContext(s.entry.run.id).roundsUsed, 11); assert.equal(taskContext(worker.runId).roundsRemaining, null);
});

test("an explicit finite attempt cap still closes a consultation with unfinished work", async () => {
  let request = 0;
  const s = await setup((body, response) => {
    request++;
    reply(response, body.tools?.length ? { calls: [{ name: "read_file", args: { path: `source-${request}.txt` } }] } : { content: "Two sources inspected; remaining sources are unfinished." });
  }, { LLM_MAX_ROUNDS: "2" });
  for (let n = 1; n <= 3; n++) writeFileSync(join(s.temp.path, `source-${n}.txt`), `Evidence ${n}`);
  const [worker] = await delegateTasks([{ title: "Finite review", prompt: "Read all source files." }], s.context);
  assert.equal(worker.status, "budget_exhausted"); assert.equal(request, 3);
  assert.match(worker.error, /limit of 2 tool rounds/);
  assert.equal(listMessages(worker.conversationId).filter(row => row.name === "read_file").length, 2);
});

test("unlimited consultations still stop when the owner is stopped during a provider request", async () => {
  const s = await setup((_body, response) => { response.writeHead(200, { "content-type": "text/event-stream" }); response.write(": waiting\n\n"); });
  const pending = delegateTasks([{ title: "Awaiting evidence", prompt: "Review the evidence." }], s.context);
  await until(() => s.provider.requests.length === 1);
  stopRun(s.entry.run.id);
  const [worker] = await pending;
  assert.equal(worker.status, "stopped"); assert.equal(s.provider.requests.length, 1);
  assert.ok(delegatedRuns(s.entry.run.id).every(run => getRun(run.id).status === "stopped"));
});

test("unlimited consultations still stop unchanged evidence loops rather than using the removed eight-round cap", async () => {
  const s = await setup((body, response) => reply(response, body.tools?.length
    ? { calls: [{ name: "read_file", args: { path: "same.txt" } }] }
    : { content: "The same evidence was repeated; further work remains." }));
  writeFileSync(join(s.temp.path, "same.txt"), "Unchanged evidence.");
  const [worker] = await delegateTasks([{ title: "Repeated evidence", prompt: "Review same.txt." }], s.context);
  assert.equal(worker.status, "needs_review"); assert.match(worker.error, /repeated inspections/);
  assert.ok(s.provider.requests.length < 12); assert.doesNotMatch(worker.error, /limit of 8/);
});

// After the delivered correction, a plan update without new evidence is neutral bookkeeping for at most two in a row
// (lib/agent/runProgress.ts); a third counts as a stall. So repeating the closing plan cannot renew the closing forever,
// while erasing or renaming the plan once is ordinary bookkeeping (the plan is informational) before the answer.
const finalPlanEndings = {
  answer: { status: 'completed', requests: 3, reads: 10 },
  erase: { status: 'completed', requests: 3, reads: 10 },
  rename: { status: 'completed', requests: 3, reads: 10 },
  repeat: { status: 'needs_review', requests: 5, reads: 10 },
  inspect: { status: 'needs_review', requests: 4, reads: 11 },
};
for (const [ending, expected] of Object.entries(finalPlanEndings)) test(`consultation final-plan transition: ${ending}`, async () => {
  let request = 0;
  const plan = status => ({ name: 'update_plan', args: { steps: [{ step: 'Inspect the supplied source and report findings', status }] } });
  const reads = count => Array.from({ length: count }, () => ({ name: 'read_file', args: { path: 'same.txt' } }));
  const s = await setup((body, response) => {
    request++;
    if (!body.tools?.length) return reply(response, { content: 'Repeated inspection stopped; no additional work performed.' });
    if (request === 1) return reply(response, { calls: [plan('in_progress'), ...reads(8)] });
    if (request === 2) return reply(response, { calls: [...reads(2), ending === 'erase'
      ? { name: 'update_plan', args: { steps: [] } } : ending === 'rename'
      ? { name: 'update_plan', args: { steps: [{ step: 'A replacement claim of completion', status: 'completed' }] } } : plan('completed')] });
    if (ending === 'repeat') return reply(response, { calls: [plan('completed')] });
    if (ending === 'inspect') return reply(response, { calls: reads(1) });
    reply(response, { content: 'The supplied source contains unchanged evidence; this is a read-only finding, no tests or edits.' });
  });
  writeFileSync(join(s.temp.path, 'same.txt'), 'Unchanged evidence.');
  const [worker] = await delegateTasks([{ title: 'Close the review', prompt: 'Inspect same.txt and return read-only findings.' }], s.context);
  assert.equal(worker.status, expected.status, worker.error);
  assert.equal(request, expected.requests, 'Closing gets bounded answer opportunities, not an unlimited reset');
  assert.equal(listMessages(worker.conversationId).filter(row => row.name === 'read_file' && row.state === 'done').length, expected.reads);
  if (expected.status === 'needs_review') assert.match(worker.error, /repeated inspections/);
});

test("a returned consultation leads with the teammate's answer, bounded for the parent's window", async () => {
  const long = "Finding with evidence. ".repeat(1200);
  const s = await setup((_body, response) => reply(response, { content: long }), { LLM_CONTEXT_TOKENS: "16384" });
  const context = { ...s.context, bot: { ...getBot("spark"), teammates: ["reviewer"] } };
  const outcome = await executeTool("delegate_tasks", { tasks: [{ title: "Review", prompt: "Review these sources.", bot_id: "reviewer" }] }, context);
  const [worker] = outcome.result.workers;
  assert.deepEqual(Object.keys(worker).slice(0, 2), ["title", "answer"], "the answer comes before status, review and identifiers");
  assert.equal(worker.answer.length, answerAllowance(16384, 1), "a 16k parent reads a quarter of its window");
  assert.equal(worker.truncated, true); assert.equal(worker.answerChars, long.length);
  assert.ok(!JSON.stringify(worker).includes("unconfirmed"), "no suspicion is attached to an ordinary result");
  assert.equal(answerAllowance(32768, 1), 18000); assert.equal(answerAllowance(32768, 3), 8192); assert.equal(answerAllowance(4096, 3), 2000);
});
