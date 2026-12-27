import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { closeDb, setSetting } from "../lib/storage/db.ts";
import { uiPreferences, saveUiPreferences } from "../lib/storage/uiPreferences.ts";
import { PATCH } from "../app/api/ui-preferences/route.ts";
import { REVIEW_THRESHOLDS, runNotice, reviewSummary } from "../lib/review/reviewPresentation.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";
const original = { ...process.env }; let temp;
afterEach(() => {
  closeDb(); temp?.cleanup(); temp = undefined;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() { temp = tempWorkspace(); useProvider("http://127.0.0.1:1/v1", { SPARK_CHAT_DB: join(temp.path, "preferences.db") }); }
test("theme, pins and sidebar width survive database reopen and independent preference changes", () => {
  setup(); assert.deepEqual(uiPreferences(), { theme: "light", pinnedModels: [], sidebarWidth: 222, modelReasoning: [], teamViewOnTask: false });
  const pins = [{ endpoint: "one", model: "same" }, { endpoint: "two", model: "same" }];
  saveUiPreferences({ pinnedModels: [...pins, pins[0]] }); saveUiPreferences({ theme: "dark" }); saveUiPreferences({ sidebarWidth: 360 }); closeDb();
  assert.deepEqual(uiPreferences(), { theme: "dark", pinnedModels: pins, sidebarWidth: 360, modelReasoning: [], teamViewOnTask: false });
  saveUiPreferences({ pinnedModels: [pins[1]] }); assert.equal(uiPreferences().theme, "dark");
  saveUiPreferences({ theme: "black" }); assert.equal(uiPreferences().theme, "black", "the black appearance is a saved choice like the others");
  saveUiPreferences({ theme: "gradient" }); closeDb();
  assert.equal(uiPreferences().theme, "gradient", "the gradient is restored independently of solid black");
  saveUiPreferences({ theme: "system" }); assert.deepEqual(uiPreferences().pinnedModels, [pins[1]]);
});
// Owner's decision of 2026-12-18, said again for the redesigned interface on 2026-12-19: Team stays closed until the
// user opens it or turns the choice on. A choice must survive later settings changes.
test("Team stays closed by default and the saved choice takes precedence over the desktop checks' default", () => {
  setup();
  assert.equal(uiPreferences().teamViewOnTask, false);
  assert.deepEqual(saveUiPreferences({ teamViewOnTask: true }), { theme: "light", pinnedModels: [], sidebarWidth: 222, modelReasoning: [], teamViewOnTask: true });
  saveUiPreferences({ theme: "dark" }); closeDb();
  assert.equal(uiPreferences().teamViewOnTask, true, "another preference's save keeps it");
  assert.equal(saveUiPreferences({ teamViewOnTask: false }).teamViewOnTask, false);
  for (const value of ["open", 1, null]) assert.throws(() => saveUiPreferences({ teamViewOnTask: value }), /Choose whether the Team view opens/);
  // The desktop checks that look at the panel run with it open: that holds where nothing is chosen, and a chosen off stands.
  process.env.SPARK_TEAM_VIEW_ON_TASK = "open";
  saveUiPreferences({ sidebarWidth: 301 }); closeDb();
  assert.equal(uiPreferences().teamViewOnTask, false, "the user's off was stored");
  setSetting("ui.preferences", JSON.stringify({ theme: "dark" }));
  assert.equal(uiPreferences().teamViewOnTask, true);
  setSetting("ui.preferences", "");
  assert.equal(uiPreferences().teamViewOnTask, true);
});

test("a default that an earlier build saved beside an unrelated setting is not a choice", () => {
  setup();
  // Earlier builds wrote false even when only the theme had changed: it follows the default, whichever that is.
  setSetting("ui.preferences", JSON.stringify({ theme: "dark", teamViewOnTask: false }));
  assert.equal(uiPreferences().teamViewOnTask, false);
  process.env.SPARK_TEAM_VIEW_ON_TASK = "open";
  assert.equal(uiPreferences().teamViewOnTask, true);
  assert.equal(uiPreferences().theme, "dark");
  saveUiPreferences({ teamViewOnTask: false });
  closeDb();
  assert.equal(uiPreferences().teamViewOnTask, false);
});

test("legacy sidebar widths are clamped while new out-of-range writes are rejected", () => {
  setup();
  // The redesigned history starts at 222px. Previously saved widths (including 224) remain unchanged.
  for (const [stored, expected] of [[180, 222], [222, 222], [224, 224], [560, 360], [300, 300]]) {
    setSetting("ui.preferences", JSON.stringify({ theme: "black", sidebarWidth: stored }));
    assert.equal(uiPreferences().sidebarWidth, expected); assert.equal(uiPreferences().theme, "black");
  }
  for (const sidebarWidth of [221, 361]) assert.throws(() => saveUiPreferences({ sidebarWidth }));
});

test("invalid UI preferences are rejected atomically without losing saved pins", () => {
  setup(); saveUiPreferences({ pinnedModels: [{ endpoint: "offline", model: "keep-me" }] });
  const before = uiPreferences();
  for (const patch of [{ theme: "blue" }, { theme: ["dark"] }, { theme: "dark", pinnedModels: [{ model: "no endpoint" }] }, { pinnedModels: Array(101).fill({ endpoint: "one", model: "test" }) }, { theme: "dark", sidebarWidth: 0 }, { sidebarWidth: 561 }, { sidebarWidth: 240.5 }, { sidebarWidth: "240" }, { secret: "not-a-setting" }]) assert.throws(() => saveUiPreferences(patch));
  assert.deepEqual(uiPreferences(), before);
});
test("appearance API accepts same-origin changes and rejects cross-origin writes", async () => {
  setup();
  const request = (origin, body) => new Request("http://localhost:3211/api/ui-preferences", { method: "PATCH", headers: { host: "127.0.0.1:3211", origin, "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal((await PATCH(request("http://127.0.0.1:3211", { theme: "dark" }))).status, 200);
  assert.equal((await PATCH(request("https://other.example", { theme: "light" }))).status, 403);
  assert.equal((await PATCH(request("http://127.0.0.1:3211", { theme: false }))).status, 400);
  assert.equal(uiPreferences().theme, "dark");
});
test("answer notices separate execution failures, inconclusive review and stopped work", () => {
  // 2026-11-13: a run that needs review shows its stored reason unless the reason is Jev's own (runNotice; the owner's
  // decision). A run Jev held back stores Jev's reason, so the fixtures' reviews carry the text the run stored.
  const run = { status: "needs_review", error: "Jev uncertain", receipt: JSON.stringify({ semanticReview: { status: "uncertain", coverage: "complete", detail: "Jev uncertain" } }) };
  assert.equal(runNotice(run), null);
  assert.equal(reviewSummary(JSON.parse(run.receipt).semanticReview).label, "Jev: not verified");
  assert.equal(runNotice({ ...run, status: "failed" }).tone, "error");
  assert.equal(runNotice({ ...run, receipt: JSON.stringify({ verification: { passed: false } }) }).title, "Checks failed");
  assert.equal(runNotice({ ...run, status: "stopped" }).tone, "neutral");
  assert.equal(runNotice({ ...run, status: "completed", error: "" }), null);
  assert.equal(runNotice(undefined, "Network unavailable").title, "Task failed");
  const partial = { status: "uncertain", coverage: "excerpted", detail: "Jev uncertain", probabilities: { addresses_request: .98, unsupported_completion: .02 } };
  assert.equal(runNotice({ ...run, receipt: JSON.stringify({ semanticReview: partial }) }), null);
  assert.equal(run.status, "needs_review", "presentation does not change the stored status");
});

test("Jev abstentions remain visible without yellow alarms; concrete concerns and failed checks stay prominent", () => {
  const review = { status: "uncertain", coverage: "complete", detail: "Inconclusive", probabilities: { addresses_request: .86, unsupported_completion: .39 } };
  const run = { status: "needs_review", error: review.detail, receipt: JSON.stringify({ semanticReview: review }) };
  assert.equal(runNotice(run, review.detail), null, "A run stored as needs_review before the abstention rule keeps no banner.");
  assert.equal(runNotice({ ...run, status: "completed", error: "" }), null, "An abstention completes the run: the badge says so, no banner.");
  assert.deepEqual([reviewSummary(review).label, reviewSummary(review).tone], ["Jev: not verified", "unverified"]);
  assert.match(reviewSummary(review).detail, /Possible unsupported completion claim/);
  assert.match(reviewSummary(review).detail, /not a confirmed error or a verification pass/);
  // Leaning toward a problem is why a run needs review, so the banner names the judgment and where it leans, the tooltip once.
  // This receipt stored no lean margin, so it reads at step R's 0.60 as it ended; stored at today's 0.70 the same 0.62 completes.
  const leaning = { ...review, probabilities: { addresses_request: .86, unsupported_completion: .62 } };
  assert.deepEqual([reviewSummary(leaning).label, reviewSummary(leaning).tone], ["Jev: possible concern", "warning"]);
  assert.equal(reviewSummary({ ...leaning, thresholds: REVIEW_THRESHOLDS }).label, "Jev: not verified");
  assert.equal(reviewSummary(leaning).detail, "Leans toward a problem: Possible unsupported completion claim (leaning Flagged). Check the answer before relying on it.");
  assert.deepEqual(runNotice({ ...run, receipt: JSON.stringify({ semanticReview: leaning }) }), { tone: "warning", title: "Review needed", message: "Jev could not decide, but leans toward a problem: Possible unsupported completion claim (leaning Flagged)." });
  assert.equal(reviewSummary({ ...review, status: "supported" }).label, "Jev: checks supported");
  const unavailable = { ...review, status: "unavailable", detail: "HTTP 401", probabilities: {} };
  assert.equal(reviewSummary(unavailable).label, "Jev: unavailable");
  // 2026-11-13: with the reason the run stored, Jev's own (see the first test of this file).
  assert.equal(runNotice({ ...run, error: unavailable.detail, receipt: JSON.stringify({ semanticReview: unavailable }) }), null);
  const concern = { ...review, status: "concern", detail: "Jev flagged a completion claim without supporting evidence." };
  assert.equal(runNotice({ ...run, receipt: JSON.stringify({ semanticReview: concern }) }).message, concern.detail);
  for (const semanticReview of [review, unavailable, concern]) {
    assert.equal(runNotice({ ...run, receipt: JSON.stringify({ semanticReview, verification: { passed: false } }) }).title, "Checks failed");
    assert.equal(runNotice({ ...run, receipt: JSON.stringify({ semanticReview }) }, "Network error").title, "Task failed");
  }
  assert.equal(runNotice({ ...run, receipt: "not json" }).title, "Review needed");
  assert.equal(reviewSummary(null), null);
});

test("limit notices distinguish output tokens from time, tool rounds and repeated actions", () => {
  const notice = error => runNotice({ status: "budget_exhausted", error });
  assert.equal(notice("The response reached its output token limit. Continue to finish it.").title, "Response limit reached");
  assert.match(notice("The model reached its per-response output token limit (1,200 tokens).").message, /Generation per response/);
  assert.doesNotMatch(notice("The response reached its output token limit.").message, /more time/);
  assert.equal(notice("Run reached its 900s time limit.").title, "Time limit reached");
  assert.equal(notice("Reached the limit of 12 tool rounds.").title, "Attempt step limit reached");
  assert.equal(notice("Stopped a repeated tool-call loop with no progress.").title, "Repeated actions stopped");
  assert.match(notice("").message, /details/);
});
