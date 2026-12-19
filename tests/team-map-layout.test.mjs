import assert from "node:assert/strict";
import test from "node:test";
import { teamCurve, teamLanes, teamLinks, teamMapLayout } from "../lib/client/teamMapLayout.ts";

const agent = (id, state = "working") => ({ id, state });
const assignment = (from, to) => ({ id: from + ":" + to, from, to, kind: "assignment", label: "Assigned task" });
const owner = agent("owner");

test("one owner needs no invented collaborators, and a handoff keeps the original sender without adding a run", () => {
  const solo = { runId: owner.id, nodes: [owner], edges: [] };
  assert.deepEqual(teamLinks(solo), []);
  const single = teamMapLayout(solo, 360);
  assert.equal(single.points.size, 1);
  assert.ok(single.points.has(owner.id));
  assert.deepEqual(teamMapLayout(solo, 360, 900), single, "one portrait retains its compact layout");

  const transferred = { ...solo, nodes: [{ ...owner, transferredFrom: { id: "spark", name: "Spark" } }] };
  const before = structuredClone(transferred);
  const links = teamLinks(transferred);
  assert.equal(links.length, 1);
  const [handoff] = links;
  assert.equal(handoff.kind, "handoff");
  assert.equal(handoff.to, owner.id);
  assert.equal(handoff.signals, undefined, "a historical handoff without a timestamp adds no signal");
  const recorded = { ...transferred, nodes: [{ ...transferred.nodes[0], transferredAt: 12345 }] };
  assert.deepEqual(teamLinks(recorded)[0].signals, [{ id: handoff.id, at: 12345 }]);
  const { points } = teamMapLayout(transferred, 360);
  assert.equal(points.size, 2);
  assert.ok(points.has(handoff.from) && points.has(handoff.to));
  assert.notDeepEqual(points.get(handoff.from), points.get(handoff.to));
  assert.deepEqual(transferred, before);
});

test("one portrait per agent reuses a visible handoff sender and keeps each directed transfer", () => {
  const prior = { id: "early", name: "Original owner" };
  const shared = { runId: "owner", edges: [assignment("owner", "worker")], nodes: [
    { ...owner, transferredFrom: prior }, { ...agent("worker"), transferredFrom: prior, transferredFromId: "previous:owner" },
  ] };
  const { points } = teamMapLayout(shared, 420);
  assert.equal(points.size, 3);
  assert.ok(points.has("previous:owner"));
  const handoffs = teamLinks(shared).filter(link => link.kind === "handoff");
  assert.deepEqual(handoffs.map(link => link.from), ["previous:owner", "previous:owner"]);
  assert.deepEqual(handoffs.map(link => link.to), ["owner", "worker"]);
  const existing = { ...shared, nodes: [owner, { ...agent("worker"), transferredFrom: prior, transferredFromId: "owner" }] };
  assert.equal(teamMapLayout(existing, 420).points.size, 2);
  assert.equal(teamLinks(existing).find(link => link.kind === "handoff").from, "owner");
});

test("only recorded deliveries get a return arrow, distinct from an assignment or retrieved context", () => {
  const data = { runId: owner.id, nodes: [owner, agent("worker", "completed")], edges: [assignment("owner", "worker")] };
  assert.deepEqual(teamLinks(data), data.edges, "completion alone is not delivery");
  data.edges.push({ id: "return", from: "worker", to: "owner", kind: "context", label: "Result delivered" });
  const links = teamLinks(data);
  assert.deepEqual(links.find(link => link.id === "return"), { ...data.edges[1], kind: "result" });
  assert.equal(data.edges[1].kind, "context", "presentation keeps the stored edge intact");
  const { points } = teamMapLayout(data, 340);
  const from = points.get("worker"), to = points.get(owner.id);
  assert.notEqual(teamCurve(from, to, 340, 1), teamCurve(from, to, 340, 0), "bidirectional traffic uses a separate curve");
  data.edges[1].label = "Context retrieved";
  assert.deepEqual(teamLinks(data), data.edges);
});

test("parallel notes, results and assignments between the same two agents use distinct paths in both directions", () => {
  const links = [assignment("a", "b"), ...["Notes read", "Context retrieved", "Result delivered"].map(label =>
    ({ id: label, from: "b", to: "a", kind: "context", label }))];
  const lanes = teamLanes(links);
  assert.equal(new Set(lanes).size, links.length);
  assert.deepEqual(teamLanes([assignment("a", "b"), assignment("a", "c")]), [0, 0]);
  const data = {
    runId: owner.id, nodes: [owner, agent("left"), agent("middle"), agent("right"), agent("child")],
    edges: [assignment("owner", "left"), assignment("owner", "middle"), assignment("owner", "right"), assignment("right", "child")],
  };
  const { points } = teamMapLayout(data, 600, 650);
  for (const [a, b] of [["left", "middle"], ["left", "right"], ["owner", "left"], ["owner", "child"]]) {
    const pair = { a: points.get(a), b: points.get(b) };
    const paths = links.map(({ from, to }, i) => teamCurve(pair[from], pair[to], 600, lanes[i]));
    assert.equal(new Set(paths).size, links.length);
    assert.ok(paths.every(path => !/NaN|undefined|Infinity/.test(path)));
  }
});

test("the map expands across a wide stage, preserves arrow clearances on resize and caps both axes", () => {
  const data = {
    runId: owner.id, nodes: [owner, agent("a"), agent("b"), agent("c"), agent("d")],
    edges: [assignment("owner", "a"), assignment("owner", "b"), assignment("a", "c"), assignment("b", "d")],
  };
  const compact = teamMapLayout(data, 340);
  assert.deepEqual(teamMapLayout(data, 340, 310), compact, "a short viewport scrolls without shrinking the map");
  assert.equal(compact.portraitScale, 1);
  const wide = teamMapLayout(data, 970, 700);
  assert.equal(wide.height, 700);
  assert.equal(wide.portraitScale, 1.35);
  const a = wide.points.get("a"), b = wide.points.get("b"), c = wide.points.get("c");
  assert.ok(b.x - a.x > 380 && b.x - a.x <= 450);
  assert.ok(c.y - a.y > 210 && c.y - a.y <= 240);
  assert.match(teamCurve(a, b, 970, 0), / Q/, "adjacent portraits are still directly linked");
  for (const [from, to] of [[a, c], [c, a]]) {
    const curve = teamCurve(from, to, 970, 1.8);
    assert.match(curve, / C/, "adjacent rows do not detour to the side after a resize");
    const coords = curve.match(/-?\d+(?:\.\d+)?/g).map(Number);
    const [top, bottom] = [coords[1], coords.at(-1)].sort((x, y) => x - y);
    const radius = 27 * wide.portraitScale;
    assert.ok(top >= a.y + radius + 9 + 20 + 18 + 7, "the route clears both text lines");
    assert.ok(bottom <= c.y - radius - 7, "the route clears the enlarged portrait");
  }
  const large = teamMapLayout(data, 3000, 3000);
  assert.ok(large.height < 800 && large.portraitScale <= 1.35);
  assert.ok(large.points.get("b").x - large.points.get("a").x <= 450);
  assert.deepEqual(teamMapLayout(data, 340), compact);
});

test("two agents can share a wide row or stack vertically in the narrowest panel", () => {
  const data = { runId: owner.id, nodes: [owner, agent("worker")], edges: [assignment(owner.id, "worker")] };
  const small = teamMapLayout(data, 210, 220);
  const wide = teamMapLayout(data, 970, 700);
  assert.equal(small.points.get("owner").x, small.points.get("worker").x);
  assert.ok(small.points.get("owner").y < small.points.get("worker").y);
  assert.equal(wide.points.get("owner").y, wide.points.get("worker").y);
  assert.ok(wide.height > 200 && wide.height < 340);
  assert.equal(wide.portraitScale, 1.35);
});

test("deep hierarchies scroll and keep the side route clear of all labels", () => {
  const chain = Array.from({ length: 10 }, (_, i) => agent("step" + i));
  const data = {
    runId: owner.id, nodes: [owner, ...chain, agent("other")],
    edges: [...chain.map((node, i) => assignment(i ? chain[i - 1].id : owner.id, node.id)), assignment(owner.id, "other")],
  };
  for (const width of [280, 970]) {
    const { points, height, portraitScale } = teamMapLayout(data, width, 700);
    assert.equal(portraitScale, 1);
    assert.ok(height > 1500);
    const curve = teamCurve(points.get("owner"), points.get(chain.at(-1).id), width, 1.8);
    assert.match(curve, / V/);
    for (const { x, width: labelWidth } of points.values()) {
      assert.ok(x - labelWidth / 2 >= 20 && x + labelWidth / 2 <= width - 20);
    }
  }
});

test("delegation cycles use the shortest route from the owner and shared context stays separate", () => {
  const data = {
    runId: owner.id,
    nodes: [owner, agent("worker"), agent("reviewer"), agent("checker"), agent("archive", "source")],
    edges: [
      assignment("owner", "worker"), assignment("worker", "reviewer"), assignment("owner", "reviewer"),
      assignment("reviewer", "checker"), assignment("checker", "owner"),
      { id: "source", from: "archive", to: "owner", kind: "context", label: "Context retrieved" },
    ],
  };
  const { points } = teamMapLayout(data, 390);
  const level = id => points.get(id).y;
  assert.equal(points.size, data.nodes.length);
  assert.ok(level("owner") < level("worker"));
  assert.equal(level("worker"), level("reviewer"));
  assert.ok(level("reviewer") < level("checker"));
  assert.ok(level("checker") < level("archive"));
});

test("a crowded team wraps inside both compact and wide panels and every arrow has drawable endpoints", () => {
  const workers = Array.from({ length: 11 }, (_, i) => agent(`worker-${i}`));
  const data = { runId: owner.id, nodes: [owner, ...workers], edges: workers.map(worker => assignment(owner.id, worker.id)) };
  for (const width of [280, 390, 600]) {
    const { points, height } = teamMapLayout(data, width);
    assert.equal(points.size, data.nodes.length);
    for (const point of points.values()) {
      assert.ok(point.y > 0 && point.y < height);
      assert.ok(point.width > 0 && point.x >= point.width / 2 && point.x + point.width / 2 <= width);
      for (const other of points.values()) {
        if (other === point || other.y !== point.y) continue;
        assert.ok(Math.abs(other.x - point.x) >= (point.width + other.width) / 2, "labels on a row must not overlap");
      }
    }
    for (const { from, to } of teamLinks(data)) {
      const path = teamCurve(points.get(from), points.get(to), width, 0);
      assert.match(path, /^M/);
      assert.doesNotMatch(path, /NaN|undefined|Infinity/);
    }
  }
});
