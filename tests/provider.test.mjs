import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { streamTurn, resolveEndpoint, backendQuirks } from "../lib/provider.ts";
import { sseData } from "../lib/sse.ts";
import { fakeProvider, reply, useProvider } from "./helpers.mjs";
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
