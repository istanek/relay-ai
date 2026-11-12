import test from "node:test";
import assert from "node:assert/strict";
import { codingWorkerEvidence } from "../lib/team/codingWorkerEvidence.ts";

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

test("handoff retains command failures before verification and marks later edits", () => {
  const rows = [row("failure", "run_command", { command: "node tests/acceptance.mjs", exitCode: 1,
    stdout: '{"passed":111,"failed":14}', stderr: "FAIL allocation: Cannot convert BigInt to number" }, { state: "error" }),
  row("edit", "edit_file", { changed: true }),
  row("other", "run_command", { command: "unrelated", exitCode: 0 }, { run_id: "other-run" }),
  row("prose", "", { stdout: "All tests passed" }, { role: "assistant" })];
  const evidence = codingWorkerEvidence(rows, "worker", null);
  assert.equal(evidence.verification, null);
  assert.equal(evidence.commands.total, 1);
  assert.equal(evidence.commands.omitted, 0);
  const [command] = evidence.commands.observations;
  assert.equal(command.exitCode, 1);
  assert.equal(command.command, "node tests/acceptance.mjs");
  assert.match(command.stderrHead, /Cannot convert BigInt/);
  assert.match(command.stdoutTail, /"failed":14/);
  assert.equal(command.beforeLaterEditOrCommand, true);
  assert.doesNotMatch(JSON.stringify(evidence), /unrelated|All tests passed/);
});

test("handoff bounds large command logs and preserves failures alongside the latest success", () => {
  const rows = Array.from({ length: 10 }, (_, i) => row(`c${i}`, "run_command", {
    command: "node test.mjs", exitCode: i === 2 || i === 7 ? 1 : 0,
    stdout: "x".repeat(4000) + "final summary", stderr: i === 2 || i === 7 ? "FAIL first assertion\n" + "x".repeat(4000) : "",
  }, i === 2 || i === 7 ? { state: "error" } : {}));
  rows[2].content = "@@obs:obs_test@@\n" + rows[2].content;
  const commands = codingWorkerEvidence(rows, "worker", null).commands;
  assert.deepEqual(commands.observations.map(item => item.messageId), ["c2", "c7", "c9"]);
  assert.equal(commands.total, 10); assert.equal(commands.omitted, 7);
  assert.equal(commands.observations[2].exitCode, 0);
  assert.equal(commands.observations[2].beforeLaterEditOrCommand, false);
  for (const item of commands.observations) {
    assert.ok(item.stdoutTail.length <= 1000); assert.match(item.stdoutTail, /final summary$/);
    assert.ok(item.stdoutOmittedChars > 0); assert.ok(item.stderrHead.length <= 1500);
  }
  assert.match(commands.observations[0].stderrHead, /^FAIL first assertion/);
  assert.ok(commands.observations[0].stderrOmittedChars > 0);
});

test("unreadable and aborted command receipts cannot become successful exits", () => {
  const commands = codingWorkerEvidence([
    row("broken", "run_command", null, { content: "incomplete" }),
    row("aborted", "run_command", { command: "node long.mjs", exitCode: null, cancelled: true }),
  ], "worker", null).commands;
  assert.equal(commands.observations.length, 2);
  assert.equal(commands.observations[0].exitCode, null);
  assert.equal(commands.observations[1].exitCode, null);
  assert.equal(commands.observations[1].cancelled, true);
});
