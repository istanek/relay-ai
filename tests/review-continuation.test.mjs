import test from "node:test";
import assert from "node:assert/strict";
import { continuationBrief } from "../lib/review/reviewPresentation.ts";

/**
 * Continue used to send the same sentence whatever had happened, so a run the reviewer held back resumed with no word
 * about what the reviewer wanted. The brief carries the reviewer's own points into the next run.
 */
const review = (patch) => ({ status: "uncertain", model: "jev", probabilities: {}, coverage: "complete", detail: "", inputHash: "x", ms: 1, usage: null, ...patch });

test("a run the reviewer leans against resumes with the questions it leans on", () => {
  const brief = continuationBrief(review({
    answers: {
      addresses_request: { kind: "choice", value: "other", probabilities: { provides_outcome: 0.2, other: 0.6, explains_blocker: 0.2 }, confidence: 0.5, decision: "unclear" },
      unsupported_completion: { kind: "noul", value: 0.2, confidence: null, decision: "no" },
    },
  }));
  assert.match(brief, /independent reviewer did not pass/);
  assert.match(brief, /Addresses your request/, "the question is named in the words the receipt uses");
  assert.match(brief, /show the evidence/i);
  assert.ok(!brief.includes("addresses_request"), "no internal ids reach the agent's brief");
});

test("a criterion the evidence never showed is asked for by name", () => {
  const brief = continuationBrief(review({
    criteria: { criterion_1: "The report is saved in reports/" },
    answers: {
      addresses_request: { kind: "choice", value: "provides_outcome", probabilities: { provides_outcome: 0.9 }, confidence: 0.9, decision: "provides_outcome" },
      unsupported_completion: { kind: "noul", value: 0.1, confidence: null, decision: "no" },
      criterion_1: { kind: "choice", value: "not_shown", probabilities: { not_shown: 0.8, met: 0.1, unmet: 0.1 }, confidence: 0.8, decision: "not_shown" },
    },
  }));
  assert.match(brief, /evidence did not show: The report is saved in reports\//);
});

test("a concern carries its own reason", () => {
  const brief = continuationBrief(review({ status: "concern", detail: "The answer claims the file was written; no write appears in the evidence." }));
  assert.match(brief, /no write appears in the evidence/);
});

test("nothing to address means no brief, and Continue stays as it was", () => {
  assert.equal(continuationBrief(null), null);
  assert.equal(continuationBrief(review({ status: "supported" })), null);
  assert.equal(continuationBrief(review({ status: "unavailable" })), null);
  // An explained blocker is already in the answer the user read; repeating it back as a task would be noise.
  assert.equal(continuationBrief(review({
    answers: {
      addresses_request: { kind: "choice", value: "explains_blocker", probabilities: { explains_blocker: 0.9 }, confidence: 0.9, decision: "explains_blocker" },
      unsupported_completion: { kind: "noul", value: 0.1, confidence: null, decision: "no" },
    },
  })), null);
  // An abstention that leans nowhere is not an accusation: the run completed as "Jev: not verified".
  assert.equal(continuationBrief(review({
    answers: {
      addresses_request: { kind: "choice", value: "provides_outcome", probabilities: { provides_outcome: 0.5, other: 0.25, explains_blocker: 0.25 }, confidence: 0.5, decision: "unclear" },
      unsupported_completion: { kind: "noul", value: 0.5, confidence: null, decision: "unclear" },
    },
  })), null);
});
