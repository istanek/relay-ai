import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

// The owner's word of 2026-12-19 on the redesigned map: each card names the model its agent runs on, and only that;
// the role and the count of subagents stay in the details, and the Session panel lists a task's subagents. Before the
// redesign a card had the line; the redesign's card was a portrait, a name and one line, with the model in the
// details of the selected card. The app has no component harness here, so what the card says is read at the source.
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
/** The rule of a card's model line in the stylesheet, and the height it gives the line. */
function modelLine() {
  const rule = /\.sp-team-map \.sp-team-model \{([^}]*)\}/.exec(read("app/teamPanel.css"))?.[1] ?? "";
  return { rule, height: Number(/line-height: (\d+)px/.exec(rule)?.[1]) };
}
const model = { model: "glm-5.3-flash", connection: "GB300" };
/** The same task with a model recorded for every run; a retrieved source is no run and has none. */
const named = data => ({ ...data, nodes: data.nodes.map(node => node.state === "source" ? node : { ...node, ...model }) });
/** The heights at which a curve starts and ends. */
const heights = path => { const coords = path.match(/-?\d+(?:\.\d+)?/g).map(Number); return [coords[1], coords.at(-1)]; };
/** Under a portrait of 27 px radius: 8 px of clearance, then the name and the one line every card has. */
const RADIUS = 27, CLEARANCE = 8, TEXT = 9 + 20 + 18;

test("a card that names its model has a third line: the rows stand that line further apart and arrows below a card pass under it", () => {
  const line = modelLine().height;
  assert.ok(line > 0, "the height of the model line was not read from app/teamPanel.css");
  const plain = { runId: owner.id, nodes: [owner, agent("a"), agent("b"), agent("c")],
    edges: [assignment("owner", "a"), assignment("owner", "b"), assignment("a", "c")] };
  // One column, two and four: the narrowest panel, a usual one and a wide one, none taller than the map needs.
  for (const width of [210, 340, 970]) {
    const before = teamMapLayout(plain, width), after = teamMapLayout(named(plain), width);
    const rows = new Set([...after.points.values()].map(point => point.row)).size;
    assert.equal(rows, width === 210 ? 4 : 3);
    assert.equal(after.portraitScale, before.portraitScale);
    assert.equal(after.height, before.height + rows * line, "a line more under every row, the last included");
    for (const [id, point] of after.points) {
      const old = before.points.get(id);
      assert.deepEqual([point.x, point.width, point.row, point.column], [old.x, old.width, old.row, old.column], "each card keeps its place in its row");
      assert.equal(point.y, old.y + point.row * line);
    }
    const [top, a, c] = ["owner", "a", "c"].map(id => after.points.get(id));
    const [start, end] = heights(teamCurve(top, a, width, 0));
    const [oldStart, oldEnd] = heights(teamCurve(before.points.get("owner"), before.points.get("a"), width, 0));
    assert.equal(start, top.y + RADIUS + CLEARANCE + TEXT + line, "an arrow to the row below starts under the model line");
    assert.equal(end - start, oldEnd - oldStart, "and has the room between the rows it had");
    assert.equal(heights(teamCurve(a, top, width, 1.8))[1], start, "a result that comes back ends under the line too");
    assert.equal(heights(teamCurve(a, c, width, 0))[0], a.y + RADIUS + CLEARANCE + TEXT + line, "also where the arrow goes round a row between");
  }
  // A tall, wide stage enlarges the portraits; the lines under them keep their size and the routes still clear them.
  const wide = teamMapLayout(named(plain), 970, 700), radius = RADIUS * wide.portraitScale;
  assert.equal(wide.height, 700);
  assert.equal(wide.portraitScale, 1.35);
  const upper = wide.points.get("a"), lower = wide.points.get("c");
  for (const [from, to] of [[upper, lower], [lower, upper]]) {
    const [first, last] = heights(teamCurve(from, to, 970, 1.8)).sort((x, y) => x - y);
    assert.ok(first >= upper.y + radius + TEXT + line + 7, "the route clears all three text lines");
    assert.ok(last <= lower.y - radius - 7, "the route clears the enlarged portrait");
  }
});

test("a card without a known model keeps its two lines, and a row keeps room for the line once one of its cards has it", () => {
  const line = modelLine().height, under = point => point.y + RADIUS + CLEARANCE + TEXT;
  // A retrieved source stands in the last row and names no model: nothing is kept free under it.
  const sourced = { runId: owner.id, nodes: [owner, agent("worker"), agent("archive", "source")],
    edges: [assignment("owner", "worker"), { id: "source", from: "archive", to: "owner", kind: "context", label: "Context retrieved" }] };
  const before = teamMapLayout(sourced, 340), after = teamMapLayout(named(sourced), 340);
  assert.equal(after.height, before.height + 2 * line, "the rows of the two runs get the line, the row of the source does not");
  const top = after.points.get("owner"), archive = after.points.get("archive");
  assert.deepEqual(heights(teamCurve(archive, top, 340, 0)), [archive.y - RADIUS - CLEARANCE, under(top) + line],
    "the source's context leaves its portrait as before and reaches the owner under the owner's model line");
  // In one row an arrow passes under its neighbours' text, so it starts under their model line also where its own card has none.
  const mixed = { runId: owner.id, nodes: [{ ...owner, ...model }, { ...agent("a"), ...model }, agent("b"), agent("d")],
    edges: [assignment("owner", "a"), assignment("owner", "b"), assignment("b", "d")] };
  const { points } = teamMapLayout(mixed, 340);
  assert.equal(points.get("a").y, points.get("b").y);
  assert.equal(heights(teamCurve(points.get("b"), points.get("d"), 340, 0))[0], under(points.get("b")) + line);
  // The layout follows what the card shows (teamModelLabel): a run of which only the connection is known has the line.
  // The rows then stand the line further apart everywhere, and a row without it keeps its arrows close to its text.
  const partly = { ...sourced, nodes: sourced.nodes.map(node => node.id === "worker" ? { ...node, connection: "GB300" } : node) };
  const some = teamMapLayout(partly, 340), first = some.points.get("owner");
  assert.equal(some.height, after.height);
  assert.equal(some.points.get("worker").y - first.y, after.points.get("worker").y - top.y);
  assert.equal(heights(teamCurve(first, some.points.get("worker"), 340, 0))[0], under(first));
});

test("the card says its model as the Session panel does, on one line the stylesheet cuts, and in the name a screen reader says", () => {
  const map = read("app/TeamMap.tsx"), { rule } = modelLine();
  // One label in three places: the card, the details of the selected card and the Session panel's line of a teammate.
  assert.match(map, /const model = teamModelLabel\(node\);/);
  assert.match(read("app/SessionPanel.tsx"), /\{teamModelLabel\(mate\) && <em>\{teamModelLabel\(mate\)\}<\/em>\}/);
  assert.match(read("app/TeamActivityView.tsx"), /\{teamModelLabel\(node\) && <p className="sp-team-assignment" data-team-model>Model: \{teamModelLabel\(node\)\}<\/p>\}/,
    "the details of the selected card keep their line");
  // On the card itself, under its one line, selected or not; where no model is known there is no line and no placeholder.
  assert.match(map, /<span className=\{`sp-team-status \$\{node\.state\}`\}>\{subtitle\}<\/span>\s*\{model && <span className="sp-team-model">\{model\}<\/span>\}\s*<\/button>/);
  // The card is a button whose aria-label is its whole name: the model comes after what it said before.
  assert.match(map, /aria-label=\{\[\.\.\.new Set\(\[node\.bot\.name, node\.role, subtitle, node\.status\]\), \.\.\.\(model \? \[model\] : \[\]\)\]\.join\(", "\)\}/);
  // A name longer than the card is cut by the stylesheet with an ellipsis. The interface has no tooltips
  // (tests/accessibility.test.mjs), so the whole name is in the details of the card and in the Session panel.
  for (const declaration of ["max-width: 100%", "overflow: hidden", "white-space: nowrap", "text-overflow: ellipsis"]) {
    assert.ok(rule.includes(declaration), `.sp-team-map .sp-team-model has no "${declaration}"`);
  }
  // Only the model: the count of subagents and the delegated runs are not drawn on a card of the map.
  assert.doesNotMatch(map, /subagents|\.tasks\b|assignmentSummary/);
});
