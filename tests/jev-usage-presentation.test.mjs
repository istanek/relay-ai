import test from "node:test";
import assert from "node:assert/strict";
import { jevDurationFigure, jevPurposeLabel, jevRequestLine, jevTokenFigure, jevTrackingNote, jevUsageScope } from "../lib/client/jevUsagePresentation.ts";

const totals = overrides => ({ requests: 3, succeeded: 2, failed: 1, pending: 0, inputTokens: 1200, outputTokens: 0,
  usageReported: 2, durationMs: 2500, timedRequests: 3, ...overrides });

test("Jev usage keeps missing tokens and timing distinct from a reported zero", () => {
  const unknown = totals({ inputTokens: null, outputTokens: null, usageReported: 0, durationMs: null, timedRequests: 0 });
  assert.equal(jevTokenFigure(unknown.inputTokens, unknown), "Not reported");
  assert.equal(jevTokenFigure(unknown.outputTokens, unknown), "Not reported");
  assert.equal(jevDurationFigure(unknown), "Not measured");
  const zero = totals({ requests: 1, usageReported: 1, durationMs: 0, timedRequests: 1 });
  assert.equal(jevTokenFigure(0, zero), "0");
  assert.equal(jevDurationFigure(zero), "0 ms");
});

test("partial provider tokens and ongoing timing are visibly incomplete", () => {
  const partial = totals();
  assert.equal(jevTokenFigure(partial.inputTokens, partial), "1,200 (partial)");
  assert.equal(jevTokenFigure(partial.outputTokens, partial), "0 (partial)");
  assert.equal(jevDurationFigure(partial), "2.5 s");
  assert.equal(jevDurationFigure(totals({ pending: 1, timedRequests: 2 })), "2.5 s (partial)");
});

test("request statuses never claim correct judgments and omit empty statuses", () => {
  assert.equal(jevRequestLine(totals()), "3 requests · 2 received · 1 failed");
  assert.equal(jevRequestLine(totals({ requests: 1, succeeded: 0, failed: 0, pending: 1 })), "1 request · 1 unfinished");
  assert.equal(jevRequestLine(totals({ requests: 0, succeeded: 0, failed: 0 })), "No recorded requests");
});

test("Jev usage states its run, shared-task or time-window scope", () => {
  assert.equal(jevUsageScope("run"), "This run only.");
  assert.equal(jevUsageScope("task"), "Whole task, including workers and Continue.");
  assert.equal(jevUsageScope("week"), "Requests recorded in this time window.");
  assert.match(jevTrackingNote(Date.UTC(2026, 9, 13, 12)), /2026.*Earlier requests may be missing/);
  assert.equal(jevTrackingNote(NaN), "Earlier requests may be missing from this record.");
});

test("purpose labels describe all current Jev uses and never expose an unknown raw label", () => {
  assert.deepEqual(["start_task_route", "start_specialist", "start_coding_intent", "start_checkable", "plan_review", "research_relevance", "semantic_review"].map(jevPurposeLabel),
    ["Task routing", "Specialist selection", "Coding intent", "Task checkability", "Plan review", "Search relevance", "Answer and source review"]);
  assert.equal(jevPurposeLabel("private-task-or-provider-text"), "Other judgment");
});
