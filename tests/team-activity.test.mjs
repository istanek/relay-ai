import test from "node:test";
import assert from "node:assert/strict";
import { taskActivity } from "../lib/client/teamActivity.ts";

// The header's activity overview and its read state were removed on the owner's decision (2026-12-11), and the tests
// of that state with them. What remains is the state of a chat's task, which the bot menu shows for each bot.
const chat = { id: "chat", bot_id: "coder", title: "App", lastRunId: "run1", lastRunStatus: "completed", lastRunEnded: 200 };
test("activity follows real run state, and pending approval takes priority over working", () => {
  assert.deepEqual(taskActivity({ ...chat, running: true }), { kind: "working", label: "Working" });
  assert.deepEqual(taskActivity({ ...chat, running: true, awaitingApproval: true }), { kind: "attention", label: "Approval needed" });
  assert.deepEqual(taskActivity({ ...chat, lastRunStatus: "needs_review" }), { kind: "attention", label: "Needs attention" });
  assert.equal(taskActivity({ ...chat, lastRunStatus: "stopped" }), null);
  assert.equal(taskActivity({ ...chat, lastRunStatus: undefined }), null);
});

test("a delegated worker's chat keeps its own state and its way back to the parent", () => {
  const worker = { ...chat, id: "worker-0", running: true, awaitingApproval: true,
    delegation: { parentConversationId: "owner", parentRunId: "root-run", parentTitle: chat.title } };
  assert.deepEqual(taskActivity(worker), { kind: "attention", label: "Approval needed" }, "Opening a worker still shows its actual state.");
  assert.equal(worker.delegation.parentConversationId, "owner", "Parent/worker navigation remains intact.");
});
