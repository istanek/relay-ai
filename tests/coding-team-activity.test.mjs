import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tempWorkspace } from "./helpers.mjs";
import { closeDb, createConversation, db, finishRun, getRun, setSetting } from "../lib/storage/db.ts";
import { getBot } from "../lib/team/bots.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { codingStore, pinCodingConfig } from "../lib/team/codingOrchestrationState.ts";
import { startRunActivity } from "../lib/agent/runActivity.ts";
import { codingActivities } from "../lib/team/codingActivity.ts";
import { botActivity } from "../lib/client/botActivity.ts";
import { taskContext } from "../lib/team/taskCoordinator.ts";
import { codingActivityKind, taskActivity, unreadActivity, activityToken } from "../lib/client/teamActivity.ts";
import { GET } from "../app/api/conversations/route.ts";

const original = { ...process.env }, cleanups = [], entries = [];
afterEach(() => {
  for (const entry of entries.splice(0).reverse()) { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); entry.dispose(); }
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

function fixture() {
  closeDb(); const temp = tempWorkspace(); cleanups.push(temp.cleanup);
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, "activity.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_CHAT_PROFILE: join(temp.path, "profile"), AGENT_WORKSPACE: temp.path, AGENT_MAX_RUN_SECONDS: "0", AGENT_AUTO_LEARN: "false" });
  const main = { ...getBot("spark"), name: "Rowan", instructions: "Private reviewer instructions" }, worker = { ...getBot("coder"), name: "Nova", instructions: "Private worker instructions" };
  setSetting("bot_profiles", JSON.stringify([main, worker]));
  const conversation = createConversation("Build a small page", worker.id);
  const parent = beginRun(conversation.id, temp.path, "unused-local-only", "no-model-call", undefined, { botId: main.id }); entries.push(parent);
  pinCodingConfig(parent.run.id, { orchestratorBotId: main.id, workerBotId: worker.id, maxRepairs: 1, autoRouting: true, worker, endpoint: "private-endpoint", model: "private-model", connectionHash: "private-connection-hash" });
  let ordinal = 0;
  const child = () => {
    const chat = createConversation("Owned implementation attempt", worker.id);
    const entry = beginRun(chat.id, temp.path, "unused-local-only", "no-model-call", undefined, { parentRunId: parent.run.id, botId: worker.id }); entries.push(entry);
    codingStore().prepare("INSERT INTO coding_workers VALUES (?,?,?,?)").run(entry.run.id, taskContext(parent.run.id).taskId, parent.run.id, ++ordinal);
    db().prepare("INSERT INTO delegated_runs (run_id,parent_run_id,title) VALUES (?,?,?)").run(entry.run.id, parent.run.id, "Implementation");
    return entry;
  };
  const projection = () => codingActivities([parent.run.id]).get(parent.run.id);
  return { parent, conversation, child, projection, temp, main, worker };
}
const complete = (entry, status = "completed") => { finishRun(entry.run.id, status); entry.dispose(); };

test("real SQLite/API exposes both actual coding identities, waits for implementation, then reviews; children remain hidden", async () => {
  const f = fixture();
  assert.equal(f.projection().reviewer.phase, "planning");
  assert.equal(f.projection().worker.phase, "waiting");
  const child = f.child();
  const body = await (await GET()).json();
  assert.equal(body.conversations.length, 1);
  const chat = body.conversations[0], activity = chat.codingActivity;
  assert.equal(chat.bot_id, "coder", "The hosted chat identity alone is not the reviewer identity.");
  assert.equal(activity.runId, f.parent.run.id);
  assert.equal(activity.reviewer.bot.name, "Rowan");
  assert.equal(activity.worker.bot.name, "Nova");
  assert.equal(activity.reviewer.runId, f.parent.run.id);
  assert.equal(activity.worker.runId, child.run.id);
  assert.equal(activity.reviewer.phase, "waiting");
  assert.equal(activity.worker.phase, "coding");
  assert.equal(codingActivityKind(activity.reviewer), "waiting");
  assert.equal(codingActivityKind(activity.worker), "working");
  assert.doesNotMatch(JSON.stringify(activity), /Private|private-endpoint|private-model|private-connection/);
  complete(child);
  assert.equal(f.projection().reviewer.phase, "planning", "A returned worker does not invent a review phase.");
  const review = startRunActivity(f.parent.run.id);
  review.recorder.event({ type: "stage", id: "review", state: "active", label: "Reviewing", taskPhase: "review" }); review.close();
  assert.equal(f.projection().reviewer.phase, "reviewing");
  assert.equal(f.projection().worker.phase, "returned", "Child completion is not task completion.");
  const reviewing = (await (await GET()).json()).conversations[0];
  const live = { conversationId: f.conversation.id, botId: f.worker.id, runId: f.parent.run.id, running: true };
  assert.deepEqual(botActivity(f.worker.id, [reviewing], live), { kind: "waiting", label: "Implementation returned" });
  assert.deepEqual(botActivity(f.main.id, [reviewing], live), { kind: "working", label: "Reviewing" });
  complete(f.parent);
  assert.equal(f.projection().reviewer.phase, "completed");
  assert.equal(f.projection().worker.phase, "completed");
  const completed = (await (await GET()).json()).conversations[0];
  assert.equal(unreadActivity(completed, { since: 0, seen: { [completed.id]: activityToken(completed) } }), false, "Visible completed workflow context must not create a new notification.");
});

test("latest repair attempt replaces the earlier completed child", () => {
  const f = fixture(), first = f.child(); complete(first); const repair = f.child();
  assert.equal(f.projection().worker.runId, repair.run.id);
  assert.equal(f.projection().worker.phase, "coding");
  assert.equal(f.projection().reviewer.phase, "waiting");
  complete(repair, "needs_review");
  assert.equal(f.projection().reviewer.phase, "planning");
  assert.equal(f.projection().worker.phase, "attention");
});

test("independently completed parent remains completed after a partial worker handback", async () => {
  const f = fixture(), child = f.child(); complete(child, "budget_exhausted"); complete(f.parent);
  const chat = (await (await GET()).json()).conversations[0];
  assert.equal(chat.codingActivity.worker.phase, "attention");
  assert.equal(chat.codingActivity.worker.label, "Partial implementation returned");
  assert.equal(chat.codingActivity.reviewer.phase, "completed");
  assert.deepEqual(taskActivity(chat), { kind: "completed", label: "Completed" }, "Worker outcome never overrides the parent's independently verified terminal outcome.");
});

test("durable child approval and Stop override working/reviewing without changing the run", async () => {
  const f = fixture(), child = f.child(), taskId = taskContext(child.run.id).taskId;
  db().prepare("INSERT INTO task_approvals (id,run_id,task_id,request,action_digest,actor_binding,state,created,expires) VALUES (?,?,?,?,?,?,'pending',?,?)")
    .run("owned-fixture-approval", child.run.id, taskId, "{}", "fixture", "fixture", Date.now(), Date.now() + 60000);
  let activity = f.projection();
  assert.equal(activity.reviewer.label, "Waiting for approval");
  assert.equal(activity.worker.label, "Approval needed");
  assert.deepEqual(taskActivity((await (await GET()).json()).conversations[0]), { kind: "attention", label: "Approval needed" });
  stopRun(f.parent.run.id);
  activity = f.projection();
  assert.equal(activity.reviewer.phase, "stopping");
  assert.equal(activity.worker.phase, "stopping");
  assert.equal(child.controller.signal.aborted, true);
  assert.deepEqual(taskActivity((await (await GET()).json()).conversations[0]), { kind: "waiting", label: "Stopping" });
  assert.equal(getRun(f.parent.run.id).status, "running", "Projection never finalizes the task or clears its durable cancellation.");
});

for (const status of ["stopped", "failed", "needs_review", "budget_exhausted", "interrupted"]) test(`terminal ${status} parent never claims active or completed review`, () => {
  const f = fixture(), child = f.child(); complete(child); complete(f.parent, status);
  assert.equal(f.projection().reviewer.phase, status === "stopped" ? "stopped" : "attention");
  assert.equal(f.projection().worker.phase, "returned");
});

test("a new noncoding question in the same chat does not inherit previous coding roles", async () => {
  const f = fixture(), child = f.child(); complete(child); complete(f.parent);
  const ordinary = beginRun(f.conversation.id, f.temp.path, "unused-local-only", "no-model-call", undefined, { botId: f.worker.id }); entries.push(ordinary);
  assert.equal(codingActivities([ordinary.run.id]).has(ordinary.run.id), false);
  const chat = (await (await GET()).json()).conversations[0];
  assert.equal(chat.lastRunId, ordinary.run.id);
  assert.equal(chat.codingActivity, undefined);
});

test("explicit Continue retains prior coding handback for the same root task", async () => {
  const f = fixture(), child = f.child(); complete(child); complete(f.parent, "needs_review");
  const continued = beginRun(f.conversation.id, f.temp.path, "unused-local-only", "no-model-call", undefined, { botId: f.main.id, resume: true }); entries.push(continued);
  const chat = (await (await GET()).json()).conversations[0];
  assert.equal(chat.codingActivity.runId, continued.run.id);
  assert.equal(chat.codingActivity.reviewer.phase, "planning", "A new attempt has its own recorded phase; prior handback is history.");
  assert.equal(chat.codingActivity.worker.runId, child.run.id);
});

test("saved run identity survives bot renaming and a task stopped before dispatch has no pending worker", () => {
  const f = fixture();
  setSetting("bot_profiles", JSON.stringify([{ ...f.main, name: "Renamed reviewer" }, { ...f.worker, name: "Renamed worker" }]));
  complete(f.parent, "stopped");
  const activity = f.projection();
  assert.equal(activity.reviewer.bot.name, "Rowan");
  assert.equal(activity.worker.bot.name, "Nova");
  assert.equal(activity.worker.phase, "stopped");
  assert.equal(activity.worker.label, "Not started");
});
