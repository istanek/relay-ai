import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { streamTurn, resolveEndpoint, backendQuirks } from "../lib/provider.ts";
import { sseData } from "../lib/sse.ts";
import { fakeProvider, reply, useProvider } from "./helpers.mjs";
import { modelContext } from "../lib/modelContext.ts";
const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const setup = async handler => { const fake = await fakeProvider(handler); cleanups.push(() => fake.close()); useProvider(fake.url); return fake; };
const cfg = () => ({ endpoint: resolveEndpoint("test"), model: "test-model", maxTokens: 512, temperature: 0.3, enableThinking: true });
const callbacks = () => ({ onDelta() {}, onThinking() {} });

test("SSE handles split UTF-8, CRLF, comments and a final unterminated frame", async () => {
  const bytes = new TextEncoder().encode(': comment\r\ndata: {"text":"Ž🦊"}\r\n\r\ndata: [DONE]');
  const body = new ReadableStream({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close(); } });
  const payloads = [];
  for await (const payload of sseData(body)) payloads.push(payload);
  assert.deepEqual(payloads, ['{"text":"Ž🦊"}', '[DONE]']);
});

test("optional-field fallbacks stay scoped to their endpoint", async () => {
  const fake = await setup((body, response) => {
    if (body.chat_template_kwargs) { response.writeHead(400); response.end("Unsupported chat_template_kwargs"); }
    else if (body.think !== undefined) { response.writeHead(400); response.end("Unsupported think"); }
    else reply(response, { content: "ok" });
  });
  const result = await streamTurn([{ role: "user", content: "hello" }], cfg(), callbacks());
  assert.equal(result.content, "ok");
  assert.equal(fake.requests.length, 3);
  assert.deepEqual(backendQuirks(fake.url), { chatTemplateKwargs: false, thinkField: false });
  assert.deepEqual(backendQuirks(fake.url + "/other"), { chatTemplateKwargs: true, thinkField: true });
});

test("transient provider failures retry before any streamed output", async () => {
  const fake = await setup((_body, response, count) => {
    if (count === 1) { response.writeHead(503, { "retry-after": "0" }); response.end("Busy"); }
    else reply(response, { content: "recovered" });
  });
  const result = await streamTurn([{ role: "user", content: "hello" }], cfg(), callbacks());
  assert.equal(fake.requests.length, 2);
  assert.equal(result.content, "recovered");
});

test("truncated tool generations are never executed as repaired actions", async () => {
  await setup((_body, response) => reply(response, { calls: [{ name: "write_file", args: '{"path":"x","content":"cut' }], finish: "length" }));
  await assert.rejects(streamTurn([{ role: "user", content: "write" }], cfg(), callbacks()), /cut off/);
});

test("an interrupted stream keeps its delivered text but does not retry the request", async () => {
  const fake = await setup((_body, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
  });
  let text = "";
  await assert.rejects(streamTurn([{ role: "user", content: "hi" }], cfg(), { ...callbacks(), onDelta: delta => text += delta }), /ended before/);
  assert.equal(text, "partial");
  assert.equal(fake.requests.length, 1);
});

test("llama.cpp metadata keeps system instructions first without changing tool pairs or images", async () => {
  const fake = await fakeProvider((body, response, _count, request) => {
    if (request.url === "/props") return response.end(JSON.stringify({ chat_template: "fixture", default_generation_settings: { n_ctx: 32768 } }));
    if (request.url === "/v1/models") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
    assert.equal(body.messages[0].role, "system");
    assert.equal(body.messages.filter(message => message.role === "system").length, 1);
    assert.match(body.messages[0].content, /Initial policy[\s\S]*Match Czech[\s\S]*Summarize only/);
    reply(response, { content: "Funguje." });
  }, { metadata: true });
  cleanups.push(() => fake.close()); useProvider(fake.url);
  const messages = [
    { role: "system", content: "Initial policy" },
    { role: "user", content: [{ type: "text", text: "Ahoj" }, { type: "image_url", image_url: { url: "data:image/png;base64,fixture" } }] },
    { role: "assistant", content: null, tool_calls: [{ id: "call-1", type: "function", function: { name: "read_file", arguments: '{}' } }] },
    { role: "tool", tool_call_id: "call-1", content: "historical evidence" },
    { role: "system", content: "Match Czech" }, { role: "system", content: "Summarize only" },
  ];
  const original = structuredClone(messages), config = cfg();
  Object.assign(config, await modelContext(config.endpoint, config.model, 32768));
  assert.equal(config.systemMessagesFirst, true);
  assert.equal((await streamTurn(messages, config, callbacks())).content, "Funguje.");
  assert.deepEqual(fake.requests.at(-1).messages.slice(1), original.filter(message => message.role !== "system"));
  assert.deepEqual(messages, original, "Wire normalization must not rewrite conversation history.");
});

test("explicit Jinja system-role rejection has a bounded fallback scoped to its endpoint", async () => {
  const fake = await setup((body, response) => {
    if (body.messages.slice(1).some(message => message.role === "system")) {
      response.writeHead(500); return response.end(JSON.stringify({ error: { message: "Jinja Exception: System message must be at the beginning." } }));
    }
    reply(response, { content: "ok" });
  });
  const messages = [{ role: "system", content: "Initial policy" }, { role: "user", content: "Hello" }, { role: "system", content: "Answer briefly" }];
  assert.equal((await streamTurn(messages, cfg(), callbacks())).content, "ok");
  assert.equal(fake.requests.length, 2);
  await streamTurn(messages, cfg(), callbacks());
  assert.equal(fake.requests.length, 3, "The known template constraint is applied before the next request.");
  const other = await setup((body, response) => { assert.equal(body.messages.at(-1).role, "system"); reply(response, { content: "other" }); });
  await streamTurn(messages, cfg(), callbacks()); assert.equal(other.requests.length, 1);
});

test("other internal server errors are never mistaken for a template ordering failure", async () => {
  const fake = await setup((_body, response) => { response.writeHead(500); response.end("CUDA allocation failed"); });
  await assert.rejects(streamTurn([{ role: "user", content: "Hello" }], cfg(), callbacks()), /CUDA allocation failed/);
  assert.equal(fake.requests.length, 1);
});
