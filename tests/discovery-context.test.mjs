import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { discoveryTargets, discoverOllama, discoveredEndpoint } from "../lib/models/ollamaDiscovery.ts";
import { modelContext, reportedContextLimit } from "../lib/models/modelContext.ts";
import { contextLimit, streamTurn, resolveEndpoint } from "../lib/models/provider.ts";
import { closeDb, getSetting } from "../lib/storage/db.ts";
import { fakeProvider, useProvider } from "./helpers.mjs";
const cleanup = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); closeDb(); process.env.OLLAMA_LAN_DISCOVERY = "false"; });

test("LAN discovery stays inside connected private subnets and has a bounded target count", () => {
  const nic = (address, netmask = "255.255.255.0", internal = false) => ({ address, netmask, internal, family: "IPv4" });
  const targets = discoveryTargets({ public: [nic("8.8.8.8")], a: [nic("192.168.9.130", "255.255.255.128")], b: [nic("10.0.0.4", "255.0.0.0")], c: [nic("172.16.9.2")] });
  assert.equal(targets[0], "127.0.0.1"); assert.ok(targets.includes("192.168.9.129")); assert.ok(targets.includes("10.0.0.254"));
  assert.ok(!targets.includes("192.168.9.127")); assert.ok(!targets.includes("192.168.9.128"));
  assert.ok(!targets.some(ip => ip.startsWith("8.") || ip.startsWith("172."))); assert.ok(targets.length <= 509);
});

test("discovered models are selectable without reusing provider credentials; disabled discovery makes no requests", async () => {
  useProvider("http://127.0.0.1:1/v1", { OLLAMA_LAN_DISCOVERY: "true", LLM_TEST_KEY: "mock-provider-key" });
  const original = globalThis.fetch; let calls = 0;
  cleanup.push(() => { globalThis.fetch = original; delete globalThis.sparkOllamaDiscovery; });
  globalThis.fetch = async (url, options) => {
    calls++; assert.equal(options.headers, undefined); assert.equal(options.redirect, "error");
    return String(url).includes("127.0.0.1") ? Response.json({ models: [{ name: "local-model" }] }) : new Response("", { status: 404 });
  };
  const results = await discoverOllama(true);
  assert.deepEqual(results[0].models, ["local-model"]); assert.ok(!JSON.stringify(results).includes("mock-provider-key"));
  assert.equal(discoveredEndpoint(results[0].id).apiKey, ""); assert.ok(getSetting("ollama.discovered").includes("127.0.0.1"));
  assert.equal(discoveredEndpoint("lan_ollama_8_8_8_8"), undefined);
  const before = calls; await discoverOllama(); assert.equal(calls, before);
  process.env.OLLAMA_LAN_DISCOVERY = "false"; assert.deepEqual(await discoverOllama(true), []); assert.equal(calls, before);
});

test("Ollama clamps context to model capacity and native chat preserves tool calls, UTF-8, images and usage", async () => {
  let chatBody;
  const server = await fakeProvider((body, response, _count, request) => {
    if (request.url === "/api/show") return response.end(JSON.stringify({ model_info: { "llama.context_length": 65536 }, capabilities: ["tools", "vision", "thinking"] }));
    assert.equal(request.url, "/api/chat"); chatBody = body;
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    const raw = JSON.stringify({ model: "ollama-test", message: { content: "Žluťoučký", thinking: "Kontrola", tool_calls: [{ function: { name: "read_file", arguments: { path: "example.py" } } }] } }) + "\n"
      + JSON.stringify({ done: true, done_reason: "stop", prompt_eval_count: 123, eval_count: 45 });
    for (const byte of Buffer.from(raw)) response.write(Buffer.from([byte])); response.end();
  }, { metadata: true }); cleanup.push(() => server.close());
  useProvider(server.url, { LLM_TEST_TYPE: "ollama" }); const endpoint = resolveEndpoint("test");
  const capacity = await modelContext(endpoint, "test-model", 262144); assert.equal(capacity.limit, 65536);
  let text = "", thinking = "";
  const result = await streamTurn([
    { role: "user", content: [{ type: "text", text: "inspect" }, { type: "image_url", image_url: { url: "data:image/png;base64,YQ==" } }] },
    { role: "assistant", tool_calls: [{ id: "a", type: "function", function: { name: "list_files", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "a", content: "{}" },
  ], { endpoint, model: "test-model", maxTokens: 2048, temperature: .3, enableThinking: true, ...capacity }, { onDelta: value => text += value, onThinking: value => thinking += value });
  assert.equal(chatBody.options.num_ctx, 65536); assert.equal(chatBody.options.num_predict, 2048);
  assert.equal(chatBody.messages[2].tool_name, "list_files"); assert.deepEqual(chatBody.messages[0].images, ["YQ=="]);
  assert.equal(text, "Žluťoučký"); assert.equal(thinking, "Kontrola"); assert.equal(result.promptTokens, 123);
  assert.deepEqual(JSON.parse(result.toolCalls[0].function.arguments), { path: "example.py" });
});

test("native Ollama sends think high for a model whose default is max, low under a floor, and false for Off", async () => {
  const bodies = [];
  const server = await fakeProvider((body, response, _count, request) => {
    if (request.url === "/api/show") return response.end(JSON.stringify({ model_info: { "llama.context_length": 65536 }, capabilities: ["tools", "thinking"], thinking: { values: [false, "low", "high", "max"], default: "max" } }));
    bodies.push(body); response.writeHead(200, { "content-type": "application/x-ndjson" });
    response.end(JSON.stringify({ message: { content: "ok" }, done: true, done_reason: "stop", prompt_eval_count: 10, eval_count: 2 }) + "\n");
  }, { metadata: true }); cleanup.push(() => server.close());
  useProvider(server.url, { LLM_TEST_TYPE: "ollama" }); const endpoint = resolveEndpoint("test");
  const capacity = await modelContext(endpoint, "kimi-local", 262144);
  assert.equal(capacity.ollamaContext, 65536); assert.equal(capacity.supportsThinking, true);
  const config = { endpoint, model: "kimi-local", maxTokens: 512, temperature: .3, enableThinking: true, ...capacity };
  for (const variant of [config, { ...config, reasoningEffort: "low" }, { ...config, endpoint: { ...endpoint, reasoning: "off" } }]) await streamTurn([{ role: "user", content: "hi" }], variant, { onDelta() {}, onThinking() {} });
  assert.deepEqual(bodies.map(body => body.think), ["high", "low", false]);
});

test("loaded llama.cpp context wins over trained capacity; unknown limits stay unknown", async () => {
  const server = await fakeProvider((_body, response, _count, request) => response.end(JSON.stringify(request.url === "/props"
    ? { default_generation_settings: { n_ctx: 8192 } } : { data: [{ id: "test-model", context_length: 131072 }] })), { metadata: true });
  cleanup.push(() => server.close()); useProvider(server.url);
  assert.equal((await modelContext(resolveEndpoint("test"), "test-model", 262144)).limit, 8192);
  assert.equal(reportedContextLimit("maximum context length is 65,536 tokens; requested 100000"), 65536);
  assert.equal(reportedContextLimit('input exceeds context: {"n_ctx":8192}'), 8192);
  assert.equal(reportedContextLimit("There were 45000 input tokens"), undefined);
});

test("connection caps cannot increase the Agent's chosen context", () => {
  useProvider("http://127.0.0.1:1/v1", { LLM_TEST_CONTEXT_TOKENS: "131072", LLM_CONTEXT_TOKENS: "32768" });
  cleanup.push(() => { delete process.env.LLM_TEST_CONTEXT_TOKENS; });
  assert.equal(contextLimit(resolveEndpoint("test")), 32768);
  process.env.LLM_TEST_CONTEXT_TOKENS = "8192";
  assert.equal(contextLimit(resolveEndpoint("test")), 8192);
});

test("an incomplete native Ollama stream never executes its tool calls", async () => {
  const server = await fakeProvider((_body, response) => response.end(JSON.stringify({ message: { tool_calls: [{ function: { name: "write_file", arguments: { path: "x" } } }] } })));
  cleanup.push(() => server.close()); useProvider(server.url);
  await assert.rejects(streamTurn([], { endpoint: resolveEndpoint("test"), model: "test-model", maxTokens: 512, temperature: .3, enableThinking: false, ollamaContext: 32768 }, { onDelta() {}, onThinking() {} }), /before a completion marker/);
});

import { newTurnTelemetry } from "../lib/models/turnTelemetry.ts";
test("the native Ollama done frame fills the speed telemetry in milliseconds, with and without the cached count", async () => {
  let cached = true;
  const server = await fakeProvider((_body, response) => {
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    response.write(JSON.stringify({ model: "ollama-test", message: { thinking: "Kontrola" } }) + "\n");
    response.write(JSON.stringify({ model: "ollama-test", message: { content: "Hotovo" } }) + "\n");
    response.end(JSON.stringify({ done: true, done_reason: "stop", total_duration: 9_900_000_000, load_duration: 5_025_959, prompt_eval_count: 26000,
      ...(cached ? { prompt_eval_cached_count: 25000 } : {}), prompt_eval_duration: 700_000_000, eval_count: 290, eval_duration: 4_709_213_000 }) + "\n");
  });
  cleanup.push(() => server.close()); useProvider(server.url);
  const config = { endpoint: resolveEndpoint("test"), model: "test-model", maxTokens: 512, temperature: .3, enableThinking: false, ollamaContext: 32768 };
  const telemetry = newTurnTelemetry();
  const result = await streamTurn([{ role: "user", content: "hi" }], config, { onDelta() {}, onThinking() {}, telemetry });
  assert.equal(result.promptTokens, 26000, "The existing accounting is unchanged."); assert.equal(result.completionTokens, 290); assert.equal(result.telemetry, telemetry);
  assert.equal(telemetry.source, "ollama"); assert.equal(telemetry.attempts, 1);
  assert.deepEqual([telemetry.promptTokens, telemetry.cachedTokens, telemetry.prefillTokens, telemetry.prefillMs, telemetry.outputTokens, telemetry.decodeMs, telemetry.loadMs], [26000, 25000, 1000, 700, 290, 4709, 5]);
  assert.ok(telemetry.ttftMs <= telemetry.firstContentMs && telemetry.firstContentMs <= telemetry.streamMs);
  cached = false;
  const older = (await streamTurn([{ role: "user", content: "hi" }], config, { onDelta() {}, onThinking() {} })).telemetry;
  assert.equal(older.cachedTokens, null); assert.equal(older.prefillTokens, null); assert.equal(older.prefillMs, 700);
});
