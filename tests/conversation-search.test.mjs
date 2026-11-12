import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, db, deleteConversation, finishRun } from "../lib/storage/db.ts";
import { searchConversations } from "../lib/storage/conversationSearch.ts";
import { GET } from "../app/api/conversations/route.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { codingStore, pinCodingConfig, prepareCodingConfig } from "../lib/team/codingOrchestrationState.ts";
import { taskContext } from "../lib/team/taskCoordinator.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env };
let workspace;
const entries = [];
afterEach(() => {
  for (const entry of entries.splice(0)) { finishRun(entry.run.id, "stopped"); entry.dispose(); }
  closeDb(); workspace?.cleanup(); workspace = null;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup() {
  useProvider("http://127.0.0.1:1/v1"); workspace = tempWorkspace();
  Object.assign(process.env, { AGENT_WORKSPACE: workspace.path, SPARK_AGENT_HOME: join(workspace.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(workspace.path, "absent.env") });
}
function run(chat) {
  const entry = beginRun(chat.id, workspace.path, "test", "test-model"); entries.push(entry); return entry.run;
}

test("global search returns titles and stable public message identities across bots", () => {
  setup();
  const first = createConversation("Windows ARM64 overview", "researcher"), second = createConversation("A coding question", "spark");
  const user = addMessage(first.id, "user", "Compare Windows native tools");
  const answer = addMessage(first.id, "assistant", "Windows ARM64 supports these tools.");
  addMessage(second.id, "user", "Make an app");
  const other = addMessage(second.id, "assistant", "Run this on Windows.");
  const result = searchConversations("Windows");
  assert.equal(result.truncated, false);
  assert.deepEqual(new Set(result.results.map(hit => hit.messageId)), new Set([null, user.id, answer.id, other.id]));
  assert.equal(result.results.find(hit => hit.messageId === user.id).botId, "researcher");
  assert.equal(result.results.find(hit => hit.messageId === other.id).botId, "spark");
  const title = result.results.find(hit => hit.match === "title");
  assert.equal(title.conversationId, first.id); assert.equal(title.role, null);
  assert.equal(result.results.find(hit => hit.messageId === answer.id).role, "assistant");
  assert.ok(result.results.every(hit => typeof hit.botName === "string" && hit.botName.length > 0));
});

test("search handles Czech Unicode and literal wildcard punctuation without interpreting SQL", () => {
  setup(); const chat = createConversation("Různé poznámky");
  addMessage(chat.id, "user", "PŘÍLIŠ ŽLUŤOUČKÝ kůň a Windows C:\\Code\\");
  const literal = addMessage(chat.id, "assistant", "Literal token %_ only here");
  for (const query of ["příliš", "PRILIS", "zlutoucky", "c:\\code\\"]) assert.equal(searchConversations(query).results.length, 1, query);
  assert.deepEqual(searchConversations("%_").results.map(hit => hit.messageId), [literal.id]);
  assert.deepEqual(searchConversations("' OR 1=1 --").results, []);
  assert.equal(searchConversations("ruzne").results[0].match, "title");
});

test("search excludes tool, reasoning, system, withdrawn and other internal evidence", () => {
  setup(); const chat = createConversation("Public topic"), orphan = createConversation("No question yet");
  addMessage(orphan.id, "assistant", "orphanword hidden by transcript");
  addMessage(chat.id, "user", "Public question");
  const answer = addMessage(chat.id, "assistant", "Public answer", { reasoning: "secretword reasoning", detail: "secretword detail", toolCalls: '[{"function":{"name":"tool","arguments":"secretword"}}]' });
  db().prepare("UPDATE messages SET runtime_note=? WHERE id=?").run("secretword runtime", answer.id);
  addMessage(chat.id, "tool", "secretword tool result");
  addMessage(chat.id, "assistant", "secretword withdrawn answer", { state: "rejected" });
  const system = addMessage(chat.id, "assistant", "secretword system instruction");
  db().prepare("UPDATE messages SET role='system' WHERE id=?").run(system.id);
  assert.deepEqual(searchConversations("secretword").results, []);
  assert.deepEqual(searchConversations("orphanword").results, []);
  const result = searchConversations("Public answer");
  assert.deepEqual(result.results.map(hit => hit.messageId), [answer.id]);
  assert.ok(!JSON.stringify(result).includes("secretword"));
});

test("hidden coding attempts stay excluded while visible delegated research remains searchable", () => {
  setup();
  const parent = createConversation("Parent"), hidden = createConversation("needle coding child", "reviewer"), visible = createConversation("needle research child", "researcher");
  const parentRun = run(parent), childRun = run(hidden), researchRun = run(visible);
  pinCodingConfig(parentRun.id, prepareCodingConfig({ orchestratorBotId: "spark", workerBotId: "reviewer", maxRepairs: 1, autoRouting: true }, { endpoint: "test", model: "test-model" }));
  codingStore().prepare("INSERT INTO coding_workers VALUES (?,?,?,?)").run(childRun.id, taskContext(parentRun.id).taskId, parentRun.id, 1);
  db().prepare("INSERT INTO delegated_runs VALUES (?,?,?)").run(childRun.id, parentRun.id, "Coding child");
  db().prepare("INSERT INTO delegated_runs VALUES (?,?,?)").run(researchRun.id, parentRun.id, "Research child");
  addMessage(hidden.id, "user", "needle coding assignment", { runId: childRun.id });
  const publicResearch = addMessage(visible.id, "user", "needle research assignment", { runId: researchRun.id });
  const hits = searchConversations("needle").results;
  assert.ok(!hits.some(hit => hit.conversationId === hidden.id));
  assert.ok(hits.some(hit => hit.messageId === publicResearch.id));
  assert.ok(hits.some(hit => hit.conversationId === visible.id && hit.match === "title"));
});

test("deleted chats disappear immediately and a new profile does not reuse the old database", () => {
  setup(); const chat = createConversation("unique search fixture");
  addMessage(chat.id, "user", "unique message fixture");
  assert.equal(searchConversations("unique").results.length, 2);
  deleteConversation(chat.id);
  assert.deepEqual(searchConversations("unique").results, []);
  createConversation("unique old profile"); closeDb();
  assert.deepEqual(searchConversations("unique").results, []);
});

test("search uses corrected historical handoff ownership for navigation", () => {
  setup(); const chat = createConversation("Handoff search"), active = run(chat);
  addMessage(chat.id, "user", "handoff subject", { runId: active.id });
  addMessage(chat.id, "tool", JSON.stringify({ approved: true, handoff: { from: { id: "spark" }, to: { id: "reviewer" } } }), { runId: active.id, name: "handoff_to_bot" });
  db().prepare("UPDATE agent_tasks SET owner_bot_id=? WHERE id=?").run("reviewer", taskContext(active.id).taskId);
  assert.ok(searchConversations("handoff").results.every(hit => hit.botId === "reviewer"));
});

test("cyclic handoffs filter inaccessible text before limiting hits and keep the actual view bot", () => {
  setup(); const chat = createConversation("Round trip");
  const spark = { id: "spark", name: "Spark", avatar: "S", color: "#ffffff" };
  const coder = { id: "coder", name: "Mia", avatar: "M", color: "#ffffff" };
  addMessage(chat.id, "user", "unreachablequestion before takeover");
  const question = addMessage(chat.id, "user", "Current visible question");
  for (let index = 0; index < 55; index++) addMessage(chat.id, "assistant", `sharedneedle inaccessible ${index}`, { botSnapshot: JSON.stringify(spark) });
  const handoff = (from, to, id) => {
    addMessage(chat.id, "assistant", "Transferring task", { botSnapshot: JSON.stringify(from),
      toolCalls: JSON.stringify([{ id, function: { name: "handoff_to_bot" } }]) });
    addMessage(chat.id, "tool", JSON.stringify({ approved: true, handoff: { from, to, reason: "Fixture transfer" } }), { name: "handoff_to_bot", toolCallId: id });
  };
  handoff(spark, coder, "to-coder");
  const worker = addMessage(chat.id, "assistant", "workerkeyword visible work", { botSnapshot: JSON.stringify(coder) });
  handoff(coder, spark, "to-spark");
  const answer = addMessage(chat.id, "assistant", "sharedneedle current result", { botSnapshot: JSON.stringify(spark) });
  assert.deepEqual(searchConversations("unreachablequestion").results, []);
  assert.deepEqual(searchConversations("inaccessible").results, []);
  assert.equal(searchConversations("Current visible question").results[0].messageId, question.id);
  const one = searchConversations("sharedneedle", 1);
  assert.deepEqual(one.results.map(hit => hit.messageId), [answer.id]);
  assert.equal(one.truncated, false, "Hidden rows do not claim there are more navigable matches");
  const workerHit = searchConversations("workerkeyword").results[0];
  assert.equal(workerHit.messageId, worker.id); assert.equal(workerHit.botId, "coder");
  const older = createConversation("Independent older chat");
  const olderMessage = addMessage(older.id, "user", "sharedneedle earlier prompt");
  db().prepare("UPDATE conversations SET updated=100 WHERE id=?").run(older.id);
  const two = searchConversations("sharedneedle", 2);
  assert.deepEqual(two.results.map(hit => hit.messageId), [answer.id, olderMessage.id]);
  assert.equal(two.truncated, false, "Hidden hits do not displace an older visible chat");
  assert.equal(searchConversations("sharedneedle", 1).truncated, true);
});

test("an unparseable handoff result is ignored like the opened chat, not all messages hidden", () => {
  setup(); const chat = createConversation("Malformed transfer fixture");
  addMessage(chat.id, "user", "Start");
  const answer = addMessage(chat.id, "assistant", "retainedword public reply", {
    toolCalls: JSON.stringify([{ id: "bad-transfer", function: { name: "handoff_to_bot" } }]),
  });
  addMessage(chat.id, "tool", "not JSON", { name: "handoff_to_bot", toolCallId: "bad-transfer" });
  assert.deepEqual(searchConversations("retainedword").results.map(hit => hit.messageId), [answer.id]);
});

test("search bounds results and produces a short snippet around a distant match", () => {
  setup(); const chat = createConversation("Many messages");
  addMessage(chat.id, "user", "Start");
  for (let index = 0; index < 52; index++) addMessage(chat.id, "assistant", `entry ${index}`);
  const bounded = searchConversations("entry", 50);
  assert.equal(bounded.results.length, 50); assert.equal(bounded.truncated, true);
  const message = addMessage(chat.id, "assistant", `${"Before ".repeat(500)}rareword ${"after ".repeat(500)}`);
  const hit = searchConversations("rareword").results[0];
  assert.equal(hit.messageId, message.id); assert.ok(hit.snippet.length <= 240);
  assert.match(hit.snippet, /rareword/); assert.ok(hit.snippet.startsWith("…")); assert.ok(hit.snippet.endsWith("…"));
});

test("conversation API validates bounded search, avoids caching, and preserves ordinary listing", async () => {
  setup(); const chat = createConversation("Catalog fixture");
  const request = query => GET(new Request(`http://localhost/api/conversations?${query}`));
  const response = await request("search=CATALOG");
  assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal((await response.json()).results[0].conversationId, chat.id);
  for (const query of ["search=", "search=x"]) assert.deepEqual((await (await request(query)).json()).results, []);
  for (const query of [`search=${"x".repeat(161)}`, "search=hello%00", "search=hello&limit=51", "search=hello&limit=0", "search=hello&limit=oops"]) {
    assert.equal((await request(query)).status, 400, query);
  }
  assert.equal((await (await GET()).json()).conversations[0].id, chat.id);
});
