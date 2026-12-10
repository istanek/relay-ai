// The switch over work that runs without the user (lib/team/autonomy.ts, owner decision 2026-12-10): a pause, Stop
// everything, and an hourly limit of model requests for scheduled runs and the workers below them. Until then such
// work had only the limits of one run, and with those set to none, as the owner's were, a run that looped where
// nobody watched ran until someone noticed.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, db, finishRun, getRun } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { changeTask, createTask, scheduledTasks, settleTasks, stopScheduler, tickTasks } from "../lib/team/scheduledTasks.ts";
import { autonomyState, setAutonomyPaused, stopEverything } from "../lib/team/autonomy.ts";
import { unattendedRequestsSince } from "../lib/team/taskCoordinator.ts";
import { harnessSettings, saveHarnessSettings, UNATTENDED_REQUESTS_PER_HOUR } from "../lib/storage/harnessSettings.ts";
import { GET as tasksGet, POST as tasksPost } from "../app/api/tasks/route.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  stopScheduler(); await settleTasks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkTaskStopped; delete globalThis.sparkTaskJobs; delete globalThis.sparkUnattendedCapNoticeAt;
  delete globalThis.__sparkChatAttention;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
async function setup(handler = (_body, response) => reply(response, { content: "Digest complete." })) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider((body, response, count) => body.stream ? handler(body, response, count)
    : response.end(JSON.stringify({ choices: [{ message: { content: "Fixture" } }] })));
  cleanups.push(() => provider.close()); useProvider(provider.url);
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  return { temp, provider };
}
const digest = extra => createTask({ name: "Hourly digest", prompt: "Summarize the news.", endpoint: "test", model: "test-model", next_run: Date.now(),
  interval_minutes: 60, bot_id: "spark", ...extra });
const stored = id => scheduledTasks().find(task => task.id === id);
/** A chat a person started, run to its end. */
async function chat(temp, request = "List this folder.") {
  const conversation = createConversation("A chat someone started", "spark"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", request, { runId: entry.run.id });
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
  return (await executeRun(entry)).run;
}
const post = body => new Request("http://localhost/api/tasks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("the settings start with the limit on and autonomy running, and keep what was saved", async () => {
  await setup();
  assert.equal(UNATTENDED_REQUESTS_PER_HOUR, 300);
  assert.deepEqual([harnessSettings().unattendedRequestsPerHour, harnessSettings().autonomyPaused], [300, false]);
  assert.deepEqual(autonomyState(), { paused: false, requestsPerHour: 300, requestsLastHour: 0, limitReached: false });
  saveHarnessSettings({ ...harnessSettings(), unattendedRequestsPerHour: 0 });
  assert.deepEqual([harnessSettings().unattendedRequestsPerHour, autonomyState().limitReached], [0, false], "0 means no hourly limit");
  saveHarnessSettings({ ...harnessSettings(), unattendedRequestsPerHour: 50000 });
  assert.equal(harnessSettings().unattendedRequestsPerHour, 10000);
});

test("a scheduled run that keeps asking stops at the hourly limit, says so once, and nothing else of that kind starts", async () => {
  // A run that loops: every response is another call, so only a limit ends it.
  await setup((_body, response) => reply(response, { calls: [{ name: "list_files", args: {} }] }));
  saveHarnessSettings({ ...harnessSettings(), unattendedRequestsPerHour: 3, maxTaskRequests: 0, maxRunSeconds: 0 });
  const told = [];
  globalThis.__sparkChatAttention = item => told.push(item);
  // The first is due earlier, so it is the one the scheduler takes: two tasks made in one millisecond have no order.
  const task = digest({ next_run: Date.now() - 30_000 }), later = digest({ name: "A second digest" });
  tickTasks(); await settleTasks();

  const run = getRun(stored(task.id).last_run);
  assert.equal(run.status, "budget_exhausted");
  assert.match(run.error, /^Work that runs without you reached its limit of 3 model requests in an hour, so this run stopped\./);
  assert.equal(unattendedRequestsSince(0), 3, "the request that would have been the fourth was not made");
  assert.deepEqual(told.map(item => [item.kind, item.title, item.conversationId]), [["autonomy_cap", "Work without you reached its hourly limit", run.conversation_id]]);
  assert.match(told[0].reason, /^It made 3 model requests in an hour/);
  assert.deepEqual(autonomyState(), { paused: false, requestsPerHour: 3, requestsLastHour: 3, limitReached: true });

  tickTasks(); await settleTasks();
  assert.equal(stored(later.id).last_run, null, "a due task waits while the hour has no room, and keeps its date");
  assert.equal(stored(later.id).enabled, 1);
  assert.equal(told.length, 1, "said once an hour, not for every refused request");
  assert.equal(unattendedRequestsSince(0), 3);
});

test("a chat a person started is neither counted nor limited by the hourly limit", async () => {
  const { temp } = await setup((_body, response) => reply(response, { content: "Listed the folder." }));
  saveHarnessSettings({ ...harnessSettings(), unattendedRequestsPerHour: 1 });
  assert.equal((await chat(temp)).status, "completed");
  assert.equal((await chat(temp)).status, "completed", "a second chat after the limit's worth of requests still runs");
  assert.equal(unattendedRequestsSince(0), 0);
  assert.equal(autonomyState().limitReached, false);
});

test("once the hour has room again, scheduled work starts by itself", async () => {
  await setup((_body, response) => reply(response, { content: "Digest complete." }));
  saveHarnessSettings({ ...harnessSettings(), unattendedRequestsPerHour: 1 });
  const first = digest({ next_run: Date.now() - 30_000 }), second = digest({ name: "A second digest" });
  tickTasks(); await settleTasks();
  assert.equal(getRun(stored(first.id).last_run).status, "completed");
  assert.equal(autonomyState().limitReached, true);
  tickTasks(); await settleTasks();
  assert.equal(stored(second.id).last_run, null);
  db().prepare("UPDATE task_usage SET created = created - 3700000").run();
  assert.equal(autonomyState().limitReached, false);
  tickTasks(); await settleTasks();
  assert.equal(getRun(stored(second.id).last_run).status, "completed");
});

test("a pause holds what would start by itself, a requested run too, until it is resumed", async () => {
  await setup();
  const task = digest();
  setAutonomyPaused(true);
  assert.equal(harnessSettings().autonomyPaused, true);
  tickTasks(); await settleTasks();
  assert.equal(stored(task.id).last_run, null, "a due task does not start");
  const once = createTask({ name: "Once", prompt: "One report.", endpoint: "test", model: "test-model", next_run: Date.now() + 3_600_000, interval_minutes: 0, bot_id: "spark" });
  changeTask(once.id, "run");
  tickTasks(); await settleTasks();
  assert.ok(stored(once.id).run_requested > 0, "a requested run stays requested");
  assert.equal(stored(once.id).last_run, null);

  setAutonomyPaused(false);
  tickTasks(); await settleTasks();
  tickTasks(); await settleTasks();
  assert.equal(getRun(stored(task.id).last_run).status, "completed");
  assert.equal(getRun(stored(once.id).last_run).status, "completed");
});

test("Stop everything stops the runs that are going, a chat's too, and pauses", async () => {
  // A model that never answers, so the run is still going when everything is stopped.
  const waiting = [];
  const { temp } = await setup((_body, response) => { waiting.push(response); });
  cleanups.push(() => { for (const response of waiting) response.end(); });
  const conversation = createConversation("A chat that is running", "spark"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", "Take your time.", { runId: entry.run.id });
  cleanups.push(() => entry.dispose());
  const work = executeRun(entry);
  for (let waited = 0; !waiting.length; waited++) { assert.ok(waited < 400, "the request reaches the model"); await new Promise(resolve => setTimeout(resolve, 5)); }

  assert.equal(stopEverything(), 1);
  const ended = (await work).run;
  assert.equal(ended.status, "stopped");
  assert.equal(ended.error, "Stopped with everything else by the user.");
  assert.equal(autonomyState().paused, true);
  const task = digest();
  tickTasks(); await settleTasks();
  assert.equal(stored(task.id).last_run, null, "and nothing starts by itself afterwards");
});

test("the tasks route states autonomy and takes pause, resume and Stop everything as same-origin requests", async () => {
  await setup();
  const listed = await (await tasksGet()).json();
  assert.deepEqual(listed.autonomy, { paused: false, requestsPerHour: 300, requestsLastHour: 0, limitReached: false });
  assert.equal((await (await tasksPost(post({ action: "autonomy_pause" }))).json()).autonomy.paused, true);
  assert.equal((await (await tasksPost(post({ action: "autonomy_resume" }))).json()).autonomy.paused, false);
  const stopped = await (await tasksPost(post({ action: "stop_everything" }))).json();
  assert.equal(stopped.autonomy.paused, true);
  const foreign = new Request("http://localhost/api/tasks", { method: "POST", headers: { "content-type": "application/json", origin: "https://elsewhere.example" },
    body: JSON.stringify({ action: "autonomy_resume" }) });
  assert.equal((await tasksPost(foreign)).status, 403);
  assert.equal(autonomyState().paused, true, "a request from elsewhere changes nothing");
  assert.equal((await tasksPost(post({ action: "autonomy_everything" }))).status, 400);
});
