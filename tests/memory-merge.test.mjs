// The model step of the memory upkeep (lib/memory/memoryMerge.ts; N1 of the owner's plan for persistent agents, his
// word of 2026-12-18): two notes of the agent that say nearly the same become one note made of their own sentences,
// by one bounded request to the bot's own model, off unless the user turns it on. Nothing is deleted.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";
import { closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { listAgentMemories, listArchivedMemories, mergeAgentMemories, mergeOffered, putAgentMemory, restoreAgentMemory } from "../lib/memory/agentMemory.ts";
import { MERGE_CLOSE, MERGE_PROMPT, closeness, memoryMerge, memoryMergeIfDue, memoryMergeSettled, mergePlans, mergedNote, pairKey, parseMerges, sentences }
  from "../lib/memory/memoryMerge.ts";
import { UPKEEP_CHANGES, UPKEEP_FIRST_MS } from "../lib/memory/memoryUpkeep.ts";
import { shareProjectKnowledge } from "../lib/memory/projectKnowledge.ts";
import { clearModelListings } from "../lib/models/modelAvailability.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { autonomyState } from "../lib/team/autonomy.ts";
import { settleTasks, stopScheduler, tickTasks } from "../lib/team/scheduledTasks.ts";
import { upkeepRequestsSince } from "../lib/team/taskCoordinator.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { POST as settingsRoutePost } from "../app/api/agent-settings/route.ts";
import { withSettingsRevision } from "./settings-request.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  await memoryMergeSettled(); stopScheduler(); await settleTasks();
  for (const done of cleanups.splice(0).reverse()) await done();
  closeDb(); clearModelListings();
  for (const name of ["__sparkChatAttention", "sparkMemoryUpkeepNext", "sparkMemoryUpkeepStart", "sparkMemoryMergeJob", "sparkTaskStopped", "sparkTaskJobs"]) delete globalThis[name];
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

const DAY = 86_400_000, NOW = 1_800_000_000_000;
let serial = 0;
/** A note as the upkeep reads it: the agent's, in one workspace, unless said otherwise. */
const note = (value, fields = {}) => {
  const id = fields.id ?? `n${String(++serial).padStart(4, "0")}`;
  return { id, bot_id: "spark", scope: "c:\\work", key: `key ${id}`, value, author: "agent", source_conversation_id: null, source_message_id: null,
    created: NOW - 20 * DAY, updated: NOW - 20 * DAY, shared: false, supplied: null, ...fields };
};
// Two notes that say nearly the same, and what could stand for both.
const NEWER = "The suite runs with node scripts/test.mjs. It takes about seven minutes.";
const OLDER = "Run the suite with node scripts/test.mjs. The whole suite takes about seven minutes. Lint runs with npx eslint.";
const BOTH = "The suite runs with node scripts/test.mjs. It takes about seven minutes. Lint runs with npx eslint.";

test("two notes are a pair when they share half of their words; sentences are cut at closing marks and line breaks", () => {
  assert.equal(MERGE_CLOSE, 0.5);
  assert.equal(closeness("The build needs Node 22.", "the build needs node 22"), 1);
  assert.equal(closeness("It takes about seven minutes.", "The whole suite takes about seven minutes."), 0.5);
  assert.ok(closeness(NEWER, OLDER) >= MERGE_CLOSE);
  assert.ok(closeness("The user prefers metric units.", "Deploys run on Fridays.") < 0.2);
  assert.equal(closeness("", "Anything."), 0);
  assert.deepEqual(sentences("Node 22.23.2 is used. Is it?  Yes!\nA second line"), ["Node 22.23.2 is used.", "Is it?", "Yes!", "A second line"]);
});

test("the pairs: the agent's own notes of one bot and scope, each in one pair, the scope with the most pairs first, a pair asked about once", () => {
  const a = note(NEWER, { updated: NOW - DAY }), b = note(OLDER), far = note("Deploys run on Fridays.");
  const [plan] = mergePlans([a, b, far], new Set());
  assert.deepEqual([plan.botId, plan.scope, plan.pairs.map(pair => [pair.first.id, pair.second.id])], ["spark", "c:\\work", [[a.id, b.id]]], "the newer note is the first");
  // Not the user's note, not one shared with the project, not across scopes or bots.
  for (const other of [note(OLDER, { author: "user" }), note(OLDER, { shared: true }), note(OLDER, { scope: "global" }), note(OLDER, { bot_id: "elon" })]) {
    assert.deepEqual(mergePlans([a, other], new Set()), []);
  }
  // A note is in one pair a pass: the closest pair is taken, and the third note waits.
  const c = note("The suite runs with node scripts/test.mjs. It takes about seven minutes!");
  assert.deepEqual(mergePlans([a, b, c], new Set())[0].pairs.map(pair => [pair.first.id, pair.second.id]), [[a.id, c.id]]);
  // The scope with the most pairs is the first plan.
  const elon = [note("Rockets land on the pad again.", { bot_id: "elon" }), note("The rockets land on the pad again!", { bot_id: "elon" }),
    note("Fuel is methane and oxygen.", { bot_id: "elon" }), note("The fuel is methane and oxygen.", { bot_id: "elon" })];
  assert.deepEqual(mergePlans([a, b, ...elon], new Set()).map(item => [item.botId, item.pairs.length]), [["elon", 2], ["spark", 1]]);
  // A pair that was put to a model is not a pair again, until one of its notes changes.
  const asked = new Set([pairKey(plan.pairs[0])]);
  assert.deepEqual(mergePlans([a, b], asked), []);
  assert.equal(mergePlans([a, { ...b, updated: b.updated + 1 }], asked).length, 1);
});

test("two lessons are a pair only when they are of one kind and one confidence; a lesson and a plain note are none", () => {
  const lesson = (kind, content, confidence = "") => `Agent-derived ${kind} lesson (recheck before reuse${confidence && `; confidence ${confidence}`}): ${content}\nEvidence message: m1`;
  const SAID = "Tests in this repository run through node scripts/test.mjs and take about seven minutes.";
  const AGAIN = "The tests in this repository run through node scripts/test.mjs, which takes about seven minutes.";
  const pairsOf = (first, second) => mergePlans([note(first, { updated: NOW - DAY }), note(second)], new Set()).flatMap(plan => plan.pairs).length;
  assert.ok(closeness(lesson("workspace", SAID), lesson("method", AGAIN)) >= MERGE_CLOSE, "alike enough to be a pair by their words alone");
  assert.equal(pairsOf(lesson("workspace", SAID), lesson("workspace", AGAIN)), 1, "the same kind");
  assert.equal(pairsOf(lesson("workspace", SAID), lesson("method", AGAIN)), 0, "a fact about the workspace and a way of working");
  assert.equal(pairsOf(lesson("method", SAID, "high"), lesson("method", AGAIN, "high")), 1, "the same kind and confidence");
  assert.equal(pairsOf(lesson("method", SAID, "high"), lesson("method", AGAIN, "low")), 0, "confidences that differ");
  assert.equal(pairsOf(lesson("method", SAID, "medium"), lesson("method", AGAIN)), 0, "one states a confidence, the other none");
  assert.equal(pairsOf(lesson("workspace", SAID), `Agent note: ${AGAIN} Evidence message: m1`), 0, "a lesson and a note that is none");
  assert.equal(pairsOf(SAID, AGAIN), 1, "two notes that are no lessons, as before");
});

test("the answer for a pair: only the notes' own sentences, no fact left out, and the saved text is the notes' wording", () => {
  assert.deepEqual(mergedNote(NEWER, OLDER, BOTH), { value: BOTH });
  // The model's case, spacing and closing punctuation are not the note's: the note's own sentence is what is saved.
  assert.deepEqual(mergedNote(NEWER, OLDER, "the suite runs with node scripts/test.mjs\nLINT RUNS WITH NPX ESLINT!  It takes about seven minutes"),
    { value: "The suite runs with node scripts/test.mjs. Lint runs with npx eslint. It takes about seven minutes." });
  // One of the two notes already says it all: that note is kept as it is.
  assert.deepEqual(mergedNote("Answers are in Czech.", "The answers are in Czech language.", "The answers are in Czech language."), { keep: "second" });
  assert.deepEqual(mergedNote(NEWER, "It takes about seven minutes!", NEWER), { keep: "first" });
  // A word of the model's own, in any sentence, refuses the whole answer.
  assert.deepEqual(mergedNote(NEWER, OLDER, "The suite runs with node scripts/test.mjs and it takes about seven minutes."), { reject: "added" });
  assert.deepEqual(mergedNote(NEWER, OLDER, `${BOTH} Always run it before a commit.`), { reject: "added" });
  // A fact that no kept sentence states was dropped: lint is in the older note only.
  assert.deepEqual(mergedNote(NEWER, OLDER, NEWER), { reject: "dropped" });
  assert.deepEqual(mergedNote("One fact. ".repeat(3) + "x".repeat(420) + ".", "One fact. " + "y".repeat(420) + ".", `One fact. ${"x".repeat(420)}. ${"y".repeat(420)}.`), { reject: "long" });
  for (const nothing of ["", "   ", "...", undefined, 7, ["text"]]) assert.deepEqual(mergedNote(NEWER, OLDER, nothing), { reject: "empty" });
});

test("the answer as a whole: the JSON that was asked for, or nothing", () => {
  assert.deepEqual([...parseMerges('{"merged":[{"pair":1,"text":"A."},{"pair":3,"text":"C."}]}', 3)], [[1, "A."], [3, "C."]]);
  assert.deepEqual([...parseMerges('```json\n{"merged":[]}\n```', 3)], []);
  // A pair the model was not asked about, a pair named twice and a number that is none are left out.
  assert.deepEqual([...parseMerges('{"merged":[{"pair":4,"text":"D."},{"pair":2,"text":"B."},{"pair":2,"text":"again"},{"pair":"1","text":"A."},null]}', 3)], [[2, "B."]]);
  for (const bad of ["", "I merged them.", '{"merged":"all"}', "[1]", "null"]) assert.equal(parseMerges(bad, 3), null);
});

/** A profile of its own and a model server on this machine: `state.answer(pairs)` is what the model says, `state.models` what the server lists. */
async function setup(answer = () => ({ merged: [] })) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const state = { answer, models: [{ id: "merge-model" }], asked: [] };
  const provider = await fakeProvider(async (body, response, _count, request) => {
    if (request.method === "GET") {
      if (/\/models$/.test(request.url)) return void response.end(JSON.stringify({ data: state.models }));
      response.writeHead(404); return void response.end("Not here.");
    }
    state.asked.push(body);
    if (state.refuses) { response.writeHead(500); return void response.end("The model server failed."); }
    const said = await state.answer(JSON.parse(body.messages.at(-1).content).pairs);
    response.end(JSON.stringify({ choices: [{ message: { content: typeof said === "string" ? said : JSON.stringify(said) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 300, completion_tokens: 60 } }));
  }, { metadata: true });
  cleanups.push(() => provider.close());
  useProvider(provider.url);
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env") });
  saveBot({ ...getBot("spark"), endpoint: "test", model: "merge-model" });
  saveHarnessSettings({ ...harnessSettings(), mergeSimilarNotes: true });
  const notices = [];
  globalThis.__sparkChatAttention = item => notices.push(item);
  return { root: temp.path, state, notices, provider };
}
/** A note the agent wrote in a chat, as memory_put saves it. */
const learned = (root, key, value, chat = createConversation("PRIVATE chat", "spark"), bot = undefined) =>
  putAgentMemory({ scope: "workspace", key, value }, root, { conversationId: chat.id }, ...(bot ? [bot] : []));
const kept = (root, bot = "spark") => listAgentMemories(root, "", bot).map(item => [item.key, item.value]).sort();
const aside = (root, bot = "spark") => listArchivedMemories(root, bot).map(item => [item.key, item.reason, item.kept_id]).sort();
/** The pair of the suite's notes; the older is written first. */
const suite = root => { const older = learned(root, "Running tests", OLDER); return { older, newer: learned(root, "Suite", NEWER) }; };
const whole = () => ({ merged: [{ pair: 1, text: BOTH }] });
/** Facts that share no word with each other, each written twice in nearly the same words. */
const FACTS = ["Alpha deploys happen Monday mornings", "Bravo backups rotate weekly offsite", "Charlie invoices need two signatures", "Delta sensors report every minute",
  "Echo printers use recycled paper", "Foxtrot meetings start punctually nine", "Golf servers restart Sunday nights"];
const twice = (root, count) => FACTS.slice(0, count).forEach((fact, index) => {
  learned(root, `Fact ${index} a`, `${fact}.`); learned(root, `Fact ${index} b`, `The ${fact.toLowerCase()}!`);
});

test("a pair the model merges becomes one note of the notes' own sentences; both go to the archive and Restore brings them back", async () => {
  const { root, state, notices } = await setup(whole);
  const chat = createConversation("PRIVATE chat", "spark"), older = learned(root, "Running tests", OLDER), newer = learned(root, "Suite", NEWER, chat);
  learned(root, "Deploys", "Deploys run on Fridays.");
  const now = Date.now() + 1000;
  assert.deepEqual(await memoryMerge(now), { botId: "spark", offered: 1, merged: 1, refused: {} });

  // One request: the instruction, the two notes' texts and nothing else of memory; no tools, a bounded answer.
  assert.equal(state.asked.length, 1);
  const [sent] = state.asked;
  assert.deepEqual(sent.messages.map(message => message.role), ["system", "user"]);
  assert.equal(sent.messages[0].content, MERGE_PROMPT);
  assert.deepEqual(JSON.parse(sent.messages[1].content), { pairs: [{ pair: 1, first: NEWER, second: OLDER }] });
  assert.deepEqual([sent.model, sent.stream ?? false, sent.tools, sent.max_tokens], ["merge-model", false, undefined, 1600]);

  const merged = listAgentMemories(root, "", "spark").find(item => item.value === BOTH);
  assert.deepEqual(kept(root), [["Deploys", "Deploys run on Fridays."], ["Suite / Running tests", BOTH]]);
  assert.equal(merged.key, "Suite / Running tests", "both names, so neither note's own name is taken");
  assert.deepEqual([merged.author, merged.source_conversation_id, merged.created, merged.updated], ["agent", chat.id, older.created, now],
    "the agent's note, with the newer note's source and the older note's first date");
  assert.deepEqual(aside(root), [["Running tests", "merged", merged.id], ["Suite", "merged", merged.id]]);
  assert.deepEqual(listArchivedMemories(root).map(item => [item.id, item.value, item.archived]).sort(), [[newer.id, NEWER, now], [older.id, OLDER, now]].sort());
  const file = readFileSync(join(root, "agent", "bots", "spark", "MEMORY.md"), "utf8");
  assert.ok(file.includes("## Suite / Running tests") && !file.includes("## Running tests"));
  assert.deepEqual(notices, [{ kind: "self_adjusted", title: "Relay merged 1 pair of notes in memory",
    reason: "The two notes of a pair said nearly the same, and one note made of their own sentences stands for both. Nothing was deleted: Settings > Identity & memory puts the notes back." }]);
  assert.ok(!JSON.stringify(notices).includes("suite"), "the notice holds no word of a note");
  // The request is the app's own: recorded without a run, with what the server reported.
  assert.deepEqual(upkeepRequestsSince(0).map(({ created, ...row }) => row),
    [{ purpose: "memory_maintenance", botId: "spark", endpoint: "test", model: "merge-model", promptTokens: 300, completionTokens: 60, error: "" }]);

  // The way back: both notes are restored as they were, beside the note that replaced them.
  assert.equal(restoreAgentMemory(newer.id, root).value, NEWER); assert.equal(restoreAgentMemory(older.id, root).value, OLDER);
  assert.deepEqual([kept(root).map(([key]) => key).sort(), aside(root)], [["Deploys", "Running tests", "Suite", "Suite / Running tests"], []]);
});

test("the same notes and the same answer give the same result", async () => {
  const outcomes = [];
  for (let round = 0; round < 2; round++) {
    const { root } = await setup(whole);
    suite(root);
    outcomes.push([await memoryMerge(Date.now() + 1000), kept(root), aside(root).map(([key, reason]) => [key, reason])]);
    closeDb();
  }
  assert.deepEqual(outcomes[0], outcomes[1]);
});

test("an answer with a word of the model's own, or one that drops a fact, changes nothing, and the pair is not asked about again until a note changes", async () => {
  const answers = [{ merged: [{ pair: 1, text: "The suite runs with node scripts/test.mjs and takes about seven minutes. Lint runs with npx eslint." }] },
    { merged: [{ pair: 1, text: NEWER }] }];
  const { root, state, notices } = await setup(() => answers.shift());
  const { older } = suite(root), before = kept(root);
  assert.deepEqual(await memoryMerge(), { botId: "spark", offered: 1, merged: 0, refused: { added: 1 } });
  assert.deepEqual([kept(root), aside(root), notices], [before, [], []]);
  assert.equal(mergeOffered().length, 1);
  assert.deepEqual(await memoryMerge(), { botId: "", offered: 0, merged: 0, refused: {} }, "asked once: no second request for the same two notes");
  assert.equal(state.asked.length, 1);
  // The agent rewrites one of the notes: the pair is a new one, and this time the answer leaves the lint sentence out.
  putAgentMemory({ scope: "workspace", key: "Running tests", value: OLDER, expectedUpdated: older.updated }, root, { conversationId: createConversation("Later", "spark").id });
  assert.deepEqual(await memoryMerge(), { botId: "spark", offered: 1, merged: 0, refused: { dropped: 1 } });
  assert.deepEqual([kept(root), aside(root), state.asked.length], [before, [], 2], "both notes stay, the one with the dropped fact too");
});

test("where one note already says it all it is kept as it is and the other is set aside", async () => {
  const { root } = await setup(() => ({ merged: [{ pair: 1, text: "The answers are in Czech language." }] }));
  const older = learned(root, "Language", "The answers are in Czech language."), newer = learned(root, "Czech", "Answers are in Czech.");
  assert.deepEqual(await memoryMerge(), { botId: "spark", offered: 1, merged: 1, refused: {} });
  const [only] = listAgentMemories(root, "", "spark");
  assert.deepEqual([only.id, only.key, only.updated, aside(root)], [older.id, "Language", older.updated, [["Czech", "merged", older.id]]]);
  assert.equal(restoreAgentMemory(newer.id, root).value, "Answers are in Czech.");
});

test("an answer that is not the JSON asked for, and a request that fails, change nothing and are asked again another day", async () => {
  const answers = ["I merged the two notes for you.", whole()];
  const { root, state } = await setup(() => answers.shift());
  suite(root);
  const before = kept(root);
  assert.deepEqual(await memoryMerge(), { botId: "spark", offered: 1, merged: 0, refused: { format: 1 } });
  assert.deepEqual([kept(root), aside(root), mergeOffered()], [before, [], []]);
  // The model's server answers with an error: the request was made and is recorded as failed, and nothing changes.
  state.refuses = true;
  assert.deepEqual(await memoryMerge(), { botId: "spark", offered: 1, merged: 0, refused: { request: 1 } });
  assert.deepEqual([kept(root), aside(root), mergeOffered()], [before, [], []]);
  const failed = upkeepRequestsSince(0).filter(row => row.error);
  assert.ok(failed.length >= 1 && failed.every(row => row.error === "HTTP 500" && row.purpose === "memory_maintenance"), JSON.stringify(failed));
  state.refuses = false;
  assert.equal((await memoryMerge()).merged, 1, "the next day's answer is read as any other");
  assert.equal(aside(root).length, 2);
});

test("a note changed while the model was answering is not merged, and a note of the user's or one shared with the project never is", async () => {
  let root, pair;
  const made = await setup(() => {
    putAgentMemory({ scope: "workspace", key: "Suite", value: `${NEWER} Since Friday.`, expectedUpdated: pair.newer.updated }, root, { conversationId: createConversation("Meanwhile", "spark").id });
    return whole();
  });
  root = made.root; pair = suite(root);
  assert.deepEqual(await memoryMerge(), { botId: "spark", offered: 1, merged: 0, refused: { stale: 1 } });
  assert.deepEqual([kept(root).map(([key]) => key), aside(root)], [["Running tests", "Suite"], []]);
  // Storage refuses what the plan would never offer: the user's own note, and one with a copy in project knowledge.
  const mine = putAgentMemory({ scope: "workspace", key: "Mine", value: OLDER }, root), agents = listAgentMemories(root, "", "spark").find(item => item.key === "Running tests");
  assert.equal(mergeAgentMemories(mine, agents, { keep: mine.id }), null);
  shareProjectKnowledge(root, { botId: "spark", noteId: agents.id, expectedUpdated: agents.updated });
  const suiteNote = listAgentMemories(root, "", "spark").find(item => item.key === "Suite");
  assert.equal(mergeAgentMemories(suiteNote, agents, { key: "Both", value: BOTH }), null);
  assert.equal(mergePlans([{ ...mine, shared: false, supplied: null }, { ...agents, shared: true, supplied: null }, { ...suiteNote, shared: false, supplied: null }], new Set()).length, 0);
  assert.deepEqual(aside(root), []);
});

test("a pass asks about five pairs at most, and a pair that was asked about is not asked about again", async () => {
  const { root, state } = await setup();
  twice(root, 7);
  const pairs = () => JSON.parse(state.asked.at(-1).messages[1].content).pairs.length;
  assert.equal(UPKEEP_CHANGES, 5);
  assert.equal((await memoryMerge()).offered, 5); assert.equal(pairs(), 5);
  // The five that were asked about are remembered; two are left for the next pass.
  assert.equal((await memoryMerge()).offered, 2); assert.equal(pairs(), 2);
  assert.equal((await memoryMerge()).offered, 0);
  assert.equal(state.asked.length, 2);
});

test("after the day's rules the step asks about what is left of five changes", async () => {
  const { root, state } = await setup();
  twice(root, 4);
  const moved = count => Array.from({ length: count }, (_, index) => ({ id: `moved ${index}`, botId: "spark", reason: "duplicate", keptId: "" }));
  memoryMergeIfDue(moved(5)); await memoryMergeSettled();
  assert.equal(state.asked.length, 0, "the rules used the day's five changes");
  memoryMergeIfDue(moved(3)); await memoryMergeSettled();
  assert.equal(JSON.parse(state.asked[0].messages[1].content).pairs.length, 2);
  memoryMergeIfDue(null); await memoryMergeSettled();
  assert.equal(state.asked.length, 1, "no pass of the upkeep on this tick, no request");
});

test("it is off unless the user turns it on, and does not ask while the upkeep is off, work without the user is paused or its hour is full", async () => {
  const { root, state } = await setup(whole);
  suite(root);
  const asks = async (settings, tick = {}) => {
    saveHarnessSettings({ ...harnessSettings(), mergeSimilarNotes: true, adjustFromExperience: true, ...settings });
    memoryMergeIfDue([], Date.now(), tick); await memoryMergeSettled();
    return state.asked.length;
  };
  saveHarnessSettings({ ...harnessSettings(), mergeSimilarNotes: undefined });
  assert.equal(harnessSettings().mergeSimilarNotes, false, "off unless turned on");
  assert.equal(await asks({ mergeSimilarNotes: false }), 0);
  assert.equal(await asks({ adjustFromExperience: false }), 0, "the upkeep's own switch is off");
  assert.equal(await asks({}, { paused: true }), 0);
  assert.equal(await asks({}, { limitReached: true }), 0);
  assert.deepEqual([kept(root).length, aside(root)], [2, []]);
  assert.equal(await asks({}), 1);
  assert.equal(aside(root).length, 2);
});

test("it never asks a model that would have to load, a bot without its own model, or while a run is working", async () => {
  const { root, state, provider } = await setup(whole);
  suite(root);
  const skipped = async () => { clearModelListings(); return [(await memoryMerge()).skipped, state.asked.length, aside(root).length]; };
  // The server on this machine lists the model as asleep, as not started, or not at all: a request would make it load.
  for (const status of ["sleeping", "unloaded", "loading"]) {
    state.models = [{ id: "merge-model", status: { value: status } }];
    assert.deepEqual(await skipped(), ["model-not-loaded", 0, 0], status);
  }
  state.models = [{ id: "another-model" }];
  assert.deepEqual(await skipped(), ["model-not-loaded", 0, 0]);
  state.models = [{ id: "merge-model" }];
  // An Ollama server lists what is installed, not what is loaded.
  process.env.LLM_TEST_TYPE = "ollama";
  assert.deepEqual(await skipped(), ["model-not-loaded", 0, 0]);
  process.env.LLM_TEST_TYPE = "openai";
  // A bot that has no connection and model of its own is not asked through someone else's.
  saveBot({ ...getBot("spark"), endpoint: "", model: "" });
  assert.deepEqual(await skipped(), ["bot-has-no-model", 0, 0]);
  saveBot({ ...getBot("spark"), endpoint: "test", model: "merge-model" });
  // A run is working: the model is the user's now.
  const chat = createConversation("A chat", "spark"), entry = beginRun(chat.id, root, "test", "merge-model");
  cleanups.push(() => entry.dispose());
  assert.deepEqual(await skipped(), ["run-working", 0, 0]);
  finishRun(entry.run.id, "completed"); entry.dispose();
  // The server is down: its list cannot be read.
  await provider.close();
  assert.deepEqual(await skipped(), ["model-not-loaded", 0, 0]);
});

test("where one bot's model cannot answer now, another bot's pairs are asked about", async () => {
  const { root, state } = await setup(() => ({ merged: [{ pair: 1, text: "The rockets land on the pad again!" }] }));
  suite(root); learned(root, "Suite again", "The suite runs with node scripts/test.mjs! It takes about seven minutes?");
  const elonChat = createConversation("Elon's chat", "researcher");
  learned(root, "Landing", "Rockets land on the pad again.", elonChat, "researcher"); learned(root, "Landing again", "The rockets land on the pad again!", elonChat, "researcher");
  // Spark has the pair first in line, but its model is not the one the server has loaded.
  saveBot({ ...getBot("spark"), endpoint: "test", model: "unloaded-model" });
  saveBot({ ...getBot("researcher"), endpoint: "test", model: "merge-model" });
  assert.deepEqual(await memoryMerge(), { botId: "researcher", offered: 1, merged: 1, refused: {} });
  assert.equal(state.asked[0].model, "merge-model");
  assert.deepEqual([aside(root, "researcher").map(([key, reason]) => [key, reason]), aside(root)], [[["Landing", "merged"]], []]);
});

test("the scheduler's tick: the day's rules first, then one request, counted in the hour of work without the user", async () => {
  const { root, state } = await setup(whole);
  suite(root);
  learned(root, "Units", "The user prefers metric units."); learned(root, "Measurement", "the user prefers  metric units");
  const now = Date.now() + UPKEEP_FIRST_MS + 60_000;
  globalThis.sparkMemoryUpkeepStart = now - UPKEEP_FIRST_MS - 1;
  tickTasks(now); await memoryMergeSettled();
  assert.deepEqual(aside(root).map(([key, reason]) => [key, reason]), [["Running tests", "merged"], ["Suite", "merged"], ["Units", "duplicate"]]);
  assert.equal(state.asked.length, 1);
  assert.equal(autonomyState().requestsLastHour, 1, "the request counts as work without the user");
  // Within the day there is no further pass and no further request.
  tickTasks(now + 3_600_000); await memoryMergeSettled();
  assert.equal(state.asked.length, 1);
});

test("the setting is saved by the settings route as a switch, and an older client keeps the saved choice", async () => {
  await setup();
  saveHarnessSettings({ ...harnessSettings(), mergeSimilarNotes: false });
  const save = async body => settingsRoutePost(await withSettingsRevision(new Request("http://localhost/api/agent-settings",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })));
  const base = () => ({ ...harnessSettings(), maxOutputTokens: 512 });
  assert.equal((await save({ ...base(), mergeSimilarNotes: true })).status, 200);
  assert.equal(harnessSettings().mergeSimilarNotes, true);
  const { mergeSimilarNotes: _omitted, ...older } = base();
  assert.equal((await save(older)).status, 200);
  assert.equal(harnessSettings().mergeSimilarNotes, true);
  assert.equal((await save({ ...base(), mergeSimilarNotes: "yes" })).status, 400);
  assert.equal(harnessSettings().mergeSimilarNotes, true);
});
