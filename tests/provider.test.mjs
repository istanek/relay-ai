import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { streamTurn, resolveEndpoint, backendQuirks } from "../lib/models/provider.ts";
import { sseData } from "../lib/platform/sse.ts";
import { fakeProvider, reply, useProvider } from "./helpers.mjs";
import { modelContext, reportedContextLimit } from "../lib/models/modelContext.ts";
import { isContextRejection } from "../lib/agent/runLoopTurn.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { llamaToolSchema } from "../lib/models/llamaToolSchema.ts";
const cleanups = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
const setup = async handler => { const fake = await fakeProvider(handler); cleanups.push(() => fake.close()); useProvider(fake.url); return fake; };
const cfg = () => ({ endpoint: resolveEndpoint("test"), model: "test-model", maxTokens: 512, temperature: 0.3, enableThinking: true });
const callbacks = () => ({ onDelta() {}, onThinking() {}, tools: availableTools() });

const grammarFailure = response => { response.writeHead(400); response.end(JSON.stringify({ error: { code: 400, message: "Failed to initialize samplers: failed to parse grammar", type: "invalid_request_error" } })); };
const profileContent = tools => tools.find(tool => tool.function.name === "user_profile").function.parameters.properties.content;

test("llama grammar fallback retains tools and local validation, and remembers only its endpoint", async () => {
  const fake = await setup((body, response) => {
    if (profileContent(body.tools).maxLength) return grammarFailure(response);
    reply(response, { calls: [{ name: "read_file", args: { path: "notes.md" } }] });
  });
  const original = availableTools(), snapshot = structuredClone(original);
  const result = await streamTurn([{ role: "user", content: "Read notes" }], cfg(), callbacks());
  assert.equal(result.toolCalls[0].function.name, "read_file");
  assert.equal(fake.requests.length, 2);
  const projected = llamaToolSchema(fake.requests[0].tools);
  assert.deepEqual(fake.requests[1].tools, projected.tools);
  assert.equal(profileContent(fake.requests[0].tools).maxLength, 6000);
  assert.equal(profileContent(fake.requests[1].tools).maxLength, undefined);
  assert.match(profileContent(fake.requests[1].tools).description, /Max 6000 chars/);
  assert.deepEqual(original, snapshot);
  await assert.rejects(executeTool("user_profile", { action: "update", content: "x".repeat(6001), expected_hash: "a".repeat(64) }, {}), /allowed length/);
  await streamTurn([{ role: "user", content: "Again" }], cfg(), callbacks());
  assert.equal(fake.requests.length, 3);
  const other = await setup((body, response) => { assert.equal(profileContent(body.tools).maxLength, 6000); reply(response, { content: "other" }); });
  await streamTurn([{ role: "user", content: "Hi" }], cfg(), callbacks());
  assert.equal(other.requests.length, 1);
});

test("grammar fallback retries once only, never drops tools or replays unrelated errors", async () => {
  const fake = await setup((_body, response) => grammarFailure(response));
  await assert.rejects(streamTurn([{ role: "user", content: "Hi" }], cfg(), callbacks()), /failed to parse grammar/);
  assert.equal(fake.requests.length, 2);
  assert.equal(fake.requests[1].tools.length, fake.requests[0].tools.length);
  const other = await setup((_body, response) => { response.writeHead(400); response.end("Unknown model"); });
  await assert.rejects(streamTurn([{ role: "user", content: "Hi" }], cfg(), callbacks()), /Unknown model/);
  assert.equal(other.requests.length, 1);
});

test("grammar projection moves every counted bound into descriptions and keeps structure, enums and the execution definitions", () => {
  const original = [{ type: "function", function: { name: "fixture", description: "fixture", parameters: { type: "object", required: ["items"], additionalProperties: false, properties: {
    items: { type: "array", maxItems: 4, items: { type: "object", properties: { large: { type: "string", description: "Body.", minLength: 1, maxLength: 2000 }, small: { type: "string", maxLength: 40, enum: ["ok"] }, code: { type: "string", minLength: 64, maxLength: 64 } } } },
    page: { type: "integer", description: "Page.", minimum: 1, maximum: 1000000 }, plain: { type: "string", description: "Free text." } } } } }];
  const snapshot = structuredClone(original), result = llamaToolSchema(original);
  assert.equal(result.changed, true);
  const projected = result.tools[0].function.parameters, item = projected.properties.items.items.properties;
  assert.deepEqual(item.large, { type: "string", description: "Body. Max 2000 chars." }, "A one-character minimum needs no words; the maximum does.");
  assert.deepEqual(item.small, { type: "string", description: "Max 40 chars.", enum: ["ok"] }, "Enums are cheap for the grammar and stay.");
  assert.deepEqual(item.code, { type: "string", description: "Max 64 chars. Min 64 chars." });
  assert.deepEqual(projected.properties.page, { type: "integer", description: "Page. Integer from 1 to 1000000." });
  assert.deepEqual(projected.properties.items.maxItems, undefined); assert.match(projected.properties.items.description, /Max 4 items/);
  assert.deepEqual(projected.properties.plain, snapshot[0].function.parameters.properties.plain);
  assert.deepEqual(projected.required, ["items"]); assert.equal(projected.additionalProperties, false);
  assert.deepEqual(original, snapshot, "The execution definitions are never mutated.");
  assert.equal(llamaToolSchema([{ type: "function", function: { name: "free", description: "", parameters: { type: "object", properties: { text: { type: "string" } } } } }]).changed, false);
});

test("a detected llama.cpp server receives the projected schema from the first request, and an unrecoverable grammar rejection names the diagnostic", async () => {
  const fake = await setup((body, response) => {
    assert.equal(profileContent(body.tools).maxLength, undefined, "No request carries counted bounds when the server is known to be llama.cpp.");
    grammarFailure(response);
  });
  await assert.rejects(streamTurn([{ role: "user", content: "Hi" }], { ...cfg(), systemMessagesFirst: true }, callbacks()), /failed to parse grammar[\s\S]*already reduced for llama\.cpp[\s\S]*llama-grammar-check\.mjs/);
  assert.equal(fake.requests.length, 1, "There is nothing smaller to retry with; the request is not repeated.");
  const healthy = await setup((body, response) => { assert.equal(profileContent(body.tools).maxLength, undefined); assert.match(profileContent(body.tools).description, /Max 6000 chars/); reply(response, { content: "ok" }); });
  assert.equal((await streamTurn([{ role: "user", content: "Hi" }], { ...cfg(), systemMessagesFirst: true }, callbacks())).content, "ok");
  assert.equal(healthy.requests.length, 1);
  const hosted = await setup((body, response) => { assert.equal(profileContent(body.tools).maxLength, 6000, "Ollama endpoints keep the exact schema even when the metadata flag is set."); reply(response, { content: "cloud" }); });
  assert.equal((await streamTurn([{ role: "user", content: "Hi" }], { ...cfg(), endpoint: { ...cfg().endpoint, type: "ollama" }, systemMessagesFirst: true }, callbacks())).content, "cloud");
  assert.equal(hosted.requests.length, 1);
});

test("llama acceptance grammar can emit an expectation after choosing its predicate and target", () => {
  const original = availableTools();
  for (const definitions of [original, llamaToolSchema(original).tools]) {
    const check = definitions.find(tool => tool.function.name === "set_task_contract").function.parameters.properties.requirements.items.properties.checks.items;
    // llama.cpp emits required keys first, then optional keys in schema order.
    // A skipped optional key is no longer available later in the generated JSON.
    const optionalKeys = Object.keys(check.properties).filter(key => !check.required.includes(key));
    const remainingAfterSelector = optionalKeys.slice(optionalKeys.indexOf("selector") + 1);
    assert.ok(remainingAfterSelector.includes("expected"), "Choosing a selector must not make its exact expected value unreachable.");
    assert.ok(optionalKeys.indexOf("assertion") < optionalKeys.indexOf("selector"));
    assert.equal(check.required.includes("expected"), false, "Focus/visibility checks still omit expected; runtime enforces predicate-specific requirements.");
    assert.ok(check.properties.assertion.enum.includes("text_equals"));
    assert.ok(check.properties.assertion.enum.includes("focused"));
  }
});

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
  assert.deepEqual(backendQuirks(fake.url, "test-model"), { chatTemplateKwargs: false, thinkField: false, thinkingBudget: true });
  assert.deepEqual(backendQuirks(fake.url + "/other", "test-model"), { chatTemplateKwargs: true, thinkField: true, thinkingBudget: true });
});

// The NVIDIA gateway (litellm) on 2026-10-07: Claude Opus 5.5 rejected the template fields, then think, then the
// temperature, and the run failed; the first two were remembered for the whole URL, so every other model there lost them.
const litellmRejection = message => JSON.stringify({ error: { message: `litellm.BadRequestError: AnthropicException - ${JSON.stringify({ type: "error", error: { type: "invalid_request_error", message } })}. Received Model Group=azure/anthropic/claude-opus-5-5\nAvailable Model Group Fallbacks=None`, type: null, param: null, code: "400" } });
test("Mistral tokenizer refusal removes only the sent template kwargs for that model", async () => {
  const fake = await setup((body, response) => {
    if (body.model === "mistral-5-flash" && body.chat_template_kwargs) {
      response.writeHead(400);
      return response.end(JSON.stringify({error:{message:"chat_template is not supported for Mistral tokenizers. (parameter=chat_template)"}}));
    }
    reply(response, {content:"ok"});
  });
  const turn = model => streamTurn([{role:"user", content:"hello"}], {...cfg(),model}, callbacks());
  for (const model of ["mistral-5-flash","mistral-5-flash","another"]) assert.equal((await turn(model)).content,"ok");
  assert.deepEqual(fake.requests.map(r=>Boolean(r.chat_template_kwargs)), [true,false,false,true]);
  assert.equal(fake.requests[1].think, fake.requests[0].think);
});

test("Mistral can require leading system messages after a tool call without changing its neighbours", async () => {
  const fake = await setup((body, response) => {
    if (body.model === "mistral-5-flash" && body.messages.at(-1).role === "system") {
      response.writeHead(400);
      return response.end(JSON.stringify({error:{message:"Unexpected role 'system' after role 'tool'"}}));
    }
    reply(response, {content:"ok"});
  });
  const messages = [
    {role:"system",content:"instructions"}, {role:"user",content:"Please inspect the scene."},
    {role:"assistant",content:null,tool_calls:[{id:"abc123xyz",type:"function",function:{name:"inspect",arguments:"{}"}}]},
    {role:"tool",tool_call_id:"abc123xyz",content:"ok"}, {role:"system",content:"verification"},
  ];
  for (const model of ["mistral-5-flash","mistral-5-flash","another"]) await streamTurn(messages, {...cfg(),model}, callbacks());
  assert.equal(fake.requests.length, 4);
  for (const body of fake.requests.slice(1,3)) {
    assert.deepEqual(body.messages, [{role:"system", content:"instructions\n\nverification"}, ...messages.slice(1,-1)]);
  }
  assert.deepEqual(fake.requests.at(-1).messages, messages);
});

test("a gateway model that rejects temperature and the thinking fields learns that alone, and its neighbours keep all three", async () => {
  const claude = "azure/anthropic/claude-opus-5-5";
  const fake = await setup((body, response) => {
    if (body.model === claude) {
      if (body.chat_template_kwargs) { response.writeHead(400); return response.end(litellmRejection("chat_template_kwargs: Extra inputs are not permitted")); }
      if (body.think !== undefined) { response.writeHead(400); return response.end(litellmRejection("think: Extra inputs are not permitted")); }
      if (body.temperature !== undefined) { response.writeHead(400); return response.end(litellmRejection("`temperature` is deprecated for this model.")); }
    }
    reply(response, { content: body.model });
  });
  const picked = model => ({ ...cfg(), model });
  assert.equal((await streamTurn([{ role: "user", content: "hello" }], picked(claude), callbacks())).content, claude);
  assert.equal(fake.requests.length, 4, "one retry per rejected field, then the answer");
  assert.equal(fake.requests[3].temperature, undefined); assert.equal(fake.requests[3].max_tokens, 512);
  await streamTurn([{ role: "user", content: "hello" }], picked("glm-5.1"), callbacks());
  const neighbour = fake.requests.at(-1);
  assert.equal(neighbour.temperature, 0.3, "another model behind the same gateway keeps the temperature");
  assert.deepEqual(neighbour.chat_template_kwargs, { enable_thinking: true }, "and the template fields");
  assert.equal(neighbour.think, true);
  assert.deepEqual(backendQuirks(fake.url, "glm-5.1"), { chatTemplateKwargs: true, thinkField: true, thinkingBudget: true });
  assert.deepEqual(backendQuirks(fake.url, claude), { chatTemplateKwargs: false, thinkField: false, thinkingBudget: true });
  await streamTurn([{ role: "user", content: "again" }], picked(claude), callbacks());
  assert.equal(fake.requests.length, 6, "remembered for Claude: its next request is accepted at once");
  // A request echoed back in an unrelated error names temperature too; that is not a rejection of it.
  const other = await setup((body, response) => { response.writeHead(400); response.end(JSON.stringify({ error: { message: "Unknown model", request: body } })); });
  await assert.rejects(streamTurn([{ role: "user", content: "hello" }], picked("missing-model"), callbacks()), /Unknown model/);
  assert.ok(other.requests.every(body => body.temperature === 0.3), "no retry dropped the temperature");
});

test("a rejected reasoning_effort is dropped for that model only, once, and never after a stream starts", async () => {
  let midStream = false;
  const fake = await setup((body, response) => {
    if (midStream) { response.writeHead(200, { "content-type": "text/event-stream" }); return response.end(`data: ${JSON.stringify({ error: { message: "reasoning_effort is not supported" } })}\n\n`); }
    if (body.model === "model-a" && body.reasoning_effort) { response.writeHead(400); return response.end(JSON.stringify({ error: { message: "Unsupported parameter: reasoning_effort is not supported with tools for this model." } })); }
    reply(response, { content: "ok" });
  });
  const picked = model => ({ ...cfg(), model, endpoint: { ...resolveEndpoint("test"), reasoning: "high" } });
  assert.equal((await streamTurn([{ role: "user", content: "hello" }], picked("model-a"), callbacks())).content, "ok");
  assert.deepEqual(fake.requests.map(body => body.reasoning_effort), ["high", undefined], "one retry without the field");
  assert.deepEqual(fake.requests[1].chat_template_kwargs, { enable_thinking: true }, "the template fields stay");
  await streamTurn([{ role: "user", content: "hello" }], picked("model-b"), callbacks());
  assert.equal(fake.requests.at(-1).reasoning_effort, "high", "another model behind the same URL still gets its level");
  await streamTurn([{ role: "user", content: "hello" }], picked("model-a"), callbacks());
  assert.equal(fake.requests.length, 4); assert.equal(fake.requests.at(-1).reasoning_effort, undefined, "remembered for model-a");
  assert.deepEqual(backendQuirks(fake.url, "model-a"), { chatTemplateKwargs: true, thinkField: true, thinkingBudget: true });
  midStream = true;
  await assert.rejects(streamTurn([{ role: "user", content: "hello" }], picked("model-b"), callbacks()), /reasoning_effort/);
  assert.equal(fake.requests.length, 5, "an error inside a started stream is never retried");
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

test("a connection dropped mid-stream is an interrupted stream, not the transport's bare message, and so is one the server ended with an error, in its own words", async () => {
  const fake = await setup((_body, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
    setTimeout(() => response.socket.destroy(), 50);
  });
  let text = "";
  await assert.rejects(streamTurn([{ role: "user", content: "hi" }], cfg(), { ...callbacks(), onDelta: delta => text += delta }), { name: "InterruptedModelStreamError" });
  assert.equal(text, "partial"); assert.equal(fake.requests.length, 1, "the run loop decides about recovery; the request is not replayed here");
  await setup((_body, response) => { response.writeHead(200, { "content-type": "text/event-stream" }); response.end(`data: ${JSON.stringify({ error: { message: "Upstream overloaded" } })}\n\n`); });
  await assert.rejects(streamTurn([{ role: "user", content: "hi" }], cfg(), callbacks()), error => error.name === "InterruptedModelStreamError" && error.causeKind === "error" && error.message === "Upstream overloaded");
});

test("a refused request and an unreachable server name the connection they came from", async () => {
  await setup((_body, response) => { response.writeHead(401); response.end('{"error":{"message":"Invalid proxy server token passed"}}'); });
  await assert.rejects(streamTurn([{ role: "user", content: "hi" }], cfg(), callbacks()), /^Error: Model endpoint "Test" returned 401\. \{"error"/);
  const closed = await setup(() => {}); await closed.close();
  await assert.rejects(streamTurn([{ role: "user", content: "hi" }], cfg(), callbacks()), error => /^Could not reach the model connection "Test" \(ECONNREFUSED\)\.$/.test(error.message) && error.cause instanceof Error);
});

// Review 2026-10-21: the name is the user's text. "GLM (context window 32768)" made a 401 or 429 look like a context
// rejection, so the round was prepared again and retried, and a real one read its limit from the name.
test("a context rejection and the limit it reports come from the server's words, never the connection's name", async () => {
  const named = () => ({ ...cfg(), endpoint: { ...resolveEndpoint("test"), label: "GLM (context window 32768)" } });
  const failure = () => streamTurn([{ role: "user", content: "hi" }], named(), callbacks()).then(() => null, error => error);
  await setup((_body, response) => { response.writeHead(401); response.end('{"error":{"message":"Invalid proxy server token passed"}}'); });
  const refused = await failure();
  assert.match(refused.message, /^Model endpoint "GLM \(context window 32768\)" returned 401\./);
  assert.equal(isContextRejection(refused), false);
  await setup((_body, response) => { response.writeHead(400); response.end('{"error":{"message":"This model\'s maximum context length is 8192 tokens."}}'); });
  const overflow = await failure();
  assert.equal(isContextRejection(overflow), true); assert.equal(reportedContextLimit(overflow), 8192);
  const closed = await setup(() => {}); await closed.close();
  assert.equal(isContextRejection(await failure()), false);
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
  assert.equal(profileContent(fake.requests.at(-1).tools).maxLength, undefined, "Detected llama.cpp gets the grammar-friendly projection without a failed request first.");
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

// Speed telemetry: read-only capture of what the server reports, filled into a caller-owned record.
import { newTurnTelemetry } from "../lib/models/turnTelemetry.ts";
const sse = (response, value) => response.write(`data: ${JSON.stringify(value)}\n\n`);

test("a llama.cpp stream's final usage chunk fills the telemetry without changing the token accounting", async () => {
  await setup((_body, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    const fingerprint = "b6123-8a1f2c3";
    sse(response, { model: "qwen", system_fingerprint: fingerprint, choices: [{ delta: { reasoning_content: "Checking." } }] });
    sse(response, { model: "qwen", system_fingerprint: fingerprint, choices: [{ delta: { content: "Hotovo." } }] });
    sse(response, { model: "qwen", system_fingerprint: fingerprint, choices: [{ delta: {}, finish_reason: "stop" }] });
    sse(response, { model: "qwen", system_fingerprint: fingerprint, choices: [], usage: { prompt_tokens: 47880, completion_tokens: 612, total_tokens: 48492, prompt_tokens_details: { cached_tokens: 46950 } },
      timings: { cache_n: 46950, prompt_n: 930, prompt_ms: 640.2, predicted_n: 612, predicted_ms: 8290.4, predicted_per_second: 73.8 } });
    response.end("data: [DONE]\n\n");
  });
  const telemetry = newTurnTelemetry();
  const result = await streamTurn([{ role: "user", content: "hi" }], cfg(), { ...callbacks(), telemetry });
  assert.equal(result.telemetry, telemetry, "The caller's record is the one filled in.");
  assert.equal(result.content, "Hotovo."); assert.equal(result.promptTokens, 47880); assert.equal(result.completionTokens, 612); assert.equal(result.finishReason, "stop");
  assert.equal(telemetry.source, "llama.cpp"); assert.equal(telemetry.build, "b6123-8a1f2c3"); assert.equal(telemetry.attempts, 1);
  assert.deepEqual([telemetry.promptTokens, telemetry.cachedTokens, telemetry.prefillTokens, telemetry.outputTokens], [47880, 46950, 930, 612]);
  assert.equal(telemetry.prefillMs, 640.2); assert.equal(telemetry.decodeMs, 8290.4);
  for (const key of ["headersMs", "ttftMs", "firstContentMs", "streamMs"]) assert.equal(typeof telemetry[key], "number", key);
  assert.ok(telemetry.ttftMs <= telemetry.firstContentMs && telemetry.firstContentMs <= telemetry.streamMs);
  const plain = await setup((_body, response) => reply(response, { content: "ok" }));
  const own = await streamTurn([{ role: "user", content: "hi" }], cfg(), callbacks());
  assert.equal(own.telemetry.source, "openai", "Without a caller record the adapter keeps its own; a server without timings stays OpenAI-compatible.");
  assert.equal(own.telemetry.cachedTokens, null); assert.equal(own.telemetry.decodeMs, null); assert.equal(plain.requests.length, 1);
});

test("a retried request counts both attempts and the wait before the one that answered", async () => {
  const fake = await setup((_body, response, count) => {
    if (count === 1) { response.writeHead(429, { "retry-after": "0" }); response.end("Busy"); }
    else reply(response, { content: "recovered" });
  });
  const telemetry = newTurnTelemetry();
  const result = await streamTurn([{ role: "user", content: "hello" }], cfg(), { ...callbacks(), telemetry });
  assert.equal(result.content, "recovered"); assert.equal(fake.requests.length, 2);
  assert.equal(telemetry.attempts, 2); assert.ok(telemetry.waitMs > 0, `waitMs ${telemetry.waitMs}`);
});

test("an aborted stream still leaves its timings on the caller's record", async () => {
  const controller = new AbortController();
  await setup((_body, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    sse(response, { choices: [{ delta: { content: "partial" } }] });
    const timer = setInterval(() => sse(response, { choices: [{ delta: { content: " more" } }] }), 50);
    response.on("close", () => clearInterval(timer));
  });
  const telemetry = newTurnTelemetry();
  await assert.rejects(streamTurn([{ role: "user", content: "hi" }], cfg(), { ...callbacks(), signal: controller.signal, telemetry,
    onDelta: () => setTimeout(() => controller.abort(), 20) }), /abort/i);
  assert.equal(typeof telemetry.streamMs, "number"); assert.equal(typeof telemetry.firstContentMs, "number");
  assert.equal(telemetry.promptTokens, null, "Nothing reported, nothing invented.");
});
