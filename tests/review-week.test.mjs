import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { closeDb, createConversation, db, insertRun, saveReceipt } from "../lib/storage/db.ts";
import { reviewWeekLine } from "../lib/review/reviewPresentation.ts";
import { reviewWeek } from "../lib/review/reviewWeek.ts";
import { tempWorkspace } from "./helpers.mjs";

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  return createConversation("Review week");
}

const DAY = 24 * 60 * 60 * 1000;
const choice = (decision, options) => ({ kind: "choice", value: decision, probabilities: options, confidence: 0.9, decision });
const now = Date.UTC(2026, 9, 5, 12);

/** A finished run with its review, ended `agoDays` ago. */
function finished(conversationId, id, agoDays, review) {
  insertRun({ id, conversation_id: conversationId, status: "completed", workspace: "w", endpoint: "test", model: "m", started: now - agoDays * DAY - 1000 });
  if (review) saveReceipt(id, { changes: [], semanticReview: review });
  db().prepare("UPDATE runs SET ended = ? WHERE id = ?").run(now - agoDays * DAY, id);
}

const supported = { status: "supported", coverage: "complete", probabilities: {}, detail: "", model: "jev", inputHash: "h", ms: 1, usage: null,
  answers: { addresses_request: choice("provides_outcome", { provides_outcome: 0.95, explains_blocker: 0.03, other: 0.02 }) } };
const unmetCriterion = { ...supported, status: "uncertain",
  answers: { criterion_1: choice("unmet", { met: 0.05, unmet: 0.9, not_shown: 0.05 }) } };
const noLean = { ...supported, status: "uncertain",
  answers: { addresses_request: choice("provides_outcome", { provides_outcome: 0.95, explains_blocker: 0.03, other: 0.02 }) } };

test("the week counts what Jev decided, by what the runs already stored", () => {
  const conversation = setup();
  finished(conversation.id, "verified", 1, supported);
  finished(conversation.id, "held", 2, unmetCriterion);
  finished(conversation.id, "held-again", 3, unmetCriterion);
  finished(conversation.id, "unverified", 4, noLean);
  finished(conversation.id, "no-review", 1, null);
  // Nine days back: outside the window, and the window is what the summary is for.
  finished(conversation.id, "older", 9, unmetCriterion);
  const week = reviewWeek(now);
  assert.deepEqual({ reviewed: week.reviewed, supported: week.supported, needsReview: week.needsReview, notVerified: week.notVerified, unavailable: week.unavailable },
    { reviewed: 4, supported: 1, needsReview: 2, notVerified: 1, unavailable: 0 });
  assert.deepEqual(week.reasons, [{ reason: "an acceptance criterion was not shown to be met", runs: 2 }, { reason: "uncertain", runs: 1 }]);
  assert.equal(reviewWeekLine(week),
    "4 runs reviewed in 7 days: 1 verified, 2 held back, 1 not verified. Most often: an acceptance criterion was not shown to be met (2).");
});

test("no reason names a criterion's text", () => {
  const conversation = setup();
  // A criterion label can be the user's own words; the summary is meant to be pasteable into an issue.
  finished(conversation.id, "held", 1, { ...unmetCriterion, criteria: { criterion_1: "Deploy to prod-eu using the key in my email" } });
  const week = reviewWeek(now);
  assert.equal(week.reasons.length, 1);
  assert.doesNotMatch(JSON.stringify(week), /prod-eu|my email/);
});

test("a week with nothing to report says so plainly", () => {
  const conversation = setup();
  finished(conversation.id, "old", 30, unmetCriterion);
  assert.equal(reviewWeekLine(reviewWeek(now)), "No runs were reviewed in the last 7 days.");
});

test("a receipt from an older version, or half-written, does not fail the summary", () => {
  const conversation = setup();
  finished(conversation.id, "good", 1, supported);
  insertRun({ id: "torn", conversation_id: conversation.id, status: "completed", workspace: "w", endpoint: "test", model: "m", started: now - DAY });
  db().prepare("UPDATE runs SET receipt = ?, ended = ? WHERE id = ?").run('{"semanticReview": {"status"', now - DAY, "torn");
  insertRun({ id: "statusless", conversation_id: conversation.id, status: "completed", workspace: "w", endpoint: "test", model: "m", started: now - DAY });
  db().prepare("UPDATE runs SET receipt = ?, ended = ? WHERE id = ?").run('{"semanticReview": {"detail": "from an older build"}}', now - DAY, "statusless");
  assert.equal(reviewWeek(now).reviewed, 1);
});
