// The thinking limit the app enforces itself (enforcedThinkingLimit, lib/models/reasoning.ts): Low and Medium on a server
// that cannot cap thinking per request. Owner decision 2026-12-06, after an owner on such a server thought 16,384 tokens,
// 386 s, about whom to give five small tasks: until then thinking there was either off or bounded only by the response limit.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { OUTPUT_RECOVERY_HINT, THINKING_LIMIT_HINT } from "../lib/agent/outputBudget.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { clearModelContextCache } from "../lib/models/modelContext.ts";
import { THINKING_BUDGET, THINKING_CHARS_PER_TOKEN, enforcedThinkingLimit } from "../lib/models/reasoning.ts";
import { connectionReasoningOptions, enforcedNote, reasoningOutcome } from "../lib/models/reasoningMenu.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals; clearModelContextCache();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

test("Low and Medium carry a limit only where the server cannot cap thinking itself and thinking is on", () => {
  const llama = { legacyEnable: true, family: "llama", model: "glm" };
  assert.equal(enforcedThinkingLimit({ ...llama, choice: "low" }), THINKING_BUDGET.low);
  assert.equal(enforcedThinkingLimit({ ...llama, choice: "medium" }), THINKING_BUDGET.medium);
  assert.deepEqual([THINKING_BUDGET.low, THINKING_BUDGET.medium, THINKING_CHARS_PER_TOKEN], [1024, 2048, 4]);
  // Every other choice thinks as before: the model's own depth, or not at all.
  for (const choice of [undefined, "auto", "on", "off", "high", "max"]) assert.equal(enforcedThinkingLimit({ ...llama, choice }), undefined, String(choice));
  // A choice of Medium holds whatever the old thinking switch says; Auto under that switch is Off.
  assert.equal(enforcedThinkingLimit({ ...llama, legacyEnable: false, choice: "medium" }), THINKING_BUDGET.medium);
  // A server that caps thinking itself is sent the budget, and the model answers from its thought: no second limit.
  assert.equal(enforcedThinkingLimit({ ...llama, choice: "medium", budget: true }), undefined);
  // Recovery and closing answers run under a floor, where thinking is off already.
  for (const floor of ["low", "off"]) assert.equal(enforcedThinkingLimit({ ...llama, choice: "medium", floor }), undefined, floor);
  assert.equal(enforcedThinkingLimit({ ...llama, choice: "medium", template: { thinks: false } }), undefined, "a model that does not think");
  // Servers with levels of their own take the level, as before.
  for (const family of ["ollama", "ollama-native", "xai", "openai", "hosted", "anthropic"]) {
    assert.equal(enforcedThinkingLimit({ ...llama, family, choice: "medium" }), undefined, family);
  }
});

test("Settings and the model menu say what Low and Medium do on such a server", () => {
  assert.deepEqual(reasoningOutcome({ choice: "medium", legacyEnable: true, family: "llama", model: "glm" }),
    { marker: "medium reasoning", note: "The app ends a request whose thinking passes 2,048 tokens and asks again without thinking." });
  assert.equal(enforcedNote(1024), "The app ends a request whose thinking passes 1,024 tokens and asks again without thinking.");
  assert.equal(reasoningOutcome({ choice: "high", legacyEnable: true, family: "llama", model: "glm" }).note, "", "High has no limit and no note about one");
  const own = connectionReasoningOptions({ type: "openai", localServer: false }).note;
  assert.ok(own.includes("On a server of your own that cannot cap thinking itself, Low and Medium end a request whose thinking passes 1,024 or 2,048 tokens and ask again without thinking. "), own);
  assert.ok(!connectionReasoningOptions({ type: "ollama", localServer: false }).note.includes("ask again without thinking"));
});

const CHUNK = "Weighing whom to give which of the five small tasks, once more from the start. ".repeat(5), CHUNKS = 60;
/** A profile whose model thinks CHUNKS chunks before its first answer unless the client leaves, then answers plainly. */
async function fixture(env = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const seen = { written: 0, left: false, thinking: [] };
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Fixture" } }] }));
    seen.thinking.push(body.chat_template_kwargs?.enable_thinking);
    if (seen.thinking.length > 1) return reply(response, { content: "Scout takes the first three, Forge the other two." });
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.on("close", () => { if (!response.writableEnded) seen.left = true; });
    const write = () => {
      if (seen.left || response.destroyed) return;
      if (seen.written === CHUNKS) {
        response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Thought it through: Scout takes all five." } }] })}\r\n\r\n`);
        return response.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\r\n\r\ndata: [DONE]`);
      }
      seen.written++;
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: CHUNK } }] })}\r\n\r\n`);
      setTimeout(write, 4);
    };
    write();
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", ...env });
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  const conversation = createConversation("Thinking limit fixture", "spark");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", "Who should take which of the five tasks?", { runId: entry.run.id });
  const outcome = await executeRun(entry);
  return { outcome, seen, provider, rows: listMessages(conversation.id).filter(row => row.run_id === entry.run.id) };
}

test("with Medium the request ends when the thinking passes 2,048 tokens, and the run asks again without thinking", async () => {
  const { outcome, seen, provider, rows } = await fixture({ LLM_TEST_REASONING: "medium" });
  assert.equal(outcome.run.status, "completed", outcome.run.error);
  assert.equal(outcome.answer, "Scout takes the first three, Forge the other two.");
  // The first request thought; the app left it soon after the limit, long before the model would have finished.
  assert.equal(seen.left, true, "the server saw the client leave");
  const limitChunks = Math.ceil(THINKING_BUDGET.medium * THINKING_CHARS_PER_TOKEN / CHUNK.length);
  assert.ok(seen.written > limitChunks - 1 && seen.written < CHUNKS, `stopped near chunk ${limitChunks} of ${CHUNKS}: ${seen.written}`);
  // The second request asks without thinking, and tells the model what happened.
  assert.deepEqual(seen.thinking, [true, false]);
  const recovery = rows.find(row => row.role === "tool" && row.name === "recover_output");
  assert.ok(recovery, "the recovery is recorded in the chat");
  const told = JSON.parse(recovery.content);
  assert.equal(told.detail, "The model thought past its 2,048-token thinking limit, so the request was ended there. "
    + "Asking again without thinking; nothing was executed and the response limit is unchanged.");
  assert.equal(told.instruction, THINKING_LIMIT_HINT); assert.notEqual(THINKING_LIMIT_HINT, OUTPUT_RECOVERY_HINT);
  assert.equal(told.noActionExecuted, true);
  const second = provider.requests.filter(body => body.stream).at(-1);
  assert.ok(second.messages.some(message => message.role === "tool" && message.name === "recover_output" && String(message.content).includes(THINKING_LIMIT_HINT)));
});

test("with Low the limit is 1,024 tokens", async () => {
  const { outcome, seen } = await fixture({ LLM_TEST_REASONING: "low" });
  assert.equal(outcome.run.status, "completed", outcome.run.error);
  const limitChunks = Math.ceil(THINKING_BUDGET.low * THINKING_CHARS_PER_TOKEN / CHUNK.length);
  assert.ok(seen.left && seen.written > limitChunks - 1 && seen.written < Math.ceil(THINKING_BUDGET.medium * THINKING_CHARS_PER_TOKEN / CHUNK.length),
    `stopped near chunk ${limitChunks}, before Medium's: ${seen.written}`);
  assert.deepEqual(seen.thinking, [true, false]);
});

for (const [name, env] of [["Auto", {}], ["High", { LLM_TEST_REASONING: "high" }]]) {
  test(`with ${name} the model thinks as long as it wants, as before`, async () => {
    const { outcome, seen, rows } = await fixture(env);
    assert.equal(outcome.run.status, "completed", outcome.run.error);
    assert.equal(outcome.answer, "Thought it through: Scout takes all five.");
    assert.equal(seen.written, CHUNKS); assert.equal(seen.left, false);
    assert.deepEqual(seen.thinking, [true], "one request, never asked again");
    assert.equal(rows.some(row => row.name === "recover_output"), false);
  });
}
