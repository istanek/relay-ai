import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { streamTurn, completeText, resolveEndpoint } from "../lib/models/provider.ts";
import { availableTools } from "../lib/tools/tools.ts";
import { listModels } from "../lib/models/modelDiscovery.ts";
import { modelContext } from "../lib/models/modelContext.ts";
import { connectionSettings, connectionConfigValues } from "../lib/models/connections.ts";
import { saveConfigValues } from "../lib/security/credentials.ts";
import { systemPrompt } from "../lib/prompt/prompts.ts";
import { createConversation, addMessage, closeDb, listMessages } from "../lib/storage/db.ts";
import { runChat } from "../lib/agent/llm.ts";
import { failureNotice } from "../lib/review/reviewPresentation.ts";
import { isContextRejection } from "../lib/agent/runLoopTurn.ts";
import { fakeProvider, tempWorkspace, useProvider, reply } from "./helpers.mjs";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), IMAGE_GENERATOR_ENDPOINT: "", IMAGE_GENERATOR_ALWAYS_USE: "false" });
  return temp.path;
}
async function mock(handler) {
  const fake = await fakeProvider(handler, { metadata: true }); cleanups.push(() => fake.close());
  Object.assign(process.env, { LLM_TEST_URL: fake.url, LLM_TEST_TYPE: "anthropic", LLM_TEST_KEY: "test-claude-key" });
  return fake;
}
const cfg = () => ({ endpoint: resolveEndpoint("test"), model: "claude-test", maxTokens: 4096, enableThinking: true, temperature: .3 });
const callbacks = () => ({ onDelta() {}, onThinking() {}, tools: availableTools() });
const event = (response, value) => response.write(`event: ${value.type}\ndata: ${JSON.stringify(value)}\n\n`);
function start(response) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  event(response, { type: "message_start", message: { model: "claude-served", usage: { input_tokens: 100, cache_read_input_tokens: 30, cache_creation_input_tokens: 20, output_tokens: 1 } } });
}
function finish(response, reason = "end_turn") {
  event(response, { type: "message_delta", delta: { stop_reason: reason }, usage: { output_tokens: 50 } });
  event(response, { type: "message_stop" }); response.end();
}
function textBlock(response, text, index = 0) {
  event(response, { type: "content_block_start", index, content_block: { type: "text", text: "" } });
  event(response, { type: "content_block_delta", index, delta: { type: "text_delta", text } });
  event(response, { type: "content_block_stop", index });
}
function toolBlock(response, name, args, index = 0) {
  event(response, { type: "content_block_start", index, content_block: { type: "tool_use", id: `toolu_${index}`, name, input: {} } });
  const json = typeof args === "string" ? args : JSON.stringify(args), middle = Math.floor(json.length / 2);
  for (const partial_json of [json.slice(0, middle), json.slice(middle)]) event(response, { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } });
  event(response, { type: "content_block_stop", index });
}

test("Claude discovers all model pages with native auth and reports model capacity", async () => {
  setup(); let pages = 0;
  const fake = await mock((_body, response, _n, request) => {
    assert.equal(request.headers["x-api-key"], "test-claude-key"); assert.equal(request.headers["anthropic-version"], "2023-06-01"); assert.equal(request.headers.authorization, undefined);
    const url = new URL(request.url, "http://localhost");
    if (url.pathname === "/v1/models/claude-test") return response.end(JSON.stringify({ id: "claude-test", max_input_tokens: 200000, max_tokens: 8192 }));
    assert.equal(url.pathname, "/v1/models"); assert.equal(url.searchParams.get("limit"), "100"); pages++;
    if (!url.searchParams.has("after_id")) response.end(JSON.stringify({ data: [{ id: "claude-first" }], has_more: true, last_id: "claude-first" }));
    else { assert.equal(url.searchParams.get("after_id"), "claude-first"); response.end(JSON.stringify({ data: [{ id: "claude-test" }], has_more: false })); }
  });
  const models = await listModels(cfg().endpoint); assert.deepEqual(models.models, ["claude-first", "claude-test"]); assert.equal(pages, 2); assert.equal(models.error, null);
  assert.ok(!JSON.stringify(models).includes("test-claude-key"));
  assert.deepEqual(await modelContext(cfg().endpoint, "claude-test", 262144), { limit: 200000, maxOutputTokens: 8192 });
  assert.equal(fake.requests.length, 3);
});

test("Claude agent executes a file tool and receives the durable result on the next round", async () => {
  const root = setup(); let turns = 0;
  const fake = await mock((body, response, _n, request) => {
    if (request.method === "GET") return response.end(JSON.stringify({ max_input_tokens: 200000, max_tokens: 2048 }));
    assert.equal(request.url, "/v1/messages"); assert.equal(body.max_tokens, 2048);
    assert.ok(body.system.some(block => block.text.includes("Workspace:")));
    assert.equal(body.messages.some(message => message.role === "system" || message.role === "tool"), false);
    assert.equal(body.temperature, undefined); assert.equal(body.think, undefined); assert.equal(body.chat_template_kwargs, undefined);
    assert.deepEqual(body.thinking, { type: "disabled" });
    assert.ok(body.tools.some(tool => tool.name === "write_file" && tool.input_schema.properties.path));
    turns++; start(response);
    if (turns === 1) { textBlock(response, "Writing the file."); toolBlock(response, "write_file", { path: "claude.txt", content: "Hello from Claude" }, 1); finish(response, "tool_use"); }
    else {
      const assistant = body.messages.find(message => message.content.some(block => block.type === "tool_use"));
      const call = assistant.content.find(block => block.type === "tool_use"), result = body.messages.at(-1).content.find(block => block.type === "tool_result");
      assert.equal(result.tool_use_id, call.id); assert.equal(call.input.path, "claude.txt");
      assert.match(JSON.stringify(result.content), /claude.txt/); textBlock(response, "Created claude.txt."); finish(response);
    }
  });
  process.env.LLM_MAX_TOKENS = "16384";
  const conv = createConversation("Claude test"); addMessage(conv.id, "user", "Write claude.txt");
  const outcome = await runChat(conv.id, () => {}, { endpoint: "test", model: "claude-test", workspace: root });
  assert.equal(outcome.status, "completed"); assert.equal(readFileSync(join(root, "claude.txt"), "utf8"), "Hello from Claude");
  assert.equal(turns, 2); assert.equal(outcome.stats.promptTokens, 300); assert.equal(outcome.stats.completionTokens, 100);
  assert.equal(listMessages(conv.id).filter(message => message.role === "tool").length, 1); assert.equal(fake.requests.length, 3);
});

test("Claude sends images and parallel tool results in native content blocks; summaries use Messages too", async () => {
  setup();
  await mock((body, response, _n, request) => {
    assert.equal(request.url, "/v1/messages"); assert.equal(body.system[0].text, "System");
    if (!body.stream) { assert.equal(body.tools, undefined); return response.end(JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: "A title" }] })); }
    assert.deepEqual(body.messages[0].content[1], { type: "image", source: { type: "base64", media_type: "image/png", data: "YWJj" } });
    assert.equal(body.messages.length, 3); assert.deepEqual(body.messages[2].content.map(block => block.tool_use_id), ["a", "b"]);
    start(response); textBlock(response, "Done"); finish(response);
  });
  const call = id => ({ id, type: "function", function: { name: "read_file", arguments: '{"path":"a.txt"}' } });
  const result = await streamTurn([{ role: "system", content: "System" }, { role: "user", content: [{ type: "text", text: "Look" }, { type: "image_url", image_url: { url: "data:image/png;base64,YWJj" } }] },
    { role: "assistant", tool_calls: [call("a"), call("b")] }, { role: "tool", tool_call_id: "a", content: "A" }, { role: "tool", tool_call_id: "b", content: "B" }], cfg(), callbacks());
  assert.equal(result.content, "Done"); assert.equal(result.promptTokens, 150); assert.equal(result.completionTokens, 50);
  assert.equal(await completeText(cfg().endpoint, "claude-test", "System", "Title this"), "A title");
});

test("Claude never returns cut-off, malformed or incomplete tool actions and does not replay streams", async () => {
  setup(); let scenario = "length";
  const fake = await mock((_body, response) => {
    start(response);
    if (scenario === "error") { event(response, { type: "error", error: { message: "Overloaded" } }); response.end(); return; }
    if (scenario === "disconnect") { textBlock(response, "Partial"); response.end(); return; }
    toolBlock(response, "write_file", '{"path":"unfinished');
    finish(response, scenario === "length" ? "max_tokens" : "tool_use");
  });
  for (const [kind, match] of [["length", /cut off/], ["malformed", /JSON/], ["disconnect", /ended before/], ["error", /Overloaded/]]) {
    scenario = kind; const count = fake.requests.length;
    await assert.rejects(streamTurn([{ role: "user", content: "Do work" }], cfg(), callbacks()), match); assert.equal(fake.requests.length, count + 1);
  }
  const abort = new AbortController(); abort.abort();
  await assert.rejects(streamTurn([{ role: "user", content: "Hi" }], cfg(), { ...callbacks(), signal: abort.signal }), /abort/i);
  assert.equal(fake.requests.length, 4);
});

// Review 2026-10-21: "Anthropic returned 401." read as a generic failure, without the connection and with Continue.
test("a refused Claude key names its connection in the run's banner and is not offered Continue", async () => {
  setup();
  await mock((_body, response) => { response.writeHead(401, { "content-type": "application/json" }); response.end('{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}'); });
  const claude = { ...cfg(), endpoint: { ...resolveEndpoint("test"), label: "Claude (200k context window)" } };
  const error = await streamTurn([{ role: "user", content: "Hi" }], claude, callbacks()).then(() => null, failure => failure);
  assert.match(error.message, /^Model endpoint "Claude \(200k context window\)" returned 401\. \{"type":"error"/);
  assert.deepEqual(failureNotice(error.message), { title: "Model connection refused", canContinue: false,
    message: "The model connection “Claude (200k context window)” rejected its API key. Replace the key in Settings → Connections, then start the task again." });
  assert.equal(isContextRejection(error), false, "the connection's name is not the server's words");
});

test("OpenAI, xAI and OpenRouter use compatible hosted request shapes and bearer authentication", async () => {
  setup();
  const originalFetch = globalThis.fetch, requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, ...init, body: JSON.parse(init.body) });
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { "content-type": "text/event-stream" } });
  };
  cleanups.push(() => { globalThis.fetch = originalFetch; });
  for (const baseUrl of ["https://api.openai.com/v1", "https://api.x.ai/v1", "https://openrouter.ai/api/v1"]) {
    const result = await streamTurn([{ role: "user", content: "Hi" }], { ...cfg(), endpoint: { id: "hosted", label: "Cloud", type: "openai", apiKey: "test-cloud-key", baseUrl } }, callbacks());
    assert.equal(result.content, "ok");
    const req = requests.at(-1); assert.equal(req.url, baseUrl + "/chat/completions"); assert.equal(req.headers.authorization, "Bearer test-cloud-key"); assert.equal(req.redirect, "error");
    assert.equal(req.body.think, undefined); assert.equal(req.body.chat_template_kwargs, undefined); assert.ok(req.body.tools.length);
    if (baseUrl.includes("api.openai.com")) { assert.equal(req.body.max_completion_tokens, 4096); assert.equal(req.body.max_tokens, undefined); assert.equal(req.body.temperature, undefined); }
    else assert.equal(req.body.max_tokens, 4096);
    assert.equal(req.body.reasoning_effort, undefined, "Auto keeps each hosted model's own default");
    await streamTurn([{ role: "user", content: "Hi" }], { ...cfg(), endpoint: { id: "hosted", label: "Cloud", type: "openai", apiKey: "test-cloud-key", baseUrl, reasoning: "high" } }, callbacks());
    assert.equal(requests.at(-1).body.reasoning_effort, "high", "a level picked for the connection is sent");
    assert.equal(requests.at(-1).body.chat_template_kwargs, undefined);
  }
});

test("Claude settings and the image preference persist without returning keys, and the prompt follows the preference", () => {
  setup(); const draft = connectionSettings();
  draft.endpoints.push({ id: "claude", label: "Claude", type: "anthropic", baseUrl: "https://api.anthropic.com/v1", apiKey: "test-only-secret", model: "", contextTokens: null, keyConfigured: false });
  draft.imageEndpoint = "test"; draft.imageAlwaysUse = true;
  saveConfigValues(connectionConfigValues(draft));
  const saved = connectionSettings(); assert.equal(saved.imageAlwaysUse, true); assert.equal(saved.endpoints.at(-1).type, "anthropic"); assert.equal(saved.endpoints.at(-1).keyConfigured, true);
  assert.ok(!JSON.stringify(saved).includes("test-only-secret"));
  const prompt = systemPrompt(); assert.match(prompt, /Always use this model/); assert.match(prompt, /gpt-image-2/); assert.match(prompt, /call generate_image/); assert.ok(!prompt.includes("test-only-secret"));
  saved.imageAlwaysUse = false; saveConfigValues(connectionConfigValues(saved)); assert.doesNotMatch(systemPrompt(), /The user enabled 'Always use/);
  saved.imageEndpoint = "claude"; assert.throws(() => connectionConfigValues(saved), /Images API/);
  saved.imageEndpoint = "test"; saved.xSearchEndpoint = "claude"; assert.throws(() => connectionConfigValues(saved), /X Search/);
  delete process.env.IMAGE_GENERATOR_ENDPOINT; assert.match(systemPrompt(), /Image generation is not configured/);
});

import { newTurnTelemetry } from "../lib/models/turnTelemetry.ts";
test("Claude's telemetry keeps the cache read/write split while promptTokens stays their sum", async () => {
  setup();
  await mock((_body, response) => { start(response); toolBlock(response, "read_file", { path: "a.txt" }); finish(response, "tool_use"); });
  const telemetry = newTurnTelemetry();
  const result = await streamTurn([{ role: "user", content: "Read a.txt" }], cfg(), { ...callbacks(), telemetry });
  assert.equal(result.promptTokens, 150); assert.equal(result.completionTokens, 50); assert.equal(result.telemetry, telemetry);
  assert.equal(telemetry.source, "anthropic"); assert.equal(telemetry.promptTokens, 150);
  assert.equal(telemetry.cachedTokens, 30); assert.equal(telemetry.cacheWriteTokens, 20); assert.equal(telemetry.outputTokens, 50);
  assert.equal(telemetry.prefillTokens, null, "Anthropic reports no prefill split."); assert.equal(typeof telemetry.firstContentMs, "number", "A tool call starts the answer.");
});
