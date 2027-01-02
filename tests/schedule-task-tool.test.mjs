import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { addMessage, createConversation, closeDb, finishRun, getRun } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { executeTool, availableTools } from "../lib/tools/tools.ts";
import { STAGE_LABELS } from "../lib/tools/toolMetadata.ts";
import { pendingApprovals, decideApproval } from "../lib/tools/toolApprovals.ts";
import { changeTask, createTask, scheduledTasks, stopScheduler, settleTasks, updateTask } from "../lib/team/scheduledTasks.ts";
import { approvalCard } from "../lib/integrations/telegramApprovals.ts";
import { nextCron } from "../lib/team/cronSchedule.ts";
import { asWorker } from "../lib/team/workerPolicy.ts";
import { describeTiming } from "../lib/team/agentScheduling.ts";
import { GET } from "../app/api/tool-approvals/route.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  stopScheduler(); await settleTasks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkToolApprovals; delete globalThis.sparkTaskStopped; delete globalThis.sparkTaskJobs;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
// Auto mode: a schedule still asks, because it outlives the run.
function setup(botId = "spark") {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), IMAGE_GENERATOR_ENDPOINT: "" });
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto", maxRunSeconds: 30 });
  const conv = createConversation("Schedules", botId), entry = beginRun(conv.id, temp.path, "test", "test-model");
  cleanups.push(() => { if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); } entry.dispose(); });
  return { entry, conv, context: { conversationId: conv.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal, bot: getBot(botId), endpoint: "test", model: "test-model" } };
}
async function pending(id) { for (let i = 0; i < 400; i++) { const result = pendingApprovals(id)[0]; if (result) return result; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error("No approval requested"); }
const hourly = { name: "Hourly X check", prompt: "Check X.com for NVIDIA news from the last hour and summarize it in Czech with sources.", every_minutes: 60 };

function existing(overrides = {}) {
  return createTask({ name: hourly.name, prompt: hourly.prompt, model: "fixture", endpoint: "test", next_run: Date.now() + 3_600_000,
    interval_minutes: 60, ...overrides });
}

test("Spark finds the saved task and updates it with one desktop or Telegram approval, preserving its identity and settings", async () => {
  const { entry, conv, context } = setup();
  const original = existing({ trigger_folder: ".", same_chat: true, last_report: true });
  changeTask(original.id, "pause");
  addMessage(conv.id, "user", "Uprav mi ten task a posuň ho na devátou.", { runId: entry.run.id });
  const schema = availableTools(context.bot, conv.id).find(tool => tool.function.name === "schedule_task");
  assert.ok(schema.function.parameters.properties.action.enum.includes("update"));
  const call = args => executeTool("schedule_task", args, context);
  const { result: list } = await call({ action: "list" });
  assert.deepEqual(list.tasks.map(task => task.id), [original.id]);
  assert.equal(list.tasks[0].prompt, undefined);
  const { result: got } = await call({ action: "get", task_id: original.id });
  assert.equal(got.task.prompt, original.prompt);
  await assert.rejects(call({ ...hourly, name: "Another name" }), /edit request/);
  const updating = call({ action: "update", task_id: original.id, cron: "0 9 * * *", timezone: "Europe/Prague", prompt: "Report on chips." });
  const request = await pending(conv.id);
  assert.deepEqual(request.schedule.edit.changes, ["instructions", "schedule"]);
  assert.equal(request.schedule.edit.paused, true);
  assert.equal(request.schedule.edit.id, original.id);
  assert.equal(scheduledTasks()[0].prompt, original.prompt);
  const card = approvalCard({ request, delegated: false }, "test-token");
  assert.deepEqual(card.labels, ["Keep unchanged", "Update task"]);
  assert.match(card.parts.join(" "), /Every hour/);
  assert.match(card.parts.join(" "), /Report on chips/);
  decideApproval(request.id, entry.run.id, true);
  const { result } = await updating;
  assert.equal(result.status, "updated");
  assert.equal(scheduledTasks().length, 1);
  const [next] = scheduledTasks();
  for (const field of ["id", "created", "name", "workspace", "model", "bot_id", "trigger_kind", "trigger_config", "trigger_state", "same_chat", "last_report"]) {
    assert.equal(next[field], original[field], field);
  }
  assert.equal(next.enabled, 0);
  assert.equal(next.prompt, "Report on chips.");
  assert.equal(next.cron, "0 9 * * *");
  assert.equal(next.interval_minutes, 0);
  assert.equal(next.next_run, request.schedule.firstRun);
});

test("decline, concurrent edits, missing IDs and duplicate creates never create replacement schedules", async () => {
  const { entry, conv, context } = setup(), original = existing();
  const call = args => executeTool("schedule_task", args, context);
  const edit = { action: "update", task_id: original.id, name: "Modified" };
  await assert.rejects(call(hourly), /already exists/);
  await assert.rejects(call({ action: "update", prompt: "new" }), /existing task_id/);
  await assert.rejects(call({ ...edit, allowed_commands: ["dir"] }), /permissions/);
  await assert.rejects(call({ ...edit, in_this_chat: true }), /permissions/);
  await assert.rejects(call({ ...edit, action: "create" }), /requires update/);
  await assert.rejects(call({ ...edit, bot_id: "reviewer" }), /existing task_id/, "a teammate's collection never lists Spark's task");
  context.bot = { ...context.bot, teammates: ["coder"] };
  await assert.rejects(call({ ...edit, bot_id: "reviewer" }), /allowed teammate/);
  const decline = call(edit);
  decideApproval((await pending(conv.id)).id, entry.run.id, false);
  await assert.rejects(decline, /not approved/);
  assert.equal(scheduledTasks()[0].name, hourly.name);
  const conflict = call(edit);
  const card = await pending(conv.id);
  updateTask(original.id, { ...original, name: "Edited by user" });
  decideApproval(card.id, entry.run.id, true);
  await assert.rejects(conflict, /task changed/);
  assert.equal(scheduledTasks()[0].name, "Edited by user");
  const stale = call(edit);
  const last = await pending(conv.id);
  changeTask(original.id, "delete");
  decideApproval(last.id, entry.run.id, true);
  await assert.rejects(stale, /task changed/);
  assert.equal(scheduledTasks().length, 0);
});

test("schedule_task asks the user even in Auto mode; a decline answers the model and the run goes on", async () => {
  const { entry, conv, context } = setup();
  const before = Date.now();
  const action = executeTool("schedule_task", hourly, context);
  const approval = await pending(conv.id);
  assert.equal(approval.tool, "schedule_task"); assert.equal(approval.runId, entry.run.id);
  assert.deepEqual({ ...approval.schedule, firstRun: 0 }, { bot: { id: "spark", name: "Spark", avatar: "✦", color: "#a78bfa" }, requestedBy: { id: "spark", name: "Spark", avatar: "✦", color: "#a78bfa" }, name: hourly.name, prompt: hourly.prompt, timing: "Every hour", firstRun: 0, model: "test-model", endpoint: "test" });
  assert.ok(approval.schedule.firstRun >= before + 3_600_000 && approval.schedule.firstRun <= Date.now() + 3_600_000, "The first run is one interval from now.");
  assert.deepEqual(approval.args, { bot_id: "spark", name: hourly.name, timing: "Every hour", prompt: hourly.prompt });
  const fetched = await (await GET(new Request(`http://localhost/api/tool-approvals?conversationId=${conv.id}`))).json();
  assert.equal(fetched.approvals[0].schedule.name, hourly.name, "The card receives the owner, timing and prompt.");
  assert.equal(scheduledTasks().length, 0, "Nothing is created before the decision.");
  decideApproval(approval.id, entry.run.id, false);
  await assert.rejects(action, /declined this schedule.*ask what to change/);
  assert.equal(entry.controller.signal.aborted, false, "Declining a schedule is an answer, not a stop.");
  assert.equal(getRun(entry.run.id).status, "running"); assert.equal(scheduledTasks().length, 0); assert.equal(pendingApprovals(conv.id).length, 0);
});

test("an approved schedule belongs to the requesting bot and runs on its own model; the result names the first run", async () => {
  const { entry, conv, context } = setup("researcher");
  saveBot({ ...getBot("researcher"), endpoint: "test", model: "scout-model" }); context.bot = getBot("researcher");
  const action = executeTool("schedule_task", hourly, context);
  const approval = await pending(conv.id);
  assert.equal(approval.schedule.bot.id, "researcher"); assert.equal(approval.schedule.model, "scout-model");
  decideApproval(approval.id, entry.run.id, true);
  const outcome = await action;
  const [task] = scheduledTasks();
  assert.equal(scheduledTasks().length, 1);
  assert.equal(task.bot_id, "researcher", "The task is Scout's, not the coordinator's."); assert.equal(task.model, "scout-model"); assert.equal(task.endpoint, "test");
  assert.equal(task.interval_minutes, 60); assert.equal(task.cron, ""); assert.equal(task.enabled, 1); assert.equal(task.name, hourly.name); assert.equal(task.prompt, hourly.prompt);
  assert.equal(task.next_run, approval.schedule.firstRun);
  assert.deepEqual(outcome.result, { status: "created", approved: true, task: { id: task.id, name: hourly.name, bot_id: "researcher", bot_name: "Scout", model: "scout-model", endpoint: "test", timing: "Every hour", first_run: new Date(task.next_run).toISOString(), interval_minutes: 60, cron: "", timezone: task.timezone } });
  assert.match(outcome.detail, /^Scheduled "Hourly X check" for Scout: every hour, first run /);
  assert.equal(getRun(entry.run.id).status, "running", "The run continues to tell the user.");
});

test("a bot schedules for an allowed teammate with cron and a time zone; other bots are refused before anyone is asked", async () => {
  const { entry, conv, context } = setup();
  saveBot({ ...getBot("spark"), teammates: ["coder"] }); saveBot({ ...getBot("coder"), endpoint: "test", model: "forge-model" }); context.bot = getBot("spark");
  await assert.rejects(executeTool("schedule_task", { ...hourly, bot_id: "reviewer" }, context), /Sage is not an allowed teammate of Spark/);
  await assert.rejects(executeTool("schedule_task", { ...hourly, bot_id: "nobody" }, context), /no longer exists/);
  assert.equal(pendingApprovals(conv.id).length, 0);
  const action = executeTool("schedule_task", { name: "Nightly build", prompt: "Build the project and report failures.", cron: "0 2 * * *", timezone: "Europe/Prague", bot_id: "coder" }, context);
  const approval = await pending(conv.id);
  assert.equal(approval.schedule.bot.id, "coder"); assert.equal(approval.schedule.requestedBy.id, "spark");
  assert.equal(approval.schedule.timing, "Cron 0 2 * * * (Europe/Prague)"); assert.equal(approval.schedule.model, "forge-model");
  decideApproval(approval.id, entry.run.id, true);
  const outcome = await action;
  const [task] = scheduledTasks();
  assert.equal(task.bot_id, "coder"); assert.equal(task.cron, "0 2 * * *"); assert.equal(task.timezone, "Europe/Prague"); assert.equal(task.interval_minutes, 0); assert.equal(task.model, "forge-model");
  assert.ok(task.next_run > Date.now()); assert.equal(task.next_run, nextCron("0 2 * * *", "Europe/Prague", Date.now()));
  assert.equal(outcome.result.task.first_run, new Date(task.next_run).toISOString()); assert.match(outcome.detail, /for Forge: cron 0 2 \* \* \* \(Europe\/Prague\)/);
});

test("invalid schedules are refused before the user is asked, and the owner's connection is required", async () => {
  const { conv, context } = setup();
  const once = { name: hourly.name, prompt: hourly.prompt };
  const attempt = (args, base = hourly) => executeTool("schedule_task", { ...base, ...args }, context);
  await assert.rejects(attempt({ cron: "0 9 * * 1-5" }), /either every_minutes or cron/);
  await assert.rejects(attempt({}, once), /one-time task needs start_at/);
  await assert.rejects(attempt({ start_at: "2020-01-01T09:00:00Z" }, once), /in the past/);
  await assert.rejects(attempt({ start_at: "tomorrow" }, once), /ISO 8601/);
  await assert.rejects(attempt({ cron: "0 9 * * *", start_at: new Date(Date.now() + 86_400_000).toISOString() }, once), /does not apply to cron/);
  await assert.rejects(attempt({ cron: "99 99 * * *" }, once), /no valid upcoming date/);
  await assert.rejects(attempt({ cron: "0 9 * * *", timezone: "Mars/Olympus" }, once), /valid time zone/);
  await assert.rejects(attempt({ every_minutes: 3 }), /every_minutes/);
  await assert.rejects(attempt({ name: "" }), /name/);
  assert.equal(pendingApprovals(conv.id).length, 0); assert.equal(scheduledTasks().length, 0);
  // A bot without a model of its own runs on the requesting run's connection; without either there is nothing to schedule with.
  await assert.rejects(executeTool("schedule_task", hourly, { ...context, endpoint: undefined, model: undefined }), /no connection and model/);
  assert.equal(pendingApprovals(conv.id).length, 0);
});

// The owner's report of 2026-12-17: a bot asked to make a new chat said it could not. A one-time task that is due at
// once is that chat: the scheduler opens it on a tick and the work starts there under the rules of a scheduled run.
test("start_at \"now\" is a one-time task due at once, which is how a bot opens a new chat; the user still confirms it", async () => {
  const { entry, conv, context } = setup();
  const brief = { name: "Release checklist", prompt: "Write the release checklist into checklist.md and report what is still open." };
  const before = Date.now();
  const action = executeTool("schedule_task", { ...brief, start_at: " NOW " }, context);
  const approval = await pending(conv.id);
  assert.equal(approval.tool, "schedule_task"); assert.equal(approval.schedule.timing, "Once"); assert.equal(approval.schedule.prompt, brief.prompt);
  assert.ok(approval.schedule.firstRun >= before && approval.schedule.firstRun <= Date.now(), "The card shows a first run of now.");
  assert.equal(scheduledTasks().length, 0, "Nothing is created before the decision.");
  decideApproval(approval.id, entry.run.id, true);
  const outcome = await action;
  stopScheduler(); // Before a tick claims the task: this test is about what is created, not about the run.
  const [task] = scheduledTasks();
  assert.equal(task.interval_minutes, 0); assert.equal(task.cron, ""); assert.equal(task.enabled, 1); assert.equal(task.unattended_commands, 0);
  assert.ok(task.next_run <= Date.now(), "The task is due at once.");
  assert.equal(outcome.result.status, "created");
  assert.equal(outcome.result.chat, 'A new chat named "Task: Release checklist" opens in the chat list within seconds and starts this work by itself.');
  // A task for later says nothing about a chat, and the catalog tells the model how to ask for one now.
  const later = executeTool("schedule_task", { ...brief, name: "Later", start_at: new Date(Date.now() + 3_600_000).toISOString() }, context);
  decideApproval((await pending(conv.id)).id, entry.run.id, true);
  assert.equal((await later).result.chat, undefined);
  const asked = createConversation("A new chat");
  addMessage(asked.id, "user", "Udělej nový chat a připrav v něm kontrolní seznam vydání.");
  const tool = availableTools(undefined, asked.id).find(item => item.function.name === "schedule_task");
  assert.match(tool.function.description, /New chat for work now: start_at "now"\./);
  assert.match(tool.function.parameters.properties.start_at.description, /or "now"\.$/);
});

test("delegated workers cannot schedule, and the catalog, label and timing texts are pinned", async () => {
  const { context } = setup();
  await assert.rejects(asWorker(() => executeTool("schedule_task", hourly, context)), /Delegated workers may only read/);
  // Offered once the conversation asks for later or recurring work (lib/tools/onDemandTools.ts).
  const asked = createConversation("Every morning");
  addMessage(asked.id, "user", "Send me the news digest every morning.");
  assert.ok(!availableTools().some(tool => tool.function.name === "schedule_task"));
  assert.ok(availableTools(undefined, asked.id).some(tool => tool.function.name === "schedule_task"));
  assert.equal(asWorker(() => availableTools(undefined, asked.id).some(tool => tool.function.name === "schedule_task")), false, "Workers do not see the tool.");
  assert.equal(STAGE_LABELS.schedule_task, "Scheduling a task");
  assert.deepEqual([describeTiming(0, "", "UTC"), describeTiming(45, "", "UTC"), describeTiming(60, "", "UTC"), describeTiming(180, "", "UTC"), describeTiming(1440, "", "UTC"), describeTiming(4320, "", "UTC"), describeTiming(0, "*/5 * * * *", "UTC")],
    ["Once", "Every 45 minutes", "Every hour", "Every 3 hours", "Every day", "Every 3 days", "Cron */5 * * * * (UTC)"]);
});

// Owner's decision of 2026-11-30 (lib/tools/untrustedContent.ts): only the user exempts a task, in its editor.
test("a schedule a bot creates cannot run commands unattended: the tool has no such argument and the task is created without it", async () => {
  const { entry, conv, context } = setup();
  await assert.rejects(executeTool("schedule_task", { ...hourly, unattended_commands: true }, context), /unattended_commands is unknown/);
  assert.equal(pendingApprovals(conv.id).length, 0); assert.equal(scheduledTasks().length, 0);
  const action = executeTool("schedule_task", hourly, context);
  const approval = await pending(conv.id);
  decideApproval(approval.id, entry.run.id, true); await action;
  assert.equal(scheduledTasks()[0].unattended_commands, 0);
});
