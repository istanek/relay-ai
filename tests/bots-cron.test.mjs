import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";
import { db, closeDb, createConversation, addMessage, listMessages, getRun, listRuns, listConversations, finishRun } from "../lib/storage/db.ts";
import { getBot, bots, saveBot } from "../lib/team/bots.ts";
import { cronDates, nextCron } from "../lib/team/cronSchedule.ts";
import { createTask, updateTask, changeTask, scheduledTasks, taskHistory, tickTasks, settleTasks, stopScheduler } from "../lib/team/scheduledTasks.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { delegateTasks } from "../lib/team/delegation.ts";
import { asWorker } from "../lib/team/workerPolicy.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { POST as chat } from "../app/api/chat/route.ts";
import { GET as conversation } from "../app/api/conversations/[id]/route.ts";
import { POST as botApi } from "../app/api/bots/route.ts";
import { POST as taskApi } from "../app/api/tasks/route.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { pendingApprovals, decideApproval } from "../lib/tools/toolApprovals.ts";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  stopScheduler(); await settleTasks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkTaskStopped; delete globalThis.sparkTaskJobs;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
});
async function setup(handler = (_body, response) => reply(response, { content: "Fixture complete." })) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close()); useProvider(provider.url);
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  return { temp, provider };
}
const request = (path, body, origin) => new Request(`http://localhost/api/${path}`, { method: "POST", headers: { "content-type": "application/json", ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });
function scheduled(extra = {}) { return createTask({ name: "Cron fixture", prompt: "Do fixture work.", endpoint: "test", model: "test-model", next_run: Date.now(), interval_minutes: 0, bot_id: "researcher", cron: "0 9 * * 1-5", timezone: "Europe/Prague", ...extra }); }
const iso = values => values.map(value => new Date(value).toISOString());
async function until(predicate) { for (let i = 0; i < 400; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw new Error("Condition not reached."); }
async function approveHandoff(entry) {
  await until(() => pendingApprovals(entry.run.conversation_id).some(request => request.tool === "handoff_to_bot"));
  const request = pendingApprovals(entry.run.conversation_id).find(request => request.tool === "handoff_to_bot");
  assert.equal(request.handoff.to.id, request.args.bot_id);
  decideApproval(request.id, entry.run.id, true);
}
function parent(root, id = "spark") {
  const conv = createConversation("Fixture chat", id), entry = beginRun(conv.id, root, "test", "test-model");
  addMessage(conv.id, "user", "Complete this task and use teammates if helpful.", { runId: entry.run.id });
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
  return entry;
}

test("cron preserves weekday wall time across spring and autumn DST", () => {
  assert.deepEqual(iso(cronDates("0 9 * * 1-5", "Europe/Prague", Date.parse("2026-03-27T07:59:00Z"))), ["2026-03-27T08:00:00.000Z", "2026-03-30T07:00:00.000Z", "2026-03-31T07:00:00.000Z"]);
  assert.deepEqual(iso(cronDates("0 9 * * 1-5", "Europe/Prague", Date.parse("2026-10-23T06:59:00Z"))), ["2026-10-23T07:00:00.000Z", "2026-10-26T08:00:00.000Z", "2026-10-27T08:00:00.000Z"]);
  assert.equal(nextCron("*/15 * * * *", "UTC", Date.parse("2026-09-21T10:00:00Z")), Date.parse("2026-09-21T10:15:00Z"));
  assert.equal(nextCron("0 9 1 * 1", "UTC", Date.parse("2026-09-21T09:00:00Z")), Date.parse("2026-09-28T09:00:00Z"), "Standard day-of-month OR day-of-week semantics");
});
test("cron rejects seconds, random expressions, invalid zones and impossible dates", () => {
  for (const expr of ["* * * * * *", "H * * * *", "@daily", "60 9 * * *", "0 9 30 2 *", "0/0 * * * *"]) assert.throws(() => cronDates(expr, "UTC"));
  assert.throws(() => cronDates("0 9 * * *", "Neverland"), /time zone/);
});
test("migration preserves old chats and schedules and assigns Spark ownership", async () => {
  const { temp } = await setup(); process.env.SPARK_CHAT_DB = join(temp.path, "old.db");
  const old = new DatabaseSync(process.env.SPARK_CHAT_DB);
  old.exec("CREATE TABLE conversations(id TEXT PRIMARY KEY,title TEXT NOT NULL,model TEXT DEFAULT '',endpoint TEXT DEFAULT '',created INTEGER,updated INTEGER); INSERT INTO conversations VALUES('old','Keep my chat','','',1,2);"); old.close();
  assert.equal(listConversations()[0].title, "Keep my chat"); assert.equal(listConversations()[0].bot_id, "spark");
  const task = scheduled({ cron: "", bot_id: "spark" }); closeDb();
  assert.equal(scheduledTasks()[0].id, task.id); assert.equal(listConversations()[0].title, "Keep my chat");
});
test("bot profiles persist independently, validate teammates and protect same-origin writes", async () => {
  const { temp } = await setup(); process.env.SPARK_CHAT_DB = join(temp.path, "bots.db");
  saveBot({ ...getBot("coder"), name: "Builder", endpoint: "test", model: "code-model", teammates: ["reviewer"], handoffs: false });
  const created = saveBot({ ...getBot(), id: "", name: "Planner", teammates: ["coder"] });
  closeDb(); assert.equal(getBot("coder").model, "code-model"); assert.equal(getBot().model, ""); assert.equal(getBot(created.id).name, "Planner");
  assert.throws(() => saveBot({ ...getBot(), teammates: ["missing"] }), /teammates/);
  assert.throws(() => saveBot({ ...getBot(), endpoint: "test", model: "" }), /both/);
  assert.throws(() => saveBot({ ...getBot(), color: "red;url" }), /color/);
  assert.equal((await botApi(request("bots", { ...getBot(), name: "Injected" }, "https://evil.test"))).status, 403);
  const updated = await botApi(request("bots", { action: "model", id: "coder", endpoint: "test", model: "new-model" }));
  assert.equal(updated.status, 200); assert.equal(getBot("coder").name, "Builder"); assert.equal(getBot("coder").handoffs, false);
});
test("direct bot chat uses its configured model, personality and durable author snapshot", async () => {
  const { provider } = await setup(); saveBot({ ...getBot("coder"), model: "code-model", endpoint: "test" });
  const conv = createConversation("Coding fixture", "coder");
  const response = await chat(request("chat", { conversationId: conv.id, message: { content: "Please implement the fixture." }, endpoint: "missing", model: "wrong-model" }));
  assert.equal(response.status, 200); await response.text();
  assert.equal(provider.requests[0].model, "code-model"); assert.match(JSON.stringify(provider.requests[0].messages), /practical engineering partner/);
  saveBot({ ...getBot("coder"), name: "Changed" });
  const data = await (await conversation(new Request("http://localhost/"), { params: Promise.resolve({ id: conv.id }) })).json();
  assert.equal(data.messages.find(item => item.role === "assistant" && item.content)?.bot.name, "Forge");
  assert.equal(data.conversation.bot_id, "coder");
});
test("handoff switches model and personality, retains context and survives reopening", async () => {
  const { temp, provider } = await setup((_body, response) => reply(response, { content: "Passing this to Forge.", calls: [{ name: "handoff_to_bot", args: { bot_id: "coder", reason: "Implementation needs an engineer." } }] }));
  const teammate = await fakeProvider((body, response) => {
    assert.equal(body.model, "code-model"); assert.match(JSON.stringify(body.messages), /practical engineering partner/); assert.match(JSON.stringify(body.messages), /Complete this task/);
    reply(response, { content: "Forge finished the work." });
  });
  cleanups.push(() => teammate.close());
  Object.assign(process.env, { LLM_ENDPOINTS: "test,peer", LLM_PEER_URL: teammate.url, LLM_PEER_TYPE: "openai", LLM_PEER_LABEL: "Teammate provider" });
  saveBot({ ...getBot("coder"), model: "code-model", endpoint: "peer" });
  const entry = parent(temp.path), events = [];
  const work = executeRun(entry, event => events.push(event));
  await approveHandoff(entry); await work;
  assert.equal(provider.requests.length, 1); assert.equal(teammate.requests.length, 1); assert.equal(getRun(entry.run.id).status, "completed");
  assert.equal(events.find(event => event.type === "handoff").handoff.to.name, "Forge");
  const data = await (await conversation(new Request("http://localhost/"), { params: Promise.resolve({ id: entry.run.conversation_id }) })).json();
  const authored = data.messages.filter(item => item.role === "assistant" && item.content);
  assert.deepEqual(authored.map(item => item.bot.id), ["spark", "coder"]); assert.equal(authored[0].handoff.to.id, "coder");
  assert.equal(data.conversation.bot_id, "coder", "Approved handoff moves the active chat to its recipient");
  assert.match(JSON.parse(getRun(entry.run.id).stats).model, /code-model/);
});
test("disabled or disallowed handoffs and mixed action batches do not transfer responsibility", async () => {
  for (const mode of ["disabled", "disallowed", "batch"]) {
    const { temp, provider } = await setup((_body, response, count) => count === 1 ? reply(response, { calls: [{ name: "handoff_to_bot", args: { bot_id: "coder", reason: "Please take over." } }, ...(mode === "batch" ? [{ name: "list_files", args: {} }] : [])] }) : reply(response, { content: "Handled by Spark." }));
    saveBot({ ...getBot(), handoffs: mode !== "disabled", teammates: mode === "disallowed" ? [] : ["coder"] });
    const entry = parent(temp.path); await executeRun(entry);
    assert.equal(getRun(entry.run.id).status, "completed");
    const result = listMessages(entry.run.conversation_id).find(item => item.name === "handoff_to_bot"); assert.equal(result.state, "error");
    assert.ok(provider.requests.every(body => body.model === "test-model")); closeDb();
  }
});
test("handoff loops are bounded independently of the run step limit", async () => {
  const { temp } = await setup((body, response, count) => {
    if (count <= 5) return reply(response, { calls: [{ name: "handoff_to_bot", args: { bot_id: count % 2 ? "coder" : "spark", reason: "Fixture transfer." } }] });
    reply(response, { content: "No more transfers." });
  });
  const entry = parent(temp.path), work = executeRun(entry);
  for (let i = 0; i < 4; i++) await approveHandoff(entry);
  await work;
  const transfers = listMessages(entry.run.conversation_id).filter(item => item.name === "handoff_to_bot");
  assert.equal(transfers.filter(item => item.state === "done").length, 4); assert.match(transfers.at(-1).content, /Four handoffs/);
});
test("delegated teammate uses its model, returns evidence, enforces roster and worker restrictions", async () => {
  const { temp, provider } = await setup(); saveBot({ ...getBot("reviewer"), endpoint: "test", model: "review-model" });
  const entry = parent(temp.path), context = { runId: entry.run.id, conversationId: entry.run.conversation_id, workspace: temp.path, signal: entry.controller.signal };
  const result = await delegateTasks([{ title: "Review", prompt: "Review the evidence.", bot_id: "reviewer" }], context);
  assert.equal(provider.requests[0].model, "review-model"); assert.equal(result[0].bot.name, "Sage");
  assert.ok(!provider.requests[0].tools.some(tool => ["handoff_to_bot", "write_file", "delegate_tasks"].includes(tool.function.name)));
  await asWorker(() => assert.rejects(executeTool("handoff_to_bot", { bot_id: "spark", reason: "Escape" }, context), /only read and search/));
  await assert.rejects(delegateTasks([{ title: "No", prompt: "No", bot_id: "reviewer" }], { ...context, bot: { ...getBot(), teammates: [] } }), /allowed teammate/);
  await delegateTasks([{ title: "Inherited model", prompt: "Use the captured run model." }], { ...context, model: "captured-schedule-model", bot: { ...getBot(), model: "later-profile-model", endpoint: "test" } });
  assert.equal(provider.requests.at(-1).model, "captured-schedule-model", "Unnamed workers inherit the running model, including a schedule override");
});
test("Stop after handoff cancels Ask approval without writing", async () => {
  const { temp } = await setup((_body, response, count) => reply(response, { calls: count === 1 ? [{ name: "handoff_to_bot", args: { bot_id: "coder", reason: "Build the fixture." } }] : [{ name: "write_file", args: { path: "blocked.txt", content: "No", expected_hash: "" } }] }));
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
  const entry = parent(temp.path), work = executeRun(entry);
  await approveHandoff(entry);
  await until(() => pendingApprovals(entry.run.conversation_id).length); stopRun(entry.run.id); await work;
  assert.equal(getRun(entry.run.id).status, "stopped"); assert.equal(existsSync(join(temp.path, "blocked.txt")), false);
});
test("cron coalesces offline occurrences, prevents duplicates and keeps bot ownership", async () => {
  const { provider } = await setup(); const task = scheduled(), future = task.next_run + 10 * 86400000;
  tickTasks(future); tickTasks(future); await settleTasks(); tickTasks(future); await settleTasks();
  assert.equal(provider.requests.length, 1); assert.equal(taskHistory(task.id).length, 1);
  const saved = scheduledTasks()[0]; assert.equal(saved.enabled, 1); assert.equal(saved.next_run, nextCron(task.cron, task.timezone, future));
  assert.equal(listConversations()[0].bot_id, "researcher");
});
test("manual cron run preserves next occurrence and pause; editing preserves workspace and history", async () => {
  const { temp, provider } = await setup(); process.env.SPARK_CHAT_DB = join(temp.path, "cron.db");
  const task = scheduled(); changeTask(task.id, "pause"); changeTask(task.id, "run"); closeDb();
  assert.throws(() => updateTask(task.id, { ...task, name: "Cannot edit queued" }), /cancel/);
  tickTasks(); await settleTasks(); assert.equal(provider.requests.length, 1);
  let saved = scheduledTasks()[0]; assert.equal(saved.enabled, 0); assert.equal(saved.next_run, task.next_run);
  process.env.AGENT_WORKSPACE = join(temp.path, "other");
  updateTask(task.id, { ...saved, name: "Edited", prompt: "New instructions", model: "other-model" });
  saved = scheduledTasks()[0]; assert.equal(saved.workspace, temp.path); assert.equal(saved.next_run, task.next_run); assert.equal(saved.enabled, 0); assert.equal(taskHistory(task.id).length, 1);
  updateTask(task.id, { ...saved, cron: "0 15 * * *", timezone: "UTC" }); closeDb();
  saved = scheduledTasks()[0]; assert.equal(new Date(saved.next_run).getUTCHours(), 15); assert.equal(saved.name, "Edited");
  changeTask(task.id, "resume"); assert.equal(scheduledTasks()[0].enabled, 1);
});
test("cron preview has no scheduling side effects, validates requests, and edits reject running tasks", async () => {
  let release; const gate = new Promise(resolve => release = resolve);
  const { provider } = await setup(async (_body, response) => { await gate; reply(response, { content: "Done" }); });
  const preview = await taskApi(request("tasks", { action: "preview", cron: "0 9 * * *", timezone: "UTC" })); assert.equal(preview.status, 200); assert.equal(scheduledTasks().length, 0); assert.equal(provider.requests.length, 0);
  assert.throws(() => scheduled({ interval_minutes: 60 }), /either/);
  assert.equal((await taskApi(request("tasks", { action: "preview", cron: "0 9 * * *", timezone: "UTC" }, "https://evil.test"))).status, 403);
  const task = scheduled(); tickTasks(task.next_run); await until(() => provider.requests.length);
  try { assert.throws(() => updateTask(task.id, { ...task, name: "Running" }), /Stop/); } finally { release(); await settleTasks(); }
});
