import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { closeDb, createConversation, db, finishRun, insertRun } from "../lib/storage/db.ts";
import { WORTH_SAYING_TOKENS, promptCost, typicalPrefillTps } from "../lib/prompt/promptCost.ts";
import { promptCostLine, roundStatus } from "../lib/client/chatView.ts";
import { attachmentCostNote } from "../lib/prompt/extract.ts";
import { forgetBuild, rememberBuild, seenBuild } from "../lib/models/reasoning.ts";
import { tempWorkspace } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  return createConversation("Prompt cost");
}

/** A finished run with a measured prompt-reading rate, as lib/agent/runTelemetry.ts records it. */
let seq = 0;
function measured(conversation, model, endpoint, prefillTps) {
  const id = `run-${++seq}`;
  insertRun({ id, conversation_id: conversation.id, status: "running", workspace: "w", endpoint, model, started: 1_700_000_000_000 + seq });
  finishRun(id, "completed", "", { model, endpoint, speed: prefillTps === null ? {} : { prefillTps } });
  return id;
}

test("the wait comes from this model's own measured runs, not from an average of everything", () => {
  // A user watched "Thinking" for six minutes while a 126,000-token attachment was read. The app had the size
  // before it sent anything and the speed in its own telemetry, and said neither.
  const conversation = setup();
  for (const tps of [600, 200, 400]) measured(conversation, "local-27b", "Local (llama.cpp)", tps);
  measured(conversation, "other-model", "Local (llama.cpp)", 5000);
  measured(conversation, "local-27b", "Cloud", 9000);
  assert.equal(typicalPrefillTps("local-27b", "Local (llama.cpp)"), 400, "the median of this model's own runs");
  assert.equal(typicalPrefillTps("never-run", "Local (llama.cpp)"), null);
});

test("an ordinary request says nothing; a large one says its size and the wait", () => {
  const conversation = setup();
  measured(conversation, "local-27b", "Local (llama.cpp)", 200);
  assert.equal(promptCost(5000, "local-27b", "Local (llama.cpp)"), null, "most requests are ordinary and a line about each would be noise");
  assert.equal(promptCost(WORTH_SAYING_TOKENS - 1, "local-27b", "Local (llama.cpp)"), null);

  const big = promptCost(126_535, "local-27b", "Local (llama.cpp)");
  assert.equal(big.tokens, 126_535);
  assert.equal(big.seconds, Math.round(126_535 / 200));
  assert.match(promptCostLine(big), /^Reading the prompt · 127k tokens · about 11 min/);
});

test("a connection that reports no prompt split says the size and claims no time", () => {
  // Only llama.cpp and Ollama report the prompt/eval split; on a cloud connection the wait is unknown, and
  // inventing one would be worse than saying nothing.
  const conversation = setup();
  measured(conversation, "cloud-model", "Cloud", null);
  const cost = promptCost(126_535, "cloud-model", "Cloud");
  assert.equal(cost.seconds, null);
  assert.equal(promptCostLine(cost), "Reading the prompt · 127k tokens");
});

test("a short wait is said in seconds, and a damaged stats cell is not a measurement", () => {
  const conversation = setup();
  measured(conversation, "fast", "Local (llama.cpp)", 2000);
  const id = `run-damaged-${++seq}`;
  insertRun({ id, conversation_id: conversation.id, status: "running", workspace: "w", endpoint: "Local (llama.cpp)", model: "fast", started: 1_700_000_100_000 });
  db().prepare("UPDATE runs SET status='completed', stats='{not json' WHERE id=?").run(id);
  assert.equal(typicalPrefillTps("fast", "Local (llama.cpp)"), 2000);
  assert.match(promptCostLine(promptCost(60_000, "fast", "Local (llama.cpp)")), /about 30 s at this model's measured speed/);
});

test("a costly attachment says so on its own chip, before the message is sent", () => {
  // The cost is not a one-off: lib/prompt/assembly.ts re-inlines an attachment in full into every request of the
  // conversation, and the packing that excerpts a large tool result does not apply to attachments at all.
  assert.equal(attachmentCostNote("a short note"), "", "an ordinary attachment says nothing");
  assert.equal(attachmentCostNote("x".repeat(59_000)), "", "just under the bar is still ordinary");
  const big = attachmentCostNote("x".repeat(353_721));
  assert.match(big, /^about 118k tokens, re-sent with every message in this chat$/);
  // The same bytes/3 rule the activity line uses, so the two figures agree rather than contradicting each other.
  assert.match(attachmentCostNote("x".repeat(3_000_000)), /about 1000k tokens/);
});

test("a restarted local server is not assumed to be the same binary", () => {
  // Observed during an engine update: /props said b11461 while the app's own log still said b10360, because the
  // build is remembered per endpoint URL and the local server keeps its URL across a restart. It is not only a
  // wrong log line - knownBudget() decides from it whether the server takes a per-request thinking budget.
  const url = "http://127.0.0.1:8080/v1";
  rememberBuild(url, "b10360-48d22e295");
  assert.equal(seenBuild(url), "b10360-48d22e295");
  forgetBuild(url);
  assert.equal(seenBuild(url), undefined, "unknown again, so the next answer from the server decides");
  // Forgetting one server says nothing about another.
  rememberBuild("http://127.0.0.1:9999/v1", "b11461-5ad1c5da0");
  forgetBuild(url);
  assert.equal(seenBuild("http://127.0.0.1:9999/v1"), "b11461-5ad1c5da0");
});

test("the working round says how long reading a large prompt takes until it says or thinks something", () => {
  // The line was the activity strip's (app/ActivityBar.tsx); the strip went with the tabbed side panel (7b33bb2) and the
  // line with it, while the server kept computing it. It is the working round's status now.
  const cost = { tokens: 126_535, seconds: 632 }, quiet = { content: "", thinking: "" };
  assert.equal(roundStatus(quiet, cost), "Reading the prompt · 127k tokens · about 11 min at this model's measured speed");
  assert.equal(roundStatus(quiet, null), "Working", "an ordinary prompt");
  assert.equal(roundStatus({ content: "", thinking: "Let me see" }, cost), "Working", "the model is past the prompt");
  assert.equal(roundStatus({ content: "Hello", thinking: "" }, cost), "Working");
});
