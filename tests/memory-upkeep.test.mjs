// The daily upkeep of a bot's memory (lib/memory/memoryUpkeep.ts): notes that repeat another, and notes no run was given
// in a scope that is filling up, are set aside in an archive, never deleted, and Settings puts them back.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb, createConversation, db, deleteConversation, finishRun } from "../lib/storage/db.ts";
import { anyRunWorking, archiveAgentMemory, discardArchivedMemory, forgetConversationMemories, lastMemoryUpkeep, listAgentMemories, listArchivedMemories,
  memoryUpkeepNotes, putAgentMemory, restoreAgentMemory } from "../lib/memory/agentMemory.ts";
import { UPKEEP_CHANGES, UPKEEP_EVERY_MS, UPKEEP_FIRST_MS, UPKEEP_FULL, UPKEEP_UNUSED_DAYS, memoryUpkeep, memoryUpkeepIfDue, sameWords, upkeepChanges }
  from "../lib/memory/memoryUpkeep.ts";
import { shareProjectKnowledge } from "../lib/memory/projectKnowledge.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { GET, POST } from "../app/api/agent-memory/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const done of cleanups.splice(0).reverse()) done();
  closeDb();
  delete globalThis.__sparkChatAttention; delete globalThis.sparkMemoryUpkeepNext; delete globalThis.sparkMemoryUpkeepStart;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

const DAY = 86_400_000, NOW = 1_800_000_000_000;
let serial = 0;
/** A note as the upkeep reads it: the agent's, in one workspace, written long ago and never supplied, unless said otherwise. */
const note = (value, fields = {}) => {
  const id = fields.id ?? `n${String(++serial).padStart(4, "0")}`;
  return { id, bot_id: "spark", scope: "c:\\work", key: `key ${id}`, value, author: "agent", source_conversation_id: null, source_message_id: null,
    created: NOW - 200 * DAY, updated: NOW - 200 * DAY, shared: false, supplied: null, ...fields };
};
const fresh = (count, fields = {}) => Array.from({ length: count }, (_, index) => note(`A fact of its own, number ${index}, ${JSON.stringify(fields)}`, { updated: NOW - DAY, ...fields }));

test("two notes say the same when their words do: case, spacing and closing punctuation are not words", () => {
  assert.equal(sameWords("  The user  prefers\nMetric units. "), sameWords("the user prefers metric units"));
  assert.equal(sameWords("Deploys run on Friday!?"), "deploys run on friday");
  assert.notEqual(sameWords("Deploys run on Friday"), sameWords("Deploys run on Fridays"));
  assert.equal(sameWords(" ... "), "");
});

test("a note that repeats another is set aside and one is kept: the user's, else a shared one, else the newest", () => {
  const older = note("The build needs Node 22.", { updated: NOW - 9 * DAY }), newer = note("the build needs node 22", { updated: NOW - DAY });
  assert.deepEqual(upkeepChanges([older, newer], NOW), [{ id: older.id, botId: "spark", reason: "duplicate", keptId: newer.id }]);
  const mine = note("The build needs Node 22.", { author: "user", updated: NOW - 300 * DAY });
  assert.deepEqual(upkeepChanges([older, newer, mine], NOW).map(change => [change.id, change.keptId]), [[older.id, mine.id], [newer.id, mine.id]],
    "the user's own note is the one kept, however old");
  const shared = note("The build needs Node 22.", { shared: true, updated: NOW - 300 * DAY });
  assert.deepEqual(upkeepChanges([newer, shared], NOW).map(change => [change.id, change.keptId]), [[newer.id, shared.id]]);
  // Never the user's note, never a shared one, whatever they repeat.
  assert.deepEqual(upkeepChanges([mine, note("The build needs Node 22.", { author: "user" }), shared, note("The build needs Node 22.", { shared: true })], NOW), []);
});

test("a note for all chats stands for the same note of a workspace; the same words in two workspaces or of two bots are not a repeat", () => {
  const everywhere = note("Answers are in Czech.", { scope: "global" }), here = note("Answers are in Czech."), there = note("answers are in czech", { scope: "c:\\other" });
  assert.deepEqual(upkeepChanges([here, there, everywhere], NOW).map(change => [change.id, change.keptId]).sort(), [[here.id, everywhere.id], [there.id, everywhere.id]]);
  assert.deepEqual(upkeepChanges([here, there], NOW), [], "each workspace keeps its own");
  assert.deepEqual(upkeepChanges([here, note("Answers are in Czech.", { bot_id: "elon" })], NOW), [], "each bot keeps its own");
});

test("in a scope that holds seventy notes, the ones no run was given for sixty days are set aside, the longest unused first", () => {
  assert.deepEqual([UPKEEP_FULL, UPKEEP_UNUSED_DAYS, UPKEEP_CHANGES], [70, 60, 5], "the numbers the app and the documents state");
  const old = note("Old and never supplied."), suppliedLongAgo = note("Old, supplied long ago.", { supplied: NOW - 100 * DAY });
  const suppliedLately = note("Old, supplied last week.", { supplied: NOW - 7 * DAY }), mine = note("Old, and mine.", { author: "user" });
  assert.deepEqual(upkeepChanges([...fresh(66), old, suppliedLongAgo, suppliedLately, mine], NOW), [{ id: old.id, botId: "spark", reason: "unused", keptId: "" }],
    "seventy notes: one goes, the one unused longest; a note supplied last week and the user's stay");
  assert.deepEqual(upkeepChanges([...fresh(65), old, suppliedLongAgo, suppliedLately, mine], NOW), [], "sixty-nine notes: there is room, nothing is moved");
  assert.deepEqual(upkeepChanges([...fresh(68), old, suppliedLongAgo, suppliedLately, mine], NOW).map(change => change.id), [old.id, suppliedLongAgo.id],
    "seventy-two notes and two that are unused: both go, and the scope is still not under seventy; nothing else is taken");
  assert.deepEqual(upkeepChanges([...fresh(80)], NOW), [], "a full scope of notes in use is left alone");
  assert.deepEqual(upkeepChanges([...fresh(69, { scope: "global" }), old], NOW), [], "each scope is counted by itself");
});

test("a pass moves five notes at most, repeats before unused ones", () => {
  const repeats = Array.from({ length: 4 }, () => note("One fact said five times.")), kept = note("One fact said five times.", { updated: NOW - DAY });
  const unused = Array.from({ length: 6 }, (_, index) => note(`Unused fact ${index}.`));
  const changes = upkeepChanges([...fresh(70), ...repeats, kept, ...unused], NOW);
  assert.deepEqual(changes.map(change => change.reason), ["duplicate", "duplicate", "duplicate", "duplicate", "unused"]);
});

function setup() {
  useProvider("http://127.0.0.1:1/v1");
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env") });
  const notices = [];
  globalThis.__sparkChatAttention = item => notices.push(item);
  return { root: temp.path, notices };
}
/** A note the agent wrote in a chat, as memory_put saves it. */
const learned = (root, key, value, chat = createConversation("PRIVATE chat", "spark"), scope = "workspace") =>
  putAgentMemory({ scope, key, value }, root, { conversationId: chat.id });
const keys = (root, bot = "spark") => listAgentMemories(root, "", bot).map(item => item.key).sort();
const post = body => POST(new Request("http://localhost/api/agent-memory", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));

test("a note set aside is the note as it was, and Restore puts it back unchanged", () => {
  const { root } = setup(), chat = createConversation("PRIVATE chat", "spark");
  const saved = learned(root, "Node version", "The build needs Node 22.", chat);
  assert.equal(archiveAgentMemory(saved.id, "unused", "", 5), true);
  assert.deepEqual(keys(root), []);
  const [archived] = listArchivedMemories(root);
  assert.deepEqual({ ...archived }, { ...saved, archived: 5, reason: "unused", kept_id: "" });
  assert.deepEqual({ ...restoreAgentMemory(saved.id, root) }, { ...saved }, "id, words, dates and source chat are as they were");
  assert.deepEqual([keys(root), listArchivedMemories(root)], [["Node version"], []]);
  assert.match(readFileSync(join(root, "agent", "bots", "spark", "MEMORY.md"), "utf8"), /## Node version/);
  assert.equal(archiveAgentMemory("no-such-note", "unused"), false);
});

test("only a note the agent wrote, without a copy in project knowledge, can be set aside", () => {
  const { root } = setup();
  const mine = putAgentMemory({ scope: "workspace", key: "Mine", value: "I prefer short answers." }, root);
  const sharedNote = learned(root, "Shared", "The release branch is main.");
  shareProjectKnowledge(root, { botId: "spark", noteId: sharedNote.id, expectedUpdated: sharedNote.updated });
  assert.equal(archiveAgentMemory(mine.id, "duplicate"), false); assert.equal(archiveAgentMemory(sharedNote.id, "duplicate"), false);
  assert.deepEqual([keys(root), listArchivedMemories(root)], [["Mine", "Shared"], []]);
  assert.deepEqual(memoryUpkeepNotes().map(item => [item.key, item.author, item.shared]).sort(), [["Mine", "user", false], ["Shared", "agent", true]]);
});

test("Restore overwrites nothing: it is refused while a note of that name exists or the scope is full, and the note stays set aside", () => {
  const { root } = setup(), saved = learned(root, "Node version", "The build needs Node 22.");
  archiveAgentMemory(saved.id, "duplicate");
  const again = learned(root, "Node version", "The build needs Node 24.");
  assert.throws(() => restoreAgentMemory(saved.id, root), /A note named "Node version" exists now/);
  assert.equal(listArchivedMemories(root).length, 1);
  db().prepare("DELETE FROM agent_memories WHERE id=?").run(again.id);
  for (let index = 0; index < 100; index++) putAgentMemory({ scope: "workspace", key: `Filler ${index}`, value: `Fact ${index}.` }, root);
  assert.throws(() => restoreAgentMemory(saved.id, root), /memory scope is full/);
  assert.throws(() => restoreAgentMemory(saved.id, root, "elon"), /no longer set aside/, "another bot's archive is not this bot's");
  assert.deepEqual(discardArchivedMemory(saved.id, root), { discarded: saved.id });
  assert.throws(() => discardArchivedMemory(saved.id, root), /no longer set aside/);
});

test("a note whose chat was deleted meanwhile comes back without a source, and a chat forgotten on purpose takes its set-aside notes with it", () => {
  const { root } = setup(), kept = createConversation("PRIVATE kept", "spark"), forgotten = createConversation("PRIVATE forgotten", "spark");
  const fromKept = learned(root, "From a deleted chat", "The staging server is blue.", kept), fromForgotten = learned(root, "To forget", "The password hint is the cat.", forgotten);
  const other = createConversation("PRIVATE other", "spark"), fromOther = learned(root, "Also to forget", "The cat is called Tom.", other);
  for (const item of [fromKept, fromForgotten, fromOther]) archiveAgentMemory(item.id, "unused");
  deleteConversation(kept.id);
  assert.equal(restoreAgentMemory(fromKept.id, root).source_conversation_id, null);
  deleteConversation(forgotten.id, { forgetMemories: true });
  assert.equal(forgetConversationMemories([other.id]), 1, "none of its notes is in use, and the one that was set aside is forgotten with it");
  assert.deepEqual(listArchivedMemories(root), []);
});

test("when a note was last supplied to a run is read from the runs' recall records", () => {
  const { root } = setup(), chat = createConversation("PRIVATE chat", "spark"), saved = learned(root, "Supplied", "The linter is strict.", chat);
  const never = learned(root, "Never", "The linter is lenient on tests.", chat);
  for (const at of [1000, 3000, 2000]) {
    const entry = beginRun(chat.id, root, "test", "test-model"); cleanups.push(() => entry.dispose());
    db().prepare("INSERT INTO agent_memory_activity(run_id,bot_id,recall) VALUES (?,?,?)").run(entry.run.id, "spark", JSON.stringify({ ids: [saved.id, "procedure:x:1"], at }));
    assert.equal(anyRunWorking(), true);
    finishRun(entry.run.id, "completed"); entry.dispose();
  }
  assert.equal(anyRunWorking(), false);
  const read = Object.fromEntries(memoryUpkeepNotes().map(item => [item.id, item.supplied]));
  assert.deepEqual([read[saved.id], read[never.id]], [3000, null]);
});

test("a pass sets the repeats aside, writes the memory file again and tells the user; a pass with nothing to do is silent", () => {
  const { root, notices } = setup();
  const first = learned(root, "Units", "The user prefers metric units."), second = learned(root, "Measurement", "the user prefers  metric units");
  learned(root, "Language", "Answers are in Czech.");
  const now = Date.now() + 1000;
  assert.deepEqual(memoryUpkeep(now), [{ id: first.id, botId: "spark", reason: "duplicate", keptId: second.id }]);
  assert.deepEqual([keys(root), listArchivedMemories(root).map(item => [item.key, item.reason, item.kept_id, item.archived])],
    [["Language", "Measurement"], [["Units", "duplicate", second.id, now]]]);
  assert.ok(!readFileSync(join(root, "agent", "bots", "spark", "MEMORY.md"), "utf8").includes("## Units"));
  assert.deepEqual(notices, [{ kind: "self_adjusted", title: "Relay set aside 1 note of memory",
    reason: "1 note that repeated another. Nothing was deleted: Settings > Identity & memory puts a note back." }]);
  assert.ok(!JSON.stringify(notices).includes("metric"), "the notice holds no word of a note");
  assert.equal(lastMemoryUpkeep(), now);
  assert.deepEqual(memoryUpkeep(now + 1), []);
  assert.equal(notices.length, 1);
});

test("the tick goes through memory once a day, in a quiet moment, and not at all while the switch is off or work without the user is paused", () => {
  const { root } = setup(), chat = createConversation("PRIVATE chat", "spark");
  const repeat = (key, value) => { learned(root, `${key} a`, value, chat); learned(root, `${key} b`, value, chat); };
  repeat("One", "The first fact.");
  // The app's run began at `begun`; `start` is past its first ten minutes. A tick forgets what the last one planned, as a restart would.
  const begun = Date.now() + 10_000, start = begun + UPKEEP_FIRST_MS, tick = (at, options) => { delete globalThis.sparkMemoryUpkeepNext; memoryUpkeepIfDue(at, options); };
  memoryUpkeepIfDue(begun); memoryUpkeepIfDue(start - 1);
  assert.deepEqual([listArchivedMemories(root).length, lastMemoryUpkeep()], [0, 0], "not in the first ten minutes of the app's run");
  // A run is working: not now.
  const entry = beginRun(chat.id, root, "test", "test-model"); cleanups.push(() => entry.dispose());
  tick(start);
  assert.equal(listArchivedMemories(root).length, 0);
  finishRun(entry.run.id, "completed"); entry.dispose();
  tick(start + 1000, { paused: true });
  saveHarnessSettings({ ...harnessSettings(), adjustFromExperience: false });
  tick(start + 2000);
  assert.deepEqual([listArchivedMemories(root).length, lastMemoryUpkeep()], [0, 0], "paused, then switched off: nothing was moved and no pass is recorded");
  saveHarnessSettings({ ...harnessSettings(), adjustFromExperience: true });
  tick(start + 3000);
  assert.deepEqual([listArchivedMemories(root).length, lastMemoryUpkeep()], [1, start + 3000]);
  // Within the day nothing more is moved, also after a restart (the date is stored); a day later the next pass runs.
  repeat("Two", "The second fact.");
  tick(start + 3000 + UPKEEP_EVERY_MS - 1);
  assert.equal(listArchivedMemories(root).length, 1);
  memoryUpkeepIfDue(start + 3000 + UPKEEP_EVERY_MS - 1);
  tick(start + 3000 + UPKEEP_EVERY_MS);
  assert.equal(listArchivedMemories(root).length, 2);
});

test("Settings lists what was set aside for the bot and puts a note back or deletes it", async () => {
  const { root } = setup();
  const first = learned(root, "Units", "The user prefers metric units."), second = learned(root, "Measurement", "The user prefers metric units.");
  const elon = putAgentMemory({ scope: "workspace", key: "Elon's", value: "Rockets are reusable." }, root, undefined, "elon");
  memoryUpkeep(Date.now() + 1000);
  const page = async bot => (await (await GET(new Request(`http://localhost/api/agent-memory?botId=${bot}`))).json()).archived;
  assert.deepEqual([(await page("spark")).map(item => [item.key, item.reason]), await page("elon")], [[["Units", "duplicate"]], []]);
  assert.equal((await post({ action: "restore-note", id: first.id, botId: "elon" })).status, 400, "not another bot's");
  const restored = await post({ action: "restore-note", id: first.id });
  assert.deepEqual([restored.status, (await restored.json()).note.key, keys(root)], [200, "Units", ["Measurement", "Units"]]);
  archiveAgentMemory(second.id, "duplicate", first.id);
  assert.equal((await post({ action: "discard-note", id: second.id })).status, 200);
  assert.deepEqual([await page("spark"), keys(root), keys(root, "elon")], [[], ["Units"], [elon.key]]);
  assert.ok(existsSync(join(root, "agent", "MEMORY.md")));
});
