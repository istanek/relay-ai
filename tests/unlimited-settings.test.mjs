import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { closeDb, createConversation, db, finishRun, getRun, getSetting } from "../lib/storage/db.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { reserveTaskRound, taskContext } from "../lib/team/taskCoordinator.ts";
import { POST } from "../app/api/agent-settings/route.ts";
import { withSettingsRevision } from "./settings-request.mjs";
import { tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, entries = [], workspaces = [];
afterEach(() => {
  for (const entry of entries.splice(0).reverse()) {
    if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped");
    entry.dispose();
  }
  closeDb();
  for (const temp of workspaces.splice(0)) temp.cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

function setup() {
  const temp = tempWorkspace(); workspaces.push(temp);
  useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "unlimited.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, SPARK_MCP_SERVERS: "" });
  delete process.env.SPARK_TASK_MAX_ROUNDS;
  saveHarnessSettings({ ...harnessSettings(), maxTaskRequests: 80, maxRounds: 0, maxRunSeconds: 900,
    contextTokens: 100000, maxOutputTokens: 2048, typeSafeEnabled: false });
  return temp.path;
}
function start(workspace, options = {}) {
  const entry = beginRun(createConversation("Isolated budget fixture").id, workspace, "test", "fixture", options.maxSeconds,
    options.parentRunId ? { parentRunId: options.parentRunId } : {});
  entries.push(entry); return entry;
}
function end(entry, status = "budget_exhausted") { finishRun(entry.run.id, status); entry.dispose(); }
async function save(change) {
  return POST(await withSettingsRevision(new Request("http://localhost/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...harnessSettings(), ...change }) })));
}
function paused(workspace, used = 3, status = "budget_exhausted") {
  const entry = start(workspace);
  for (let index = 0; index < used; index++) reserveTaskRound(entry.run.id);
  end(entry, status); return entry;
}

test("a run may work for two hours unless the user or the environment says otherwise", () => {
  setup(); delete process.env.AGENT_MAX_RUN_SECONDS;
  saveHarnessSettings({ ...harnessSettings(), maxRunSeconds: undefined });
  assert.equal(harnessSettings().maxRunSeconds, 7200);
  process.env.AGENT_MAX_RUN_SECONDS = "600"; assert.equal(harnessSettings().maxRunSeconds, 600);
  // Saved by an earlier version, whose default it was: the user's own value all the same.
  saveHarnessSettings({ ...harnessSettings(), maxRunSeconds: 900 }); assert.equal(harnessSettings().maxRunSeconds, 900);
});

test("zero run time creates no immediate timer and remains unlimited through approval pause/resume", async () => {
  const workspace = setup();
  saveHarnessSettings({ ...harnessSettings(), maxRunSeconds: 0 });
  const entry = start(workspace);
  assert.equal(entry.remainingMs(), Infinity);
  await delay(25);
  assert.equal(entry.controller.signal.aborted, false, "Infinity must not become Node's one-millisecond timer");
  const resume = entry.pauseTimeout();
  await delay(25); assert.equal(entry.remainingMs(), Infinity); assert.equal(entry.controller.signal.aborted, false);
  resume(); resume();
  await delay(25); assert.equal(entry.remainingMs(), Infinity); assert.equal(entry.controller.signal.aborted, false);
});

test("an explicit child timeout still applies when the configured parent time is unlimited", async () => {
  const workspace = setup();
  saveHarnessSettings({ ...harnessSettings(), maxRunSeconds: 0 });
  const parent = start(workspace), child = start(workspace, { parentRunId: parent.run.id, maxSeconds: 0.03 });
  assert.ok(Number.isFinite(child.remainingMs()));
  await delay(80);
  assert.equal(child.controller.signal.aborted, true);
  assert.equal(child.controller.signal.reason.name, "TimeoutError");
  assert.equal(parent.controller.signal.aborted, false);
  assert.equal(parent.remainingMs(), Infinity);
});

test("settings API accepts unlimited zero but rejects fractional, negative, and tiny positive time limits", async () => {
  setup();
  const response = await save({ maxTaskRequests: 0, maxRunSeconds: 0, maxRounds: 0 });
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(harnessSettings().maxTaskRequests, 0); assert.equal(harnessSettings().maxRunSeconds, 0);
  const before = getSetting("harness.settings");
  for (const change of [{ maxTaskRequests: -1 }, { maxTaskRequests: 0.5 }, { maxTaskRequests: "0" },
    { maxRunSeconds: -1 }, { maxRunSeconds: 1 }, { maxRunSeconds: 9 }, { maxRunSeconds: 0.5 }, { maxRunSeconds: "0" },
    { applyTaskLimitToExisting: "true" }]) {
    const rejected = await save(change);
    assert.equal(rejected.status, 400, JSON.stringify(change));
    assert.equal(getSetting("harness.settings"), before, "Invalid settings cannot partially persist");
  }
});

test("zero settings only seed new roots unless applying to unfinished tasks was explicitly selected", async () => {
  const workspace = setup(), existing = paused(workspace), before = taskContext(existing.run.id);
  assert.equal((await save({ maxTaskRequests: 0 })).status, 200);
  assert.deepEqual(taskContext(existing.run.id), before);
  const fresh = start(workspace), created = taskContext(fresh.run.id);
  assert.equal(created.roundLimit, 0); assert.equal(created.roundsRemaining, null);
  reserveTaskRound(fresh.run.id);
  assert.equal(taskContext(fresh.run.id).roundsUsed, 1);
  assert.equal(taskContext(fresh.run.id).roundsRemaining, null);
});

test("applying unlimited to unfinished tasks preserves consumed requests, attempt identity and terminal outcomes", async () => {
  const workspace = setup(), pending = paused(workspace), completed = paused(workspace, 2, "completed"), stopped = paused(workspace, 1, "stopped");
  const originalPending = taskContext(pending.run.id), originalCompleted = taskContext(completed.run.id), originalStopped = taskContext(stopped.run.id);
  const attemptsBefore = db().prepare("SELECT * FROM task_attempts ORDER BY run_id").all();
  const response = await save({ maxTaskRequests: 0, applyTaskLimitToExisting: true });
  assert.equal(response.status, 200, await response.clone().text());
  const updated = taskContext(pending.run.id);
  assert.equal(updated.roundLimit, 0); assert.equal(updated.roundsRemaining, null);
  assert.equal(updated.roundsUsed, 3); assert.equal(updated.taskId, originalPending.taskId);
  assert.equal(updated.state, originalPending.state); assert.equal(updated.attemptState, originalPending.attemptState);
  assert.deepEqual(taskContext(completed.run.id), originalCompleted);
  assert.deepEqual(taskContext(stopped.run.id), originalStopped);
  assert.deepEqual(db().prepare("SELECT * FROM task_attempts ORDER BY run_id").all(), attemptsBefore);
});

test("a running task prevents both the settings change and rewriting an older task limit", async () => {
  const workspace = setup(), pending = paused(workspace), active = start(workspace);
  const before = getSetting("harness.settings"), pendingBefore = taskContext(pending.run.id), activeBefore = taskContext(active.run.id);
  const response = await save({ maxTaskRequests: 0, maxRunSeconds: 0, applyTaskLimitToExisting: true });
  assert.equal(response.status, 409);
  assert.equal(getSetting("harness.settings"), before);
  assert.deepEqual(taskContext(pending.run.id), pendingBefore); assert.deepEqual(taskContext(active.run.id), activeBefore);
});

test("failure rewriting an unfinished task rolls settings and every task mutation back together", async () => {
  const workspace = setup(), pending = paused(workspace);
  const before = getSetting("harness.settings"), taskBefore = taskContext(pending.run.id);
  const tasksBefore = db().prepare("SELECT * FROM agent_tasks ORDER BY id").all();
  const eventsBefore = db().prepare("SELECT * FROM task_events ORDER BY rowid").all();
  db().exec("CREATE TRIGGER reject_test_budget_change BEFORE UPDATE ON agent_tasks BEGIN SELECT RAISE(ABORT, 'fixture rejects task budget rewrite'); END");
  const response = await save({ maxTaskRequests: 0, maxRunSeconds: 0, applyTaskLimitToExisting: true });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /fixture rejects task budget rewrite/);
  assert.equal(getSetting("harness.settings"), before);
  assert.deepEqual(taskContext(pending.run.id), taskBefore);
  assert.deepEqual(db().prepare("SELECT * FROM agent_tasks ORDER BY id").all(), tasksBefore);
  assert.deepEqual(db().prepare("SELECT * FROM task_events ORDER BY rowid").all(), eventsBefore);
});
