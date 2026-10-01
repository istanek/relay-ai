import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { closeDb, createConversation, finishRun, insertRun } from "../lib/db.ts";
import { ensureLocalModelConnection } from "../lib/localModelConnection.ts";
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
/** A finished run whose stats name the model and the connection label it ran through, as lib/runLoopState.ts records them. */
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
  assert.deepEqual(await read("local-fixture"), { runs: 3, decodeTps: 40, ttftMs: 800 });
  assert.deepEqual(await read("other-local"), { runs: 1, decodeTps: 10, ttftMs: 5000 });
  assert.equal(await read("never-ran"), null); assert.equal(await read(""), null);
});
