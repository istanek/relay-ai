import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { fakeProvider, jevAnswers, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages, saveContract } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

const BLOCK = "EVIDENCE-DRIVEN REVIEW RECOVERY";
const times = (text, part) => text.split(part).length - 1;
const criterion = "The complete answer reports the release code ORION-42 from reference.txt.";

// The owner's bot reported on 2026-12-17 that the recovery block reached it twice. The withdrawn answer's row got the
// instruction when the review came back, and the next request's note told it again: one row, the same text twice.
test("a review recovery tells the model its instruction once", { timeout: 60000 }, async () => {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const values = { criterion_1: "unmet" };
  let answers = 0;
  const provider = await fakeProvider((body, response) => {
    if (body.questions) return void response.end(JSON.stringify(jevAnswers(body, values)));
    const read = body.messages.some(message => message.role === "tool");
    if (!read) return reply(response, { calls: [{ name: "read_file", args: { path: "reference.txt" } }] });
    if (++answers === 1) return reply(response, { content: "The release code is ORION-99." });
    values.criterion_1 = "met";
    return reply(response, { content: "The release code in reference.txt is ORION-42." });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", LLM_CONTEXT_TOKENS: "65536" });
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "recovery-note-secret", TYPESAFE_BASE_URL: provider.url });
  const conversation = createConversation("Recovery note", "spark"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); });
  addMessage(conversation.id, "user", "Read reference.txt and report its release code.", { runId: entry.run.id });
  saveContract(conversation.id, { objective: "Report the recorded release code", scope: [], constraints: [], acceptance: [criterion], decisions: [], risks: [],
    proposedBy: "agent", runId: entry.run.id, checks: [{ kind: "file_contains", target: "reference.txt", expected: "ORION-42", description: "Reference records the code" }] });
  writeFileSync(join(temp.path, "reference.txt"), "Release code: ORION-42.\n");

  const result = await executeRun(entry, () => {});
  assert.equal(result.run.status, "completed", result.run.error);
  assert.equal(answers, 2, "The withdrawn answer and its replacement");
  const told = provider.requests.filter(body => !body.questions && JSON.stringify(body.messages ?? []).includes(BLOCK));
  assert.equal(told.length >= 1, true, "The request after the review carries the instruction");
  for (const body of told) assert.equal(times(JSON.stringify(body.messages), BLOCK), 1, "The model reads the recovery instruction once in a request");
  const stored = listMessages(conversation.id).map(row => row.runtime_note ?? "").join("\n");
  assert.equal(times(stored, BLOCK), 1, "And the conversation keeps it once");
});
