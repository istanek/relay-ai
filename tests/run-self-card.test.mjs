// What a run is told about itself (lib/prompt/runContext.ts runIdentity, runTime): the model that answers, its
// connection, its context window and the working time of the attempt. Told once in the run block, and again in a note
// only when it changes. Owner decision 2026-12-04 (stage 1 of the plan in reports/swarm-plan.md): until then a bot
// was told neither which model it is nor how long its attempt may take.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getRun } from "../lib/storage/db.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { delegateTasks } from "../lib/team/delegation.ts";
import { decideApproval, pendingApprovals } from "../lib/tools/toolApprovals.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { IDENTITY_CHANGED, NO_TIME_LIMIT, NOTE_LABEL, RUN_CONTEXT_LABEL, runClock, runContextBlock, runIdentity, runTime, runtimeNote, sameTold, visibleTold } from "../lib/prompt/runContext.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

const TEST_IDENTITY = 'You are running as the model "test-model" on the connection "Test", with a context window of 32,768 tokens.';
/** The text of every message of a request, whatever shape its content has. */
const texts = body => body.messages.map(message => typeof message.content === "string" ? message.content
  : Array.isArray(message.content) ? message.content.map(part => part.text ?? "").join("\n") : "");
const runBlocks = body => texts(body).filter(text => text.startsWith(RUN_CONTEXT_LABEL));
const streamed = provider => provider.requests.filter(body => body.stream);
const title = response => response.end(JSON.stringify({ choices: [{ message: { content: "Fixture" } }] }));

async function fixture(handler, env = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider((body, response, count) => body.stream ? handler(body, response, count) : title(response));
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", ...env });
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto" });
  const conversation = createConversation("Self card fixture", "spark");
  const start = request => {
    const entry = beginRun(conversation.id, temp.path, "test", "test-model");
    addMessage(conversation.id, "user", request, { runId: entry.run.id });
    cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
    return entry;
  };
  return { temp, provider, conversation, start };
}

test("the identity line names the model, its connection and the window; the time line states the attempt's time and what is kept of it", () => {
  assert.equal(runIdentity("glm-flash", "Local", 32768), 'You are running as the model "glm-flash" on the connection "Local", with a context window of 32,768 tokens.');
  assert.equal(runIdentity("glm-flash", "Local"), 'You are running as the model "glm-flash" on the connection "Local".');
  assert.equal(runIdentity("glm-flash", "Local", 0), 'You are running as the model "glm-flash" on the connection "Local".', "an unknown window is not stated as zero");
  assert.equal(runTime(900000, 60000), "This attempt has about 15 minutes of working time; the last 60 seconds are kept for a closing answer without tools.");
  assert.equal(runTime(59800, 11960), "This attempt has about 60 seconds of working time; the last 12 seconds are kept for a closing answer without tools.");
  assert.equal(runTime(600000, 0), "This attempt has about 10 minutes of working time.");
  assert.equal(runTime(Infinity, 60000), NO_TIME_LIMIT, "a run without a limit is told so, or it cannot say what its time is");
  assert.equal(NO_TIME_LIMIT, "This attempt has no time limit.");
  for (const unknown of [undefined, 0, -5, NaN]) assert.equal(runTime(unknown, 60000), "", `an unknown or spent clock (${unknown}) is not stated`);
});

test("the run block states the run's own facts right after the clock, and a block without them is as before", () => {
  const runStart = new Date(2026, 11, 4, 9, 30);
  const parts = { runStart, taskState: "Task state.", memoryChanges: "", contract: null, plan: [], scheduled: "", recovery: "", handoffReference: "", outputRecovery: "", firstRoundNote: "", startJudgment: "" };
  assert.equal(runContextBlock(parts), `${runClock(runStart)}\n\nTask state.`);
  assert.equal(runContextBlock({ ...parts, self: `${TEST_IDENTITY} ${runTime(900000, 60000)}` }),
    `${runClock(runStart)}\n\n${TEST_IDENTITY} ${runTime(900000, 60000)}\n\nTask state.`);
});

test("a note states the identity only when it changed, and a compacted note's change is told again", () => {
  const told = { correction: "", handoffReference: "", self: TEST_IDENTITY }, other = runIdentity("recipient-model", "Peer", 8192);
  assert.equal(runtimeNote(told, { ...told }).text, "", "what the block said is not repeated every round");
  const changed = runtimeNote(told, { ...told, self: other });
  assert.equal(changed.text, `${IDENTITY_CHANGED} ${other}`); assert.equal(changed.facts.self, other);
  assert.equal(runtimeNote({ correction: "", handoffReference: "" }, { correction: "", handoffReference: "" }).text, "", "a caller that states no identity gets no note about it");
  assert.equal(sameTold(told, { ...told, self: other }), false);
  const statements = [{ told }, { row: "note-row", told: { self: other } }];
  assert.equal(visibleTold(statements, new Set()).self, other);
  assert.equal(visibleTold(statements, new Set(["note-row"])).self, TEST_IDENTITY, "with the note compacted away the model has read only the block, so the change counts as untold");
});

test("a run's first request tells the model which model it is, its window and its time; later requests and runs keep those bytes", async () => {
  const { provider, start } = await fixture((_body, response, count) => reply(response, [1, 3].includes(count) ? { calls: [{ name: "list_files", args: {} }] } : { content: "Listed the folder." }));
  assert.equal((await executeRun(start("List this folder."))).run.status, "completed");
  const [first, second] = streamed(provider);
  const [block] = runBlocks(first);
  assert.ok(block.includes(TEST_IDENTITY), block);
  assert.match(block, /This attempt has about (5\d|60) seconds of working time; the last 1[12] seconds are kept for a closing answer without tools\./);
  assert.ok(block.indexOf(TEST_IDENTITY) < block.indexOf("Server-owned task state"), "the run's own facts come before the task state");
  assert.deepEqual(runBlocks(second), [block], "the block is written once and sent unchanged");
  assert.equal(second.messages[0].content, first.messages[0].content, "the prompt head does not carry the card, so it stays the same bytes");
  assert.ok(!texts(second).some(text => text.includes(IDENTITY_CHANGED)), "nothing changed, so no note restates it");
  assert.ok(!first.messages[0].content.includes("test-model"));

  assert.equal((await executeRun(start("List it once more."))).run.status, "completed");
  const later = runBlocks(streamed(provider).at(-1));
  assert.equal(later.length, 2); assert.equal(later[0], block, "the earlier run's block is history and keeps its bytes");
  assert.ok(later[1].includes(TEST_IDENTITY) && later[1] !== block, "the new run states its own facts");
});

// The first version said nothing about time here. In the owner's trial (2026-12-04, no time limit set) the bot then
// answered that it had no way to know its time and asked to be told a limit.
test("a run without a time limit is told its model and window, and that it has no time limit", async () => {
  const { provider, start } = await fixture((_body, response) => reply(response, { content: "Done." }), { AGENT_MAX_RUN_SECONDS: "0" });
  saveHarnessSettings({ ...harnessSettings(), maxRunSeconds: 0 });
  assert.equal((await executeRun(start("Say done."))).run.status, "completed");
  const [block] = runBlocks(streamed(provider)[0]);
  assert.ok(block.includes(`${TEST_IDENTITY} ${NO_TIME_LIMIT}`), block);
  assert.doesNotMatch(block, /of working time/);
});

test("after an approved handoff the recipient is told once that the model changed; the sender's block stays as it was sent", async () => {
  const { provider, conversation, start } = await fixture((_body, response) =>
    reply(response, { content: "I will transfer this.", calls: [{ name: "handoff_to_bot", args: { bot_id: "coder", reason: "The coder writes the file." } }] }));
  const recipient = await fakeProvider((body, response, count) => !body.stream ? title(response)
    : count === 1 ? reply(response, { calls: [{ name: "list_files", args: {} }] }) : reply(response, { content: "Listed the folder for you." }));
  cleanups.push(() => recipient.close());
  Object.assign(process.env, { LLM_ENDPOINTS: "test,peer", LLM_PEER_URL: recipient.url, LLM_PEER_TYPE: "openai", LLM_PEER_LABEL: "Recipient fixture" });
  saveBot({ ...getBot(), teammates: ["coder"] });
  saveBot({ ...getBot("coder"), endpoint: "peer", model: "recipient-model" });
  const entry = start("List this folder. Hand over to the coder if that fits better."), work = executeRun(entry);
  for (let waited = 0; ; waited++) {
    const pending = pendingApprovals(conversation.id).find(item => item.tool === "handoff_to_bot");
    if (pending) { decideApproval(pending.id, entry.run.id, true); break; }
    assert.ok(waited < 400, "the handoff confirmation appears");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal((await work).run.status, "completed");
  const [sent] = runBlocks(streamed(provider)[0]);
  const changed = `${IDENTITY_CHANGED} ${runIdentity("recipient-model", "Recipient fixture", 32768)}`;
  const received = streamed(recipient);
  assert.ok(received.length >= 2);
  for (const body of received) {
    assert.deepEqual(runBlocks(body), [sent], "the block the sender's request carried is not rewritten");
    const notes = texts(body).filter(text => text.includes(changed));
    assert.equal(notes.length, 1, "the change is told once and stays in the history");
    assert.ok(notes[0].includes(NOTE_LABEL), "as a note from the app, not as a user request");
  }
});

test("a delegated teammate's run is told its own model and time", async () => {
  const { provider, conversation, temp, start } = await fixture((_body, response) => reply(response, { content: "The folder is empty." }));
  const entry = start("Ask a teammate what is in this folder.");
  const [worker] = await delegateTasks([{ title: "Look at the folder", prompt: "Say what is in this folder." }],
    { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal });
  assert.equal(worker.status, "completed", worker.error);
  const [block] = runBlocks(streamed(provider)[0]);
  assert.ok(block.includes(TEST_IDENTITY), block);
  assert.match(block, /This attempt has about \d+ seconds of working time/);
});
