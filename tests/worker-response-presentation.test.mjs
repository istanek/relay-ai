import test from "node:test";
import assert from "node:assert/strict";
import { workerResponsePresentation } from "../lib/team/workerResponsePresentation.ts";
import { presentResponses } from "../lib/client/responsePresentation.ts";

const row = (id, content, extra = {}) => ({ id, content, run_id: "worker", role: "assistant", state: "done", detail: "", ...extra });

test("worker preview retains the same public response across interruption and the next repair round", () => {
  const draft = row("draft", "The file was created; verification is pending.", { state: "active", reasoning: "PRIVATE REASONING", tool_calls: "PRIVATE ARGUMENTS" });
  const live = workerResponsePresentation([draft], "worker");
  const interrupted = workerResponsePresentation([{ ...draft, state: "rejected", detail: "The provider interrupted this response." }], "worker");
  assert.equal(interrupted.responses[0].id, live.responses[0].id);
  assert.equal(interrupted.responses[0].content, live.responses[0].content);
  assert.equal(interrupted.responses[0].withdrawn, "The provider interrupted this response.");
  assert.ok(!JSON.stringify(interrupted).includes("PRIVATE"));
  const saved = workerResponsePresentation([
    { ...draft, state: "rejected", detail: "The provider interrupted this response." },
    row("repair", "The file remains saved, but the command cannot parse its quoted argument.", { detail: "Verification incomplete: command parser error." }),
  ], "worker");
  assert.equal(saved.responses.length, 2);
  assert.match(saved.responses[1].corrected, /Verification incomplete/);
  const visible = presentResponses(saved.responses.map(part => ({ ...part, bot: { id: "mia", name: "Mia" }, thinking: "" })), true);
  assert.deepEqual(visible.visible.map(part => part.id), ["draft", "repair"]);
});

test("worker preview excludes other runs, user prompts, tools and empty reasoning-only rounds", () => {
  const data = workerResponsePresentation([
    row("old", "Other run", { run_id: "old" }), row("user", "User request", { role: "user" }),
    row("tool", "Tool result", { role: "tool" }), row("thinking", "", { reasoning: "Private reasoning" }),
    row("answer", "Worker explanation", { state: "rejected" }),
  ], "worker");
  assert.deepEqual(data.responses, [{ id: "answer", content: "Worker explanation", withdrawn: "This response was not accepted as final." }]);
  assert.equal(data.responsesTruncated, false);
});

test("stopped and errored partial worker text stays marked incomplete rather than disappearing", () => {
  const result = workerResponsePresentation([
    row("stopped", "The file is saved, but", { state: "stopped" }),
    row("error", "I started checking", { state: "error", detail: "The model stream ended early." }),
    row("fallback", "Partial reply", { state: "error" }),
  ], "worker");
  assert.deepEqual(result.responses, [
    { id: "stopped", content: "The file is saved, but", withdrawn: "Stopped before the response was complete." },
    { id: "error", content: "I started checking", withdrawn: "The model stream ended early." },
    { id: "fallback", content: "Partial reply", withdrawn: "The response ended with an error." },
  ]);
});

test("worker preview bounds prose and reasons while preserving the rejected status", () => {
  const result = workerResponsePresentation([row("partial", "12345678", { state: "rejected", detail: "x".repeat(4000) }), row("later", "abcdef")], "worker", 10);
  assert.equal(result.responses[0].withdrawn.length, 2000);
  assert.deepEqual(result.responses.map(part => part.content), ["12345678", "ab"]);
  assert.equal(result.responsesTruncated, true);
  assert.equal(workerResponsePresentation([row("exact", "1234567890")], "worker", 10).responsesTruncated, false);
});
