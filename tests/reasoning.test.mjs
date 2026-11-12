import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { capsThinking, fallbackThinking, knownThinking, parseThinking, reasoningFamily, reasoningFields, reasoningFor, reasoningLabel, recordedLevel, recordedLevelFor, resolveReasoning, THINKING_BUDGET, THINKING_BUDGET_MESSAGE, withoutEffort } from "../lib/models/reasoning.ts";
import { modelContext } from "../lib/models/modelContext.ts";
import { completeText, resolveEndpoint } from "../lib/models/provider.ts";
import { addMessage, closeDb, createConversation, listMessages } from "../lib/storage/db.ts";
import { runChat } from "../lib/agent/llm.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  closeDb(); for (const fn of cleanup.splice(0).reverse()) await fn();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

// The levels Ollama's public /api/show reported on 2026-09-24.
const GLM = { values: ["low", "high", "max"], default: "max" };
const KIMI = { values: [false, "low", "high", "max"], default: "max" };
const DEEPSEEK = { values: [false, "low", "high", "max"], default: "high" };
const GPT_OSS = { values: ["low", "medium", "high"], default: "medium" };
const wire = (family, model, choice, extra = {}) => reasoningLabel(resolveReasoning({ choice, legacyEnable: true, family, model, ...extra }).wire);

test("every family and level resolves to the documented wire value", () => {
  const rows = [
    // Ollama compatibility (/v1): model-defined names from /api/show; Auto never runs a "max" default.
    ["ollama", "glm-5.3-flash", GLM, { auto: "effort=high", off: "effort=low", low: "effort=low", medium: "effort=low", high: "effort=high", max: "effort=max" }],
    ["ollama", "kimi-k3", KIMI, { auto: "effort=high", off: "effort=none", low: "effort=low", medium: "effort=low", high: "effort=high", max: "effort=max" }],
    ["ollama", "deepseek-v4.1-flash", DEEPSEEK, { auto: "default", off: "effort=none", medium: "effort=low", max: "effort=max" }],
    ["ollama", "gpt-oss:120b", GPT_OSS, { auto: "default", off: "effort=low", low: "effort=low", medium: "effort=medium", max: "effort=high" }],
    // Without metadata Auto is exactly the old request, and a picked level goes out as named.
    ["ollama", "unknown", undefined, { auto: "default", off: "effort=none", high: "effort=high", max: "effort=max" }],
    ["ollama", "gpt-oss:20b", undefined, { auto: "default", off: "effort=low" }],
    ["ollama-native", "kimi-k3", KIMI, { auto: "think=high", off: "think=false", medium: "think=low", max: "think=max" }],
    ["ollama-native", "glm-5.3-flash", GLM, { off: "think=low" }],
    ["ollama-native", "qwen3", undefined, { auto: "think=true", off: "think=false", low: "think=low" }],
    ["ollama-native", "gpt-oss:20b", undefined, { auto: "think=medium", off: "think=low" }],
    // grok cannot stop reasoning; 4.6+ has xhigh.
    ["xai", "xai/xai/grok-4.6", undefined, { auto: "default", off: "effort=low", low: "effort=low", medium: "effort=medium", high: "effort=high", max: "effort=xhigh" }],
    ["xai", "grok-4.5", undefined, { max: "effort=high" }],
    ["openai", "openai/openai/gpt-5.6-sol", undefined, { auto: "default", off: "effort=none", low: "effort=low", high: "effort=high", max: "effort=xhigh" }],
    ["hosted", "anthropic/claude-sonnet", undefined, { auto: "default", off: "default", high: "effort=high", max: "effort=high" }],
    ["llama", "Qwen3-Coder-Next", undefined, { auto: "template=on", off: "template=off", low: "template=on+effort=low", high: "template=on+effort=high", max: "template=on+effort=high" }],
    ["anthropic", "claude-test", undefined, { auto: "disabled", off: "disabled", max: "disabled" }],
  ];
  for (const [family, model, thinking, expected] of rows) {
    for (const [choice, label] of Object.entries(expected)) assert.equal(wire(family, model, choice, { thinking }), label, `${family} ${model} ${choice}`);
  }
  assert.match(resolveReasoning({ choice: "medium", legacyEnable: true, family: "ollama", model: "glm-5.3-flash", thinking: GLM }).note, /medium -> low on glm-5\.3-flash/);
  assert.equal(resolveReasoning({ choice: "high", legacyEnable: true, family: "ollama", model: "glm-5.3-flash", thinking: GLM }).note, undefined);
});

test("LLM_ENABLE_THINKING=false still means Off under Auto, and a picked level wins over it", () => {
  const legacy = (family, model, thinking, choice = "auto") => reasoningLabel(resolveReasoning({ choice, legacyEnable: false, family, model, thinking }).wire);
  assert.equal(legacy("ollama", "unknown"), "effort=none");
  assert.equal(legacy("ollama", "glm-5.3-flash", GLM), "effort=low", "glm cannot turn thinking off");
  assert.equal(legacy("llama", "Qwen3-Coder-Next"), "template=off");
  assert.equal(legacy("hosted", "gpt-4.1"), "default");
  assert.equal(legacy("ollama", "kimi-k3", KIMI, "high"), "effort=high");
});

test("a run is recorded at its level before any floor, with On apart from Auto (Diagnostics > Speed groups by it)", () => {
  const level = (choice, extra = {}) => recordedLevel({ choice, legacyEnable: true, family: "llama", model: "laguna", ...extra });
  assert.deepEqual(["auto", "on", "off", "low", "medium", "high", "max"].map(choice => level(choice)), ["default", "on", "off", "low", "medium", "high", "max"]);
  assert.equal(level(undefined), "default");
  assert.equal(level("auto", { legacyEnable: false }), "off", "LLM_ENABLE_THINKING=false makes Auto Off");
  assert.equal(level("on", { legacyEnable: false }), "on", "On thinks whatever the legacy flag says");
  assert.equal(level("high", { floor: "off" }), "high", "a recovery floor is not the run's level");
  assert.equal(recordedLevel({ choice: "auto", legacyEnable: true, family: "ollama", model: "glm-5.3-flash", thinking: GLM }), "high", "Auto runs a max default at High");
  const endpoint = { id: "local", label: "Local", baseUrl: "http://127.0.0.1:8080/v1", type: "openai", apiKey: "", reasoning: "low" };
  const cfg = { endpoint, model: "laguna", enableThinking: true, temperature: 0, maxTokens: 100 };
  assert.equal(recordedLevelFor(cfg), "low", "a config no run resolved uses the connection's choice");
  assert.equal(recordedLevelFor({ ...cfg, reasoningSource: "model", reasoningChoice: "on", reasoningEffort: "off" }), "on", "the model's own choice wins");
});

test("a floor only lowers: recovery and closing cap at low, auxiliary text at the lowest level, Off stays Off", () => {
  const floor = (family, model, choice, value, thinking) => reasoningLabel(resolveReasoning({ choice, legacyEnable: true, floor: value, family, model, thinking }).wire);
  // Recovery and closing: the same wire values as before the setting existed.
  assert.equal(floor("ollama", "unknown", "auto", "low"), "effort=low");
  assert.equal(floor("ollama", "glm-5.3-flash", "auto", "low", GLM), "effort=low");
  assert.equal(floor("ollama", "kimi-k3", "max", "low", KIMI), "effort=low");
  assert.equal(floor("ollama", "kimi-k3", "off", "low", KIMI), "effort=none");
  assert.equal(floor("ollama-native", "qwen3", "auto", "low"), "think=low");
  assert.equal(floor("llama", "Qwen3-Coder-Next", "auto", "low"), "template=off");
  assert.equal(floor("llama", "gpt-oss-120b", "high", "low"), "template=off");
  assert.equal(floor("xai", "xai/xai/grok-4.6", "auto", "low"), "effort=low");
  assert.equal(floor("openai", "gpt-5.6", "auto", "low"), "effort=low");
  assert.equal(floor("openai", "gpt-5.6", "off", "low"), "effort=none");
  assert.equal(floor("hosted", "gpt-4.1", "auto", "low"), "default");
  assert.equal(floor("hosted", "anthropic/claude", "high", "low"), "effort=low");
  // Titles, summaries and lessons: glm gets its lowest level instead of "none", which Ollama would run at max.
  assert.equal(floor("ollama", "glm-5.3-flash", "auto", "off", GLM), "effort=low");
  assert.equal(floor("ollama", "kimi-k3", "auto", "off", KIMI), "effort=none");
  assert.equal(floor("ollama", "deepseek-v4.1-flash", "auto", "off", DEEPSEEK), "effort=none");
  assert.equal(floor("ollama", "unknown", "auto", "off"), "effort=none");
  assert.equal(floor("ollama", "gpt-oss:120b", "auto", "off"), "effort=low");
  assert.equal(floor("llama", "Qwen3-Coder-Next", "auto", "off"), "template=off");
  assert.equal(floor("xai", "grok-4.6", "auto", "off"), "effort=low");
  assert.equal(floor("hosted", "gpt-4.1", "high", "off"), "default");
});

test("families follow the endpoint and the gateway's model path; metadata parsing and wire fields are strict", () => {
  const at = (baseUrl, type = "openai") => ({ id: "x", label: "X", baseUrl, type, apiKey: "not-needed" });
  const nvidia = at("https://inference-api.nvidia.com/v1");
  assert.equal(reasoningFamily(at("http://127.0.0.1:11434/v1", "ollama"), "qwen3"), "ollama");
  assert.equal(reasoningFamily(at("http://127.0.0.1:11434/v1", "ollama"), "qwen3", true), "ollama-native");
  assert.equal(reasoningFamily(at("https://ollama.com/v1"), "glm-5.3-flash"), "ollama", "an ollama.com URL saved as OpenAI-compatible");
  assert.equal(reasoningFamily(nvidia, "xai/xai/grok-4.6"), "xai");
  assert.equal(reasoningFamily(nvidia, "openai/openai/gpt-5.6-sol"), "openai");
  assert.equal(reasoningFamily(nvidia, "openai/gpt-oss-120b"), "llama");
  assert.equal(reasoningFamily(at("http://127.0.0.1:8080/v1"), "Qwen3-Coder-Next"), "llama");
  assert.equal(reasoningFamily(at("https://api.x.ai/v1"), "grok-4.6"), "xai");
  assert.equal(reasoningFamily(at("https://api.openai.com/v1"), "gpt-4.1"), "hosted");
  assert.equal(reasoningFamily(at("https://api.openai.com/v1"), "gpt-5.6"), "openai");
  assert.equal(reasoningFamily(at("https://openrouter.ai/api/v1"), "anthropic/claude-sonnet"), "hosted");
  assert.equal(reasoningFamily(at("https://api.anthropic.com/v1", "anthropic"), "claude-test"), "anthropic");

  assert.deepEqual(parseThinking(GLM), GLM); assert.deepEqual(parseThinking({ values: [false, "low"] }), { values: [false, "low"] });
  for (const bad of [null, "max", { values: [] }, { values: "low" }, { values: [{ level: "low" }] }]) assert.equal(parseThinking(bad), undefined);

  const all = { chatTemplateKwargs: true, thinkField: true };
  assert.deepEqual(reasoningFields({ kind: "default" }, all), {});
  assert.deepEqual(reasoningFields({ kind: "effort", value: "high" }, all), { reasoning_effort: "high" });
  assert.deepEqual(reasoningFields({ kind: "template", enable: true, effort: "low" }, all), { chat_template_kwargs: { enable_thinking: true }, think: true, reasoning_effort: "low" });
  assert.deepEqual(reasoningFields({ kind: "template", enable: false }, { chatTemplateKwargs: false, thinkField: true }), { think: false });
  assert.deepEqual(withoutEffort({ kind: "effort", value: "high" }), { kind: "default" });
  assert.deepEqual(withoutEffort({ kind: "template", enable: true, effort: "high" }), { kind: "template", enable: true });
});

test("a thinking budget goes out as llama-server's per-request fields, with the closing message; build_info names a server that takes it", () => {
  const all = { chatTemplateKwargs: true, thinkField: true, thinkingBudget: true }, budgeted = { kind: "template", enable: true, effort: "low", budget: 1024 };
  assert.deepEqual(reasoningFields(budgeted, all), { chat_template_kwargs: { enable_thinking: true }, think: true, reasoning_effort: "low",
    reasoning_budget_tokens: 1024, reasoning_budget_message: THINKING_BUDGET_MESSAGE });
  assert.match(THINKING_BUDGET_MESSAGE, /^\n\n.+\n$/, "it starts on its own line: llama-server appends it to a thought cut mid-sentence");
  assert.deepEqual(reasoningFields(budgeted, { ...all, thinkingBudget: false }), { chat_template_kwargs: { enable_thinking: true }, think: true, reasoning_effort: "low" }, "a server that rejected it");
  assert.equal(reasoningLabel(budgeted), "template=on+effort=low+budget=1024");
  assert.deepEqual(withoutEffort(budgeted), { kind: "template", enable: true, budget: 1024 }, "a rejected effort keeps the budget");
  assert.ok(THINKING_BUDGET.low < THINKING_BUDGET.medium);
  // b10360 is the build the per-request field was probed on; older builds ignore it, so they keep On and Off.
  for (const [build, caps] of [["b10360-48d22e295", true], ["b10361", true], ["b12000-abc", true], ["b10359-1", false], ["b9000", false], ["10360", false], ["unknown", false], [undefined, false], [10360, false]]) {
    assert.equal(capsThinking(build), caps, String(build));
  }
});

test("an ollama.com URL typed as OpenAI-compatible reads /api/show, and its levels are remembered per model", async () => {
  const originalFetch = globalThis.fetch, urls = [];
  cleanup.push(() => { globalThis.fetch = originalFetch; });
  globalThis.fetch = async url => {
    urls.push(String(url));
    return String(url).endsWith("/api/show") ? Response.json({ model_info: { "glm5_next.context_length": 1048576 }, capabilities: ["thinking", "tools"], thinking: GLM }) : new Response("", { status: 404 });
  };
  const endpoint = { id: "cloud", label: "Cloud", type: "openai", baseUrl: "https://ollama.com/v1", apiKey: "test-cloud-key" };
  const capacity = await modelContext(endpoint, "glm-5.3-flash", 262144);
  assert.deepEqual(urls, ["https://ollama.com/api/show"]);
  assert.deepEqual(capacity, { limit: 262144, supportsImages: false, thinking: GLM }, "no native window for the cloud");
  assert.deepEqual(knownThinking(endpoint, "glm-5.3-flash"), GLM);
  assert.equal(knownThinking({ ...endpoint, baseUrl: "https://other.example/v1" }, "glm-5.3-flash"), undefined);
});

async function run(handler, env = {}) {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  const provider = await fakeProvider(handler, { metadata: true }); cleanup.push(() => provider.close());
  useProvider(provider.url, { LLM_CONTEXT_TOKENS: "262144", LLM_MAX_TOKENS: "4096", AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), ...env });
  return { root: temp.path, provider, chats: () => provider.requests.filter(body => Array.isArray(body.messages)) };
}
const conversation = () => { const conv = createConversation("Reasoning"); addMessage(conv.id, "user", "Plan and answer briefly."); return conv; };

test("glm on Ollama Cloud: the agent turn sends high, recovery low and a title low instead of none", async () => {
  const { root, chats } = await run((body, response, _count, request) => {
    if (request.url === "/api/show") return response.end(JSON.stringify(body.model === "glm-5.3-flash"
      ? { remote_model: "glm-5.3-flash", model_info: { "glm5_next.context_length": 1048576 }, capabilities: ["completion", "thinking", "tools"], thinking: GLM } : {}));
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "A title" }, finish_reason: "stop" }] }));
    if (chats().filter(item => item.stream).length === 1) return reply(response, { thinking: "Thinking at max depth.", finish: "length" });
    reply(response, { content: "Done." });
  }, { LLM_TEST_TYPE: "ollama", LLM_MODEL: "glm-5.3-flash" });
  const conv = conversation();
  const outcome = await runChat(conv.id, () => {}, { endpoint: "test", model: "glm-5.3-flash", workspace: root });
  assert.equal(outcome.status, "completed");
  const turns = chats().filter(body => body.stream);
  assert.deepEqual(turns.map(body => body.reasoning_effort), ["high", "low"]);
  assert.ok(turns.every(body => body.think === undefined && body.chat_template_kwargs === undefined));
  assert.match(listMessages(conv.id).find(row => row.name === "recover_output").detail, /and lower reasoning effort/);
  assert.equal(await completeText(resolveEndpoint("test"), "glm-5.3-flash", "System", "Title this"), "A title");
  assert.equal(chats().at(-1).reasoning_effort, "low", "glm cannot switch thinking off; none would run at its max default");
  await completeText(resolveEndpoint("test"), "unlisted-model", "System", "Title this");
  assert.equal(chats().at(-1).reasoning_effort, "none", "a model without metadata keeps the old auxiliary request");
});

test("grok behind a gateway: Auto sends nothing, recovery sends low; a saved High drops to low and stays saved", async () => {
  for (const saved of ["", "high"]) {
    const { root, chats } = await run((_body, response) => chats().length === 1
      ? reply(response, { thinking: "Long deliberation.", finish: "length" }) : reply(response, { content: "Done." }), { LLM_MODEL: "xai/xai/grok-4.6", LLM_TEST_REASONING: saved });
    const conv = conversation();
    const outcome = await runChat(conv.id, () => {}, { endpoint: "test", model: "xai/xai/grok-4.6", workspace: root });
    assert.equal(outcome.status, "completed");
    assert.deepEqual(chats().map(body => body.reasoning_effort), [saved || undefined, "low"]);
    assert.ok(chats().every(body => body.chat_template_kwargs === undefined && body.think === undefined), "no llama.cpp template fields for grok");
    assert.match(listMessages(conv.id).find(row => row.name === "recover_output").detail, /and lower reasoning effort/);
    assert.equal(process.env.LLM_TEST_REASONING, saved, "recovery never changes the saved choice");
    closeDb(); for (const fn of cleanup.splice(0).reverse()) await fn();
  }
});

test("without reported levels, glm-5.3-flash, glm-5.3 and kimi-k3 on Ollama still run Auto at high; levels a server reports win", () => {
  const ollama = { id: "o", label: "Ollama", type: "ollama", baseUrl: "http://127.0.0.1:9/v1", apiKey: "" };
  const label = (model, extra = {}) => reasoningLabel(reasoningFor({ endpoint: ollama, model, enableThinking: true, temperature: .3, maxTokens: 512, ...extra }).wire);
  assert.equal(label("glm-5.3-flash"), "effort=high"); assert.equal(label("glm-5.3"), "effort=high"); assert.equal(label("kimi-k3:cloud"), "effort=high");
  assert.equal(label("deepseek-v4.1-flash"), "default", "a model outside the table keeps its default");
  assert.equal(label("glm-5.3-flash", { thinking: { values: ["low", "high"], default: "high" } }), "default", "reported levels win over the table");
  assert.equal(label("glm-5.3-flash", { reasoningEffort: "off" }), "effort=low", "a title on glm: its lowest level, never none");
  assert.equal(label("kimi-k3", { reasoningEffort: "off" }), "effort=none");
  assert.equal(label("glm-5.3-flash", { endpoint: { ...ollama, type: "openai", baseUrl: "https://gateway.example/v1" } }), "template=on", "the table is for Ollama only");
  assert.deepEqual(fallbackThinking("GLM-5.3-Flash"), GLM);
});

test("glm on Ollama whose /api/show does not answer: the agent turn sends high, a title low", async () => {
  const { root, chats } = await run((body, response, _count, request) => {
    if (request.url.startsWith("/api/")) { response.writeHead(404); return response.end("not found"); }
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "A title" }, finish_reason: "stop" }] }));
    reply(response, { content: "Done." });
  }, { LLM_TEST_TYPE: "ollama", LLM_MODEL: "glm-5.3-flash" });
  const conv = conversation();
  assert.equal((await runChat(conv.id, () => {}, { endpoint: "test", model: "glm-5.3-flash", workspace: root })).status, "completed");
  assert.deepEqual(chats().filter(body => body.stream).map(body => body.reasoning_effort), ["high"]);
  await completeText(resolveEndpoint("test"), "glm-5.3-flash", "System", "Title this");
  assert.equal(chats().at(-1).reasoning_effort, "low");
});
