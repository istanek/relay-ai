import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { closeDb, createConversation, finishRun, setSetting } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { savedModelChoice, saveModelChoice } from "../lib/models/modelChoice.ts";
import { POST } from "../app/api/model-choice/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }; let temp;
afterEach(() => {
  closeDb(); temp?.cleanup(); temp = undefined;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  temp = tempWorkspace(); useProvider("http://127.0.0.1:1/v1", { SPARK_CHAT_DB: join(temp.path, "test.db") });
}
test("the selected model survives database reopen, independent of port and endpoint availability", () => {
  setup(); assert.equal(savedModelChoice(), null);
  const choice = { endpoint: "unavailable-endpoint", model: "vendor/chosen-model:latest" };
  saveModelChoice({ ...choice, apiKey: "not-a-preference" }); closeDb();
  assert.deepEqual(savedModelChoice(), choice);
  assert.throws(() => saveModelChoice({ endpoint: "", model: "wrong" }), /valid/);
  assert.throws(() => saveModelChoice({ endpoint: "test", model: "x".repeat(1025) }), /valid/);
  assert.deepEqual(savedModelChoice(), choice);
});
test("existing installations restore the model from the last run until explicitly changed", () => {
  setup();
  const conversation = createConversation("Existing session");
  const active = beginRun(conversation.id, temp.path, "test", "last-used-model");
  finishRun(active.run.id, "completed"); active.dispose();
  assert.deepEqual(savedModelChoice(), { endpoint: "test", model: "last-used-model" });
  setSetting("ui.model-choice", "bad JSON"); assert.equal(savedModelChoice().model, "last-used-model");
  saveModelChoice({ endpoint: "second", model: "new-selection" }); assert.equal(savedModelChoice().model, "new-selection");
});
test("model preference saves require same-origin JSON and preserve the previous choice on invalid requests", async () => {
  setup(); const selected = { endpoint: "test", model: "second-model" };
  const request = (body, origin = "http://127.0.0.1:54321") => new Request("http://localhost:54321/api/model-choice", {
    method: "POST", headers: { origin, host: "127.0.0.1:54321", "content-type": "application/json" }, body: JSON.stringify(body)
  });
  assert.equal((await POST(request(selected))).status, 200);
  assert.equal((await POST(request({ model: "bad" }))).status, 400);
  assert.equal((await POST(request({ endpoint: "other", model: "other" }, "https://foreign.example"))).status, 403);
  assert.deepEqual(savedModelChoice(), selected);
});
