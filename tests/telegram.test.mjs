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
import { telegramParts } from "../lib/integrations/telegramApi.ts";
import { closeDb, listMessages } from "../lib/storage/db.ts";
import { readTelegramLink } from "../lib/storage/telegramLink.ts";

const token = "123456789:" + "mock".repeat(9);
const now = () => Math.floor(Date.now() / 1000);
function message(id, text, account = 12345678, extra = {}) {
  return { update_id: id, message: { date: now(), chat: { id: account, type: "private" }, from: { id: account, is_bot: false }, text, ...extra } };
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
      if (method === "getMe") result = { username: "relay_test_bot", is_bot: true };
      else if (method === "getWebhookInfo") result = { url: api.webhook };
      else if (method === "getUpdates") {
        await sleep(30);
        if (options.signal.aborted) { request.emit("error", new Error("Cancelled")); return; }
        result = queued.splice(0, 20);
      } else if (method === "sendMessage") { sent.push(input); result = {}; }
      else throw new Error("Unexpected bot API method.");
      const response = Readable.from([JSON.stringify(api.failure ? { ok: false, description: token } : { ok: true, result })]);
      response.statusCode = api.failure || 200;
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
