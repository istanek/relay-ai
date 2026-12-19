import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages, setSetting } from "../lib/storage/db.ts";
import { saveUiPreferences, uiPreferences } from "../lib/storage/uiPreferences.ts";
import { PATCH } from "../app/api/ui-preferences/route.ts";
import { GET as models } from "../app/api/models/route.ts";
import { modelReasoningSnapshot, runReasoning } from "../lib/models/modelReasoning.ts";
import { reasoningFor, reasoningLabel, THINKING_BUDGET, THINKING_BUDGET_MESSAGE } from "../lib/models/reasoning.ts";
import { ANTHROPIC_REASONING_NOTE, budgetNote, connectionReasoningOptions, reasoningMenu, reasoningOutcome } from "../lib/models/reasoningMenu.ts";
import { templateReasoning } from "../lib/models/templateReasoning.ts";
import { CODER_NEXT_TEMPLATE, LAGUNA_TEMPLATE, QWEN38_TEMPLATE, qwen38EffortError } from "./fixtures/chat-templates.mjs";
import { adoptHandoffCapacity } from "../lib/agent/runBudget.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { createTask, settleTasks, stopScheduler, tickTasks } from "../lib/team/scheduledTasks.ts";
import { decideApproval, pendingApprovals } from "../lib/tools/toolApprovals.ts";
import { delegateTasks } from "../lib/team/delegation.ts";

/**
 * The model menu's per-model Reasoning choice (lib/storage/uiPreferences.ts, lib/models/modelReasoning.ts): stored with the UI
 * preferences, resolved once per run as the model's choice, else the connection's, and then the legacy flag and the
 * recovery floors as before. The wire tests talk to a llama.cpp-style server whose templates only know enable_thinking.
 */
const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  stopScheduler(); await settleTasks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkTaskStopped; delete globalThis.sparkTaskJobs; delete globalThis.sparkToolApprovals;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

const choose = (...entries) => saveUiPreferences({ modelReasoning: entries.map(([endpoint, model, reasoning]) => ({ endpoint, model, reasoning })) });

function database() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider("http://127.0.0.1:1/v1", { SPARK_CHAT_DB: join(temp.path, "preferences.db") });
  return temp;
}

/** A llama.cpp-style server: /props names a chat template, so the app treats it as llama.cpp; streamed chat bodies are kept.
 * `template`: the chat template /props reports for the model it serves (`served`); `build`: its build_info, or a function
 * returning it now, where null means /props does not answer (503). */
async function llamaServer(handler = (_body, response) => reply(response, { content: "Done." }), env = {}, { template = "{% if enable_thinking is defined and enable_thinking is false %}<think></think>{% endif %}", served = "qwen-thinking", build } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const bodies = [];
  const server = await fakeProvider(async (body, response, _count, request) => {
    const named = typeof build === "function" ? build() : build;
    if (request.url === "/props" && named === null) { response.writeHead(503); return response.end("Loading model"); }
    if (request.url === "/props") return response.end(JSON.stringify({ chat_template: template, default_generation_settings: { n_ctx: 32768 }, total_slots: 4, model_alias: served, ...(named ? { build_info: named } : {}) }));
    if (request.url === "/v1/models") return response.end(JSON.stringify({ data: [{ id: served }] }));
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "A title" }, finish_reason: "stop" }] }));
    bodies.push(body);
    await handler(body, response, bodies.length);
  }, { metadata: true });
  cleanups.push(() => server.close());
  const logs = join(temp.path, "logs");
  useProvider(server.url, { LLM_TEST_LABEL: "Local · llama.cpp", LLM_MODEL: served, LLAMA_PORT: new URL(server.url).port, AGENT_WORKSPACE: temp.path,
    SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_LOG_DIR: logs, SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", ...env });
  delete process.env.SPARK_LOG_LEVEL;
  const events = (event, runId) => (existsSync(join(logs, "spark-chat.log")) ? readFileSync(join(logs, "spark-chat.log"), "utf8") : "").split("\n").filter(Boolean)
    .map(line => JSON.parse(line)).filter(row => row.event === event && (!runId || row.runId === runId));
  return { root: temp.path, bodies, events };
}
const thinking = body => body.chat_template_kwargs?.enable_thinking;
function start(root, { model = "qwen-thinking", bot, text = "Answer briefly." } = {}) {
  const conversation = createConversation("Reasoning fixture", bot);
  const entry = beginRun(conversation.id, root, "test", model);
  addMessage(conversation.id, "user", text, { runId: entry.run.id });
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
  return entry;
}
async function until(predicate) { for (let i = 0; i < 400; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw new Error("Condition not reached."); }

test("per-model choices are validated, one per connection and model, capped at 200; a damaged stored value costs only itself", async () => {
  database();
  choose(["local", "qwen", "off"], ["cloud", "qwen", "high"], ["local", "qwen", "on"]);
  assert.deepEqual(uiPreferences().modelReasoning, [{ endpoint: "cloud", model: "qwen", reasoning: "high" }, { endpoint: "local", model: "qwen", reasoning: "on" }],
    "the same model on two connections keeps two choices; a later entry for the same model replaces the earlier one");
  closeDb();
  assert.deepEqual(uiPreferences().modelReasoning.map(item => item.reasoning), ["high", "on"], "the choice survives reopening the database");
  const before = uiPreferences();
  const many = count => Array.from({ length: count }, (_, i) => ({ endpoint: "local", model: `model-${i}`, reasoning: "off" }));
  for (const patch of [{ modelReasoning: [{ endpoint: "local", model: "qwen", reasoning: "fastest" }] }, { modelReasoning: [{ endpoint: "local", model: "qwen", reasoning: "High" }] },
    { modelReasoning: [{ endpoint: "", model: "qwen", reasoning: "off" }] }, { modelReasoning: [{ endpoint: "local", model: " ", reasoning: "off" }] },
    { modelReasoning: [{ endpoint: "local", model: "a\nb", reasoning: "off" }] }, { modelReasoning: [{ endpoint: "local", model: "qwen" }] },
    { modelReasoning: "off" }, { modelReasoning: null }, { modelReasoning: many(201) }, { theme: "dark", modelReasoning: [{ endpoint: "x", model: "y", reasoning: "none" }] }]) {
    assert.throws(() => saveUiPreferences(patch), /reasoning choices|Unknown/, JSON.stringify(patch).slice(0, 80));
  }
  assert.deepEqual(uiPreferences(), before, "an invalid save changes nothing, not even its valid fields");
  saveUiPreferences({ modelReasoning: many(200) }); assert.equal(uiPreferences().modelReasoning.length, 200);
  saveUiPreferences({ modelReasoning: [] }); assert.deepEqual(uiPreferences().modelReasoning, [], "an empty list returns every model to its connection's setting");

  // Stored by an older build, edited by hand or damaged: the app opens, keeps what is valid and the other preferences.
  setSetting("ui.preferences", JSON.stringify({ theme: "dark", sidebarWidth: 300, pinnedModels: "broken",
    modelReasoning: [{ endpoint: "local", model: "qwen", reasoning: "off" }, { endpoint: "local", model: "bad", reasoning: "fastest" }, "junk", null, { endpoint: "local", model: "qwen", reasoning: "on" }] }));
  // Legacy preferences inherit the owner's new default of opening Team with each chat.
  assert.deepEqual(uiPreferences(), { theme: "dark", pinnedModels: [], sidebarWidth: 300, teamViewOnTask: true,
    modelReasoning: [{ endpoint: "local", model: "qwen", reasoning: "on" }] });
  setSetting("ui.preferences", JSON.stringify({ theme: "black", pinnedModels: [{ endpoint: "a", model: "b" }], modelReasoning: { local: "off" } }));
  // A missing width takes the redesigned history default, also when a reasoning choice is damaged.
  assert.deepEqual(uiPreferences(), { theme: "black", pinnedModels: [{ endpoint: "a", model: "b" }],
    sidebarWidth: 222, modelReasoning: [], teamViewOnTask: true }, "damaged choices do not cost the pins");
  setSetting("ui.preferences", JSON.stringify({ modelReasoning: many(250) }));
  assert.deepEqual(uiPreferences().modelReasoning.map(item => item.model), many(250).slice(50).map(item => item.model), "the newest 200 are kept");
  for (const damaged of ["{not json", "[1,2]", "7", "null"]) {
    setSetting("ui.preferences", damaged);
    assert.deepEqual(uiPreferences(), { theme: "light", pinnedModels: [], sidebarWidth: 222, modelReasoning: [], teamViewOnTask: true });
  }
  saveUiPreferences({ theme: "dark" }); assert.equal(uiPreferences().theme, "dark", "a later save replaces a damaged value");

  // Same-origin JSON only, like the other preferences.
  const request = (origin, body) => new Request("http://localhost:3211/api/ui-preferences", { method: "PATCH", headers: { host: "127.0.0.1:3211", origin, "content-type": "application/json" }, body: JSON.stringify(body) });
  const saved = await PATCH(request("http://127.0.0.1:3211", { modelReasoning: [{ endpoint: "local", model: "qwen", reasoning: "off" }] }));
  assert.equal(saved.status, 200); assert.deepEqual((await saved.json()).preferences.modelReasoning, [{ endpoint: "local", model: "qwen", reasoning: "off" }]);
  assert.equal((await PATCH(request("https://other.example", { modelReasoning: [] }))).status, 403);
  assert.equal((await PATCH(request("http://127.0.0.1:3211", { modelReasoning: [{ endpoint: "local", model: "qwen", reasoning: "sometimes" }] }))).status, 400);
  assert.deepEqual(modelReasoningSnapshot(), [{ endpoint: "local", model: "qwen", reasoning: "off" }]);
});

test("resolution order: the model's choice, else the connection's, then the legacy flag and the floors as before", () => {
  const local = { id: "local", label: "Local", baseUrl: "http://127.0.0.1:8080/v1", type: "openai", apiKey: "not-needed" };
  const cloud = { id: "cloud", label: "Ollama Cloud", baseUrl: "https://ollama.com/v1", type: "ollama", apiKey: "test-cloud-key", reasoning: "low" };
  const choices = [{ endpoint: "local", model: "qwen", reasoning: "off" }, { endpoint: "local", model: "qwen-on", reasoning: "on" }, { endpoint: "cloud", model: "kimi-k3", reasoning: "max" },
    { endpoint: "local", model: "qwen-auto", reasoning: "auto" }];
  assert.deepEqual(runReasoning(local, "qwen", choices), { reasoningChoice: "off", reasoningSource: "model" });
  assert.deepEqual(runReasoning(local, "other", choices), { reasoningChoice: undefined, reasoningSource: "connection" }, "no choice anywhere: the connection's Auto");
  assert.deepEqual(runReasoning(cloud, "glm-5.3-flash", choices), { reasoningChoice: "low", reasoningSource: "connection" });
  assert.deepEqual(runReasoning({ ...cloud, id: "other-cloud" }, "kimi-k3", choices), { reasoningChoice: "low", reasoningSource: "connection" }, "a choice belongs to one connection");
  const wire = (endpoint, model, extra = {}) => reasoningLabel(reasoningFor({ endpoint, model, enableThinking: true, temperature: .3, maxTokens: 512, ...runReasoning(endpoint, model, choices), ...extra }).wire);
  // The model's choice wins over the connection's.
  assert.equal(wire({ ...local, reasoning: "high" }, "qwen"), "template=off");
  assert.equal(wire({ ...local, reasoning: "high" }, "other"), "template=on+effort=high");
  assert.equal(wire(cloud, "kimi-k3"), "effort=max"); assert.equal(wire(cloud, "glm-5.3-flash"), "effort=low");
  // On is thinking at the model's own depth: also against a connection set to Off and the legacy LLM_ENABLE_THINKING=false.
  assert.equal(wire({ ...local, reasoning: "off" }, "qwen-on"), "template=on");
  assert.equal(wire(local, "qwen-on", { enableThinking: false }), "template=on");
  // A model's Auto is the connection's Auto rule, legacy flag included.
  assert.equal(wire({ ...local, reasoning: "off" }, "qwen-auto"), "template=on");
  assert.equal(wire({ ...local, reasoning: "off" }, "qwen-auto", { enableThinking: false }), "template=off");
  assert.equal(wire(local, "other", { enableThinking: false }), "template=off", "no choice: the legacy flag still means Off");
  // Floors are unchanged: output recovery and closing answers at low (off on llama.cpp), titles and summaries at the lowest level.
  assert.equal(wire(local, "qwen-on", { reasoningEffort: "low" }), "template=off");
  assert.equal(wire(cloud, "kimi-k3", { reasoningEffort: "low" }), "effort=low");
  assert.equal(wire(cloud, "kimi-k3", { reasoningEffort: "off" }), "effort=none");
  assert.equal(wire({ ...cloud, reasoning: "off" }, "kimi-k3", { reasoningEffort: "low" }), "effort=low", "the model's Max, not the connection's Off, is what the floor caps");
  // A config no run resolved (titles, lessons, summaries) keeps using the connection's choice; Anthropic stays disabled.
  assert.equal(reasoningLabel(reasoningFor({ endpoint: { ...local, reasoning: "off" }, model: "qwen-on", enableThinking: true, temperature: .1, maxTokens: 400 }).wire), "template=off");
  const claude = { id: "claude", label: "Claude", baseUrl: "https://api.anthropic.com/v1", type: "anthropic", apiKey: "test-anthropic-key" };
  assert.equal(reasoningLabel(reasoningFor({ endpoint: claude, model: "claude-test", enableThinking: true, temperature: 1, maxTokens: 512, ...runReasoning(claude, "claude-test", [{ endpoint: "claude", model: "claude-test", reasoning: "max" }]) }).wire), "disabled");
  // A handoff recipient gets its own model's choice; the sender's does not travel, and without one its connection's applies.
  const cfg = { endpoint: local, model: "qwen", enableThinking: true, temperature: .3, maxTokens: 512, ...runReasoning(local, "qwen", choices) };
  adoptHandoffCapacity(cfg, { outputCeiling: 512, recoveringOutput: false }, 512, { endpoint: cloud, model: "kimi-k3", capacity: { limit: 32768 }, reasoning: runReasoning(cloud, "kimi-k3", choices) });
  assert.deepEqual([cfg.reasoningChoice, cfg.reasoningSource], ["max", "model"]);
  adoptHandoffCapacity(cfg, { outputCeiling: 512, recoveringOutput: false }, 512, { endpoint: local, model: "other", capacity: { limit: 32768 } });
  assert.deepEqual([cfg.reasoningChoice, cfg.reasoningSource], [undefined, undefined], "a caller without a resolution falls back to the recipient's connection");
});

test("the menu offers On/Off for the local llama.cpp connection, levels elsewhere, nothing for Claude; the marker names a non-default choice", () => {
  const labels = menu => menu.options.map(option => option.label);
  const local = reasoningMenu({ type: "openai", localServer: true }, undefined);
  assert.deepEqual(labels(local), ["Connection setting (Auto)", "On", "Off"]);
  assert.deepEqual([local.value, local.disabled, local.marker], ["", false, ""]);
  assert.deepEqual(labels(reasoningMenu({ type: "openai", localServer: true, reasoning: "off" }, "on")), ["Connection setting (Off)", "On", "Off"]);
  assert.equal(reasoningMenu({ type: "openai", localServer: true, reasoning: "off" }, "on").marker, "", "On is the model's own depth");
  assert.equal(reasoningMenu({ type: "openai", localServer: true, reasoning: "off" }, undefined).marker, "thinking off", "the connection's Off shows too");
  const cloud = reasoningMenu({ type: "ollama", reasoning: "high" }, "off");
  assert.deepEqual(labels(cloud), ["Connection setting (High)", "Auto", "Off (fastest)", "Low", "Medium", "High", "Max (slowest)"]);
  assert.deepEqual([cloud.value, cloud.marker], ["off", "thinking off"]);
  assert.equal(reasoningMenu({ type: "ollama", reasoning: "high" }, undefined).marker, "high reasoning");
  assert.equal(reasoningMenu({ type: "openai" }, "auto").marker, "");
  const kept = reasoningMenu({ type: "openai", localServer: true }, "high");
  assert.deepEqual(kept.options.at(-1), { value: "high", label: "High" }, "a saved choice the list does not offer stays visible");
  const claude = reasoningMenu({ type: "anthropic", reasoning: "high" }, "max");
  assert.deepEqual([claude.disabled, claude.note, claude.marker, labels(claude)], [true, ANTHROPIC_REASONING_NOTE, "", ["Off"]]);
  assert.match(readFileSync(new URL("../app/AgentSettings.tsx", import.meta.url), "utf8"), /ANTHROPIC_REASONING_NOTE/, "Settings shows the same Claude note");
});

test("the marker and the note say what the model really gets, not what was chosen", () => {
  const shown = (connection, own, model) => { const menu = reasoningMenu(connection, own, model); return [menu.marker, menu.note]; };
  const CANNOT = "This model cannot turn thinking off; Off uses its lowest level, low.";
  // A hosted API with no thinking switch gets nothing at Off: the model keeps its default, and the menu says so.
  assert.deepEqual(shown({ type: "openai", baseUrl: "https://api.openai.com/v1" }, "off", "gpt-4.1"), ["", "This connection has no thinking switch: Off sends nothing, so the model keeps its default."]);
  assert.deepEqual(shown({ type: "openai", baseUrl: "https://openrouter.ai/api/v1", reasoning: "off" }, undefined, "anthropic/claude-sonnet"), ["", "This connection has no thinking switch: Off sends nothing, so the model keeps its default."]);
  // grok behind a gateway and glm-5.3-flash cannot stop thinking: Off is their lowest level.
  const nvidia = { type: "openai", baseUrl: "https://inference-api.nvidia.com/v1" }, ollamaCloud = { type: "ollama", baseUrl: "https://ollama.com/v1" };
  assert.deepEqual(shown(nvidia, "off", "xai/xai/grok-4.6"), ["low reasoning", CANNOT]);
  assert.deepEqual(shown(ollamaCloud, "off", "glm-5.3-flash"), ["low reasoning", CANNOT], "the built-in levels, before any run read them");
  assert.deepEqual(shown({ ...ollamaCloud, thinking: { "glm-5.3-flash": { levels: { values: ["low", "high", "max"], default: "max" } } } }, "off", "glm-5.3-flash"), ["low reasoning", CANNOT]);
  assert.deepEqual(shown(ollamaCloud, "off", "kimi-k3"), ["thinking off", ""], "kimi can stop thinking");
  assert.deepEqual(shown(nvidia, "off", "openai/openai/gpt-5.6-sol"), ["thinking off", ""]);
  // LLM_ENABLE_THINKING=false: Auto is Off, wherever it comes from; On still thinks.
  const local = { type: "openai", baseUrl: "http://127.0.0.1:8080/v1", localServer: true, thinkingOff: true };
  for (const own of [undefined, "auto"]) assert.deepEqual(shown(local, own, "qwen"), ["thinking off", ""]);
  assert.deepEqual(shown(local, "on", "qwen"), ["", ""]);
  assert.deepEqual(shown({ ...nvidia, thinkingOff: true }, undefined, "xai/xai/grok-4.6"), ["low reasoning", CANNOT]);
  assert.deepEqual(shown({ ...ollamaCloud, thinkingOff: true }, undefined, "kimi-k3"), ["thinking off", ""]);
  // Auto runs glm at High instead of its Max; a level a model lacks shows the one it uses.
  assert.deepEqual(shown(ollamaCloud, undefined, "glm-5.3-flash"), ["high reasoning", "Auto runs this model at High instead of its default Max."]);
  assert.deepEqual(shown(ollamaCloud, "medium", "kimi-k3"), ["low reasoning", "This model has no Medium level; it uses low."]);
  assert.deepEqual(shown(ollamaCloud, "high", "glm-5.3-flash"), ["high reasoning", ""]);
  // The app's local llama.cpp server, from its chat template: Laguna thinks only when asked, Qwen3.8 names its efforts,
  // Qwen3-Coder-Next does not think at all.
  const served = (model, template) => ({ type: "openai", baseUrl: "http://127.0.0.1:8080/v1", localServer: true, thinking: { [model]: { template: templateReasoning(template) } } });
  const laguna = served("Laguna-XS-2.1", LAGUNA_TEMPLATE);
  assert.deepEqual(shown(laguna, undefined, "Laguna-XS-2.1"), ["thinking off", "This model thinks only when asked, so Auto keeps thinking off. Choose On to think."]);
  assert.deepEqual(shown(laguna, "on", "Laguna-XS-2.1"), ["thinking on", ""]);
  assert.deepEqual(shown(laguna, "off", "Laguna-XS-2.1"), ["thinking off", ""]);
  assert.equal(shown({ ...laguna, localServer: false }, undefined, "Laguna-XS-2.1")[1], "This model thinks only when asked, so Auto keeps thinking off. Choose a level to think.");
  // Low on a server that cannot cap thinking itself is a limit the app enforces (owner decision 2026-12-06); until then a
  // level on a template that never reads reasoning_effort only asked the model to think, as High still does below.
  assert.deepEqual(shown({ ...laguna, localServer: false, reasoning: "low" }, undefined, "Laguna-XS-2.1"),
    ["low reasoning", "The app ends a request whose thinking passes 1,024 tokens and asks again without thinking."]);
  assert.deepEqual(shown(served("qwen3", "{%- if enable_thinking is defined and enable_thinking is false %}<think></think>{%- endif %}"), "high", "qwen3"), ["", "This model has no reasoning levels: High only asks it to think."]);
  const qwen = served("Qwen3.8-27B", QWEN38_TEMPLATE);
  assert.deepEqual(shown(qwen, undefined, "Qwen3.8-27B"), ["", ""], "Qwen3.8 thinks at its own depth under Auto, as before");
  assert.deepEqual(shown({ ...qwen, reasoning: "high" }, undefined, "Qwen3.8-27B"), ["medium reasoning", "This model has no High level; it uses medium."]);
  assert.deepEqual(shown({ ...qwen, reasoning: "max" }, undefined, "Qwen3.8-27B"), ["xhigh reasoning", ""]);
  const coder = served("Qwen3-Coder-Next", CODER_NEXT_TEMPLATE);
  for (const own of [undefined, "on", "off"]) assert.deepEqual(shown(coder, own, "Qwen3-Coder-Next"), ["", "This model does not think, so Reasoning changes nothing."]);
  // Without a template the server reported, the local model reads as before; Claude stays as it was.
  assert.deepEqual(shown({ type: "openai", localServer: true }, "off", "qwen"), ["thinking off", ""]);
  assert.deepEqual(reasoningOutcome({ choice: "max", legacyEnable: true, family: "anthropic", model: "claude" }), { marker: "", note: "" });
});

test("a llama.cpp-style server gets enable_thinking false after Off and true after On while the connection is Off; the log names the source", async () => {
  const fixture = await llamaServer();
  choose(["test", "qwen-thinking", "off"]);
  let entry = start(fixture.root); await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "completed");
  assert.deepEqual([thinking(fixture.bodies[0]), fixture.bodies[0].think], [false, false]);
  let capacity = fixture.events("run.capacity", entry.run.id);
  assert.deepEqual([capacity[0].effort, capacity[0].reasoningSource], ["template=off", "model"]);

  process.env.LLM_TEST_REASONING = "off";
  choose(["test", "qwen-thinking", "on"]);
  entry = start(fixture.root); await executeRun(entry);
  assert.deepEqual([thinking(fixture.bodies[1]), fixture.bodies[1].think, fixture.bodies[1].reasoning_effort], [true, true, undefined], "On sends only the template switch");
  capacity = fixture.events("run.capacity", entry.run.id);
  assert.deepEqual([capacity[0].effort, capacity[0].reasoningSource], ["template=on", "model"]);

  choose();
  entry = start(fixture.root); await executeRun(entry);
  assert.equal(thinking(fixture.bodies[2]), false, "Connection setting: the connection's Off applies again");
  assert.equal(fixture.events("run.capacity", entry.run.id)[0].reasoningSource, "connection");
  assert.equal(process.env.LLM_TEST_REASONING, "off", "the connection's own setting is untouched");

  // The menu learns the connection's level and that this is the app's llama-server.
  const catalog = await (await models(new Request("http://localhost/api/models"))).json();
  const connection = catalog.endpoints.find(item => item.id === "test");
  assert.deepEqual([connection.reasoning, connection.localServer, connection.models], ["off", true, ["qwen-thinking"]]);
});

test("Auto keeps Laguna's own default, thinking off, and On asks it to think; the menu learns the template from the server", async () => {
  const fixture = await llamaServer(undefined, {}, { template: LAGUNA_TEMPLATE, served: "Laguna-XS-2.1" });
  let entry = start(fixture.root, { model: "Laguna-XS-2.1" }); await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "completed");
  assert.deepEqual([thinking(fixture.bodies[0]), fixture.bodies[0].think, fixture.bodies[0].reasoning_effort], [false, false, undefined], "llama-server would otherwise switch it on");
  assert.equal(fixture.events("run.capacity", entry.run.id)[0].effort, "template=off");
  const catalog = await (await models(new Request("http://localhost/api/models"))).json(), connection = catalog.endpoints.find(item => item.id === "test");
  assert.deepEqual([connection.localServer, connection.thinking], [true, { "Laguna-XS-2.1": { template: { switch: "off", thinks: true } } }]);
  assert.equal(connection.thinkingOff, undefined);
  assert.deepEqual(reasoningMenu(connection, undefined, "Laguna-XS-2.1").marker, "thinking off");
  choose(["test", "Laguna-XS-2.1", "on"]);
  entry = start(fixture.root, { model: "Laguna-XS-2.1" }); await executeRun(entry);
  assert.deepEqual([thinking(fixture.bodies.at(-1)), fixture.events("run.capacity", entry.run.id)[0].effort], [true, "template=on"]);
  assert.equal(reasoningMenu(connection, "on", "Laguna-XS-2.1").marker, "thinking on");
  // Under LLM_ENABLE_THINKING=false the menu hears that Auto means Off.
  process.env.LLM_ENABLE_THINKING = "false";
  const legacy = (await (await models(new Request("http://localhost/api/models"))).json()).endpoints.find(item => item.id === "test");
  assert.equal(legacy.thinkingOff, true);
});

test("Qwen3.8's levels go out as the efforts its template names, and an effort a server still rejects with a 500 is dropped", async () => {
  // The template raises an exception for an effort it does not name; llama-server answers 500.
  const validating = (body, response) => {
    const effort = body.reasoning_effort;
    if (thinking(body) !== false && effort !== undefined && !["xhigh", "medium", "low"].includes(effort)) { response.writeHead(500, { "content-type": "application/json" }); return response.end(qwen38EffortError(effort)); }
    reply(response, { content: "Done." });
  };
  const fixture = await llamaServer(validating, {}, { template: QWEN38_TEMPLATE, served: "Qwen3.8-27B" });
  const sent = [];
  for (const level of ["", "low", "medium", "high", "max"]) {
    process.env.LLM_TEST_REASONING = level;
    const entry = start(fixture.root, { model: "Qwen3.8-27B" }); await executeRun(entry);
    assert.equal(getRun(entry.run.id).status, "completed", level);
    sent.push([level || "auto", thinking(fixture.bodies.at(-1)), fixture.bodies.at(-1).reasoning_effort ?? null]);
  }
  assert.deepEqual(sent, [["auto", true, null], ["low", true, "low"], ["medium", true, "medium"], ["high", true, "medium"], ["max", true, "xhigh"]], "Auto unchanged; High takes the lower neighbour, Max is xhigh");
  assert.equal(fixture.events("provider.rejected").length, 0, "no level reached the template's exception");

  // A server whose template the app could not read the efforts from: the 500 that names the effort drops it for this model.
  const unread = await llamaServer(validating, {}, { served: "qwen-unread" });
  process.env.LLM_TEST_REASONING = "high";
  let entry = start(unread.root, { model: "qwen-unread" }); await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "completed");
  assert.deepEqual(unread.bodies.map(body => body.reasoning_effort ?? null), ["high", null], "rejected once, then sent without the effort");
  assert.deepEqual(unread.events("provider.rejected").map(line => [line.status, line.kind]), [[500, "reasoningEffort"]]);
  assert.deepEqual(unread.events("provider.fallback").map(line => line.kind), ["reasoningEffort"]);
  entry = start(unread.root, { model: "qwen-unread" }); await executeRun(entry);
  assert.deepEqual([getRun(entry.run.id).status, unread.bodies.at(-1).reasoning_effort, thinking(unread.bodies.at(-1))], ["completed", undefined, true], "the model keeps thinking without the effort");
  // A 500 that does not name the effort is not retried.
  const failing = await llamaServer((_body, response) => { response.writeHead(500); response.end(JSON.stringify({ error: { code: 500, message: "Something else broke.", type: "server_error" } })); }, {}, { served: "qwen-broken" });
  process.env.LLM_TEST_REASONING = "high";
  entry = start(failing.root, { model: "qwen-broken" }); await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "failed");
  assert.equal(failing.bodies.length, 1);
});

test("a llama-server that caps thinking: the local menu offers Off, Low, Medium and High for a thinking model, the marker names the level", () => {
  const labels = menu => menu.options.map(option => option.label), shown = (connection, own, model) => { const menu = reasoningMenu(connection, own, model); return [menu.marker, menu.note]; };
  const served = (model, template, facts = { budget: true }, extra = {}) => ({ type: "openai", baseUrl: "http://127.0.0.1:8080/v1", localServer: true,
    thinking: { [model]: { template: templateReasoning(template), ...facts } }, ...extra });
  const laguna = served("Laguna-XS-2.1", LAGUNA_TEMPLATE), qwen = served("Qwen3.8-27B", QWEN38_TEMPLATE);
  const LEVELS = ["Connection setting (Auto)", "Off (fastest)", "Low", "Medium", "High"];
  assert.deepEqual(labels(reasoningMenu(laguna, undefined, "Laguna-XS-2.1")), LEVELS);
  assert.deepEqual(labels(reasoningMenu(qwen, undefined, "Qwen3.8-27B")), LEVELS);
  const low = budgetNote(THINKING_BUDGET.low), medium = budgetNote(THINKING_BUDGET.medium);
  assert.match(low, /^Thinking stops after [\d,]+ tokens, then the model answers\.$/);
  // Laguna has no reasoning levels of its own; the budget makes Low and Medium real.
  assert.deepEqual(["low", "medium", "high", "off"].map(own => shown(laguna, own, "Laguna-XS-2.1")),
    [["low reasoning", low], ["medium reasoning", medium], ["high reasoning", ""], ["thinking off", ""]]);
  assert.deepEqual(shown(laguna, undefined, "Laguna-XS-2.1"), ["thinking off", "This model thinks only when asked, so Auto keeps thinking off. Choose a level to think."]);
  assert.deepEqual(["low", "high"].map(own => shown(qwen, own, "Qwen3.8-27B")), [["low reasoning", low], ["high reasoning", ""]]);
  assert.deepEqual(shown(qwen, undefined, "Qwen3.8-27B"), ["", ""], "Auto keeps Qwen3.8's own depth, unmarked");
  // The connection's Low shows as the model's level; a saved On stays visible and means the model's own depth.
  assert.deepEqual([labels(reasoningMenu({ ...laguna, reasoning: "low" }, undefined, "Laguna-XS-2.1"))[0], reasoningMenu({ ...laguna, reasoning: "low" }, undefined, "Laguna-XS-2.1").marker],
    ["Connection setting (Low)", "low reasoning"]);
  const on = reasoningMenu(laguna, "on", "Laguna-XS-2.1");
  assert.deepEqual([on.options.at(-1), on.marker], [{ value: "on", label: "On" }, "thinking on"]);
  // Without the capability, for a model that does not think, or before the template is known: On and Off, as before.
  assert.deepEqual(labels(reasoningMenu(served("Laguna-XS-2.1", LAGUNA_TEMPLATE, {}), undefined, "Laguna-XS-2.1")), ["Connection setting (Auto)", "On", "Off"]);
  const coder = served("Qwen3-Coder-Next", CODER_NEXT_TEMPLATE);
  assert.deepEqual(labels(reasoningMenu(coder, undefined, "Qwen3-Coder-Next")), ["Connection setting (Auto)", "On", "Off"]);
  assert.equal(reasoningMenu(coder, "low", "Qwen3-Coder-Next").note, "This model does not think, so Reasoning changes nothing.");
  assert.deepEqual(labels(reasoningMenu({ type: "openai", localServer: true, thinking: { other: { budget: true } } }, undefined, "Laguna-XS-2.1")), ["Connection setting (Auto)", "On", "Off"]);
  // A llama.cpp server elsewhere on the network keeps its levels list; Low there is a budget too.
  const lan = { ...laguna, localServer: false, baseUrl: "http://192.168.1.20:8080/v1" };
  assert.equal(labels(reasoningMenu(lan, undefined, "Laguna-XS-2.1")).length, 7);
  assert.deepEqual(shown(lan, "low", "Laguna-XS-2.1"), ["low reasoning", low]);

  // Settings > Connections > Reasoning on the local connection: the same levels while it serves a thinking model that caps.
  const settings = (connection, saved) => connectionReasoningOptions(connection, saved);
  assert.deepEqual(labels(settings(laguna, "auto")), ["Auto (recommended)", "Off (fastest)", "Low", "Medium", "High"]);
  assert.match(settings(laguna, "auto").note, new RegExp(`after ${THINKING_BUDGET.low.toLocaleString("en-US")} and ${THINKING_BUDGET.medium.toLocaleString("en-US")} tokens`));
  assert.deepEqual(labels(settings(laguna, "max")).at(-1), "Max (slowest)", "a saved Max stays visible");
  for (const connection of [served("Laguna-XS-2.1", LAGUNA_TEMPLATE, {}), coder, { type: "ollama" }, { type: "openai", localServer: true }]) {
    assert.deepEqual(labels(settings(connection, "auto")), ["Auto (recommended)", "Off (fastest)", "Low", "Medium", "High", "Max (slowest)"]);
    assert.match(settings(connection, "auto").note, /Ollama models that default to Max run at High/);
  }
});

test("Low and Medium send a thinking budget to a llama-server that caps thinking, High and Off none; an older build keeps On and Off", async () => {
  const fixture = await llamaServer(undefined, {}, { template: QWEN38_TEMPLATE, served: "Qwen3.8-27B", build: "b10360-48d22e295" });
  const sent = [];
  for (const level of ["low", "medium", "high", "off"]) {
    choose(["test", "Qwen3.8-27B", level]);
    const entry = start(fixture.root, { model: "Qwen3.8-27B" }); await executeRun(entry);
    assert.equal(getRun(entry.run.id).status, "completed", level);
    const body = fixture.bodies.at(-1);
    sent.push([level, thinking(body), body.reasoning_effort ?? null, body.reasoning_budget_tokens ?? null, typeof body.reasoning_budget_message, fixture.events("run.capacity", entry.run.id)[0].effort]);
  }
  const { low, medium } = THINKING_BUDGET;
  assert.deepEqual(sent, [["low", true, "low", low, "string", `template=on+effort=low+budget=${low}`], ["medium", true, "medium", medium, "string", `template=on+effort=medium+budget=${medium}`],
    ["high", true, null, null, "undefined", "template=on"], ["off", false, null, null, "undefined", "template=off"]], "High keeps Qwen3.8's own xhigh, without a cap");
  const catalog = await (await models(new Request("http://localhost/api/models"))).json(), connection = catalog.endpoints.find(item => item.id === "test");
  assert.equal(connection.thinking["Qwen3.8-27B"].budget, true, "the menu learns that this server caps thinking");
  assert.deepEqual(reasoningMenu(connection, "low", "Qwen3.8-27B").options.map(option => option.value), ["", "off", "low", "medium", "high"]);

  // b9000 ignores the field: the menu keeps On and Off, and a Low saved before goes out as the template's effort alone.
  const older = await llamaServer(undefined, {}, { template: QWEN38_TEMPLATE, served: "qwen-older", build: "b9000-0" });
  choose(["test", "qwen-older", "low"]);
  const entry = start(older.root, { model: "qwen-older" }); await executeRun(entry);
  assert.deepEqual([older.bodies.at(-1).reasoning_effort, older.bodies.at(-1).reasoning_budget_tokens], ["low", undefined]);
  const olderConnection = (await (await models(new Request("http://localhost/api/models"))).json()).endpoints.find(item => item.id === "test");
  assert.equal(olderConnection.thinking["qwen-older"].budget, undefined);
  assert.deepEqual(reasoningMenu(olderConnection, undefined, "qwen-older").options.map(option => option.label), ["Connection setting (Auto)", "On", "Off"]);
});

test("a server that rejects the thinking budget gets the request again without it, once per server", async () => {
  const fixture = await llamaServer((body, response) => {
    if (body.reasoning_budget_tokens !== undefined) { response.writeHead(400, { "content-type": "application/json" }); return response.end(JSON.stringify({ error: { message: "Unknown field: reasoning_budget_tokens" } })); }
    reply(response, { content: "Done." });
  }, {}, { template: LAGUNA_TEMPLATE, served: "Laguna-XS-2.1", build: "b10360-48d22e295" });
  choose(["test", "Laguna-XS-2.1", "medium"]);
  let entry = start(fixture.root, { model: "Laguna-XS-2.1" }); await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "completed");
  assert.deepEqual(fixture.bodies.map(body => [thinking(body), body.reasoning_budget_tokens ?? null, body.reasoning_budget_message ?? null]), [[true, THINKING_BUDGET.medium, THINKING_BUDGET_MESSAGE], [true, null, null]]);
  assert.deepEqual(fixture.events("provider.fallback").map(line => line.kind), ["thinkingBudget"]);
  entry = start(fixture.root, { model: "Laguna-XS-2.1" }); await executeRun(entry);
  assert.deepEqual([fixture.bodies.length, fixture.bodies.at(-1).reasoning_budget_tokens, thinking(fixture.bodies.at(-1))], [3, undefined, true], "remembered for the server; thinking stays on");
});

test("whether a llama-server caps thinking is remembered per server until its next answer; the app's own server gets the budget while it is unknown", async () => {
  // /props names `build` while it is a string and does not answer (503) while it is null, as a busy server may not in time.
  let build = "b10360-48d22e295";
  const low = { LLM_TEST_REASONING: "low" }, laguna = { template: LAGUNA_TEMPLATE, served: "Laguna-XS-2.1" };
  const fixture = await llamaServer(undefined, low, { ...laguna, build: () => build });
  const run = async () => {
    const entry = start(fixture.root, { model: "Laguna-XS-2.1" }); await executeRun(entry);
    assert.equal(getRun(entry.run.id).status, "completed");
    return [fixture.bodies.at(-1).reasoning_budget_tokens ?? null, fixture.events("run.capacity", entry.run.id)[0].effort];
  };
  const menu = async () => (await (await models(new Request("http://localhost/api/models"))).json()).endpoints.find(item => item.id === "test").thinking?.["Laguna-XS-2.1"];
  const capped = [THINKING_BUDGET.low, `template=on+budget=${THINKING_BUDGET.low}`], uncapped = [null, "template=on+effort=low"];
  assert.deepEqual(await run(), capped);
  build = null;
  assert.deepEqual(await run(), capped, "no answer in time: the build it named last still caps Low");
  assert.deepEqual(await menu(), { template: templateReasoning(LAGUNA_TEMPLATE), budget: true }, "and the menu keeps offering the levels");
  build = "b9000-0";
  assert.deepEqual(await run(), uncapped, "an older build at the same address replaces it");
  build = null;
  assert.deepEqual(await run(), uncapped);
  assert.equal((await menu()).budget, undefined);

  // A server that never answered: the app's own llama-server gets the budget, and since this one rejects the field, the
  // request again without it; a llama-server elsewhere runs Low without a cap, as before.
  const own = await llamaServer((body, response) => {
    if (body.reasoning_budget_tokens !== undefined) { response.writeHead(400, { "content-type": "application/json" }); return response.end(JSON.stringify({ error: { message: "Unknown field: reasoning_budget_tokens" } })); }
    reply(response, { content: "Done." });
  }, low, { ...laguna, build: () => null });
  let entry = start(own.root, { model: "Laguna-XS-2.1" }); await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "completed");
  assert.deepEqual(own.bodies.map(body => body.reasoning_budget_tokens ?? null), [THINKING_BUDGET.low, null]);
  assert.deepEqual(own.events("provider.fallback").map(line => line.kind), ["thinkingBudget"]);
  const elsewhere = await llamaServer(undefined, { ...low, LLAMA_PORT: "1" }, { ...laguna, build: () => null });
  entry = start(elsewhere.root, { model: "Laguna-XS-2.1" }); await executeRun(entry);
  assert.deepEqual([getRun(entry.run.id).status, elsewhere.bodies[0].reasoning_budget_tokens, elsewhere.bodies[0].reasoning_effort], ["completed", undefined, "low"]);
});

test("a run keeps the choice it started with; a change applies from the next run", async () => {
  let changed = false;
  const fixture = await llamaServer((_body, response, count) => {
    if (count === 1) { choose(["test", "qwen-thinking", "off"]); changed = true; return reply(response, { calls: [{ name: "list_files", args: {} }] }); }
    reply(response, { content: "Done." });
  });
  const first = start(fixture.root); await executeRun(first);
  assert.ok(changed); assert.equal(getRun(first.run.id).status, "completed");
  assert.deepEqual(fixture.bodies.map(thinking), [true, true], "the second round still thinks: the run resolved its choice at the start");
  const second = start(fixture.root); await executeRun(second);
  assert.equal(thinking(fixture.bodies.at(-1)), false);
  assert.deepEqual([fixture.events("run.capacity", first.run.id)[0].reasoningSource, fixture.events("run.capacity", second.run.id)[0].reasoningSource], ["connection", "model"]);
});

test("output-limit recovery still switches thinking off for one run, whatever the model's choice, and never changes it", async () => {
  const fixture = await llamaServer((_body, response, count) => count === 1 ? reply(response, { thinking: "A very long deliberation.", finish: "length" }) : reply(response, { content: "Done." }));
  choose(["test", "qwen-thinking", "high"]);
  const entry = start(fixture.root); await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "completed");
  assert.deepEqual(fixture.bodies.map(body => [thinking(body), body.reasoning_effort]), [[true, "high"], [false, undefined]]);
  assert.match(listMessages(entry.run.conversation_id).find(row => row.name === "recover_output").detail, /thinking disabled/);
  assert.deepEqual(uiPreferences().modelReasoning, [{ endpoint: "test", model: "qwen-thinking", reasoning: "high" }]);
});

test("a bot's own model uses that model's choice, as a handoff recipient and in its own chat", async () => {
  const fixture = await llamaServer((body, response) => body.model === "qwen-thinking"
    ? reply(response, { content: "Passing this to Forge.", calls: [{ name: "handoff_to_bot", args: { bot_id: "coder", reason: "Implementation needs an engineer." } }] })
    : reply(response, { content: "Forge finished." }));
  saveBot({ ...getBot("coder"), endpoint: "test", model: "coder-model" });
  choose(["test", "coder-model", "off"]);
  const entry = start(fixture.root), work = executeRun(entry);
  await until(() => pendingApprovals(entry.run.conversation_id).some(request => request.tool === "handoff_to_bot"));
  decideApproval(pendingApprovals(entry.run.conversation_id).find(request => request.tool === "handoff_to_bot").id, entry.run.id, true);
  await work;
  assert.equal(getRun(entry.run.id).status, "completed");
  assert.deepEqual(fixture.bodies.map(body => [body.model, thinking(body)]), [["qwen-thinking", true], ["coder-model", false]]);
  assert.deepEqual(fixture.events("run.capacity", entry.run.id).map(line => [line.model, line.effort, line.reasoningSource]),
    [["qwen-thinking", "template=on", "connection"], ["coder-model", "template=off", "model"]]);
  // The bot's own chat: the run is pinned to the bot's model (app/api/chat/route.ts), so its choice applies.
  const own = start(fixture.root, { model: "coder-model", bot: "coder" }); await executeRun(own);
  assert.deepEqual([fixture.bodies.at(-1).model, thinking(fixture.bodies.at(-1))], ["coder-model", false]);
});

test("a scheduled run and a delegated worker use their model's choice", async () => {
  const fixture = await llamaServer((body, response) => reply(response, { content: `${body.model} done.` }));
  choose(["test", "digest-model", "off"], ["test", "review-model", "off"]);
  createTask({ name: "Nightly digest", prompt: "Summarize the day.", endpoint: "test", model: "digest-model", next_run: Date.now(), interval_minutes: 0, bot_id: "researcher" });
  tickTasks(Date.now()); await settleTasks();
  const digest = fixture.bodies.find(body => body.model === "digest-model");
  assert.ok(digest, "the scheduled run reached the server"); assert.equal(thinking(digest), false);

  saveBot({ ...getBot("reviewer"), endpoint: "test", model: "review-model" });
  const parent = start(fixture.root);
  const result = await delegateTasks([{ title: "Review", prompt: "Review the evidence.", bot_id: "reviewer" }, { title: "Inherited", prompt: "Check the notes." }],
    { runId: parent.run.id, conversationId: parent.run.conversation_id, workspace: fixture.root, signal: parent.controller.signal });
  assert.deepEqual(result.map(item => item.status), ["completed", "completed"]);
  const byModel = model => fixture.bodies.filter(body => body.model === model).map(thinking);
  assert.deepEqual(byModel("review-model"), [false], "the named teammate's model has its own choice");
  assert.deepEqual(byModel("qwen-thinking"), [true], "a worker without its own model inherits the parent's model and its setting");
});

test("a delegated worker keeps its parent's choices: a change while the task runs applies from the next message", async () => {
  const said = (body, text) => body.messages.some(message => message.role === "user" && message.content === text);
  const fixture = await llamaServer((body, response) => {
    if (said(body, "Check the notes.")) return reply(response, { content: "Notes checked." });
    if (said(body, "Delegate this.") && !body.messages.some(message => message.role === "tool")) {
      choose(["test", "qwen-thinking", "off"]); // chosen in the model menu while the task runs
      return reply(response, { calls: [{ name: "delegate_tasks", args: { tasks: [{ bot_id: "spark", title: "Notes", prompt: "Check the notes." }] } }] });
    }
    reply(response, { content: "Done." });
  });
  const entry = start(fixture.root, { text: "Delegate this." }); await executeRun(entry);
  assert.equal(getRun(entry.run.id).status, "completed");
  const worker = fixture.bodies.filter(body => said(body, "Check the notes."));
  assert.deepEqual(worker.map(thinking), [true], "the worker uses the choices its parent started with");
  assert.deepEqual(fixture.bodies.filter(body => said(body, "Delegate this.")).map(thinking), [true, true]);
  const next = start(fixture.root, { text: "Next question." }); await executeRun(next);
  assert.deepEqual(fixture.bodies.filter(body => said(body, "Next question.")).map(thinking), [false], "the next message uses the new choice");
});
