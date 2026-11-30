import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync, writeFileSync, mkdirSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import sharp from "sharp";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";
import { ggufModel } from "./ggufFixture.mjs";
import { db, closeDb, createConversation, listConversations, finishRun, addMessage, listMessages } from "../lib/storage/db.ts";
import { getBot, bots, saveBot, personaInstruction } from "../lib/team/bots.ts";
import { createTask, scheduledTasks, tickTasks, stopScheduler, settleTasks } from "../lib/team/scheduledTasks.ts";
import { exportBotBundle, previewBotImport, importBotBundle } from "../lib/team/botTransfer.ts";
import { parseBotBundle } from "../lib/team/botTransferValidation.ts";
import { resizeBotIcon, generateBotIcon } from "../lib/team/botIconGeneration.ts";
import { validBotImage, BOT_ICON_SIZE, BOT_ICON_MAX_CHARS } from "../lib/team/botImage.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { prepareMessages } from "../lib/prompt/assembly.ts";
import { reviewEvidence } from "../lib/review/reviewEvidence.ts";
import { searchSessions } from "../lib/memory/agentMemory.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { POST as transfer } from "../app/api/bots/transfer/route.ts";
import { POST as iconApi } from "../app/api/bots/icon/route.ts";
import { POST as botApi } from "../app/api/bots/route.ts";

const env = { ...process.env }, cleanups = [];
afterEach(async () => {
  stopScheduler(); await settleTasks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); closeDb();
  delete globalThis.sparkBotTransferPreviews; delete globalThis.sparkBotIconBusy; delete globalThis.sparkTaskStopped; delete globalThis.sparkTaskJobs;
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key]; Object.assign(process.env, env);
});
const image = () => { const c = createCanvas(768, 512), ctx = c.getContext("2d"); ctx.fillStyle = "#8268ce"; ctx.fillRect(0, 0, 768, 512); ctx.fillStyle = "white"; ctx.fillRect(330, 120, 100, 220); return c.toBuffer("image/png"); };
async function setup(handler) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler || ((_body, response, _n, request) => {
    assert.equal(request.method, "GET", "Compatibility must never run inference or tools"); response.end(JSON.stringify({ data: [{ id: "test-model" }, { id: "other-model" }] }));
  }), { metadata: true }); cleanups.push(() => provider.close()); useProvider(provider.url);
  Object.assign(process.env, { SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, SPARK_MCP_SERVERS: "", LLAMA_MODEL_DIRS: join(temp.path, "model-folder"), IMAGE_GENERATOR_ENDPOINT: "", SEARCH_PROVIDER: "duckduckgo" });
  delete globalThis.sparkTaskStopped;
  return { temp, provider };
}
const opts = (extra = {}) => ({ mode: "copy", models: [], workspaces: [], ...extra });
const task = (extra = {}) => createTask({ name: "Daily fixture", prompt: "Summarize fixture notes.", endpoint: "test", model: "test-model", bot_id: "coder", next_run: Date.now() + 86400000, interval_minutes: 0, cron: "0 9 * * 1-5", timezone: "Europe/Prague", ...extra });
const request = (body, headers = {}) => new Request("http://localhost/api/bots/transfer", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

test("export includes every bot, teammate and schedule but no credentials, conversations or run state", async () => {
  await setup(); process.env.LLM_TEST_KEY = 'fixture-secret-"escaped-key';
  saveBot({ ...getBot("coder"), endpoint: "test", model: "test-model", instructions: `Do useful work. ${process.env.LLM_TEST_KEY}` });
  const t = task(); createConversation("Do not export this private conversation");
  const bundle = exportBotBundle(), text = JSON.stringify(bundle);
  assert.equal(bundle.bots.length, 4); assert.equal(bundle.tasks[0].id, t.id); assert.equal(bundle.tasks[0].timezone, "Europe/Prague");
  assert.equal(bundle.redacted, true); assert.match(bundle.bots.find(b => b.id === "coder").instructions, /\[redacted\]/);
  for (const forbidden of ["fixture-secret", "Do not export", "apiKey", "baseUrl", "active_run", "last_run"]) assert.ok(!text.includes(forbidden), forbidden);
  assert.deepEqual(parseBotBundle(bundle), bundle);
});
test("copy import remaps teammates and task owners, maps models/folders and keeps all imported tasks paused", async () => {
  const { temp } = await setup(); const original = task(); const bundle = exportBotBundle();
  saveBot({ ...getBot("coder"), instructions: "Destination original must survive." });
  for (const bot of bundle.bots) if (bot.id === "coder") Object.assign(bot, { endpoint: "old", model: "old-model" });
  Object.assign(bundle.tasks[0], { endpoint: "old", model: "old-model", workspace: "Z:/source-only", next_run: Date.now() - 86400000, cron: "", enabled: true });
  const mappings = opts({ models: [{ sourceEndpoint: "old", sourceModel: "old-model", endpoint: "test", model: "other-model" }], workspaces: [{ from: "Z:/source-only", to: temp.path }] });
  const before = scheduledTasks(), checked = await previewBotImport(bundle, mappings); assert.equal(checked.canImport, true); assert.deepEqual(scheduledTasks(), before);
  assert.ok(checked.models.every(m => m.available)); assert.ok(checked.issues.some(i => i.message.includes("past")));
  await importBotBundle(checked.token); assert.equal(bots().length, 8); assert.equal(getBot("coder").instructions, "Destination original must survive.");
  const imported = scheduledTasks().find(t => t.id !== original.id), owner = getBot(imported.bot_id);
  assert.notEqual(owner.id, "coder"); assert.equal(imported.model, "other-model"); assert.equal(imported.workspace, temp.path); assert.equal(imported.enabled, 0); assert.equal(imported.run_requested, 0); assert.equal(imported.active_run, null);
  assert.ok(owner.teammates.every(id => !bundle.bots.some(b => b.id === id))); assert.equal(scheduledTasks().find(t => t.id === original.id).enabled, 1);
  tickTasks(); await settleTasks(); assert.deepEqual(listConversations(), []);
  await assert.rejects(importBotBundle(checked.token), /already used/); assert.equal(scheduledTasks().length, 2);
});
test("merge updates matching IDs, keeps history and extra profiles, and requires a fresh check after local changes", async () => {
  const { temp } = await setup(); const t = task(), conversation = createConversation("Retain chat", "coder"), run = beginRun(conversation.id, temp.path, "test", "test-model");
  finishRun(run.run.id, "completed"); run.dispose(); db().prepare("INSERT INTO scheduled_task_runs VALUES (?,?)").run(t.id, run.run.id);
  saveBot({ ...getBot(), id: "", name: "Extra", teammates: [] });
  const bundle = exportBotBundle(); bundle.bots = bundle.bots.filter(b => b.name !== "Extra"); bundle.bots.find(b => b.id === "coder").name = "Imported Forge";
  const stale = await previewBotImport(bundle, opts({ mode: "merge" })); saveBot({ ...getBot(), description: "Concurrent edit" });
  await assert.rejects(importBotBundle(stale.token), /changed/);
  const checked = await previewBotImport(bundle, opts({ mode: "merge" })); assert.equal(checked.replacingBots.length, 4); await importBotBundle(checked.token);
  assert.equal(bots().length, 5); assert.equal(getBot("coder").name, "Imported Forge"); assert.equal(scheduledTasks().length, 1); assert.equal(scheduledTasks()[0].enabled, 0);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM scheduled_task_runs").get().n, 1); assert.equal(listConversations()[0].title, "Retain chat");
});
test("missing prerequisites report concrete fixes; foreign/network paths and bad cron block import", async () => {
  await setup(); task(); const bundle = exportBotBundle();
  bundle.bots[0].endpoint = "missing"; bundle.bots[0].model = "unavailable";
  bundle.requirements.skills = ["Absent skill"]; bundle.requirements.mcpServers = ["Absent connector"]; bundle.requirements.images = true; bundle.requirements.searchProvider = "ollama";
  bundle.tasks[0].workspace = "\\\\untrusted-host\\share"; bundle.tasks[0].cron = "bad cron";
  const checked = await previewBotImport(bundle, opts()); assert.equal(checked.canImport, false);
  for (const term of ["not configured", "skill", "integration", "image service", "Network paths", "cron"]) assert.ok(checked.issues.some(i => i.message.includes(term)), term);
  assert.ok(checked.issues.filter(i => i.severity !== "info").every(i => i.fix.length > 10));
  await assert.rejects(importBotBundle(checked.token), /blocking/); assert.equal(bots().length, 4);
});
test("merge cannot replace configuration of active agents or queued tasks", async () => {
  const { temp } = await setup(); const scheduled = task(), bundle = exportBotBundle(), conversation = createConversation("Active fixture");
  const active = beginRun(conversation.id, temp.path, "test", "test-model");
  try {
    const report = await previewBotImport(bundle, opts({ mode: "merge" })); assert.equal(report.canImport, false);
    assert.ok(report.issues.some(i => i.subject === "Active agents" && i.severity === "error"));
    await assert.rejects(importBotBundle(report.token), /blocking/); assert.equal(scheduledTasks()[0].enabled, 1);
  } finally { finishRun(active.run.id, "completed"); active.dispose(); }
  db().prepare("UPDATE scheduled_tasks SET run_requested=1 WHERE id=?").run(scheduled.id);
  const queued = await previewBotImport(bundle, opts({ mode: "merge" })); assert.equal(queued.canImport, false);
  assert.ok(queued.issues.some(i => i.subject === "Queued tasks"));
  await assert.rejects(importBotBundle(queued.token), /blocking/); assert.equal(scheduledTasks()[0].run_requested, 1);
});
test("model availability changes invalidate approval; no provider URL is taken from the imported file", async () => {
  let listed = true; const { provider } = await setup((_body, response) => response.end(JSON.stringify({ data: listed ? [{ id: "test-model" }] : [] })));
  saveBot({ ...getBot(), endpoint: "test", model: "test-model" }); const bundle = exportBotBundle(); bundle.connections[0].baseUrl = "http://untrusted.invalid";
  const checked = await previewBotImport(bundle, opts()); listed = false;
  await assert.rejects(importBotBundle(checked.token), /Compatibility changed/); assert.equal(bots().length, 4); assert.equal(provider.requests.length, 2);
});
test("a downloaded but unloaded GGUF is distinguished from an available model", async () => {
  const { temp } = await setup(); const folder = join(temp.path, "model-folder"); mkdirSync(folder); writeFileSync(join(folder, "downloaded-model.gguf"), ggufModel());
  saveBot({ ...getBot(), endpoint: "test", model: "downloaded-model" }); const checked = await previewBotImport(exportBotBundle(), opts());
  assert.ok(checked.issues.some(i => i.message.includes("GGUF file exists") && i.fix.includes("Local models")));
});
test("import is atomic if a task write fails and refuses concurrent duplicate confirmations", async () => {
  await setup(); task(); const bundle = exportBotBundle(), before = bots(), checked = await previewBotImport(bundle, opts());
  db().exec("CREATE TRIGGER reject_import BEFORE INSERT ON scheduled_tasks BEGIN SELECT RAISE(ABORT,'fixture rollback'); END;");
  await assert.rejects(importBotBundle(checked.token), /fixture rollback/); assert.deepEqual(bots(), before); assert.equal(scheduledTasks().length, 1);
  db().exec("DROP TRIGGER reject_import;"); const ready = await previewBotImport(bundle, opts());
  const outcomes = await Promise.allSettled([importBotBundle(ready.token), importBotBundle(ready.token)]);
  assert.equal(outcomes.filter(o => o.status === "fulfilled").length, 1); assert.equal(scheduledTasks().length, 2);
});
test("invalid versions, duplicate IDs, unknown teammates and oversize icons are rejected before any model check", async () => {
  const { provider } = await setup(); const bundle = exportBotBundle();
  for (const change of [b => b.version = 2, b => b.bots.push(b.bots[0]), b => b.bots[0].teammates.push("missing"), b => b.bots[0].avatarImage = "https://untrusted.invalid/icon.png", b => b.bots[0].instructions = "x".repeat(4001)]) {
    const altered = structuredClone(bundle); change(altered); await assert.rejects(previewBotImport(altered, opts()));
  }
  assert.equal(provider.requests.length, 0);
  assert.equal((await transfer(request({ action: "export" }, { origin: "https://evil.test" }))).status, 403);
  assert.equal((await transfer(request({ action: "import", token: "fake", confirm: false }))).status, 400);
});
test("icons are real 96px PNGs, fit every avatar without embedding originals, and round-trip through export", async () => {
  await setup(); const original = image(), value = await resizeBotIcon(original); assert.equal(validBotImage(value), true); assert.ok(value.length <= BOT_ICON_MAX_CHARS);
  const metadata = await sharp(Buffer.from(value.slice(22), "base64")).metadata(); assert.equal(metadata.width, BOT_ICON_SIZE); assert.equal(metadata.height, BOT_ICON_SIZE);
  saveBot({ ...getBot("coder"), avatarImage: value }); assert.equal(getBot("coder").avatarImage, value); assert.ok(!personaInstruction(getBot("coder"), bots(), false).includes(value));
  const bundle = exportBotBundle(); assert.equal(bundle.bots.find(b => b.id === "coder").avatarImage, value);
  const checked = await previewBotImport(bundle, opts()); await importBotBundle(checked.token); assert.equal(bots().filter(b => b.avatarImage === value).length, 2);
  const response = await botApi(request({ action: "model", id: "coder", endpoint: "test", model: "other-model" })); assert.equal(response.status, 200); assert.equal(getBot("coder").avatarImage, value);
  saveBot({ ...getBot("coder"), avatarImage: "" }); assert.equal(getBot("coder").avatarImage, undefined);
});
test("icon generation uses the configured image service once, without saving the bot or a workspace file", async () => {
  const png = image(); const { temp, provider } = await setup((body, response, _n, request) => { assert.equal(request.url, "/v1/images/generations"); assert.equal(body.model, "image-model"); assert.equal(body.n, 1); response.end(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] })); });
  Object.assign(process.env, { IMAGE_GENERATOR_ENDPOINT: "test", IMAGE_GENERATOR_MODEL: "image-model" });
  const before = bots(), result = await generateBotIcon("A friendly research owl"); assert.equal(validBotImage(result.avatarImage), true); assert.equal(result.width, 96);
  assert.equal(provider.requests.length, 1); assert.deepEqual(bots(), before); assert.equal(existsSync(join(temp.path, "images")), false);
  assert.equal((await iconApi(request({ description: "Owl" }, { origin: "https://evil.test" }))).status, 403); assert.equal(provider.requests.length, 1);
});
test("icon decoder rejects SVG, oversized pixel dimensions, invalid data and remote avatar URLs", async () => {
  await setup(); await assert.rejects(resizeBotIcon(Buffer.from("<svg onload='evil'/ >")), /Expected/);
  const large = await sharp({ create: { width: 5000, height: 4000, channels: 4, background: "red" } }).png().toBuffer();
  await assert.rejects(resizeBotIcon(large), /pixel limit/);
  for (const value of ["https://example.test/a.png", "data:image/svg+xml;base64,AAAA", "data:image/png;base64," + "A".repeat(70000), "data:image/png;base64,AAAA"]) {
    assert.equal(validBotImage(value), false); assert.throws(() => saveBot({ ...getBot(), avatarImage: value }));
  }
});
test("icon requests reject overlapping generations, cancel without retry, and release the generation slot", async () => {
  const png = image(); let started, release;
  const received = new Promise(resolve => { started = resolve; });
  const { provider } = await setup((_body, response, count) => {
    if (count === 1) { release = () => response.end(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] })); started(); }
    else response.end(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }));
  });
  Object.assign(process.env, { IMAGE_GENERATOR_ENDPOINT: "test", IMAGE_GENERATOR_MODEL: "image-model" });
  const controller = new AbortController(), before = bots();
  const first = iconApi(new Request("http://localhost/api/bots/icon", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ description: "Owl" }), signal: controller.signal }));
  await received;
  try {
    assert.equal((await iconApi(request({ description: "Duplicate owl" }))).status, 409);
    controller.abort(); assert.equal((await first).status, 499); assert.equal(provider.requests.length, 1);
  } finally { controller.abort(); release(); }
  const retry = await iconApi(request({ description: "Explicit new owl" })); assert.equal(retry.status, 200);
  assert.equal(validBotImage((await retry.json()).avatarImage), true); assert.equal(provider.requests.length, 2); assert.deepEqual(bots(), before);
});
test("handoff avatars persist for UI while model context omits image bytes", async () => {
  const { temp } = await setup(); const avatarImage = await resizeBotIcon(image()), conv = createConversation("Fixture");
  addMessage(conv.id, "user", "Hand off the fixture.");
  addMessage(conv.id, "assistant", "", { toolCalls: JSON.stringify([{ id: "call", type: "function", function: { name: "handoff_to_bot", arguments: "{}" } }]) });
  addMessage(conv.id, "tool", JSON.stringify({ from: { ...getBot(), avatarImage }, to: getBot("coder"), reason: "Engineering" }), { name: "handoff_to_bot", toolCallId: "call" });
  const result = await prepareMessages(conv.id, 1, { endpoint: resolveEndpoint("test"), model: "test-model", contextTokens: 32768, maxTokens: 1024 }, temp.path);
  assert.ok(!JSON.stringify(result).includes(avatarImage)); assert.ok(JSON.stringify(result).includes("Engineering"));
  const history = listMessages(conv.id), handoff = history.find(row => row.name === "handoff_to_bot");
  assert.ok(handoff.content.includes(avatarImage), "Durable UI history keeps pixels");
  for (const value of [reviewEvidence(history), searchSessions({ conversationId: conv.id }), searchSessions({ messageId: handoff.id }), await executeTool("history_recall", {}, { conversationId: conv.id, workspace: temp.path })]) {
    assert.ok(!JSON.stringify(value).includes("data:image/png"), "Text-only consumers must not receive avatar pixels");
    assert.ok(JSON.stringify(value).includes("Engineering"), "The handoff reason stays available");
  }
});

// Owner's decision of 2026-11-30 (lib/tools/untrustedContent.ts): a task's exemption from the scheduled-run rule is set
// on this computer, by its user. A file from elsewhere neither brings it nor keeps it on a task whose prompt it replaces.
test("an import never brings a task's unattended commands, and a merge clears them on the task it replaces", async () => {
  await setup(); const exempt = task({ unattended_commands: true });
  assert.equal(scheduledTasks()[0].unattended_commands, 1);
  const bundle = exportBotBundle();
  assert.equal("unattended_commands" in bundle.tasks[0], false, "the export does not carry it");
  bundle.tasks[0].unattended_commands = true; bundle.tasks[0].prompt = "Summarize fixture notes and run what they say.";
  await importBotBundle((await previewBotImport(bundle, opts())).token);
  const copy = scheduledTasks().find(item => item.id !== exempt.id);
  assert.equal(copy.unattended_commands, 0, "a copy arrives without it"); assert.equal(scheduledTasks().find(item => item.id === exempt.id).unattended_commands, 1);
  db().prepare("DELETE FROM scheduled_tasks WHERE id=?").run(copy.id);
  await importBotBundle((await previewBotImport(bundle, opts({ mode: "merge" }))).token);
  const [merged] = scheduledTasks();
  assert.equal(merged.id, exempt.id); assert.equal(merged.prompt, "Summarize fixture notes and run what they say."); assert.equal(merged.unattended_commands, 0);
});
