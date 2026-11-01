import test from "node:test";
import assert from "node:assert/strict";
import { needsRoutingConfirmation, routingDecisionGate } from "../lib/routingConfirmation.ts";

test("a different assigned bot requires a user choice", () => {
  assert.equal(needsRoutingConfirmation("spark", "einstein"), true);
  assert.equal(needsRoutingConfirmation("spark", "mia"), true);
  assert.equal(needsRoutingConfirmation("einstein", "mia"), true);
});
test("a task already assigned to the selected bot needs no transfer confirmation", () => {
  for (const id of ["spark", "mia", "einstein"]) assert.equal(needsRoutingConfirmation(id, id), false);
});

test("a worker-hosted chat asks before another bot takes coordination", () => {
  assert.equal(needsRoutingConfirmation("mia", "mia", "spark"), true);
  assert.equal(needsRoutingConfirmation("spark", "mia", "spark"), true);
  assert.equal(needsRoutingConfirmation("spark", "spark", "spark"), false);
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
