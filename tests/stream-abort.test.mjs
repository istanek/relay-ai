import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { streamTurn, resolveEndpoint } from "../lib/models/provider.ts";
import { sseData } from "../lib/platform/sse.ts";
import { fakeProvider, useProvider } from "./helpers.mjs";

// Stop has to end a model stream that has gone silent (a long prefill, a stalled server). Measured on Node 22: once garbage
// collection has run, aborting the fetch's signal no longer ends a body that is already streaming, so the stream readers
// cancel themselves on abort (cancelOnAbort in lib/platform/sse.ts). The collection is forced here; without it the old code passed.
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc");
const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const within = (promise, ms) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`still waiting ${ms} ms later`)), ms); })]).finally(() => clearTimeout(timer));
};

/** One delta, then silence; the connection stays open until the client closes it. */
const protocols = {
  openai: { env: { LLM_TEST_TYPE: "openai" }, cfg: {}, first(response) {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Partial" } }] })}\n\n`);
  } },
  ollama: { env: { LLM_TEST_TYPE: "ollama" }, cfg: { ollamaContext: 8192 }, first(response) {
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    response.write(`${JSON.stringify({ model: "test-model", message: { role: "assistant", content: "Partial" }, done: false })}\n`);
  } },
  anthropic: { env: { LLM_TEST_TYPE: "anthropic", LLM_TEST_KEY: "test-claude-key" }, cfg: {}, first(response) {
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const event of [{ type: "message_start", message: { model: "claude-test", usage: { input_tokens: 10, output_tokens: 1 } } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Partial" } }]) {
      response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    }
  } },
};

for (const [name, protocol] of Object.entries(protocols)) {
  test(`Stop ends a silent ${name} stream after garbage collection and closes its connection`, async () => {
    let closed;
    const connectionClosed = new Promise(resolve => { closed = resolve; });
    const fake = await fakeProvider((_body, response) => { response.on("close", closed); protocol.first(response); });
    cleanups.push(() => fake.close());
    useProvider(fake.url, protocol.env);
    const run = new AbortController();
    let delta;
    const firstDelta = new Promise(resolve => { delta = resolve; });
    const turn = streamTurn([{ role: "user", content: "Slow task" }], { endpoint: resolveEndpoint("test"), model: "test-model", maxTokens: 512, temperature: 0.3, enableThinking: false, ...protocol.cfg },
      { signal: run.signal, onDelta: delta, onThinking() {} });
    turn.catch(() => {});
    assert.equal(await within(firstDelta, 5000), "Partial");
    for (let i = 0; i < 5; i++) { gc(); await new Promise(resolve => setTimeout(resolve, 20)); }
    run.abort(new DOMException("Stopped by the user.", "AbortError"));
    await assert.rejects(within(turn, 3000), { name: "AbortError", message: "Stopped by the user." });
    await within(connectionClosed, 3000);
  });
}

test("sseData ends when its signal aborts, even when the body does not react", async () => {
  let cancelled;
  const body = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode("data: one\n\n")); }, cancel(reason) { cancelled = reason; } });
  const stop = new AbortController(), payloads = [];
  await within((async () => {
    for await (const payload of sseData(body, stop.signal)) { payloads.push(payload); stop.abort(new Error("Stopped.")); }
  })(), 2000);
  assert.deepEqual(payloads, ["one"]);
  assert.equal(cancelled?.message, "Stopped.");
  // Without a signal nothing changes: the stream is read to its end.
  const finite = new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode("data: a\n\ndata: b\n\n")); controller.close(); } });
  const all = [];
  for await (const payload of sseData(finite)) all.push(payload);
  assert.deepEqual(all, ["a", "b"]);
});
