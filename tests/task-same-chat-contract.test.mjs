// What a chat holds of its task besides the messages: the plan, the contract and the saved verification (agent_state
// in lib/storage/db.ts), each read by the chat and not by the task. Completion and the receipt read the contract and
// the saved verification (lib/agent/runLoopCompletion.ts, lib/storage/receipts.ts); the plan they do not read, it is
// told to the next run in its context block, as the contract is (lib/prompt/runContext.ts). A new task in a chat that
// exists starts without them, whoever starts it: a new message by the user, or the scheduler for a task that runs in
// that chat (beginTaskInChat in lib/team/taskCoordinator.ts). A continuation keeps the plan and the contract, and its
// checks run again: Continue in the chat, and the scheduler's own continuation of an occurrence. In every case the
// chat's messages stay.
//
// Review of 2026-12-18, finding 5: the scheduler did not start a new task that way. A scheduled task in a chat whose
// earlier task was left unfinished asked "Kolik je 6 × 7?", the model answered 42, and the run was checked against the
// earlier task's file and ended needing review after three model calls.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { addMessage, closeDb, createConversation, db, finishRun, getAgentState, getRun, listMessages, listRuns, runContextBlocks, savePlan } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { RUN_CONTEXT_LABEL } from "../lib/prompt/runContext.ts";
import { defineContract } from "../lib/harness/contract.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { verificationWithSourcesIsCurrent } from "../lib/review/artifactVerification.ts";
import { getBot } from "../lib/team/bots.ts";
import { recordTaskContract, taskContext } from "../lib/team/taskCoordinator.ts";
import { changeTask, createTask, scheduledTasks, settleTasks, stopScheduler, tickTasks } from "../lib/team/scheduledTasks.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { decideApproval, pendingApprovals } from "../lib/tools/toolApprovals.ts";
import { POST as postChat } from "../app/api/chat/route.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  stopScheduler(); await settleTasks();
  for (const done of cleanups.splice(0).reverse()) await done();
  closeDb();
  for (const key of ["sparkTaskStopped", "sparkTaskJobs", "sparkToolApprovals", "sparkTaskContinueSeen", "sparkTaskNoContinue"]) delete globalThis[key];
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
/** A profile of its own and a scripted model: `model(count)` is the answer to the count-th request, a text or what reply takes. */
async function setup(model) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider((_body, response, count) => {
    const next = model(count);
    reply(response, typeof next === "string" ? { content: next } : next);
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url);
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  return { provider, temp };
}
/** The earlier task of these chats: a file with the quarter's totals, which nobody writes unless a test does. */
const REPORT = { objective: "Write the quarter's report", requirements: [{ requirement: "report.txt holds the totals", kind: "artifact",
  checks: [{ kind: "file_contains", target: "report.txt", expected: "Total: 1200", description: "report.txt holds the totals" }] }] };
const REQUEST = "Write report.txt with the quarter's totals.", PLAN = [{ step: "Write report.txt", status: "in_progress" }];
const QUESTION = "Kolik je 6 × 7?";
/** What a chat holds of its task besides the messages. */
const state = chat => { const { plan, contract, verification } = getAgentState(chat.id); return { plan, contract, verification }; };
const NONE = { plan: [], contract: null, verification: null };
const context = (chat, entry, temp, botId) => ({ conversationId: chat.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal,
  bot: getBot(botId), endpoint: "test", model: "fixture" });
/** In a running run: the task's contract is recorded, its plan saved, and its checks run, which fail because the file is not there. */
async function leaveUnfinished(chat, entry, temp, botId) {
  recordTaskContract(entry.run.id, defineContract(REPORT, null, { runId: entry.run.id, policy: { allowCommands: true }, frozen: false }).contract, {}, botId);
  savePlan(chat.id, PLAN);
  assert.equal((await executeTool("verify_task", {}, context(chat, entry, temp, botId))).result.passed, false);
}
/**
 * A chat whose task was left unfinished: its contract asks for report.txt with the totals, the file was never written,
 * and the failed checks are saved. Returns the chat, its run, the chat's messages and what it holds of the task then.
 */
async function unfinishedChat(temp, botId = "researcher") {
  const chat = createConversation("Report", botId), entry = beginRun(chat.id, temp.path, "test", "fixture");
  addMessage(chat.id, "user", REQUEST, { runId: entry.run.id });
  await leaveUnfinished(chat, entry, temp, botId);
  addMessage(chat.id, "assistant", "I have not written report.txt yet.", { runId: entry.run.id });
  finishRun(entry.run.id, "needs_review", "Failed checks: report.txt holds the totals."); entry.dispose();
  const left = state(chat);
  assert.ok(left.contract && left.verification?.passed === false, "the unfinished task's contract and failed checks are in the chat");
  assert.deepEqual(left.plan, PLAN);
  return { chat, run: getRun(entry.run.id), rows: listMessages(chat.id), left };
}
const told = request => JSON.stringify(request.messages);
const rowsOf = (chat, run) => listMessages(chat.id).filter(row => row.run_id === run.id);
/** The checks that ran in a run: its verify_task results, as the chat keeps them. */
const checksIn = (chat, run) => rowsOf(chat, run).filter(row => row.role === "tool" && row.name === "verify_task");
const answerOf = (chat, run) => rowsOf(chat, run).filter(row => row.role === "assistant" && row.content).at(-1)?.content;
const taskOf = run => taskContext(run.id).taskId;
const post = body => postChat(new Request("http://localhost/api/chat", { method: "POST",
  body: JSON.stringify({ endpoint: "test", model: "fixture", ...body }) }));
const stored = task => scheduledTasks().find(item => item.id === task.id);
/** One occurrence of `task` to its end: the one that is due, or one started by hand as Run now does. Returns its run. */
async function occurrence(task, due = false) {
  if (!due) changeTask(task.id, "run");
  tickTasks(Date.now()); await settleTasks();
  return getRun(stored(task).last_run);
}
/** What the run's receipt says of a contract: its objective, the contract and the checks' result. */
const receiptOf = run => { const { objective, contract, verification } = JSON.parse(getRun(run.id).receipt); return { objective, contract, verification }; };
/** The run's context block: what the app tells the run's model about its task, once, before the run's first row (lib/prompt/runContext.ts). */
const blockOf = run => runContextBlocks(run.conversation_id).get(run.id) ?? "";
const sentBlock = (request, block) => request.messages.some(message => typeof message.content === "string"
  && message.content.startsWith(RUN_CONTEXT_LABEL) && message.content.includes(block));
/** How a block opens the contract and the plan it carries. */
const CONTRACT_TOLD = "Task contract (agent-proposed interpretation", PLAN_TOLD = "Plan at the start of this run";

test("a scheduled task in a chat whose earlier task was left unfinished answers its own question and is not checked against that task's file", async () => {
  const { provider, temp } = await setup(() => "42");
  const { chat, run: earlier, rows } = await unfinishedChat(temp);
  // What a bot's schedule_task with in_this_chat creates: a task that runs once, in this chat.
  const task = createTask({ name: "Sum", prompt: QUESTION, endpoint: "test", model: "fixture", next_run: Date.now() - 10, interval_minutes: 0,
    bot_id: "researcher" }, chat.id);
  const run = await occurrence(task, true);
  assert.equal(run.conversation_id, chat.id);
  assert.deepEqual([run.status, run.error, provider.requests.length], ["completed", "", 1], "one model call ends it");
  assert.equal(answerOf(chat, run), "42");
  assert.deepEqual(checksIn(chat, run), [], "the earlier task's checks did not run for it");
  assert.deepEqual(state(chat), NONE, "the plan, the contract and the saved checks were the earlier task's");
  assert.deepEqual(receiptOf(run), { objective: "", contract: null, verification: null }, "and its receipt does not show them as its own");
  assert.notEqual(taskOf(run), taskOf(earlier), "it is a task of its own");
  // The chat itself is whole: every earlier message is stored, and was before the run.
  assert.deepEqual(listMessages(chat.id).slice(0, rows.length), rows);
  assert.ok(told(provider.requests[0]).includes(REQUEST) && told(provider.requests[0]).includes("I have not written report.txt yet."));
  assert.equal(rowsOf(chat, run).find(row => row.role === "user").content, QUESTION);
});

test("the model of a scheduled run in a chat that exists is told neither the earlier task's contract nor its plan as its own; a Continue is told both", async () => {
  const { provider, temp } = await setup(() => "42");
  const { chat } = await unfinishedChat(temp);
  const task = createTask({ name: "Sum", prompt: QUESTION, endpoint: "test", model: "fixture", next_run: Date.now() - 10, interval_minutes: 0,
    bot_id: "researcher" }, chat.id);
  const run = await occurrence(task, true), block = blockOf(run);
  assert.ok(block && sentBlock(provider.requests[0], block), "the run's context block is what its model was sent");
  assert.ok(!block.includes(CONTRACT_TOLD) && !block.includes(PLAN_TOLD), block);
  // The earlier task reaches the model as the chat's history and nowhere as a contract or a plan.
  assert.ok(!told(provider.requests[0]).includes(CONTRACT_TOLD) && !told(provider.requests[0]).includes(PLAN_TOLD));
  assert.ok(told(provider.requests[0]).includes(REQUEST));

  // A continuation is told both, because they are its own task's.
  const other = await unfinishedChat(temp), used = provider.requests.length;
  const response = await post({ conversationId: other.chat.id, resume: true, message: { content: "Continue" } });
  assert.equal(response.status, 200); await response.text();
  const kept = blockOf(listRuns(other.chat.id).at(-1));
  assert.ok(kept && sentBlock(provider.requests[used], kept));
  assert.ok(kept.includes(CONTRACT_TOLD) && kept.includes("report.txt holds the totals"), kept);
  assert.ok(kept.includes(`${PLAN_TOLD} (later update_plan calls supersede it):\n${JSON.stringify(PLAN)}`), kept);
});

async function pending(id) {
  for (let i = 0; i < 400; i++) { const result = pendingApprovals(id)[0]; if (result) return result; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw new Error("No approval requested");
}
/** The scheduler is driven by hand here: the tool starts its timer, which is stopped, and a tick is allowed again. */
const byHand = () => { stopScheduler(); delete globalThis.sparkTaskStopped; };

test("a bot that comes back to its own chat is not held to the task it scheduled the follow-up from", async () => {
  const { provider, temp } = await setup(() => "They have not replied yet.");
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto", maxRunSeconds: 30 });
  const chat = createConversation("Vendor", "spark"), entry = beginRun(chat.id, temp.path, "test", "fixture");
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); });
  addMessage(chat.id, "user", `${REQUEST} Check tomorrow whether the vendor replied.`, { runId: entry.run.id });
  await leaveUnfinished(chat, entry, temp, "spark");
  // The bot schedules its return with the tool, and the user confirms it on the card.
  const followUp = { name: "Vendor reply", prompt: "Check whether the vendor replied about the invoice and report.", start_at: "now", in_this_chat: true };
  const action = executeTool("schedule_task", followUp, context(chat, entry, temp, "spark"));
  decideApproval((await pending(chat.id)).id, entry.run.id, true);
  await action;
  byHand();
  finishRun(entry.run.id, "needs_review", "Failed checks: report.txt holds the totals."); entry.dispose();
  const rows = listMessages(chat.id), [task] = scheduledTasks();
  assert.deepEqual([task.same_chat, task.chat_id, task.interval_minutes], [1, chat.id, 0]);
  assert.ok(state(chat).contract && state(chat).verification?.passed === false, "the bot's own task left its contract and failed checks in the chat");

  const run = await occurrence(task, true);
  assert.equal(run.conversation_id, chat.id);
  assert.deepEqual([run.status, run.error, provider.requests.length], ["completed", "", 1], "one model call ends it");
  assert.equal(answerOf(chat, run), "They have not replied yet.");
  assert.deepEqual(checksIn(chat, run), []);
  assert.deepEqual(state(chat), NONE);
  assert.deepEqual(listMessages(chat.id).slice(0, rows.length), rows, "every earlier message is still in the chat");
  assert.ok(told(provider.requests[0]).includes(REQUEST) && told(provider.requests[0]).includes(followUp.prompt), "and before the run");
});

test("the second occurrence of a repeating task in one chat is not held to the contract the first one recorded", async () => {
  let number = 1;
  // The first occurrence records a contract about a file and never writes it; every other request is answered in words.
  const { provider } = await setup(count => count === 1 ? { calls: [{ name: "set_task_contract", args: REPORT }] } : `Report ${number}.`);
  const task = createTask({ name: "Goal", prompt: "Move the migration on and report what changed.", endpoint: "test", model: "fixture",
    next_run: Date.now() - 10, interval_minutes: 60, bot_id: "researcher", same_chat: true });
  const first = await occurrence(task, true), chat = { id: first.conversation_id };
  assert.equal(first.status, "needs_review", first.error);
  assert.match(first.error, /report\.txt holds the totals/);
  assert.deepEqual(state(chat).contract?.requirements.map(item => item.text), ["report.txt holds the totals"]);
  assert.ok(checksIn(chat, first).length >= 1, "the first occurrence was checked against its own contract");
  assert.equal(state(chat).verification?.passed, false);
  const rows = listMessages(chat.id), used = provider.requests.length;

  number = 2;
  const second = await occurrence(task);
  assert.equal(second.conversation_id, chat.id);
  assert.deepEqual([second.status, second.error, provider.requests.length - used], ["completed", "", 1], "one model call ends the second occurrence");
  assert.equal(answerOf(chat, second), "Report 2.");
  assert.deepEqual(checksIn(chat, second), []);
  assert.deepEqual(state(chat), NONE);
  assert.notEqual(taskOf(second), taskOf(first), "each occurrence is a task of its own");
  assert.deepEqual(listMessages(chat.id).slice(0, rows.length), rows, "what the first occurrence said and did is still in the chat");
  assert.ok(told(provider.requests.at(-1)).includes("Report 1."), "and before the second");
});

test("a new message by the user starts a new task in the same way: the earlier task's plan, contract and checks go, the messages stay", async () => {
  const { provider, temp } = await setup(() => "42");
  const { chat, run: earlier, rows } = await unfinishedChat(temp);
  const response = await post({ conversationId: chat.id, message: { content: QUESTION } });
  assert.equal(response.status, 200); await response.text();
  const run = listRuns(chat.id).at(-1);
  assert.deepEqual([run.status, run.error, provider.requests.length], ["completed", "", 1], "one model call ends it");
  assert.equal(answerOf(chat, run), "42");
  assert.deepEqual(checksIn(chat, run), [], "the earlier task's checks did not run for it");
  assert.deepEqual(state(chat), NONE);
  assert.notEqual(taskOf(run), taskOf(earlier), "it is a task of its own");
  assert.deepEqual(listMessages(chat.id).slice(0, rows.length), rows, "every earlier message is still in the chat");
  assert.ok(told(provider.requests[0]).includes(REQUEST) && told(provider.requests[0]).includes("I have not written report.txt yet."), "and before the run");
});

test("Continue in the chat is the same task: it keeps the plan and the contract, and its checks run again on the original contract", async () => {
  const { provider, temp } = await setup(() => "The report is written.");
  const { chat, run: earlier, rows, left } = await unfinishedChat(temp);
  // The file is still missing: the continued run is held to the original contract.
  let response = await post({ conversationId: chat.id, resume: true, message: { content: "Continue" } });
  assert.equal(response.status, 200); await response.text();
  const held = listRuns(chat.id).at(-1);
  assert.equal(held.status, "needs_review");
  assert.match(held.error, /report\.txt holds the totals/);
  assert.equal(taskOf(held), taskOf(earlier));
  assert.equal(checksIn(chat, held)[0].tool_call_id, `resume_verify_${held.id}`, "the saved checks ran before the model spoke");
  assert.deepEqual([state(chat).contract, state(chat).plan], [left.contract, PLAN]);
  assert.equal(state(chat).verification.passed, false);

  // The user writes the file: the next Continue passes the same checks and completes.
  writeFileSync(join(temp.path, "report.txt"), "Total: 1200\n");
  const used = provider.requests.length;
  response = await post({ conversationId: chat.id, resume: true, message: { content: "Continue" } });
  assert.equal(response.status, 200); await response.text();
  const done = listRuns(chat.id).at(-1);
  assert.deepEqual([done.status, done.error, provider.requests.length - used], ["completed", "", 1]);
  assert.equal(taskOf(done), taskOf(earlier));
  assert.deepEqual([state(chat).contract, state(chat).plan], [left.contract, PLAN]);
  const verification = state(chat).verification;
  assert.equal(verification.passed, true);
  assert.deepEqual(verification.results.map(result => [result.check.target, result.passed]), [["report.txt", true]]);
  assert.deepEqual(listMessages(chat.id).slice(0, rows.length), rows, "every earlier message is still in the chat");
});

test("the scheduler's own continuation of an occurrence is the same task and is checked against the occurrence's contract", async () => {
  const { provider, temp } = await setup(() => "The report is written.");
  saveHarnessSettings({ ...harnessSettings(), continueUnattendedRuns: true });
  const task = createTask({ name: "Report", prompt: REQUEST, endpoint: "test", model: "fixture", next_run: Date.now() + 3_600_000, interval_minutes: 60,
    bot_id: "researcher" });
  // An occurrence as the scheduler claims it, which recorded its contract and was interrupted before it wrote the file.
  const chat = createConversation(`Task: ${task.name}`, "researcher"), entry = beginRun(chat.id, temp.path, "test", "fixture");
  addMessage(chat.id, "user", task.prompt, { runId: entry.run.id });
  db().prepare("INSERT INTO scheduled_task_runs VALUES (?,?)").run(task.id, entry.run.id);
  db().prepare("UPDATE scheduled_tasks SET active_run=?,last_run=? WHERE id=?").run(entry.run.id, entry.run.id, task.id);
  await leaveUnfinished(chat, entry, temp, "researcher");
  finishRun(entry.run.id, "interrupted", "The app stopped during this run."); entry.dispose();
  const left = state(chat), rows = listMessages(chat.id);
  writeFileSync(join(temp.path, "report.txt"), "Total: 1200\n");

  tickTasks(0); await settleTasks();
  const [first, continued] = listRuns(chat.id);
  assert.equal(first.id, entry.run.id);
  assert.deepEqual([continued.status, continued.error, provider.requests.length], ["completed", "", 1]);
  assert.equal(taskOf(continued), taskOf(first), "another attempt of the same task");
  assert.equal(checksIn(chat, continued)[0].tool_call_id, `resume_verify_${continued.id}`, "the saved checks ran before the model spoke");
  assert.deepEqual([state(chat).contract, state(chat).plan], [left.contract, PLAN]);
  assert.deepEqual(state(chat).verification.results.map(result => [result.check.target, result.passed]), [["report.txt", true]]);
  assert.deepEqual(listMessages(chat.id).slice(0, rows.length), rows, "every earlier message is still in the chat");
});

/**
 * The task of these chats with its file written: in a running run its contract is recorded, its plan saved and its checks
 * run, which pass. The app then ends before the answer. Returns what the chat holds of the task, whose saved checks are
 * current: nothing has changed since they ran, so they run again only where a continuation clears them.
 */
async function interruptedAfterItsChecksPassed(chat, entry, temp, botId) {
  recordTaskContract(entry.run.id, defineContract(REPORT, null, { runId: entry.run.id, policy: { allowCommands: true }, frozen: false }).contract, {}, botId);
  savePlan(chat.id, PLAN);
  writeFileSync(join(temp.path, "report.txt"), "Total: 1200\n");
  assert.equal((await executeTool("verify_task", {}, context(chat, entry, temp, botId))).result.passed, true);
  finishRun(entry.run.id, "interrupted", "The app stopped during this run."); entry.dispose();
  assert.equal(await verificationWithSourcesIsCurrent(chat.id, temp.path), true, "the saved checks passed and are current");
  return state(chat);
}
/** That a continuation ran the task's checks again before its model spoke, and what the chat holds of the task afterwards. */
function assertCheckedAgain(chat, run, left) {
  assert.equal(checksIn(chat, run)[0]?.tool_call_id, `resume_verify_${run.id}`, "the checks ran again before the model spoke");
  const now = state(chat);
  assert.deepEqual([now.contract, now.plan], [left.contract, PLAN], "the plan and the contract stay");
  assert.deepEqual(now.verification.results.map(result => [result.check.target, result.passed]), [["report.txt", true]]);
  assert.ok(now.verification.checkedAt >= run.started && left.verification.checkedAt <= run.started, "the saved result is the continuation's own");
}

test("Continue in the chat runs the task's checks again although the saved ones passed and nothing has changed since", async () => {
  const { provider, temp } = await setup(() => "The report is written.");
  const chat = createConversation("Report", "researcher"), entry = beginRun(chat.id, temp.path, "test", "fixture");
  addMessage(chat.id, "user", REQUEST, { runId: entry.run.id });
  const left = await interruptedAfterItsChecksPassed(chat, entry, temp, "researcher");
  const response = await post({ conversationId: chat.id, resume: true, message: { content: "Continue" } });
  assert.equal(response.status, 200); await response.text();
  const run = listRuns(chat.id).at(-1);
  assert.deepEqual([run.status, run.error, provider.requests.length], ["completed", "", 1]);
  assert.equal(taskOf(run), taskOf(entry.run));
  assertCheckedAgain(chat, run, left);
});

test("the scheduler's own continuation of an occurrence runs its checks again in the same way", async () => {
  const { provider, temp } = await setup(() => "The report is written.");
  saveHarnessSettings({ ...harnessSettings(), continueUnattendedRuns: true });
  const task = createTask({ name: "Report", prompt: REQUEST, endpoint: "test", model: "fixture", next_run: Date.now() + 3_600_000, interval_minutes: 60,
    bot_id: "researcher" });
  // An occurrence as the scheduler claims it.
  const chat = createConversation(`Task: ${task.name}`, "researcher"), entry = beginRun(chat.id, temp.path, "test", "fixture");
  addMessage(chat.id, "user", task.prompt, { runId: entry.run.id });
  db().prepare("INSERT INTO scheduled_task_runs VALUES (?,?)").run(task.id, entry.run.id);
  db().prepare("UPDATE scheduled_tasks SET active_run=?,last_run=? WHERE id=?").run(entry.run.id, entry.run.id, task.id);
  const left = await interruptedAfterItsChecksPassed(chat, entry, temp, "researcher");

  tickTasks(0); await settleTasks();
  const [first, continued] = listRuns(chat.id);
  assert.equal(first.id, entry.run.id);
  assert.deepEqual([continued.status, continued.error, provider.requests.length], ["completed", "", 1]);
  assert.equal(taskOf(continued), taskOf(first), "another attempt of the same task");
  assertCheckedAgain(chat, continued, left);
});

// The other side of a new task in a chat: the chat holds one task's plan, contract and checks, so the task before it
// cannot be continued any more (HARNESS.md, section 15). FEATURES.md tells the user so.
test("a task left unfinished in a chat is over once a scheduled run starts there: Continue then continues the scheduled run", async () => {
  const { provider, temp } = await setup(() => "42");
  const { chat, run: earlier } = await unfinishedChat(temp);
  const task = createTask({ name: "Sum", prompt: QUESTION, endpoint: "test", model: "fixture", next_run: Date.now() - 10, interval_minutes: 0,
    bot_id: "researcher" }, chat.id);
  const run = await occurrence(task, true), used = provider.requests.length;
  const response = await post({ conversationId: chat.id, resume: true, message: { content: "Continue" } });
  assert.equal(response.status, 200); await response.text();
  const continued = listRuns(chat.id).at(-1);
  assert.equal(taskOf(continued), taskOf(run), "Continue continues the chat's newest run, the scheduled one");
  assert.notEqual(taskOf(continued), taskOf(earlier));
  assert.deepEqual([continued.status, continued.error, provider.requests.length - used], ["completed", "", 1]);
  assert.deepEqual(checksIn(chat, continued), [], "the earlier task's checks do not run for it");
  assert.deepEqual(state(chat), NONE);
  // What the earlier task had to deliver stays recorded with that task.
  assert.equal(db().prepare("SELECT count(*) AS n FROM task_contracts WHERE task_id=?").get(taskOf(earlier)).n, 1);
});
