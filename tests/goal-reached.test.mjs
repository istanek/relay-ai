// The bot of a repeating task that keeps to one chat can tell the user that the task's goal is reached (GOAL_TOOL in
// lib/team/taskTypes.ts; the last piece of N6 of the owner's plan for persistent agents: "Bot nemůže svůj cíl sám
// ukončit ani rozšířit. Může jen ohlásit „hotovo" a pauzu dáš ty."). The schedule is never touched by it.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { closeDb, createConversation, finishRun, getRun, listMessages } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { changeTask, createTask, scheduledTasks, settleTasks, stopScheduler, tickTasks, updateTask } from "../lib/team/scheduledTasks.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { scheduledRunInstruction } from "../lib/prompt/prompts.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  stopScheduler(); await settleTasks(); delete globalThis.sparkTaskStopped; delete globalThis.sparkTaskJobs; delete globalThis.__sparkChatAttention;
  for (const done of cleanups.splice(0).reverse()) await done();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
/** A profile of its own and a scripted model: `script(count, body)` gives the reply to the count-th request. */
async function setup(script) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider((body, response, count) => reply(response, script(count, body)));
  cleanups.push(() => provider.close());
  useProvider(provider.url, { SPARK_CHAT_DB: join(temp.path, "tasks.db"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env") });
  return { provider, temp };
}
const fields = { name: "Migration", prompt: "Move the migration on and report what changed.", endpoint: "test", model: "fixture", interval_minutes: 60, bot_id: "researcher" };
const stored = task => scheduledTasks().find(item => item.id === task.id);
async function occurrence(task, first = false) {
  if (!first) changeTask(task.id, "run");
  tickTasks(Date.now()); await settleTasks();
  return getRun(stored(task).last_run);
}
const offered = request => (request.tools ?? []).some(tool => tool.function.name === "report_goal_reached");
const GOAL = " This task goes on in this one chat from run to run. When what it works toward is reached, call report_goal_reached once: the user is told, and the"
  + " schedule goes on until the user pauses it.";

test("the bot of a repeating task that keeps to one chat tells the user its goal is reached, and the schedule goes on", async () => {
  // The first run works; the second finds the goal reached, says so with the tool and answers; a third run goes on.
  const { provider } = await setup(count => count === 2 ? { calls: [{ name: "report_goal_reached", args: { summary: "  Every table is migrated.  " } }] }
    : { content: ["Two of five tables are moved.", "", "All five tables are migrated. Pause this task when you like.", "Nothing more to do."][count - 1] });
  const seen = []; globalThis.__sparkChatAttention = item => seen.push(item);
  const task = createTask({ ...fields, next_run: Date.now() - 10, same_chat: true });
  assert.equal(task.goal_reached, 0);

  const first = await occurrence(task, true);
  assert.equal(offered(provider.requests[0]), true, "the tool is there from the task's first run, whatever tools its bot has");
  assert.ok(JSON.stringify(provider.requests[0].messages).includes(GOAL));
  assert.deepEqual([stored(task).goal_reached, seen.length], [0, 0]);

  const before = Date.now();
  const second = await occurrence(task);
  assert.deepEqual([second.status, second.conversation_id], ["completed", first.conversation_id]);
  assert.deepEqual(seen, [{ kind: "goal_reached", title: "Goal reached: Migration", reason: "Every table is migrated.", conversationId: first.conversation_id }]);
  const now = stored(task);
  assert.ok(now.goal_reached >= before && now.goal_reached <= Date.now());
  assert.deepEqual([now.enabled, now.next_run > Date.now(), now.last_error], [1, true, ""], "the schedule is not touched: pausing is the user's");
  const result = listMessages(first.conversation_id).find(row => row.role === "tool" && row.name === "report_goal_reached");
  assert.deepEqual(JSON.parse(result.content), { status: "reported", task: "Migration",
    note: "The user is told. The schedule goes on until the user pauses it; say so in your answer." });

  // The next run starts as scheduled and may still report.
  const third = await occurrence(task);
  assert.equal(third.status, "completed"); assert.equal(offered(provider.requests.at(-1)), true);
  // Other fields of the task leave the report on its card; new instructions are a new goal.
  updateTask(task.id, { ...fields, name: "Migration, weekly", next_run: Date.now() + 3_600_000, same_chat: true });
  assert.equal(stored(task).goal_reached, now.goal_reached);
  updateTask(task.id, { ...fields, prompt: "Now move the reports.", next_run: Date.now() + 3_600_000, same_chat: true });
  assert.equal(stored(task).goal_reached, 0);
});

test("only such a run has the tool: not a task with a chat for each run, not a follow-up that runs once, not a chat, and not between runs", async () => {
  const { provider, temp } = await setup(() => ({ content: "Report." }));
  // A repeating task whose runs each open a chat has no goal it carries on.
  const plain = createTask({ ...fields, name: "Digest", next_run: Date.now() - 10 });
  await occurrence(plain, true);
  assert.equal(offered(provider.requests.at(-1)), false);
  assert.ok(!JSON.stringify(provider.requests.at(-1).messages).includes("report_goal_reached"), "and its run reads the same text as before");
  // A follow-up that runs once in a chat is not a standing task.
  const mine = createConversation("Vendor", "researcher"), started = beginRun(mine.id, temp.path, "test", "fixture");
  finishRun(started.run.id, "completed"); started.dispose();
  const once = createTask({ ...fields, name: "Vendor reply", interval_minutes: 0, next_run: Date.now() - 10 }, mine.id);
  assert.equal((await occurrence(once, true)).conversation_id, mine.id);
  assert.equal(offered(provider.requests.at(-1)), false);

  // In a chat a person works in, and in the standing task's own chat while none of its runs is working, there is nothing to report.
  const standing = createTask({ ...fields, name: "Standing", next_run: Date.now() - 10, same_chat: true });
  const run = await occurrence(standing, true);
  const has = id => availableTools(undefined, id).some(tool => tool.function.name === "report_goal_reached");
  assert.deepEqual([has(mine.id), has(run.conversation_id), has(undefined)], [false, false, false]);
  const person = beginRun(run.conversation_id, temp.path, "test", "fixture");
  cleanups.push(() => { if (getRun(person.run.id)?.status === "running") finishRun(person.run.id, "stopped"); person.dispose(); });
  assert.equal(has(run.conversation_id), false, "a run a person started in the task's chat is not the task's run");
  const context = { conversationId: run.conversation_id, runId: person.run.id, workspace: temp.path, signal: person.controller.signal };
  await assert.rejects(executeTool("report_goal_reached", { summary: "Done." }, context));
  assert.equal(stored(standing).goal_reached, 0);

  // What a model reads of it.
  const tool = (await import("../lib/tools/tools.ts")).tools.find(item => item.function.name === "report_goal_reached");
  assert.equal(tool.function.description, "Tell the user, once, that this repeating task has reached its goal. The schedule goes on until the user pauses it.");
  assert.deepEqual(tool.function.parameters.required, ["summary"]);
  const info = { name: "Goal", recurring: true, intervalMinutes: 60, cron: "", timezone: "UTC", startedAt: 1, previousRunAt: null };
  assert.ok(scheduledRunInstruction({ ...info, standing: true }).includes(GOAL));
  assert.ok(!scheduledRunInstruction({ ...info, sameChat: true }).includes("report_goal_reached"), "a follow-up in a chat is told nothing of a goal");
});
