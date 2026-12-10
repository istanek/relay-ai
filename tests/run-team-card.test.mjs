// What an owner is told about its teammates' models (lib/team/teamCard.ts): the model each answers with, its
// connection and window, a model that must load first or is no longer offered, and which teammates wait for one model.
// Told in the run block, and again in a note only when an approved handoff brings another bot. Owner decision
// 2026-12-04: until then an owner read one line for each teammate, its name and its specialty.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, finishRun, getRun } from "../lib/storage/db.ts";
import { bots, getBot, saveBot } from "../lib/team/bots.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { delegateTasks } from "../lib/team/delegation.ts";
import { decideApproval, pendingApprovals } from "../lib/tools/toolApprovals.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { contextLimit, resolveEndpoint } from "../lib/models/provider.ts";
import { clearModelContextCache } from "../lib/models/modelContext.ts";
import { NOTE_LABEL, RUN_CONTEXT_LABEL, TEAM_CHANGED, TEAM_GONE, runClock, runContextBlock, runtimeNote, sameTold, visibleTold } from "../lib/prompt/runContext.ts";
import { TEAM_CARD_LABEL, TEAM_RECORD_LABEL, teamCard, teamCardText } from "../lib/team/teamCard.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals; clearModelContextCache();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

const ONE_AT_A_TIME = "share one model that answers one request at a time: tasks given to them together run one after another.";
// The preset team of a fresh test profile: Spark coordinates Scout, Forge and Sage, and none has a model of its own.
const PRESET_CARD = `${TEAM_CARD_LABEL}\n- Scout (researcher), Forge (coder), Sage (reviewer): your model.\nScout, Forge and Sage ${ONE_AT_A_TIME}`;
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
  const conversation = createConversation("Team card fixture", "spark");
  const start = request => {
    const entry = beginRun(conversation.id, temp.path, "test", "test-model");
    addMessage(conversation.id, "user", request, { runId: entry.run.id });
    cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
    return entry;
  };
  return { temp, provider, conversation, start };
}
/** A second connection, "peer". models: what its /models lists; without it the server has no list, as the chat fixture. */
async function peer(models, handler = (_body, response) => reply(response, { content: "Done." })) {
  let asked = 0;
  const server = await fakeProvider((body, response, _count, request) => /\/models$/.test(request.url) ? response.end(JSON.stringify({ data: models }))
    : /\/props$/.test(request.url) ? (response.writeHead(404), response.end("No props"))
    : body.stream ? handler(body, response, ++asked) : title(response), { metadata: Boolean(models) });
  cleanups.push(() => server.close());
  Object.assign(process.env, { LLM_ENDPOINTS: "test,peer", LLM_PEER_URL: server.url, LLM_PEER_TYPE: "openai", LLM_PEER_LABEL: "Peer" });
  return server;
}

test("the card has a line for each teammate with its own model, one for those on the owner's, and says who waits for one model", () => {
  assert.equal(teamCardText([]), "");
  const mate = (id, name, more = {}) => ({ id, name, own: false, model: "owner-model", connection: "Local", ...more });
  assert.equal(teamCardText([mate("a", "Ada"), mate("b", "Bo")]), `${TEAM_CARD_LABEL}\n- Ada (a), Bo (b): your model.`, "nothing is said of a queue that is not known to be one");
  assert.equal(teamCardText([
    mate("c", "Cy", { own: true, model: "qwen-coder", connection: "NV PAIR", window: 131072, state: "unloaded", lane: "http://loopback:8080 qwen-coder" }),
    mate("a", "Ada", { lane: "http://loopback:8080 owner-model" }),
    mate("d", "Di", { own: true, model: "claude-opus", connection: "Anthropic" }),
    mate("e", "Ed", { own: true, model: "gone-model", connection: "NV PAIR", state: "not_offered" }),
    mate("f", "Flo", { own: true, model: "old-model", connection: "", state: "no_connection" }),
    mate("b", "Bo", { lane: "http://loopback:8080 owner-model" }),
    mate("g", "Gus", { own: true, model: "qwen-coder", connection: "NV PAIR", window: 131072, lane: "http://loopback:8080 qwen-coder" }),
    mate("h", "Hal", { lane: "http://loopback:8080 owner-model" }),
  ]), [TEAM_CARD_LABEL,
    '- Cy (c): "qwen-coder" on "NV PAIR", context window 131,072 tokens. It is not loaded now: its first answer waits for the model to load.',
    '- Di (d): "claude-opus" on "Anthropic".',
    '- Ed (e): "gone-model" on "NV PAIR". Its connection does not offer this model now: a task given to it fails until that changes.',
    '- Flo (f): "old-model", but its connection is no longer configured: a task given to it fails until that changes.',
    '- Gus (g): "qwen-coder" on "NV PAIR", context window 131,072 tokens.',
    "- Ada (a), Bo (b), Hal (h): your model.",
    `Cy and Gus ${ONE_AT_A_TIME}`,
    `Ada, Bo and Hal ${ONE_AT_A_TIME}`].join("\n"));
});

test("the run block states the team after the run's own facts, and a block without a team is as before", () => {
  const runStart = new Date(2026, 11, 4, 9, 30);
  const parts = { runStart, taskState: "Task state.", memoryChanges: "", contract: null, plan: [], scheduled: "", recovery: "", handoffReference: "", outputRecovery: "", firstRoundNote: "", startJudgment: "" };
  assert.equal(runContextBlock({ ...parts, team: "" }), `${runClock(runStart)}\n\nTask state.`);
  assert.equal(runContextBlock({ ...parts, self: "Self.", team: PRESET_CARD }), `${runClock(runStart)}\n\nSelf.\n\n${PRESET_CARD}\n\nTask state.`);
});

test("a note states the team only when it changed with the bot, and a compacted note's change is told again", () => {
  const told = { correction: "", handoffReference: "", team: PRESET_CARD }, other = `${TEAM_CARD_LABEL}\n- Spark (spark): your model.`;
  assert.equal(runtimeNote(told, { ...told }).text, "", "what the block said is not repeated every round");
  const changed = runtimeNote(told, { ...told, team: other });
  assert.equal(changed.text, `${TEAM_CHANGED}\n${other}`); assert.equal(changed.facts.team, other);
  assert.equal(runtimeNote(told, { ...told, team: "" }).text, TEAM_GONE, "a bot without teammates is told that the listed ones are not its own");
  assert.equal(runtimeNote({ correction: "", handoffReference: "", team: "" }, { correction: "", handoffReference: "", team: other }).text, `${TEAM_CHANGED}\n${other}`);
  for (const none of [{}, { team: "" }]) {
    assert.equal(runtimeNote({ correction: "", handoffReference: "" }, { correction: "", handoffReference: "", ...none }).text, "", "no team before and none now is no note");
  }
  assert.equal(sameTold(told, { ...told, team: other }), false);
  const statements = [{ told }, { row: "note-row", told: { team: other } }];
  assert.equal(visibleTold(statements, new Set()).team, other);
  assert.equal(visibleTold(statements, new Set(["note-row"])).team, PRESET_CARD, "with the note compacted away the model has read only the block, so the change counts as untold");
});

test("a teammate with its own model is stated with what its connection lists: the window, a model that must load, one it does not offer", async () => {
  const { provider } = await fixture((_body, response) => reply(response, { content: "Done." }));
  const listing = await peer([{ id: "loaded-model", meta: { n_ctx: 8192 } }, { id: "asleep-model", status: { value: "unloaded", args: ["--ctx-size", "16384"] } }]);
  saveBot({ ...getBot("researcher"), endpoint: "peer", model: "loaded-model" });
  saveBot({ ...getBot("coder"), endpoint: "peer", model: "asleep-model" });
  saveBot({ ...getBot("reviewer"), endpoint: "peer", model: "missing-model" });
  const current = { endpoint: resolveEndpoint("test"), model: "test-model" }, connections = { resolve: resolveEndpoint, windowLimit: contextLimit };
  assert.equal(await teamCard(getBot(), bots(), current, connections), [TEAM_CARD_LABEL,
    '- Scout (researcher): "loaded-model" on "Peer", context window 8,192 tokens.',
    '- Forge (coder): "asleep-model" on "Peer", context window 16,384 tokens. It is not loaded now: its first answer waits for the model to load.',
    '- Sage (reviewer): "missing-model" on "Peer". Its connection does not offer this model now: a task given to it fails until that changes.'].join("\n"));
  assert.deepEqual(listing.requests, [{}], "three teammates of one connection read its list once, and nothing is sent to a model");
  assert.equal(provider.requests.length, 0);

  // A connection that was removed: the card says so instead of failing the run that asks for it.
  process.env.LLM_ENDPOINTS = "test";
  const gone = await teamCard(getBot(), bots(), current, connections);
  assert.ok(gone.includes('- Scout (researcher): "loaded-model", but its connection is no longer configured: a task given to it fails until that changes.'), gone);
  // A protected profile cannot delegate, and a bot without teammates has nobody to list.
  assert.equal(await teamCard({ ...getBot(), computerAccess: { commands: "disabled", readFolders: [] } }, bots(), current, connections), "");
  assert.equal(await teamCard({ ...getBot(), teammates: [] }, bots(), current, connections), "");
});

test("an owner's first request carries the team card; later requests keep those bytes and the prompt head stays without it", async () => {
  const { provider, start } = await fixture((_body, response, count) => reply(response, count === 1 ? { calls: [{ name: "list_files", args: {} }] } : { content: "Listed the folder." }));
  assert.equal((await executeRun(start("List this folder."))).run.status, "completed");
  const [first, second] = streamed(provider);
  const [block] = runBlocks(first);
  assert.ok(block.includes(`\n\n${PRESET_CARD}\n\n`), block);
  assert.ok(block.indexOf("You are running as the model") < block.indexOf(TEAM_CARD_LABEL) && block.indexOf(TEAM_CARD_LABEL) < block.indexOf("Server-owned task state"),
    "the team comes after the run's own facts and before the task state");
  assert.deepEqual(runBlocks(second), [block], "the block is written once and sent unchanged");
  assert.equal(second.messages[0].content, first.messages[0].content, "the prompt head stays the same bytes");
  assert.ok(first.messages[0].content.includes("- researcher: Scout, Research, sources and fact checking."), "the head still names each teammate and its specialty");
  assert.ok(!first.messages[0].content.includes(TEAM_CARD_LABEL), "what can change between runs is not in the head");
  assert.ok(!texts(second).some(text => text.includes(TEAM_CHANGED) || text.includes(TEAM_GONE)), "nothing changed, so no note restates it");
});

test("a delegated teammate cannot delegate, so its run has no team card", async () => {
  const { provider, conversation, temp, start } = await fixture((_body, response) => reply(response, { content: "The folder is empty." }));
  const entry = start("Ask a teammate what is in this folder.");
  const [worker] = await delegateTasks([{ title: "Look at the folder", prompt: "Say what is in this folder.", bot_id: "researcher" }],
    { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal });
  assert.equal(worker.status, "completed", worker.error);
  const [block] = runBlocks(streamed(provider)[0]);
  assert.ok(block.includes("You are running as the model"), block);
  assert.ok(!block.includes(TEAM_CARD_LABEL), block);
});

test("after an approved handoff the recipient is told its own teammates once; the sender's block stays as it was sent", async () => {
  const { provider, conversation, start } = await fixture((_body, response) =>
    reply(response, { content: "I will transfer this.", calls: [{ name: "handoff_to_bot", args: { bot_id: "coder", reason: "The coder writes the file." } }] }));
  const recipient = await peer(undefined, (_body, response, asked) => reply(response, asked === 1 ? { calls: [{ name: "list_files", args: {} }] } : { content: "Listed the folder for you." }));
  saveBot({ ...getBot(), teammates: ["coder", "reviewer"] });
  saveBot({ ...getBot("coder"), endpoint: "peer", model: "recipient-model", teammates: ["spark"] });
  const entry = start("List this folder. Hand over to the coder if that fits better."), work = executeRun(entry);
  for (let waited = 0; ; waited++) {
    const pending = pendingApprovals(conversation.id).find(item => item.tool === "handoff_to_bot");
    if (pending) { decideApproval(pending.id, entry.run.id, true); break; }
    assert.ok(waited < 400, "the handoff confirmation appears");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal((await work).run.status, "completed");
  const [sent] = runBlocks(streamed(provider)[0]);
  assert.ok(sent.includes(`${TEAM_CARD_LABEL}\n- Forge (coder): "recipient-model" on "Peer".\n- Sage (reviewer): your model.\n\n`), sent);
  const changed = `${TEAM_CHANGED}\n${TEAM_CARD_LABEL}\n- Spark (spark): your model.`;
  const received = streamed(recipient);
  assert.ok(received.length >= 2);
  for (const body of received) {
    assert.deepEqual(runBlocks(body), [sent], "the block the sender's request carried is not rewritten");
    const notes = texts(body).filter(text => text.includes(changed));
    assert.equal(notes.length, 1, "the recipient's team is told once and stays in the history");
    assert.ok(notes[0].includes(NOTE_LABEL), "as a note from the app, not as a user request");
  }
});

// How the tasks delegated to a teammate ended lately (owner decision 2026-12-10): until then an owner chose a teammate
// by its specialty and its model alone. Stated from five ended tasks in thirty days on the model the teammate has now,
// and by id and then name: with the name first a model wrote the name where a delegation takes the id, and with the id
// alone a bad record changed almost nothing.
test("the card ends with how the delegated tasks of teammates with a record ended, each named by its id and then its name", () => {
  const mate = (id, name, more = {}) => ({ id, name, own: false, model: "owner-model", connection: "Local", ...more });
  assert.equal(TEAM_RECORD_LABEL, "How the tasks delegated to them in the last 30 days ended, each with the model it has now, "
    + "as the app recorded it (a count of endings, not a judgment of the work):");
  assert.equal(teamCardText([mate("a", "Ada", { record: { handedBack: 5, noResult: 1 } }), mate("b", "Bo"), mate("c", "Cy", { record: { handedBack: 6, noResult: 0 } }),
    mate("d", "Di", { record: { handedBack: 0, noResult: 5 } })]), [TEAM_CARD_LABEL, "- Ada (a), Bo (b), Cy (c), Di (d): your model.", TEAM_RECORD_LABEL,
    "- a (Ada): 6 tasks, 5 handed back, 1 ended without a result.", "- c (Cy): 6 tasks, 6 handed back.",
    "- d (Di): 5 tasks, 0 handed back, 5 ended without a result."].join("\n"));
});

test("a record is stated from five ended tasks on the model the teammate has now; stopped and cut-off runs are not counted", async () => {
  await fixture((_body, response) => reply(response, { content: "Done." }));
  await peer([{ id: "own-model", meta: { n_ctx: 8192 } }]);
  saveBot({ ...getBot("reviewer"), endpoint: "peer", model: "own-model" });
  const current = { endpoint: resolveEndpoint("test"), model: "test-model" }, connections = { resolve: resolveEndpoint, windowLimit: contextLimit };
  const card = endings => teamCard(getBot(), bots(), current, connections, undefined, () => endings);
  const row = (botId, status, runs, model = "test-model") => ({ botId, model, status, runs });
  const plain = await teamCard(getBot(), bots(), current, connections);
  assert.ok(plain.startsWith(TEAM_CARD_LABEL) && !plain.includes(TEAM_RECORD_LABEL), plain);
  assert.equal(await card([]), plain, "a team without a record reads the card as before, the same bytes");
  assert.equal(await card([row("coder", "completed", 4), row("researcher", "failed", 4)]), plain, "four tasks are too few to state");
  assert.equal(await card([row("coder", "completed", 3), row("coder", "needs_review", 1), row("coder", "failed", 1), row("coder", "budget_exhausted", 1),
    row("coder", "stopped", 7), row("coder", "interrupted", 2), row("coder", "running", 1), row("coder", "completed", 9, "an-earlier-model"),
    row("reviewer", "completed", 9), row("reviewer", "completed", 5, "own-model"), row("someone-else", "completed", 9)]),
  `${plain}\n${TEAM_RECORD_LABEL}\n- coder (Forge): 6 tasks, 4 handed back, 2 ended without a result.\n- reviewer (Sage): 5 tasks, 5 handed back.`,
  "a stopped run and one the app's closing cut off are no ending of the teammate's, and runs on another model are another record");
  assert.equal(await teamCard(getBot(), bots(), current, connections, undefined, () => { throw new Error("The database is busy."); }), plain,
    "a record that cannot be read is not stated, and the run starts without it");
});

test("an owner's request carries how its teammate's delegated tasks ended once there are five of them", async () => {
  const { provider, conversation, temp, start } = await fixture((_body, response) => reply(response, { content: "The folder is empty." }));
  const first = start("Ask a teammate what is in this folder.");
  for (let index = 1; index <= 5; index++) {
    const [worker] = await delegateTasks([{ title: `Look at the folder, part ${index}`, prompt: "Say what is in this folder.", bot_id: "researcher" }],
      { conversationId: conversation.id, runId: first.run.id, workspace: temp.path, signal: first.controller.signal });
    assert.equal(worker.status, "completed", worker.error);
  }
  finishRun(first.run.id, "completed"); first.dispose();
  const before = streamed(provider).length;
  assert.equal((await executeRun(start("List this folder."))).run.status, "completed");
  const [block] = runBlocks(streamed(provider)[before]);
  assert.ok(block.includes(`\n\n${PRESET_CARD}\n${TEAM_RECORD_LABEL}\n- researcher (Scout): 5 tasks, 5 handed back.\n\n`), block);
});
