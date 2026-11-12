import test from "node:test";
import assert from "node:assert/strict";
import { taskBudgetLabels, runNotice } from "../lib/review/reviewPresentation.ts";

test("historical 21/80 attempt exhaustion does not claim shared task exhaustion", () => {
  const labels = taskBudgetLabels({ state: "budget_exhausted", attemptState: "budget_exhausted", roundsRemaining: 59 });
  assert.equal(labels.task, "Paused");
  assert.equal(labels.attempt, "Attempt limit reached");
  assert.match(labels.continuation, /59 remaining shared requests/);
});

test("zero remaining reports the actual shared limit and no reset on Continue", () => {
  const labels = taskBudgetLabels({ state: "budget_exhausted", attemptState: "budget_exhausted", roundsRemaining: 0 });
  assert.equal(labels.task, "Shared task limit reached");
  assert.match(labels.continuation, /Continue does not reset/);
  const notice = runNotice({ status: "budget_exhausted", error: "The task reached its shared limit of 80 model requests across attempts and consultations." });
  assert.equal(notice.title, "Shared task limit reached");
});

test("unlimited request allowance is never shown as exhausted or as zero requests", () => {
  const labels = taskBudgetLabels({ state: "budget_exhausted", attemptState: "budget_exhausted", roundsRemaining: null });
  assert.equal(labels.task, "Paused");
  assert.equal(labels.attempt, "Attempt limit reached");
  assert.match(labels.continuation, /no fixed request limit/);
  assert.doesNotMatch(labels.continuation, /null|Infinity|No shared requests remain/);
});

test("attempt step notice describes the remaining shared allowance", () => {
  const notice = runNotice({ status: "budget_exhausted", error: "Reached this attempt’s limit of 20 tool rounds. The shared task still has 59 model requests remaining; Continue uses that remaining allowance." });
  assert.equal(notice.title, "Attempt step limit reached");
  assert.match(notice.message, /remaining shared allowance/);
  assert.equal(taskBudgetLabels({ state: "completed", attemptState: "completed", roundsRemaining: 59 }).task, "completed");
});
