import test from "node:test";
import assert from "node:assert/strict";
import { botActivity } from "../lib/client/botActivity.ts";

const worker = { id: "dynamic-coder", name: "Nova", avatar: "N", color: "#888" };
const reviewer = { id: "dynamic-reviewer", name: "Rowan", avatar: "R", color: "#999" };
const chat = (id, botId, state = "running", ended = null) => ({ id, bot_id: botId, running: state === "running", lastRunStatus: state, lastRunId: `${id}-run`, lastRunEnded: ended });
const coding = (workerPhase = "coding", reviewerPhase = "waiting", state = "running") => ({
  ...chat("coding", worker.id, state, state === "running" ? null : 100),
  codingActivity: { runId: "coding-run", worker: { bot: worker, runId: "child", phase: workerPhase, label: { coding: "Coding", returned: "Implementation returned", completed: "Implementation completed", stopping: "Stopping" }[workerPhase] },
    reviewer: { bot: reviewer, runId: "coding-run", phase: reviewerPhase, label: { waiting: "Review pending", reviewing: "Reviewing", completed: "Review complete", stopping: "Stopping" }[reviewerPhase] } },
});
const live = { conversationId: "coding", botId: worker.id, runId: "coding-run", running: true };

test("bot menu attributes working to the actual participant, never to the hosted coding chat owner", () => {
  let chats = [coding()];
  assert.deepEqual(botActivity(worker.id, chats, live), { kind: "working", label: "Coding" });
  assert.deepEqual(botActivity(reviewer.id, chats, live), { kind: "waiting", label: "Review pending" });
  chats = [coding("returned", "reviewing")];
  assert.deepEqual(botActivity(worker.id, chats, live), { kind: "waiting", label: "Implementation returned" }, "Local parent running cannot relabel the worker Working.");
  assert.deepEqual(botActivity(reviewer.id, chats, live), { kind: "working", label: "Reviewing" });
});

test("multiple tasks preserve genuine activity and approval priority without making waiting count as work", () => {
  const handback = coding("returned", "reviewing"), ordinary = chat("other", worker.id);
  assert.deepEqual(botActivity(worker.id, [handback, ordinary], live), { kind: "working", label: "Working" });
  assert.deepEqual(botActivity(worker.id, [{ ...ordinary, awaitingApproval: true }, handback], live), { kind: "attention", label: "Needs attention" });
  const stopped = coding("stopping", "stopping");
  assert.deepEqual(botActivity(worker.id, [stopped], live), { kind: "waiting", label: "Stopping" });
  assert.deepEqual(botActivity(reviewer.id, [stopped], live), { kind: "waiting", label: "Stopping" });
});

test("a later ordinary run does not inherit old coding roles during the list polling interval", () => {
  const preceding = coding("completed", "completed", "completed");
  const newLive = { ...live, runId: "new-ordinary-run" };
  assert.deepEqual(botActivity(worker.id, [preceding], newLive), { kind: "working", label: "Working" });
  assert.equal(botActivity(reviewer.id, [preceding], newLive), null);
  assert.deepEqual(botActivity(worker.id, [preceding], { ...newLive, runId: null }), { kind: "working", label: "Working" }, "A new send before its SSE run ID cannot reuse the old Completed role.");
  assert.equal(botActivity(reviewer.id, [preceding], { ...newLive, runId: null }), null);
  assert.deepEqual(botActivity(worker.id, [], live), { kind: "working", label: "Working" }, "Fresh normal sends retain immediate feedback before the first list poll.");
});

test("noncoding latest-result badges remain independent of unread status and active tasks outrank older results", () => {
  const done = chat("old", worker.id, "completed", 10), failed = chat("new", worker.id, "failed", 20);
  assert.deepEqual(botActivity(worker.id, [done]), { kind: "completed", label: "Completed" });
  assert.deepEqual(botActivity(worker.id, [failed, done]), { kind: "attention", label: "Needs attention" });
  assert.deepEqual(botActivity(worker.id, [chat("active", worker.id), failed]), { kind: "working", label: "Working" });
  assert.equal(botActivity(worker.id, [chat("stopped", worker.id, "stopped", 30), failed]), null);
  assert.equal(botActivity("unrelated", [done, coding()]), null);
});

test("coding completion is attributed to both actual roles without claiming the worker is still working", () => {
  const done = coding("completed", "completed", "completed");
  assert.deepEqual(botActivity(worker.id, [done]), { kind: "completed", label: "Implementation completed" });
  assert.deepEqual(botActivity(reviewer.id, [done]), { kind: "completed", label: "Review complete" });
  assert.deepEqual(botActivity(worker.id, [done, chat("later", worker.id, "completed", 200)]), { kind: "completed", label: "Completed" });
});
