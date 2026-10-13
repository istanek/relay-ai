import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, db, finishRun, listRuns, setSetting } from "../lib/db.ts";
import { beginRun } from "../lib/runs.ts";
import { getBot } from "../lib/bots.ts";
import { beginJevRequest, finishJevRequest, jevUsageForRun } from "../lib/jevUsage.ts";
import { bindRoutingUsageToRun, registerRoutingUsageTarget, routingUsageStore, withRoutingUsageBatch } from "../lib/jevRoutingUsage.ts";
import { POST as suggest } from "../app/api/bots/suggest/route.ts";
import { POST as createChat } from "../app/api/conversations/route.ts";
import { POST as chat } from "../app/api/chat/route.ts";
import { fakeProvider, jevAnswers, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace();
  Object.assign(process.env, { SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_LOG_DIR: join(temp.path, "logs"),
    AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_DB: ":memory:" });
  cleanups.push(() => { closeDb(); temp.cleanup(); });
  return temp;
}
async function batch(input, result = { suggestion: null, coding: null }, error) {
  return (await withRoutingUsageBatch(input, async () => {
    const id = beginJevRequest({ purpose: "start_task_route", model: "test-jev", conversationId: input.conversationId });
    finishJevRequest(id, { durationMs: 12, inputTokens: 37, outputTokens: 4, ...(error ? { error } : {}) });
    return result;
  })).jevUsageBatch;
}
function run(temp, conversation, prompt, owner = conversation.bot_id) {
  const entry = beginRun(conversation.id, temp.path, "test", "mock", undefined, { botId: owner });
  addMessage(conversation.id, "user", prompt, { runId: entry.run.id });
  cleanups.push(() => { finishRun(entry.run.id, "completed"); entry.dispose(); });
  return entry.run;
}
const req = (path, body) => new Request(`http://localhost/api/${path}`, { method: "POST", headers: { origin: "http://localhost", "content-type": "application/json" }, body: JSON.stringify(body) });

test("same-chat preflight binds the exact stored message once and never stores its prompt", async () => {
  const temp = setup(), conversation = createConversation("Source", "spark"), prompt = "A private prompt with confidential details";
  const token = await batch({ botId: "spark", conversationId: conversation.id, message: prompt });
  assert.match(token, /^[a-f0-9]{64}$/);
  const metadata = routingUsageStore().prepare("SELECT * FROM jev_routing_batches WHERE id=?").get(token);
  assert.equal(metadata.prompt_digest.length, 64); assert.ok(!JSON.stringify(metadata).includes(prompt));
  const actual = run(temp, conversation, prompt);
  assert.equal(bindRoutingUsageToRun(token, actual.id, conversation.id, "Different prompt"), false);
  assert.equal(bindRoutingUsageToRun(token, actual.id, conversation.id, prompt), true);
  assert.equal(jevUsageForRun(actual.id).requests, 1); assert.equal(jevUsageForRun(actual.id).inputTokens, 37);
  assert.equal(bindRoutingUsageToRun(token, actual.id, conversation.id, prompt), false);
  const other = createConversation("Another chat", "spark"), otherRun = run(temp, other, prompt);
  assert.equal(bindRoutingUsageToRun(token, otherRun.id, other.id, prompt), false);
  assert.equal(jevUsageForRun(otherRun.id).requests, 0);
});

test("new chats need explicit registration and old or unrelated chats cannot borrow routing usage", async () => {
  const temp = setup(), old = createConversation("Old", "spark"), prompt = "Hello";
  addMessage(old.id, "user", "Old content");
  const token = await batch({ botId: "spark", message: prompt });
  const oldRun = run(temp, old, prompt);
  assert.equal(bindRoutingUsageToRun(token, oldRun.id, old.id, prompt), false);
  assert.equal(registerRoutingUsageTarget(token, old.id), false);
  const fresh = createConversation("Fresh", "spark");
  assert.equal(registerRoutingUsageTarget(token, fresh.id), true);
  assert.equal(registerRoutingUsageTarget(token, createConversation("Other", "spark").id), false);
  const actual = run(temp, fresh, prompt);
  assert.equal(bindRoutingUsageToRun(token, actual.id, fresh.id, prompt), true);
  assert.equal(jevUsageForRun(oldRun.id).requests, 0); assert.equal(jevUsageForRun(actual.id).requests, 1);
});

test("specialist and coding transfers use the validated destination and originating conversation", async () => {
  const temp = setup(), source = createConversation("Source", "spark"), prompt = "Build a calculator";
  const input = { botId: "spark", conversationId: source.id, message: prompt };
  const token = await batch(input, { suggestion: null, coding: { orchestratorBotId: "spark", workerBotId: "coder" } });
  const unrelated = createConversation("Existing coder", "coder"), unrelatedRun = run(temp, unrelated, prompt);
  assert.equal(bindRoutingUsageToRun(token, unrelatedRun.id, unrelated.id, prompt), false);
  const wrongBot = createConversation("Artist", "artist"), target = createConversation("Worker-hosted", "coder");
  assert.equal(registerRoutingUsageTarget(token, wrongBot.id, source.id), false);
  assert.equal(registerRoutingUsageTarget(token, target.id, "wrong-source"), false);
  assert.equal(registerRoutingUsageTarget(token, target.id, source.id), true);
  const actual = run(temp, target, prompt, "spark");
  assert.equal(bindRoutingUsageToRun(token, actual.id, source.id, prompt), false);
  assert.equal(bindRoutingUsageToRun(token, actual.id, target.id, prompt), true);
  assert.equal(jevUsageForRun(actual.id).requests, 1);

  const specialistToken = await batch(input, { suggestion: { bot: { id: "researcher" } }, coding: null });
  const specialist = createConversation("Specialist", "researcher");
  assert.equal(registerRoutingUsageTarget(specialistToken, specialist.id, source.id), true);
  const researchRun = run(temp, specialist, prompt);
  assert.equal(bindRoutingUsageToRun(specialistToken, researchRun.id, specialist.id, prompt), true);
});

test("expired, future, altered, missing-message and wrong-bot tokens stay unbound", async () => {
  const temp = setup(), conversation = createConversation("Source", "spark"), prompt = "Explain the result";
  const token = await batch({ botId: "spark", conversationId: conversation.id, message: prompt });
  const actual = run(temp, conversation, "Not the classified message"), handle = routingUsageStore();
  assert.equal(bindRoutingUsageToRun(token, actual.id, conversation.id, prompt), false);
  handle.prepare("UPDATE messages SET content=? WHERE run_id=?").run(prompt, actual.id);
  const created = handle.prepare("SELECT created FROM jev_routing_batches WHERE id=?").get(token).created;
  for (const time of [Date.now() - 11 * 60 * 1000, Date.now() + 60000]) {
    handle.prepare("UPDATE jev_routing_batches SET created=? WHERE id=?").run(time, token);
    assert.equal(bindRoutingUsageToRun(token, actual.id, conversation.id, prompt), false);
  }
  handle.prepare("UPDATE jev_routing_batches SET created=? WHERE id=?").run(created, token);
  handle.prepare("UPDATE conversations SET bot_id='researcher' WHERE id=?").run(conversation.id);
  assert.equal(bindRoutingUsageToRun(token, actual.id, conversation.id, prompt), false);
  handle.prepare("UPDATE conversations SET bot_id='spark' WHERE id=?").run(conversation.id);
  for (const invalid of [null, undefined, {}, "bad", "0".repeat(64)]) assert.equal(bindRoutingUsageToRun(invalid, actual.id, conversation.id, prompt), false);
  handle.prepare("DELETE FROM messages WHERE run_id=?").run(actual.id);
  assert.equal(bindRoutingUsageToRun(token, actual.id, conversation.id, prompt), false);
  assert.equal(jevUsageForRun(actual.id).requests, 0);
});

test("failed routing requests retain their attribution when fallback proceeds with the current bot", async () => {
  const temp = setup(), conversation = createConversation("Source", "spark"), prompt = "Hello";
  const token = await batch({ botId: "spark", conversationId: conversation.id, message: prompt }, undefined, "HTTP_503");
  const actual = run(temp, conversation, prompt);
  assert.equal(bindRoutingUsageToRun(token, actual.id, conversation.id, prompt), true);
  assert.equal(jevUsageForRun(actual.id).failed, 1);
});

test("concurrent routing calls keep separate batches and unsubmitted decisions are never attached to the last run", async () => {
  const temp = setup(), first = createConversation("First", "spark"), second = createConversation("Second", "spark");
  const [one, two] = await Promise.all([
    batch({ botId: "spark", conversationId: first.id, message: "First prompt" }),
    batch({ botId: "spark", conversationId: second.id, message: "Second prompt" }),
  ]);
  assert.notEqual(one, two);
  assert.equal(db().prepare("SELECT count(*) AS n FROM jev_requests WHERE batch_id=?").get(one).n, 1);
  assert.equal(db().prepare("SELECT count(*) AS n FROM jev_requests WHERE batch_id=?").get(two).n, 1);
  const actual = run(temp, second, "Second prompt");
  assert.equal(bindRoutingUsageToRun(one, actual.id, second.id, "Second prompt"), false);
  assert.equal(bindRoutingUsageToRun(two, actual.id, second.id, "Second prompt"), true);
  assert.equal(db().prepare("SELECT run_id FROM jev_requests WHERE batch_id=?").get(one).run_id, null);
  assert.equal(jevUsageForRun(actual.id).requests, 1);
});

test("routing API token follows creation and the real chat endpoint without affecting old clients", async () => {
  const temp = setup(), provider = await fakeProvider((body, response) => {
    if (body.questions) response.end(JSON.stringify(jevAnswers(body, { task_route: "stay" })));
    else reply(response, { content: "Hello!" });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), LLM_MAX_ROUNDS: "2" });
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "mock-key", TYPESAFE_BASE_URL: provider.url });
  setSetting("bot_profiles", JSON.stringify([{ ...getBot("spark"), id: "spark", teammates: [], model: "mock-model", endpoint: "test" }]));
  const prompt = "Hello there!", suggested = await suggest(req("bots/suggest", { botId: "spark", message: prompt }));
  assert.equal(suggested.status, 200);
  const { jevUsageBatch: token } = await suggested.json(); assert.match(token, /^[a-f0-9]{64}$/);
  const made = await createChat(req("conversations", { bot_id: "spark", jevUsageBatch: token }));
  assert.equal(made.status, 200); const { conversation } = await made.json();
  const response = await chat(req("chat", { conversationId: conversation.id, jevUsageBatch: token, message: { content: prompt } }));
  assert.equal(response.status, 200); await response.text();
  const actual = listRuns(conversation.id).at(-1);
  const rows = db().prepare("SELECT run_id,conversation_id FROM jev_requests WHERE batch_id=?").all(token);
  assert.equal(rows.length, 1); assert.equal(rows[0].run_id, actual.id); assert.equal(rows[0].conversation_id, conversation.id);
  const legacy = await chat(req("chat", { conversationId: conversation.id, message: { content: "Hello again!" } }));
  assert.equal(legacy.status, 200); await legacy.text();
  assert.equal(db().prepare("SELECT run_id FROM jev_requests WHERE batch_id=?").get(token).run_id, actual.id);
});
