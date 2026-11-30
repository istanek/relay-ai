import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, closeDb, createConversation, db, finishRun, getAgentState, getRun, getConversation, deleteConversation, listMessages, listConversations, saveContract, savePlan } from "../lib/storage/db.ts";
import { bots } from "../lib/team/bots.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun, NO_SUMMARY, runAnswer } from "../lib/agent/execution.ts";
import { delegateTasks, delegatedRuns } from "../lib/team/delegation.ts";
import { createTask, changeTask, scheduledTasks, settleTasks, taskHistory, tickTasks, stopScheduler } from "../lib/team/scheduledTasks.ts";
import { asWorker } from "../lib/team/workerPolicy.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { pendingApprovals } from "../lib/tools/toolApprovals.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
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

// Owner's decision of 2026-11-29: every occurrence used to open its own chat, one more in the list for each day of a daily task.
test("a task's occurrences share one chat; each is a new request there, without the previous one's contract and plan", async () => {
  const { provider } = await setup(); const scheduled = task({ interval_minutes: 5 });
  tickTasks(); await settleTasks();
  const [first] = taskHistory(scheduled.id);
  saveContract(first.conversation_id, { objective: "Yesterday's digest", scope: [], constraints: [], acceptance: [], checks: [], decisions: [], risks: [], proposedBy: "agent", runId: first.id });
  savePlan(first.conversation_id, [{ step: "Yesterday's step", status: "completed" }]);
  tickTasks(Date.now() + 3600000); await settleTasks();
  const [second] = taskHistory(scheduled.id);
  assert.equal(taskHistory(scheduled.id).length, 2); assert.equal(second.status, "completed");
  assert.equal(second.conversation_id, first.conversation_id, "the second occurrence continues in the first one's chat");
  assert.equal(listConversations().length, 1);
  assert.deepEqual(listMessages(first.conversation_id).filter(row => row.role === "user").map(row => row.run_id), [first.id, second.id], "the prompt is the new run's own request");
  const state = getAgentState(first.conversation_id);
  assert.notEqual(state.contract?.objective, "Yesterday's digest"); assert.equal(state.plan.some(step => step.step === "Yesterday's step"), false);
  // Owner's decision of 2026-11-30: the model gets the earlier occurrences as a memory, not as their rows (the next test).
  assert.match(JSON.stringify(provider.requests.at(-1).messages), /Finished fixture work\./, "the model is told what the earlier occurrence answered");
  changeTask(scheduled.id, "run"); tickTasks(); await settleTasks();
  assert.equal(taskHistory(scheduled.id).length, 3, "Run now continues there too"); assert.equal(listConversations().length, 1);
});

// Owner's decision of 2026-11-30. With every earlier day sent again in each request, a daily task's run grew by a day's
// transcript every day until the window was full: at a 1M-token window, about a week of runs before the first step.
test("an occurrence starts from a memory of its task's earlier runs, not from their rows; the chat keeps every row", async () => {
  const digest = day => `Day ${day} digest: ` + `story ${day} about a console launch, checked against two sources; `.repeat(120);
  const { provider } = await setup((_body, response, index) => reply(response, { content: digest(index) }));
  const scheduled = task({ interval_minutes: 5 }), hour = 3600000;
  tickTasks(); await settleTasks(); tickTasks(Date.now() + hour); await settleTasks(); tickTasks(Date.now() + 2 * hour); await settleTasks();
  assert.equal(provider.requests.length, 3); assert.equal(listConversations().length, 1);
  const [first, second, third] = provider.requests.map(request => request.messages);
  const prompts = messages => messages.filter(message => message.content === "Write a brief fixture result." || String(message.content).startsWith("Human conversation instructions"));
  const stories = (messages, day) => JSON.stringify(messages).split(`story ${day} about`).length - 1;
  for (const messages of [second, third]) {
    assert.equal(messages.some(message => message.role === "assistant"), false, "no earlier turn is sent as a turn");
    assert.equal(prompts(messages).length, 1, "the task's prompt is the request once: the earlier occurrences' copies are not told again as instructions");
    assert.equal(messages.filter(message => String(message.content).includes("<conversation_memory>")).length, 1);
  }
  assert.ok(stories(second, 1) > 0 && stories(second, 1) < 30, `the first day is an excerpt in the memory: ${stories(second, 1)} of 120 stories`);
  assert.ok(stories(third, 2) > 0 && stories(third, 2) < 30, `so is the second day for the third: ${stories(third, 2)} of 120 stories`);
  const size = messages => JSON.stringify(messages.filter(message => message.role !== "system")).length;
  assert.ok(size(third) < size(first) + 8000, `the third request is not two days longer than the first: ${size(first)} and ${size(third)} characters`);
  const [last] = taskHistory(scheduled.id), rows = listMessages(last.conversation_id);
  assert.deepEqual(rows.map(row => row.role), ["user", "assistant", "user", "assistant", "user", "assistant"], "nothing is removed from the chat");
  assert.ok(getAgentState(last.conversation_id).omittedIds.includes(rows[0].id) && !getAgentState(last.conversation_id).omittedIds.includes(rows[4].id));
});

test("an occurrence waits while its task's chat is busy, and opens a new chat when the last one is gone or another bot's", async () => {
  const { temp } = await setup(); const scheduled = task({ interval_minutes: 5 });
  tickTasks(); await settleTasks();
  const [first] = taskHistory(scheduled.id), hour = 3600000;
  // A follow-up the user sent in the task's chat is still working when the next occurrence is due.
  const followUp = beginRun(first.conversation_id, temp.path, "test", "test-model");
  tickTasks(Date.now() + hour); await settleTasks();
  assert.equal(taskHistory(scheduled.id).length, 1, "a chat has one run at a time"); assert.equal(listConversations().length, 1);
  assert.equal(scheduledTasks()[0].enabled, 1, "waiting is not a failure");
  finishRun(followUp.run.id, "completed"); followUp.dispose();
  tickTasks(Date.now() + hour); await settleTasks();
  assert.equal(taskHistory(scheduled.id)[0].conversation_id, first.conversation_id, "the occurrence was still due and ran in the same chat");
  const other = bots().find(bot => bot.id !== scheduled.bot_id);
  db().prepare("UPDATE scheduled_tasks SET bot_id=? WHERE id=?").run(other.id, scheduled.id);
  tickTasks(Date.now() + 2 * hour); await settleTasks();
  const moved = taskHistory(scheduled.id)[0];
  assert.notEqual(moved.conversation_id, first.conversation_id, "another bot's task does not continue in this bot's chat");
  assert.equal(getConversation(moved.conversation_id).bot_id, other.id);
  deleteConversation(moved.conversation_id);
  tickTasks(Date.now() + 3 * hour); await settleTasks();
  const reopened = taskHistory(scheduled.id)[0];
  assert.equal(reopened.status, "completed"); assert.ok(getConversation(reopened.conversation_id));
  assert.equal([moved.conversation_id, first.conversation_id].includes(reopened.conversation_id), false, "a deleted chat is replaced by a new one, not by an older one");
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
  // This fixture represents a server provisioned for three concurrent requests.
  process.env.LLM_TEST_MAX_CONCURRENT_REQUESTS = "3";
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

test("a long reviewer handback returns its final findings without dropping durable working notes", async () => {
  const final = "FINAL VERDICT: source reviewed; fix the older-order receipt before accepting. Browser checks remain with the parent.";
  const notes = Array.from({ length: 3 }, (_, n) => `Working note ${n}: ${"recorded source finding; ".repeat(400)}`);
  const { temp } = await setup((_body, response, count) => count <= notes.length
    ? reply(response, { content: notes[count - 1], calls: [{ name: "read_file", args: { path: "source.txt" } }] })
    : reply(response, { content: final }));
  writeFileSync(join(temp.path, "source.txt"), "A small source for repeated review.\n");
  const { context } = parent(temp.path);
  const [result] = await delegateTasks([{ title: "Review current source", prompt: "Review source.txt and return final findings. Record brief working notes." }], context);
  assert.equal(result.status, "completed");
  assert.equal(result.answer, final, "Working notes must not fill the handback prefix and cut off the actual verdict");
  assert.equal(result.truncated, false);
  const recorded = listMessages(result.conversationId);
  for (const note of notes) assert.ok(recorded.some(row => row.content === note), "Original notes remain intact for history recall");
  assert.ok(recorded.some(row => row.content === final));
});

test("a reviewer handback preserves the complete explicitly continued response", async () => {
  const first = "First findings: the source has a receipt accuracy bug.";
  const last = "Remaining findings: preserve the selected order when printing. Actual browser verification belongs to the parent.";
  const { temp } = await setup((_body, response, count) => reply(response, count === 1
    ? { content: first, finish: "length" } : { content: last }));
  const { context } = parent(temp.path);
  const [result] = await delegateTasks([{ title: "Review evidence", prompt: "Explain the supplied receipt-source findings." }], context);
  assert.equal(result.status, "completed");
  assert.equal(result.answer, `${first}\n\n${last}`);
  assert.equal(result.truncated, false);
});

test("an interrupted or tool-only last response cannot resurrect an earlier verdict", () => {
  const prior = { role: "assistant", run_id: "run", state: "done", content: "Old candidate before further work.", tool_calls: "", bot_snapshot: "{}" };
  for (const last of [
    { state: "error", content: "Incomplete closing summary" },
    { state: "stopped", content: "Stopped partial response" },
    { state: "rejected", content: "Discarded interrupted output" },
    { state: "done", content: "", tool_calls: "" },
    { state: "done", content: "Checking this before accepting.", tool_calls: JSON.stringify([{ id: "call", function: { name: "read_file" } }]) },
  ]) assert.equal(runAnswer([prior, { ...prior, ...last }], "run"), "");
  assert.equal(runAnswer([prior, { ...prior, run_id: "another", content: "Other run" }], "run"), prior.content);
  assert.equal(runAnswer([prior, { ...prior, content: "Revised final finding." },
    { ...prior, content: "", bot_snapshot: "", tool_calls: JSON.stringify([{ id: "jev", function: { name: "review_answer" } }]) }], "run"), "Revised final finding.");
});

test("recorded background learning cannot hide a worker's final answer", () => {
  const final = { role: "assistant", run_id: "run", state: "done", content: "Final source review: receipt needs a repair.", tool_calls: "", bot_snapshot: "{}" };
  const learning = { ...final, content: "", bot_snapshot: JSON.stringify({ id: "reviewer" }),
    tool_calls: JSON.stringify([{ id: "learn_run_reviewer", type: "function", function: { name: "learn_run", arguments: "{}" } }]) };
  const result = { ...final, role: "tool", content: '{"saved":1}', name: "learn_run", tool_call_id: "learn_run_reviewer" };
  assert.equal(runAnswer([final, learning, result], "run"), final.content);
});

// Live ABYSS run, 2026-11-10: in its closing turn (no tools offered) the local worker wrote a tool call as text, and the
// coordinator read raw <function=list_files> markup in every handback.
test("a tool call written as text is left out of the handback; a response made only of one is handed back as no summary", () => {
  const row = { role: "assistant", run_id: "run", state: "done", tool_calls: "", bot_snapshot: "{}" };
  const qwen = "22/23 pass. Only c19 fails at setup step 1.\n\n<tool_call> <function=list_files> <parameter=path> abyss-demo </parameter> </function> </tool_call>";
  assert.equal(runAnswer([{ ...row, content: qwen }], "run"), "22/23 pass. Only c19 fails at setup step 1.");
  assert.equal(runAnswer([{ ...row, content: 'Done.\n<tool_call>\n{"name": "update_plan"' }], "run"), "Done.", "an unclosed call is cut too");
  // Until 2026-11-12 such a response was handed back as it was, so that nothing was invented. The live run of that
  // day showed what the coordinator then reads as the worker's answer after 64 turns: a click that never happened.
  for (const only of ["<tool_call><function=list_files></function></tool_call>", "<tool_call>\n<function=browser>\n<parameter=action>\nclick\n</parameter>\n<parameter=ref>\ne48\n</parameter>\n</function>\n</tool_call>"]) {
    assert.equal(runAnswer([{ ...row, content: only }], "run"), NO_SUMMARY);
  }
  assert.match(NO_SUMMARY, /^\(No summary: .*ran nothing\.\)$/);
});

test("parent cancellation stops every worker", async () => {
  process.env.LLM_TEST_MAX_CONCURRENT_REQUESTS = "3";
  const { temp, provider } = await setup((_body, response) => { response.writeHead(200, { "content-type": "text/event-stream" }); response.write(": fixture waiting\n\n"); });
  const { entry, context } = parent(temp.path);
  const work = delegateTasks(["A", "B"].map(title => ({ title, prompt: title })), context);
  await until(() => provider.requests.length === 2); stopRun(entry.run.id);
  const results = await work; assert.ok(results.every(result => result.status === "stopped"));
  assert.ok(delegatedRuns(entry.run.id).every(run => run.status === "stopped"));
});

test("concurrent delegation batches cannot exceed three live workers, even while existing requests wait", async () => {
  process.env.LLM_TEST_MAX_CONCURRENT_REQUESTS = "3";
  const {temp,provider}=await setup((_body,response)=>{response.writeHead(200,{'content-type':'text/event-stream'});response.write(': still waiting\n\n');});
  const {entry,context}=parent(temp.path);
  const running=delegateTasks(['A','B','C'].map(title=>({title,prompt:title})),context);
  await until(()=>provider.requests.length===3);
  await assert.rejects(delegateTasks([{title:'Fourth',prompt:'Must not start'}],context),/three delegated workers.*concurrently/);
  assert.equal(provider.requests.length,3);stopRun(entry.run.id);
  assert.ok((await running).every(worker=>worker.status==='stopped'));
});

test("parent Stop cancels both an active local worker and a worker queued for its model slot", async () => {
  const { temp, provider } = await setup((_body,response)=>{response.writeHead(200,{'content-type':'text/event-stream'});response.write(': waiting\n\n');});
  const { entry, context } = parent(temp.path);
  const work = delegateTasks(['A','B'].map(title=>({title,prompt:title})),context);
  await until(()=>provider.requests.length===1&&delegatedRuns(entry.run.id).length===2);
  stopRun(entry.run.id);
  assert.ok((await work).every(worker=>worker.status==='stopped'));
  assert.equal(provider.requests.length,1,'The queued worker never reached the server');
  assert.ok(delegatedRuns(entry.run.id).every(run=>run.status==='stopped'));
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
  const later = await delegateTasks([{ title: "Later independent task", prompt: "Continue useful work" }], context);
  assert.equal(later[0].status, "completed");
  assert.equal(delegatedRuns(entry.run.id).length, 7, "Finished workers do not consume concurrent capacity or impose a hidden lifetime cap");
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
  const { listRuns } = await import("../lib/storage/db.ts");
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

// Owner's decision of 2026-11-30 (lib/tools/untrustedContent.ts): the exemption from the scheduled-run rule is the user's.
test("only the task editor's own true lets a task run commands unattended; an edit that does not say so turns it off", async () => {
  await setup();
  assert.equal(task().unattended_commands, 0, "off unless asked for");
  for (const value of [1, "true", "1", {}, null]) assert.equal(task({ unattended_commands: value }).unattended_commands, 0, `${JSON.stringify(value)} is not the checkbox`);
  const request = body => new Request("http://localhost/api/tasks", { method: "POST", headers: { origin: "http://localhost", "content-type": "application/json" }, body: JSON.stringify(body) });
  const draft = { name: "Site refresh", prompt: "Refresh the site and push it.", model: "test-model", endpoint: "test", next_run: Date.now() + 3600000, interval_minutes: 60 };
  const created = await (await POST(request({ action: "create", ...draft, unattended_commands: true }))).json();
  const saved = created.tasks.find(item => item.name === "Site refresh");
  assert.equal(saved.unattended_commands, 1, "the editor's checkbox");
  const edited = await (await POST(request({ action: "update", id: saved.id, ...draft, next_run: saved.next_run, prompt: "Refresh the site." }))).json();
  assert.equal(edited.tasks.find(item => item.id === saved.id).unattended_commands, 0, "a new wording without the checkbox is not exempt");
});
