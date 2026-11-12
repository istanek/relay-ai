import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fakeProvider, jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, getSetting, listConversations, listMessages, setSetting } from "../lib/storage/db.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { automaticCodingRoute, judgeCodingIntent } from "../lib/team/codingIntent.ts";
import { POST as suggest } from "../app/api/bots/suggest/route.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const scenarios = JSON.parse(readFileSync(new URL("./fixtures/coding-intent.json", import.meta.url), "utf8")).scenarios;
const config = { orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1, autoRouting: true };
const base = { botId: "artist", message: "make a aplication", checkCoding: true };
const request = (body, signal) => new Request("http://localhost/api/bots/suggest", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal,
});

async function setup(custom) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const judge = { value: "implement", failure: 0 };
  const server = await fakeProvider(async (body, response, count, req) => {
    if (custom) return custom(body, response, count, req);
    if (judge.failure) { response.writeHead(judge.failure); response.end("{}"); return; }
    response.end(JSON.stringify(jevAnswers(body, body.questions?.task_route ? { task_route: "stay" } : { coding_intent: judge.value })));
  });
  cleanups.push(() => server.close());
  useProvider(server.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"),
    SPARK_MCP_SERVERS: "", SPARK_LOG_DIR: join(temp.path, "logs") });
  Object.assign(process.env, { SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), TYPESAFE_ENABLED: "true",
    TYPESAFE_API_KEY: "coding-intent-fixture-key", TYPESAFE_BASE_URL: server.url });
  const roles = [{ id: "spark", name: "Spark", description: "General coordinator", instructions: "Coordinate work." },
    { id: "coder", name: "Mia", description: "Programming and debugging", instructions: "Implement software." },
    { id: "artist", name: "Picaso", description: "Digital artist", instructions: "Draw illustrations." }];
  setSetting("bot_profiles", JSON.stringify(roles.map(bot => ({ ...bot, avatar: "B", color: "#123456", endpoint: "", model: "",
    handoffs: true, teammates: roles.filter(other => other.id !== bot.id).map(other => other.id) }))));
  setSetting("coding.orchestration", JSON.stringify(config));
  return { temp, judge, server };
}

test("multilingual and typo corpus is sent intact without a forty-character gate; mock labels drive only the typed choice", async () => {
  const { judge, server } = await setup();
  assert.equal(new Set(scenarios.map(row => row.id)).size, scenarios.length);
  assert.ok(new Set(scenarios.map(row => row.language)).size >= 12);
  assert.ok(scenarios.some(row => row.expected === "unclear"));
  assert.ok(scenarios.some(row => row.expected === "implement" && row.request.length < 20));
  for (const row of scenarios) {
    // These explicit labels substitute for Jev; the test measures integration, not semantic accuracy.
    judge.value = row.expected;
    const result = await judgeCodingIntent({ request: row.request, context: row.context });
    assert.equal(result?.intent, row.expected, row.id);
    assert.equal(server.requests.at(-1).state.user_request, row.request, row.id);
    assert.deepEqual(server.requests.at(-1).state.recent_conversation_context, row.context ?? [], row.id);
    assert.deepEqual(Object.keys(server.requests.at(-1).questions), ["coding_intent"]);
  }
  assert.equal(server.requests.length, scenarios.length);
  assert.equal(listConversations().length, 0, "classification creates no chats, runs or actions");
});

test("a saved eligible team routes only a strong implementation choice and avoids a second generic Jev call", async () => {
  const { judge, server } = await setup();
  const response = await suggest(request(base)); assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.codingChecked, true); assert.equal(data.suggestion, null);
  assert.deepEqual(data.coding, { orchestratorBotId: "spark", workerBotId: "coder", source: "jev", confidence: .94, probability: .96 });
  for (const value of ["stay", "unclear", { choice: "implement", p: .7 }]) {
    judge.value = value;
    const before = server.requests.length, result = await (await suggest(request(base))).json();
    assert.equal(result.codingChecked, true); assert.equal(result.coding, null); assert.equal(result.suggestion, null);
    assert.equal(server.requests.length, before + 1, "one semantic classifier, never a generic second attempt");
    if (value === "stay") assert.equal(result.codingNotice, undefined);
    else assert.match(result.codingNotice, /uncertain/);
  }
  assert.equal(listConversations().length, 0);
});

test("malformed and internally inconsistent distributions cannot trigger automatic routing", async () => {
  const { judge } = await setup();
  for (const raw of [
    { type: "choice", choice: "implement", confidence: .99, probabilities: { implement: .99, stay: .99, unclear: .99 } },
    { type: "choice", choice: "implement", confidence: .99, probabilities: { implement: .05, stay: .94, unclear: .01 } },
    { type: "choice", choice: "implement", confidence: 1, probabilities: { implement: 1, stay: 0 } },
    { type: "choice", choice: "hacked", confidence: 1, probabilities: { implement: 1, stay: 0, unclear: 0 } },
    { type: "noul", noul: .99 },
    { type: "choice", choice: "implement", confidence: .74, probabilities: { implement: .98, stay: .01, unclear: .01 } },
    { type: "choice", choice: "implement", confidence: .99, probabilities: { implement: .84, stay: .08, unclear: .08 } },
  ]) { judge.value = raw; assert.equal((await automaticCodingRoute(base)).coding, null); }
});

test("context-dependent requests remain in their original chat rather than route an incomplete brief", async () => {
  const { judge, server } = await setup();
  const conversation = createConversation("Earlier brief", "artist");
  addMessage(conversation.id, "user", "I want a standalone music visualizer with five effects and a microphone input.");
  judge.value = "unclear";
  const result = await (await suggest(request({ ...base, conversationId: conversation.id, message: "Yes, build it." }))).json();
  assert.equal(result.codingChecked, true); assert.equal(result.coding, null); assert.equal(result.suggestion, null);
  assert.match(result.codingNotice, /uncertain/);
  assert.match(server.requests[0].questions.coding_intent.instructions, /ONLY the current user_request, never earlier chat content/);
  assert.match(server.requests[0].questions.coding_intent.criteria.unclear, /earlier messages will not be forwarded/);
  assert.equal(listConversations().length, 1);
});

test("off, missing credentials, service errors and oversized requests stay current without a generic retry", async () => {
  const { judge, server } = await setup();
  for (const status of [401, 422, 429, 500, 529]) {
    judge.failure = status;
    const count = server.requests.length;
    const result = await (await suggest(request(base))).json();
    assert.equal(result.coding, null); assert.equal(result.suggestion, null); assert.equal(result.codingChecked, true);
    assert.match(result.codingNotice, /unavailable/); assert.equal(server.requests.length, count + 1);
  }
  const count = server.requests.length;
  delete process.env.TYPESAFE_API_KEY;
  assert.equal((await automaticCodingRoute(base)).coding, null);
  process.env.TYPESAFE_ENABLED = "false";
  assert.equal((await automaticCodingRoute(base)).coding, null);
  process.env.TYPESAFE_ENABLED = "true"; process.env.TYPESAFE_API_KEY = "coding-intent-fixture-key";
  assert.equal(await judgeCodingIntent({ request: `Build an app ${"x".repeat(3100)} but do not implement anything.` }), null);
  assert.equal(server.requests.length, count);
});

test("a stalled Jev request is bounded and a canceled request never returns a route", async () => {
  const { server } = await setup(() => {});
  const started = Date.now(), outcome = await automaticCodingRoute(base);
  assert.equal(outcome.coding, null); assert.ok(Date.now() - started < 5000, "one 2.5-second attempt");
  assert.equal(server.requests.length, 1);
  const controller = new AbortController(), pending = automaticCodingRoute(base, controller.signal);
  setTimeout(() => controller.abort(), 30);
  assert.equal((await pending).coding, null); assert.equal(server.requests.length, 2);
  const count = server.requests.length;
  assert.equal((await automaticCodingRoute(base, controller.signal)).coding, null); assert.equal(server.requests.length, count);
});

test("auto policy and teammate permissions are checked before sending any message to Jev", async () => {
  const { server } = await setup();
  setSetting("coding.orchestration", JSON.stringify({ ...config, autoRouting: false }));
  assert.deepEqual(await automaticCodingRoute(base), { codingChecked: false, coding: null });
  setSetting("coding.orchestration", JSON.stringify(config));
  const source = getBot("artist");
  saveBot({ ...source, teammates: ["coder"] });
  assert.equal((await automaticCodingRoute(base)).coding, null);
  saveBot({ ...source, teammates: ["spark"] });
  assert.equal((await automaticCodingRoute(base)).coding, null);
  saveBot(source);
  const wrong = createConversation("Someone else", "coder");
  assert.equal((await automaticCodingRoute({ ...base, conversationId: wrong.id })).coding, null);
  assert.equal(server.requests.length, 0);
});

test("a route is discarded when config or permissions change while Jev is running", async () => {
  let mutate = () => {};
  const { server } = await setup((body, response) => {
    mutate(); response.end(JSON.stringify(jevAnswers(body, { coding_intent: "implement" })));
  });
  const artist = getBot("artist");
  for (const mutation of [
    () => setSetting("coding.orchestration", JSON.stringify({ ...config, autoRouting: false })),
    () => setSetting("coding.orchestration", JSON.stringify({ ...config, maxRepairs: 2 })),
    () => setSetting("coding.orchestration", JSON.stringify({ ...config, workerBotId: "artist" })),
    () => saveBot({ ...artist, teammates: [] }),
  ]) {
    setSetting("coding.orchestration", JSON.stringify(config)); saveBot(artist); mutate = mutation;
    const result = await automaticCodingRoute(base); assert.equal(result.codingChecked, true); assert.equal(result.coding, null);
  }
  assert.equal(server.requests.length, 4);
});

test("conversation context is bounded, source data is unchanged and known secrets stay server-side", async () => {
  const { server } = await setup();
  const conversation = createConversation("An idea", "artist");
  addMessage(conversation.id, "assistant", "I can create a standalone HTML music visualizer.");
  addMessage(conversation.id, "user", "credential coding-intent-fixture-key");
  const before = listMessages(conversation.id).map(row => row.content);
  const result = await automaticCodingRoute({ ...base, conversationId: conversation.id, message: "Build a standalone HTML music visualizer. coding-intent-fixture-key" });
  assert.equal(result.coding?.workerBotId, "coder");
  const serialized = JSON.stringify(server.requests[0]);
  assert.doesNotMatch(serialized, /coding-intent-fixture-key/); assert.match(serialized, /REDACTED/);
  assert.match(serialized, /standalone HTML music visualizer/);
  assert.deepEqual(listMessages(conversation.id).map(row => row.content), before);
  assert.equal(listConversations().length, 1);
  setSetting(`google.sources.${conversation.id}`, JSON.stringify([{ accountId: "private-account", service: "gmail" }]));
  assert.equal(await judgeCodingIntent({ request: "Build an app from this email", conversationId: conversation.id }), null);
  assert.equal(server.requests.length, 1, "connected-account provenance is withheld from the optional reviewer");
});

test("legacy explicit coding-check flag is validated while new clients use task routing", async () => {
  const { server } = await setup();
  const { checkCoding: _flag, ...ordinary } = base;
  const automatic = await suggest(request(ordinary)); assert.equal(server.requests.length, 1);
  assert.equal((await automatic.json()).automatic, true);
  assert.ok(server.requests[0].questions.task_route);
  await suggest(request({ ...base, checkCoding: false })); assert.equal(server.requests.length, 1);
  assert.equal((await suggest(request({ ...base, checkCoding: "true" }))).status, 400);
  assert.equal(server.requests.length, 1);
  assert.deepEqual(JSON.parse(getSetting("coding.orchestration")), config);
});
