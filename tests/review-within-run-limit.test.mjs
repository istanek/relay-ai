// A final review that is still waited for when its run's time limit comes (independent review of 2026-12-20,
// finding jev-review-outlives-run-limit). The answer is written, and the run's clock stops only when the loop returns:
// the limit stopped the review, and the run ended budget_exhausted with its answer written and no learning. The model
// and Jev are stand-ins on 127.0.0.1.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, jevAnswers, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, getJudgment, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { cancelRunLearning, settleRunLearning } from "../lib/memory/runLearning.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  cancelRunLearning(); await settleRunLearning();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

test("a run whose answer is written completes when Jev's review does not come before its time limit: the review is unavailable", async () => {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider((_body, response) => reply(response, { content: "The notes say that the launch is on Friday." }));
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  // Jev answers what is asked before the work, and reads and reads at the review of the answer.
  const jev = await fakeProvider((body, response) => {
    if (!body.questions?.addresses_request) response.end(JSON.stringify(jevAnswers(body, {}, "jev-test")));
  });
  cleanups.push(() => jev.close());
  Object.assign(process.env, { SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: jev.url });
  const conversation = createConversation("Review at the limit", "spark");
  // Six seconds for the whole run. TypeSafe's own limit for a review is thirty.
  const entry = beginRun(conversation.id, temp.path, "test", "test-model", 6);
  addMessage(conversation.id, "user", "What do the notes say about the launch?", { runId: entry.run.id });
  const { run } = await executeRun(entry);
  // That the run completed is the whole point: at its limit it would be budget_exhausted. How long this machine took
  // is not asserted, and neither is which of the two happened: a review given up three seconds before the limit, or,
  // on a machine so busy that the answer came inside those three seconds, a review that was not asked.
  assert.equal(run.status, "completed", run.error);
  const review = JSON.parse(getJudgment(run.id).response);
  assert.equal(review.status, "unavailable");
  assert.match(review.detail, /^TypeSafe review (?:timed out after [\d.]+ seconds|was not asked: the run had no time left)/);
  const row = listMessages(conversation.id).find(message => message.name === "review_answer");
  assert.notEqual(row.state, "stopped", "the review's row is a review that did not run, not one the limit stopped");
});
