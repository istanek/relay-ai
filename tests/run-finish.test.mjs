// What happens between the loop's outcome and the committed run status.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation } from "../lib/db.ts";
import { beginRun } from "../lib/runs.ts";
import { executeRun } from "../lib/execution.ts";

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
