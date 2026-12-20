import assert from "node:assert/strict";
import test from "node:test";
import { teamTransfers, observeTransfers } from "../lib/client/teamTransfers.ts";
import { mapHandoffs, teamLinks, teamMapLayout } from "../lib/client/teamMapLayout.ts";
import { teamActivityPresentation } from "../lib/client/teamActivityPresentation.ts";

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

test("returning the task to an earlier owner moves the portraits without replaying older handoffs", () => {
  const spark = { id: "spark" }, mia = { id: "mia" }, einstein = { id: "einstein" };
  const steps = [spark, mia, einstein, spark, mia];
  const handoffs = steps.slice(1).map((to, i) => ({ id: "event" + i, at: 100 + i, from: steps[i], to }));
  for (const grouping of ["tasks", "agents"]) {
    let prev = observeTransfers(null, [], true).current;
    for (let i = 1; i < steps.length; i++) {
      const owner = { id: "root", bot: steps[i], handoffs: handoffs.slice(0, i), transferredFrom: steps[i - 1] };
      // The same participant can supply a prior chat and return as the current owner. Use the actual
      // grouping pass before layout so that earlier chats get their own point only in the task tree.
      const source = { id: "chat", bot: spark, state: "source" };
      const data = teamActivityPresentation({ runId: "root", nodes: [owner, source], edges: [] }, grouping);
      const { portraits } = mapHandoffs(data);
      const actors = new Map([...data.nodes, ...portraits].map(item => [item.id, item.bot.id]));
      assert.equal(actors.size, Math.min(3, i + 1) + (grouping === "tasks" ? 1 : 0));
      const { points } = teamMapLayout(data, 630);
      assert.deepEqual(new Set(points.keys()), new Set(actors.keys()));
      const transfers = teamTransfers(teamLinks(data));
      assert.deepEqual(transfers.map(({ link }) => [actors.get(link.from), actors.get(link.to)]),
        owner.handoffs.map(({ from, to }) => [from.id, to.id]));
      const { fresh, current } = observeTransfers(prev, transfers, i < steps.length - 1);
      assert.deepEqual(fresh.map(t => t.at), [100 + i - 1]);
      prev = current;
    }
  }
});
