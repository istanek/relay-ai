import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, db, finishRun, getRun, getConversation, deleteConversation, listMessages, listConversations } from "../lib/db.ts";
import { beginRun, stopRun } from "../lib/runs.ts";
import { executeRun } from "../lib/execution.ts";
import { delegateTasks, delegatedRuns } from "../lib/delegation.ts";
import { createTask, changeTask, scheduledTasks, settleTasks, taskHistory, tickTasks, stopScheduler } from "../lib/scheduledTasks.ts";
import { asWorker } from "../lib/workerPolicy.ts";
import { availableTools, executeTool } from "../lib/tools.ts";
import { pendingApprovals, decideApproval } from "../lib/toolApprovals.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/harnessSettings.ts";
import { POST } from "../app/api/tasks/route.ts";
import { POST as chat } from "../app/api/chat/route.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  stopScheduler(); await settleTasks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkTaskStopped; delete globalThis.sparkTaskJobs;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
async function setup(handler = (_body, response) => reply(response, { content: "Finished fixture work." })) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close()); useProvider(provider.url);
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), AGENT_WORKSPACE: temp.path, SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  return { temp, provider };
}
function parent(root) {
  const conv = createConversation("Parent task"); const entry = beginRun(conv.id, root, "test", "test-model");
  addMessage(conv.id, "user", "Research independent topics.", { runId: entry.run.id });
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return { entry, context: { conversationId: conv.id, runId: entry.run.id, workspace: root, signal: entry.controller.signal } };
}
const task = (extra = {}) => createTask({ name: "Fixture", prompt: "Write a brief fixture result.", model: "test-model", endpoint: "test", next_run: Date.now(), interval_minutes: 0, ...extra });
async function until(predicate) { for (let i = 0; i < 400; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw new Error("Condition not reached."); }

test("scheduled one-time work runs once, keeps its captured workspace, and has a durable result", async () => {
  const { temp, provider } = await setup(); const scheduled = task();
  process.env.AGENT_WORKSPACE = join(temp.path, "other");
  tickTasks(); tickTasks(); await settleTasks(); tickTasks(); await settleTasks();
  assert.equal(provider.requests.length, 1);
  const saved = scheduledTasks()[0]; assert.equal(saved.enabled, 0); assert.equal(saved.active_run, null);
  const [run] = taskHistory(scheduled.id); assert.equal(run.status, "completed"); assert.equal(run.workspace, temp.path);
  assert.ok(JSON.parse(run.receipt)); assert.ok(listMessages(run.conversation_id).some(row => row.content === "Finished fixture work."));
  changeTask(scheduled.id, "delete"); assert.equal(scheduledTasks().length, 0); assert.ok(getRun(run.id));
});

test("recurring tasks coalesce missed ticks, do not overlap, and preserve pause while finishing", async () => {
  let release; const gate = new Promise(resolve => release = resolve);
  const { provider } = await setup(async (_body, response) => { await gate; reply(response, { content: "Done." }); });
  const scheduled = task({ interval_minutes: 5 }); const future = Date.now() + 3600000;
  tickTasks(future); tickTasks(future); await until(() => provider.requests.length === 1);
  assert.equal(taskHistory(scheduled.id).length, 1);
  assert.ok(scheduledTasks()[0].next_run > future);
  changeTask(scheduled.id, "pause"); release(); await settleTasks(); tickTasks(future + 7200000);
  assert.equal(scheduledTasks()[0].enabled, 0); assert.equal(provider.requests.length, 1);
});

test("Run now executes a paused recurring task once without resuming its schedule", async () => {
  const { provider } = await setup(); const scheduled = task({ interval_minutes: 5 });
  changeTask(scheduled.id, "pause"); changeTask(scheduled.id, "run");
  tickTasks(); await settleTasks(); tickTasks(Date.now() + 3600000); await settleTasks();
  assert.equal(provider.requests.length, 1); assert.equal(scheduledTasks()[0].enabled, 0);
  assert.equal(taskHistory(scheduled.id).length, 1);
});

test("queued manual runs persist across reopening, preserve timing and can be cancelled", async () => {
  const { temp, provider } = await setup(); process.env.SPARK_CHAT_DB = join(temp.path, "manual.db");
  const next = Date.now() + 3600000, scheduled = task({ interval_minutes: 5, next_run: next });
  changeTask(scheduled.id, "pause"); changeTask(scheduled.id, "run"); closeDb();
  assert.ok(scheduledTasks()[0].run_requested); assert.equal(scheduledTasks()[0].enabled, 0);
  tickTasks(); await settleTasks();
  assert.equal(provider.requests.length, 1); assert.equal(scheduledTasks()[0].next_run, next);
  changeTask(scheduled.id, "run"); changeTask(scheduled.id, "pause"); closeDb(); tickTasks(next + 3600000); await settleTasks();
  assert.equal(provider.requests.length, 1); assert.equal(scheduledTasks()[0].run_requested, 0);
});

test("failed and interrupted occurrences count toward the pause; a recurring schedule stops after three in a row, without replaying the failed occurrence", async () => {
  const { provider } = await setup((_body, response) => { response.writeHead(400); response.end("Fixture failure"); });
  const scheduled = task({ interval_minutes: 5 }); tickTasks(); await settleTasks();
  let current = scheduledTasks()[0];
  assert.equal(current.enabled, 1, "one failed occurrence keeps an hourly digest alive"); assert.equal(current.consecutive_failures, 1);
  assert.match(current.last_error, /Fixture failure|400/); assert.match(current.last_error, /2 more failures in a row will pause this schedule/);
  assert.equal(provider.requests.length, 1);
  // The failed occurrence itself is not replayed; the next due occurrence runs, and the third failure in a row pauses the schedule.
  tickTasks(Date.now() + 3600000); await settleTasks(); assert.equal(provider.requests.length, 2); assert.equal(scheduledTasks()[0].consecutive_failures, 2);
  tickTasks(Date.now() + 7200000); await settleTasks(); assert.equal(provider.requests.length, 3);
  current = scheduledTasks()[0];
  assert.equal(current.enabled, 0); assert.equal(current.consecutive_failures, 3); assert.match(current.last_error, /Fixture failure|400/); assert.doesNotMatch(current.last_error, /more failure/);
  tickTasks(Date.now() + 10800000); await settleTasks(); assert.equal(provider.requests.length, 3, "a paused schedule does not run");
  changeTask(scheduled.id, "resume");
  assert.equal(scheduledTasks()[0].consecutive_failures, 0, "resuming gives the schedule a fresh count");
  const conv = createConversation("Interrupted occurrence"), entry = beginRun(conv.id, scheduled.workspace, "test", "test-model");
  db().prepare("UPDATE scheduled_tasks SET active_run=?,last_run=?,next_run=? WHERE id=?").run(entry.run.id, entry.run.id, Date.now() + 86400000, scheduled.id);
  finishRun(entry.run.id, "interrupted", "App closed unexpectedly."); entry.dispose();
  tickTasks(Date.now() + 7200000);
  current = scheduledTasks()[0];
  assert.equal(current.enabled, 1); assert.equal(current.consecutive_failures, 1); assert.match(current.last_error, /^Last run interrupted: App closed unexpectedly\. 2 more failures/); assert.equal(provider.requests.length, 3);
});

test("overdue schedules run in due order with at most one scheduled run active", async () => {
  const { provider } = await setup();
  const older = task({ name: "Earlier due", next_run: Date.now() - 5000 });
  const newer = task({ name: "Later due" });
  tickTasks(); tickTasks();
  assert.equal(taskHistory(older.id).length, 1); assert.equal(taskHistory(newer.id).length, 0);
  await settleTasks(); tickTasks(); await settleTasks();
  assert.equal(taskHistory(newer.id).length, 1); assert.equal(provider.requests.length, 2);
});

test("scheduled work honors Ask approval and Stop leaves files untouched", async () => {
  const { temp } = await setup((_body, response) => reply(response, { calls: [{ name: "write_file", args: { path: "blocked.txt", content: "No", expected_hash: "" } }] }));
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  const scheduled = task(); tickTasks();
  await until(() => taskHistory(scheduled.id)[0] && pendingApprovals(taskHistory(scheduled.id)[0].conversation_id).length);
  assert.equal(existsSync(join(temp.path, "blocked.txt")), false);
  changeTask(scheduled.id, "stop"); await settleTasks();
  assert.equal(taskHistory(scheduled.id)[0].status, "stopped"); assert.equal(existsSync(join(temp.path, "blocked.txt")), false);
  assert.equal(scheduledTasks()[0].active_run, null);
});

test("task API rejects cross-origin creation and invalid schedule data", async () => {
  await setup();
  assert.throws(() => task({ interval_minutes: 1 }), /interval/);
  assert.throws(() => task({ next_run: NaN }), /start time/);
  const response = await POST(new Request("http://localhost/api/tasks", { method: "POST", headers: { origin: "https://evil.test", "content-type": "application/json" }, body: JSON.stringify({ action: "create" }) }));
  assert.equal(response.status, 403); assert.equal(scheduledTasks().length, 0);
});

test("delegated workers execute concurrently, persist evidence, and exclude mutation tools", async () => {
  let arrivals = 0, release; const gate = new Promise(resolve => release = resolve);
  const { temp, provider } = await setup(async (body, response) => {
    arrivals++; if (arrivals === 3) release(); await gate;
    assert.ok(body.tools.some(tool => tool.function.name === "read_file"));
    assert.ok(!body.tools.some(tool => ["write_file", "run_command", "delegate_tasks", "memory", "mcp_call"].includes(tool.function.name)));
    reply(response, { content: `Evidence for ${body.messages.findLast(message => message.role === "user").content}` });
  });
  const { entry, context } = parent(temp.path);
  const results = await delegateTasks(["A", "B", "C"].map(title => ({ title, prompt: `Research ${title}.` })), context);
  assert.equal(provider.requests.length, 3); assert.equal(results.length, 3); assert.ok(results.every(result => result.status === "completed" && result.answer.includes("Evidence")));
  assert.equal(delegatedRuns(entry.run.id).length, 3);
  const conversations = listConversations();
  assert.equal(conversations.length, 4, "The parent and its three worker chats remain visible");
  const workers = conversations.filter(conversation => conversation.delegation);
  assert.equal(workers.length, 3);
  assert.ok(workers.every(worker => worker.delegation.parentConversationId === entry.run.conversation_id && worker.delegation.parentRunId === entry.run.id), "Visible workers retain their parent relationship");
  assert.ok(results.every(result => JSON.parse(getRun(result.runId).receipt)));
  assert.ok(availableTools().some(tool => tool.function.name === "write_file"), "Parent context keeps its tools");
  await asWorker(async () => {
    for (const [name, args] of [["write_file", { path: "no.txt", content: "no", expected_hash: "" }], ["run_command", { command: "echo bad" }], ["delegate_tasks", { tasks: [{ bot_id: "spark", title: "Nested", prompt: "No" }] }]]) {
      await assert.rejects(executeTool(name, args, context), /only read and search/);
    }
  });
  assert.equal(existsSync(join(temp.path, "no.txt")), false);
  finishRun(entry.run.id, "completed"); entry.dispose();
  deleteConversation(entry.run.conversation_id);
  assert.equal(listConversations().length, 0);
  assert.ok(results.every(result => !getConversation(result.conversationId)), "Deleting a parent also deletes its grouped worker chats");
});

test("parent cancellation stops every worker", async () => {
  const { temp, provider } = await setup((_body, response) => { response.writeHead(200, { "content-type": "text/event-stream" }); response.write(": fixture waiting\n\n"); });
  const { entry, context } = parent(temp.path);
  const work = delegateTasks(["A", "B"].map(title => ({ title, prompt: title })), context);
  await until(() => provider.requests.length === 2); stopRun(entry.run.id);
  const results = await work; assert.ok(results.every(result => result.status === "stopped"));
  assert.ok(delegatedRuns(entry.run.id).every(run => run.status === "stopped"));
});

test("a saved worker cannot be restarted through chat with unrestricted parent tools", async () => {
  const { temp, provider } = await setup(); const { context } = parent(temp.path);
  const [worker] = await delegateTasks([{ title: "Read-only review", prompt: "Review the evidence." }], context);
  const response = await chat(new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify({
    conversationId: worker.conversationId, endpoint: "test", model: "test-model", resume: true, message: { content: "Continue." },
  }) }));
  assert.equal(response.status, 400); assert.match((await response.json()).error, /read-only.*parent task/);
  assert.equal(provider.requests.length, 1);
});

test("delegation budget survives batches and a failed worker does not erase successful siblings", async () => {
  const { temp } = await setup((body, response) => {
    if (body.messages.some(message => message.role === "user" && message.content === "Fail")) { response.writeHead(400); return response.end("Worker failure"); }
    return reply(response, { content: "Independent evidence" });
  });
  const { entry, context } = parent(temp.path);
  const first = await delegateTasks([{ title: "Bad", prompt: "Fail" }, { title: "Good", prompt: "Succeed" }, { title: "Other", prompt: "Succeed" }], context);
  assert.deepEqual(first.map(result => result.status), ["failed", "completed", "completed"]);
  await delegateTasks(["D", "E", "F"].map(title => ({ title, prompt: title })), context);
  await assert.rejects(delegateTasks([{ title: "Too many", prompt: "No" }], context), /six delegated workers/);
  assert.equal(delegatedRuns(entry.run.id).length, 6);
});

test("saved schedules survive reopening SQLite and a dead owner is paused without replay", async () => {
  const { temp, provider } = await setup(); process.env.SPARK_CHAT_DB = join(temp.path, "persisted.db");
  const scheduled = task({ interval_minutes: 5 }); closeDb();
  assert.equal(scheduledTasks()[0].id, scheduled.id);
  const conv = createConversation("Crashed occurrence"), entry = beginRun(conv.id, temp.path, "test", "test-model");
  db().prepare("UPDATE scheduled_tasks SET active_run=?,last_run=? WHERE id=?").run(entry.run.id, entry.run.id, scheduled.id);
  db().prepare("UPDATE runs SET owner_pid=0 WHERE id=?").run(entry.run.id); entry.dispose(); closeDb();
  tickTasks(Date.now() + 3600000);
  assert.equal(getRun(entry.run.id).status, "interrupted");
  // The dead occurrence is not replayed; it counts as one failure and the schedule, still enabled, claims its next due occurrence.
  assert.equal(scheduledTasks()[0].enabled, 1); assert.equal(scheduledTasks()[0].consecutive_failures, 1);
  assert.notEqual(scheduledTasks()[0].active_run, entry.run.id);
  await settleTasks(); assert.equal(provider.requests.length, 1); assert.equal(scheduledTasks()[0].consecutive_failures, 0, "a completed occurrence resets the count");
});

test("an already-open scheduler recovers a dead owner without replaying its occurrence", async () => {
  const { temp, provider } = await setup();
  const scheduled = task({ interval_minutes: 5 });
  const conv = createConversation("Lost process"), entry = beginRun(conv.id, temp.path, "test", "test-model");
  db().prepare("UPDATE scheduled_tasks SET active_run=?,last_run=? WHERE id=?").run(entry.run.id, entry.run.id, scheduled.id);
  db().prepare("UPDATE runs SET owner_pid=0 WHERE id=?").run(entry.run.id); entry.dispose();
  // Keep this connection open, as when another server process dies after startup.
  tickTasks(Date.now() + 3600000);
  assert.equal(getRun(entry.run.id).status, "interrupted");
  assert.equal(scheduledTasks()[0].enabled, 1); assert.equal(scheduledTasks()[0].consecutive_failures, 1);
  assert.notEqual(scheduledTasks()[0].active_run, entry.run.id, "the lost occurrence is not resumed; the next due one starts");
  await settleTasks(); assert.equal(provider.requests.length, 1);
});

test("Continue keeps a scheduled run's workspace when the default folder changes", async () => {
  const { temp } = await setup(); const scheduled = task(); tickTasks(); await settleTasks();
  const first = taskHistory(scheduled.id)[0];
  process.env.AGENT_WORKSPACE = join(temp.path, "different-folder");
  const response = await chat(new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify({
    conversationId: first.conversation_id, endpoint: "test", model: "test-model", resume: true, message: { content: "Continue the task." },
  }) }));
  assert.equal(response.status, 200); await response.text();
  const { listRuns } = await import("../lib/db.ts");
  const continued = listRuns(first.conversation_id).at(-1);
  assert.equal(continued.status, "completed"); assert.equal(continued.workspace, temp.path);
});

test("main model can delegate and then synthesize worker evidence in its normal run", async () => {
  const { temp } = await setup((body, response) => {
    const worker = body.messages.some(message => message.role === "system" && message.content.includes("You are a delegated research/review worker"));
    if (worker) return reply(response, { content: "A sourced worker finding." });
    if (!body.messages.some(message => message.role === "tool")) return reply(response, { calls: [{ name: "delegate_tasks", args: { tasks: [{ bot_id: "spark", title: "Review", prompt: "Check the evidence." }] } }] });
    assert.ok(body.messages.some(message => message.role === "tool" && message.content.includes("A sourced worker finding.")));
    return reply(response, { content: "Synthesized from the worker finding." });
  });
  const { entry } = parent(temp.path); const result = await executeRun(entry);
  assert.equal(result.run.status, "completed"); assert.match(result.answer, /Synthesized/); assert.equal(delegatedRuns(entry.run.id).length, 1);
});
