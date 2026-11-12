import test from "node:test";
import assert from "node:assert/strict";
import { codingDispatchMessage, codingWorkerAnchor, codingWorkerPhase } from "../lib/team/codingTranscript.ts";
import { toTurns } from "../lib/client/chatTurns.ts";
import { presentResponses } from "../lib/client/responsePresentation.ts";

const bot = { id: "spark", name: "Spark", avatar: "S", color: "#888" };
const message = (id, created, calls = [], extra = {}) => ({ id, created, run_id: "root", role: "assistant", name: "", tool_call_id: "", tool_calls: JSON.stringify(calls), content: "", ...extra });
const dispatch = id => ({ id, function: { name: "dispatch_coding_worker", arguments: "{}" } });
const part = (id, content, steps = []) => ({ id, bot, content, thinking: "", steps });

test("live and reopened workers anchor to the actual dispatch round across repairs", () => {
  const rows = [message("plan", 1), message("handoff", 2, [dispatch("call-1")]), message("review", 4), message("repair", 5, [dispatch("call-2")])];
  assert.equal(codingDispatchMessage(rows, "root", { id: "worker-1", started: 3 }), "handoff");
  assert.equal(codingDispatchMessage(rows, "root", { id: "worker-2", started: 6 }), "repair");
  // Exact call IDs win even if two starts share the same clock tick.
  rows.push(message("result", 7, [], { role: "tool", name: "dispatch_coding_worker", tool_call_id: "call-1", content: JSON.stringify({ runId: "worker-1" }) }));
  assert.equal(codingDispatchMessage(rows, "root", { id: "worker-1", started: 6 }), "handoff");
  assert.equal(codingDispatchMessage(rows, "other-root", { id: "worker-1", started: 6 }), undefined);
  assert.equal(codingDispatchMessage([message("bad", 1, [], { tool_calls: "not json" })], "root", { id: "w", started: 2 }), undefined);
});

test("coding transcript stays parent then worker then review then repair, including finished turns", () => {
  const parts = [part("dispatch", "Passing implementation to Mia", [{ id: "child-1", label: "Coding", state: "done" }]),
    part("review", "The first implementation needs a correction"),
    part("repair-dispatch", "Mia will correct that", [{ id: "child-2", label: "Coding repair", state: "done" }]), part("final", "Spark checked the final result")];
  const children = [{ id: "child-1" }, { id: "child-2", parentMessageId: "repair-dispatch" }];
  const ordered = presentResponses(parts, true).visible.flatMap(response => [response.id, ...children.filter(child => codingWorkerAnchor(parts, child) === response.id).map(child => child.id)]);
  assert.deepEqual(ordered, ["dispatch", "child-1", "review", "repair-dispatch", "child-2", "final"]);
  assert.equal(codingWorkerAnchor(parts, { id: "old-worker", parentMessageId: "missing-round" }), undefined);
});

test("tool-only parent dispatch survives a reload as the worker's timeline anchor", () => {
  const turns = toTurns([{ role: "user", content: "Build it" }, { role: "assistant", id: "dispatch", content: "", bot,
    toolCalls: [{ id: "call-1", name: "dispatch_coding_worker", state: "done" }] }]);
  assert.equal(turns[0].responses[0].id, "dispatch");
  assert.equal(presentResponses(turns[0].responses, true).visible[0].steps[0].id, "call-1");
  assert.equal(codingWorkerAnchor(turns[0].responses, { id: "worker", parentMessageId: "dispatch" }), "dispatch");
});

test("worker finished does not imply the task passed while the main bot reviews or stops", () => {
  const pending = codingWorkerPhase("completed", "running", "Spark", true, "review");
  assert.match(pending.label, /Reviewing results/);
  assert.match(pending.note, /Spark is reviewing the result.*task is not finished/);
  assert.match(codingWorkerPhase("completed", "running", "Spark", true, "work").label, /Task in progress/);
  assert.match(codingWorkerPhase("completed", "completed", "Spark").label, /Review complete/);
  for (const status of ["needs_review", "failed", "budget_exhausted"]) assert.match(codingWorkerPhase("completed", status, "Spark").label, /Review incomplete/);
  assert.match(codingWorkerPhase("completed", "stopped", "Spark").label, /Task stopped/);
  assert.match(codingWorkerPhase("completed", "running", "Spark", false).label, /Further work requested/);
  assert.match(codingWorkerPhase("failed", "running", "Spark").label, /Partial implementation/);
});
