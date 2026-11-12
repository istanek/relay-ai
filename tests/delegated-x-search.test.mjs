import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages } from "../lib/storage/db.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { delegateTasks, delegatedRuns } from "../lib/team/delegation.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { asWorker } from "../lib/team/workerPolicy.ts";
import { withResearchBudget } from "../lib/tools/researchBudget.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
const citation = "https://x.com/example/status/123";
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
async function setup(handler) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close()); useProvider(provider.url);
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", X_SEARCH_ENDPOINT: "test", X_SEARCH_MODEL: "search-fixture" });
  saveBot({ ...getBot("researcher"), model: "worker-model", endpoint: "test" });
  const conversation = createConversation("Delegated X research", "spark");
  const entry = beginRun(conversation.id, temp.path, "test", "parent-model");
  addMessage(conversation.id, "user", "Find the fixture announcement on X, with its source.", { runId: entry.run.id });
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
  return { temp, provider, entry, conversation, context: { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal, bot: getBot(), endpoint: "test", model: "parent-model" } };
}
function citedResponse(response) {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ status: "completed", model: "search-fixture", output: [
    { type: "x_search_call", status: "completed" },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "Example announced its fixture on 2026-09-21.", annotations: [{ type: "url_citation", url: citation, title: "Fixture announcement" }] }] },
  ] }));
}

test("coordinator receives cited X evidence from a delegated researcher while mutation tools stay blocked", async () => {
  let parentTurns = 0, workerTurns = 0, searches = 0;
  const { temp, entry, conversation, context } = await setup((body, response, _count, request) => {
    if (request.url.endsWith("/responses")) {
      searches++; assert.equal(body.tools[0].type, "x_search"); return citedResponse(response);
    }
    if (body.model === "worker-model") {
      workerTurns++;
      const names = body.tools.map(tool => tool.function.name);
      assert.ok(names.includes("x_search"));
      assert.ok(!names.some(name => ["write_file", "run_command", "mcp_call", "delegate_tasks"].includes(name)));
      if (workerTurns === 1) return reply(response, { calls: [{ name: "x_search", args: { query: "Fixture announcement by example" } }] });
      const evidence = JSON.parse(body.messages.findLast(message => message.role === "tool" && message.name === "x_search").content);
      assert.equal(evidence.sources[0].url, citation);
      return reply(response, { content: `The provider reports the fixture announcement: [source](${citation}). Original posts were not independently fetched.` });
    }
    parentTurns++;
    if (parentTurns === 1) return reply(response, { calls: [{ name: "delegate_tasks", args: { tasks: [{ bot_id: "researcher", title: "Find the announcement", prompt: "Research the fixture announcement on X and cite your sources." }] } }] });
    const result = JSON.parse(body.messages.findLast(message => message.role === "tool" && message.name === "delegate_tasks").content);
    assert.equal(result.workers[0].status, "completed"); assert.ok(result.workers[0].answer.includes(citation));
    return reply(response, { content: `The research provider reports an announcement: [source](${citation}).` });
  });
  await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "completed"); assert.equal(searches, 1);
  assert.equal(parentTurns, 2); assert.equal(workerTurns, 2);
  const [worker] = delegatedRuns(entry.run.id);
  assert.equal(worker.status, "completed");
  assert.equal(listMessages(worker.conversation_id).find(row => row.name === "x_search").state, "done");
  assert.ok(listMessages(conversation.id).some(row => row.name === "delegate_tasks" && row.content.includes(citation)));
  await asWorker(() => assert.rejects(executeTool("write_file", { path: "forbidden.txt", content: "No", expected_hash: "" }, context), /only read and search/));
  assert.equal(existsSync(join(temp.path, "forbidden.txt")), false);
});

test("delegated X passes share the parent's four-pass allowance across concurrent workers", async () => {
  let searches = 0;
  const turns = new Map();
  const { entry, context } = await setup((body, response, _count, request) => {
    if (request.url.endsWith("/responses")) { searches++; return citedResponse(response); }
    const prompt = body.messages.find(message => message.role === "user" && !message.content.startsWith("[Run context from the app")).content;
    const turn = (turns.get(prompt) ?? 0) + 1; turns.set(prompt, turn);
    if (turn <= 2) return reply(response, { calls: [{ name: "x_search", args: { query: `${prompt}, pass ${turn}` } }] });
    return reply(response, { content: `Available evidence is at ${citation}; further research stopped at the shared allowance.` });
  });
  await withResearchBudget(async () => {
    await executeTool("x_search", { query: "Parent initial research" }, context);
    const results = await delegateTasks(["A", "B", "C"].map(title => ({ title, bot_id: "researcher", prompt: `Research fixture ${title}` })), context);
    assert.equal(results.length, 3); assert.ok(results.every(result => result.status === "completed"));
    await assert.rejects(executeTool("x_search", { query: "Parent cannot restart research after workers" }, context), /4-pass X research allowance is exhausted/);
  });
  assert.equal(searches, 4, "One parent pass plus at most three worker passes reach the backend");
  const attempts = delegatedRuns(entry.run.id).flatMap(run => listMessages(run.conversation_id).filter(row => row.name === "x_search"));
  assert.equal(attempts.length, 6); assert.equal(attempts.filter(row => row.state === "error").length, 3);
  assert.ok(attempts.filter(row => row.state === "error").every(row => row.content.includes("No further X request was sent")));
});

test("parent Stop cancels delegated in-flight X searches without another provider request", async () => {
  // Both cloud model and cloud X API are hosted on one local fixture port.
  process.env.LLM_TEST_MAX_CONCURRENT_REQUESTS = "3";
  let searches = 0;
  const { entry, context } = await setup((body, response, _count, request) => {
    if (request.url.endsWith("/responses")) {
      searches++; response.writeHead(200, { "content-type": "application/json" }); response.write(" "); return;
    }
    reply(response, { calls: [{ name: "x_search", args: { query: "Fixture query that remains pending" } }] });
  });
  const work = withResearchBudget(() => delegateTasks(["A", "B"].map(title => ({ title, bot_id: "researcher", prompt: `Research ${title}` })), context));
  for (let i = 0; i < 400 && searches < 2; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(searches, 2);
  const stoppedAt = performance.now();
  stopRun(entry.run.id);
  const results = await work;
  assert.ok(performance.now() - stoppedAt < 5000, 'Parent Stop must settle its workers promptly, independently of HTTP fixture teardown');
  assert.equal(searches, 2); assert.ok(results.every(result => result.status === "stopped"));
  assert.ok(delegatedRuns(entry.run.id).every(run => run.status === "stopped"));
  const attempts = delegatedRuns(entry.run.id).flatMap(run => listMessages(run.conversation_id).filter(row => row.name === "x_search"));
  assert.equal(attempts.length, 2); assert.ok(attempts.every(row => row.state === "stopped"));
});
