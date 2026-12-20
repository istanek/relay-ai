import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { needsRoutingConfirmation, routingDecisionGate, routingProgressText,
  ROUTING_COUNTED_AFTER_S, ROUTING_REASON_AFTER_S, ROUTING_WAIT_MS } from "../lib/client/routingConfirmation.ts";

test("a different assigned bot requires a user choice", () => {
  assert.equal(needsRoutingConfirmation("spark", "einstein"), true);
  assert.equal(needsRoutingConfirmation("spark", "mia"), true);
  assert.equal(needsRoutingConfirmation("einstein", "mia"), true);
});
test("a task already assigned to the selected bot needs no transfer confirmation", () => {
  for (const id of ["spark", "mia", "einstein"]) assert.equal(needsRoutingConfirmation(id, id), false);
});
test("a coding team that another bot leads asks in the coder's own chat too", () => {
  // Owner's request of 2026-12-02: a coding task given to Mia started under Spark, the coordinator, without a question.
  assert.equal(needsRoutingConfirmation("mia", "mia", "spark"), true, "Mia writes either way; Spark would plan first and review");
  assert.equal(needsRoutingConfirmation("spark", "mia", "spark"), true, "the coordinator's own chat asks as before");
  assert.equal(needsRoutingConfirmation("einstein", "mia", "spark"), true);
  assert.equal(needsRoutingConfirmation("mia", "mia", undefined), false, "no team: the request is simply Mia's");
});
test("a suggestion waits for a person and settles once even after double click or navigation", async () => {
  for (const choice of ["transfer", "stay", "cancel"]) {
    const controller = new AbortController(), gate = routingDecisionGate(controller.signal);
    let observed = false;
    gate.result.then(() => { observed = true; });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(observed, false);
    assert.equal(gate.choose(choice), true);
    assert.equal(gate.choose("transfer"), false);
    controller.abort();
    assert.equal(await gate.result, choice);
  }
});
test("leaving the chat or unmounting cancels a pending offer without approving it", async () => {
  const controller = new AbortController(), gate = routingDecisionGate(controller.signal);
  controller.abort();
  assert.equal(await gate.result, "cancel");
  assert.equal(gate.choose("transfer"), false);
  assert.equal(await routingDecisionGate(controller.signal).result, "cancel");
});
test("what routing has to say stands under the message box whenever there is something to say", () => {
  // Cancel routing in a chat that already had a run said nothing where the user was looking. The redesign showed the
  // notice under the message box only while a run worked or in a chat without one; otherwise it was a footnote of the
  // Team view, which stays closed until the user opens it (review before 3.3.0). The same took away "Automatic routing
  // is unavailable; continuing with ..." once that run had finished. app/page.tsx has no component harness here, so
  // this pins its wiring at the source; scripts/ui-coding-orchestration.mjs reads the notice in the window.
  const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /setCodingRoutingNotice\("Routing cancelled\. Your message is still in the composer\."\);/);
  assert.match(page, /\{codingRoutingNotice && <p className="sp-coding-routing-notice" role="status">\{codingRoutingNotice\}<\/p>\}/);
});
test("the routing card says that it checks the team, from five seconds how long it has waited, and from eight why", () => {
  // The words the card had in its component (app/RoutingProgress.tsx since 2.2.0), now in a function a test can read.
  const heading = "Choosing who handles this task…";
  for (const seconds of [0, 1, 4]) {
    assert.deepEqual(routingProgressText(seconds), { heading, detail: "Checking the available team. Your draft is saved." });
  }
  for (const seconds of [5, 7]) {
    assert.deepEqual(routingProgressText(seconds), { heading, detail: `Waiting for the routing service · ${seconds}s. Your task has not started yet.` });
  }
  // Owner's word of 2026-12-19, "Zmizely: důvod čekání při směrování ... tohle oprav": the reason for waiting is shown
  // again. Until the redesign of 3.3.0 the line of hints under the message box said it after eight seconds, in exactly
  // this sentence (app/RoutingStatus.tsx at 0e29acb, since 2.9.0); the redesign took the line away while a task is
  // routed, and the card only counted. So the heading stayed the same at every second in this test until that word,
  // and from eight seconds it is now the sentence main had, over the seconds the card counts.
  const reason = "Choosing who handles this task… its model is still loading or busy.";
  for (const seconds of [8, 9, 60, 239]) {
    assert.deepEqual(routingProgressText(seconds), { heading: reason, detail: `Waiting for the routing service · ${seconds}s. Your task has not started yet.` });
  }
  assert.equal(ROUTING_REASON_AFTER_S, 8, "as main waited before it gave the reason");
  assert.ok(ROUTING_COUNTED_AFTER_S < ROUTING_REASON_AFTER_S && ROUTING_REASON_AFTER_S * 1000 < ROUTING_WAIT_MS,
    "the reason comes after the count has begun and long before the page gives the question up");
  // The component has no harness here: that it shows both lines as one status, beside its Cancel, is read at the source.
  const card = readFileSync(new URL("../app/RoutingProgress.tsx", import.meta.url), "utf8");
  assert.match(card, /const \{ heading, detail \} = routingProgressText\(seconds\);/);
  assert.match(card, /<div role="status"><strong>\{heading\}<\/strong><span>\{detail\}<\/span><\/div>\s*<button type="button" className="sp-btn" onClick=\{onCancel\}>Cancel routing<\/button>/);
  const page = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /\{routingChecking && <RoutingProgress onCancel=\{cancelRouting\} \/>\}/);
});
