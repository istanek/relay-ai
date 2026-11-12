import test from "node:test";
import assert from "node:assert/strict";
import { receiptReviewSummary, runReviewSummary, runNotice } from "../lib/review/reviewPresentation.ts";
import { GATE_REASONS, codingGateReason } from "../lib/team/codingReviewReasons.ts";
import { evaluateCompletion } from "../lib/harness/completion.ts";

test("coding N/A is persisted neutral workflow context, never a check pass or a yellow warning", () => {
  const receipt = { semanticReview: null, jevReview: { applicability: "not_applicable", reason: "coding_orchestration" } };
  const review = receiptReviewSummary(receipt);
  assert.equal(review.label, "Jev: Not applicable"); assert.equal(review.tone, "neutral");
  assert.match(review.detail, /orchestrator and tests/); assert.doesNotMatch(review.detail, /passed|supported|verified|uncertain/i);
  assert.deepEqual(runReviewSummary({ receipt: JSON.stringify(receipt) }), review);
  assert.equal(runNotice({ status: "completed", receipt: JSON.stringify(receipt) }), null);
  assert.equal(runNotice({ status: "completed", receipt: JSON.stringify({ ...receipt, verification: { passed: false } }) }).title, "Checks failed");
  assert.equal(runNotice({ status: "failed", receipt: JSON.stringify(receipt) }).title, "Task failed");
  assert.equal(receiptReviewSummary({ semanticReview: null }), null);
  assert.equal(runReviewSummary({ receipt: "broken" }), null);
  assert.equal(receiptReviewSummary({ ...receipt, semanticReview: { status: "concern", detail: "Historical concern" } }).tone, "warning");
});

test("missing source review is named in new and historical coding runs, including the streamed error", () => {
  const missing = "The main bot must read the current resulting files after the worker: webgl-demo.html.";
  for (const error of [missing, `Coding review incomplete: ${missing}`]) {
    const run = { status: "needs_review", error, receipt: JSON.stringify({ verification: { passed: true } }) };
    for (const streamed of [null, error]) {
      const notice = runNotice(run, streamed);
      assert.equal(notice.title, "Code review incomplete");
      assert.equal(notice.tone, "warning");
      assert.match(notice.message, /still needs to read/);
      assert.doesNotMatch(notice.message, /Jev|could not be fully verified/);
    }
  }
});

test("coding notices identify delegation and fresh checks while real failures stay failures", () => {
  assert.match(runNotice({ status: "needs_review", error: "Coding review incomplete: No coding worker has run. Define concrete checks." }).message, /not delegated/);
  assert.match(runNotice({ status: "needs_review", error: "Coding review incomplete: The main bot has not passed fresh command checks against the current artifacts after the worker finished." }).message, /own checks/);
  assert.equal(runNotice({ status: "failed", error: "Coding review incomplete: failed to read" }).title, "Task failed");
  assert.equal(runNotice({ status: "needs_review", error: "Unrelated gate" }).title, "Review needed");
  assert.equal(runNotice({ status: "completed", error: "" }), null);
});

test("every reason the coding review gate can write is named on a run that ends with it", () => {
  const plain = { read: /still needs to read/, verification: /own checks/, worker: /not delegated/ };
  for (const [kind, { phase, opening }] of Object.entries(GATE_REASONS)) {
    const reason = `${opening} sort.cjs. The rest of the sentence.`;
    // The reason as the completion decision words it for the run, alone and with what a run that stops there adds.
    const decided = evaluateCompletion({ role: "owner", artifactDuty: true, verificationRequired: true, verification: null,
      inputsUnchangedSinceVerification: false, codingReview: { reason, phase }, pendingReviews: [], unresolvedOperation: false,
      cleanupSettled: true, recordedOnly: false });
    assert.equal(decided.outcome, "blocked", kind);
    assert.equal(codingGateReason(decided.reason)?.phase, phase, kind);
    const stopped = `${decided.reason} The task is unfinished: the same state was reported again without changes.`;
    for (const error of [reason, decided.reason, stopped, `Coding review incomplete: ${reason}`]) {
      for (const streamed of [null, error]) {
        const notice = runNotice({ status: "needs_review", error }, streamed);
        assert.equal(notice?.title, "Code review incomplete", `${kind}: ${error}`);
        assert.equal(notice.tone, "warning");
        if (plain[phase]) assert.match(notice.message, plain[phase], kind);
        else assert.ok(notice.message.startsWith(opening), `${kind}: the gate's own reason is shown`);
      }
    }
  }
  assert.equal(codingGateReason("Review by Einstein: The main bot was asked to wait."), null);
  assert.equal(codingGateReason("The time limit was reached. No coding worker has run."), null, "only a reason that begins at the gate is the gate's");
});
