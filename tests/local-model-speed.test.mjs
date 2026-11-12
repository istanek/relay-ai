import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { closeDb, createConversation, finishRun, insertRun } from "../lib/storage/db.ts";
import { saveUiPreferences } from "../lib/storage/uiPreferences.ts";
import { speedBasis } from "../lib/models/reasoningMenu.ts";
import { ensureLocalModelConnection } from "../lib/models/localModelConnection.ts";
import { GET } from "../app/api/local-models/speed/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

// Settings > Local models shows the running model's measured speed: the Diagnostics medians of its runs through the local connection.
const initial = { ...process.env };
let temp;
afterEach(() => {
  closeDb(); temp?.cleanup(); temp = undefined;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup() {
  temp = tempWorkspace();
  for (const key of Object.keys(process.env)) if (/^(LLM_|LLAMA_|SPARK_)/.test(key)) delete process.env[key];
  useProvider("https://cloud.example/v1");
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_AGENT_HOME: join(temp.path, "agent"), LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18080" });
}
/** A finished run whose stats name the model and the connection label it ran through, as lib/agent/runLoopState.ts records them. */
function seed(conversation, started, model, endpoint, speed) {
  const id = `run-${started}`;
  insertRun({ id, conversation_id: conversation, workspace: "/w", endpoint: "test", model, status: "running", started, ended: null, error: "", stats: "" });
  finishRun(id, "completed", "", { ms: 10000, completionTokens: 100, promptTokens: 1000, tokensPerSecond: 10, estimated: false, model, endpoint, rounds: 1, ...(speed ? { speed: { source: "llama.cpp", decodeSource: "server", ...speed } } : {}) });
}
const read = async model => (await (await GET(new Request(`http://localhost/api/local-models/speed?${new URLSearchParams({ model })}`))).json()).speed;

test("the running local model's speed is the median of its measured runs through the Local · llama.cpp connection", async () => {
  setup();
  assert.equal(await read("local-fixture"), null, "no local connection yet");
  ensureLocalModelConnection("http://127.0.0.1:18080/v1");
  const chat = createConversation("Speed").id;
  assert.equal(await read("local-fixture"), null, "nothing measured yet");
  seed(chat, 1000, "local-fixture", "Local · llama.cpp", { decodeTps: 30, ttftMs: 900 });
  seed(chat, 2000, "local-fixture", "Local · llama.cpp", { decodeTps: 40, ttftMs: 700 });
  seed(chat, 3000, "local-fixture", "Local · llama.cpp", { decodeTps: 50, ttftMs: 800 });
  seed(chat, 4000, "local-fixture", "Local · llama.cpp"); // recorded before speed telemetry
  seed(chat, 5000, "local-fixture", "Test", { decodeTps: 99, ttftMs: 100 }); // the same name served by another connection
  seed(chat, 6000, "other-local", "Local · llama.cpp", { decodeTps: 10, ttftMs: 5000 });
  // Runs recorded before levels were: all of them, saying so.
  assert.deepEqual(await read("local-fixture"), { runs: 3, decodeTps: 40, ttftMs: 800, level: null, mixed: false, next: "default" });
  assert.deepEqual(await read("other-local"), { runs: 1, decodeTps: 10, ttftMs: 5000, level: null, mixed: false, next: "default" });
  assert.equal(await read("never-ran"), null); assert.equal(await read(""), null);
});

// Diagnostics groups runs by the Reasoning level they started at (lib/agent/runTelemetry.ts); the card reads the level the model's
// next run starts at, else all its runs, and says which.
test("the card's speed is at the Reasoning level the model's next run starts at, else across levels, saying which", async () => {
  setup();
  const connection = ensureLocalModelConnection("http://127.0.0.1:18080/v1"), chat = createConversation("Levels").id;
  const local = (started, reasoningLevel, decodeTps, ttftMs) => seed(chat, started, "local-fixture", "Local · llama.cpp", { decodeTps, ttftMs, reasoningLevel });
  local(1000, "high", 20, 9000); local(2000, "high", 22, 7000);
  // Auto is the model's default depth; only High has run: those runs, named, and that none ran at the default yet.
  assert.deepEqual(await read("local-fixture"), { runs: 2, decodeTps: 21, ttftMs: 8000, level: "high", mixed: false, next: "default" });
  local(3000, "low", 40, 900); local(4000, "low", 44, 1100); local(5000, "low", 42, 1000);
  assert.deepEqual(await read("local-fixture"), { runs: 5, decodeTps: 40, ttftMs: 1100, level: null, mixed: true, next: "default" }, "all runs, across levels");
  // The model menu's own choice wins over the connection's, as when a run starts.
  saveUiPreferences({ modelReasoning: [{ endpoint: connection.id, model: "local-fixture", reasoning: "low" }] });
  assert.deepEqual(await read("local-fixture"), { runs: 3, decodeTps: 42, ttftMs: 1000, level: "low", mixed: false, next: "low" }, "Low's runs only");
  saveUiPreferences({ modelReasoning: [{ endpoint: connection.id, model: "local-fixture", reasoning: "high" }] });
  assert.deepEqual(await read("local-fixture"), { runs: 2, decodeTps: 21, ttftMs: 8000, level: "high", mixed: false, next: "high" });
  // On and Auto are both the model's own depth, but On thinks on a template that does not by default: recorded apart.
  saveUiPreferences({ modelReasoning: [{ endpoint: connection.id, model: "local-fixture", reasoning: "on" }] });
  assert.equal((await read("local-fixture")).next, "on");
  saveUiPreferences({ modelReasoning: [] });
  local(6000, "default", 30, 3000);
  assert.deepEqual(await read("local-fixture"), { runs: 1, decodeTps: 30, ttftMs: 3000, level: "default", mixed: false, next: "default" });
  // LLM_ENABLE_THINKING=false makes Auto Off.
  process.env.LLM_ENABLE_THINKING = "false";
  assert.deepEqual(await read("local-fixture"), { runs: 6, decodeTps: 35, ttftMs: 2050, level: null, mixed: true, next: "off" });
});

test("the card names the level its medians ran at, and the next run's level while none ran at it", () => {
  const basis = (runs, level, mixed, next) => speedBasis({ runs, level, mixed, next });
  assert.equal(basis(12, "low", false, "low"), "median of 12 runs at Low reasoning");
  assert.equal(basis(1, "default", false, "default"), "median of 1 run at the model's default reasoning");
  assert.equal(basis(3, "off", false, "off"), "median of 3 runs with thinking off");
  assert.equal(basis(2, "high", false, "on"), "median of 2 runs at High reasoning · none yet with thinking on");
  assert.equal(basis(5, null, true, "medium"), "median of 5 runs across Reasoning levels · none yet at Medium reasoning");
  assert.equal(basis(4, null, false, "default"), "median of 4 runs before Reasoning levels were recorded");
});
