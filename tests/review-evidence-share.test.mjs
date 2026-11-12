import test from "node:test";
import assert from "node:assert/strict";
import { evidenceShare, reviewRoute, reviewSummary } from "../lib/review/reviewPresentation.ts";

/** An abstention with no leaning criterion: the shape that comes back as "Jev: not verified". */
const uncertain = (evidenceBytes, gaps = ["evidence_truncated"]) => ({
  status: "uncertain", coverage: "excerpted", model: "jev", inputHash: "h", ms: 1, usage: null, detail: "",
  probabilities: {}, gaps, evidenceBytes,
  answers: {
    addresses_request: { kind: "choice", value: "provides_outcome", probabilities: { provides_outcome: 0.95, explains_blocker: 0.03, other: 0.02 }, confidence: 0.9, decision: "provides_outcome" },
    unsupported_completion: { kind: "noul", value: 0.42, confidence: null, decision: "unclear" },
  },
});

test("a review given a tenth of the evidence says so, instead of calling the answer unverified", () => {
  // The figures are the ones from the run that prompted this: 17,671 of 179,568 bytes.
  const summary = reviewSummary(uncertain({ supplied: 17671, original: 179568, omittedTools: 3 }));
  assert.equal(summary.label, "Jev: not enough evidence");
  assert.equal(summary.tone, "neutral", "it says nothing about the answer, so it is not an unverified badge");
  assert.match(summary.detail, /read 10 % of this run's tool results \(17\.3 kB of 175\.4 kB\)/);
  assert.match(summary.detail, /says nothing about the answer/);
});

test("a review that saw the evidence and still could not decide stays not verified", () => {
  const summary = reviewSummary(uncertain({ supplied: 170000, original: 179568, omittedTools: 0 }));
  assert.equal(summary.label, "Jev: not verified");
  assert.match(summary.detail, /not a confirmed error or a verification pass/);
});

test("a small run is never relabelled: a tenth of eight kilobytes is not a coverage problem", () => {
  assert.equal(evidenceShare({ evidenceBytes: { supplied: 800, original: 8000, omittedTools: 0 } }), null);
  assert.equal(reviewSummary(uncertain({ supplied: 800, original: 8000, omittedTools: 0 })).label, "Jev: not verified");
});

test("a receipt written before the byte counts existed keeps its old wording", () => {
  assert.equal(evidenceShare({ evidenceBytes: undefined }), null);
  assert.equal(reviewSummary(uncertain(undefined)).label, "Jev: not verified");
});

test("thin coverage does not change what the run did, only what the badge claims", () => {
  // reviewRoute decides the run's outcome and this is presentation: the run still completes as
  // not_verified, and the weekly summary still counts it there. Only the sentence the reader sees changes.
  const thin = uncertain({ supplied: 17671, original: 179568, omittedTools: 3 });
  assert.equal(reviewSummary(thin).label, "Jev: not enough evidence");
  assert.equal(reviewRoute(thin), "not_verified");
  assert.equal(reviewRoute(uncertain({ supplied: 170000, original: 179568, omittedTools: 0 })), "not_verified");
});
