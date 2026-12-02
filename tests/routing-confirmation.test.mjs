import test from "node:test";
import assert from "node:assert/strict";
import { needsRoutingConfirmation, routingDecisionGate } from "../lib/client/routingConfirmation.ts";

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
