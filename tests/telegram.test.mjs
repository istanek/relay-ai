import test from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:http";
import { llamaOnly } from "./llamaRuntime.mjs";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { existsSync, readFileSync, writeFileSync, mkdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fakeProvider, reply, useProvider, tempWorkspace } from "./helpers.mjs";
import { POST } from "../app/api/integrations/route.ts";
import { privateMessage } from "../lib/integrations/telegramChat.ts";
import { sendRichTelegram, telegramParts } from "../lib/integrations/telegramApi.ts";
import { closeDb, getConversation, listMessages } from "../lib/storage/db.ts";
import { uiPreferences } from "../lib/storage/uiPreferences.ts";
import { readTelegramLink } from "../lib/storage/telegramLink.ts";
import { modelHome } from "../lib/models/modelLibrary.ts";
import { ggufModel } from "./ggufFixture.mjs";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { bots, saveBot, writeBotProfiles } from "../lib/team/bots.ts";

const token = "123456789:" + "mock".repeat(9);
const secondToken = "987654321:" + "fake".repeat(9);
const sessionFor = (id = "spark") => globalThis.__relayTelegram.entries.get(id)?.session;
const now = () => Math.floor(Date.now() / 1000);
function message(id, text, account = 12345678, extra = {}) {
  return { update_id: id, message: { message_id: id + 100, date: now(), chat: { id: account, type: "private" }, from: { id: account, is_bot: false }, text, ...extra } };
}

async function operation(operation, key, origin = "http://127.0.0.1", agentId) {
  const res = await POST(new Request("http://127.0.0.1/api/integrations", {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ action: "telegram", operation, agentId, token: key }),
  }));
  const data = await res.json();
  assert.ok(!JSON.stringify(data).includes(token));
  assert.ok(!JSON.stringify(data).includes(secondToken));
  return { ...data, status: res.status };
}

async function waitFor(condition) {
  const end = Date.now() + 15000;
  while (!await condition()) {
    if (Date.now() > end) throw new Error("Telegram response timed out.");
    await sleep(20);
  }
}

// Stub only the transport. Run the actual settings route, polling, chat admission and server-owned run.
function telegram(t) {
  const channel = username => ({ username, queued: [], sent: [], requests: [], webhook: "", failure: 0 });
  const primary = channel("relay_test_bot");
  primary.other = channel("other_test_bot");
  t.mock.method(https, "request", (options, callback) => {
    assert.equal(options.hostname, "api.telegram.org");
    const api = options.path.startsWith("/bot" + secondToken + "/") ? primary.other : primary;
    assert.ok(options.path.startsWith("/bot" + (api === primary ? token : secondToken) + "/"));
    const { queued, sent, requests } = api;
    const request = new EventEmitter();
    request.end = async body => {
      const method = options.path.split("/").pop(), input = JSON.parse(body);
      requests.push({ method, input });
      let result;
      let failure = api.failure;
      if (method === "getMe") result = { username: api.username, is_bot: true };
      else if (method === "getWebhookInfo") result = { url: api.webhook };
      else if (method === "getUpdates") {
        if (input.timeout === 2) await api.activePoll;
        await sleep(30);
        if (options.signal.aborted) { request.emit("error", new Error("Cancelled")); return; }
        result = queued.splice(0, 20);
      } else if (method === "sendRichMessage") {
        // Simulate an older server by default, so the existing entity delivery tests still exercise the fallback.
        failure = api.richStatus ?? 404;
        if (failure === 200) {
          failure = 0;
          result = { message_id: sent.length + 1 };
          sent.push({ ...input, ...result });
        }
      } else if (method === "sendMessage") {
        result = { message_id: sent.length + 1 };
        if (api.rejectEntities && input.entities) failure = 400;
        else sent.push({ ...input, ...result });
      } else if (method === "editMessageText") {
        result = sent.find(message => message.message_id === input.message_id);
        assert.equal(result.chat_id, input.chat_id);
        assert.equal(result.disable_notification, true);
        result.text = input.text;
      } else if (method === "sendChatAction") {
        if (api.rejectTyping) failure = 429;
        result = true;
      } else if (method === "answerCallbackQuery") result = true;
      else throw new Error("Unexpected bot API method.");
      const response = Readable.from([JSON.stringify(failure ? { ok: false, description: token } : { ok: true, result })]);
      response.statusCode = failure || 200;
      callback(response);
    };
    return request;
  });
  return primary;
}

function profile(t, url, secure = false) {
  const temp = tempWorkspace();
  useProvider(url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "home") });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env");
  globalThis.__sparkChatProfileConfigFile = process.env.SPARK_CHAT_CONFIG_FILE;
  if (secure) globalThis.__sparkChatSecureStorage = {
    isAvailable: () => true,
    encrypt: text => Buffer.from(text).toString("base64"),
    decrypt: text => Buffer.from(text, "base64").toString(),
  };
  t.after(async () => {
    for (const id of globalThis.__relayTelegram?.entries.keys() ?? []) await operation("disconnect", undefined, undefined, id);
    delete globalThis.__relayTelegram;
    delete globalThis.__sparkChatProfileConfigFile;
    delete globalThis.__sparkChatSecureStorage;
    closeDb();
    temp.cleanup();
  });
  return join(temp.path, "telegram.link");
}

test("only recent, direct private text from the sender is eligible for pairing and tasks", () => {
  for (const extra of [{ date: now() - 602 }, { date: now() + 120 }, { date: "0" }, { chat: { type: "group", id: 1 } },
    { from: { id: 2, is_bot: false } }, { from: { id: 1, is_bot: true } }, { forward_origin: {} }, { via_bot: {} }, { sender_chat: {} }, { text: "" }]) {
    assert.equal(privateMessage(message(1, "hello", 1, extra), 0, now()), null);
  }
  assert.equal(privateMessage(message(2, "stale", 1, { date: now() - 5 }), now(), now()), null);
  assert.equal(privateMessage({ edited_message: message(3, "edited").message }, 0, now()), null);
  assert.deepEqual(privateMessage(message(3, " hello ", 1), 0, now()), { chatId: 1, text: "hello" });
});

test("long Telegram replies keep Unicode intact and mask credentials before splitting", () => {
  const text = "a".repeat(3799) + "🙂" + "b".repeat(3790) + token + "!";
  const parts = telegramParts(text, token);
  assert.ok(parts.every(part => part.length <= 3800 && part.isWellFormed()));
  assert.equal(parts.join(""), text.replace(token, "[redacted]"));
});

test("the gateway starts disabled, rejects unsafe settings, and never replaces an existing webhook", async t => {
  const api = telegram(t);
  profile(t, "http://127.0.0.1:1");
  assert.equal((await operation("status")).state, "disconnected");
  assert.equal((await operation("pair", token, "https://example.org")).status, 403);
  assert.equal((await operation("pair", token + "/other")).status, 400);
  process.env.SPARK_PORTABLE_FIXER = "1";
  try { assert.equal((await operation("pair", token)).status, 403); } finally { delete process.env.SPARK_PORTABLE_FIXER; }
  assert.equal(api.requests.length, 0);
  api.webhook = "https://example.org/hook";
  assert.match((await operation("pair", token)).error, /webhook/);
  api.failure = 401;
  assert.match((await operation("pair", token)).error, /rejected/);
  assert.deepEqual(api.requests.map(r => r.method), ["getMe", "getWebhookInfo", "getMe"]);
});

test("a one-time code binds one account, a duplicate update starts one task, and only its answer is delivered", async t => {
  const provider = await fakeProvider((_body, response) => reply(response, { content: "The result is 42." }));
  t.after(() => provider.close());
  const file = profile(t, provider.url, true);
  const api = telegram(t);
  const pairing = await operation("pair", token);
  assert.match(pairing.command, /^\/start [\w-]{22}$/);
  assert.equal((await operation("status")).command, undefined);
  assert.equal(existsSync(file), false);
  api.queued.push(message(1, "/start bad"), message(2, pairing.command, 33, { forward_origin: {} }), message(3, pairing.command));
  await waitFor(() => api.sent.length === 1);
  assert.equal((await operation("status")).account, "••••5678");
  assert.ok(!readFileSync(file, "utf8").includes(token));
  api.queued.push(message(4, pairing.command, 33), message(5, "intruder", 33), message(6, "What is 6 times 7?"), message(6, "retry"));
  await waitFor(() => api.sent.some(row => row.text === "The result is 42."));
  const link = readTelegramLink();
  assert.equal(link.offset, 7);
  assert.deepEqual(listMessages(link.conversationId).filter(m => m.role === "user").map(m => m.content), ["What is 6 times 7?"]);
  assert.ok(provider.requests.length);
  assert.ok(!JSON.stringify(provider.requests).includes(token));
  // Each admitted prompt now has one silent team message in addition to the answer.
  assert.match(api.sent[1].text, /^Lead · Spark/);
  assert.equal(api.sent[1].disable_notification, true);
  assert.equal(api.sent.length, 3);
  assert.ok(api.sent.every(row => row.chat_id === 12345678 && row.link_preview_options.is_disabled));
  sessionFor().controller.abort();
  delete globalThis.__relayTelegram;
  assert.equal((await operation("status")).state, "connected");
  api.queued.push(message(6, "old"), message(7, "/new"));
  await waitFor(() => api.sent.length === 4);
  assert.equal(readTelegramLink().conversationId, undefined);
  assert.ok(api.requests.some(r => r.method === "getUpdates" && r.input.offset === 7));
  assert.equal((await operation("disconnect")).state, "disconnected");
  assert.equal(existsSync(file), false);
  api.queued.push(message(8, "ignored"));
  await sleep(80);
  assert.equal(api.sent.length, 4);
});

test("typing renews until the final answer and a pending poll cannot hold up delivery or lose the next message", async t => {
  const model = Promise.withResolvers(), poll = Promise.withResolvers();
  const provider = await fakeProvider(async (_body, response) => {
    await model.promise;
    reply(response, { content: "🙂 **Ready**" });
  });
  t.after(() => provider.close());
  profile(t, provider.url, true);
  const api = telegram(t), pairing = await operation("pair", token);
  api.activePoll = poll.promise;
  const actions = () => api.requests.filter(row => row.method === "sendChatAction");
  try {
    api.queued.push(message(1, pairing.command), message(2, "Tell me when you are ready."));
    await waitFor(() => api.requests.some(row => row.method === "getUpdates" && row.input.timeout === 2));
    await waitFor(() => actions().length >= 2);
    assert.ok(actions().every(row => row.input.chat_id === 12345678 && row.input.action === "typing"));
    const typing = sessionFor().typing;
    model.resolve();
    await waitFor(() => api.sent.at(-1)?.text === "🙂 Ready");
    assert.deepEqual(api.sent.at(-1).entities, [{ type: "bold", offset: 3, length: 5 }]);
    assert.ok(typing.signal.aborted);
    api.queued.push(message(3, "/status"));
  } finally {
    model.resolve();
    poll.resolve();
  }
  await waitFor(() => api.sent.at(-1)?.text.startsWith("Current agent:"));
  assert.equal(api.sent.length, 4);
});

test("rejected typing and formatting still deliver the readable answer once", async t => {
  const provider = await fakeProvider((_body, response) => reply(response, { content: "**Ready**" }));
  t.after(() => provider.close());
  profile(t, provider.url, true);
  const api = telegram(t), pairing = await operation("pair", token);
  api.rejectEntities = api.rejectTyping = true;
  api.queued.push(message(1, pairing.command), message(2, "Are you ready?"));
  await waitFor(() => api.sent.at(-1)?.text === "Ready" && !readTelegramLink()?.commandId);
  assert.equal(api.requests.filter(row => row.method === "sendChatAction").length, 1);
  const attempts = api.requests.filter(row => row.method === "sendMessage" && row.input.text === "Ready");
  assert.deepEqual(attempts.map(row => Boolean(row.input.entities)), [true, false]);
  assert.equal(api.sent.length, 3);
});

function tap(id, sent, row, account = 12345678, key = sent.reply_markup.inline_keyboard[row][0].callback_data) {
  return { update_id: id, callback_query: {
    id: "click_" + id, from: { id: account, is_bot: false }, data: key,
    message: { message_id: sent.message_id, date: now(), chat: { id: account, type: "private" } },
  } };
}

test("a rich reply is one native Telegram message with headings, a table and code", async t => {
  const content = "## Café 🙂\n\n- One\n- Two\n\n|Name|Value|\n|---|---|\n|A|2|\n\n`report.md`";
  const provider = await fakeProvider((_body, response) => reply(response, { content }));
  t.after(() => provider.close());
  profile(t, provider.url, true);
  const api = telegram(t), pairing = await operation("pair", token);
  api.richStatus = 200;
  api.queued.push(message(1, pairing.command), message(2, "Write a short report."));
  await waitFor(() => api.sent.length >= 2 && !readTelegramLink()?.commandId);
  assert.equal(api.sent.length, 3);
  const rich = api.sent.at(-1).rich_message;
  assert.ok(rich.skip_entity_detection);
  for (const tag of ["<h2>Café 🙂</h2>", "<ul>", "<table", "<th>Name</th>", "<td>2</td>", "<code>report.md</code>"]) {
    assert.ok(rich.html.includes(tag), tag);
  }
  assert.ok(listMessages(readTelegramLink().conversationId).some(message => message.content === content));
});

test("rich fallback requires an explicit rejection and never retries throttling or uncertain delivery", async t => {
  const api = telegram(t);
  const send = () => sendRichTelegram(token, 12345678, "<p>Example</p>", new AbortController().signal);
  for (const status of [400, 404]) {
    api.richStatus = status;
    assert.equal(await send(), false);
  }
  for (const status of [401, 429, 500]) {
    api.richStatus = status;
    await assert.rejects(send());
  }
  assert.equal(api.requests.length, 5);
  assert.equal(api.sent.length, 0);
});

async function modelFixture(t) {
  const models = ["test-model", "qwen-thinking", ...Array.from({ length: 10 }, (_, i) => "other-" + i)];
  const bodies = [];
  const provider = await fakeProvider((body, response, _n, request) => {
    if (request.url === "/v1/models") return response.end(JSON.stringify({ data: models.map(id => ({ id })) }));
    if (request.url === "/props") return response.end(JSON.stringify({
      model_alias: "qwen-thinking", chat_template: "{% if enable_thinking is defined and enable_thinking is false %}<think></think>{% endif %}",
    }));
    if (body.stream) bodies.push(body);
    reply(response, { content: "Got it." });
  }, { metadata: true });
  t.after(() => provider.close());
  profile(t, provider.url, true);
  const api = telegram(t), pairing = await operation("pair", token);
  api.queued.push(message(1, pairing.command));
  await waitFor(() => api.sent.length === 1);
  let id = 1;
  async function send(text, account) {
    const count = api.sent.length;
    api.queued.push(typeof text === "string" ? message(++id, text, account) : tap(++id, text.menu, text.row, account));
    // Ignored senders advance the live poll cursor without writing to the paired account's saved state.
    if (account) return waitFor(() => api.requests.some(row => row.method === "getUpdates" && row.input.offset > id));
    await waitFor(() => readTelegramLink().offset > id);
    await waitFor(() => api.sent.length > count && !readTelegramLink().commandId);
    return api.sent.at(-1);
  }
  const pick = (menu, pattern) => {
    const row = menu.reply_markup.inline_keyboard.findIndex(([button]) => pattern.test(button.text));
    assert.notEqual(row, -1, String(pattern));
    return { menu, row };
  };
  return { api, bodies, models, send, pick };
}

test("Telegram keeps model and thinking choices per agent across restart without editing the desktop", async t => {
  const { api, bodies, send, pick } = await modelFixture(t);
  const original = bots();
  writeBotProfiles(original.map(bot => bot.id === "spark" ? { ...bot, endpoint: "test", model: "test-model" } : bot), { author: "user" });
  const preferences = uiPreferences();
  const menu = await send("/model qwen");
  assert.equal(menu.reply_markup.inline_keyboard.length, 1);
  const choice = pick(menu, /qwen-thinking/);
  await send(choice, 77);
  assert.equal(readTelegramLink().preferences, undefined);
  await send(choice);
  const thinking = await send("/thinking");
  await send(pick(thinking, /^Off/));
  assert.equal(bodies.length, 0);
  await send("Send a greeting.");
  const first = readTelegramLink().conversationId;
  assert.equal(bodies.at(-1).model, "qwen-thinking");
  assert.equal(bodies.at(-1).chat_template_kwargs.enable_thinking, false);
  assert.equal(bots().find(b => b.id === "spark").model, "test-model");
  assert.deepEqual(uiPreferences().modelReasoning, preferences.modelReasoning);
  // Separate private bots replace switching an agent inside an existing chat.
  const second = await operation("pair", secondToken, undefined, "researcher");
  api.other.queued.push(message(1, second.command), message(2, "/status"));
  await waitFor(() => api.other.sent.length === 2);
  assert.doesNotMatch(api.other.sent.at(-1).text, /qwen-thinking/);
  sessionFor("researcher").controller.abort();
  sessionFor().controller.abort();
  delete globalThis.__relayTelegram;
  assert.equal((await operation("status")).state, "connected");
  assert.equal((await operation("status", undefined, undefined, "researcher")).agent, "Scout");
  assert.equal(readTelegramLink().conversationId, first);
  assert.match((await send("/status")).text, /qwen-thinking.+\nThinking: off/);
  await send(pick(await send("/thinking"), /Use Relay setting/));
  await send(pick(await send("/model"), /Use agent default/));
  await send("Send another greeting.");
  assert.equal(bodies.at(-1).model, "test-model");
  assert.equal(readTelegramLink().conversationId, first);
});

test("a removed connection cannot reroute the next message and a model without thinking offers no fake controls", async t => {
  const { send, pick, bodies } = await modelFixture(t);
  await send(pick(await send("/model"), /qwen-thinking/));
  const { LLM_TEST_TYPE, LLM_ENDPOINTS } = process.env;
  try {
    process.env.LLM_TEST_TYPE = "anthropic";
    const note = await send("/thinking");
    assert.equal(note.reply_markup, undefined);
    assert.match(note.text, /not supported/);
    process.env.LLM_ENDPOINTS = "missing";
    const blocked = await send("Do not switch providers.");
    assert.match(blocked.text, /unavailable/);
    assert.equal(bodies.length, 0);
  } finally {
    Object.assign(process.env, { LLM_TEST_TYPE, LLM_ENDPOINTS });
  }
});

test("model pages expire and reject removed models and unpaired accounts", async t => {
  const { send, pick, models, api } = await modelFixture(t);
  await send("/model", 77);
  assert.equal(api.sent.length, 1);
  const page = await send("/model");
  const next = await send(pick(page, /Next/));
  assert.match(next.text, /2\/2/);
  assert.ok(pick(next, /Previous/));
  const choice = pick(next, /other-9/);
  models.pop();
  assert.match((await send(choice)).text, /no longer available/);
  const previous = await send("/model");
  sessionFor().menu.expires = Date.now() - 1;
  const count = api.sent.length;
  api.queued.push(tap(40, previous, 1));
  await waitFor(() => readTelegramLink().offset === 41);
  assert.equal(api.sent.length, count);
  assert.equal(readTelegramLink().preferences, undefined);
});

// The owner replaced in-chat agent switching with one dedicated BotFather bot per saved agent.
test("separate bots can serve the same account, restart and start fresh independently", async t => {
  const provider = await fakeProvider((_body, response) => reply(response, { content: "Received." }));
  t.after(() => provider.close());
  const file = profile(t, provider.url, true);
  const api = telegram(t);
  const forScout = (op, key) => operation(op, key, undefined, "researcher");
  const [a, duplicate] = await Promise.all([operation("pair", token), forScout("pair", token)]);
  assert.match(duplicate.error, /already in use/);
  const b = await forScout("pair", secondToken);
  assert.notEqual(a.command, b.command);
  api.queued.push(message(1, b.command), message(2, a.command));
  api.other.queued.push(message(1, a.command), message(2, b.command));
  await waitFor(() => api.sent.length === 1 && api.other.sent.length === 1);
  assert.match(api.sent[0].text, /Spark/);
  assert.match(api.other.sent[0].text, /Scout/);
  assert.match((await forScout("pair", token)).error, /Disconnect/);
  api.queued.push(message(3, "Remember my first chat."));
  api.other.queued.push(message(3, "What is the next step?"));
  await waitFor(() => [api, api.other].every(bot => bot.sent.at(-1)?.text === "Received."));
  const first = readTelegramLink().conversationId, second = readTelegramLink("researcher").conversationId;
  assert.equal(getConversation(first).bot_id, "spark");
  assert.equal(getConversation(second).bot_id, "researcher");
  assert.notEqual(second, first);
  assert.deepEqual(listMessages(second).filter(row => row.role === "user").map(row => row.content), ["What is the next step?"]);
  assert.match(api.sent[1].text, /Lead · Spark/);
  assert.match(api.other.sent[1].text, /Lead · Scout/);
  assert.ok(!readFileSync(file, "utf8").includes(secondToken));
  for (const id of ["spark", "researcher"]) sessionFor(id).controller.abort();
  delete globalThis.__relayTelegram;
  assert.equal((await operation("status")).agent, "Spark");
  assert.equal((await forScout("status")).agent, "Scout");
  api.queued.push(message(4, "/agent"), message(5, "/agents"));
  await waitFor(() => readTelegramLink().offset === 6);
  assert.equal(api.sent.at(-1).reply_markup, undefined);
  assert.doesNotMatch(api.sent.at(-1).text, /agent|Scout/);
  assert.equal(readTelegramLink().conversationId, first);
  api.queued.push(message(6, "/new"));
  await waitFor(() => readTelegramLink().offset === 7);
  assert.equal(readTelegramLink().conversationId, undefined);
  assert.equal(readTelegramLink("researcher").conversationId, second);
  assert.equal((await operation("disconnect")).state, "disconnected");
  api.other.queued.push(message(4, "/status"));
  await waitFor(() => api.other.sent.at(-1)?.text.startsWith("Current agent: Scout"));
  assert.equal(readTelegramLink("researcher").conversationId, second);
  assert.equal(readTelegramLink(), undefined);
  assert.ok(api.requests.some(request => request.input.allowed_updates?.includes("callback_query")));
});

test("a removed bot cannot send a prompt to Spark and its link can still be revoked", async t => {
  profile(t, "http://127.0.0.1:1", true);
  const original = bots();
  const custom = saveBot({ ...original[0], id: undefined, name: "My editor", teammates: [] });
  const api = telegram(t), pairing = await operation("pair", token, undefined, custom.id);
  api.queued.push(message(1, pairing.command));
  await waitFor(() => api.sent.length === 1);
  assert.equal((await operation("status", undefined, undefined, custom.id)).agent, custom.name);
  writeBotProfiles(original, { author: "user" });
  api.queued.push(message(2, "Check this draft."));
  await waitFor(() => api.sent.at(-1)?.text.includes("unavailable"));
  const link = readTelegramLink(custom.id);
  assert.equal(link.agentId, custom.id);
  assert.equal(link.conversationId, undefined);
  assert.equal(link.commandId, undefined);
  assert.equal((await operation("disconnect", undefined, undefined, custom.id)).state, "disconnected");
  assert.equal((await operation("pair", token, undefined, custom.id)).status, 400);
  assert.equal((await operation("pair", token, undefined, "")).status, 400);
});

test("a shared pairing returns to Spark without forwarding another agent's pending work", async t => {
  const api = telegram(t), file = profile(t, "http://127.0.0.1:1", true);
  const previous = { format: "relay.telegram.v1", id: "shared", token, username: "relay_test_bot", chatId: 12345678,
    offset: 51, since: now() - 3, agentId: "researcher", conversationId: "private", commandId: "telegram_shared_50", delivered: 1,
    otherChats: [{ agentId: "spark", conversationId: "prior" }], preferences: [{ agentId: "spark" }, { agentId: "researcher" }] };
  writeFileSync(file, globalThis.__sparkChatSecureStorage.encrypt(JSON.stringify(previous)));
  assert.equal((await operation("status")).agent, "Spark");
  const saved = readTelegramLink();
  assert.equal(saved.conversationId, "prior");
  assert.equal(saved.commandId, undefined);
  assert.equal(saved.delivered, undefined);
  assert.equal(saved.otherChats, undefined);
  assert.deepEqual(saved.preferences, [{ agentId: "spark" }]);
  assert.equal(saved.offset, 51);
  api.queued.push(message(51, "/status"));
  await waitFor(() => api.sent.length === 1);
  assert.match(api.sent[0].text, /Current agent: Spark/);
  assert.equal(readTelegramLink().conversationId, "prior");
});

test("menu callbacks are bound to one bot, message, account and choice even for the same Telegram account", async t => {
  const { api, send, pick } = await modelFixture(t);
  const second = await operation("pair", secondToken, undefined, "researcher");
  api.other.queued.push(message(1, second.command), message(2, "/model"));
  const menu = await send("/model");
  await waitFor(() => api.other.sent.length === 2);
  const { row } = pick(menu, /qwen-thinking/);
  const wrong = tap(4, menu, row);
  wrong.callback_query.message.message_id++;
  api.queued.push(tap(3, menu, row, 42), wrong, tap(5, menu, row, 12345678, "researcher"));
  api.other.queued.push(tap(3, menu, row));
  await waitFor(() => readTelegramLink().offset === 6 && readTelegramLink("researcher").offset === 4);
  assert.equal(readTelegramLink().preferences, undefined);
  assert.equal(readTelegramLink("researcher").preferences, undefined);
  api.queued.push(tap(6, menu, row), tap(7, menu, 0));
  await waitFor(() => readTelegramLink().offset === 8);
  assert.equal(readTelegramLink().preferences[0].choice.model, "qwen-thinking");
  assert.equal(readTelegramLink("researcher").preferences, undefined);
});

for (const mode of ["button", "text", "stop"]) test("an agent question over Telegram waits only for the paired chat: " + mode, async t => {
  const args = { question: "Which audience?", options: ["Team", "Customers"] };
  let asked = false, answer;
  const provider = await fakeProvider((body, res) => {
    if (!body.stream) return res.end(JSON.stringify({ choices: [{ message: { content: "Message" } }] }));
    if (!asked) {
      assert.ok(body.tools?.some(tool => tool.function.name === "ask_user"));
      asked = true;
      return reply(res, { calls: [{ name: "ask_user", args }] });
    }
    answer = body.messages.find(row => row.role === "tool")?.content;
    reply(res, { content: "Here is your introduction." });
  });
  t.after(() => provider.close());
  profile(t, provider.url, true);
  const api = telegram(t), pair = await operation("pair", token);
  api.queued.push(message(1, pair.command), message(2, "Ask me which audience to use, then write an introduction."));
  await waitFor(() => api.sent.at(-1)?.reply_markup);
  const menu = api.sent.at(-1);
  assert.match(menu.text, /Which audience/);
  assert.equal(sessionFor().typing, undefined);
  assert.equal(menu.reply_markup.inline_keyboard.length, 2);
  api.queued.push(tap(3, menu, 0, 33), message(4, "Sent before the prompt", 12345678, { message_id: 1 }),
    message(5, "/agent"), message(6, "/status"));
  await waitFor(() => api.sent.at(-1)?.reply_markup && api.sent.at(-1) !== menu);
  assert.equal(answer, undefined);
  const current = api.sent.at(-1);
  api.queued.push(tap(7, menu, 0), mode === "button" ? tap(8, current, 1) : message(8, mode === "text" ? "Reviewers" : "/stop"));
  await waitFor(() => !readTelegramLink()?.commandId);
  if (mode === "stop") {
    assert.ok(api.sent.some(row => row.text === "Task stopped."));
    assert.equal(answer, undefined);
  } else {
    assert.match(answer, mode === "button" ? /Customers/ : /Reviewers/);
    assert.ok(api.sent.some(row => row.text === "Here is your introduction."));
  }
});

test("session-only pairing expires and a late command cannot connect", async t => {
  const file = profile(t, "http://127.0.0.1:1");
  const api = telegram(t);
  const pairing = await operation("pair", token);
  assert.equal(pairing.persistent, false);
  const clock = t.mock.method(Date, "now", () => pairing.expires + 1);
  api.queued.push(message(1, pairing.command));
  await sleep(100);
  clock.mock.restore();
  assert.equal((await operation("status")).state, "disconnected");
  assert.equal(api.sent.length, 0);
  assert.equal(existsSync(file), false);
});

test("only the paired chat can check and stop its active run, and busy messages never become future tasks", async t => {
  const provider = await fakeProvider(() => { /* Keep the agent waiting for a model until /stop. */ });
  t.after(() => provider.close());
  const file = profile(t, provider.url);
  const api = telegram(t);
  const pairing = await operation("pair", token);
  api.queued.push(message(1, pairing.command), message(2, "Tell me a story."));
  await waitFor(() => provider.requests.length > 0);
  api.queued.push(message(3, "/stop", 456), message(4, "/status"), message(5, "Second task."));
  await waitFor(() => api.sent.length >= 4);
  assert.match(api.sent[2].text, /Working/);
  assert.match(api.sent[3].text, /not queued/);
  assert.equal((await operation("status")).working, true);
  api.queued.push(message(6, "/stop"));
  await waitFor(() => api.sent.some(row => row.text === "Task stopped."));
  assert.equal((await operation("status")).working, false);
  assert.ok(api.sent.every(row => row.chat_id === 12345678));
  assert.equal(existsSync(file), false);
});

test("an installed local model is selected without loading and cannot fall back if removed", llamaOnly, async t => {
  const { api, bodies, pick, send } = await modelFixture(t);
  const path = join(modelHome(), "local-choice.gguf");
  mkdirSync(modelHome(), { recursive: true });
  writeFileSync(path, ggufModel());
  const menu = await send("/model");
  const selection = pick(menu, /Local · local-choice · Installed/);
  assert.ok(!JSON.stringify(api.sent).includes(path));
  assert.match((await send(selection)).text, /Loads on your next message/);
  assert.equal(bodies.length, 0);
  assert.equal(readTelegramLink().preferences[0].local.file, path);
  unlinkSync(path);
  const error = await send("Answer me locally.");
  assert.match(error.text, /unavailable/);
  assert.equal(bodies.length, 0);
  assert.equal(readTelegramLink().commandId, undefined);
  assert.equal(readTelegramLink().conversationId, undefined);
  await send(pick(await send("/model"), /Use agent default/));
  assert.equal(readTelegramLink().preferences[0].local, undefined);
});

test("one team message follows the actual hybrid advisor and teammate without revealing the task", async t => {
  let index = 0;
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Title" } }] }));
    if (body.messages.some(row => row.role === "user" && row.content.includes("Private notes"))) return reply(response, { content: "Done." });
    if (index < 2) {
      const bot_id = ["spark", "researcher"][index++];
      return reply(response, { calls: [{ name: "delegate_tasks", args: { tasks: [{ bot_id, title: "Hidden " + bot_id, prompt: "Private notes" }] } }] });
    }
    reply(response, { content: "Ready." });
  });
  const guest = await fakeProvider((_body, response) => reply(response, { content: "Second opinion." }));
  t.after(() => Promise.all([provider.close(), guest.close()]));
  profile(t, provider.url, true);
  Object.assign(process.env, { LLM_ENDPOINTS: "test,guest", LLM_GUEST_URL: guest.url, LLM_GUEST_LABEL: "Consultant",
    LLM_GUEST_TYPE: "openai", LLM_MAX_ROUNDS: "14" });
  saveHarnessSettings({ ...harnessSettings(), hybridAgents: { enabled: true, endpoint: "guest", model: "reviewer", review: false } });
  const api = telegram(t), pair = await operation("pair", token);
  api.queued.push(message(1, pair.command), message(2, "Ask a colleague for a second opinion."));
  await waitFor(() => api.sent.some(row => row.text === "Ready."));
  await waitFor(() => api.sent[1].text.includes("Scout"));
  assert.equal(api.sent.length, 3);
  assert.match(api.sent[1].text, /Lead · Spark/);
  assert.match(api.sent[1].text, /Hybrid advisor\nreviewer · Consultant/);
  assert.match(api.sent[1].text, /Teammate · Scout/);
  assert.doesNotMatch(api.sent[1].text, /Hidden|Private notes|second opinion|https?:/);
  assert.ok(guest.requests.length);
});

// Exercise the real GGUF inventory, model lock, loader, chat route and loopback HTTP. Only the server process is a stand-in.
for (const withdraw of [false, true]) test("load a cold model on the first prompt, withdraw during startup: " + withdraw, llamaOnly, async t => {
  const local = createServer(), ready = Promise.withResolvers(), prompts = [];
  await new Promise(resolve => local.listen(0, "127.0.0.1", resolve));
  const port = local.address().port;
  await new Promise(resolve => local.close(resolve));
  const previous = { ...process.env };
  const path = "cold-local", pid = 900000001;
  let launches = 0;
  t.after(() => {
    local.closeAllConnections();
    local.close();
    t.mock.restoreAll();
    syncBuiltinESMExports();
    for (const key of ["sparkChatLlama", "sparkLocalModelChanging", "sparkNativeRuntime", "sparkLlamaHelp", "sparkHardwareProbe"]) delete globalThis[key];
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
  });
  const kill = process.kill.bind(process), execute = childProcess.execFile, spawn = childProcess.spawn;
  t.mock.method(process, "kill", (id, signal) => id === pid ? true : kill(id, signal));
  t.mock.method(childProcess, "execFile", (...args) => {
    if (args[0] === process.execPath && args[1]?.[0] === "--help") return void args.at(-1)(null, "", "");
    return execute(...args);
  });
  t.mock.method(childProcess, "spawn", (exe, args, options) => {
    if (!args?.includes("--alias")) return spawn(exe, args, options);
    assert.equal(exe, process.execPath);
    assert.equal(args[args.indexOf("--alias") + 1], path);
    launches++;
    local.on("request", async (request, response) => {
      await ready.promise;
      if (request.url === "/v1/models") return response.end(JSON.stringify({ data: [{ id: path }] }));
      if (request.method === "GET") return response.end("{}");
      let text = "";
      for await (const chunk of request.setEncoding("utf8")) text += chunk;
      const body = JSON.parse(text);
      if (body.stream) prompts.push(body);
      reply(response, { content: "Local answer." });
    });
    local.listen(port, "127.0.0.1");
    return Object.assign(new EventEmitter(), { stderr: new EventEmitter(), pid });
  });
  syncBuiltinESMExports();
  profile(t, "http://127.0.0.1:" + port + "/v1", true);
  Object.assign(process.env, { LLAMA_PORT: String(port), LLAMA_SERVER_EXE: process.execPath, LLAMA_MODEL_DIRS: "" });
  mkdirSync(modelHome(), { recursive: true });
  writeFileSync(join(modelHome(), path + ".gguf"), ggufModel());
  const api = telegram(t), pairing = await operation("pair", token);
  api.queued.push(message(1, pairing.command), message(2, "/model cold-local"));
  await waitFor(() => api.sent.at(-1)?.reply_markup);
  const menu = api.sent.at(-1);
  assert.match(menu.reply_markup.inline_keyboard[0][0].text, /Installed/);
  api.queued.push(tap(3, menu, 0));
  await waitFor(() => readTelegramLink().offset === 4);
  assert.equal(launches, 0);
  api.queued.push(message(4, withdraw ? "Withdraw this request." : "Answer locally."));
  try {
    await waitFor(() => launches === 1 && api.sent.some(row => row.text.startsWith("Loading model")));
    if (withdraw) {
      api.queued.push(message(5, "/stop"));
      await waitFor(() => api.sent.some(row => row.text.includes("cancelled")));
    }
  } finally { ready.resolve(); }
  await waitFor(() => !sessionFor().loading);
  if (withdraw) {
    assert.equal(prompts.length, 0);
    api.queued.push(message(6, "Answer locally."));
  }
  await waitFor(() => api.sent.at(-1)?.text === "Local answer.");
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].model, path);
  assert.equal(launches, 1);
  assert.equal(api.sent.filter(row => row.text.startsWith("Loading model")).length, 1);
  assert.equal(readTelegramLink().preferences[0].choice.model, path);
});
