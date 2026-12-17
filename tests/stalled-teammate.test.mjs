// A delegated teammate that stands still is stopped by the app and its task goes back to the owner as stalled
// (lib/team/stalledTeammate.ts, stopStalledTeammates in lib/team/delegation.ts; stage 5.1 of the owner's plan, his word
// of 2026-12-18). What counts is silence the app cannot explain: not a wait for the folder, for an approval, for a
// place in a model's queue or for teammates of its own, and not a step that is inside its own limit.
import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addMessage, closeDb, createConversation, db, finishRun, getRun, runGuards } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { delegatedRuns, stopStalledTeammates } from "../lib/team/delegation.ts";
import { abandonDetachedBatch } from "../lib/team/detachedBatch.ts";
import { endedStalled, MODEL_SLOT_WAIT, STALL_IN_STEP_MS, STALL_LOOK_MS, STALL_MARGIN_MS, STALL_MS, STALLED_TASK, stalledFor, stalledReason } from "../lib/team/stalledTeammate.ts";
import { firstByteMs, LONGEST_PROMPT_READING_MS, MODEL_SEMANTIC_IDLE_MS } from "../lib/models/modelStreamWatchdog.ts";
import { guardWords } from "../lib/review/experienceBook.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { getBot } from "../lib/team/bots.ts";
import { fakeProvider, reply, tempWorkspace, useProvider } from "./helpers.mjs";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); delete globalThis.sparkDetachedBatches; delete globalThis.sparkSteeringSteps; delete globalThis.sparkTeammateWaits;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

const MINUTE = 60_000, T0 = 1_800_000_000_000;
/** A teammate in a model request that the server has taken and not answered, last heard of at T0. */
const signs = (more = {}) => ({ phase: "model_wait", step: "", signal: T0, decided: null, asking: 0, waitsForTeam: 0, stopping: null, ...more });

test("a teammate is stalled after fifteen minutes of silence outside a step and forty-five inside one", () => {
  assert.equal(stalledFor(signs(), T0 + 14 * MINUTE), null);
  assert.equal(stalledFor(signs(), T0 + 15 * MINUTE), 15 * MINUTE, "the silence is what is returned");
  for (const phase of ["model_output", "between_steps", "preparing"]) assert.equal(stalledFor(signs({ phase }), T0 + 16 * MINUTE), 16 * MINUTE, phase);
  // A step bounds itself: a command at ten minutes, a model that reads a long prompt at thirty.
  const step = signs({ phase: "step", step: "Running a command" });
  assert.equal(stalledFor(step, T0 + 44 * MINUTE), null);
  assert.equal(stalledFor(step, T0 + 45 * MINUTE), 45 * MINUTE);
  assert.equal(stalledFor(signs({ phase: "step", step: "Reading a long prompt…" }), T0 + 31 * MINUTE), null);
  // A sign of life starts the count again, and so does the user's answer to an approval of the run.
  assert.equal(stalledFor(signs({ signal: T0 + 10 * MINUTE }), T0 + 20 * MINUTE), null);
  assert.equal(stalledFor(signs({ decided: T0 + 10 * MINUTE }), T0 + 20 * MINUTE), null);
  assert.equal(stalledFor(signs({ decided: T0 + 10 * MINUTE }), T0 + 26 * MINUTE), 16 * MINUTE);
});

test("a teammate that waits for something the app knows of is never stalled", () => {
  const long = T0 + 24 * 60 * MINUTE;
  const waits = {
    "has not started: it waits for its turn in the working folder": { phase: null, step: null, signal: null },
    "waits for an approval": { phase: "step", step: "Running a command", asking: 1 },
    "waits for a place in its model's queue": { phase: "step", step: MODEL_SLOT_WAIT },
    "its own teammates still work": { phase: "step", step: "Working with delegated agents", waitsForTeam: 1 },
    "is finishing: its answer exists": { phase: "finishing" },
    "is already being stopped": { stopping: T0 + MINUTE },
  };
  for (const [why, more] of Object.entries(waits)) assert.equal(stalledFor(signs(more), long), null, why);
  assert.equal(MODEL_SLOT_WAIT, "Waiting for model slot", "the label the model request's stage has");
  // The same teammate without the reason is stalled after a day.
  assert.equal(stalledFor(signs({ phase: "step", step: "Running a command" }), long), 24 * 60 * MINUTE);
});

test("the two times stand above every wait the app bounds itself, and move with a longer first-byte allowance", () => {
  assert.ok(STALL_MS >= MODEL_SEMANTIC_IDLE_MS + firstByteMs({}) + STALL_MARGIN_MS, "a silent request is cut and asked again before this");
  assert.ok(STALL_IN_STEP_MS > LONGEST_PROMPT_READING_MS && STALL_IN_STEP_MS > 600_000, "a long prompt's reading and the longest command");
  // LLM_FIRST_BYTE_SECONDS=1200: a request may wait twenty minutes for its first byte, so silence is counted from there.
  const allowed = Math.max(MODEL_SEMANTIC_IDLE_MS, firstByteMs({ LLM_FIRST_BYTE_SECONDS: "1200" }));
  assert.equal(stalledFor(signs(), T0 + 24 * MINUTE, allowed), null);
  assert.equal(stalledFor(signs(), T0 + 25 * MINUTE, allowed), 25 * MINUTE);
  assert.equal(stalledReason(16.9 * MINUTE), "Stopped by the app: no sign of life for 16 minutes.");
  assert.deepEqual([endedStalled(stalledReason(15 * MINUTE)), endedStalled("Stopped by the user."), endedStalled(""), endedStalled(null)], [true, false, false, false]);
  assert.equal(guardWords("stalled-teammate:request"), "the run was stopped as a teammate that gave no sign of life");
});

const OWNER = "Coordinate the team.";
const TASKS = [{ bot_id: "coder", title: "One", prompt: "Task one: report." }, { bot_id: "coder", title: "Two", prompt: "Task two: report." }];
const users = body => body.messages.filter(message => message.role === "user").map(message => typeof message.content === "string" ? message.content : JSON.stringify(message.content));
/** A scripted model for the teammates: `holds(title)` says whether a request of that task is left without an answer. */
async function setup(holds, extra = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const arrived = [];
  const provider = await fakeProvider((body, response) => {
    if (users(body).some(text => text.includes(OWNER))) return reply(response, { content: "Nothing to do." });
    const title = /Task (one|two)/.exec(users(body).join("\n"))?.[1] === "one" ? "One" : "Two";
    arrived.push(title);
    if (!holds(title, arrived)) reply(response, { content: `Task ${title} is done.` });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    LLM_MAX_ROUNDS: "0", SPARK_TASK_MAX_ROUNDS: "0", AGENT_MAX_RUN_SECONDS: "0", SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "", ...extra });
  const conversation = createConversation("Owner"), entry = beginRun(conversation.id, temp.path, "test", "test-model");
  addMessage(conversation.id, "user", OWNER, { runId: entry.run.id });
  cleanups.push(async () => {
    await abandonDetachedBatch(entry.run.id, new Error("The test ended."));
    if (getRun(entry.run.id)?.status === "running") { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); }
    entry.dispose();
  });
  const context = { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, bot: getBot("spark"), signal: entry.controller.signal };
  return { temp, entry, context, arrived, mate: title => delegatedRuns(entry.run.id).find(run => run.title === title) };
}
async function until(predicate) {
  for (let n = 0; n < 800; n++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw new Error("The condition was not reached.");
}
const activity = runId => db().prepare("SELECT phase, step_label FROM run_activity WHERE run_id=?").get(runId);
const stalls = runId => runGuards(runId).filter(count => count.guard === "stalled-teammate").map(count => ({ ...count }));

// The three tests below wait for teammates: a rule that never stopped anyone would leave them waiting, so each has a limit.
const LIMIT = { timeout: 60000 };

test("a teammate whose model does not answer is stopped and handed back as stalled; the one waiting in the model's queue is not, and finishes", LIMIT, async () => {
  // The connection serves one request at a time: the first teammate's request holds the model, the other waits for it.
  const s = await setup((_title, arrived) => arrived.length === 1);
  const delegating = executeTool("delegate_tasks", { tasks: TASKS }, s.context);
  await until(() => s.arrived.length === 1);
  const held = s.arrived[0], waiting = held === "One" ? "Two" : "One";
  await until(() => activity(s.mate(waiting).id)?.step_label === MODEL_SLOT_WAIT);
  assert.equal(activity(s.mate(held).id).phase, "model_wait");

  assert.deepEqual(stopStalledTeammates(s.entry.run.id, Date.now() + 14 * MINUTE), [], "fourteen minutes of silence are waited for");
  assert.deepEqual(delegatedRuns(s.entry.run.id).map(run => run.status), ["running", "running"]);
  // Fifty minutes on: the one that holds the model has said nothing; the one in the queue has not either, and may not.
  assert.deepEqual(stopStalledTeammates(s.entry.run.id, Date.now() + 50 * MINUTE), [held]);

  const workers = (await delegating).result.workers, of = title => workers.find(worker => worker.title === title);
  assert.deepEqual([of(held).status, of(held).error, of(held).stalled], ["stopped", "Stopped by the app: no sign of life for 50 minutes.", STALLED_TASK]);
  assert.equal(STALLED_TASK, "The app stopped this teammate: its run gave no sign of life. Its task is not done. "
    + "Do it yourself, or give it to another teammate in a later delegate_tasks call.");
  assert.deepEqual([of(waiting).status, of(waiting).answer, "stalled" in of(waiting)], ["completed", `Task ${waiting} is done.`, false]);
  // Counted with the teammate's own run, so the experience book has it by bot and model; the owner's run goes on.
  assert.deepEqual(stalls(s.mate(held).id), [{ guard: "stalled-teammate", variant: "request", hits: 1 }]);
  assert.deepEqual(stalls(s.mate(waiting).id), []);
  assert.deepEqual([getRun(s.entry.run.id).status, s.entry.controller.signal.aborted], ["running", false]);
  assert.deepEqual(stopStalledTeammates(s.entry.run.id, Date.now() + 90 * MINUTE), [], "nobody is left working");
});

test("an approval that waits, the user's answer to it and teammates of its own are read from the records", LIMIT, async () => {
  const s = await setup(() => true, { LLM_TEST_MAX_CONCURRENT_REQUESTS: "3" });
  const delegating = executeTool("delegate_tasks", { tasks: TASKS }, s.context);
  await until(() => s.arrived.length === 2);
  const one = s.mate("One"), two = s.mate("Two"), base = Date.now();
  // One waits for the user's approval. Two has a teammate of its own that still works.
  const task = db().prepare("SELECT task_id FROM task_attempts WHERE run_id=?").get(one.id).task_id;
  db().prepare("INSERT INTO task_approvals (id,run_id,task_id,request,action_digest,actor_binding,state,created,expires) VALUES ('a1',?,?,'{}','d','b','pending',?,?)")
    .run(one.id, task, base, base + 24 * 60 * MINUTE);
  const below = beginRun(createConversation("Worker: Sub", "coder").id, s.temp.path, "test", "test-model", undefined, { parentRunId: two.id });
  cleanups.push(() => { if (getRun(below.run.id)?.status === "running") finishRun(below.run.id, "stopped"); below.dispose(); });
  db().prepare("INSERT INTO delegated_runs VALUES (?, ?, ?)").run(below.run.id, two.id, "Sub");
  assert.deepEqual(stopStalledTeammates(s.entry.run.id, base + 50 * MINUTE), []);

  // The user answers fifty minutes in, and Two's teammate ends: Two is stalled now, One has ten minutes behind it.
  db().prepare("UPDATE task_approvals SET state='approved', decided=? WHERE id='a1'").run(base + 50 * MINUTE);
  finishRun(below.run.id, "completed"); below.dispose();
  assert.deepEqual(stopStalledTeammates(s.entry.run.id, base + 60 * MINUTE), ["Two"]);
  assert.deepEqual(stopStalledTeammates(s.entry.run.id, base + 66 * MINUTE), ["One"]);
  const workers = (await delegating).result.workers;
  assert.deepEqual(workers.map(worker => [worker.title, worker.status, worker.stalled]), [["One", "stopped", STALLED_TASK], ["Two", "stopped", STALLED_TASK]]);
  assert.match(workers[0].error, /^Stopped by the app: no sign of life for 1[56] minutes\.$/);
});

test("a batch is looked at every half minute for as long as it works, and no longer", LIMIT, async () => {
  const set = globalThis.setInterval, clear = globalThis.clearInterval, looks = [], ended = [];
  globalThis.setInterval = (work, ms, ...rest) => { const timer = set(work, ms, ...rest); if (ms === STALL_LOOK_MS) looks.push({ timer, work }); return timer; };
  globalThis.clearInterval = timer => { ended.push(timer); return clear(timer); };
  cleanups.push(() => { globalThis.setInterval = set; globalThis.clearInterval = clear; });
  const s = await setup(() => true, { LLM_TEST_MAX_CONCURRENT_REQUESTS: "3" });
  const delegating = executeTool("delegate_tasks", { tasks: TASKS }, s.context);
  await until(() => s.arrived.length === 2);
  assert.equal(looks.length, 1, "one watch for the batch");
  assert.equal(ended.includes(looks[0].timer), false);
  // A look while everyone has just been heard of stops nobody.
  looks[0].work();
  assert.deepEqual(delegatedRuns(s.entry.run.id).map(run => run.status), ["running", "running"]);
  for (const run of delegatedRuns(s.entry.run.id)) stopRun(run.id);
  await delegating;
  await until(() => ended.includes(looks[0].timer));
});
