import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync, mkdirSync } from "node:fs";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { closeDb, createConversation, db, finishRun, insertRun, setSetting } from "../lib/storage/db.ts";
import { ggufHeader, qwen3next } from "./ggufFixture.mjs";
import { log } from "../lib/platform/log.ts";
import { diagnosticsReport, recentLogEntries } from "../lib/agent/diagnostics.ts";
import { GET } from "../app/api/diagnostics/route.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
});
const KEY = "test-secret-key-1234567890abcdef";

test("the diagnostics report names paths, counts, connection hosts and recent warnings, and never a key", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { LLM_TEST_KEY: KEY, SPARK_LOG_DIR: join(temp.path, "logs"), AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  // useProvider clears the config path so tests never touch a real file; this test points it at an absent fixture file.
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, "config.env");
  createConversation("One");
  log("warn", "fixture.warning", { token: KEY, detail: "something happened" });
  log("info", "fixture.info", { detail: "quiet" });
  const response = await GET();
  assert.equal(response.status, 200);
  const text = await response.text(), report = JSON.parse(text);
  assert.ok(!text.includes(KEY) && !text.includes(KEY.slice(-12)), "the configured key appears nowhere, not even inside a logged field");
  assert.deepEqual(report.connections, [{ id: "test", label: "Test", type: "openai", host: "127.0.0.1:1", hasKey: true, reasoning: "auto", contextCap: null }]);
  assert.deepEqual(report.speed, { models: [], recent: [] }, "no measured runs yet");
  assert.equal(report.counts.conversations, 1); assert.equal(report.counts.messages, 0); assert.equal(report.counts.bots, 4); assert.deepEqual(report.counts.tasks, { enabled: 0, paused: 0 });
  assert.equal(report.profile.database, ":memory:"); assert.equal(report.profile.workspace, temp.path); assert.equal(report.profile.configPresent, false);
  assert.equal(report.profile.logFile, join(temp.path, "logs", "spark-chat.log"));
  assert.equal(report.app.version, "development"); assert.equal(typeof report.app.uptimeSeconds, "number"); assert.equal(typeof report.scheduler.running, "boolean");
  assert.deepEqual(report.runtimeHealth, { monitored: false, resolutionMs: 20, windowMs: 60000, current: null, previous: null }, "unstarted telemetry is unknown, never fabricated zero latency");
  assert.equal(report.settings.approvalMode, "auto"); assert.equal(report.settings.typeSafeEnabled, false);
  assert.equal(report.recentLog.length, 1, "only warnings and errors are listed");
  assert.equal(report.recentLog[0].event, "fixture.warning"); assert.equal(report.recentLog[0].level, "warn"); assert.match(report.recentLog[0].detail, /something happened/);
});

test("recentLogEntries reads only the tail, skips torn and non-JSON lines and keeps the newest entries", () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  mkdirSync(join(temp.path, "logs"), { recursive: true });
  const file = join(temp.path, "logs", "spark-chat.log");
  const lines = Array.from({ length: 3000 }, (_, index) => JSON.stringify({ ts: `2026-09-23T10:${String(index % 60).padStart(2, "0")}:00.000Z`, level: index % 3 === 0 ? "warn" : "info", event: `event.${index}`, pid: 1, padding: "x".repeat(200) }));
  writeFileSync(file, `${lines.join("\n")}\nnot json at all\n{"ts":"2026-09-23T11:00:00.000Z","level":"error","event":"last.error","pid":1,"code":"E1"}\n`);
  const entries = recentLogEntries(file, 5);
  assert.equal(entries.length, 5);
  assert.equal(entries.at(-1).event, "last.error"); assert.equal(entries.at(-1).level, "error"); assert.match(entries.at(-1).detail, /"code":"E1"/);
  assert.ok(entries.slice(0, 4).every(entry => entry.level === "warn"));
  assert.deepEqual(recentLogEntries(join(temp.path, "missing.log")), []);
  assert.deepEqual(recentLogEntries(null), []);
});

test("diagnosticsReport works without a log directory and with an empty database", () => {
  useProvider("http://127.0.0.1:1/v1");
  const report = diagnosticsReport();
  assert.equal(report.profile.logFile, null); assert.deepEqual(report.recentLog, []);
  assert.equal(report.counts.conversations, 0); assert.equal(report.connections[0].hasKey, false, "a placeholder key counts as none");
});

/** A RunStats.speed as lib/agent/runTelemetry.ts stores it; the overrides are what a test varies. */
const speed = (overrides = {}) => ({ source: "llama.cpp", contextSource: "setting", outputCeiling: 16384, maxTokensMin: 16384, measured: 3, promptTokensMax: 50000,
  cachedTokens: 40000, cacheHitPct: 80, prefixPct: 90, frontChanges: 0, prefillTokens: 10000, prefillMs: 5000, prefillTps: 2000, decodeTps: 40, decodeSource: "server",
  reasoningTokens: 100, ttftMs: 800, ttftMaxMs: 1200, firstContentMs: 2000, prepareMs: 30, waitMs: 0, modelMs: 9000, toolsMs: 1000, reviewMs: 0, retries: 0, cutoffs: 0,
  packedMax: 0, forcedPacking: 0, omittedMax: 0, compactions: 0, ...overrides });
function seedRun(conversationId, started, { model = "qwen-local", endpoint = "Local", ms = 10000, stats = {}, runSpeed } = {}) {
  const id = `run-${started}`;
  insertRun({ id, conversation_id: conversationId, workspace: "/w", endpoint: "test", model, status: "running", started, ended: null, error: "", stats: "" });
  finishRun(id, "completed", "", { ms, completionTokens: 100, promptTokens: 1000, tokensPerSecond: 10, estimated: false, model, endpoint, rounds: 3, contextLimit: 262144, ...stats, ...(runSpeed ? { speed: runSpeed } : {}) });
  return id;
}

test("the speed report groups medians per model, labels workers and scheduled runs, skips older runs and keeps missing values null", async () => {
  useProvider("http://127.0.0.1:1/v1", { LLM_TEST_KEY: KEY, LLM_TEST_CONTEXT_TOKENS: "131072" });
  const chat = createConversation("Chat").id, workerChat = createConversation("Worker").id, taskChat = createConversation("Task").id;
  const first = seedRun(chat, 1000, { runSpeed: speed({ decodeTps: 40, ttftMs: 800, cacheHitPct: 80, modelMs: 9000 }) });
  seedRun(chat, 2000, { runSpeed: speed({ decodeTps: 50, ttftMs: 1000, cacheHitPct: 60, modelMs: 5000, queueMs: 4500, queueRequests: 2 }) });
  seedRun(chat, 3000, { model: "qwen-local" }); // recorded before speed telemetry
  // A cloud model: no cache or prefill figures, a garbage value, and a provider string carrying the key.
  seedRun(chat, 4000, { model: "glm-cloud", endpoint: "Ollama Cloud", stats: { contextLimit: 65536 },
    runSpeed: speed({ source: `openai ${KEY}`, contextSource: "server", cacheHitPct: null, cachedTokens: null, prefixPct: null, prefillTps: null, decodeTps: 90, decodeSource: "client", ttftMs: -5, firstContentMs: "soon" }) });
  const worker = seedRun(workerChat, 5000, { model: "glm-cloud", endpoint: "Ollama Cloud", runSpeed: speed({ source: "openai", cacheHitPct: null, prefixPct: null, prefillTps: null, decodeTps: 70, decodeSource: "client", ttftMs: 3000 }) });
  db().prepare("INSERT INTO delegated_runs VALUES (?, ?, ?)").run(worker, first, "Fixture worker");
  const scheduled = seedRun(taskChat, 6000, { runSpeed: speed({ decodeTps: 60, ttftMs: 900, cacheHitPct: 70, modelMs: 7000 }) });
  db().prepare("INSERT INTO scheduled_tasks (id, name, prompt, workspace, endpoint, model, next_run, created) VALUES ('task-1', 'Nightly', 'Check', '/w', 'test', 'qwen-local', 0, 0)").run();
  db().prepare("INSERT INTO scheduled_task_runs VALUES ('task-1', ?)").run(scheduled);

  const response = await GET(), text = await response.text(), { speed: report, connections } = JSON.parse(text);
  assert.ok(!text.includes(KEY), "a key inside stored stats is masked like everywhere else in the report");
  assert.equal(connections[0].contextCap, 131072, "the connection's own window cap is reported");
  assert.deepEqual(report.models.map(row => [row.model, row.endpoint, row.runs]), [["qwen-local", "Local", 3], ["glm-cloud", "Ollama Cloud", 2]], "newest model first; the run without speed is not counted");
  const [local, cloud] = report.models;
  assert.equal(local.decodeTps, 50); assert.equal(local.ttftMs, 900); assert.equal(local.cacheHitPct, 70); assert.equal(local.modelShare, 70, "medians of the per-run values");
  assert.equal(local.decodeSource, "server"); assert.equal(local.source, "llama.cpp"); assert.equal(local.contextLimit, 262144); assert.equal(local.contextSource, "setting"); assert.equal(local.outputCeiling, 16384);
  assert.equal(cloud.cacheHitPct, null); assert.equal(cloud.prefillTps, null); assert.equal(cloud.prefixPct, null, "not reported stays null, never 0");
  assert.equal(cloud.decodeTps, 80, "even count: the mean of the middle two"); assert.equal(cloud.decodeSource, "client");
  assert.equal(cloud.ttftMs, 3000, "a negative stored value is ignored"); assert.equal(cloud.firstContentMs, 2000);
  assert.equal(cloud.contextLimit, 262144, "window facts come from the model's latest run"); assert.equal(cloud.contextSource, "setting");
  assert.deepEqual(report.recent.map(run => [run.runId, run.kind]), [["run-6000", "scheduled"], ["run-5000", "worker"], ["run-4000", "chat"], ["run-2000", "chat"], ["run-1000", "chat"]]);
  const glm = report.recent[2];
  assert.equal(report.recent[3].queueMs, 4500); assert.equal(report.recent[3].queueRequests, 2);
  assert.equal(glm.queueMs, null, "older records have no measured queue time");
  assert.equal(glm.cacheHitPct, null); assert.equal(glm.ttftMs, null); assert.equal(glm.contextLimit, 65536); assert.equal(glm.decodeTps, 90);
  assert.equal(glm.status, "completed"); assert.equal(glm.rounds, 3); assert.equal(glm.ms, 10000); assert.equal(glm.toolsMs, 1000); assert.equal(typeof glm.ended, "number");
});

test("the speed report keeps a model's Reasoning levels apart, with the budget sent and the thinking per request", () => {
  useProvider("http://127.0.0.1:1/v1");
  const chat = createConversation("Levels").id;
  seedRun(chat, 1000, { runSpeed: speed({ reasoningLevel: "high", reasoningBudget: null, reasoningPerRequest: 3000, reasoningMax: 6000, firstContentMs: 90000 }) });
  seedRun(chat, 2000, { runSpeed: speed({ reasoningLevel: "low", reasoningBudget: 1024, reasoningPerRequest: 900, reasoningMax: 1045, firstContentMs: 20000 }) });
  seedRun(chat, 3000, { runSpeed: speed({ reasoningLevel: "low", reasoningBudget: 1024, reasoningPerRequest: 700, reasoningMax: 990, firstContentMs: 16000 }) });
  seedRun(chat, 4000, { runSpeed: speed() }); // recorded before the level was
  const { models } = diagnosticsReport().speed;
  assert.deepEqual(models.map(row => [row.model, row.reasoningLevel, row.runs, row.reasoningBudget, row.reasoningPerRequest, row.reasoningMax, row.firstContentMs]), [
    ["qwen-local", null, 1, null, null, null, 2000], ["qwen-local", "low", 2, 1024, 800, 1045, 18000], ["qwen-local", "high", 1, null, 3000, 6000, 90000]],
  "one row per level: Low's medians are not mixed with High's");
});

test("the speed report keeps the eight most recent models and the last twelve runs", () => {
  useProvider("http://127.0.0.1:1/v1");
  const chat = createConversation("Many models").id;
  for (let index = 1; index <= 14; index += 1) seedRun(chat, index * 1000, { model: `model-${index}`, runSpeed: speed() });
  const { models, recent } = diagnosticsReport().speed;
  assert.deepEqual(models.map(row => row.model), Array.from({ length: 8 }, (_, index) => `model-${14 - index}`));
  assert.equal(recent.length, 12); assert.equal(recent[0].model, "model-14"); assert.equal(recent.at(-1).model, "model-3");
});

test("the report explains the local server window: what sets it, what limits it and a memory estimate for the last model", async () => {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { LLM_CONTEXT_TOKENS: "262144", LLAMA_MAX_CTX: "32768", LLAMA_PORT: "18094", LLM_ENDPOINTS: "test,local_llama",
    LLM_LOCAL_LLAMA_URL: "http://127.0.0.1:18094/v1", LLM_LOCAL_LLAMA_TYPE: "openai", LLAMA_EXTRA_ARGS: "", LLAMA_NGL: "99", SPARK_AGENT_HOME: join(temp.path, "agent") });
  const model = join(temp.path, "coder-fixture.gguf"); writeFileSync(model, ggufHeader(qwen3next()));
  setSetting("models.lastLoadedFile", model);
  const GiB = 1024 ** 3;
  globalThis.sparkHardwareProbe = { at: Date.now(), value: Promise.resolve({ checkedAt: Date.now(), platform: "win32", arch: "arm64", cpu: "Fixture", ramTotal: 48 * GiB, ramAvailable: 40 * GiB,
    diskFree: null, gpus: [{ name: "NVIDIA RTX Spark N1X", total: 16 * GiB, free: 15 * GiB, unified: true }], notes: [] }) };
  cleanups.push(() => { delete globalThis.sparkHardwareProbe; delete globalThis.sparkChatLlama; });
  const local = (await (await GET()).json()).localServer;
  const { memory, ...rest } = local;
  // Before a load: the checkpoints the app will ask for, each a copy of the 75 MiB recurrent state.
  assert.deepEqual(rest, { setting: null, legacy: 32768, agent: 262144, model: "coder-fixture", trained: 262144, launched: null, reported: null, slots: null,
    checkpointMinStep: null, ctxCheckpoints: 8, checkpointBytes: 36 * (3 * 8192 + 128 * 4096) * 4, kind: "hybrid", window: 32768, launch: 32768, limits: ["legacy"], memoryFit: local.memoryFit, reloadNeeded: false });
  assert.equal(memory.perToken, 24576); assert.equal(memory.budget, 64 * GiB * .7); assert.ok(local.memoryFit > 32768);
  assert.equal(diagnosticsReport().localServer, null, "the synchronous report leaves the section out");
});
