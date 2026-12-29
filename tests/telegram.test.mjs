import test from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fakeProvider, reply, useProvider, tempWorkspace } from "./helpers.mjs";
import { POST } from "../app/api/integrations/route.ts";
import { privateMessage } from "../lib/integrations/telegramChat.ts";
import { sendRichTelegram, telegramParts } from "../lib/integrations/telegramApi.ts";
import { closeDb, getConversation, listMessages } from "../lib/storage/db.ts";
import { uiPreferences } from "../lib/storage/uiPreferences.ts";
import { readTelegramLink } from "../lib/storage/telegramLink.ts";
import { bots, saveBot, writeBotProfiles } from "../lib/team/bots.ts";

const token = "123456789:" + "mock".repeat(9);
const now = () => Math.floor(Date.now() / 1000);
function message(id, text, account = 12345678, extra = {}) {
  return { update_id: id, message: { message_id: id + 100, date: now(), chat: { id: account, type: "private" }, from: { id: account, is_bot: false }, text, ...extra } };
}

async function operation(operation, key, origin = "http://127.0.0.1") {
  const res = await POST(new Request("http://127.0.0.1/api/integrations", {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ action: "telegram", operation, token: key }),
  }));
  const data = await res.json();
  assert.ok(!JSON.stringify(data).includes(token));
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
  const queued = [], sent = [], requests = [];
  const api = { queued, sent, requests, webhook: "", failure: 0 };
  t.mock.method(https, "request", (options, callback) => {
    assert.equal(options.hostname, "api.telegram.org");
    assert.ok(options.path.startsWith("/bot" + token + "/"));
    const request = new EventEmitter();
    request.end = async body => {
      const method = options.path.split("/").pop(), input = JSON.parse(body);
      requests.push({ method, input });
      let result;
      let failure = api.failure;
      if (method === "getMe") result = { username: "relay_test_bot", is_bot: true };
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
  return api;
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
    await operation("disconnect");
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
  assert.equal(api.sent.length, 2);
  assert.ok(api.sent.every(row => row.chat_id === 12345678 && row.link_preview_options.is_disabled));
  globalThis.__relayTelegram.session.controller.abort();
  delete globalThis.__relayTelegram;
  assert.equal((await operation("status")).state, "connected");
  api.queued.push(message(6, "old"), message(7, "/new"));
  await waitFor(() => api.sent.length === 3);
  assert.equal(readTelegramLink().conversationId, undefined);
  assert.ok(api.requests.some(r => r.method === "getUpdates" && r.input.offset === 7));
  assert.equal((await operation("disconnect")).state, "disconnected");
  assert.equal(existsSync(file), false);
  api.queued.push(message(8, "ignored"));
  await sleep(80);
  assert.equal(api.sent.length, 3);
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
    const typing = globalThis.__relayTelegram.session.typing;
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
  assert.equal(api.sent.length, 3);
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
  assert.equal(api.sent.length, 2);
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
  assert.equal(api.sent.length, 2);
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
  const { bodies, send, pick } = await modelFixture(t);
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
  await send(pick(await send("/agent"), /Scout/));
  assert.doesNotMatch((await send("/status")).text, /qwen-thinking/);
  globalThis.__relayTelegram.session.controller.abort();
  delete globalThis.__relayTelegram;
  assert.equal((await operation("status")).state, "connected");
  await send(pick(await send("/agent"), /Spark/));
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
  globalThis.__relayTelegram.session.menu.expires = Date.now() - 1;
  const count = api.sent.length;
  api.queued.push(tap(40, previous, 1));
  await waitFor(() => readTelegramLink().offset === 41);
  assert.equal(api.sent.length, count);
  assert.equal(readTelegramLink().preferences, undefined);
});

test("the agent menu uses the live roster and preserves separate chats across selection, restart and /new", async t => {
  const provider = await fakeProvider((_body, response) => reply(response, { content: "Received." }));
  t.after(() => provider.close());
  profile(t, provider.url, true);
  const api = telegram(t), pairing = await operation("pair", token);
  api.queued.push(message(1, pairing.command), message(2, "Remember my first chat."));
  await waitFor(() => api.sent.at(-1)?.text === "Received." && !readTelegramLink()?.commandId);
  const first = readTelegramLink().conversationId;
  api.queued.push(message(3, "/agent"));
  await waitFor(() => api.sent.at(-1)?.reply_markup);
  const menu = api.sent.at(-1);
  assert.deepEqual(menu.reply_markup.inline_keyboard.map(([b]) => b.text), ["✓ Spark", "Scout", "Forge", "Sage"]);
  const wrong = tap(5, menu, 1);
  wrong.callback_query.message.message_id++;
  api.queued.push(tap(4, menu, 1, 42), wrong, tap(6, menu, 1, 12345678, "researcher"));
  await waitFor(() => readTelegramLink().offset === 7);
  assert.equal(readTelegramLink().conversationId, first);
  assert.equal(readTelegramLink().agentId, undefined);
  api.queued.push(tap(7, menu, 1), tap(8, menu, 2), message(9, "What is the next step?"));
  await waitFor(() => api.sent.filter(row => row.text === "Received.").length === 2 && !readTelegramLink().commandId);
  const second = readTelegramLink().conversationId;
  assert.equal(readTelegramLink().agentId, "researcher");
  assert.equal(getConversation(second).bot_id, "researcher");
  assert.notEqual(second, first);
  assert.deepEqual(listMessages(second).filter(row => row.role === "user").map(row => row.content), ["What is the next step?"]);
  globalThis.__relayTelegram.session.controller.abort();
  delete globalThis.__relayTelegram;
  assert.equal((await operation("status")).agent, "Scout");
  api.queued.push(message(10, "/agent"));
  await waitFor(() => api.sent.at(-1)?.reply_markup);
  api.queued.push(tap(11, api.sent.at(-1), 0));
  await waitFor(() => readTelegramLink().agentId === "spark");
  assert.equal(readTelegramLink().conversationId, first);
  api.queued.push(message(12, "/new"), message(13, "/agent"));
  await waitFor(() => api.sent.at(-1)?.reply_markup);
  assert.equal(readTelegramLink().conversationId, undefined);
  api.queued.push(tap(14, api.sent.at(-1), 1));
  await waitFor(() => readTelegramLink().agentId === "researcher");
  assert.equal(readTelegramLink().conversationId, second);
  assert.ok(api.requests.some(request => request.input.allowed_updates?.includes("callback_query")));
});

test("a paired account can pick a newly created agent and never falls back to Spark after removal", async t => {
  profile(t, "http://127.0.0.1:1", true);
  const api = telegram(t), pairing = await operation("pair", token);
  api.queued.push(message(1, pairing.command));
  await waitFor(() => api.sent.length === 1);
  const original = bots();
  const custom = saveBot({ ...original[0], id: undefined, name: "My editor", teammates: [] });
  api.queued.push(message(2, "/agent"));
  await waitFor(() => api.sent.at(-1)?.reply_markup);
  const menu = api.sent.at(-1), row = menu.reply_markup.inline_keyboard.findIndex(([button]) => button.text === custom.name);
  assert.ok(row >= 0);
  api.queued.push(tap(3, menu, row), message(4, "/agent"));
  await waitFor(() => api.sent.at(-1)?.reply_markup && api.sent.at(-1) !== menu);
  const selected = api.sent.at(-1);
  assert.equal(selected.reply_markup.inline_keyboard[row][0].text, "✓ My editor");
  writeBotProfiles(original, { author: "user" });
  api.queued.push(tap(5, selected, row), message(6, "Check this draft."));
  await waitFor(() => api.sent.at(-1)?.text.includes("Choose another with /agent"));
  const link = readTelegramLink();
  assert.equal(link.agentId, custom.id);
  assert.equal(link.conversationId, undefined);
  assert.equal(link.commandId, undefined);
  api.queued.push(message(7, "/agent"));
  await waitFor(() => api.sent.at(-1)?.reply_markup);
  assert.equal(api.sent.at(-1).reply_markup.inline_keyboard.length, original.length);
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
  assert.equal(globalThis.__relayTelegram.session.typing, undefined);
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
  await waitFor(() => api.sent.length >= 3);
  assert.match(api.sent[1].text, /Working/);
  assert.match(api.sent[2].text, /not queued/);
  assert.equal((await operation("status")).working, true);
  api.queued.push(message(6, "/stop"));
  await waitFor(() => api.sent.some(row => row.text === "Task stopped."));
  assert.equal((await operation("status")).working, false);
  assert.ok(api.sent.every(row => row.chat_id === 12345678));
  assert.equal(existsSync(file), false);
});
