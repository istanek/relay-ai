// The optional learning step and Jev's decision model on one GPU (the owner's trial of 2026-12-20): a teammate on a
// chat model on this computer ended its run in the middle of a team task, its learning step read on that model while
// the task went on, and the decision model beside it lost the review of the task's answer. Both models are stand-ins
// here: a chat provider and a decision server on 127.0.0.1 that write what they are asked into one list of events.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider, fakeProvider, jevAnswers } from "./helpers.mjs";
import { closeDb, createConversation, addMessage, finishRun, setSetting } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { runMemoryActivity } from "../lib/memory/memoryRecall.ts";
import { prepareRunLearning } from "../lib/memory/learning.ts";
import { startRunLearning, settleRunLearning, cancelRunLearning, pendingRunLearning } from "../lib/memory/runLearning.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { reviewAnswer } from "../lib/review/typesafe.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  cancelRunLearning(); await settleRunLearning(); closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
const later = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * A profile whose chat model and decision model are both on this computer. `events` is what the two were asked and
 * answered, in order. A lesson takes the chat model 120 ms; `learning` counts the lessons it reads at one moment.
 */
async function setup({ jev = "local" } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const root = join(temp.path, "workspace"); mkdirSync(root);
  const events = [], learning = { now: 0, most: 0 };
  const chat = await fakeProvider(async (body, response) => {
    const evidence = JSON.parse(body.messages.at(-1).content).evidence[0];
    events.push(`lesson asked: ${evidence.excerpt}`);
    learning.most = Math.max(learning.most, ++learning.now);
    await later(120);
    learning.now--;
    events.push(`lesson answered: ${evidence.excerpt}`);
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ lessons: [{ kind: "correction", topic: "controls",
      note: `In this project, ${evidence.excerpt.replace(/^Remember: /, "")}`, sourceId: evidence.id, quote: evidence.excerpt.replace(/^Remember: /, "") }] }) } }] }));
  });
  cleanups.push(() => chat.close());
  const decision = createServer(async (request, response) => {
    let text = ""; request.setEncoding("utf8");
    for await (const chunk of request) text += chunk;
    events.push("review asked");
    await later(60);
    events.push("review answered");
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ...jevAnswers(JSON.parse(text), {}, "nemotron-decision-8b"), usage: { input_tokens: 900, output_tokens: 0 } }));
  });
  await new Promise(resolve => decision.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise(resolve => { decision.close(resolve); decision.closeAllConnections(); }));
  useProvider(chat.url, { SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: root, AGENT_AUTO_LEARN: "true",
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "" });
  process.env.TYPESAFE_ENABLED = "true";
  setSetting("harness.settings", JSON.stringify({ typeSafeEnabled: true, jevService: jev, jevLocalUrl: `http://127.0.0.1:${decision.address().port}/v1` }));
  return { root, events, learning };
}

/** A run of `botId`, delegated by `parentRunId` when given, whose user said something worth a lesson. */
function run(root, botId, said, parentRunId) {
  const conversation = createConversation("Team task", botId);
  const entry = beginRun(conversation.id, root, "test", "test", undefined, { botId, parentRunId });
  addMessage(conversation.id, "user", said, { runId: entry.run.id });
  return { conversation, run: entry.run, entry };
}
/** What the end of a run does (executeRun): the run is over, and its learning step is started with what it captured. */
function end(root, work, botId) {
  finishRun(work.run.id, "completed"); work.entry.dispose();
  const plan = prepareRunLearning(work.conversation.id, work.run.id, root, resolveEndpoint("test"), "test", botId);
  assert.ok("evidence" in plan, "the run has something to learn from");
  startRunLearning([plan]);
}
const learned = work => runMemoryActivity(work.run.id)[0].learning.status;

test("a review asked right after a delegated run is not behind that run's learning step", async () => {
  const { root, events, learning } = await setup();
  const owner = run(root, "spark", "Ask the team to check the controls and report."), first = run(root, "coder", "Remember: prefer high-contrast controls.", owner.run.id);
  end(root, first, "coder");
  // The teammate's run is over and the task goes on: its owner reads the result and writes the answer.
  await later(40);
  assert.deepEqual(events, [], "the chat model on this computer has not been asked for the lesson");
  assert.equal(learned(first), "pending");
  assert.equal(pendingRunLearning(first.run.id), 1);
  const second = run(root, "coder", "Remember: prefer labelled icon buttons.", owner.run.id);
  end(root, second, "coder");
  addMessage(owner.conversation.id, "assistant", "The controls were checked.", { runId: owner.run.id });
  const review = await reviewAnswer(owner.conversation.id, owner.run.id, "The controls were checked.");
  assert.equal(review.model, "nemotron-decision-8b", review.detail);
  assert.deepEqual(events, ["review asked", "review answered"], "the decision model had the GPU to itself");
  // The task ends. Its owner has nothing to learn from here, and executeRun says so with an empty list.
  finishRun(owner.run.id, "completed"); owner.entry.dispose();
  startRunLearning([]);
  await settleRunLearning();
  assert.deepEqual(events.slice(2), ["lesson asked: Remember: prefer high-contrast controls.", "lesson answered: Remember: prefer high-contrast controls.",
    "lesson asked: Remember: prefer labelled icon buttons.", "lesson answered: Remember: prefer labelled icon buttons."],
    "then the lessons, in the order their runs ended");
  assert.equal(learning.most, 1, "one at a time: two lessons at once would share the GPU and each other's 45 s");
  assert.deepEqual([learned(first), learned(second)], ["saved", "saved"]);
});

test("a learning step that is cancelled while it waits does not hold the ones after it", async () => {
  const { root, events } = await setup();
  const owner = run(root, "spark", "Ask the team to check the controls and report.");
  const first = run(root, "coder", "Remember: prefer high-contrast controls.", owner.run.id), second = run(root, "coder", "Remember: prefer labelled icon buttons.", owner.run.id);
  end(root, first, "coder"); end(root, second, "coder");
  cancelRunLearning({ runId: first.run.id });
  await settleRunLearning(first.run.id);
  assert.equal(learned(first), "cancelled");
  await later(40);
  assert.deepEqual(events, [], "cancelled before the chat model was asked, and the other step still waits for the task");
  assert.equal(pendingRunLearning(second.run.id), 1);
  finishRun(owner.run.id, "completed"); owner.entry.dispose();
  startRunLearning([]);
  await settleRunLearning();
  assert.deepEqual(events, ["lesson asked: Remember: prefer labelled icon buttons.", "lesson answered: Remember: prefer labelled icon buttons."]);
  assert.equal(learned(second), "saved");
});

test("an end of the task that does not pass startRunLearning is seen within two seconds", async () => {
  const { root, events } = await setup();
  const owner = run(root, "spark", "Ask the team to check the controls and report."), first = run(root, "coder", "Remember: prefer high-contrast controls.", owner.run.id);
  end(root, first, "coder");
  await later(40);
  assert.deepEqual(events, [], "the step waits for its task");
  finishRun(owner.run.id, "completed"); owner.entry.dispose();
  const started = Date.now();
  await settleRunLearning();
  assert.equal(learned(first), "saved");
  assert.equal(events.length, 2);
  assert.ok(Date.now() - started < 3500, `${Date.now() - started} ms`);
});

test("with Jev answered by TypeSafe the learning step starts at once, as it did", async () => {
  const { root, events } = await setup({ jev: "typesafe" });
  const owner = run(root, "spark", "Ask the team to check the controls and report."), first = run(root, "coder", "Remember: prefer high-contrast controls.", owner.run.id);
  end(root, first, "coder");
  await settleRunLearning(first.run.id);
  assert.deepEqual(events, ["lesson asked: Remember: prefer high-contrast controls.", "lesson answered: Remember: prefer high-contrast controls."]);
  assert.equal(learned(first), "saved");
  finishRun(owner.run.id, "completed"); owner.entry.dispose();
});
