import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { pendingQuestion } from "../lib/agent/userQuestions.ts";
import { createConversation, closeDb, finishRun } from "../lib/storage/db.ts";
import { harnessSettings } from "../lib/storage/harnessSettings.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { asWorker } from "../lib/team/workerPolicy.ts";
import { GET, POST } from "../app/api/tool-approvals/route.ts";

const args = { question: "Which time frame?", options: ["This week", "This month"] };
const url = "http://localhost/api/tool-approvals";
const post = (prompt, answer, change = {}, origin = "http://localhost") => POST(new Request(url, {
  method: "POST", headers: { "content-type": "application/json", origin },
  body: JSON.stringify({ action: "answerQuestion", id: prompt.id, conversationId: prompt.conversationId, runId: prompt.runId, answer, ...change }),
}));

function setup(t) {
  const temp = tempWorkspace(), env = { ...process.env };
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  const chat = createConversation("Test questions"), entry = beginRun(chat.id, temp.path, "test", "model", 10);
  const context = { conversationId: chat.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal };
  t.after(() => {
    stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose();
    closeDb(); temp.cleanup();
    for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
    Object.assign(process.env, env);
  });
  const read = async () => {
    const response = await GET(new Request(url + "?conversationId=" + chat.id + "&runId=" + entry.run.id));
    const { question, approvals } = await response.json();
    assert.deepEqual(approvals, []);
    return question;
  };
  const wait = async () => {
    for (let i = 0; i < 80; i++) {
      const prompt = await read();
      if (prompt) return prompt;
      await delay(10);
    }
    assert.fail("No pending question.");
  };
  return { context, entry, wait, read };
}

test("a choice pauses the run clock, is scoped to one live question and cannot approve a tool", async t => {
  const { context, entry, wait, read } = setup(t);
  const mode = harnessSettings().approvalMode;
  const task = executeTool("ask_user", args, context);
  const prompt = await wait(), remaining = entry.remainingMs();
  assert.deepEqual(prompt.options, args.options);
  assert.equal(pendingQuestion("another-chat", context.runId), undefined);
  assert.equal((await post(prompt, 1, {}, "https://other.example")).status, 403);
  for (const change of [{ id: "old" }, { runId: "other" }, { conversationId: "another" }, { approved: true }]) {
    assert.equal((await post(prompt, 1, change)).status, 409);
  }
  for (const bad of [-1, 2, 1.5, null, "   ", "x".repeat(2001)]) assert.equal((await post(prompt, bad)).status, 409);
  await delay(40);
  assert.equal(entry.remainingMs(), remaining);
  assert.equal((await post(prompt, 1)).status, 200);
  assert.deepEqual((await task).result, { question: args.question, answer: "This month" });
  assert.equal((await post(prompt, 0)).status, 409);
  assert.equal(await read(), undefined);
  assert.equal(harnessSettings().approvalMode, mode);
  await delay(40);
  assert.ok(entry.remainingMs() < remaining);
  const next = executeTool("ask_user", args, context);
  const other = await wait();
  assert.notEqual(other.id, prompt.id);
  assert.equal((await post(prompt, 1)).status, 409);
  assert.equal((await post(other, "  Last year  ")).status, 200);
  assert.equal((await next).result.answer, "Last year");
});

test("interrupting a question clears the card and ignores late answers", async t => {
  const { context, wait, read } = setup(t);
  const step = new AbortController();
  const task = executeTool("ask_user", args, { ...context, signal: step.signal });
  const prompt = await wait();
  step.abort();
  await assert.rejects(task, { name: "AbortError" });
  assert.equal(await read(), undefined);
  assert.equal((await post(prompt, "Late answer")).status, 409);
});

test("only an interactive owner with planning enabled can ask valid questions", async t => {
  const { context, read } = setup(t);
  const offers = tools => availableTools({ tools, teammates: [], handoffs: false }).some(tool => tool.function.name === "ask_user");
  assert.equal(offers(["update_plan"]), true);
  assert.equal(offers(["list_files"]), false);
  assert.equal(asWorker(() => offers(undefined)), false);
  for (const options of [[], ["A"], ["A", " A "], ["A", "B\nC"], ["A", "B", "C", "D", "E", "F"]]) {
    await assert.rejects(executeTool("ask_user", { ...args, options }, context));
  }
  process.env.AGENT_NOBODY_ANSWERS = "1";
  assert.equal(offers(undefined), false);
  await assert.rejects(executeTool("ask_user", args, context), /No interactive user/);
  assert.equal(await read(), undefined);
});
