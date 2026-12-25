// A chat whose work ended because the app was closed or died goes on by itself after the next start
// (lib/agent/restartContinuations.ts, the setting continueAfterRestart): which chats do, which keep their Continue, and
// that the continuation is the one the Continue button starts.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, db, finishRun, getConversation, getRun, listMessages, listRuns, recoverInterruptedRuns } from "../lib/storage/db.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { beginRun, stopAllRuns, stopRun } from "../lib/agent/runs.ts";
import { continueChatsAfterRestart, RESTART_CONTINUE_WITHIN_MS, RESTART_WAIT_MS } from "../lib/agent/restartContinuations.ts";
import { CONTINUE_PROMPT } from "../lib/agent/continuePrompt.ts";
import { claimLeftovers, queueMessage } from "../lib/agent/steering.ts";
import { taskContext } from "../lib/team/taskCoordinator.ts";
import { setAutonomyPaused, stopEverything } from "../lib/team/autonomy.ts";
import { createTask, settleTasks, stopScheduler, tickTasks } from "../lib/team/scheduledTasks.ts";
import { operationsForRun } from "../lib/tools/toolOperations.ts";
import { GET as readSettings, POST as postSettings } from "../app/api/agent-settings/route.ts";

const original = { ...process.env }, cleanups = [];
const forget = () => { delete globalThis.relayRestart; };
afterEach(async () => {
  stopScheduler(); await settleTasks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); forget();
  for (const key of ["sparkTaskStopped", "relayQueueStopped", "sparkTaskJobs", "sparkLocalProbe", "sparkLocalModelChanging"]) delete globalThis[key];
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
async function setup(handler = (_body, response) => reply(response, { content: "The report is complete." })) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close());
  useProvider(provider.url, { SPARK_CHAT_DB: join(temp.path, "restart.db"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path });
  return { temp, provider };
}
/** A chat with a task that is working. */
function working(temp, text = "Write the report.") {
  const conversation = createConversation("Report"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", text, { runId: entry.run.id });
  return { conversation, entry, id: entry.run.id };
}
/** The app is closed: every run is stopped for that reason, and ends as executeRun ends it. */
function appCloses(...chats) { stopAllRuns(); for (const chat of chats) { finishRun(chat.id, "completed"); chat.entry.dispose(); } forget(); }
/** The app dies: the run stays `running` in the database, its owner is gone, and the next start finds that out. */
function appDies(...chats) {
  for (const chat of chats) { chat.entry.dispose(); db().prepare("UPDATE runs SET owner_pid=999999999 WHERE id=?").run(chat.id); }
  recoverInterruptedRuns(); forget();
}
const settled = async id => { const until = Date.now() + 10_000;
  while (getRun(id)?.status === "running") { if (Date.now() > until) throw new Error("The continuation did not end."); await new Promise(resolve => setTimeout(resolve, 20)); } };
const start = async (now = Date.now(), busy = () => false) => { await continueChatsAfterRestart(now, busy); };
const runs = chat => listRuns(chat.conversation.id);

for (const [how, end, status] of [["closed", appCloses, "stopped"], ["died", appDies, "interrupted"]]) {
  test(`a chat whose app ${how} goes on once by itself, as the next attempt of the same task`, async () => {
    const { temp, provider } = await setup(), chat = working(temp), task = taskContext(chat.id).taskId;
    end(chat); assert.equal(getRun(chat.id).status, status);
    await start(); await settled(runs(chat).at(-1).id); await start(); await start();
    assert.deepEqual(runs(chat).map(run => run.status), [status, "completed"]);
    const next = runs(chat)[1];
    assert.equal(taskContext(next.id).taskId, task);
    assert.deepEqual(listMessages(chat.conversation.id).filter(row => row.role === "user").map(row => row.content), ["Write the report.", CONTINUE_PROMPT]);
    assert.equal(listMessages(chat.conversation.id).at(-1).content, "The report is complete.");
    assert.ok(provider.requests[0].messages.some(message => message.role === "user" && String(message.content).includes("Write the report.")), "the model has the task it goes on with");
    assert.deepEqual({ ...db().prepare("SELECT run_id,payload FROM task_events WHERE type='continued_after_restart'").get() },
      { run_id: next.id, payload: JSON.stringify({ after: chat.id, ended: status }) });
    // The next start finds nothing left of it.
    forget(); await start(); assert.equal(runs(chat).length, 2);
  });
}

test("a chat cut off in its first run is named by its first request once it went on", async () => {
  const { temp } = await setup((body, response) => body.stream ? reply(response, { content: "The report is complete." }) : response.end(JSON.stringify({ choices: [{ message: { content: "" }, finish_reason: "stop" }] })));
  const conversation = createConversation("New chat"), entry = beginRun(conversation.id, temp.path, "test", "test-model"), chat = { conversation, entry, id: entry.run.id };
  assert.equal(getConversation(conversation.id).title, "New chat");
  addMessage(conversation.id, "user", "Write the report.", { runId: chat.id }); appCloses(chat);
  await start(); await settled(runs(chat).at(-1).id);
  for (const until = Date.now() + 5000; getConversation(conversation.id).title === "New chat" && Date.now() < until;) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(getConversation(conversation.id).title, "Write the report.");
});

test("several chats go on one after another, the one worked on last first", async () => {
  const { temp } = await setup(), first = working(temp, "Sort the files."), second = working(temp, "Write the summary.");
  appCloses(first, second);
  db().prepare("UPDATE runs SET ended=ended-5000 WHERE id=?").run(first.id);
  await start(); assert.deepEqual([runs(first).length, runs(second).length], [1, 2]);
  await start(); assert.deepEqual([runs(first).length, runs(second).length], [2, 2]);
  for (const chat of [first, second]) await settled(runs(chat).at(-1).id);
});

test("a task the user stopped, one that ended by itself and one that a newer task followed stay as they are", async () => {
  const { temp, provider } = await setup();
  const stopped = working(temp); stopRun(stopped.id); appCloses(stopped);
  const everything = working(temp); stopEverything(); setAutonomyPaused(false); appCloses(everything);
  const failed = working(temp); finishRun(failed.id, "failed", "The model server refused the request."); failed.entry.dispose();
  const older = working(temp); appCloses(older);
  const newer = beginRun(older.conversation.id, temp.path, "test", "test-model"); finishRun(newer.run.id, "completed"); newer.dispose();
  forget(); for (let i = 0; i < 5; i++) await start();
  assert.deepEqual([stopped, everything, failed, older].map(chat => runs(chat).length), [1, 1, 1, 2]);
  assert.equal(getRun(stopped.id).error, "Stopped by the user."); assert.equal(provider.requests.length, 0);
});

test("an action whose outcome is unknown, an undelivered message or a day's rest leaves the chat to the user", async () => {
  const { temp, provider } = await setup();
  const unknown = working(temp), asked = working(temp), rested = working(temp), died = working(temp);
  operationsForRun(unknown.id);
  db().prepare("INSERT INTO tool_operations (id,run_id,scope,tool,input_hash,state,started) VALUES ('op',?,?,'write_file','h','outcome_unknown',1)").run(unknown.id, temp.path);
  const queued = queueMessage(asked.conversation.id, asked.id, "In Czech, please.");
  appDies(died); appCloses(unknown, asked, rested);
  db().prepare("UPDATE runs SET ended=? WHERE id=?").run(Date.now() - RESTART_CONTINUE_WITHIN_MS - 1000, rested.id);
  // A run that died is recorded as ended when the next start finds it: its last sign of life counts, not that moment.
  db().prepare("UPDATE runs SET started=? WHERE id=?").run(Date.now() - RESTART_CONTINUE_WITHIN_MS - 1000, died.id);
  db().prepare("DELETE FROM run_activity WHERE run_id=?").run(died.id);
  for (let i = 0; i < 5; i++) await start();
  assert.deepEqual([unknown, asked, rested, died].map(chat => runs(chat).length), [1, 1, 1, 1]); assert.equal(provider.requests.length, 0);
  assert.deepEqual(claimLeftovers(asked.conversation.id).items.map(item => item.id), [queued.id], "the message is still offered in the composer");
});

test("a continuation the app died in again waits for the user; one the app was closed in goes on", async () => {
  // Its answer never comes, so the continuation is working when the app ends.
  const { temp } = await setup(() => {}), crashed = working(temp);
  appDies(crashed); await start();
  const again = runs(crashed).at(-1); assert.equal(again.status, "running");
  db().prepare("UPDATE runs SET owner_pid=999999999 WHERE id=?").run(again.id); recoverInterruptedRuns(); forget();
  assert.equal(getRun(again.id).status, "interrupted");
  for (let i = 0; i < 3; i++) await start();
  assert.equal(runs(crashed).length, 2);
  const closed = working(temp); appCloses(closed); await start();
  const second = runs(closed).at(-1); assert.equal(second.status, "running");
  stopAllRuns(); await settled(second.id); forget(); await start();
  assert.equal(runs(closed).length, 3); stopAllRuns(); await settled(runs(closed).at(-1).id);
});

test("off, or with work without the user paused, nothing starts, and turning it on later does not reach back", async () => {
  for (const [off, on] of [[() => saveHarnessSettings({ ...harnessSettings(), continueAfterRestart: false }), () => saveHarnessSettings({ ...harnessSettings(), continueAfterRestart: true })],
    [() => setAutonomyPaused(true), () => setAutonomyPaused(false)]]) {
    const { temp, provider } = await setup(), chat = working(temp); appCloses(chat);
    off(); await start(); on(); await start(); await start();
    assert.equal(runs(chat).length, 1); assert.equal(provider.requests.length, 0);
    closeDb(); forget();
  }
});

test("it waits for a local model that is loading, ten minutes at most, and a chat on another server does not wait with it", async () => {
  const { temp } = await setup(), chat = working(temp), now = Date.now(); appCloses(chat);
  await start(now, () => true); await start(now + RESTART_WAIT_MS - 1000, () => true); assert.equal(runs(chat).length, 1);
  await start(now + RESTART_WAIT_MS - 500); assert.equal(runs(chat).length, 2); await settled(runs(chat).at(-1).id);
  const late = working(temp), other = working(temp); appCloses(late, other);
  process.env.LLM_ENDPOINTS = "test,loading"; process.env.LLM_LOADING_URL = "http://127.0.0.1:9/v1"; process.env.LLM_LOADING_TYPE = "openai";
  db().prepare("UPDATE runs SET endpoint='loading' WHERE id=?").run(late.id);
  const loading = baseUrl => baseUrl.includes(":9/");
  for (const at of [0, 5000]) await start(now + at, loading);
  assert.deepEqual([late, other].map(item => runs(item).length), [1, 2]); await settled(runs(other).at(-1).id);
  await start(now + RESTART_WAIT_MS + 1, loading); await start(now + RESTART_WAIT_MS + 2);
  assert.equal(runs(late).length, 1, "after ten minutes the chat keeps its Continue");
});

test("the user's own Continue or message during the wait wins", async () => {
  const { temp } = await setup(), chat = working(temp), now = Date.now(); appCloses(chat);
  await start(now, () => true);
  const own = beginRun(chat.conversation.id, temp.path, "test", "test-model", undefined, { resume: true });
  await start(now + 5000); assert.equal(runs(chat).length, 2);
  finishRun(own.run.id, "completed"); own.dispose(); await start(now + 10_000); assert.equal(runs(chat).length, 2);
});

test("the scheduler's tick does it, and leaves scheduled runs to their own setting", async () => {
  const { temp } = await setup(), chat = working(temp), scheduled = working(temp, "Summarize the news.");
  const task = createTask({ name: "Hourly digest", prompt: "Summarize the news.", endpoint: "test", model: "test-model", next_run: Date.now() + 3_600_000, interval_minutes: 60 });
  db().prepare("INSERT INTO scheduled_task_runs VALUES (?,?)").run(task.id, scheduled.id);
  appCloses(chat, scheduled);
  for (let i = 0; i < 3; i++) { tickTasks(0); await new Promise(resolve => setTimeout(resolve, 150)); }
  assert.equal(runs(chat).length, 2); assert.equal(runs(scheduled).length, 1); await settled(runs(chat).at(-1).id);
});

test("the settings form keeps the switch, and an older client does not turn it off", async () => {
  await setup();
  assert.equal(harnessSettings().continueAfterRestart, true, "on unless turned off");
  const save = async change => { const now = await (await readSettings()).json();
    return postSettings(new Request("http://localhost/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...now.settings, revision: now.revision, connections: undefined, ...change }) })); };
  assert.equal((await save({ continueAfterRestart: false })).status, 200); assert.equal(harnessSettings().continueAfterRestart, false);
  assert.equal((await save({ continueAfterRestart: undefined })).status, 200); assert.equal(harnessSettings().continueAfterRestart, false);
  assert.equal((await save({ continueAfterRestart: "yes" })).status, 400);
});
