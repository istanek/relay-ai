import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, existsSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider, fakeProvider, reply } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, db, finishRun, getRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { cancelRunLearning, settleRunLearning } from "../lib/memory/runLearning.ts";
import { agentSnapshot, forgetAgentMemory, listAgentJournal, listAgentMemories, putAgentMemory, recordAgentJournal, searchSessions } from "../lib/memory/agentMemory.ts";
import { learnFromRun, learningEnabled, setLearningEnabled } from "../lib/memory/learning.ts";
import { backupAgentRun, obsidianBackupStatus, saveObsidianVault, setObsidianAutoBackup } from "../lib/integrations/obsidian.ts";
import { getBot } from "../lib/team/bots.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  cancelRunLearning(); await settleRunLearning();
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, AGENT_AUTO_LEARN: "false" });
  const vault = join(temp.path, "vault"); mkdirSync(vault); return { root: temp.path, vault };
}
function task(root, botId = "spark", status = "completed") {
  const conversation = createConversation(`${botId} task`, botId), entry = beginRun(conversation.id, root, "test", "test-model");
  const request = addMessage(conversation.id, "user", `Request for ${botId}`, { runId: entry.run.id });
  addMessage(conversation.id, "assistant", `${botId} recorded answer`, { runId: entry.run.id, botSnapshot: JSON.stringify({ id: botId }), reasoning: "PRIVATE REASONING" });
  finishRun(entry.run.id, status, status === "failed" ? "Observed task failure" : ""); entry.dispose();
  return { conversation, entry, request };
}

test("notes, per-bot learning switches and historical search stay isolated, including exact IDs", () => {
  const { root } = setup();
  putAgentMemory({ scope: "global", key: "convention", value: "Spark remembers violet notebooks." }, root);
  const note = putAgentMemory({ scope: "global", key: "convention", value: "Coder remembers orange notebooks." }, root, undefined, "coder");
  assert.equal(listAgentMemories(root).length, 1); assert.equal(listAgentMemories(root, "", "coder")[0].id, note.id);
  assert.throws(() => forgetAgentMemory(note.id, root, note.updated, "spark"), /not found/);
  assert.ok(!agentSnapshot(root, "notebooks", "spark").memory.includes("orange"));
  assert.ok(!agentSnapshot(root, "notebooks", "coder").memory.includes("violet"));
  setLearningEnabled(true, "coder"); assert.equal(learningEnabled("spark"), false); assert.equal(learningEnabled("coder"), true);
  const { conversation, entry, request } = task(root, "coder"); recordAgentJournal(entry.run.id);
  assert.equal(searchSessions({ botId: "spark", messageId: request.id }).matches.length, 0);
  assert.equal(searchSessions({ botId: "spark", conversationId: conversation.id }).matches.length, 0);
  assert.equal(searchSessions({ botId: "coder", query: "recorded" }).matches.length, 1);
  assert.equal(listAgentJournal("coder").length, 1); assert.equal(listAgentJournal("spark").length, 0);
  forgetAgentMemory(note.id, root, note.updated, "coder");
  assert.ok(!readFileSync(join(root, "agent/bots/coder/MEMORY.md"), "utf8").includes("orange"));
});

test("legacy migration preserves source-linked notes and journals using the original run owner", () => {
  const { root } = setup(), { conversation, entry, request } = task(root, "coder");
  db().prepare("UPDATE conversations SET bot_id='researcher' WHERE id=?").run(conversation.id);
  closeDb(); const legacy = new DatabaseSync(process.env.SPARK_CHAT_DB);
  legacy.exec(`DROP TABLE agent_memories; DROP TABLE agent_journal;
    CREATE TABLE agent_memories(id TEXT PRIMARY KEY, scope TEXT, key TEXT, value TEXT, author TEXT, source_conversation_id TEXT, source_message_id TEXT, created INTEGER, updated INTEGER, UNIQUE(scope,key));
    CREATE TABLE agent_journal(run_id TEXT PRIMARY KEY, workspace TEXT, content TEXT, created INTEGER);`);
  legacy.prepare("INSERT INTO agent_memories VALUES(?,?,?,?,?,?,?,?,?)").run("legacy-note", "global", "convention", "Keep original useful fact", "agent", conversation.id, request.id, 10, 20);
  legacy.prepare("INSERT INTO agent_memories VALUES(?,?,?,?,?,?,?,?,?)").run("legacy-personal", "global", "manual", "Keep unattributed personal note", "user", null, null, 11, 21);
  legacy.prepare("INSERT INTO agent_journal VALUES(?,?,?,?)").run(entry.run.id, root, "Original preserved history", 12); legacy.close();
  const note = listAgentMemories(root, "", "coder")[0];
  assert.equal(note.id, "legacy-note"); assert.equal(note.created, 10); assert.equal(note.updated, 20); assert.equal(note.source_message_id, request.id);
  assert.equal(listAgentMemories(root, "", "researcher").length, 0); assert.equal(listAgentMemories(root)[0].id, "legacy-personal");
  assert.equal(listAgentJournal("coder")[0].content, "Original preserved history");
  closeDb(); assert.equal(listAgentMemories(root, "", "coder")[0].id, note.id); assert.deepEqual(db().prepare("PRAGMA foreign_key_check").all(), []);
});

test("handoff history and opt-in Obsidian snapshots include only each bot's own work and survive vault failure", () => {
  const { root, vault } = setup(), { conversation, entry } = task(root, "spark", "failed");
  addMessage(conversation.id, "assistant", "Coder-only contribution", { runId: entry.run.id, botSnapshot: JSON.stringify({ id: "coder" }) });
  addMessage(conversation.id, "tool", "RAW TOOL PAYLOAD", { runId: entry.run.id, botSnapshot: JSON.stringify({ id: "coder" }), name: "run_command", state: "error", detail: "Exit 2" });
  putAgentMemory({ scope: "workspace", key: "spark-only", value: "Violet private Spark note" }, root);
  putAgentMemory({ scope: "workspace", key: "coder-only", value: "Orange private coder note" }, root, undefined, "coder");
  recordAgentJournal(entry.run.id);
  assert.ok(!listAgentJournal("spark")[0].content.includes("Coder-only")); assert.ok(!listAgentJournal("coder")[0].content.includes("spark recorded answer"));
  saveObsidianVault(vault); assert.equal(backupAgentRun(entry.run.id).status, "disabled");
  setObsidianAutoBackup(true); const result = backupAgentRun(entry.run.id); assert.equal(result.status, "saved"); assert.equal(result.files.length, 2);
  // One bot is one folder in the vault, under the name shown in the app rather than its id, the same as an export.
  const coderFolder = getBot("coder").name;
  const coderFile = result.files.find(path => path.includes(`/${coderFolder}/`)), content = readFileSync(join(vault, coderFile), "utf8");
  assert.match(content, /Status: failed/); assert.match(content, /Exit 2/); assert.match(content, /Orange private coder/);
  for (const omitted of ["Violet private Spark", "PRIVATE REASONING", "RAW TOOL PAYLOAD", "spark recorded answer"]) assert.ok(!content.includes(omitted), omitted);
  assert.deepEqual(backupAgentRun(entry.run.id).files, result.files, "Repeating a backup must not create duplicates or overwrite notes");
  saveObsidianVault(""); assert.equal(backupAgentRun(entry.run.id).status, "not-configured"); assert.equal(getRun(entry.run.id).status, "failed");
  const otherVault = join(root, "other-vault"), outside = join(root, "outside"); mkdirSync(otherVault); mkdirSync(outside); symlinkSync(outside, join(otherVault, "Agents"), "junction");
  saveObsidianVault(otherVault); assert.equal(backupAgentRun(entry.run.id).status, "error"); assert.equal(obsidianBackupStatus().status, "error"); assert.equal(getRun(entry.run.id).status, "failed");
  assert.ok(!existsSync(join(outside, coderFolder)));
});

test("stopped and failed tasks always journal but never request supported lessons", async () => {
  const { root } = setup(); setLearningEnabled(true, "coder");
  for (const status of ["stopped", "failed"]) {
    const conversation = createConversation(`${status} task`, "coder"), entry = beginRun(conversation.id, root, status === "failed" ? "missing-endpoint" : "test", "test-model");
    addMessage(conversation.id, "user", `Please record ${status}`, { runId: entry.run.id });
    if (status === "stopped") entry.controller.abort(new DOMException("Stopped fixture", "AbortError"));
    const result = await executeRun(entry); assert.equal(result.run.status, status);
    assert.equal(listAgentJournal("coder").find(item => item.run_id === entry.run.id).status, status);
    assert.equal((await learnFromRun(conversation.id, entry.run.id, root, resolveEndpoint("test"), "test-model", undefined, "coder")).status, "history-only");
  }
  assert.equal(listAgentMemories(root, "", "coder").length, 0);
});

test("cancelling optional learning after task completion preserves completed outcome and history", async () => {
  const { root } = setup(); let entry, learningRequests = 0;
  const provider = await fakeProvider((body, response) => {
    if (body.stream) return reply(response, { content: "Completed task result." });
    learningRequests++; cancelRunLearning({ runId: entry.run.id });
    response.end(JSON.stringify({ choices: [{ message: { content: '{"lessons":[]}' } }] }));
  }); cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const conversation = createConversation("Completion fixture", "coder"); entry = beginRun(conversation.id, root, "test", "test-model");
  addMessage(conversation.id, "user", "Finish this bounded task.", { runId: entry.run.id });
  for (const name of ["read_file", "write_file"]) addMessage(conversation.id, "tool", "Observed evidence for the completed task.", { runId: entry.run.id, name, state: "done" });
  setLearningEnabled(true, "coder"); const result = await executeRun(entry);
  await settleRunLearning(entry.run.id);
  assert.equal(learningRequests, 1); assert.equal(result.run.status, "completed"); assert.equal(result.run.error, "");
  assert.equal(listAgentJournal("coder")[0].status, "completed"); assert.equal(listAgentMemories(root, "", "coder").length, 0);
});
