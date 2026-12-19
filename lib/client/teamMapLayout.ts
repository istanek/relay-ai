import { teamModelLabel, type TeamMapSnapshot } from "./teamActivityPresentation";
import type { TeamActivityEdge } from "../team/teamActivityTypes";
import type { BotIdentity } from "../team/botTypes";

export type Lane = "assignment" | "result" | "context" | "handoff";
export type Link = Omit<TeamActivityEdge, "kind"> & { kind: Lane };
/** `labels` is the height of the text under the portraits of the point's row: an arrow below a card starts or ends under it. */
type Point = { x: number; y: number; row: number; column: number; portraitScale: number; width: number; labels: number };
const RADIUS = 27, LABELS = 9 + 20 + 18, CLEARANCE = 8;
/** The third line of a card that names its model: the line height of `.sp-team-model` in app/teamPanel.css. */
const MODEL_LINE = 16;
const MIN_ROW = 151, MAX_ROW = 240;
const previous = (id: string) => "previous:" + id;

/** A run can return to an earlier owner. Draw every recorded hop without adding work to that owner's history. */
export function mapHandoffs(data: TeamMapSnapshot) {
  const portraits: { id: string; owner: string; bot: BotIdentity }[] = [];
  const links: Link[] = [];
  for (const node of data.nodes) {
    if (node.handoffs?.length) {
      const points = new Map([[node.bot.id, node.id]]);
      const point = (bot: BotIdentity) => {
        const existing = points.get(bot.id) ?? (data.grouping === "agents" && data.nodes.find(n => n.bot.id === bot.id)?.id);
        if (existing) return existing;
        const id = previous(node.id) + ":" + bot.id;
        points.set(bot.id, id);
        portraits.push({ id, owner: node.id, bot });
        return id;
      };
      for (const { id, from, to, at } of node.handoffs) {
        links.push({ id, from: point(from), to: point(to), label: "Handed over", kind: "handoff", signals: [{ id, at }] });
      }
      continue;
    }
    if (!node.transferredFrom) continue;
    const id = previous(node.id);
    if (!node.transferredFromId) portraits.push({ id, owner: node.id, bot: node.transferredFrom });
    links.push({
      id, from: node.transferredFromId ?? id, to: node.id, label: "Handed over", kind: "handoff",
      ...(node.transferredAt !== undefined && { signals: [{ id, at: node.transferredAt }] }),
    });
  }
  return { portraits, links };
}

/** A returned result is a recorded delivery. Finishing an assignment alone does not establish one. */
export function teamLinks(data: TeamMapSnapshot): Link[] {
  const links: Link[] = data.edges.map(edge => ({
    ...edge, kind: edge.kind === "context" && edge.label === "Result delivered" ? "result" : edge.kind,
  }));
  return links.concat(mapHandoffs(data).links);
}

/** Use the shortest assignment path. An agent may receive work from multiple parents or delegate back. */
function levels(data: TeamMapSnapshot) {
  const depths = new Map([[data.runId, 0]]);
  for (const [from, depth] of depths) {
    for (const edge of data.edges) {
      if (edge.from === from && edge.kind === "assignment" && !depths.has(edge.to)) depths.set(edge.to, depth + 1);
    }
  }
  const groups = new Map<number, string[]>();
  const { portraits } = mapHandoffs(data);
  for (const node of data.nodes) {
    const depth = node.state === "source" ? Infinity : depths.get(node.id) ?? 1;
    const ids = groups.get(depth) ?? [];
    for (const prior of portraits) if (prior.owner === node.id) ids.push(prior.id);
    ids.push(node.id);
    groups.set(depth, ids);
  }
  return [...groups].sort(([a],[b]) => a - b).map(([, ids]) => ids);
}

function teamRows(data: TeamMapSnapshot, width: number) {
  const columns = width < 230 ? 1 : Math.min(4, Math.max(2, Math.floor((width - 16) / 132)));
  const groups = levels(data);
  const rows: string[][] = [];
  const ids = groups.flat();
  if (ids.length === 2 && columns > 1) return [ids];
  for (const group of groups) {
    const size = Math.ceil(group.length / Math.ceil(group.length / columns));
    for (let i = 0; i < group.length; i += size) rows.push(group.slice(i, i + size));
  }
  return rows;
}

// Keep a readable minimum for scrolling. Only enlarge portraits if the stage can fit every row.
export function teamMapLayout(data: TeamMapSnapshot, width: number, availableHeight = 0) {
  const rows = teamRows(data, width);
  const points = new Map<string, Point>();
  if (!rows.length) return { points, height: 0, portraitScale: 1 };
  // A card that names its model (app/TeamMap.tsx) has a third line. A row with such a card keeps room for the line
  // under all its cards, and once one row has it all rows stand that much further apart, so they stay evenly spaced.
  // A map on which no model is known is laid out as it was.
  const named = new Set(data.nodes.filter(node => teamModelLabel(node)).map(node => node.id));
  const lines = rows.map(row => row.some(id => named.has(id)) ? MODEL_LINE : 0), line = Math.max(...lines);
  const minRow = MIN_ROW + line, maxRow = MAX_ROW + line;
  const spans = rows.length - 1;
  const top = spans ? 46 : 64, bottom = (spans ? 86 : 105) + lines[spans];
  const base = top + spans * minRow + bottom;
  const solo = !spans && rows[0].length === 1;
  const spare = solo ? 0 : Math.max(0, availableHeight - base);
  const portraitScale = 1 + Math.min(0.35, Math.max(0, width - 400) / 1600, spare / (140 * rows.length));
  const growth = RADIUS * (portraitScale - 1);
  const minimumHeight = base + 2 * growth * rows.length;
  const maximumHeight = top + bottom + 2 * growth + spans * maxRow + 120;
  const height = Math.min(base + spare, maximumHeight);
  // Give the rows most of the extra height, then center the group with balanced outer margins.
  const minimumPitch = minRow + 2 * growth;
  const pitch = Math.min(maxRow, minimumPitch + 0.8 * (height - minimumHeight) / Math.max(1, spans));
  const firstY = (height + top - bottom - spans * pitch) / 2;
  rows.forEach((row, i) => {
    const gap = Math.min(440, (width - 32) / row.length);
    row.forEach((id, j) => points.set(id, {
      x: width / 2 + (j - (row.length - 1) / 2) * gap,
      y: firstY + i * pitch,
      width: Math.max(1, Math.min(188, gap - 8)),
      row: i, column: j, portraitScale, labels: LABELS + lines[i],
    }));
  });
  return { points, height, portraitScale };
}

/** Keep all transfers between a pair distinct, including notes and results in the same direction. */
export function teamLanes(links: Link[]) {
  const pairs = new Map<string, number[]>();
  links.forEach(({ from, to }, index) => {
    const key = JSON.stringify([from, to].sort());
    const indices = pairs.get(key) ?? [];
    indices.push(index);
    pairs.set(key, indices);
  });
  const lanes: number[] = [];
  for (const indices of pairs.values()) {
    const gap = Math.min(1.8, 3.6 / Math.max(1, indices.length - 1));
    indices.forEach((index, i) => { lanes[index] = (i - (indices.length - 1) / 2) * gap; });
  }
  return lanes;
}

/** Route opposite directions on separate curves. Longer paths use the margins to avoid covering other agents. */
export function teamCurve(from: Point, to: Point, width: number, lane: number) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const gap = RADIUS * from.portraitScale + CLEARANCE;
  if (!dy && Math.abs(from.column - to.column) === 1) {
    const dir = Math.sign(dx);
    const bend = lane * 24, y = from.y - lane * 6;
    const start = from.x + gap * dir, end = to.x - gap * dir;
    return `M${start} ${y} Q${(from.x + to.x) / 2} ${from.y - bend} ${end} ${y}`;
  }
  if (!dy) {
    const high = from.y - gap - 10 + lane * 2.5;
    return `M${from.x + lane * 7} ${from.y - gap} V${high} H${to.x + lane * 7} V${to.y - gap}`;
  }
  const start = from.y + (dy > 0 ? gap + from.labels : -gap);
  const end = to.y + (dy > 0 ? -gap : gap + to.labels);
  if (Math.abs(from.row - to.row) === 1) {
    const spread = Math.sign(dx) * 11;
    const x1 = from.x + lane * 10 + spread, x2 = to.x + lane * 10 - spread;
    const center = (start + end) / 2;
    return `M${x1} ${start} C${x1} ${center} ${x2} ${center} ${x2} ${end}`;
  }
  const side = from.x + to.x < width ? 9 + lane * 3 : width - 9 - lane * 3;
  const turn = (17 + lane * 5) * Math.sign(dy);
  const x1 = from.x + lane * 8, x2 = to.x + lane * 8;
  return `M${x1} ${start} q0 ${turn} ${side - x1} ${turn} V${end - turn} Q${x2} ${end - turn} ${x2} ${end}`;
}
