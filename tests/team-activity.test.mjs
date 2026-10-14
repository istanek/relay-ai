import test from "node:test";
import assert from "node:assert/strict";
import { activityToken, readActivityState, taskActivity, unreadActivity } from "../lib/teamActivity.ts";

const chat = { id: "chat", bot_id: "coder", title: "App", lastRunId: "run1", lastRunStatus: "completed", lastRunEnded: 200 };
test("activity follows real run state, and pending approval takes priority over working", () => {
  assert.deepEqual(taskActivity({ ...chat, running: true }), { kind: "working", label: "Working" });
  assert.deepEqual(taskActivity({ ...chat, running: true, awaitingApproval: true }), { kind: "attention", label: "Approval needed" });
  assert.deepEqual(taskActivity({ ...chat, lastRunStatus: "needs_review" }), { kind: "attention", label: "Review needed" });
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
