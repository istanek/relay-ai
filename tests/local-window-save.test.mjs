import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { closeDb, createConversation, insertRun } from "../lib/storage/db.ts";
import { ensureLocalModelConnection } from "../lib/models/localModelConnection.ts";
import { connectionSettings } from "../lib/models/connections.ts";
import { GET as readWindow, POST as saveWindow } from "../app/api/local-models/window/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

// Settings > Local models saves the server window on its own; Save settings must find the same result.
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
    SPARK_AGENT_HOME: join(temp.path, "agent"), LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18080", LLM_TEST_KEY: "cloud-secret",
    SPARK_LOG_DIR: join(temp.path, "logs") });
  return process.env.SPARK_CHAT_CONFIG_FILE;
}
/** config.llama_max_ctx_mirrored, as Save settings logs it: only LLAMA_MAX_CTX's own values. */
const mirrorLog = () => {
  const file = join(temp.path, "logs", "spark-chat.log");
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(entry => entry.event === "config.llama_max_ctx_mirrored")
    .map(({ previous, window }) => ({ previous, window })) : [];
};
const post = (body, headers = {}) => saveWindow(new Request("http://localhost/api/local-models/window", { method: "POST",
  headers: { "content-type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));
const config = path => readFileSync(path, "utf8");

test("a changed window is saved at once with the local connection, LLAMA_MAX_CTX its copy, as Save settings does", async () => {
  const file = setup();
  ensureLocalModelConnection("http://127.0.0.1:18080/v1");
  process.env.LLAMA_MAX_CTX = "65536";
  assert.equal(connectionSettings().endpoints.find(endpoint => endpoint.localServer).contextFrom, "LLAMA_MAX_CTX");
  const response = await post({ contextTokens: 131072 });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.connection.id, "local_llama"); assert.equal(data.connection.contextTokens, 131072); assert.equal(data.connection.contextFrom, undefined);
  // The connection decides the launch; LLAMA_MAX_CTX follows it at once for older versions, which start the model from it alone.
  assert.deepEqual([data.window.setting, data.window.legacy], [131072, 131072], "the facts returned describe the saved state");
  const saved = config(file);
  assert.match(saved, /^LLM_LOCAL_LLAMA_CONTEXT_TOKENS=131072$/m); assert.match(saved, /^LLAMA_MAX_CTX=131072$/m);
  assert.deepEqual(mirrorLog(), [{ previous: 65536, window: 131072 }], "only this key's own values are logged");
  // Other connections and the endpoint list are kept; their keys are left as saved, never rewritten (lib/security/secretStore.ts).
  assert.match(saved, /^LLM_ENDPOINTS=test,local_llama$/m); assert.match(saved, /^LLM_TEST_URL=https:\/\/cloud\.example\/v1$/m);
  assert.doesNotMatch(saved, /^LLM_TEST_KEY=/m, "the window writes no key"); assert.equal(process.env.LLM_TEST_KEY, "cloud-secret");
  assert.equal(JSON.stringify(data).includes("cloud-secret"), false, "no key in the response");

  const cleared = await post({ contextTokens: null });
  assert.equal(cleared.status, 200); assert.equal((await cleared.json()).connection.contextTokens, null);
  assert.match(config(file), /^LLM_LOCAL_LLAMA_CONTEXT_TOKENS=$/m, "empty follows Agent > Context window");
  assert.match(config(file), /^LLAMA_MAX_CTX=$/m, "and clears the copy, so an older version follows the Agent setting too");
  assert.deepEqual(mirrorLog().at(-1), { previous: 131072, window: null });
});

test("the window is validated like Save settings, and refused while an agent runs", async () => {
  const file = setup();
  ensureLocalModelConnection("http://127.0.0.1:18080/v1");
  const before = config(file);
  for (const body of [{ contextTokens: 8192 }, { contextTokens: 2048 }, { contextTokens: "131072" }, { contextTokens: 131072.5 }, {}, "not json"]) {
    const response = await post(body);
    assert.equal(response.status, 400, JSON.stringify(body));
  }
  assert.match((await (await post({ contextTokens: 8192 })).json()).error, /needs at least [\d,]+ tokens for the agent's tools/);
  assert.equal((await post({ contextTokens: 65536 }, { origin: "https://elsewhere.example" })).status, 403);
  const conversation = createConversation("Busy");
  insertRun({ id: "running-window", conversation_id: conversation.id, workspace: temp.path, endpoint: "test", model: "test-model", status: "running", started: Date.now() });
  const busy = await post({ contextTokens: 65536 });
  assert.equal(busy.status, 409); assert.match((await busy.json()).error, /running chats/);
  assert.equal(config(file), before, "nothing is written by a refused change");
});

test("before any model was loaded, saving the window creates the local connection Load would create", async () => {
  const file = setup();
  // Local models reads whether that connection exists, and says the first change adds it.
  const before = await (await readWindow()).json();
  assert.equal(before.connection, false); assert.equal(before.window.setting, null);
  const response = await post({ contextTokens: 65536 });
  assert.equal(response.status, 200);
  const { connection } = await response.json();
  assert.equal(connection.label, "Local · llama.cpp"); assert.equal(connection.baseUrl, "http://127.0.0.1:18080/v1"); assert.equal(connection.contextTokens, 65536);
  assert.match(config(file), /^LLM_LOCAL_LLAMA_CONTEXT_TOKENS=65536$/m);
  const after = await (await readWindow()).json();
  assert.equal(after.connection, true); assert.equal(after.window.setting, 65536);
});

test("a first window change with Connections full says so, not that a model is loaded", async () => {
  const file = setup();
  const ids = Array.from({ length: 16 }, (_, index) => `full${index}`);
  process.env.LLM_ENDPOINTS = ids.join(",");
  for (const id of ids) process.env[`LLM_${id.toUpperCase()}_URL`] = `https://cloud${id}.example/v1`;
  const response = await post({ contextTokens: 65536 });
  assert.equal(response.status, 409);
  const { error } = await response.json();
  assert.match(error, /Connections already has 16 entries/); assert.doesNotMatch(error, /model is loaded/);
  assert.equal((await (await readWindow()).json()).connection, false, "nothing was added");
  assert.throws(() => config(file), "nothing was written");
});
