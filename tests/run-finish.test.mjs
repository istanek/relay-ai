// What happens between the loop's outcome and the committed run status.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, db, getRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

// Audit 2026-11-11: the run's time limit stayed armed after the loop had returned. A title generated on a slow local
// model, or the cleanup, then turned a finished run into "Run reached its time limit".
test("the time limit ends the agent's work, not the bookkeeping after its outcome", async () => {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider((_body, response) => reply(response, { content: "The answer." })); cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  const conversation = createConversation("Finish"), LIMIT_SECONDS = 4;
  const entry = beginRun(conversation.id, temp.path, "test", "test-model", LIMIT_SECONDS);
  addMessage(conversation.id, "user", "What is the answer?", { runId: entry.run.id });
  let finishedAt = 0;
  const result = await executeRun(entry, () => {}, { beforeFinish: async () => {
    // Longer than whatever the limit has left, as a title on a busy local model can be.
    await new Promise(resolve => setTimeout(resolve, entry.remainingMs() + 400));
    finishedAt = Date.now();
  } });
  assert.ok(finishedAt > 0);
  assert.equal(result.run.status, "completed", result.run.error);
  assert.equal(entry.controller.signal.aborted, false, "the limit no longer fires after the loop has returned");
});

// Audit 2026-11-11: an exception between the cleanup and the committed status left the run "running" for good.
test("a failure while confirming the result still ends the run, as needing review", async () => {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider((_body, response) => reply(response, { content: "The answer." })); cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  const conversation = createConversation("Finish with unreadable state");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", "What is the answer?", { runId: entry.run.id });
  const result = await executeRun(entry, () => {}, { beforeFinish: async () => {
    db().prepare(`INSERT INTO agent_state (conversation_id, plan) VALUES (?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET plan = excluded.plan`).run(conversation.id, "{not json");
  } });
  assert.equal(result.run.status, "needs_review");
  assert.match(result.run.error, /Finishing this run failed before its result could be confirmed/);
  assert.equal(getRun(entry.run.id).status, "needs_review", "the stored run is not left running");
});
