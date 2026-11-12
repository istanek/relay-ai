import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, jevAnswers, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, getSetting, listConversations, listMessages, listRuns, setSetting } from "../lib/storage/db.ts";
import { bots, getBot } from "../lib/team/bots.ts";
import { codingTask } from "../lib/team/codingOrchestrationState.ts";
import { codingRoute } from "../lib/team/codingRouteContext.ts";
import { assertCodingConversation } from "../lib/team/codingRouting.ts";
import { POST as suggest } from "../app/api/bots/suggest/route.ts";
import { POST as createChat } from "../app/api/conversations/route.ts";
import { POST as chat } from "../app/api/chat/route.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  closeDb(); for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
const req = (path, body) => new Request(`http://localhost/api/${path}`, { method: "POST", headers: { origin: "http://localhost", "content-type": "application/json" }, body: JSON.stringify(body) });
async function setup() {
  const tmp = tempWorkspace(); cleanups.push(() => { closeDb(); tmp.cleanup(); });
  const provider = await fakeProvider((body, response) => {
    if (body.questions) {
      const code = body.state?.bots?.find(bot => bot.description === "Implements and debugs applications.")?.code_option;
      response.end(JSON.stringify(jevAnswers(body, code ? { task_route: code } : {})));
    } else reply(response, { content: "This fixture cannot finish the implementation." });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: tmp.path, SPARK_AGENT_HOME: join(tmp.path, "agent"), LLM_MAX_ROUNDS: "3" });
  Object.assign(process.env, { SPARK_CHAT_CONFIG_FILE: join(tmp.path, "config.env"), TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "isolated-test-key", TYPESAFE_BASE_URL: provider.url });
  const template = getBot();
  const roles = [{ id: "spark", description: "Coordinates and reviews software." }, { id: "mia", description: "Implements and debugs applications." }, { id: "artist", description: "Creates images." }];
  setSetting("bot_profiles", JSON.stringify(roles.map(role => ({ ...template, ...role, name: role.id, model: `${role.id}-model`, endpoint: "test", teammates: roles.filter(other => role.id !== other.id).map(other => other.id) }))));
  return { provider };
}
const creation = { bot_id: "artist", codingTask: true, codingMode: "automatic", codingWorkerBotId: "mia", codingSourceBotId: "artist" };
async function routed(extra = {}) {
  const response = await createChat(req("conversations", { ...creation, ...extra }));
  assert.equal(response.status, 200, await response.clone().text()); return (await response.json()).conversation;
}

test("automatic coding keeps the source chat owner while the actual main owns orchestration", async () => {
  const { provider } = await setup(); assert.equal(getSetting("coding.orchestration"), null);
  const source = createConversation("Source", "artist"); addMessage(source.id, "user", "PRIVATE_OLD_CHAT");
  const existing = await suggest(req("bots/suggest", { botId: "artist", message: "make a aplication", conversationId: source.id }));
  assert.equal((await existing.json()).coding, null); assert.equal(provider.requests.length, 0, "An established chat keeps its owner without classification.");
  const decision = await suggest(req("bots/suggest", { botId: "artist", message: "make a aplication" }));
  assert.equal(decision.status, 200); const result = await decision.json();
  assert.equal(result.automatic, true); assert.deepEqual(result.coding, { orchestratorBotId: "spark", workerBotId: "mia" });
  assert.deepEqual(Object.keys(provider.requests[0].questions), ["task_route"]);
  const conversation = await routed({ codingSourceConversationId: source.id });
  assert.equal(conversation.bot_id, "artist");
  assert.equal(codingRoute(conversation.id).automatic, 2); assert.deepEqual(listMessages(conversation.id), []);
  const response = await chat(req("chat", { conversationId: conversation.id, message: { content: "Build a calculator app." } }));
  assert.equal(response.status, 200, await response.clone().text()); await response.text();
  const run = listRuns(conversation.id).at(-1), pinned = codingTask(run.id);
  assert.equal(JSON.parse(run.bot_snapshot).id, "spark"); assert.equal(pinned.workerBotId, "mia"); assert.equal(pinned.model, "mia-model"); assert.equal(pinned.repairPolicy, "budget");
  assert.ok(provider.requests.filter(body => body.stream).every(body => body.model === "spark-model"));
  assert.ok(provider.requests.filter(body => body.stream).every(body => !JSON.stringify(body).includes("PRIVATE_OLD_CHAT")));
  assert.deepEqual(JSON.parse(run.receipt).jevReview, { applicability: "not_applicable", reason: "coding_orchestration" });
});

test("legacy worker/off/repair settings do not override new automatic selection or its review policy", async () => {
  await setup();
  setSetting("coding.orchestration", JSON.stringify({ orchestratorBotId: "spark", workerBotId: "artist", maxRepairs: 0, autoRouting: false }));
  const conversation = await routed();
  assert.equal(assertCodingConversation(conversation.id, "automatic").workerBotId, "mia");
  setSetting("coding.orchestration", JSON.stringify({ orchestratorBotId: "spark", workerBotId: "spark", maxRepairs: 2, autoRouting: false }));
  assert.equal(assertCodingConversation(conversation.id).workerBotId, "mia");
  setSetting("coding.orchestration", JSON.stringify({ orchestratorBotId: "artist", workerBotId: "mia", maxRepairs: 1 }));
  assert.throws(() => assertCodingConversation(conversation.id), /team changed/);
});

test("automatic API validates worker identity and requires a routed chat before a model sees earlier messages", async () => {
  const { provider } = await setup(), count = listConversations().length;
  for (const changes of [{ codingWorkerBotId: "missing" }, { codingWorkerBotId: "spark" }, { codingWorkerBotId: undefined }, { codingMode: "manual" }, { codingTask: false }]) {
    assert.equal((await createChat(req("conversations", { ...creation, ...changes }))).status, 400);
  }
  assert.equal(listConversations().length, count);
  const ordinary = createConversation("Private discussion", "mia"); addMessage(ordinary.id, "user", "PRIVATE_OLD_CHAT");
  const response = await chat(req("chat", { conversationId: ordinary.id, codingTask: true, codingMode: "automatic", message: { content: "Build an app." } }));
  assert.equal(response.status, 400); assert.equal(provider.requests.length, 0); assert.equal(listMessages(ordinary.id).length, 1);
});

test("main and worker permissions are rechecked at creation and send", async () => {
  const { provider } = await setup(), original = bots();
  for (const profile of [{ ...getBot("spark"), teammates: ["artist"] }, { ...getBot("mia"), tools: ["write_file"] }]) {
    setSetting("bot_profiles", JSON.stringify(original.map(bot => bot.id === profile.id ? profile : bot)));
    assert.equal((await createChat(req("conversations", creation))).status, 400);
  }
  setSetting("bot_profiles", JSON.stringify(original));
  const conversation = await routed();
  setSetting("bot_profiles", JSON.stringify(original.map(bot => bot.id === "artist" ? { ...bot, teammates: ["mia"] } : bot)));
  const response = await chat(req("chat", { conversationId: conversation.id, codingTask: true, codingMode: "automatic", message: { content: "Build an app." } }));
  assert.equal(response.status, 400); assert.equal(provider.requests.length, 0); assert.deepEqual(listRuns(conversation.id), []);
});
