import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIRST_REQUEST, FOLLOWUP_REQUEST, FOLLOWUP_STEPS, NOTES, STEER_MESSAGE, firstRunSteps, isCompactedMemory, scriptedProvider, statedLimit, text } from "./prefixReplayKit.mjs";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, getAgentState, getObservation, listMessages, listRuns } from "../lib/storage/db.ts";
import { archiveIfLarge, withHandle } from "../lib/prompt/observations.ts";
import { estimateTokens, prepareMessages, requestWindow, requiredInputReserve } from "../lib/prompt/assembly.ts";
import { tokenCounter } from "../lib/prompt/contextPolicy.ts";
import { COMPACTION } from "../lib/harness/tokenBudget.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { activeRun } from "../lib/agent/runs.ts";
import { queueMessage } from "../lib/agent/steering.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { sseData } from "../lib/platform/sse.ts";
import { POST as chat } from "../app/api/chat/route.ts";

/**
 * Compaction with hysteresis (speed plan step 5, lib/harness/tokenBudget.ts): the history is rendered from stored state and
 * rewritten only by a compaction step when a request passes 85% of the budget; the step packs, then omits, down to 55%,
 * and the requests after it only append. The scripted two-run coding conversation of the replay kit goes through the
 * real chat route; a reducer model is configured, so any auxiliary summary shows up as a request to it.
 */
const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkSteering;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

const REDUCER = { REDUCER_ENDPOINT: "test", REDUCER_MODEL: "reducer-fixture" };
const logLines = (directory) => {
  const file = join(directory, "spark-chat.log");
  return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
};

/** Identity lines that keep the 16k fixture as tight as an agent with a full SOUL/USER and memory: some steps have no
 * room for a summary. The head grew lighter when the counter stopped charging JSON escaping, so the fixture adds it. */
const PRESSURE_LINES = 45;
async function scripted({ ctx, llama = true, pressureHead = false }) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const workspace = join(temp.path, "workspace"), logs = join(temp.path, "logs");
  mkdirSync(workspace, { recursive: true }); writeFileSync(join(workspace, "notes.txt"), NOTES);
  let conversationId = "";
  const provider = await scriptedProvider({ llama, ctx, runs: [firstRunSteps({ steer: () => queueMessage(conversationId, activeRun(conversationId).id, STEER_MESSAGE) }), FOLLOWUP_STEPS] });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { X_SEARCH_ENDPOINT: "test", LLM_CONTEXT_TOKENS: String(ctx), LLM_MAX_TOKENS: "16384", LLM_MAX_ROUNDS: "0", AGENT_MAX_RUN_SECONDS: "7200",
    AGENT_WORKSPACE: workspace, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: logs, SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  Object.assign(process.env, REDUCER); // after useProvider, which clears the reducer
  if (pressureHead) {
    // A deliberately tight regime: other window fixtures remain unpadded; this one must include steps with too
    // little room to ask for a memory summary.
    const bot = getBot();
    saveBot({ ...bot, instructions: bot.instructions + "\nFixture mandatory context: retain the current task and verify its result.".repeat(24) });
    mkdirSync(join(temp.path, "agent"), { recursive: true });
    writeFileSync(join(temp.path, "agent", "SOUL.md"), "# Spark\n\n" + "Fixture identity: answer briefly, cite the files you read and check results before reporting.\n".repeat(PRESSURE_LINES));
  }
  conversationId = createConversation("Compaction").id;
  for (const content of [FIRST_REQUEST, FOLLOWUP_REQUEST]) {
    const response = await chat(new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ conversationId, endpoint: "test", model: "test-model", message: { content } }) }));
    for await (const _ of sseData(response.body)) { /* wait for the durable run */ }
    provider.nextRun();
  }
  const lines = logLines(logs);
  return { captured: provider.captured, reducerCalls: provider.requests.filter(body => body.model === REDUCER.REDUCER_MODEL).length, conversationId, workspace,
    statuses: listRuns(conversationId).map(run => run.status), errors: listRuns(conversationId).map(run => run.error), steps: lines.filter(line => line.event === "context.compacted") };
}

/** The first read_file result sent whole (the 20 KB notes.txt) and the request it first appears in. */
function largeRead(captured) {
  for (const [at, entry] of captured.entries()) {
    const message = entry.body.messages.find(item => item.role === "tool" && item.name === "read_file" && Buffer.byteLength(text(item.content)) > 10240);
    if (message) return { at, message };
  }
  return { at: -1 };
}
const resultOf = (entry, id) => entry.body.messages.find(item => item.tool_call_id === id)?.content;

/** Requests with tools (no closing answer here) keep the head and extend the previous request, except at `steps`. */
function assertAppendOnly(captured, steps) {
  const requests = captured.filter(entry => entry.body.tools?.length);
  requests.forEach((entry, k) => {
    assert.equal(entry.body.messages[0].content, requests[0].body.messages[0].content, `${entry.run}.${entry.round}: the head never changes`);
    if (k === 0 || steps.has(entry)) return;
    const before = requests[k - 1].body.messages.slice(1), now = entry.body.messages.slice(1);
    assert.deepEqual(now.slice(0, before.length), before, `${entry.run}.${entry.round} (${entry.step}) extends the previous request`);
  });
}

test("at 256k the 20 KB read_file stays whole for both runs: no compaction step, no packed view, no reducer request", async () => {
  const run = await scripted({ ctx: 262144 });
  assert.deepEqual(run.statuses, ["completed", "completed"], JSON.stringify(run.errors));
  const { at, message } = largeRead(run.captured);
  assert.ok(at >= 0 && at < 3, "the file is read in the first rounds");
  for (const entry of run.captured.slice(at)) assert.equal(resultOf(entry, message.tool_call_id), message.content, `${entry.run}.${entry.round} (${entry.step}) sends the file whole`);
  assert.equal(run.steps.length, 0);
  assert.equal(run.reducerCalls, 0);
  assert.ok(run.captured.every(entry => !JSON.stringify(entry.body.messages).includes("[observation obs_") && !entry.body.messages.some(isCompactedMemory)),
    "nothing is packed, so the model never needs obs_recall");
  assertAppendOnly(run.captured, new Set());
});

test("at 24k one compaction step packs the read_file with its one summary; the view stays the same bytes and obs_recall pages recover it", async () => {
  // At 32k the two scripted runs now fit without a step: the counter no longer charges JSON escaping and the
  // coordinator reserves 4k for its answer, not 8k. 24k is a window where they need exactly one.
  const run = await scripted({ ctx: 24576 });
  assert.deepEqual(run.statuses, ["completed", "completed"], JSON.stringify(run.errors));
  for (const entry of run.captured) assert.ok(statedLimit(entry.body.messages) <= entry.body.max_tokens, `${entry.run}.${entry.round}: the stated limit fits max_tokens`);
  assert.equal(run.steps.length, 1, "one step for both runs");
  const [step] = run.steps;
  assert.ok(step.beforeTokens > COMPACTION.trigger * step.budget, "the step starts above 85% of the budget");
  assert.ok(step.afterTokens <= COMPACTION.target * step.budget, "and ends at or below 55%");
  // The log line carries numbers and ids only.
  for (const [key, value] of Object.entries(step)) {
    if (["ts", "level", "event"].includes(key)) continue;
    if (key === "runId") assert.match(value, /^[a-z0-9]+$/); else assert.equal(typeof value, "number", key);
  }
  assert.equal(step.reduced, 1); assert.equal(run.reducerCalls, 1, "the reducer summarizes only what the step packs, in the step");
  const { at, message } = largeRead(run.captured);
  const packedAt = run.captured.findIndex(entry => (resultOf(entry, message.tool_call_id) ?? message.content) !== message.content);
  assert.equal(step.request, packedAt + 1, "the step is the request the view first appears in");
  assert.ok(packedAt > at + 1, "the file was sent whole for several rounds before the step");
  const view = resultOf(run.captured[packedAt], message.tool_call_id);
  assert.match(view, /^\[observation obs_/); assert.match(view, /Model-generated evidence summary/);
  for (const entry of run.captured.slice(packedAt)) assert.equal(resultOf(entry, message.tool_call_id), view, `${entry.run}.${entry.round}: the packed view is byte-stable`);
  // Full re-processing happens only at the step: every other request extends the one before it, across both runs.
  assertAppendOnly(run.captured, new Set([run.captured[packedAt]]));
  const handle = view.match(/obs_[A-Za-z0-9_]+/)[0];
  let recovered = "", pages = 1;
  for (let page = 1; page <= pages; page++) {
    const outcome = await executeTool("obs_recall", { handle, page }, { conversationId: run.conversationId, workspace: run.workspace });
    pages = outcome.result.pages; recovered += outcome.result.text;
  }
  assert.equal(recovered, message.content); assert.equal(getObservation(handle).packed_at, step.request);
});

for (const llama of [true, false]) test(`14k ${llama ? "llama.cpp" : "cloud"}: the scripted runs complete; steps never change the head, keep the latest request and pair every call with its result`, async () => {
  // 14k with a padded identity is now as tight as 16k was before the counter stopped charging JSON escaping: some
  // steps have no room left for a summary.
  const run = await scripted({ ctx: 14336, llama, pressureHead: true });
  assert.deepEqual(run.statuses, ["completed", "completed"], JSON.stringify(run.errors));
  assert.ok(run.steps.length >= 2, "a 14k window compacts");
  for (const step of run.steps) for (const [key, value] of Object.entries(step)) {
    if (!["ts", "level", "event", "runId"].includes(key)) assert.equal(typeof value, "number", `context.compacted ${key} is a number`);
  }
  const withTools = run.captured.filter(entry => entry.body.tools?.length);
  let latest = FIRST_REQUEST;
  for (const entry of run.captured) {
    const messages = entry.body.messages, users = messages.filter(item => item.role === "user" && typeof item.content === "string");
    assert.ok(statedLimit(messages) <= entry.body.max_tokens);
    if (users.some(item => item.content === STEER_MESSAGE)) latest = STEER_MESSAGE;
    if (entry.run === 2) latest = FOLLOWUP_REQUEST;
    assert.ok(users.some(item => item.content === latest), `${entry.run}.${entry.round}: the latest request is sent`);
    messages.forEach((message, index) => {
      for (const [offset, call] of (message.tool_calls ?? []).entries()) assert.equal(messages[index + offset + 1]?.tool_call_id, call.id, "a call is followed by its result");
      if (index > 1) assert.ok(!isCompactedMemory(message), "the compacted memory is only ever the first history message");
    });
  }
  assert.ok(withTools.every(entry => entry.body.messages[0].content === withTools[0].body.messages[0].content), "the head never changes");
  // The padded head, tools and indispensable units take most of the 7k budget. Check the hysteresis trigger,
  // not a fixed step count: the absolute temporary-workspace path is in the prompt, and a longer release checkout
  // legitimately pushes an additional request over budget. The controlled test below checks the room left to append.
  for (const [index, step] of run.steps.entries()) {
    assert.ok(step.afterTokens <= step.beforeTokens, `request ${step.request}: a step never leaves a larger prompt (${step.beforeTokens} -> ${step.afterTokens})`);
    const previous = run.steps[index - 1];
    const tight = previous && previous.limit === step.limit && previous.budget === step.budget && previous.afterTokens > COMPACTION.target * step.budget;
    const trigger = (tight ? 1 : COMPACTION.trigger) * step.budget;
    assert.ok(step.beforeTokens > trigger, `request ${step.request}: ${step.beforeTokens} tokens must cross the ${trigger}-token trigger before another step`);
  }
  assert.ok(run.steps.some(step => step.omittedMessages > 0 && step.memoryChars === 0 && step.reduced === 0), "fixture exercises omission with no room for a summary");
  assert.ok(run.reducerCalls < run.steps.length, `${run.reducerCalls} summaries for ${run.steps.length} steps: a step with too little room for a summary asks for none`);
  // On llama.cpp the closing reminder is part of the head; elsewhere it trails, so only there does a request extend the last.
  if (llama) assertAppendOnly(run.captured, new Set(run.steps.map(step => run.captured[step.request - 1])));
});

/** A small read_file round: its result about `bytes` long, sent whole (no archive). */
function smallRound(conversationId, index, bytes) {
  addMessage(conversationId, "assistant", "", { toolCalls: JSON.stringify([call(`s${index}`, "read_file")]) });
  addMessage(conversationId, "tool", JSON.stringify({ path: `s${index}.log`, text: `Log ${index}: ` + "status ok; ".repeat(Math.ceil(bytes / 11)) }), { toolCallId: `s${index}`, name: "read_file" });
}
/** A request as lib/agent/llm.ts prepares it: max_tokens is what the planned input leaves, at most the run's output ceiling. */
async function prepareAsRun(conversationId, index, cfg, root) {
  const reserve = requiredInputReserve(conversationId, index, { ...cfg, maxTokens: cfg.outputReserve }, root);
  const maxTokens = Math.max(128, Math.min(cfg.outputReserve, cfg.contextTokens - reserve));
  return { maxTokens, prepared: await prepareMessages(conversationId, index, { ...cfg, maxTokens }, root) };
}
/** A 16k window as the agent runs it: a 4,096-token output ceiling, and a head padded to the agent's 4.2k tokens. */
const tightConfig = (padding) => ({ endpoint: resolveEndpoint("test"), model: "fixture", contextTokens: 16384, outputReserve: 4096, temperature: 0, enableThinking: false,
  skipAuxiliaryReduction: true, agentIdentity: "Identity fixture: answer briefly, cite the files you read and check results before reporting.\n".repeat(padding) });

test("at 16k a step that cannot reach its target leaves half of the room below the budget, and the next waits until the budget is full", async () => {
  const root = setup();
  const conversation = createConversation("Tight window");
  addMessage(conversation.id, "user", "Inspect the logs one by one and report anything unusual.");
  const budget = requestWindow(tightConfig(0)).budget.input;
  // Keep a fixed append allowance as the catalog grows. LOW+850 made that
  // allowance shrink with the catalog and tested schema wording rather than
  // hysteresis. The 16k window, output reserve and cadence assertions stay fixed.
  const headTarget = budget - 1536;
  const plain = estimateTokens((await prepareAsRun(conversation.id, 0, tightConfig(0), root)).prepared.messages);
  const line = Buffer.byteLength(tightConfig(1).agentIdentity);
  const cfg = tightConfig(Math.ceil(tokenCounter().bytes(headTarget - plain) / line));
  let { prepared: first } = await prepareAsRun(conversation.id, 0, cfg, root);
  // Whole padding lines can overshoot the intended LOW+850 head enough to
  // consume an append round. Trim only that fixture overshoot, measuring the
  // same production request; leave the runtime budget and cadence checks fixed.
  const excess = estimateTokens(first.messages) - headTarget;
  if (excess > 0) {
    cfg.agentIdentity = cfg.agentIdentity.slice(0, -tokenCounter().bytes(excess));
    ({ prepared: first } = await prepareAsRun(conversation.id, 0, cfg, root));
  }
  // Like the agent's head: above the step's target, so no step reaches it, and below the trigger.
  assert.ok(estimateTokens(first.messages) > COMPACTION.target * budget && estimateTokens(first.messages) < COMPACTION.trigger * budget, `the head and request alone are ${estimateTokens(first.messages)} of ${budget}`);
  const steps = [];
  let previous;
  for (let index = 1; index <= 30; index++) {
    smallRound(conversation.id, index, [450, 600, 300][index % 3]);
    const { prepared } = await prepareAsRun(conversation.id, index, cfg, root), input = estimateTokens(prepared.messages);
    assert.ok(prepared.messages.some(message => message.role === "user" && message.content.startsWith("Inspect the logs")), "the latest request is never dropped");
    assert.equal(prepared.messages.at(-2).tool_call_id, `s${index}`, "the last tool group is never dropped");
    if (prepared.shape.omittedUnits) assert.ok(isCompactedMemory(prepared.messages[1]), `request ${index}: the envelope stays while older units are omitted`);
    const record = getAgentState(conversation.id).compaction;
    if (prepared.shape.compacted) {
      steps.push(index);
      assert.ok(record.afterTokens <= record.beforeTokens, `request ${index}: ${record.beforeTokens} -> ${record.afterTokens}`);
      assert.ok(input <= Math.max(COMPACTION.target * budget, (budget + estimateTokens(prepared.messages.filter(message => !isCompactedMemory(message)))) / 2 + 102),
        `request ${index}: the step ends at ${input}, leaving the rounds after it room below ${budget}`);
    } else {
      assert.ok(input <= budget, `request ${index}: ${input} tokens are over the budget without a step`);
      if (previous) assert.deepEqual(prepared.messages.slice(0, previous.length - 1), previous.slice(0, -1), `request ${index} extends request ${index - 1}`);
    }
    previous = prepared.messages;
  }
  assert.ok(steps.length >= 4, `a 16k window compacts: steps at ${steps.join(", ")}`);
  for (let k = 1; k < steps.length; k++) assert.ok(steps[k] - steps[k - 1] >= 2, `steps at requests ${steps.join(", ")}: never two in a row`);
  assert.ok(steps.length <= 12, `steps at requests ${steps.join(", ")}: not at almost every request (budget ${budget}, head ${estimateTokens(first.messages)})`);
});

test("a step that would not shrink the prompt is not taken while the request fits: it would only rewrite the prompt", async () => {
  const root = setup();
  const conversation = createConversation("Pointless step");
  addMessage(conversation.id, "user", "Check the log.");
  addMessage(conversation.id, "assistant", "Looking."); // the only unit a step could omit: smaller than the envelope it would add
  smallRound(conversation.id, 1, 300);
  const budget = requestWindow(tightConfig(0)).budget.input;
  // Pad the head until the prompt is just past the trigger, below the budget itself.
  const plain = estimateTokens((await prepareAsRun(conversation.id, 1, tightConfig(0), root)).prepared.messages);
  const line = Buffer.byteLength(tightConfig(1).agentIdentity);
  const cfg = tightConfig(Math.ceil(tokenCounter().bytes(Math.floor(COMPACTION.trigger * budget) + 40 - plain) / line));
  const { prepared } = await prepareAsRun(conversation.id, 2, cfg, root), input = estimateTokens(prepared.messages);
  assert.ok(input > COMPACTION.trigger * budget && input <= budget, `${input} of ${budget}`);
  assert.equal(prepared.shape.compacted, false); assert.equal(prepared.shape.omittedUnits, 0);
  assert.ok(prepared.messages.some(message => message.content === "Looking."));
  assert.equal(getAgentState(conversation.id).compaction, null, "nothing was rewritten");
});

function setup(pathPadding = 0) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const root = pathPadding ? join(temp.path, "w".repeat(pathPadding)) : temp.path;
  mkdirSync(root, { recursive: true });
  // With X search configured, so the catalog these window measurements are tuned against is the full one.
  useProvider("http://127.0.0.1:1/v1", { X_SEARCH_ENDPOINT: "test" });
  Object.assign(process.env, { AGENT_WORKSPACE: root, SPARK_AGENT_HOME: join(root, "agent"), SPARK_CHAT_CONFIG_FILE: join(root, "config.env"), SPARK_MCP_SERVERS: "", SPARK_LOG_DIR: join(root, "logs") });
  return root;
}
const call = (id, name) => ({ id, type: "function", function: { name, arguments: JSON.stringify({ path: `${id}.log` }) } });
/** One read_file round: a 12 KiB archived result on odd rounds, a 2 KiB plain one on even rounds. */
function round(conversationId, index) {
  const body = `Log ${index}: ` + `entry ${index} status ok, nothing unusual in this line.\n`.repeat(index % 2 ? 230 : 38);
  const content = JSON.stringify({ path: `c${index}.log`, text: body });
  const archive = archiveIfLarge(conversationId, "read_file", content, index);
  addMessage(conversationId, "assistant", "", { toolCalls: JSON.stringify([call(`c${index}`, "read_file")]) });
  addMessage(conversationId, "tool", withHandle(content, archive.handle), { toolCallId: `c${index}`, name: "read_file" });
}

// Small path differences change rounding at the selection boundary. Optional memory must
// still fit below LOW whenever the retained history and empty memory envelope fit there.
for (const pathPadding of [0, 1, 8, 32]) test(`past 85% of the budget one step packs and omits down to 55%; the requests after it only append until 85% is passed again (path padding ${pathPadding})`, async () => {
  const root = setup(pathPadding);
  const conversation = createConversation("Hysteresis");
  addMessage(conversation.id, "user", "Inspect the logs one by one and report anything unusual.");
  const cfg = { endpoint: resolveEndpoint("test"), model: "fixture", contextTokens: 32768, maxTokens: 4096, outputReserve: 16384, temperature: 0, enableThinking: false, skipAuxiliaryReduction: true };
  const budget = requestWindow(cfg).budget.input;
  let previous, steps = [];
  for (let index = 1; index <= 40; index++) {
    round(conversation.id, index);
    const prepared = await prepareMessages(conversation.id, index, cfg, root), input = estimateTokens(prepared.messages);
    assert.ok(prepared.messages.some(message => message.role === "user" && message.content.startsWith("Inspect the logs")), "the latest request is never dropped");
    assert.equal(prepared.messages.at(-2).tool_call_id, `c${index}`, "the last tool group is never dropped");
    assert.equal(prepared.messages.at(-2).content.startsWith("[observation"), false, "the last tool group is whole");
    if (prepared.shape.compacted) {
      steps.push(index);
      assert.ok(input <= COMPACTION.target * budget, `request ${index}: the step ends at ${input} tokens, over 55% of ${budget}`);
      const record = getAgentState(conversation.id).compaction;
      assert.equal(record.atRequest, index); assert.ok(record.beforeTokens > COMPACTION.trigger * budget); assert.equal(record.afterTokens, input);
    } else {
      assert.ok(input <= COMPACTION.trigger * budget, `request ${index}: ${input} tokens are over 85% without a step`);
      if (previous) assert.deepEqual(prepared.messages.slice(0, previous.length - 1), previous.slice(0, -1), `request ${index} extends request ${index - 1}`);
    }
    previous = prepared.messages;
  }
  assert.ok(steps.length >= 3, `steps at requests ${steps.join(", ")}`);
  for (let k = 1; k < steps.length; k++) assert.ok(steps[k] - steps[k - 1] >= 3, `steps at requests ${steps.join(", ")} come several requests apart`);
  // Packing comes first: the first step only packs; later ones also omit and write the memory as the first history message.
  const state = getAgentState(conversation.id);
  assert.ok(state.omittedIds.length > 0 && state.memory.length > 0);
  assert.ok(isCompactedMemory(previous[1]) && !previous[0].content.includes("conversation_memory"));
  const firstStep = logLines(join(root, "logs")).find(line => line.event === "context.compacted");
  assert.ok(firstStep.packed > 0 && firstStep.omittedUnits === 0, JSON.stringify(firstStep));
  assert.equal(listMessages(conversation.id).length, 81, "compaction never rewrites or drops stored rows");
});

test("a larger window restores history compacted for a smaller one, at a run's first request only", async () => {
  const root = setup();
  const conversation = createConversation("Restore");
  addMessage(conversation.id, "user", "Inspect the logs.");
  for (let index = 1; index <= 12; index++) round(conversation.id, index);
  const cfg = { endpoint: resolveEndpoint("test"), model: "fixture", contextTokens: 16384, maxTokens: 1024, outputReserve: 4096, temperature: 0, enableThinking: false, skipAuxiliaryReduction: true };
  const small = await prepareMessages(conversation.id, 1, cfg, root);
  assert.ok(small.shape.compacted && small.shape.omittedUnits > 0 && isCompactedMemory(small.messages[1]));
  const wide = { ...cfg, contextTokens: 262144, outputReserve: 16384 };
  const kept = await prepareMessages(conversation.id, 2, wide, root);
  assert.deepEqual(kept.messages.slice(0, -1), small.messages.slice(0, -1), "within a run the stored state stays: its prefix is warm");
  assert.equal(kept.shape.compacted, false);
  const same = await prepareMessages(conversation.id, 3, { ...cfg, restoreHistory: true }, root);
  assert.ok(isCompactedMemory(same.messages[1]), "the same window keeps its compaction at a run's first request");
  const restored = await prepareMessages(conversation.id, 4, { ...wide, restoreHistory: true }, root);
  assert.ok(!restored.messages.some(isCompactedMemory));
  assert.equal(restored.shape.compacted, true, "a restore rewrites the prompt like a step");
  assert.equal(restored.shape.omittedUnits, 0); assert.equal(restored.shape.packed, 0);
  assert.equal(restored.messages.filter(message => message.role === "tool").length, 12, "every tool result is whole again");
  const state = getAgentState(conversation.id);
  assert.deepEqual([state.memory, state.omittedIds, state.compaction.limit, state.compaction.omitted], ["", [], 262144, 0]);
  const next = await prepareMessages(conversation.id, 5, { ...wide, restoreHistory: true }, root);
  assert.equal(next.shape.compacted, false, "the restored history stays as it is");
  assert.deepEqual(next.messages, restored.messages);
  assert.ok(logLines(join(root, "logs")).some(line => line.event === "context.restored" && line.limit === 262144));
});

test("a handoff to a smaller window takes one compaction step at the recipient's next request", async () => {
  const root = setup();
  const conversation = createConversation("Handoff window");
  addMessage(conversation.id, "user", "Inspect the logs.");
  for (let index = 1; index <= 10; index++) round(conversation.id, index);
  const wide = { endpoint: resolveEndpoint("test"), model: "fixture", contextTokens: 262144, maxTokens: 16384, outputReserve: 16384, temperature: 0, enableThinking: false, skipAuxiliaryReduction: true };
  const before = await prepareMessages(conversation.id, 1, wide, root);
  assert.equal(before.shape.compacted, false); assert.equal(before.shape.packed, 0);
  // adoptHandoffCapacity (lib/agent/runBudget.ts) gives the recipient its own window and ceiling; the run continues.
  const small = { ...wide, contextTokens: 32768, maxTokens: 8192, outputReserve: 16384 };
  const budget = requestWindow(small).budget.input;
  const after = await prepareMessages(conversation.id, 2, small, root);
  assert.equal(after.shape.compacted, true);
  assert.ok(estimateTokens(after.messages) <= COMPACTION.target * budget);
  assert.equal(after.messages.at(-2).tool_call_id, "c10", "the last tool group stays");
  assert.equal(after.messages[0].content, before.messages[0].content, "the head stays");
  const next = await prepareMessages(conversation.id, 3, small, root);
  assert.equal(next.shape.compacted, false); assert.deepEqual(next.messages, after.messages);
});

// A scheduled task's occurrences share one chat (lib/team/scheduledTasks.ts taskChat). Owner's decision of 2026-11-30:
// each starts from a memory of the earlier ones. The step is the ordinary one, taken for another reason than a full window.
test("a scheduled occurrence's first request sets the chat's earlier runs aside whatever the window; its later requests append", async () => {
  const root = setup();
  const conversation = createConversation("Daily logs");
  addMessage(conversation.id, "user", "Inspect the logs.", { runId: "day-1" });
  for (let index = 1; index <= 4; index++) round(conversation.id, index);
  addMessage(conversation.id, "assistant", "Day one: nothing unusual in four logs.", { runId: "day-1" });
  const prompt = addMessage(conversation.id, "user", "Inspect the logs.", { runId: "day-2" });
  const cfg = { endpoint: resolveEndpoint("test"), model: "fixture", contextTokens: 262144, maxTokens: 4096, outputReserve: 16384, temperature: 0, enableThinking: false, skipAuxiliaryReduction: true,
    runContext: { runId: "day-2", block: "Scheduled run of day two." } };
  const whole = await prepareMessages(conversation.id, 1, { ...cfg, restoreHistory: true }, root);
  assert.equal(whole.shape.compacted, false, "a run that is not an occurrence's start has the whole chat: the window is far from full");
  assert.equal(whole.messages.filter(message => message.role === "tool").length, 4);
  const start = await prepareMessages(conversation.id, 2, { ...cfg, restoreHistory: true, setAside: true }, root);
  assert.ok(start.shape.compacted && isCompactedMemory(start.messages[1]), "the earlier run is behind the memory");
  assert.equal(start.messages.some(message => message.role === "tool" || message.role === "assistant"), false);
  assert.match(start.messages[1].content, /Day one: nothing unusual in four logs\./, "the memory quotes what the earlier run said");
  assert.equal(start.messages.filter(message => message.content === "Inspect the logs.").length, 1, "the occurrence's own request is whole");
  assert.ok(start.messages.some(message => String(message.content).includes("Scheduled run of day two.")));
  const state = getAgentState(conversation.id);
  assert.equal(state.omittedIds.includes(prompt.id), false); assert.equal(state.omittedIds.length, 10, "the first request, four call and result pairs and the answer");
  assert.equal(state.compaction.atRequest, 2);
  const again = await prepareMessages(conversation.id, 3, { ...cfg, restoreHistory: true, setAside: true }, root);
  assert.equal(again.shape.compacted, false, "a first request prepared again finds nothing left to set aside");
  assert.deepEqual(again.messages, start.messages);
  addMessage(conversation.id, "assistant", "", { runId: "day-2", toolCalls: JSON.stringify([call("d2", "read_file")]) });
  addMessage(conversation.id, "tool", JSON.stringify({ path: "d2.log", text: "ok" }), { runId: "day-2", toolCallId: "d2", name: "read_file" });
  const later = await prepareMessages(conversation.id, 4, cfg, root);
  assert.equal(later.shape.compacted, false);
  assert.deepEqual(later.messages.slice(0, start.messages.length - 1), start.messages.slice(0, -1), "the run's next request extends its first");
  assert.equal(listMessages(conversation.id).length, 13, "setting aside never rewrites or drops stored rows");
});
