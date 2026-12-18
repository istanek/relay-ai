// A scheduled run that ended without finishing continues once by itself, when the user has turned that on
// (continuation in lib/team/scheduledTasks.ts; owner's word of 2026-12-13). What may continue, what never does, and
// that an occurrence is counted by how its continuation ended.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, db, finishRun, listMessages, listRuns, saveJudgment } from "../lib/storage/db.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { CONTINUE_PROMPT, REVIEW_CONTINUE_LEAD } from "../lib/agent/continuePrompt.ts";
import { changeTask, CONTINUE_WAIT_MS, createTask, scheduledTasks, settleTasks, stopScheduler, tickTasks } from "../lib/team/scheduledTasks.ts";
import { setAutonomyPaused } from "../lib/team/autonomy.ts";
import { operationsForRun } from "../lib/tools/toolOperations.ts";
import { RUN_CONTEXT_LABEL } from "../lib/prompt/runContext.ts";
import { POST as postChat } from "../app/api/chat/route.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  stopScheduler(); await settleTasks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of ["sparkTaskStopped", "sparkTaskJobs", "sparkLocalProbe", "sparkTaskContinueSeen", "sparkTaskNoContinue"]) delete globalThis[key];
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
async function setup({ on = true, handler = (_body, response) => reply(response, { content: "Digest complete." }) } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const bodies = [], provider = await fakeProvider((body, response) => { bodies.push(body); handler(body, response); });
  cleanups.push(() => provider.close()); useProvider(provider.url);
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  if (on) saveHarnessSettings({ ...harnessSettings(), continueUnattendedRuns: true });
  return { temp, provider, bodies };
}
const hourly = extra => createTask({ name: "Hourly digest", prompt: "Summarize the news.", endpoint: "test", model: "test-model", next_run: Date.now() + 3_600_000,
  interval_minutes: 60, bot_id: "researcher", ...extra });
/** An occurrence of the task as the scheduler claims it, ended the given way; `resume` makes it a continuation in `chat`. */
function occurrence(temp, task, status, { error = "", chat, resume = false } = {}) {
  const conversation = chat ?? createConversation(`Task: ${task.name}`, task.bot_id);
  const entry = beginRun(conversation.id, temp.path, "test", "test-model", undefined, resume ? { resume: true } : {});
  addMessage(conversation.id, "user", resume ? CONTINUE_PROMPT : task.prompt, { runId: entry.run.id });
  db().prepare("INSERT INTO scheduled_task_runs VALUES (?,?)").run(task.id, entry.run.id);
  db().prepare("UPDATE scheduled_tasks SET active_run=?,last_run=? WHERE id=?").run(entry.run.id, entry.run.id, task.id);
  finishRun(entry.run.id, status, error); entry.dispose();
  return { conversation, runId: entry.run.id };
}
const tick = async () => { tickTasks(0); await settleTasks(); };
const taskNow = task => scheduledTasks().find(item => item.id === task.id);
const attempts = conversation => listRuns(conversation.id).map(run => ({ status: run.status,
  ...db().prepare("SELECT attempt_no AS attempt, task_id AS task FROM task_attempts WHERE run_id=?").get(run.id) }));
const QUESTION = "Kolik je 6 × 7?";
const context = body => body.messages.filter(message => message.role === "user" && message.content.startsWith(RUN_CONTEXT_LABEL)).map(message => message.content).join("\n");

test("off unless the user turns it on: an interrupted occurrence is counted as before and nothing starts", async () => {
  const { temp, bodies } = await setup({ on: false }), task = hourly();
  assert.equal(harnessSettings().continueUnattendedRuns, false);
  const { conversation } = occurrence(temp, task, "interrupted", { error: "The app stopped during this run." });
  await tick();
  assert.equal(listRuns(conversation.id).length, 1); assert.equal(bodies.length, 0);
  assert.deepEqual([taskNow(task).active_run, taskNow(task).consecutive_failures], [null, 1]);
});

test("an occurrence the app's end interrupted continues once in its chat, as the same task, and is counted by how that ends", async () => {
  const { temp, bodies } = await setup(), task = hourly();
  const { conversation, runId } = occurrence(temp, task, "interrupted", { error: "The app stopped during this run." });
  await tick();
  const runs = attempts(conversation);
  assert.deepEqual(runs.map(run => [run.status, run.attempt]), [["interrupted", 1], ["completed", 2]]);
  assert.equal(runs[0].task, runs[1].task, "the continuation is another attempt of the same task, so it shares its request budget");
  const [, continued] = listRuns(conversation.id);
  assert.equal(listMessages(conversation.id).find(row => row.run_id === continued.id && row.role === "user").content, CONTINUE_PROMPT);
  assert.ok(bodies.length >= 1);
  assert.match(context(bodies[0]), /Unattended scheduled run of "Hourly digest"/, "it is still a scheduled run: nobody answers, and outside content is held as before");
  assert.equal(db().prepare("SELECT count(*) AS n FROM scheduled_task_runs WHERE task_id=?").get(task.id).n, 2, "both runs are the task's, and count against the hourly limit");
  assert.deepEqual({ ...db().prepare("SELECT type, payload FROM task_events WHERE type='continued_unattended'").get() },
    { type: "continued_unattended", payload: JSON.stringify({ after: runId, ended: "interrupted" }) });
  const now = taskNow(task);
  assert.deepEqual([now.active_run, now.last_run, now.consecutive_failures, now.last_error, now.enabled], [null, continued.id, 0, "", 1]);
});

test("a continuation is never continued: an occurrence runs twice at most", async () => {
  const { temp, bodies } = await setup({ on: false }), task = hourly();
  const first = occurrence(temp, task, "interrupted");
  await tick();
  saveHarnessSettings({ ...harnessSettings(), continueUnattendedRuns: true });
  occurrence(temp, task, "interrupted", { chat: first.conversation, resume: true });
  await tick();
  assert.deepEqual(attempts(first.conversation).map(run => [run.status, run.attempt]), [["interrupted", 1], ["interrupted", 2]]);
  assert.equal(bodies.length, 0);
  assert.deepEqual([taskNow(task).active_run, taskNow(task).consecutive_failures], [null, 2]);
});

test("a run that ended needing attention continues with the reviewer's points, or with the plain Continue when no review held it", async () => {
  const { temp } = await setup(), task = hourly(), other = hourly({ name: "Second digest" });
  const held = occurrence(temp, task, "needs_review", { error: "Jev raised a concern." });
  saveJudgment(held.runId, "hash", {}, { status: "concern", detail: "The digest names no source.", answers: {}, probabilities: {} });
  await tick();
  const brief = listMessages(held.conversation.id).filter(row => row.role === "user").at(-1).content;
  assert.ok(brief.startsWith(REVIEW_CONTINUE_LEAD), brief); assert.match(brief, /Its concern: The digest names no source\./);
  const plain = occurrence(temp, other, "needs_review", { error: "The same state was reported again without changes." });
  await tick();
  assert.equal(listMessages(plain.conversation.id).filter(row => row.role === "user").at(-1).content, CONTINUE_PROMPT);
  assert.deepEqual(attempts(plain.conversation).map(run => run.attempt), [1, 2]);
});

test("stopped, failed and out-of-budget runs are final, and so is a run that left an action of unknown outcome", async () => {
  const { temp, bodies } = await setup();
  for (const status of ["stopped", "failed", "budget_exhausted"]) {
    const task = hourly({ name: `Ends ${status}` }), { conversation } = occurrence(temp, task, status, { error: "Ended." });
    await tick();
    assert.equal(listRuns(conversation.id).length, 1, status);
  }
  const task = hourly({ name: "Unknown outcome" }), { conversation, runId } = occurrence(temp, task, "interrupted");
  operationsForRun(runId);
  db().prepare("INSERT INTO tool_operations(id,run_id,scope,tool,input_hash,state,started) VALUES (?,?,?,'run_command','hash','outcome_unknown',?)")
    .run("operation-1", runId, temp.path, Date.now());
  await tick();
  assert.equal(listRuns(conversation.id).length, 1, "what the command did before the app ended is not known, so nothing goes on past it");
  assert.equal(taskNow(task).consecutive_failures, 1); assert.equal(bodies.length, 0);
});

test("the pause of work without the user, a full hour and a next occurrence that is already due each keep a run from continuing", async () => {
  const { temp, bodies } = await setup();
  setAutonomyPaused(true);
  const paused = hourly({ name: "While paused" }), first = occurrence(temp, paused, "interrupted");
  await tick();
  assert.equal(listRuns(first.conversation.id).length, 1); assert.equal(taskNow(paused).active_run, null, "counted as it ended, not kept waiting");
  setAutonomyPaused(false);

  saveHarnessSettings({ ...harnessSettings(), unattendedRequestsPerHour: 1 });
  const full = hourly({ name: "Hour full" }), second = occurrence(temp, full, "interrupted");
  db().prepare("INSERT INTO task_usage (id,task_id,run_id,purpose,endpoint,model,quality,created) SELECT 'usage-1',task_id,run_id,'model','test','test-model','unknown',? FROM task_attempts WHERE run_id=?")
    .run(Date.now(), second.runId);
  await tick();
  assert.equal(listRuns(second.conversation.id).length, 1, "the hour's one request is used");
  saveHarnessSettings({ ...harnessSettings(), unattendedRequestsPerHour: 0 });

  const due = hourly({ name: "Next is due", next_run: Date.now() - 1000 }), third = occurrence(temp, due, "interrupted");
  await tick();
  assert.equal(listRuns(third.conversation.id).length, 1, "the next occurrence starts in its place");
  assert.equal(bodies.length, 0);
});

test("a continuation waits for its model's server, at most ten minutes, and a task the user pauses meanwhile does not continue", async () => {
  const { temp, provider, bodies } = await setup();
  process.env.LLAMA_PORT = String(new URL(provider.url).port);
  globalThis.sparkLocalProbe = { at: Date.now(), running: false };
  const task = hourly(), { conversation, runId } = occurrence(temp, task, "interrupted");
  await tick();
  assert.equal(listRuns(conversation.id).length, 1); assert.equal(taskNow(task).active_run, runId, "the task stays on the ended run while it waits");
  assert.equal(taskNow(task).consecutive_failures, 0);
  // The server answers again: the same occurrence goes on by itself.
  globalThis.sparkLocalProbe = { at: Date.now(), running: true };
  await tick();
  assert.deepEqual(attempts(conversation).map(run => [run.status, run.attempt]), [["interrupted", 1], ["completed", 2]]);
  assert.ok(bodies.length >= 1);

  // Waited for longer than the limit: counted as it ended.
  globalThis.sparkLocalProbe = { at: Date.now(), running: false };
  const late = hourly({ name: "Too long" }), slow = occurrence(temp, late, "interrupted");
  await tick();
  assert.equal(taskNow(late).active_run, slow.runId);
  globalThis.sparkTaskContinueSeen.set(slow.runId, Date.now() - CONTINUE_WAIT_MS - 1);
  globalThis.sparkLocalProbe = { at: Date.now(), running: false };
  await tick();
  assert.deepEqual([taskNow(late).active_run, taskNow(late).consecutive_failures, listRuns(slow.conversation.id).length], [null, 1, 1]);

  // Paused by the user while it waits: counted at once, and the returning server starts nothing.
  const stopped = hourly({ name: "Paused meanwhile" }), waiting = occurrence(temp, stopped, "interrupted");
  await tick();
  assert.equal(taskNow(stopped).active_run, waiting.runId);
  changeTask(stopped.id, "pause");
  assert.deepEqual([taskNow(stopped).active_run, taskNow(stopped).enabled, taskNow(stopped).consecutive_failures], [null, 0, 1]);
  globalThis.sparkLocalProbe = { at: Date.now(), running: true };
  await tick();
  assert.equal(listRuns(waiting.conversation.id).length, 1);
});

// Continue continues the newest run of a chat (bindRunToTask in lib/team/taskCoordinator.ts). Once another run has started
// in the occurrence's chat, the scheduler's continuation would be an attempt of that run's task and not of the occurrence's.
test("an occurrence does not continue once the user has written into its chat: a Continue there would continue the user's task", async () => {
  const { temp, bodies } = await setup(), task = hourly({ same_chat: true });
  const { conversation, runId } = occurrence(temp, task, "interrupted", { error: "The app stopped during this run." });
  // The user's message arrives before the scheduler looks at the ended occurrence.
  const response = await postChat(new Request("http://localhost/api/chat", { method: "POST",
    body: JSON.stringify({ endpoint: "test", model: "test-model", conversationId: conversation.id, message: { content: QUESTION } }) }));
  assert.equal(response.status, 200); await response.text();
  assert.equal(bodies.length, 1);
  await tick();
  const runs = attempts(conversation);
  assert.deepEqual(runs.map(run => [run.status, run.attempt]), [["interrupted", 1], ["completed", 1]], "nothing started after the user's run");
  assert.notEqual(runs[0].task, runs[1].task);
  assert.equal(bodies.length, 1, "no request was made without the user");
  assert.equal(listMessages(conversation.id).filter(row => row.role === "user").at(-1).content, QUESTION, "and no Continue was written into the chat");
  assert.equal(db().prepare("SELECT count(*) AS n FROM task_events WHERE type='continued_unattended'").get().n, 0);
  assert.equal(db().prepare("SELECT count(*) AS n FROM scheduled_task_runs WHERE task_id=?").get(task.id).n, 1);
  const now = taskNow(task);
  assert.deepEqual([now.active_run, now.last_run, now.consecutive_failures, now.enabled], [null, runId, 1, 1], "the occurrence is counted as it ended");
});

test("an occurrence that waited for its model's server does not continue once another task has run in its chat meanwhile", async () => {
  const { temp, bodies } = await setup();
  // A second connection, the local server, where the first task's model is: a fresh probe says that it does not answer.
  const local = await fakeProvider((_body, response) => reply(response, { content: "The report goes on." }));
  cleanups.push(() => local.close());
  Object.assign(process.env, { LLM_ENDPOINTS: "test,local", LLM_LOCAL_URL: local.url, LLM_LOCAL_TYPE: "openai", LLM_LOCAL_LABEL: "Local",
    LLAMA_PORT: String(new URL(local.url).port) });
  globalThis.sparkLocalProbe = { at: Date.now(), running: false };
  const report = hourly({ name: "Report", endpoint: "local", same_chat: true });
  const { conversation, runId } = occurrence(temp, report, "needs_review", { error: "Failed checks: report.txt holds the totals." });
  tickTasks(Date.now()); await settleTasks();
  assert.equal(taskNow(report).active_run, runId, "the first task waits for its server");
  // A bot's follow-up in the same chat, on a connection that answers, comes due and runs while the first task waits.
  const followUp = createTask({ name: "Vendor reply", prompt: "Say whether the vendor replied.", endpoint: "test", model: "test-model",
    next_run: Date.now() - 10, interval_minutes: 0, bot_id: "researcher" }, conversation.id);
  tickTasks(Date.now()); await settleTasks();
  assert.equal(taskNow(followUp).last_run, listRuns(conversation.id).at(-1).id);
  assert.deepEqual(attempts(conversation).map(run => [run.status, run.attempt]), [["needs_review", 1], ["completed", 1]]);

  // The server answers again. The chat holds the follow-up's task now, so nothing of the first task's is continued.
  globalThis.sparkLocalProbe = { at: Date.now(), running: true };
  tickTasks(Date.now()); await settleTasks();
  const runs = attempts(conversation);
  assert.deepEqual(runs.map(run => [run.status, run.attempt]), [["needs_review", 1], ["completed", 1]], "no second attempt of the follow-up's task");
  assert.notEqual(runs[0].task, runs[1].task);
  assert.deepEqual([local.requests.length, bodies.length], [0, 1]);
  const now = taskNow(report);
  assert.deepEqual([now.active_run, now.last_run, now.consecutive_failures], [null, runId, 0], "an answer that needs review was delivered, as without a continuation");
});

test("an occurrence the user has continued while it waited for its server is not continued a second time", async () => {
  const { temp, provider, bodies } = await setup();
  process.env.LLAMA_PORT = String(new URL(provider.url).port);
  globalThis.sparkLocalProbe = { at: Date.now(), running: false };
  const task = hourly(), { conversation, runId } = occurrence(temp, task, "interrupted", { error: "The app stopped during this run." });
  await tick();
  assert.equal(taskNow(task).active_run, runId, "the task waits for its model's server");
  // The user is there first and presses Continue in the task's chat.
  const response = await postChat(new Request("http://localhost/api/chat", { method: "POST",
    body: JSON.stringify({ endpoint: "test", model: "test-model", conversationId: conversation.id, resume: true, message: { content: CONTINUE_PROMPT } }) }));
  assert.equal(response.status, 200); await response.text();
  globalThis.sparkLocalProbe = { at: Date.now(), running: true };
  await tick();
  const runs = attempts(conversation);
  assert.deepEqual(runs.map(run => [run.status, run.attempt]), [["interrupted", 1], ["completed", 2]], "the user's Continue was the second attempt, and no third follows");
  assert.equal(runs[0].task, runs[1].task);
  assert.equal(bodies.length, 1);
  assert.equal(db().prepare("SELECT count(*) AS n FROM scheduled_task_runs WHERE task_id=?").get(task.id).n, 1, "nothing ran without the user");
  assert.deepEqual([taskNow(task).active_run, taskNow(task).last_run, taskNow(task).consecutive_failures], [null, runId, 1], "the occurrence is counted as its own run ended");
});
