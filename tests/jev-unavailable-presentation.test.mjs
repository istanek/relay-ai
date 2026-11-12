import test from "node:test";
import assert from "node:assert/strict";
import { reviewSummary, reviewRoute, runNotice, runReviewSummary } from "../lib/review/reviewPresentation.ts";

test("unavailable review explains legacy and new network failures without changing task success", () => {
  for (const detail of ["fetch failed", "TypeSafe connection failed (ECONNRESET) after 3 attempts. Validation was not completed."]) {
    const review = { status: "unavailable", detail, probabilities: {} };
    const run = { status: "completed", receipt: JSON.stringify({ semanticReview: review }) };
    const summary = reviewSummary(review);
    assert.equal(summary.label, "Jev: unavailable");
    assert.equal(summary.tone, "neutral");
    assert.match(summary.detail, /network transfer/);
    assert.match(summary.detail, /has not been checked/);
    assert.equal(reviewRoute(review), "unavailable");
    assert.equal(runNotice(run), null);
    assert.deepEqual(runReviewSummary(run), summary);
  }
});

test("deadline has a distinct explanation and summaries never echo arbitrary provider error text", () => {
  const timed = reviewSummary({ status: "unavailable", detail: "TypeSafe review timed out after 30 seconds." });
  assert.match(timed.detail, /time limit/);
  assert.doesNotMatch(timed.detail, /network transfer/);
  for (const detail of ["unknown provider error private-payload", "TypeSafe connection failed private-payload", "TypeSafe API key is not configured."]) {
    const summary = reviewSummary({ status: "unavailable", detail });
    assert.equal(summary.tone, "neutral");
    assert.doesNotMatch(summary.detail, /private-payload/);
    assert.match(summary.detail, /has not been checked/);
  }
});
