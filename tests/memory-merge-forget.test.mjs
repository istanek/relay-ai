// Forgetting what a chat taught when its notes were merged with another chat's (review of 2026-12-18, finding 6).
// The memory upkeep's model step makes one note of two (lib/memory/memoryMerge.ts). That note kept only the newer
// chat as its source, so "Delete and forget" of the other chat left its sentences in the bot's memory, in project
// knowledge copied from the note, in the exported memory files and in the backups. A merged note now has every chat
// it was merged from on record (agent_memory_sources in lib/storage/db.ts), and forgetting any of them removes it.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, db, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { archiveAgentMemory, conversationMemories, discardArchivedMemory, exportAgentMemories, forgetAgentMemory, forgetConversationMemories,
  listAgentMemories, listArchivedMemories, mergeAgentMemories, putAgentMemory, recordAgentJournal, restoreAgentMemory } from "../lib/memory/agentMemory.ts";
import { memoryMerge, memoryMergeSettled } from "../lib/memory/memoryMerge.ts";
import { listProjectKnowledge, shareProjectKnowledge } from "../lib/memory/projectKnowledge.ts";
import { clearModelListings } from "../lib/models/modelAvailability.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { backupDatabase, backupFolder, restoreDatabase, settleBackupRemoval } from "../lib/storage/dbBackup.ts";
import { resumeDeletionCleanup } from "../lib/storage/deletionOutbox.ts";
import { DELETE, GET } from "../app/api/conversations/[id]/route.ts";
import { POST as memoryRoute } from "../app/api/agent-memory/route.ts";

const original = { ...process.env }, cleanups = [];
let temp;
afterEach(async () => {
  await memoryMergeSettled(); await settleBackupRemoval();
  for (const done of cleanups.splice(0)) await done();
  clearModelListings(); delete globalThis.__sparkChatAttention;
  for (const state of globalThis.sparkDeletionOutbox?.values() ?? []) { await state.work; clearTimeout(state.timer); }
  globalThis.sparkDeletionOutbox?.clear();
  clearTimeout(globalThis.sparkBackupRemovalRetry?.timer);
  delete globalThis.sparkBackupRemoval; delete globalThis.sparkBackupRemovalRetry;
  closeDb(); temp?.cleanup(); temp = null;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  closeDb(); temp = tempWorkspace(); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "chat.db"), SPARK_AGENT_HOME: join(temp.path, "agent"),
    AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env") });
  return temp.path;
}

// What each chat taught has one sentence no other chat's note has.
const A_ONLY = "Lint runs with npx eslint.", B_ONLY = "It takes about seven minutes.", C_ONLY = "Types are checked with tsc.";
const FROM_A = `Run the suite with node scripts/test.mjs. The whole suite takes about seven minutes. ${A_ONLY}`;
const FROM_B = `The suite runs with node scripts/test.mjs. ${B_ONLY}`;
const FROM_C = `Run the suite with node scripts/test.mjs. ${C_ONLY}`;
/** The note that stands for A's and B's, and the one that stands for it and C's: each made of their own sentences. */
const BOTH = `The suite runs with node scripts/test.mjs. ${B_ONLY} ${A_ONLY}`, ALL = `${BOTH} ${C_ONLY}`;

/** A note the agent wrote in a chat, as memory_put saves it. */
const learned = (root, key, value, chat, bot = "spark") => putAgentMemory({ scope: "workspace", key, value }, root, { conversationId: chat.id }, bot);
const kept = (root, bot = "spark") => listAgentMemories(root, "", bot).map(item => [item.key, item.value]).sort();
const aside = (root, bot = "spark") => listArchivedMemories(root, bot).map(item => [item.key, item.reason, item.kept_id]).sort();

/** Chat A taught the older note and chat B the newer; the upkeep's model step made one note of the two. */
function pair(root, bot = "spark") {
  const chatA = createConversation("PRIVATE chat A", bot), chatB = createConversation("PRIVATE chat B", bot);
  const a = learned(root, "Running tests", FROM_A, chatA, bot), b = learned(root, "Suite", FROM_B, chatB, bot);
  const merged = mergeAgentMemories(b, a, { key: "Suite / Running tests", value: BOTH });
  assert.equal(merged.value, BOTH);
  return { chatA, chatB, a, b, merged };
}
/** As pair, and then chat C taught a third note that the next pass merged with the merged one. */
function twice(root) {
  const first = pair(root), chatC = createConversation("PRIVATE chat C", "spark"), c = learned(root, "Types", FROM_C, chatC);
  const again = mergeAgentMemories(c, first.merged, { key: "Types / Suite / Running tests", value: ALL });
  assert.equal(again.value, ALL);
  return { ...first, chatC, c, again };
}

/** The chat is deleted through the route, as the delete dialog does; the files and the backups are done after its answer. */
async function remove(id, query = "?forget=1") {
  const response = await DELETE(new Request(`http://localhost/api/conversations/${id}${query}`, { method: "DELETE" }), { params: Promise.resolve({ id }) });
  assert.equal(response.status, 200);
  const body = await response.json();
  await resumeDeletionCleanup(); await settleBackupRemoval();
  return body;
}
/** What the delete dialog is told that a chat taught. */
const taught = async id => (await GET(new Request(`http://localhost/api/conversations/${id}?memories=1`), { params: Promise.resolve({ id }) })).json();

const tablesHolding = (handle, text) => handle.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'session_fts%' AND name NOT LIKE 'sqlite_%'").all()
  .map(row => row.name).filter(table => JSON.stringify(handle.prepare(`SELECT * FROM "${table}"`).all()).includes(text)).map(table => `table ${table}`).sort();
/**
 * Every place a sentence of a note can be read from: the bot's memory, the notes set aside (Settings > Identity &
 * memory), project knowledge, the exported memory files, and any table of the database.
 */
function readable(root, text, bot = "spark") {
  const places = [];
  if (listAgentMemories(root, "", bot).some(item => item.value.includes(text))) places.push("memory");
  if (listArchivedMemories(root, bot).some(item => item.value.includes(text))) places.push("set aside");
  if (listProjectKnowledge(root).some(item => item.content.includes(text))) places.push("project knowledge");
  for (const file of ["MEMORY.md", `bots/${bot}/MEMORY.md`]) {
    const path = join(root, "agent", file);
    if (existsSync(path) && readFileSync(path, "utf8").includes(text)) places.push(file);
  }
  return [...places, ...tablesHolding(db(), text)];
}
/** A backup, or any database file, as its bytes: what a restore or a reader of the file could get at. */
const fileHolds = (file, text) => readFileSync(file).includes(text);

test("the review's case, through the model step: the bot's model merges two chats' notes, and forgetting the older chat leaves none of its sentences", async () => {
  const root = setup();
  // A model server on this machine that lists the bot's model and answers with the text that stands for both notes.
  const provider = await fakeProvider(async (_body, response, _count, request) => {
    if (request.method === "GET") return void response.end(JSON.stringify({ data: [{ id: "merge-model" }] }));
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ merged: [{ pair: 1, text: BOTH }] }) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 300, completion_tokens: 60 } }));
  }, { metadata: true });
  cleanups.push(() => provider.close());
  process.env.LLM_TEST_URL = provider.url;
  saveBot({ ...getBot("spark"), endpoint: "test", model: "merge-model" });
  globalThis.__sparkChatAttention = () => {};
  const chatA = createConversation("PRIVATE chat A", "spark"), chatB = createConversation("PRIVATE chat B", "spark");
  learned(root, "Running tests", FROM_A, chatA); learned(root, "Suite", FROM_B, chatB);
  assert.deepEqual(await memoryMerge(Date.now() + 1000), { botId: "spark", offered: 1, merged: 1, refused: {} });
  assert.deepEqual(kept(root).map(([, value]) => value), [BOTH]);
  assert.deepEqual(readable(root, A_ONLY), ["memory", "set aside", "MEMORY.md", "bots/spark/MEMORY.md", "table agent_memories", "table agent_memory_archive"]);

  const body = await remove(chatA.id);
  assert.deepEqual(readable(root, A_ONLY), [], "the sentence only the deleted chat taught is gone from memory, the archive and the files");
  assert.equal(body.forgotten, 2, "the merged note and the chat's own note in the archive");
  assert.deepEqual([kept(root), aside(root)], [[["Suite", FROM_B]], []]);
});

test("forgetting the older chat of a merged note removes the note, and the newer chat's own note comes back as it was", async () => {
  const root = setup(), { chatA, a, b, merged } = pair(root);
  exportAgentMemories();
  assert.deepEqual([merged.source_conversation_id, aside(root)], [b.source_conversation_id, [["Running tests", "merged", merged.id], ["Suite", "merged", merged.id]]]);
  assert.deepEqual(readable(root, A_ONLY), ["memory", "set aside", "MEMORY.md", "bots/spark/MEMORY.md", "table agent_memories", "table agent_memory_archive"],
    "before: the sentence only chat A taught is in the merged note, whose source is chat B, and in A's own note in the archive");

  const body = await remove(chatA.id);
  assert.deepEqual(readable(root, A_ONLY), [], "no sentence of chat A's can be read again");
  assert.equal(body.forgotten, 2, "the merged note and chat A's own note that was set aside for it");
  // What chat B taught is not lost with the merged note: its own note returns from the archive as it was.
  assert.deepEqual([kept(root), aside(root)], [[["Suite", FROM_B]], []]);
  assert.deepEqual({ ...listAgentMemories(root, "", "spark")[0] }, { ...b }, "id, words, dates and source chat are as they were");
  assert.match(readFileSync(join(root, "agent", "bots", "spark", "MEMORY.md"), "utf8"), /## Suite\n/);
  assert.equal(listArchivedMemories(root).some(item => item.id === a.id), false);
  assert.deepEqual(db().prepare("PRAGMA foreign_key_check").all(), []);
});

test("forgetting the newer chat removes the merged note too, and the older chat's own note comes back", async () => {
  const root = setup(), { chatA, chatB, a } = pair(root);
  exportAgentMemories();
  assert.deepEqual(readable(root, B_ONLY).slice(0, 2), ["memory", "set aside"]);
  const body = await remove(chatB.id);
  assert.deepEqual(readable(root, B_ONLY), []);
  assert.equal(body.forgotten, 2);
  assert.deepEqual([kept(root), aside(root)], [[["Running tests", FROM_A]], []]);
  assert.deepEqual({ ...listAgentMemories(root, "", "spark")[0] }, { ...a });
  assert.equal(listAgentMemories(root, "", "spark")[0].source_conversation_id, chatA.id);
});

test("a note merged twice goes with any of its three chats, and what the other two taught comes back", async () => {
  const cases = [
    { forget: "chatA", gone: A_ONLY, memory: [["Suite", FROM_B], ["Types", FROM_C]], archive: () => [] },
    { forget: "chatB", gone: B_ONLY, memory: [["Running tests", FROM_A], ["Types", FROM_C]], archive: () => [] },
    // Chat C taught only the last note: the note merged from A's and B's stands again, with their notes set aside for it.
    { forget: "chatC", gone: C_ONLY, memory: [["Suite / Running tests", BOTH]],
      archive: made => [["Running tests", "merged", made.merged.id], ["Suite", "merged", made.merged.id]] },
  ];
  for (const item of cases) {
    const root = setup(), made = twice(root);
    assert.deepEqual([kept(root), aside(root).map(([key]) => key).sort()], [[["Types / Suite / Running tests", ALL]], ["Running tests", "Suite", "Suite / Running tests", "Types"]]);
    await remove(made[item.forget].id);
    assert.deepEqual(readable(root, item.gone), [], `${item.forget}: nothing it taught can be read again`);
    assert.deepEqual([kept(root), aside(root)], [item.memory, item.archive(made)], item.forget);
    if (item.forget !== "chatC") continue;
    // The record of a merged note is kept while the note is set aside and when it returns: chat A is still one of its chats.
    await remove(made.chatA.id);
    assert.deepEqual(readable(root, A_ONLY), []);
    assert.deepEqual([kept(root), aside(root)], [[["Suite", FROM_B]], []]);
  }
});

test("the delete dialog is told of the merged note for either of its chats", async () => {
  const root = setup(), { chatA, chatB, a, merged } = pair(root);
  assert.deepEqual(await taught(chatA.id), { memories: 2, keys: ["Suite / Running tests", "Running tests"] });
  assert.deepEqual(await taught(chatB.id), { memories: 2, keys: ["Suite / Running tests", "Suite"] });
  // A's own note is deleted from the archive: the merged note still holds A's sentence, so the dialog still offers to forget it.
  discardArchivedMemory(a.id, root);
  assert.deepEqual(await taught(chatA.id), { memories: 1, keys: ["Suite / Running tests"] });
  // The user forgets the merged note itself: nothing of chat A is left to offer, and no record of the note stays behind.
  forgetAgentMemory(merged.id, root, merged.updated);
  assert.deepEqual([await taught(chatA.id), conversationMemories([chatB.id]).map(item => item.key)], [{ memories: 0, keys: [] }, ["Suite"]]);
  assert.equal(db().prepare("SELECT count(*) AS n FROM agent_memory_sources").get().n, 0);
});

test("where one note already said it all it is its own chat's: forgetting the other chat leaves it, and forgetting its chat brings the other back", async () => {
  const notes = root => {
    const chatA = createConversation("PRIVATE chat A", "spark"), chatB = createConversation("PRIVATE chat B", "spark");
    const other = learned(root, "Czech", "Answers are in Czech.", chatA), whole = learned(root, "Language", "The answers are in Czech language.", chatB);
    assert.equal(mergeAgentMemories(whole, other, { keep: whole.id }).id, whole.id);
    return { chatA, chatB, whole };
  };
  let root = setup(), made = notes(root);
  assert.equal((await remove(made.chatA.id)).forgotten, 1);
  assert.deepEqual([kept(root), aside(root)], [[["Language", "The answers are in Czech language."]], []]);
  assert.deepEqual({ ...listAgentMemories(root, "", "spark")[0] }, { ...made.whole }, "no text of chat A is in the note that was kept");
  root = setup(); made = notes(root);
  assert.equal((await remove(made.chatB.id)).forgotten, 1);
  assert.deepEqual([kept(root), aside(root)], [[["Czech", "Answers are in Czech."]], []]);
});

test("project knowledge copied from a merged note, and the bot's exported memory files, go with either chat", async () => {
  const root = setup(), { chatA, merged } = pair(root, "researcher");
  const copy = shareProjectKnowledge(root, { botId: "researcher", noteId: merged.id, expectedUpdated: merged.updated });
  exportAgentMemories("researcher");
  assert.equal(copy.content, BOTH);
  assert.deepEqual(readable(root, A_ONLY, "researcher"), ["memory", "set aside", "project knowledge", "MEMORY.md", "bots/researcher/MEMORY.md",
    "table agent_memories", "table agent_memory_archive", "table project_knowledge"]);
  assert.equal((await taught(chatA.id)).memories, 3, "the merged note, its copy and A's own note");
  const body = await remove(chatA.id);
  assert.deepEqual(readable(root, A_ONLY, "researcher"), []);
  assert.equal(body.forgotten, 3);
  assert.deepEqual([listProjectKnowledge(root), kept(root, "researcher")], [[], [["Suite", FROM_B]]]);
  assert.match(readFileSync(join(root, "agent", "bots", "researcher", "MEMORY.md"), "utf8"), /## Suite\n/);
});

test("a run's journal does not take a merged note for the run's lesson, so it keeps no sentence of another chat", async () => {
  const root = setup();
  // A run in each chat saved a note. The merged note has the source of the newer of the two: a message of chat B's run.
  const ran = title => {
    const chat = createConversation(title, "spark"), entry = beginRun(chat.id, root, "test", "test-model");
    addMessage(chat.id, "user", `A request in ${title}`, { runId: entry.run.id });
    addMessage(chat.id, "assistant", "An answer.", { runId: entry.run.id, botSnapshot: JSON.stringify({ id: "spark" }) });
    return { chat, run: entry.run, entry };
  };
  const inA = ran("PRIVATE chat A"), inB = ran("PRIVATE chat B");
  const a = putAgentMemory({ scope: "workspace", key: "Running tests", value: FROM_A }, root, { conversationId: inA.chat.id, runId: inA.run.id });
  const b = putAgentMemory({ scope: "workspace", key: "Suite", value: FROM_B }, root, { conversationId: inB.chat.id, runId: inB.run.id });
  for (const item of [inA, inB]) { finishRun(item.run.id, "completed"); item.entry.dispose(); recordAgentJournal(item.run.id); }
  const journal = () => [db().prepare("SELECT content FROM agent_journal WHERE run_id=?").get(inB.run.id).content,
    ...["history", "bots/spark/history"].map(folder => readFileSync(join(root, "agent", folder, `${inB.run.id}.md`), "utf8"))];
  assert.deepEqual(journal().map(text => text.includes(`- ${FROM_B}`)), [true, true, true], "the note the run saved is its lesson");

  const merged = mergeAgentMemories(b, a, { key: "Suite / Running tests", value: BOTH });
  assert.deepEqual([merged.source_conversation_id, merged.source_message_id], [inB.chat.id, b.source_message_id]);
  // The journal of B's run is written again after the merge, as it is when the run's lesson check ends later.
  recordAgentJournal(inB.run.id);
  assert.deepEqual(journal().map(text => text.includes(A_ONLY)), [false, false, false], "the merged note is not listed: chat A's sentence stays out of chat B's journal");
  await remove(inA.chat.id);
  assert.deepEqual([readable(root, A_ONLY), journal().map(text => text.includes(A_ONLY))], [[], [false, false, false]]);
  assert.deepEqual(kept(root), [["Suite", FROM_B]]);
});

test("a merged note that was set aside, or set aside and restored, is still forgotten with either chat", async () => {
  // Set aside as unused: forgetting A removes it from the archive. B's note stays there, because the merged note
  // that stood for it was not in use either.
  let root = setup(), made = pair(root);
  assert.equal(archiveAgentMemory(made.merged.id, "unused"), true);
  await remove(made.chatA.id);
  assert.deepEqual(readable(root, A_ONLY), []);
  assert.deepEqual([kept(root), aside(root)], [[], [["Suite", "merged", made.merged.id]]]);
  // Set aside and restored by the user: it is in memory again, and goes from there.
  root = setup(); made = pair(root);
  archiveAgentMemory(made.merged.id, "unused");
  assert.equal(restoreAgentMemory(made.merged.id, root).value, BOTH);
  await remove(made.chatA.id);
  assert.deepEqual(readable(root, A_ONLY), []);
  assert.deepEqual([kept(root), aside(root)], [[["Suite", FROM_B]], []]);
});

test("a note comes back only where Restore would put it: not over a note of its name, and not into a full scope", async () => {
  let root = setup(), made = pair(root);
  learned(root, "Suite", "The suite has four hundred files.", createConversation("PRIVATE later chat", "spark"));
  await remove(made.chatA.id);
  assert.deepEqual(readable(root, A_ONLY), []);
  assert.deepEqual([kept(root), aside(root)], [[["Suite", "The suite has four hundred files."]], [["Suite", "merged", made.merged.id]]], "B's note stays set aside, for the user to restore");
  assert.equal(listArchivedMemories(root)[0].value, FROM_B);

  // A scope with room for one note: of the two that could come back, one does and the other stays set aside.
  root = setup(); made = twice(root);
  for (let index = 0; index < 99; index++) putAgentMemory({ scope: "workspace", key: `Filler ${index}`, value: `Fact ${index}.` }, root);
  await remove(made.chatA.id);
  assert.deepEqual(readable(root, A_ONLY), []);
  const back = listAgentMemories(root, "", "spark").filter(item => !item.key.startsWith("Filler")).map(item => item.value), stayed = listArchivedMemories(root).map(item => item.value);
  assert.deepEqual([listAgentMemories(root, "", "spark").length, back.length, [...back, ...stayed].sort()], [100, 1, [FROM_C, FROM_B].sort()]);
});

test("forgetting through the memory module itself removes the merged note and writes the bot's file again", () => {
  const root = setup(), { chatA } = pair(root, "researcher");
  exportAgentMemories("researcher");
  assert.equal(forgetConversationMemories([chatA.id]), 2);
  assert.deepEqual(readable(root, A_ONLY, "researcher"), []);
  assert.deepEqual([kept(root, "researcher"), aside(root, "researcher")], [[["Suite", FROM_B]], []]);
  assert.equal(forgetConversationMemories([chatA.id]), 0, "and asking again removes nothing");
});

test("without forgetting, deleting a chat of a merged note forgets nothing, in the app and in the backups", async () => {
  const root = setup(), { chatA, chatB, merged } = pair(root);
  const backup = backupDatabase({ force: true }), copy = join(backupFolder(), backup.file);
  const before = [kept(root), aside(root)];
  const body = await remove(chatA.id, "?backups=1");
  assert.equal(body.forgotten, 0);
  assert.deepEqual([kept(root), aside(root)], before, "the merged note and both notes set aside for it stay");
  assert.deepEqual(before, [[["Suite / Running tests", BOTH]], [["Running tests", "merged", merged.id], ["Suite", "merged", merged.id]]]);
  assert.equal(listAgentMemories(root, "", "spark")[0].source_conversation_id, chatB.id);
  const saved = new DatabaseSync(copy, { readOnly: true });
  try {
    assert.deepEqual(saved.prepare("SELECT id FROM conversations").all().map(row => row.id), [chatB.id], "the chat itself is taken out of the backup");
    assert.deepEqual(saved.prepare("SELECT value FROM agent_memories").all().map(row => row.value), [BOTH]);
    assert.equal(saved.prepare("SELECT count(*) AS n FROM agent_memory_archive").get().n, 2);
  } finally { saved.close(); }
});

test("a chat deleted without forgetting is no longer one of the merged note's chats, and its own note returns when the other chat is forgotten", async () => {
  const root = setup(), { chatA, chatB, merged } = pair(root);
  const chatsOf = id => db().prepare("SELECT conversation_id FROM agent_memory_sources WHERE note_id=? ORDER BY conversation_id").all(id).map(row => row.conversation_id);
  assert.deepEqual(chatsOf(merged.id), [chatA.id, chatB.id].sort());
  await remove(chatA.id, "");
  assert.deepEqual(chatsOf(merged.id), [chatB.id], "as a note's own source is cleared when its chat is deleted");
  await remove(chatB.id);
  assert.deepEqual(readable(root, B_ONLY), []);
  // What chat A taught was kept on purpose: it stands again as its own note, without a source.
  assert.deepEqual([kept(root), aside(root)], [[["Running tests", FROM_A]], []]);
  assert.equal(listAgentMemories(root, "", "spark")[0].source_conversation_id, null);
  assert.equal(db().prepare("SELECT count(*) AS n FROM agent_memory_sources").get().n, 0);
});

test("a merged note that was rewritten in a later chat still goes with any chat it was merged from", async () => {
  // Nothing says how much of the merged text the new text keeps: in doubt, it is forgotten.
  const root = setup(), { chatA, merged } = pair(root), later = createConversation("PRIVATE later chat", "spark");
  const rewritten = putAgentMemory({ scope: "workspace", key: merged.key, value: `${BOTH} Since Friday.`, expectedUpdated: merged.updated }, root, { conversationId: later.id });
  assert.deepEqual([rewritten.id, rewritten.source_conversation_id], [merged.id, later.id]);
  assert.deepEqual((await taught(chatA.id)).keys, ["Suite / Running tests", "Running tests"]);
  await remove(chatA.id);
  assert.deepEqual(readable(root, A_ONLY), []);
  // Until the second review of this branch (2026-12-19) this said that chat B's note returned to memory. The merged
  // note was written again after the merge, so the note behind it stays set aside (the tests after the next one).
  assert.deepEqual([kept(root), aside(root)], [[], [["Suite", "merged", merged.id]]]);
});

/** What Edit in Settings > Identity & memory sends: the note keeps its name and its id and is the user's from then on, with no source chat. */
async function rewrittenInSettings(root, note, value) {
  const response = await memoryRoute(new Request("http://localhost/api/agent-memory", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "remember", scope: "workspace", key: note.key, value, expectedUpdated: note.updated, workspace: root }) }));
  assert.equal(response.status, 200);
  return (await response.json()).note;
}

test("a merged note that the user rewrote in Settings still goes with any chat it was merged from, whatever it says now", async () => {
  // The user's edit keeps the note, and so the record of its chats. A corrected word leaves chat A's sentence in it, and
  // nothing tells that from a note the user wrote anew: in doubt, both are forgotten. The delete dialog names the note first.
  const cases = [
    { words: "a word corrected", value: BOTH.replace("The suite runs", "The whole suite runs"), holdsA: true },
    { words: "the user's own words", value: "My own words: the suite is run before every merge.", holdsA: false },
  ];
  for (const item of cases) {
    const root = setup(), { chatA, merged } = pair(root);
    const mine = await rewrittenInSettings(root, merged, item.value);
    assert.deepEqual([mine.id, mine.author, mine.source_conversation_id, mine.value.includes(A_ONLY)], [merged.id, "user", null, item.holdsA], item.words);
    assert.deepEqual(await taught(chatA.id), { memories: 2, keys: ["Suite / Running tests", "Running tests"] }, `${item.words}: the dialog names the note`);
    const body = await remove(chatA.id);
    assert.equal(body.forgotten, 2, item.words);
    assert.deepEqual(readable(root, A_ONLY), [], `${item.words}: no sentence of chat A's can be read again`);
    // Until the second review of this branch (2026-12-19) this said that chat B's note returned to memory. The user
    // wrote the merged note again, so the note behind it stays set aside: the old words do not come back by themselves.
    assert.deepEqual([kept(root), aside(root)], [[], [["Suite", "merged", merged.id]]], `${item.words}: the note is gone, and what chat B taught stays in the list`);
  }
  // Without the tick the user's note stays, as every note does.
  const root = setup(), { chatA, merged } = pair(root);
  await rewrittenInSettings(root, merged, cases[1].value);
  assert.equal((await remove(chatA.id, "")).forgotten, 0);
  assert.deepEqual(kept(root), [[merged.key, cases[1].value]]);
});

/** What a later change makes of chat B's sentence in the merged note. */
const CORRECTED = "It takes about twenty minutes since the new tests.";
/** A run in a later chat writes the note again, as the memory tool does with expected_updated. */
const rewrittenLater = (root, note, value, chat = createConversation("PRIVATE later chat", "spark")) =>
  putAgentMemory({ scope: "workspace", key: note.key, value, expectedUpdated: note.updated }, root, { conversationId: chat.id });

test("a merged note changed after the merge goes with its chat, and the notes behind it stay set aside: the change is not undone", async () => {
  // The merged note stood for the notes set aside for it as the merge wrote it. A change since, by the user in Settings
  // or by a run in a later chat, may have corrected what they say. Brought back by themselves they would put the old
  // sentence into the bot's memory again without a word (second review of this branch, 2026-12-19).
  const changes = [
    { by: "the user in Settings", change: (root, note) => rewrittenInSettings(root, note, BOTH.replace(B_ONLY, CORRECTED)) },
    { by: "a run in a later chat", change: (root, note) => rewrittenLater(root, note, BOTH.replace(B_ONLY, CORRECTED)) },
  ];
  for (const item of changes) {
    const root = setup(), { chatA, b, merged } = pair(root);
    await item.change(root, merged);
    assert.deepEqual(kept(root), [[merged.key, BOTH.replace(B_ONLY, CORRECTED)]], item.by);
    const backup = backupDatabase({ force: true }), copy = join(backupFolder(), backup.file);
    const body = await remove(chatA.id, "?forget=1&backups=1");
    assert.equal(body.forgotten, 2, `${item.by}: the merged note and chat A's own note`);
    assert.deepEqual([readable(root, A_ONLY), readable(root, CORRECTED)], [[], []], `${item.by}: the merged note is forgotten as it was last written`);
    assert.deepEqual(readable(root, B_ONLY), ["set aside", "table agent_memory_archive"], `${item.by}: the sentence that was corrected is not in memory or its files again`);
    assert.deepEqual([kept(root), aside(root)], [[], [["Suite", "merged", merged.id]]], `${item.by}: chat B's own note stays in the list`);
    // The backup the chat was removed from ends as the app does.
    const saved = new DatabaseSync(copy, { readOnly: true });
    try {
      assert.deepEqual(["agent_memories", "agent_memory_archive"].map(table => saved.prepare(`SELECT value FROM ${table}`).all().map(row => row.value)),
        [[], [FROM_B]], item.by);
    } finally { saved.close(); }
    // Restore is the user's to press, and puts chat B's note back as it was.
    assert.deepEqual({ ...restoreAgentMemory(b.id, root) }, { ...b }, item.by);
    assert.deepEqual([kept(root), aside(root)], [[["Suite", FROM_B]], []], item.by);
  }
});

test("merged twice: a note returns only while every note between it and memory is as the merge wrote it", async () => {
  // The last merged note was corrected by the user: neither chat B's note nor chat C's returns when chat A is forgotten.
  let root = setup(), made = twice(root);
  await rewrittenInSettings(root, made.again, ALL.replace(B_ONLY, CORRECTED));
  await remove(made.chatA.id);
  assert.deepEqual([readable(root, A_ONLY), readable(root, CORRECTED), kept(root), aside(root)],
    [[], [], [], [["Suite", "merged", made.merged.id], ["Types", "merged", made.again.id]]]);

  // The first merged note was corrected in a later chat and then merged with chat C's note. The second is as the merge
  // wrote it, so chat C's note returns. Chat B's stays set aside: the note that stood for it had been changed.
  root = setup(); made = pair(root);
  const fixed = rewrittenLater(root, made.merged, BOTH.replace(B_ONLY, CORRECTED));
  const c = learned(root, "Types", FROM_C, createConversation("PRIVATE chat C", "spark"));
  assert.ok(mergeAgentMemories(c, fixed, { key: "Types / Suite / Running tests", value: `${fixed.value} ${C_ONLY}` }));
  await remove(made.chatA.id);
  assert.deepEqual([readable(root, A_ONLY), readable(root, CORRECTED), kept(root), aside(root)], [[], [], [["Types", FROM_C]], [["Suite", "merged", made.merged.id]]]);
});

test("the chat that changed a note is forgotten: the notes set aside for that note stay set aside, as they did before notes returned", async () => {
  // The note is the later chat's now and goes with it. Whether someone else had changed it before that chat did cannot
  // be told, so the notes behind a changed note stay in the list here too.
  let root = setup();
  const { merged } = pair(root), later = createConversation("PRIVATE later chat", "spark");
  rewrittenLater(root, merged, BOTH.replace(B_ONLY, CORRECTED), later);
  assert.deepEqual(await taught(later.id), { memories: 1, keys: [merged.key] });
  await remove(later.id);
  assert.deepEqual([readable(root, CORRECTED), kept(root), aside(root)], [[], [], [["Running tests", "merged", merged.id], ["Suite", "merged", merged.id]]]);

  // One note already said it all and was kept as it was, and a later chat rewrote it: the same.
  root = setup();
  const other = learned(root, "Czech", "Answers are in Czech.", createConversation("PRIVATE chat A", "spark"));
  const whole = learned(root, "Language", "The answers are in Czech language.", createConversation("PRIVATE chat B", "spark"));
  assert.equal(mergeAgentMemories(whole, other, { keep: whole.id }).id, whole.id);
  const chatL = createConversation("PRIVATE chat L", "spark");
  rewrittenLater(root, whole, "The answers are in English since March.", chatL);
  await remove(chatL.id);
  assert.deepEqual([kept(root), aside(root)], [[], [["Czech", "merged", whole.id]]]);
});

for (const shape of ["made since the record exists", "made before the record existed"]) {
  test(`a backup ${shape} is cleaned of the merged note, and restoring it brings nothing of the forgotten chat back`, async () => {
    const root = setup(), { chatA } = pair(root);
    // A backup of an app from before this fix has no record of a merged note's chats: only the archive says what it was merged from.
    if (shape.includes("before")) db().exec("DROP TABLE IF EXISTS agent_memory_sources");
    const backup = backupDatabase({ force: true }), copy = join(backupFolder(), backup.file);
    assert.equal(backup.status, "saved");
    assert.ok(fileHolds(copy, A_ONLY));
    closeDb();
    await remove(chatA.id, "?forget=1&backups=1");
    assert.equal(fileHolds(copy, A_ONLY), false, "the backup holds no sentence of chat A's");
    assert.deepEqual(readable(root, A_ONLY), []);

    assert.equal(restoreDatabase(backup.file).status, "restored");
    assert.deepEqual(readable(root, A_ONLY), [], "restored, the backup gives nothing of chat A back");
    assert.deepEqual([kept(root), aside(root)], [[["Suite", FROM_B]], []], "and holds what chat B taught as the app does");
    assert.deepEqual(db().prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(db().prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  });
}

test("a chat deleted earlier without forgetting, then the other forgotten: a backup that held both ends as the app does", async () => {
  const root = setup(), { chatA, chatB } = pair(root);
  const backup = backupDatabase({ force: true }), copy = join(backupFolder(), backup.file);
  await remove(chatB.id, "?backups=1");
  assert.ok(fileHolds(copy, A_ONLY) && fileHolds(copy, B_ONLY), "nothing was forgotten: the merged note is in the backup as it was");
  await remove(chatA.id, "?forget=1&backups=1");
  assert.equal(fileHolds(copy, A_ONLY), false);
  assert.deepEqual([readable(root, A_ONLY), kept(root), aside(root)], [[], [["Suite", FROM_B]], []]);
  const saved = new DatabaseSync(copy, { readOnly: true });
  try {
    // What chat B taught was kept on purpose: its note stands again in the backup too, without a source.
    assert.deepEqual(saved.prepare("SELECT key, value, source_conversation_id FROM agent_memories").all().map(row => ({ ...row })),
      [{ key: "Suite", value: FROM_B, source_conversation_id: null }]);
    assert.deepEqual(["agent_memory_archive", "agent_memory_sources", "conversations"].map(table => saved.prepare(`SELECT count(*) AS n FROM ${table}`).get().n), [0, 0, 0]);
  } finally { saved.close(); }
});

test("notes merged twice before the record existed are found by every chat they came from", async () => {
  const root = setup(), made = twice(root);
  const record = () => db().prepare("SELECT note_id, conversation_id FROM agent_memory_sources ORDER BY note_id, conversation_id").all().map(row => ({ ...row }));
  const exact = record();
  assert.equal(exact.length, 5, "the first merged note has two chats on record and the second all three");
  // The database as an app from before the fix left it. What the archive says is what a record kept from the start says.
  db().exec("DROP TABLE IF EXISTS agent_memory_sources"); closeDb();
  assert.deepEqual(record(), exact);
  await remove(made.chatA.id);
  assert.deepEqual([readable(root, A_ONLY), kept(root), aside(root)], [[], [["Suite", FROM_B], ["Types", FROM_C]], []]);
});

test("notes merged before the record existed get it from the archive, once, and what cannot be told apart is forgotten", async () => {
  const root = setup(), made = pair(root);
  const chat = name => createConversation(`PRIVATE ${name}`, "spark");
  // One note already said it all and was kept as it was; the other was set aside for it.
  const keptAsItWas = (name, value) => {
    const others = chat(`other of ${name}`), own = chat(`own of ${name}`);
    const other = learned(root, `${name} other`, `${value}!`, others), whole = learned(root, `${name} whole`, `The ${value.toLowerCase()}.`, own);
    assert.ok(mergeAgentMemories(whole, other, { keep: whole.id }, Math.max(whole.updated, other.updated) + 1));
    return { others, own, whole };
  };
  const untouched = keptAsItWas("Deploys", "Deploys run on Fridays"), edited = keptAsItWas("Backups", "Backups rotate weekly");
  // The kept note was rewritten in a later chat. In the archive that looks the same as a merged note that was rewritten.
  putAgentMemory({ scope: "workspace", key: edited.whole.key, value: "The backups rotate weekly and go offsite.", expectedUpdated: edited.whole.updated }, root,
    { conversationId: chat("later").id });
  // A merged note whose older original the user deleted from the archive: nothing names the older chat any more.
  const chatH = chat("H"), chatI = chat("I");
  const older = learned(root, "Invoices", "Invoices need two signatures. They are due monthly.", chatH), newer = learned(root, "Signing", "An invoice needs two signatures.", chatI);
  const orphan = mergeAgentMemories(newer, older, { key: "Signing / Invoices", value: "An invoice needs two signatures. They are due monthly." });
  discardArchivedMemory(older.id, root);

  // The database as an app from before the fix left it: the same rows, and no record.
  const lineage = () => db().prepare("SELECT note_id, conversation_id FROM agent_memory_sources ORDER BY note_id, conversation_id").all().map(row => ({ ...row }));
  db().exec("DROP TABLE IF EXISTS agent_memory_sources"); closeDb();
  const derived = lineage();
  const pairOf = (note, ...chats) => chats.map(item => ({ note_id: note.id, conversation_id: item.id }));
  const order = (first, second) => first < second ? -1 : first > second ? 1 : 0;
  const byNote = (first, second) => order(first.note_id, second.note_id) || order(first.conversation_id, second.conversation_id);
  assert.deepEqual(derived, [...pairOf(made.merged, made.chatA, made.chatB), ...pairOf(edited.whole, edited.others), ...pairOf(orphan, chatI)].sort(byNote),
    "a merged note has both chats, an untouched kept note none, a kept note rewritten since the other note's chat, and a note with a lost original only the chat that is left");
  // Derived once: a kept note rewritten after the fix is known to be its own, and opening the database again adds nothing.
  putAgentMemory({ scope: "workspace", key: untouched.whole.key, value: "The deploys run on Fridays at noon.", expectedUpdated: untouched.whole.updated }, root,
    { conversationId: chat("after the fix").id });
  closeDb();
  assert.deepEqual(lineage(), derived);

  await remove(made.chatA.id);
  assert.deepEqual(readable(root, A_ONLY), []);
  assert.ok(kept(root).some(([key, value]) => key === "Suite" && value === FROM_B));
  // Told apart exactly: the kept note that nobody touched is its own chat's, and stays when the other chat is forgotten.
  await remove(untouched.others.id);
  assert.ok(kept(root).some(([key]) => key === untouched.whole.key));
  // Not told apart, so forgotten: the kept note that was rewritten goes with the chat of the note set aside for it.
  await remove(edited.others.id);
  assert.equal(kept(root).some(([key]) => key === edited.whole.key), false);
  // Not on record at all: the chat of an original that is no longer in the archive. Its sentence stays in the merged note.
  await remove(chatH.id);
  assert.deepEqual(readable(root, "They are due monthly."), ["memory", "MEMORY.md", "bots/spark/MEMORY.md", "table agent_memories"]);
});
