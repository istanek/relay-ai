import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, db, finishRun, getConversation, getRun, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { operationsForRun, runToolOperation } from "../lib/tools/toolOperations.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { NO_ACCEPTANCE_CHECKS, ActionNotStarted } from "../lib/tools/failures.ts";
import { DELETE } from "../app/api/conversations/[id]/route.ts";
import { POST as release } from "../app/api/runs/[id]/release/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, entries = [];
let workspace;
afterEach(() => {
  for (const entry of entries.splice(0)) entry.dispose();
  closeDb(); workspace?.cleanup(); workspace = null;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  workspace = tempWorkspace(); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_CHAT_DB: join(workspace.path, "delete-fixture.db"), AGENT_WORKSPACE: workspace.path,
    SPARK_AGENT_HOME: join(workspace.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(workspace.path, "config.env") });
}
function entry(conversation) {
  const result = beginRun(conversation.id, workspace.path, "test", "test-model"); entries.push(result); return result;
}
function stop(run) { finishRun(run.run.id, "stopped"); run.dispose(); }
const context = id => ({ params: Promise.resolve({ id }) });
const remove = id => DELETE(new Request(`http://localhost/api/conversations/${id}`, { method: "DELETE" }), context(id));
const acknowledge = id => release(new Request(`http://localhost/api/runs/${id}/release`, { method: "POST" }), context(id));
async function interruptedImage(conversation, run) {
  let dispatched = 0;
  await assert.rejects(runToolOperation("generate_image", { prompt: "PRIVATE_SYNTHETIC_PROMPT" }, run.run.id, workspace.path, async () => {
    dispatched++; throw new DOMException("SYNTHETIC_PRIVATE_ABORT_DETAIL", "AbortError");
  }), { name: "AbortError" });
  assert.equal(dispatched, 1);
  db().prepare('UPDATE tool_operations SET lifecycle_version=0 WHERE run_id=?').run(run.run.id); // Recreate the pre-settlement-contract image record.
  addMessage(conversation.id, "tool", JSON.stringify({ error: "SYNTHETIC_PRIVATE_ABORT_DETAIL" }), {
    name: "generate_image", runId: run.run.id, state: "stopped", detail: "SYNTHETIC_PRIVATE_ABORT_DETAIL" });
  stop(run); return operationsForRun(run.run.id)[0];
}

async function legacyVerification(conversation, { running = false, ambiguous = false } = {}) {
  const run = entry(conversation);
  await assert.rejects(executeTool("verify_task", {}, { conversationId: conversation.id, runId: run.run.id, workspace: workspace.path,
    signal: run.controller.signal }), error => error instanceof ActionNotStarted && error.message === NO_ACCEPTANCE_CHECKS);
  const operation = operationsForRun(run.run.id)[0];
  // Reproduce the old app's classification of this real, pre-dispatch refusal.
  db().prepare("UPDATE tool_operations SET state='outcome_unknown',dispatch_state='',local_settled=0,lifecycle_version=0 WHERE id=?").run(operation.id);
  // The old version also retained its whole-run writer. New completed
  // operations release it, so reconstruct both parts of the legacy state.
  db().prepare("INSERT OR REPLACE INTO workspace_write_owners(scope,run_id,acquired) SELECT scope,run_id,started FROM tool_operations WHERE id=?").run(operation.id);
  addMessage(conversation.id, "tool", JSON.stringify({ error: NO_ACCEPTANCE_CHECKS, cancelled: false }), {
    runId: run.run.id, name: "verify_task", state: "error", detail: NO_ACCEPTANCE_CHECKS });
  if (ambiguous) addMessage(conversation.id, "tool", JSON.stringify({ error: "A separate verification was interrupted" }), {
    runId: run.run.id, name: "verify_task", state: "error", detail: "A separate verification was interrupted" });
  if (!running) stop(run);
  return { run, operation };
}

test("DELETE alone recovers the exact old refusal and removes the last Spark chat after reopening real SQLite", async () => {
  setup();
  const conversation = createConversation("The only Spark chat", "spark"), other = createConversation("Keep other bot history", "coder");
  addMessage(other.id, "user", "Unrelated history survives.");
  const { run, operation } = await legacyVerification(conversation);
  closeDb();
  assert.equal(operationsForRun(run.run.id)[0].state, "outcome_unknown");
  const response = await remove(conversation.id); assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).deletedConversationIds, [conversation.id]);
  assert.equal(getConversation(conversation.id), null); assert.equal(getRun(run.run.id), null);
  assert.equal(db().prepare("SELECT 1 FROM tool_operations WHERE id=?").get(operation.id), undefined);
  assert.equal(db().prepare("SELECT 1 FROM workspace_write_owners WHERE run_id=?").get(run.run.id), undefined);
  assert.equal(listMessages(conversation.id).length, 0);
  assert.equal(listMessages(other.id)[0].content, "Unrelated history survives.");
  assert.deepEqual(db().prepare("PRAGMA foreign_key_check").all(), []);
});

for (const variant of ["running", "ambiguous"]) test(`DELETE cannot auto-repair ${variant} legacy evidence`, async () => {
  setup(); const conversation = createConversation("Protected Spark chat", "spark");
  const { run, operation } = await legacyVerification(conversation, { running: variant === "running", ambiguous: variant === "ambiguous" });
  const before = listMessages(conversation.id);
  const response = await remove(conversation.id); assert.equal(response.status, 409);
  const result = await response.json();
  if (variant === "ambiguous") { assert.equal(result.code, "unresolved_operations"); assert.equal(result.operations[0].id, operation.id); }
  else assert.match(result.error, /Stop the running agent/);
  assert.ok(getConversation(conversation.id)); assert.deepEqual(listMessages(conversation.id), before);
  assert.equal(operationsForRun(run.run.id)[0].state, "outcome_unknown");
});

test("unknown image outcome blocks deletion until explicit review, without pretending generation succeeded", async () => {
  setup();
  const conversation = createConversation("Interrupted illustration", "coder"), unrelated = createConversation("Keep this chat");
  addMessage(unrelated.id, "user", "Keep this independent history.");
  const run = entry(conversation), operation = await interruptedImage(conversation, run);
  assert.equal(operation.state, "outcome_unknown");
  const response = await remove(conversation.id); assert.equal(response.status, 409);
  const blocked = await response.json(); assert.equal(blocked.code, "unresolved_operations");
  assert.deepEqual(blocked.operations, [{ id: operation.id, runId: run.run.id, conversationId: conversation.id,
    tool: "generate_image", state: "outcome_unknown", started: operation.started, ended: operation.ended }]);
  assert.doesNotMatch(JSON.stringify(blocked), /PRIVATE|input_hash|prompt|detail/);
  assert.ok(getConversation(conversation.id)); assert.equal(listMessages(conversation.id).length, 1);
  assert.equal(operationsForRun(run.run.id)[0].state, "outcome_unknown", "Viewing a deletion warning cannot release the guard.");

  const reviewed = await acknowledge(run.run.id); assert.equal(reviewed.status, 200); assert.equal((await reviewed.json()).released, 1);
  const after = operationsForRun(run.run.id)[0]; assert.equal(after.state, "reviewed"); assert.notEqual(after.state, "completed");
  assert.match(after.detail, /outcome was (?:never|not) confirmed/i); assert.equal(getRun(run.run.id).status, "stopped");
  assert.equal((await (await acknowledge(run.run.id)).json()).released, 0, "Repeating acknowledgement changes no further rows.");
  const deleted = await remove(conversation.id); assert.equal(deleted.status, 200);
  assert.deepEqual((await deleted.json()).deletedConversationIds, [conversation.id]); assert.equal(getConversation(conversation.id), null);
  assert.ok(getConversation(unrelated.id)); assert.equal(listMessages(unrelated.id)[0].content, "Keep this independent history.");
});

test("parent deletion identifies the exact blocked child and preserves an unrelated chat", async () => {
  setup();
  const parent = createConversation("Parent illustration"), child = createConversation("Worker illustration", "coder");
  const unrelated = createConversation("Unrelated illustration", "coder"); addMessage(unrelated.id, "user", "Keep me.");
  const parentRun = entry(parent), childRun = entry(child);
  db().prepare("INSERT INTO delegated_runs VALUES (?,?,?)").run(childRun.run.id, parentRun.run.id, "Image fixture");
  const operation = await interruptedImage(child, childRun); stop(parentRun);
  const response = await remove(parent.id); assert.equal(response.status, 409);
  const blocked = await response.json(); assert.equal(blocked.code, "unresolved_operations"); assert.equal(blocked.operations.length, 1);
  assert.deepEqual([blocked.operations[0].id, blocked.operations[0].conversationId, blocked.operations[0].runId], [operation.id, child.id, childRun.run.id]);
  assert.ok(getConversation(parent.id)); assert.ok(getConversation(child.id));
  assert.equal((await acknowledge(childRun.run.id)).status, 200);
  assert.equal(operationsForRun(childRun.run.id)[0].state, "reviewed");
  const deleted = await remove(parent.id); assert.equal(deleted.status, 200);
  assert.deepEqual(new Set((await deleted.json()).deletedConversationIds), new Set([parent.id, child.id]));
  assert.equal(getConversation(parent.id), null); assert.equal(getConversation(child.id), null);
  assert.ok(getConversation(unrelated.id)); assert.equal(listMessages(unrelated.id)[0].content, "Keep me.");
});

test("a stale release control cannot unlock an executing tool in a running task", async () => {
  setup(); const conversation = createConversation("Still generating", "coder"), run = entry(conversation);
  let entered, complete;
  const started = new Promise(resolve => { entered = resolve; }), held = new Promise(resolve => { complete = resolve; });
  const operation = runToolOperation("generate_image", { prompt: "Held local fixture" }, run.run.id, workspace.path, async () => {
    entered(); await held; return { result: { fixture: true } };
  });
  try {
    await started; assert.equal(operationsForRun(run.run.id)[0].state, "executing");
    const response = await acknowledge(run.run.id); assert.equal(response.status, 409);
    assert.equal(operationsForRun(run.run.id)[0].state, "executing"); assert.equal(getRun(run.run.id).status, "running");
    assert.equal((await remove(conversation.id)).status, 409); assert.ok(getConversation(conversation.id));
    finishRun(run.run.id, "stopped");
    assert.equal((await acknowledge(run.run.id)).status, 409, "A terminal database row does not prove the still-active local callback has finished.");
    assert.equal(operationsForRun(run.run.id)[0].state, "executing");
  } finally { complete(); await operation; stop(run); }
});
