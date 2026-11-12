import test from "node:test";
import assert from "node:assert/strict";
import { runNotice } from "../lib/review/reviewPresentation.ts";

const run = (checksPassed, complete, status = "needs_review") => ({ status,
  error: "Verification incomplete: requirements lack evidence.",
  receipt: JSON.stringify({ verification: { passed: checksPassed && complete, checksPassed,
    acceptanceCoverage: { version: 1, complete, requirements: [], errors: [] } } }),
});

test("passing executed checks with missing coverage explains the requirement gap, including the streamed error", () => {
  const value = run(true, false), notice = runNotice(value, value.error);
  assert.equal(notice.title, "Requirements not verified");
  assert.equal(notice.tone, "warning");
  assert.match(notice.message, /executed checks passed/);
  assert.notEqual(notice.canContinue, false);
});

test("actual failed checks retain their failure notice", () => {
  const notice = runNotice(run(false, false));
  assert.equal(notice.title, "Checks failed");
  assert.equal(notice.tone, "error");
});

test("an execution failure is not relabeled as a coverage gap", () => {
  const notice = runNotice(run(true, false, "failed"));
  assert.notEqual(notice.title, "Requirements not verified");
  assert.equal(notice.tone, "error");
});
