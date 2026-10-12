import test from "node:test";
import assert from "node:assert/strict";
import { codingWorkerEvidence } from "../lib/codingWorkerEvidence.ts";

const row = (id, name, value, extra = {}) => ({ id, role: "tool", run_id: "worker", tool_call_id: id, name,
  content: JSON.stringify(value), detail: "Recorded tool result", state: "done", ...extra });

test("coding review receives actual bounded browser observations, not assertions from worker prose", () => {
  const rows = [row("call", "", {}, { role: "assistant", tool_calls: JSON.stringify([
    { id: "b1", function: { name: "browser", arguments: JSON.stringify({ action: "click" }) } },
  ]) }), row("b1", "browser", { summary: "Clicked Add", changed: "Milk · quantity 2" }),
  row("write", "run_command", { error: "Failed after partial write" }, { state: "error" }),
  row("b2", "browser", { summary: "Reloaded", page: "Milk · quantity 2" }),
  row("other", "browser", { summary: "Unrelated" }, { run_id: "other-run" }),
  row("prose", "", { summary: "All tests passed" }, { role: "assistant" })];
  const evidence = codingWorkerEvidence(rows, "worker", null);
  assert.equal(evidence.browser.total, 2);
  assert.equal(evidence.browser.observations[0].action, "click");
  assert.equal(evidence.browser.observations[0].observationExcerpt, "Milk · quantity 2");
  assert.equal(evidence.browser.observations[0].beforeLaterEditOrCommand, true);
  assert.equal(evidence.browser.observations[1].beforeLaterEditOrCommand, false);
  assert.equal(evidence.verification, null);
  assert.doesNotMatch(JSON.stringify(evidence), /All tests passed|Unrelated/);
});

test("worker evidence keeps early errors and marks omitted observations and stale verification", () => {
  const rows = Array.from({ length: 30 }, (_, index) => row(`b${index}`, "browser", index === 0
    ? { error: "Element not found", summary: "Failed interaction" } : index === 1
      ? { errorCount: 1, errors: ["Uncaught TypeError"], summary: "Loaded with a console error" }
      : { summary: "Snapshot", page: "x".repeat(2000) }));
  rows.push(row("broken", "browser", null));
  const evidence = codingWorkerEvidence(rows, "worker", { passed: true, checkedAt: 123, results: [
    { passed: true, check: { kind: "command", description: "Original check" }, detail: "Exit 0" },
  ] }, false);
  assert.equal(evidence.browser.total, 31);
  assert.ok(evidence.browser.omitted > 0);
  assert.equal(evidence.browser.observations[0].error, "Element not found");
  assert.deepEqual(evidence.browser.observations[1].errors, ["Uncaught TypeError"]);
  assert.ok(evidence.browser.observations.some(item => item.excerpted));
  assert.ok(evidence.browser.observations.every(item => item.observationExcerpt.length <= 240));
  assert.equal(evidence.verification.passed, true);
  assert.equal(evidence.verification.current, false);
});
