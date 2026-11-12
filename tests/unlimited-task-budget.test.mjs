import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { closeDb, createConversation, db, finishRun, getRun } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { migrateTaskSchema } from "../lib/storage/taskSchema.ts";
import { reserveTaskRound, taskContext, taskRecoveryInstruction, taskRequestAllowance } from "../lib/team/taskCoordinator.ts";
import { attemptToolRounds } from "../lib/agent/runBudget.ts";
import { runtimeNote } from "../lib/prompt/runContext.ts";
import { reserveRoutingModelRequest, withRoutingModelBatch } from "../lib/team/routingModelUsage.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn();
  closeDb(); for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
});
function setup() {
  const tmp = tempWorkspace(); cleanups.push(() => { closeDb(); tmp.cleanup(); });
  useProvider("http://127.0.0.1:1/v1", { SPARK_CHAT_DB: join(tmp.path, "unlimited.db"), SPARK_TASK_MAX_ROUNDS: "0", LLM_MAX_ROUNDS: "0" });
  Object.assign(process.env, { AGENT_WORKSPACE: tmp.path, SPARK_AGENT_HOME: join(tmp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(tmp.path, "config.env") });
  return tmp;
}
function start(conversation, workspace, options = {}) {
  const entry = beginRun(conversation.id, workspace, "test", "fixture", 60, options);
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return entry;
}

test("unlimited task reservations exceed 1000 across parent and child, persist on reopen, and still obey Stop", () => {
  const tmp = setup(), conversation = createConversation("Unlimited accounting"), parent = start(conversation, tmp.path);
  const child = start(createConversation("Read-only child"), tmp.path, { parentRunId: parent.run.id });
  for (let n = 0; n < 1205; n++) reserveTaskRound(n % 2 ? child.run.id : parent.run.id,
    { reserveClosing: true, request: { purpose: "fixture", endpoint: "no-dispatch", model: "none" } });
  assert.equal(taskContext(parent.run.id).roundsUsed, 1205);
  assert.equal(taskContext(child.run.id).roundsRemaining, null);
  assert.deepEqual(taskRequestAllowance(child.run.id), { remainingRequests: null, usableRequests: null, parentReserve: 0 });
  assert.equal(db().prepare("SELECT count(*) n FROM task_usage").get().n, 1205);
  assert.equal(JSON.parse(JSON.stringify(taskContext(parent.run.id))).roundLimit, 0);
  assert.match(taskRecoveryInstruction(parent.run.id), /no fixed request cap/);
  finishRun(child.run.id, "completed"); child.dispose(); finishRun(parent.run.id, "interrupted"); parent.dispose();
  closeDb();
  const continued = start(conversation, tmp.path, { resume: true });
  assert.equal(taskContext(continued.run.id).roundsUsed, 1205);
  assert.equal(taskContext(continued.run.id).roundLimit, 0); assert.equal(taskContext(continued.run.id).attempt, 2);
  reserveTaskRound(continued.run.id); stopRun(continued.run.id);
  assert.throws(() => reserveTaskRound(continued.run.id), /stopped|cancel|longer|Stop/i);
  assert.equal(taskContext(continued.run.id).roundsUsed, 1206);
});

test("additive unlimited migration preserves legacy task rows, foreign keys, immutable contract and usage", () => {
  const tmp = tempWorkspace(); cleanups.push(() => tmp.cleanup());
  const handle = new DatabaseSync(join(tmp.path, "legacy.db"));
  try {
    handle.exec("PRAGMA foreign_keys=ON; CREATE TABLE conversations(id TEXT PRIMARY KEY); CREATE TABLE runs(id TEXT PRIMARY KEY); CREATE TABLE messages(id TEXT PRIMARY KEY); INSERT INTO conversations VALUES('conversation'); INSERT INTO runs VALUES('run')");
    migrateTaskSchema(handle);
    handle.exec("ALTER TABLE agent_tasks DROP COLUMN request_limit_unlimited");
    handle.exec("INSERT INTO agent_tasks(id,conversation_id,owner_bot_id,round_limit,rounds_used,created,updated) VALUES('task','conversation','spark',160,40,1,1); INSERT INTO task_attempts(run_id,task_id,work_key,attempt_no,state,started) VALUES('run','task','conversation',1,'interrupted',1); INSERT INTO task_contracts VALUES('task',1,'hash','original','run',1); INSERT INTO task_usage VALUES('usage','task','run','fixture','none','none',3,2,'reported','',1)");
    migrateTaskSchema(handle); migrateTaskSchema(handle);
    assert.equal(handle.prepare("SELECT request_limit_unlimited FROM agent_tasks").get().request_limit_unlimited, 0);
    assert.deepEqual({ ...handle.prepare("SELECT round_limit,rounds_used FROM agent_tasks").get() }, { round_limit: 160, rounds_used: 40 });
    assert.equal(handle.prepare("SELECT count(*) n FROM task_attempts").get().n, 1);
    assert.equal(handle.prepare("SELECT payload FROM task_contracts").get().payload, "original");
    assert.equal(handle.prepare("SELECT prompt_tokens FROM task_usage").get().prompt_tokens, 3);
    assert.deepEqual(handle.prepare("PRAGMA foreign_key_check").all(), []);
    assert.throws(() => handle.exec("UPDATE task_contracts SET payload='changed'"), /immutable/);
  } finally { handle.close(); }
});

test("unlimited root does not disable bounded classification, positive attempt caps or worker caps", () => {
  setup();
  assert.equal(attemptToolRounds(0, null), Number.MAX_SAFE_INTEGER);
  assert.equal(attemptToolRounds(20, null), 20); assert.equal(attemptToolRounds(0, null, 8), 8);
  assert.equal(attemptToolRounds(0, 80), 79); assert.equal(attemptToolRounds(0), 20);
  withRoutingModelBatch("fixture", () => {
    reserveRoutingModelRequest({ endpoint: "no-dispatch", model: "none" });
    reserveRoutingModelRequest({ endpoint: "no-dispatch", model: "none" });
    assert.throws(() => reserveRoutingModelRequest({ endpoint: "no-dispatch", model: "none" }), /allowance exhausted/);
  });
  assert.equal(runtimeNote({ remaining: 2, correction: "", handoffReference: "" }, { remaining: null, correction: "", handoffReference: "" }).text, "");
});
