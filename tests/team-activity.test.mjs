import test from "node:test";
import assert from "node:assert/strict";
import { activityToken, readActivityState, taskActivity, taskActivitySummary, unreadActivity } from "../lib/client/teamActivity.ts";

const chat = { id: "chat", bot_id: "coder", title: "App", lastRunId: "run1", lastRunStatus: "completed", lastRunEnded: 200 };
test("activity follows real run state, and pending approval takes priority over working", () => {
  assert.deepEqual(taskActivity({ ...chat, running: true }), { kind: "working", label: "Working" });
  assert.deepEqual(taskActivity({ ...chat, running: true, awaitingApproval: true }), { kind: "attention", label: "Approval needed" });
  assert.deepEqual(taskActivity({ ...chat, lastRunStatus: "needs_review" }), { kind: "attention", label: "Needs attention" });
  assert.equal(taskActivity({ ...chat, lastRunStatus: "stopped" }), null);
  assert.equal(taskActivity({ ...chat, lastRunStatus: undefined }), null);
});
test("first use avoids historical completion flood but retains active tasks", () => {
  const read = readActivityState(null, 300);
  assert.equal(unreadActivity(chat, read), false);
  assert.equal(unreadActivity({ ...chat, running: true }, read), true);
  assert.equal(unreadActivity({ ...chat, running: true, awaitingApproval: true }, read), true);
  assert.equal(unreadActivity({ ...chat, lastRunEnded: 400 }, read), true);
});
test("opening a result survives reload and a later run becomes new again", () => {
  const read = { since: 100, seen: { chat: activityToken(chat) } };
  const restored = readActivityState(JSON.stringify(read), 500);
  assert.equal(unreadActivity(chat, restored), false);
  assert.equal(unreadActivity({ ...chat, lastRunId: "run2", lastRunEnded: 600 }, restored), true);
  assert.equal(unreadActivity({ ...chat, running: true, awaitingApproval: true }, restored), true);
  assert.equal(unreadActivity({ ...chat, lastRunStatus: "failed", lastRunEnded: 600 }, restored), true);
});
test("broken optional notification storage cannot break the chat", () => {
  for (const raw of ["broken", "null", '{"since":"bad","seen":{}}', '{"since":1,"seen":[]}']) assert.deepEqual(readActivityState(raw, 500), { since: 500, seen: {} });
});

test("many delegated assignments produce one task badge while selected worker details remain available", () => {
  const root = { ...chat, id: "owner", running: true };
  const read = { since: 0, seen: {} };
  const assignments = Array.from({ length: 71 }, (_, index) => ({ ...chat, id: `worker-${index}`, running: index === 0,
    awaitingApproval: index === 0, delegation: { parentConversationId: root.id, parentRunId: "root-run", parentTitle: root.title } }));
  assert.deepEqual([root, ...assignments].filter(item => unreadActivity(item, read)).map(item => item.id), ["owner"]);
  assert.deepEqual(taskActivity(assignments[0]), { kind: "attention", label: "Approval needed" }, "Opening a worker still shows its actual state.");
  assert.equal(assignments[0].delegation.parentConversationId, "owner", "Parent/worker navigation remains intact.");
  assert.equal(unreadActivity({ ...root, id: "another-task" }, read), true, "A separate root remains independently visible.");
});

test("compact coding status follows the active phase without declaring an unfinished parent complete", () => {
  const coding = (worker, reviewer, extra = {}) => ({ ...chat, running: true, codingActivity: {
    worker: { phase: worker, label: worker }, reviewer: { phase: reviewer, label: reviewer },
  }, ...extra });
  for (const [worker, reviewer, label] of [["waiting", "planning", "Planning"], ["coding", "waiting", "Coding"],
    ["returned", "reviewing", "Reviewing"], ["completed", "completed", "Finishing"]]) {
    assert.deepEqual(taskActivitySummary(coding(worker, reviewer)), { kind: "working", label });
  }
  assert.deepEqual(taskActivitySummary(coding("completed", "completed", { running: false })), { kind: "completed", label: "Completed" });
  assert.deepEqual(taskActivitySummary(coding("returned", "completed", { running: false, lastRunStatus: "needs_review" })), { kind: "attention", label: "Needs attention" });
  assert.deepEqual(taskActivitySummary(coding("coding", "waiting", { awaitingApproval: true })), { kind: "attention", label: "Approval needed" });
  assert.deepEqual(taskActivitySummary(coding("stopping", "waiting")), { kind: "waiting", label: "Stopping" });
  assert.equal(taskActivitySummary({ ...chat, lastRunStatus: "stopped" }), null);
});
