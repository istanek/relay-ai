import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempWorkspace, fakeProvider, reply, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, db, finishRun, getRun, listConversations, listMessages, setSetting } from "../lib/storage/db.ts";
import { getBot } from "../lib/team/bots.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { codingStore, codingTask, codingOrchestrationConfig, pinCodingConfig, prepareCodingConfig, saveCodingOrchestrationConfig } from "../lib/team/codingOrchestrationState.ts";
import { codingRoute } from "../lib/team/codingRouteContext.ts";
import { assertCodingConversation } from "../lib/team/codingRouting.ts";
import { GOOGLE_SERVICE_SCOPES } from "../lib/integrations/googleWorkspaceTypes.ts";
import { googleConversationSources } from "../lib/integrations/googleWorkspacePolicy.ts";
import { POST as createChat } from "../app/api/conversations/route.ts";
import { GET as getChat } from "../app/api/conversations/[id]/route.ts";
import { POST as chat } from "../app/api/chat/route.ts";
import { GET as workers } from "../app/api/runs/[id]/workers/route.ts";

const initial = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb(); for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
const req = (path, body) => new Request(`http://localhost/api/${path}`, { method: "POST", headers: { origin: "http://localhost", "content-type": "application/json" }, body: JSON.stringify(body) });
const pair = { orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1, autoRouting: true };
async function setup() {
  const tmp = tempWorkspace(); cleanup.push(() => tmp.cleanup());
  const provider = await fakeProvider((_body, res) => reply(res, { content: "Cannot complete this fixture task." })); cleanup.push(() => provider.close());
  useProvider(provider.url);
  Object.assign(process.env, { AGENT_WORKSPACE: tmp.path, SPARK_AGENT_HOME: join(tmp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(tmp.path, "config.env"), TYPESAFE_ENABLED: "false", LLM_MAX_ROUNDS: "4" });
  const main = { ...getBot(), model: "main-model", endpoint: "test", teammates: ["coder"] };
  const coder = { ...getBot("coder"), model: "worker-model", endpoint: "test", teammates: ["spark"] };
  const third = { ...main, id: "third", name: "Third bot", teammates: ["spark", "coder"] };
  setSetting("bot_profiles", JSON.stringify([main, coder, third]));
  return { tmp, provider, third };
}
async function routed(third) {
  saveCodingOrchestrationConfig(pair);
  const source = createConversation("Original", third.id);
  addMessage(source.id, "user", "PRIVATE_PRIOR_CONTEXT_SENTINEL");
  const response = await createChat(req("conversations", { bot_id: third.id, codingTask: true, codingSourceBotId: third.id, codingSourceConversationId: source.id }));
  assert.equal(response.status, 200);
  return { source, conversation: (await response.json()).conversation };
}
test("automatic routing is off until a team is configured; legacy saved teams migrate and explicit off persists", async () => {
  await setup(); assert.equal(codingOrchestrationConfig().autoRouting, false);
  setSetting("coding.orchestration", JSON.stringify({ orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1 }));
  assert.equal(codingOrchestrationConfig().autoRouting, true);
  saveCodingOrchestrationConfig({ ...pair, autoRouting: false }); assert.equal(codingOrchestrationConfig().autoRouting, false);
  assert.throws(() => saveCodingOrchestrationConfig({ ...pair, autoRouting: "yes" }), /automatically/);
});
test("routed root stays with the source bot and stores team identities without copying previous messages or context", async () => {
  const { third } = await setup(), { source, conversation } = await routed(third);
  assert.equal(conversation.bot_id, third.id); assert.deepEqual(conversation.coding, { orchestratorBotId: "spark", workerBotId: "coder" });
  assert.deepEqual(listMessages(conversation.id), []);
  assert.equal(codingRoute(conversation.id).source_conversation_id, source.id);
  assert.ok(!JSON.stringify(codingRoute(conversation.id)).includes("PRIVATE_PRIOR"));
  assert.ok(!db().prepare("PRAGMA table_info(coding_routes)").all().some(column => /context|text|content/.test(column.name)));
  const snapshot = await getChat(new Request("http://localhost"), { params: Promise.resolve({ id: conversation.id }) });
  assert.deepEqual((await snapshot.json()).conversation.coding, conversation.coding);
});
test("routing refuses a wrong target or revoked teammate before creating a chat", async () => {
  const { third } = await setup(); saveCodingOrchestrationConfig(pair);
  const count = listConversations().length;
  assert.equal((await createChat(req("conversations", { bot_id: "spark", codingTask: true, codingSourceBotId: third.id }))).status, 400);
  setSetting("bot_profiles", JSON.stringify([getBot("spark"), getBot("coder"), { ...third, teammates: ["coder"] }]));
  assert.equal((await createChat(req("conversations", { bot_id: third.id, codingTask: true, codingSourceBotId: third.id }))).status, 400);
  assert.equal(listConversations().length, count);
});
test("changed team is rejected after chat creation and before any model request", async () => {
  const { third, provider } = await setup(), { conversation } = await routed(third);
  saveCodingOrchestrationConfig({ ...pair, orchestratorBotId: "coder" });
  const response = await chat(req("chat", { conversationId: conversation.id, codingTask: true, message: { content: "Build calculator app" } }));
  assert.equal(response.status, 400); assert.match((await response.json()).error, /team changed/);
  assert.equal(provider.requests.length, 0); assert.deepEqual(listMessages(conversation.id), []);
});

test("source-owned routing preserves Google provenance and requires access for the source, reviewer and worker", async () => {
  const { third, provider } = await setup(); saveCodingOrchestrationConfig(pair);
  const source = createConversation("Protected source", third.id);
  const account = { id: "google_fixture", subject: "fixture", email: "fixture@example.test",
    grantedScopes: Object.values(GOOGLE_SERVICE_SCOPES).flat(), enabledServices: ["gmail"],
    grants: [], calendarIds: ["primary"], status: "connected", connectedAt: Date.now(), updatedAt: Date.now() };
  const grant = ids => {
    account.grants = ids.map(botId => ({ botId, services: ["gmail"] }));
    setSetting("google_workspace.v1", JSON.stringify({ clientId: "fixture.apps.googleusercontent.com", accounts: [account] }));
  };
  setSetting(`google.sources.${source.id}`, JSON.stringify([{ accountId: account.id, service: "gmail" }]));
  const input = { bot_id: third.id, codingTask: true, codingSourceBotId: third.id, codingSourceConversationId: source.id };
  const team = [third.id, "spark", "coder"], count = listConversations().length;
  for (const missing of team) {
    grant(team.filter(id => id !== missing));
    const response = await createChat(req("conversations", input));
    assert.equal(response.status, 400, `Routing must fail without ${missing}'s Google grant.`);
    assert.match((await response.json()).error, /can no longer access/);
    assert.equal(listConversations().length, count);
  }
  grant(team);
  const created = await createChat(req("conversations", input));
  assert.equal(created.status, 200);
  const conversation = (await created.json()).conversation;
  assert.equal(conversation.bot_id, third.id);
  assert.deepEqual(googleConversationSources(conversation.id), googleConversationSources(source.id));
  for (const missing of team) {
    grant(team.filter(id => id !== missing));
    const response = await chat(req("chat", { conversationId: conversation.id, codingTask: true, message: { content: "Build calculator" } }));
    assert.equal(response.status, 400, `Starting must recheck ${missing}'s Google grant.`);
    assert.match((await response.json()).error, /can no longer access/);
  }
  assert.equal(provider.requests.length, 0);
  assert.deepEqual(listMessages(conversation.id), []);
});
test("saved coding team keeps its coordinator for questions without forcing implementation, then reuses the same team for edits", async () => {
  const { third, provider } = await setup(), { conversation } = await routed(third);
  const response = await chat(req("chat", { conversationId: conversation.id, codingTask: true, message: { content: "Build a calculator app" }, endpoint: "test", model: "main-model" }));
  assert.equal(response.status, 200); await response.text();
  const snapshot = await (await getChat(new Request("http://localhost"), { params: Promise.resolve({ id: conversation.id }) })).json();
  assert.equal(snapshot.conversation.bot_id, third.id);
  assert.equal(JSON.parse(snapshot.runs.at(-1).bot_snapshot).id, "spark");
  assert.deepEqual(snapshot.conversation.coding, conversation.coding);
  assert.ok(provider.requests.filter(body => body.stream).every(body => body.model === "main-model"));
  assert.ok(provider.requests.every(body => !JSON.stringify(body).includes("PRIVATE_PRIOR_CONTEXT_SENTINEL")));
  const followUp = await chat(req("chat", { conversationId: conversation.id,
    message: { content: "Can I email the HTML file by itself, or does it need other files?" }, endpoint: "test", model: "worker-model" }));
  assert.equal(followUp.status, 200); await followUp.text();
  const afterQuestion = await (await getChat(new Request("http://localhost"), { params: Promise.resolve({ id: conversation.id }) })).json();
  const questionRun = afterQuestion.runs.at(-1);
  assert.equal(codingTask(questionRun.id), null, "A new ordinary question does not inherit the previous run's coding gate.");
  assert.equal(JSON.parse(questionRun.bot_snapshot).id, "spark", "Task ownership stays with the approved coordinator even for an ordinary answer.");
  assert.doesNotMatch(questionRun.error ?? "", /Coding review incomplete/);
  assert.equal(afterQuestion.conversation.coding, undefined, "The visible current workflow is an ordinary answer.");
  assert.equal(codingRoute(conversation.id).worker_bot_id, "coder", "The saved route remains available for actual coding follow-ups.");
  assert.deepEqual(afterQuestion.runs.find(run => run.id === snapshot.runs.at(-1).id).coding, conversation.coding);
  const edit = await chat(req("chat", { conversationId: conversation.id,
    message: { content: "Change the calculator background to blue." }, endpoint: "test", model: "worker-model" }));
  assert.equal(edit.status, 200); await edit.text();
  const afterEdit = await (await getChat(new Request("http://localhost"), { params: Promise.resolve({ id: conversation.id }) })).json();
  const editRun = afterEdit.runs.at(-1), editTask = codingTask(editRun.id);
  assert.equal(JSON.parse(editRun.bot_snapshot).id, "spark");
  assert.equal(editTask.orchestratorBotId, "spark"); assert.equal(editTask.workerBotId, "coder");
  assert.notEqual(editTask.taskId, codingTask(snapshot.runs.at(-1).id).taskId, "An authorized refinement is a new scope, not the original acceptance contract.");
  assert.deepEqual(afterEdit.conversation.coding, conversation.coding);
});

test("Spark and directly addressed Mia each retain their coding chats; legacy worker-owned chats remain usable", async () => {
  await setup(); saveCodingOrchestrationConfig(pair);
  for (const owner of ["spark", "coder"]) {
    const response = await createChat(req("conversations", { bot_id: owner, codingTask: true, codingSourceBotId: owner }));
    assert.equal(response.status, 200);
    const conversation = (await response.json()).conversation;
    assert.equal(conversation.bot_id, owner);
    assert.equal(assertCodingConversation(conversation.id).orchestratorBotId, "spark");
    assert.equal(assertCodingConversation(conversation.id).workerBotId, "coder");
    assert.equal(listMessages(conversation.id).length, 0);
    if (owner === "spark") {
      // Simulate the existing pre-change persisted format, without migrating it.
      db().prepare("UPDATE conversations SET bot_id='coder' WHERE id=?").run(conversation.id);
      assert.equal(assertCodingConversation(conversation.id).orchestratorBotId, "spark");
      const loaded = await (await getChat(new Request("http://localhost"), { params: Promise.resolve({ id: conversation.id }) })).json();
      assert.equal(loaded.conversation.bot_id, "coder");
    }
  }
});
test("coding worker live DTO includes active prose and excludes reasoning and withdrawn text", async () => {
  const { tmp } = await setup(); saveCodingOrchestrationConfig(pair);
  const conv = createConversation("Coding", "coder"), parent = beginRun(conv.id, tmp.path, "test", "main-model", undefined, { botId: "spark" });
  pinCodingConfig(parent.run.id, prepareCodingConfig());
  const childConv = createConversation("Worker", "coder"), child = beginRun(childConv.id, tmp.path, "test", "worker-model", undefined, { parentRunId: parent.run.id, botId: "coder" });
  cleanup.push(() => { for (const entry of [child, parent]) { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); } });
  db().prepare("INSERT INTO delegated_runs VALUES (?,?,?)").run(child.run.id, parent.run.id, "Implement");
  codingStore().prepare("INSERT INTO coding_workers VALUES (?,?,?,?)").run(child.run.id, codingTask(parent.run.id).taskId, parent.run.id, 1);
  addMessage(childConv.id, "assistant", "Writing source now", { runId: child.run.id, state: "active", reasoning: "PRIVATE_THINKING" });
  addMessage(childConv.id, "assistant", "WITHDRAWN", { runId: child.run.id, state: "rejected" });
  const response = await workers(new Request("http://localhost"), { params: Promise.resolve({ id: parent.run.id }) });
  const data = await response.json(); assert.equal(data.workers[0].coding, true);
  assert.equal(data.workers[0].liveAnswer, "Writing source now");
});
