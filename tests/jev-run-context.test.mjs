import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, jevAnswers, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun, getJudgment, getRun, runContextBlocks, setSetting } from "../lib/storage/db.ts";
import { getBot } from "../lib/team/bots.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { codingStore, codingTask, pinCodingConfig, prepareCodingConfig } from "../lib/team/codingOrchestrationState.ts";
import { beginJevRequest, finishJevRequest, jevUsageForRun } from "../lib/review/jevUsage.ts";
import { jevRunInstruction, jevRunState } from "../lib/review/jevRunContext.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

async function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider((body, response) => body.questions
    ? response.end(JSON.stringify(jevAnswers(body)))
    : reply(response, { content: "A numeric comparison sorts by number value." }));
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", LLM_CONTEXT_TOKENS: "65536" });
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "isolated-jev-context-secret", TYPESAFE_BASE_URL: provider.url });
  setSetting("bot_profiles", JSON.stringify([getBot(), { ...getBot("coder"), endpoint: "test", model: "test-model" }]));
  const conversation = createConversation("Jev reporting");
  addMessage(conversation.id, "assistant", "Earlier run: Jev is not configured.");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); });
  addMessage(conversation.id, "user", "Explain numeric sorting and accurately state the review status.", { runId: entry.run.id });
  return { temp, provider, conversation, entry };
}

test("Jev run facts distinguish a missing key, disabled review, and configured but not yet reviewed", async () => {
  const { entry } = await setup(), runId = entry.run.id;
  assert.deepEqual(jevRunState(runId), { configured: true, enabled: true, routingEnabled: true, assistanceEnabled: true,
    finalAnswerReview: { status: "not_yet_reviewed", reason: "answer_not_submitted" } });
  process.env.TYPESAFE_API_KEY = "   ";
  assert.deepEqual(jevRunState(runId).finalAnswerReview, { status: "unavailable", reason: "api_key_missing" });
  process.env.TYPESAFE_API_KEY = "isolated-jev-context-secret";
  setSetting("harness.settings", JSON.stringify({ typeSafeEnabled: true, jevAnswerReview: false }));
  const reviewOff = jevRunState(runId);
  assert.deepEqual(reviewOff.finalAnswerReview, { status: "disabled", reason: "final_review_switch_off" });
  assert.equal(reviewOff.routingEnabled, true); assert.equal(reviewOff.assistanceEnabled, true); assert.equal(reviewOff.configured, true);
  setSetting("harness.settings", JSON.stringify({ typeSafeEnabled: false }));
  assert.deepEqual(jevRunState(runId).finalAnswerReview, { status: "disabled", reason: "jev_switch_off" });
  assert.equal(jevRunInstruction(), "");
  assert.ok(!jevRunInstruction(runId).includes(process.env.TYPESAFE_API_KEY), "Only credential availability enters model context");
});

test("coding parent and worker stay Not applicable after successful auxiliary Jev calls, and the parent model receives that fact", async () => {
  const { temp, provider, conversation, entry } = await setup(), runId = entry.run.id;
  pinCodingConfig(runId, prepareCodingConfig({ orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1, autoRouting: false }));
  const usage = beginJevRequest({ purpose: "start_task_route", model: "fixture", runId, conversationId: conversation.id });
  finishJevRequest(usage, { durationMs: 1, inputTokens: 10, outputTokens: 2 });
  assert.equal(jevUsageForRun(runId).succeeded, 1);
  const expected = { status: "not_applicable", reason: "coding_orchestration" };
  assert.deepEqual(jevRunState(runId).finalAnswerReview, expected);
  assert.equal(getJudgment(runId), null);
  const childConversation = createConversation("Coding child", "coder");
  const child = beginRun(childConversation.id, temp.path, "test", "test-model", undefined, { parentRunId: runId, botId: "coder" });
  cleanups.push(() => { finishRun(child.run.id, "stopped"); child.dispose(); });
  codingStore().prepare("INSERT INTO coding_workers VALUES (?,?,?,?)").run(child.run.id, codingTask(runId).taskId, runId, 1);
  assert.deepEqual(jevRunState(child.run.id).finalAnswerReview, expected);
  finishRun(child.run.id, "stopped");
  await executeRun(entry, () => {}, { maxRounds: 1 });
  const body = provider.requests.find(request => request.stream), block = runContextBlocks(conversation.id).get(runId);
  assert.ok(body, "The real model request was captured");
  assert.ok(body.messages.some(message => typeof message.content === "string" && message.content.includes(block)), "Current run facts are actually sent to the model");
  assert.match(block, /"configured":true/);
  assert.match(block, /"status":"not_applicable","reason":"coding_orchestration"/);
  assert.match(block, /Coding final review is Not applicable; orchestrator\/tests still determine success/);
  assert.match(block, /Auxiliary calls are not final review/);
  assert.ok(!JSON.stringify(body).includes(process.env.TYPESAFE_API_KEY));
  assert.equal(getJudgment(runId), null, "Status guidance does not enable an inapplicable final review");
});

test("ordinary model requests receive pending review facts before the app obtains a real final judgment", async () => {
  const { provider, conversation, entry } = await setup();
  const { run } = await executeRun(entry);
  assert.equal(run.status, "completed", run.error);
  const block = runContextBlocks(conversation.id).get(run.id);
  assert.match(block, /"status":"not_yet_reviewed","reason":"answer_not_submitted"/);
  assert.match(block, /Pending review is not a pass/);
  assert.ok(provider.requests.filter(request => request.stream).every(request => request.messages.some(message => typeof message.content === "string" && message.content.includes(block))));
  assert.ok(provider.requests.some(request => request.questions?.addresses_request));
  assert.ok(getJudgment(run.id), "The actual final review is still performed after the answer");
});
