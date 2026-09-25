import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIRST_REQUEST, FOLLOWUP_REQUEST, FOLLOWUP_STEPS, STEER_MESSAGE, firstRunSteps, installReplayClock, scriptedProvider, text } from "./prefixReplayKit.mjs";
import { tempWorkspace, useProvider } from "./helpers.mjs";

/**
 * Prompt-prefix stability within a run (speed plan, step 2): llama.cpp and
 * cloud prompt caches reuse only the common prefix with the previous request,
 * so every request of a run must repeat the previous one and only add to it.
 * The scripted coding run of the replay kit goes through the real chat route;
 * the fake clock jumps 61 s after every reply, like a slow local model. Tool
 * results stay under 10 KiB, below the ObservationPack threshold.
 */
const clock = installReplayClock(); // before any app module reads the time
const { closeDb, createConversation, addMessage, listRuns, savePlan } = await import("../lib/db.ts");
const { activeRun } = await import("../lib/runs.ts");
const { queueMessage } = await import("../lib/steering.ts");
const { sseData } = await import("../lib/sse.ts");
const { prepareMessages } = await import("../lib/context.ts");
const { resolveEndpoint } = await import("../lib/provider.ts");
const { OUTPUT_RECOVERY_HINT, statedOutputTokens } = await import("../lib/outputBudget.ts");
const { POST: chat } = await import("../app/api/chat/route.ts");

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkSteering;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

const NOTES = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}: the KV cache is reused only up to the first changed token.`).join("\n") + "\n";
const RECOVERY_START = OUTPUT_RECOVERY_HINT.slice(0, 48);

async function scriptedConversation({ llama }) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const workspace = join(temp.path, "workspace");
  mkdirSync(workspace, { recursive: true }); writeFileSync(join(workspace, "notes.txt"), NOTES);
  let conversationId = "";
  clock.reset();
  const provider = await scriptedProvider({ llama, ctx: 262144, afterReply: () => clock.advance(61000),
    runs: [firstRunSteps({ steer: () => queueMessage(conversationId, activeRun(conversationId).id, STEER_MESSAGE) }), FOLLOWUP_STEPS] });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { LLM_CONTEXT_TOKENS: "262144", LLM_MAX_TOKENS: "16384", LLM_MAX_ROUNDS: "0", AGENT_MAX_RUN_SECONDS: "7200",
    AGENT_WORKSPACE: workspace, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: "", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  conversationId = createConversation("Prefix stability").id;
  const send = async (content) => {
    const response = await chat(new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ conversationId, endpoint: "test", model: "test-model", message: { content } }) }));
    for await (const _ of sseData(response.body)) { /* wait for the durable run */ }
  };
  await send(FIRST_REQUEST);
  provider.nextRun();
  await send(FOLLOWUP_REQUEST);
  assert.deepEqual(listRuns(conversationId).map(run => run.status), ["completed", "completed"]);
  return provider.captured;
}

/** The history as sent; on cloud the trailing runtime system messages are a note that may change. */
const history = (body, llama) => {
  const rest = body.messages.slice(1);
  if (llama) return rest;
  let end = rest.length;
  while (end > 0 && rest[end - 1].role === "system") end--;
  return rest.slice(0, end);
};

function assertStableRuns(captured, llama) {
  for (const run of [1, 2]) {
    const requests = captured.filter(entry => entry.run === run && entry.body.tools?.length);
    assert.ok(requests.length >= (run === 1 ? 10 : 2), `run ${run} has its scripted rounds`);
    const head = requests[0].body.messages[0].content;
    requests.forEach((entry, k) => {
      assert.equal(entry.body.messages[0].content, head, `run ${run}, request ${k + 1} (${entry.step}): the first system message changed`);
      if (llama) assert.ok(entry.body.messages.slice(1).every(message => message.role !== "system"), "llama.cpp gets one leading system message");
      if (k === 0) return;
      const before = history(requests[k - 1].body, llama), now = entry.body.messages.slice(1);
      assert.deepEqual(now.slice(0, before.length), before, `run ${run}, request ${k + 1} (${entry.step}) does not start with the previous request`);
    });
  }
  const run1 = captured.filter(entry => entry.run === 1 && entry.body.tools?.length);
  const head = text(run1[0].body.messages[0].content);
  assert.notEqual(run1.at(-1).clock, run1[0].clock, "the fake clock moved during the run");
  assert.match(head, new RegExp(`this run started at ${run1[0].clock} local time`));
  assert.match(head, /"remainingModelRequestsAtRunStart":\d+/);
  assert.doesNotMatch(head, /"remainingModelRequests":/);
  assert.match(head, /X research allowance: 4 passes per run/);
  assert.match(head, /Response budget: 16,384 tokens/);
  // The in-run recovery hint travels in the recover_output result, never as a system message.
  const afterCutoff = run1.find(entry => entry.body.messages.some(message => message.name === "recover_output"));
  assert.ok(afterCutoff, "the scripted cutoff was recovered");
  assert.ok(text(afterCutoff.body.messages.find(message => message.name === "recover_output").content).includes("output token limit"));
  for (const entry of run1) assert.ok(entry.body.messages.filter(message => message.role === "system").every(message => !text(message.content).includes(RECOVERY_START)));
  // Steering still arrives as a user message after the previous round's tool results.
  const steered = run1.find(entry => entry.body.messages.some(message => message.role === "user" && message.content === STEER_MESSAGE));
  const at = steered.body.messages.findIndex(message => message.role === "user" && message.content === STEER_MESSAGE);
  assert.equal(steered.body.messages[at - 1].role, "tool");
}

test("llama.cpp: every request of a run repeats the previous request and only appends", async () => {
  assertStableRuns(await scriptedConversation({ llama: true }), true);
});

test("cloud: every request of a run repeats the previous history; only the trailing note may change", async () => {
  assertStableRuns(await scriptedConversation({ llama: false }), false);
});

test("the head shows the plan from run start; compacted history falls back to the live plan", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: "", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  const conversation = createConversation("Plan snapshot");
  addMessage(conversation.id, "user", "Build the page.");
  const started = [{ step: "Inspect the brief", status: "in_progress" }], live = [{ step: "Inspect the brief", status: "completed" }, { step: "Write the page", status: "in_progress" }];
  savePlan(conversation.id, live);
  const runStartedAt = new Date(2026, 8, 24, 9, 30).getTime();
  const cfg = { endpoint: resolveEndpoint("test"), model: "test-model", enableThinking: false, temperature: 0.3, maxTokens: 1024, contextTokens: 262144, runStartedAt, runSnapshot: { contract: null, plan: started } };
  const frozen = text((await prepareMessages(conversation.id, 1, cfg, temp.path)).messages[0].content);
  assert.ok(frozen.includes(`Plan at the start of this run (later update_plan calls supersede it):\n${JSON.stringify(started)}`));
  assert.ok(!frozen.includes(JSON.stringify(live)));
  assert.match(frozen, /this run started at 09:30 local time/);
  const plain = text((await prepareMessages(conversation.id, 1, { ...cfg, runSnapshot: undefined }, temp.path)).messages[0].content);
  assert.ok(plain.includes(`Current plan (stored task state):\n${JSON.stringify(live)}`));
  // A small window compacts the old turn away; the head then carries the memory and the live plan.
  addMessage(conversation.id, "assistant", "Earlier notes " + "detail ".repeat(9000));
  addMessage(conversation.id, "user", "Now add the footer.");
  const compacted = text((await prepareMessages(conversation.id, 2, { ...cfg, contextTokens: 24576 }, temp.path)).messages[0].content);
  assert.match(compacted, /<conversation_memory>/);
  assert.ok(compacted.includes(`Current plan (stored task state):\n${JSON.stringify(live)}`));
  assert.ok(!compacted.includes("Plan at the start of this run"));
});

test("the stated response budget is the run ceiling or the request limit rounded down to 1 KiB, never above max_tokens", () => {
  assert.equal(statedOutputTokens(16384, 16384), 16384);
  assert.equal(statedOutputTokens(13000, 13000), 13000, "a request that gets the whole ceiling states it exactly");
  assert.equal(statedOutputTokens(16384, 13000), 12288);
  assert.equal(statedOutputTokens(16384, 3848), 3072);
  assert.equal(statedOutputTokens(16384, 2047), 1024);
  assert.equal(statedOutputTokens(16384, 900), 900);
  assert.equal(statedOutputTokens(4096, 5000), 4096);
});
