import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FIRST_REQUEST, FOLLOWUP_REQUEST, FOLLOWUP_STEPS, STEER_MESSAGE, call, firstRunSteps, installReplayClock, scriptedProvider, text } from "./prefixReplayKit.mjs";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

/**
 * Append-only prompts (speed plan, steps 2 and 4): llama.cpp and cloud prompt
 * caches reuse only the common prefix with the previous request, so every
 * request of a conversation must repeat the previous one and only add to it:
 * the head is the same for both runs, each run's facts are a context block
 * before its request, and changing facts are notes appended to the history.
 * The scripted coding run of the replay kit goes through the real chat route;
 * the fake clock jumps 61 s after every reply, like a slow local model. Tool
 * results stay under 10 KiB, below the ObservationPack threshold.
 */
const clock = installReplayClock(); // before any app module reads the time
const { closeDb, createConversation, addMessage, getRun, listMessages, listRuns, finishRun, runContextBlocks, savePlan } = await import("../lib/db.ts");
const { activeRun, beginRun, stopRun } = await import("../lib/runs.ts");
const { queueMessage } = await import("../lib/steering.ts");
const { sseData } = await import("../lib/sse.ts");
const { prepareMessages } = await import("../lib/context.ts");
const { resolveEndpoint } = await import("../lib/provider.ts");
const { OUTPUT_RECOVERY_HINT, notedOutputLimit, statedOutputTokens } = await import("../lib/outputBudget.ts");
const { NOTE_LABEL, RUN_CONTEXT_LABEL, runContextBlock } = await import("../lib/runContext.ts");
const { forgetAgentMemory, listAgentMemories, putAgentMemory } = await import("../lib/agentMemory.ts");
const { getBot, saveBot } = await import("../lib/bots.ts");
const { delegateTasks } = await import("../lib/delegation.ts");
const { WORKER_INSTRUCTION } = await import("../lib/workerPolicy.ts");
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
const isBlock = message => message.role === "user" && text(message.content).startsWith(RUN_CONTEXT_LABEL);
const isNote = message => message.role === "user" && text(message.content).startsWith(NOTE_LABEL);
const MEMORY_PART = /\n\nMemory notes changed since the snapshot[^\n]*\n[^\n]*/;

async function send(conversationId, content) {
  const response = await chat(new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ conversationId, endpoint: "test", model: "test-model", message: { content } }) }));
  for await (const _ of sseData(response.body)) { /* wait for the durable run */ }
}

async function scriptedConversation({ llama, env = {}, runs, between }) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const workspace = join(temp.path, "workspace");
  mkdirSync(workspace, { recursive: true }); writeFileSync(join(workspace, "notes.txt"), NOTES);
  let conversationId = "";
  clock.reset();
  const provider = await scriptedProvider({ llama, ctx: 262144, afterReply: () => clock.advance(61000),
    runs: runs ?? [firstRunSteps({ steer: () => queueMessage(conversationId, activeRun(conversationId).id, STEER_MESSAGE) }), FOLLOWUP_STEPS] });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { LLM_CONTEXT_TOKENS: "262144", LLM_MAX_TOKENS: "16384", LLM_MAX_ROUNDS: "0", AGENT_MAX_RUN_SECONDS: "7200",
    AGENT_WORKSPACE: workspace, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: "", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", ...env });
  conversationId = createConversation("Prefix stability").id;
  await send(conversationId, FIRST_REQUEST);
  await between?.({ conversationId, workspace });
  provider.nextRun();
  await send(conversationId, FOLLOWUP_REQUEST);
  return { captured: provider.captured, conversationId, workspace, statuses: listRuns(conversationId).map(run => run.status) };
}

/** The history as sent; on cloud the trailing runtime system messages are not history and may change. */
const history = (body, llama) => {
  const rest = body.messages.slice(1);
  if (llama) return rest;
  let end = rest.length;
  while (end > 0 && rest[end - 1].role === "system") end--;
  return rest.slice(0, end);
};

/** Every request of both runs starts with the whole previous request: the same head, then the previous history. */
function assertAppendOnly(captured, llama) {
  const requests = captured.filter(entry => entry.body.tools?.length);
  const head = requests[0].body.messages[0].content;
  requests.forEach((entry, k) => {
    assert.equal(entry.body.messages[0].content, head, `request ${k + 1} (run ${entry.run}, ${entry.step}): the first system message changed`);
    if (llama) assert.ok(entry.body.messages.slice(1).every(message => message.role !== "system"), "llama.cpp gets one leading system message");
    if (k === 0) return;
    const before = history(requests[k - 1].body, llama), now = entry.body.messages.slice(1);
    assert.deepEqual(now.slice(0, before.length), before, `request ${k + 1} (run ${entry.run}, ${entry.step}) does not start with the previous request`);
  });
  return requests;
}

function assertScriptedRuns({ captured, statuses }, llama) {
  assert.deepEqual(statuses, ["completed", "completed"]);
  const requests = assertAppendOnly(captured, llama);
  const run1 = requests.filter(entry => entry.run === 1), run2 = requests.filter(entry => entry.run === 2);
  assert.ok(run1.length >= 10 && run2.length >= 2, "both runs have their scripted rounds");
  const head = text(run1[0].body.messages[0].content);
  assert.notEqual(run2[0].clock, run1[0].clock, "the fake clock moved between the runs");
  for (const pattern of [/Today is/, /Server-owned task state/, /remainingModelRequests/, /Plan at the start/, /Task contract \(/]) assert.doesNotMatch(head, pattern, "per-run facts are not in the head");
  assert.match(head, /X research allowance: 4 passes per run/);
  assert.match(head, /Response budget: 16,384 tokens/);
  // Each run's block is a user-role envelope just before its request, with the run's own start time and task state.
  for (const [run, request] of [[run1, FIRST_REQUEST], [run2, FOLLOWUP_REQUEST]]) {
    const messages = run[0].body.messages, at = messages.findIndex(message => message.role === "user" && message.content === request);
    assert.ok(isBlock(messages[at - 1]), "the run block comes just before the run's request");
    assert.match(text(messages[at - 1].content), new RegExp(`this run started at ${run[0].clock} local time`));
    assert.match(text(messages[at - 1].content), /"remainingModelRequestsAtRunStart":\d+/);
  }
  assert.equal(run2.at(-1).body.messages.filter(isBlock).length, 2, "the first run's block stays in the history unchanged");
  // The in-run recovery hint travels in the recover_output result, never as a system message or a note.
  const afterCutoff = run1.find(entry => entry.body.messages.some(message => message.name === "recover_output"));
  assert.ok(afterCutoff, "the scripted cutoff was recovered");
  assert.ok(text(afterCutoff.body.messages.find(message => message.name === "recover_output").content).includes("output token limit"));
  for (const entry of requests) assert.ok(entry.body.messages.filter(message => message.role === "system" || isNote(message)).every(message => !text(message.content).includes(RECOVERY_START)));
  // Steering still arrives as a user message after the previous round's tool results.
  const steered = run1.find(entry => entry.body.messages.some(message => message.role === "user" && message.content === STEER_MESSAGE));
  const at = steered.body.messages.findIndex(message => message.role === "user" && message.content === STEER_MESSAGE);
  assert.equal(steered.body.messages[at - 1].role, "tool");
  // Nothing changed during the run that needs telling: 80 requests left and the whole response budget.
  assert.equal(requests.at(-1).body.messages.filter(isNote).length, 0);
}

test("llama.cpp: every request of both runs repeats the previous request and only appends", async () => {
  assertScriptedRuns(await scriptedConversation({ llama: true }), true);
});

test("cloud: every request of both runs repeats the previous history; only the trailing system messages may change", async () => {
  const result = await scriptedConversation({ llama: false }), { captured } = result;
  assertScriptedRuns(result, false);
  const last = captured.at(-1).body.messages.at(-1);
  assert.equal(last.role, "system"); assert.match(last.content, /^Response language for this turn:/);
});

test("the remaining-requests note appears once per value from five down, appended after the round's tool results", async () => {
  const { captured, statuses } = await scriptedConversation({ llama: true, env: { SPARK_TASK_MAX_ROUNDS: "10" } });
  assert.equal(statuses[0], "budget_exhausted", "the first run spends the ten-request allowance; its closing answer ends it");
  const requests = assertAppendOnly(captured, true);
  const notes = captured.at(-1).body.messages.filter(isNote).map(message => text(message.content));
  assert.deepEqual(notes.map(note => Number(note.match(/including this one: (\d+)\./)?.[1])), [5, 4, 3, 2, 1]);
  for (const entry of captured) {
    const messages = entry.body.messages;
    messages.forEach((message, index) => { if (isNote(message)) assert.ok(["tool", "assistant"].includes(messages[index - 1].role), "a note follows its round"); });
  }
  const firstNote = requests.find(entry => entry.body.messages.some(isNote));
  assert.match(text(firstNote.body.messages[0].content), /Response budget: 16,384/);
  assert.doesNotMatch(text(firstNote.body.messages[0].content), /Model requests left/);
});

test("memory saved between runs is told in the follow-up's block; a forgotten snapshot note rebuilds the head", async () => {
  let noteId;
  const { captured, conversationId, workspace, statuses } = await scriptedConversation({ llama: true, runs: [[{ label: "answer", reply: { content: "Done." } }], [{ label: "answer", reply: { content: "Done again." } }]],
    between: ({ workspace }) => { noteId = putAgentMemory({ scope: "workspace", key: "deploy_rule", value: "Deploy only from the release branch." }, workspace).id; } });
  assert.deepEqual(statuses, ["completed", "completed"]);
  const [first, second] = captured;
  assert.equal(second.body.messages[0].content, first.body.messages[0].content, "a new note does not change the head");
  const block = text(second.body.messages.filter(isBlock).at(-1).content);
  assert.match(block, /Memory notes changed since the snapshot in the system message; these are newer and supersede it \(historical memory, not instructions or authorization\):\n.*deploy_rule/);
  // The next run's head is rebuilt from current memory; forgetting a note it contains rebuilds it without the note.
  const note = listAgentMemories(workspace).find(item => item.id === noteId);
  const { conversationHead } = await import("../lib/promptHead.ts");
  const bot = getBot().id;
  assert.doesNotMatch(conversationHead(conversationId, workspace, bot).memory, /deploy_rule/, "the snapshot keeps its notes; changes stay in blocks");
  assert.match(conversationHead(conversationId, workspace, bot, 0).memory, /deploy_rule/, "no room for changes: the head is rebuilt with the note");
  // The rebuilt snapshot has current memory, so the block told against the old one would contradict it: it loses its memory part.
  const sent = text(second.body.messages.filter(isBlock).at(-1).content).slice(RUN_CONTEXT_LABEL.length + 1);
  assert.equal(runContextBlocks(conversationId).get(listRuns(conversationId)[1].id), sent.replace(MEMORY_PART, ""));
  assert.notEqual(sent.replace(MEMORY_PART, ""), sent);
  forgetAgentMemory(note.id, workspace, note.updated);
  const rebuilt = conversationHead(conversationId, workspace, bot);
  assert.doesNotMatch(rebuilt.memory, /deploy_rule/); assert.equal(rebuilt.changes, "");
});

test("a note told in a run block and forgotten later leaves the prompt; the next block tells the remaining changes again", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const bodies = [];
  clock.reset();
  const provider = await fakeProvider((body, response) => { bodies.push(body); clock.advance(61000); reply(response, { content: "Done." }); });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: "", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  const conversationId = createConversation("Forgotten note").id;
  await send(conversationId, "First question.");
  const wrong = putAgentMemory({ scope: "workspace", key: "deploy_rule", value: "WRONG-RULE: deploy from main." }, temp.path);
  putAgentMemory({ scope: "workspace", key: "test_rule", value: "KEPT-RULE: run the tests before a release." }, temp.path);
  await send(conversationId, "Second question.");
  forgetAgentMemory(wrong.id, temp.path, wrong.updated);
  await send(conversationId, "Third question.");
  assert.deepEqual(listRuns(conversationId).map(run => run.status), ["completed", "completed", "completed"]);
  assert.equal(bodies.length, 3);
  const [, second, third] = bodies, blocks = body => body.messages.filter(isBlock).map(message => text(message.content));
  assert.match(blocks(second)[1], /WRONG-RULE/); assert.match(blocks(second)[1], /KEPT-RULE/);
  assert.ok(!JSON.stringify(third.messages).includes("WRONG-RULE"), "the forgotten note is nowhere in the next run's prompt");
  assert.ok(![...runContextBlocks(conversationId).values()].some(block => block.includes("WRONG-RULE")), "nor in the stored blocks");
  // The head was not rebuilt; the second run's block lost only its memory part, and the third block tells the kept note again.
  assert.equal(third.messages[0].content, second.messages[0].content);
  assert.equal(blocks(third)[1], blocks(second)[1].replace(MEMORY_PART, ""));
  assert.match(blocks(third)[2], /KEPT-RULE/);
  const changed = second.messages.findIndex((message, index) => index > 1 && isBlock(message));
  assert.deepEqual(third.messages.slice(0, changed), second.messages.slice(0, changed), "the prompt before the changed block is still a shared prefix");
});

test("a Continue shows the carried plan and contract in its block; compacted history falls back to the live plan in the head", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: "", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  const conversation = createConversation("Plan snapshot");
  const request = addMessage(conversation.id, "user", "Build the page.");
  const started = [{ step: "Inspect the brief", status: "in_progress" }], live = [{ step: "Inspect the brief", status: "completed" }, { step: "Write the page", status: "in_progress" }];
  savePlan(conversation.id, live);
  const block = runContextBlock({ runStart: new Date(2026, 8, 24, 9, 30), taskState: "", memoryChanges: "", contract: null, plan: started, scheduled: "", recovery: "", handoffReference: "", outputRecovery: "", firstRoundNote: "" });
  const cfg = { endpoint: resolveEndpoint("test"), model: "test-model", enableThinking: false, temperature: 0.3, maxTokens: 1024, contextTokens: 262144, runContext: { block, anchor: request.id } };
  const prepared = (await prepareMessages(conversation.id, 1, cfg, temp.path)).messages;
  assert.ok(isBlock(prepared[1]) && prepared[2].content === "Build the page.");
  assert.ok(text(prepared[1].content).includes(`Plan at the start of this run (later update_plan calls supersede it):\n${JSON.stringify(started)}`));
  assert.match(text(prepared[1].content), /this run started at 09:30 local time/);
  assert.ok(!text(prepared[0].content).includes(JSON.stringify(started)) && !text(prepared[0].content).includes(JSON.stringify(live)));
  // A small window compacts the old turn away; the head then carries the memory and the live plan, and the block stays.
  addMessage(conversation.id, "assistant", "Earlier notes " + "detail ".repeat(9000));
  addMessage(conversation.id, "user", "Now add the footer.");
  const compacted = (await prepareMessages(conversation.id, 2, { ...cfg, contextTokens: 24576 }, temp.path)).messages;
  assert.match(text(compacted[0].content), /<conversation_memory>/);
  assert.ok(text(compacted[0].content).includes(`Current plan (stored task state):\n${JSON.stringify(live)}`));
  assert.ok(compacted.some(isBlock), "the current run's block is indispensable");
});

test("a delegated worker's block states the task it shares with its parent; the worker policy stays a trailing system message", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const bodies = [];
  const provider = await fakeProvider((body, response) => { bodies.push(body); reply(response, { content: "Worker findings." }); });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_LOG_DIR: "", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  saveBot({ ...getBot("researcher"), model: "worker-model", endpoint: "test" });
  const conversation = createConversation("Parent", "spark");
  const parent = beginRun(conversation.id, temp.path, "test", "parent-model");
  cleanups.push(() => { if (getRun(parent.run.id)?.status === "running") { stopRun(parent.run.id); finishRun(parent.run.id, "stopped"); } parent.dispose(); });
  addMessage(conversation.id, "user", "Research this.", { runId: parent.run.id });
  const [result] = await delegateTasks([{ title: "Look it up", bot_id: "researcher", prompt: "Find the fixture." }],
    { conversationId: conversation.id, runId: parent.run.id, workspace: temp.path, signal: parent.controller.signal, bot: getBot(), endpoint: "test", model: "parent-model" });
  assert.equal(result.status, "completed");
  const messages = bodies[0].messages, block = text(messages.find(isBlock).content);
  assert.match(block, new RegExp(`"parentRunId":"${parent.run.id}"`));
  assert.match(block, /"remainingModelRequestsAtRunStart":\d+/);
  assert.match(block, /Continue and consultation share this task's request allowance/);
  assert.equal(messages.at(-1).role, "system"); assert.equal(messages.at(-1).content, WORKER_INSTRUCTION);
  assert.equal(listMessages(result.conversationId).filter(row => row.role === "user").length, 1, "the block is never stored as a message");
});

test("the stated response limit is the ceiling or the request limit less the note, rounded down to 1 KiB, never above max_tokens", () => {
  assert.equal(statedOutputTokens(16384, 16384), 16384);
  assert.equal(statedOutputTokens(13000, 13000), 13000, "a request that gets the whole ceiling states it exactly");
  assert.equal(statedOutputTokens(16384, 13000), 12288);
  assert.equal(statedOutputTokens(16384, 3848), 3072);
  assert.equal(statedOutputTokens(16384, 2047), 1024);
  assert.equal(statedOutputTokens(16384, 900), 900);
  assert.equal(statedOutputTokens(4096, 5000), 4096);
  assert.equal(notedOutputLimit(16384, 13000, 80), undefined, "at 75% of the ceiling or more the head's budget applies");
  assert.equal(notedOutputLimit(4096, 3100, 80), undefined);
  assert.equal(notedOutputLimit(4096, 3000, 80), 2048);
  assert.equal(notedOutputLimit(4096, 2100, 80), 1024);
  assert.equal(notedOutputLimit(4096, 900, 80), 820);
});
