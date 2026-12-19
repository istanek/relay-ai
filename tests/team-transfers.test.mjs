import assert from "node:assert/strict";
import test from "node:test";
import { teamTransfers, observeTransfers } from "../lib/client/teamTransfers.ts";

const link = { id: "delegated", from: "owner", to: "team", kind: "assignment", label: "Assigned task" };
const event = (id, at) => ({ id, at });
const reply = { ...link, id: "packet", from: "team", to: "owner", kind: "result", label: "Result delivered" };
const task = { ...link, signals: [event("t1", 1),event("t2", 5)] };
const results = { ...reply, signals: [event("r1", 3),event("r2", 7)] };

test("replay sorts recorded transfers across grouped edges and marks undated legacy links", () => {
  const events = teamTransfers([results, task, { ...link, id: "legacy" }]);
  assert.deepEqual(events.map(item => item.at), [1,3,5,7,null]);
  assert.deepEqual(events.map(item => item.link.kind), ["assignment","result","assignment","result","assignment"]);
});

test("repeated polls, row order changes and a sliding history window do not play a transfer twice", () => {
  const first = observeTransfers(null, teamTransfers([task]), true);
  assert.deepEqual(first.fresh, []);
  const next = observeTransfers(first.current, teamTransfers([results, task]), true);
  assert.deepEqual(next.fresh.map(item => item.at), [3,7]);
  const limited = observeTransfers(next.current, teamTransfers([task, { ...results, id:"newest", signals: [event("r2", 7)] }]), true);
  assert.deepEqual(limited.fresh, []);
  const end = observeTransfers(limited.current, teamTransfers([task, results, { ...reply, signals: [event("r3", 9)] }]), false);
  assert.deepEqual(end.fresh.map(item => item.at), [9]);
  assert.deepEqual(observeTransfers(end.current, teamTransfers([link]), false).fresh, []);
});

test("a single delivery can convey context from several agents, each shown on its own path", () => {
  const first = observeTransfers(null, [], true);
  const links = [results, { ...results, id:"another", from: "other" }];
  assert.equal(observeTransfers(first.current, teamTransfers(links), true).fresh.length, 4);
  assert.equal(observeTransfers(null, teamTransfers(links), false).fresh.length, 0);
});
