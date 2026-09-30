import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages, setSetting } from "../lib/db.ts";
import { saveUiPreferences, uiPreferences } from "../lib/uiPreferences.ts";
import { PATCH } from "../app/api/ui-preferences/route.ts";
import { GET as models } from "../app/api/models/route.ts";
import { modelReasoningSnapshot, runReasoning } from "../lib/modelReasoning.ts";
import { reasoningFor, reasoningLabel } from "../lib/reasoning.ts";
import { ANTHROPIC_REASONING_NOTE, reasoningMarker, reasoningMenu } from "../lib/reasoningMenu.ts";
import { adoptHandoffCapacity } from "../lib/runBudget.ts";
import { beginRun, stopRun } from "../lib/runs.ts";
import { executeRun } from "../lib/execution.ts";
import { getBot, saveBot } from "../lib/bots.ts";
import { createTask, settleTasks, stopScheduler, tickTasks } from "../lib/scheduledTasks.ts";
import { decideApproval, pendingApprovals } from "../lib/toolApprovals.ts";
import { delegateTasks } from "../lib/delegation.ts";

/**
 * The model menu's per-model Reasoning choice (lib/uiPreferences.ts, lib/modelReasoning.ts): stored with the UI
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

/** A llama.cpp-style server: /props names a chat template, so the app treats it as llama.cpp; streamed chat bodies are kept. */
async function llamaServer(handler = (_body, response) => reply(response, { content: "Done." }), env = {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const bodies = [];
  const server = await fakeProvider(async (body, response, _count, request) => {
    if (request.url === "/props") return response.end(JSON.stringify({ chat_template: "{% if enable_thinking is defined and enable_thinking is false %}<think></think>{% endif %}", default_generation_settings: { n_ctx: 32768 }, total_slots: 4 }));
    if (request.url === "/v1/models") return response.end(JSON.stringify({ data: [{ id: "qwen-thinking" }] }));
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "A title" }, finish_reason: "stop" }] }));
    bodies.push(body);
    await handler(body, response, bodies.length);
  }, { metadata: true });
  cleanups.push(() => server.close());
  const logs = join(temp.path, "logs");
  useProvider(server.url, { LLM_TEST_LABEL: "Local · llama.cpp", LLM_MODEL: "qwen-thinking", LLAMA_PORT: new URL(server.url).port, AGENT_WORKSPACE: temp.path,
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
  assert.deepEqual(uiPreferences(), { theme: "dark", pinnedModels: [], sidebarWidth: 300, modelReasoning: [{ endpoint: "local", model: "qwen", reasoning: "on" }] });
  setSetting("ui.preferences", JSON.stringify({ theme: "black", pinnedModels: [{ endpoint: "a", model: "b" }], modelReasoning: { local: "off" } }));
  assert.deepEqual(uiPreferences(), { theme: "black", pinnedModels: [{ endpoint: "a", model: "b" }], sidebarWidth: 224, modelReasoning: [] }, "damaged choices do not cost the pins");
  setSetting("ui.preferences", JSON.stringify({ modelReasoning: many(250) }));
  assert.deepEqual(uiPreferences().modelReasoning.map(item => item.model), many(250).slice(50).map(item => item.model), "the newest 200 are kept");
  for (const damaged of ["{not json", "[1,2]", "7", "null"]) {
    setSetting("ui.preferences", damaged);
    assert.deepEqual(uiPreferences(), { theme: "light", pinnedModels: [], sidebarWidth: 224, modelReasoning: [] });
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
  assert.deepEqual(["off", "low", "medium", "high", "max", "auto", "on", undefined].map(reasoningMarker), ["thinking off", "low reasoning", "medium reasoning", "high reasoning", "max reasoning", "", "", ""]);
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
      return reply(response, { calls: [{ name: "delegate_tasks", args: { tasks: [{ title: "Notes", prompt: "Check the notes." }] } }] });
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
