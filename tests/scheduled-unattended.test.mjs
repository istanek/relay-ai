import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { db, closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { createTask, changeTask, scheduledTasks, tickTasks, settleTasks, stopScheduler, SCHEDULE_FAILURE_LIMIT } from "../lib/team/scheduledTasks.ts";
import { scheduledRunInstruction } from "../lib/prompt/prompts.ts";
import { RUN_CONTEXT_LABEL } from "../lib/prompt/runContext.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  stopScheduler(); await settleTasks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkTaskStopped; delete globalThis.sparkTaskJobs;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
});
async function setup(handler = (_body, response) => reply(response, { content: "Digest complete." })) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close()); useProvider(provider.url);
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  return { temp, provider };
}
const hourly = extra => createTask({ name: "Hourly X digest", prompt: "Summarize NVIDIA news from X.com.", endpoint: "test", model: "test-model", next_run: Date.now(), interval_minutes: 60, bot_id: "researcher", ...extra });
/** Attach a finished run to the task as if the scheduler had claimed it, then let reconcile see it. */
function finishedRun(temp, task, status, error = "") {
  const conversation = createConversation(`Task: ${task.name}`, task.bot_id);
  const entry = beginRun(conversation.id, temp.path, "test", "test-model");
  db().prepare("INSERT INTO scheduled_task_runs VALUES (?,?)").run(task.id, entry.run.id);
  db().prepare("UPDATE scheduled_tasks SET active_run=? WHERE id=?").run(entry.run.id, task.id);
  finishRun(entry.run.id, status, error); entry.dispose();
  tickTasks(0);
  return scheduledTasks().find(item => item.id === task.id);
}

test("a recurring schedule survives failures until three in a row, a reviewed answer counts as delivered, and a one-time task pauses at once", async () => {
  const { temp } = await setup();
  let task = hourly({ next_run: Date.now() + 3_600_000 });
  assert.equal(task.consecutive_failures, 0);
  task = finishedRun(temp, task, "failed", "Model endpoint returned 500.");
  assert.equal(task.enabled, 1, "one failure keeps the schedule"); assert.equal(task.consecutive_failures, 1);
  assert.match(task.last_error, /^Last run failed: Model endpoint returned 500\. 2 more failures in a row will pause this schedule\.$/);
  task = finishedRun(temp, task, "interrupted");
  assert.equal(task.enabled, 1); assert.equal(task.consecutive_failures, 2); assert.match(task.last_error, /1 more failure in a row/);
  task = finishedRun(temp, task, "needs_review");
  assert.equal(task.enabled, 1); assert.equal(task.consecutive_failures, 0, "a flagged answer reached the user; the counter resets"); assert.equal(task.last_error, "");
  for (let index = 0; index < SCHEDULE_FAILURE_LIMIT; index++) task = finishedRun(temp, task, "budget_exhausted", "The model reached the time limit.");
  assert.equal(task.enabled, 0, "three failures in a row pause the schedule"); assert.equal(task.consecutive_failures, 3);
  assert.equal(task.last_error, "The model reached the time limit.");
  changeTask(task.id, "resume");
  assert.equal(scheduledTasks().find(item => item.id === task.id).enabled, 1);
  const once = createTask({ name: "Once", prompt: "One report.", endpoint: "test", model: "test-model", next_run: Date.now() + 3_600_000, interval_minutes: 0, bot_id: "spark" });
  const paused = finishedRun(temp, once, "failed", "Nope.");
  assert.equal(paused.enabled, 0, "a one-time task has no second chance"); assert.equal(paused.last_error, "Nope.");
});

test("a schedule that stops itself tells the shell, which is the only thing watching for it", async () => {
  // The Tasks panel has said "Paused" all along, and the point of an unattended task is that nobody is
  // looking at it. The desktop shell turns this into a notification (electron/main.js). Since 2026-12-10 it is told
  // through the one channel for what waits for the user (lib/platform/attention.ts), not through a hook of its own.
  const told = [];
  globalThis.__sparkChatAttention = item => told.push(item);
  try {
    const { temp } = await setup((body, response) => reply(response, { content: "Digest complete." }));
    let task = hourly();
    task = finishedRun(temp, task, "failed", "Model endpoint returned 500.");
    assert.deepEqual(told, [], "one failure is not a pause");
    for (let index = 0; index < SCHEDULE_FAILURE_LIMIT - 1; index++) task = finishedRun(temp, task, "failed", "Model endpoint returned 500.");
    assert.equal(task.enabled, 0);
    assert.equal(told.length, 1, "told once, when it actually stopped");
    assert.deepEqual([told[0].kind, told[0].title], ["schedule_paused", `Schedule paused: ${task.name}`]);
    assert.match(told[0].reason, /Model endpoint returned 500/);
  } finally { delete globalThis.__sparkChatAttention; }
});

test("a scheduler with nothing listening pauses exactly as before", async () => {
  delete globalThis.__sparkChatAttention;
  const { temp } = await setup((body, response) => reply(response, { content: "Digest complete." }));
  let task = hourly();
  for (let index = 0; index < SCHEDULE_FAILURE_LIMIT; index++) task = finishedRun(temp, task, "failed", "Still broken.");
  assert.equal(task.enabled, 0);
  assert.equal(task.last_error, "Still broken.");
});

test("a scheduled run is told it is unattended, how it repeats and when the previous run started; the interactive path is not", async () => {
  const bodies = [];
  const { temp } = await setup((body, response) => { bodies.push(body); reply(response, { content: "Digest complete." }); });
  const task = hourly();
  tickTasks(Date.now()); await settleTasks();
  assert.equal(bodies.length, 1);
  // The unattended line is part of the run's context block, a user-role envelope before the scheduled prompt.
  const block = body => body.messages.filter(message => message.role === "user" && message.content.startsWith(RUN_CONTEXT_LABEL)).map(message => message.content).join("\n");
  const first = block(bodies[0]);
  assert.ok(!bodies[0].messages.some(message => message.role === "system" && /Unattended scheduled run/.test(message.content)));
  assert.match(first, /Unattended scheduled run of "Hourly X digest", started \d{4}-\d{2}-\d{2}T[\d:.]+Z\. It repeats every 60 minutes\. This is the first run\./);
  assert.match(first, /Nobody will answer a question or approve an action during this run/);
  assert.match(first, /Cover the period since the previous run/);
  changeTask(task.id, "run"); tickTasks(Date.now()); await settleTasks();
  assert.equal(bodies.length, 2);
  const second = block(bodies[1]);
  assert.match(second, /The previous run started \d{4}-\d{2}-\d{2}T[\d:.]+Z\./);
  assert.equal(scheduledTasks().find(item => item.id === task.id).consecutive_failures, 0);
  // The instruction is a pure function of the claim; a cron task names its expression and zone.
  assert.match(scheduledRunInstruction({ name: "Nightly", recurring: true, intervalMinutes: 0, cron: "0 2 * * *", timezone: "Europe/Prague", startedAt: 0, previousRunAt: null }), /repeats on the cron schedule "0 2 \* \* \*" \(Europe\/Prague\)\. This is the first run\./);
  assert.match(scheduledRunInstruction({ name: "Once", recurring: false, intervalMinutes: 0, cron: "", timezone: "UTC", startedAt: 0, previousRunAt: 1 }), /It runs once\. The previous run started 1970-01-01T00:00:00\.001Z\./);
  void temp;
});

test("a task whose local model is not loaded waits instead of burning its occurrence", async () => {
  const { provider } = await setup();
  // The scheduler only skips on a recent probe that found nothing; without one it claims exactly as before.
  process.env.LLAMA_PORT = String(new URL(provider.url).port);
  const task = hourly({ next_run: Date.now() - 1000 });
  globalThis.sparkLocalProbe = { at: Date.now(), running: false };
  tickTasks(Date.now()); await settleTasks();
  let current = scheduledTasks().find(item => item.id === task.id);
  assert.equal(current.active_run, null, "nothing was started");
  assert.equal(current.enabled, 1, "and the schedule is untouched");
  assert.equal(current.next_run, task.next_run, "its occurrence was not consumed");
  assert.equal(current.consecutive_failures, 0, "a run that never happened is not a failure");
  // The model comes back and the same occurrence runs, with no help from the user.
  globalThis.sparkLocalProbe = { at: Date.now(), running: true };
  tickTasks(Date.now()); await settleTasks();
  current = scheduledTasks().find(item => item.id === task.id);
  assert.ok(current.next_run > task.next_run, "the occurrence was taken once the server answered");
  delete globalThis.sparkLocalProbe;
});

test("a probe that is stale, or that found the server running, changes nothing", async () => {
  const { provider } = await setup();
  process.env.LLAMA_PORT = String(new URL(provider.url).port);
  const task = hourly({ next_run: Date.now() - 1000 });
  globalThis.sparkLocalProbe = { at: Date.now() - 10 * 60_000, running: false };
  tickTasks(Date.now()); await settleTasks();
  assert.ok(scheduledTasks().find(item => item.id === task.id).next_run > task.next_run, "silence is not read as a dead server");
  delete globalThis.sparkLocalProbe;
});
