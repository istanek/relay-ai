// A guard of the run loop that acts is counted with its run (guardFired in lib/storage/db.ts): the count the experience
// book reads. Names and numbers only, gone with the run, and never a reason for a run to fail.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, db, deleteConversation, finishRun, guardFired, runGuards } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { runChat } from "../lib/agent/llm.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const done of cleanups.splice(0).reverse()) await done();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup(extra = {}) {
  const temp = tempWorkspace();
  useProvider("http://127.0.0.1:9/v1", { SPARK_CHAT_DB: join(temp.path, "history.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), ...extra });
  cleanups.push(() => { closeDb(); temp.cleanup(); });
  return temp;
}
function run(temp) {
  const conversation = createConversation("chat", "spark"), entry = beginRun(conversation.id, temp.path, "test", "model-a");
  cleanups.push(() => entry.dispose());
  return { conversation, runId: entry.run.id };
}

test("a guard that acts is counted with its run, by guard and by the case of it", () => {
  const temp = setup(), { runId } = run(temp);
  guardFired(runId, "output-recovery", { kind: "reasoning", maxTokens: 4096 }, "info", "reasoning");
  guardFired(runId, "output-recovery", { kind: "reasoning", maxTokens: 4096 }, "info", "reasoning");
  guardFired(runId, "output-recovery", { kind: "reasoning", thinkingLimit: 1024 }, "info", "thinking-limit");
  guardFired(runId, "stagnation", { rounds: 9, toolCalls: 4 }, "warn");
  assert.deepEqual(runGuards(runId).map(row => ({ ...row })), [
    { guard: "output-recovery", variant: "reasoning", hits: 2 },
    { guard: "output-recovery", variant: "thinking-limit", hits: 1 },
    { guard: "stagnation", variant: "", hits: 1 },
  ]);
});

test("the count holds nothing of the guard's facts, and the log line is the one written before", () => {
  const logs = tempWorkspace();
  cleanups.push(() => logs.cleanup());
  const temp = setup({ SPARK_LOG_DIR: logs.path }), { runId } = run(temp);
  guardFired(runId, "handoff-repair", { bot: "PRIVATE-bot" });
  const columns = db().prepare("PRAGMA table_info(run_guards)").all().map(column => column.name);
  assert.deepEqual(columns, ["run_id", "guard", "variant", "hits"]);
  assert.doesNotMatch(JSON.stringify(db().prepare("SELECT * FROM run_guards").all()), /PRIVATE/);
  const line = readFileSync(join(logs.path, "spark-chat.log"), "utf8").split("\n").map(text => text && JSON.parse(text)).find(entry => entry.event === "run.guard");
  assert.deepEqual(Object.keys(line), ["ts", "level", "event", "pid", "runId", "guard", "bot"]);
  assert.equal(line.level, "info");
});

test("a guard without a run, or of a run that is gone, is logged and ends nothing", () => {
  const temp = setup(), { conversation, runId } = run(temp);
  assert.doesNotThrow(() => guardFired(undefined, "stated-limit", { stated: 1 }, "warn"));
  assert.doesNotThrow(() => guardFired("no-such-run", "stagnation"));
  assert.equal(db().prepare("SELECT count(*) AS n FROM run_guards").get().n, 0);
  guardFired(runId, "context-retry");
  finishRun(runId, "completed");
  deleteConversation(conversation.id);
  assert.equal(db().prepare("SELECT count(*) AS n FROM run_guards").get().n, 0, "the counts go with the run");
});

test("a run whose response was cut off in its thinking keeps that the recovery acted", async () => {
  const temp = tempWorkspace();
  let count = 0;
  const provider = await fakeProvider((body, response) => ++count === 1
    ? reply(response, { thinking: "Planning at length without an answer.", finish: "length" })
    : reply(response, { content: "Done." }));
  cleanups.push(() => { closeDb(); temp.cleanup(); }, () => provider.close());
  useProvider(provider.url, { LLM_ENABLE_THINKING: "true", AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  const conversation = createConversation("chat"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => entry.dispose());
  addMessage(conversation.id, "user", "Say that you are done.", { runId: entry.run.id });
  const result = await runChat(conversation.id, () => {}, { runId: entry.run.id, endpoint: "test", model: "test-model", workspace: temp.path });
  assert.equal(result.status, "completed");
  assert.deepEqual(runGuards(entry.run.id).map(row => ({ ...row })), [{ guard: "output-recovery", variant: "reasoning", hits: 1 }]);
});
