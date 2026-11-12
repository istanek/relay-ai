import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { closeDb, createConversation, db, finishRun, getRun, getSetting, setSetting } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { harnessSettings } from "../lib/storage/harnessSettings.ts";
import { reserveTaskRound, taskContext } from "../lib/team/taskCoordinator.ts";
import { GET, POST as settingsRoutePost } from "../app/api/agent-settings/route.ts";
import { withSettingsRevision } from "./settings-request.mjs";
const POST = async request => settingsRoutePost(await withSettingsRevision(request));
import { tempWorkspace, useProvider } from "./helpers.mjs";

const originalEnv = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "settings.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, SPARK_MCP_SERVERS: "" });
  delete process.env.SPARK_TASK_MAX_ROUNDS;
  return temp.path;
}
const request = settings => new Request("http://localhost/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(settings) });
async function save(value) {
  const response = await POST(request({ ...harnessSettings(), maxTaskRequests: value }));
  assert.equal(response.status, 200, await response.clone().text());
  return (await response.json()).settings;
}
function start(workspace, conversation = createConversation("Request allowance"), options = {}) {
  const entry = beginRun(conversation.id, workspace, "test", "fixture", 30, options);
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return entry;
}
function finish(entry) { finishRun(entry.run.id, "budget_exhausted"); entry.dispose(); }

test("new and older settings without a request allowance default to 160 for new tasks", async () => {
  const workspace = setup();
  assert.equal((await (await GET()).json()).settings.maxTaskRequests, 160);
  setSetting("harness.settings", JSON.stringify({ maxRounds: 7, maxRunSeconds: 120 }));
  assert.equal(harnessSettings().maxTaskRequests, 160);
  const entry = start(workspace), context = taskContext(entry.run.id);
  assert.equal(context.roundLimit, 160); assert.equal(context.roundsRemaining, 160);
  assert.equal(harnessSettings().maxRounds, 7, "per-attempt choice remains separate");
});

test("legacy task settings and environment remain effective until an explicit allowance is saved", async () => {
  const workspace = setup(); process.env.SPARK_TASK_MAX_ROUNDS = "93";
  assert.equal(harnessSettings().maxTaskRequests, 93);
  const configured = start(workspace); assert.equal(taskContext(configured.run.id).roundLimit, 93); finish(configured);
  setSetting("task.roundLimit", "81");
  assert.equal((await (await GET()).json()).settings.maxTaskRequests, 81);
  const legacy = start(workspace); assert.equal(taskContext(legacy.run.id).roundLimit, 81); finish(legacy);
  assert.equal((await save(240)).maxTaskRequests, 240);
  assert.equal(getSetting("task.roundLimit"), "81", "do not rewrite the legacy setting");
  assert.equal(process.env.SPARK_TASK_MAX_ROUNDS, "93", "do not rewrite environment configuration");
  closeDb();
  assert.equal(harnessSettings().maxTaskRequests, 240);
  const changed = start(workspace); assert.equal(taskContext(changed.run.id).roundLimit, 240);
});

test("request allowance persists through the settings API and older clients keep the effective choice", async () => {
  setup(); process.env.SPARK_TASK_MAX_ROUNDS = "86";
  const { maxTaskRequests: _missing, ...oldClient } = harnessSettings();
  const oldSave = await POST(request(oldClient));
  assert.equal(oldSave.status, 200); assert.equal((await oldSave.json()).settings.maxTaskRequests, 86);
  await save(320); closeDb();
  const persisted = (await (await GET()).json()).settings;
  assert.equal(persisted.maxTaskRequests, 320);
  const { maxTaskRequests: _omit, ...oldAgain } = persisted;
  assert.equal((await POST(request({ ...oldAgain, maxRounds: 9 }))).status, 200);
  closeDb();
  assert.equal(harnessSettings().maxTaskRequests, 320); assert.equal(harnessSettings().maxRounds, 9);
});

test("the request allowance accepts 0 through 1000 and rejects invalid values without changing saved settings", async () => {
  setup();
  for (const boundary of [0, 1, 1000]) assert.equal((await save(boundary)).maxTaskRequests, boundary);
  const before = getSetting("harness.settings");
  for (const invalid of [-1, 1001, 1.5, "200", true, null]) {
    const response = await POST(request({ ...harnessSettings(), maxTaskRequests: invalid, maxRounds: 3 }));
    assert.equal(response.status, 400, `invalid allowance ${JSON.stringify(invalid)}`);
    assert.match((await response.json()).error, /whole number from 0 to 1000/);
    assert.equal(getSetting("harness.settings"), before);
  }
});

test("saving 160 preserves an existing 80-request task, its Continue and child budgets, while new tasks use 160", async () => {
  const workspace = setup(); process.env.SPARK_TASK_MAX_ROUNDS = "80";
  const conversation = createConversation("Existing task"), first = start(workspace, conversation);
  reserveTaskRound(first.run.id); reserveTaskRound(first.run.id);
  const original = taskContext(first.run.id); finish(first);
  delete process.env.SPARK_TASK_MAX_ROUNDS;
  await save(160); closeDb();
  assert.equal(taskContext(first.run.id).roundLimit, 80);
  const resumed = start(workspace, conversation, { resume: true });
  const continued = taskContext(resumed.run.id);
  assert.equal(continued.taskId, original.taskId); assert.equal(continued.roundLimit, 80); assert.equal(continued.roundsRemaining, 78);
  const child = start(workspace, createConversation("Existing task child"), { parentRunId: resumed.run.id });
  assert.equal(taskContext(child.run.id).taskId, original.taskId); assert.equal(taskContext(child.run.id).roundLimit, 80);
  reserveTaskRound(child.run.id); assert.equal(taskContext(resumed.run.id).roundsRemaining, 77);
  finish(child); finish(resumed);
  const fresh = start(workspace, conversation, { resume: false });
  assert.notEqual(taskContext(fresh.run.id).taskId, original.taskId); assert.equal(taskContext(fresh.run.id).roundsRemaining, 160);
  assert.equal(db().prepare("SELECT round_limit FROM agent_tasks WHERE id=?").get(original.taskId).round_limit, 80);
});
