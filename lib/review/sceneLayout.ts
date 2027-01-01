/** Fractional [left, top, right, bottom] boxes from two views taken with the same framing. */
export type ReferenceMark = {
  id: string; box: number[]; material: string; color: string; kind: string;
  details?: string[]; label?: string; confidence: number;
};
export type MatchedMark = { id: string; box: number[] | null; lost: string[]; material: string; color: string };
type Issue = { id: string; reason: string };
type Mark = ReferenceMark | MatchedMark;

const text = (s: unknown): s is string => typeof s === "string" && s.trim().length > 0;
const key = (s: string) => s.trim().toLowerCase();
const validList = (xs: string[]) => Array.isArray(xs) && xs.length <= 48 && Array.from(xs).every(text);
const fraction = (n: number) => Number.isFinite(n) && n >= 0 && n <= 1;
const validBox = (b: number[] | null) => Array.isArray(b) && b.length === 4 &&
  Array.from(b).every(fraction) && b[0] < b[2] && b[1] < b[3];

function index<T extends Mark>(rows: T[], stage: string, issues: Issue[], source?: Map<string, ReferenceMark>) {
  const found = new Map<string, T>(), seen = new Set<string>();
  if (!Array.isArray(rows) || rows.length > 48 || (!source && !rows.length)) {
    issues.push({ id: stage, reason: "Expected a reference inventory and up to 48 marks per view" });
    return found;
  }
  for (const row of rows) {
    if (!text(row?.id) || row.id !== row.id.trim()) {
      issues.push({ id: stage, reason: "Invalid mark ID" });
      continue;
    }
    const { id } = row;
    let problem = "";
    if (seen.has(id)) problem = "Duplicate ID";
    else if (source && !source.has(id)) problem = "Unknown ID";
    else if (!text(row.material) || !text(row.color) || !/^(?:unknown|#[a-f0-9]{6})$/i.test(row.color.trim()))
      problem = "Invalid material or color";
    else if (!(source && row.box === null) && !validBox(row.box)) problem = "Invalid box";
    else if (source ? !("lost" in row && validList(row.lost)) :
      !("confidence" in row && fraction(row.confidence) && text(row.kind) &&
        (row.details === undefined || validList(row.details)))) problem = "Invalid mark evidence";
    if (problem) issues.push({ id, reason: problem + " in " + stage });
    else found.set(id, row);
    seen.add(id);
  }
  if (source) for (const id of source.keys()) {
    if (!seen.has(id)) issues.push({ id, reason: "Missing ID in " + stage });
  }
  return found;
}

// A uniform brightness shift is less conclusive than a change in relative channel values.
function colorError(a: string, b: string) {
  const rgb = (s: string, i: number) => parseInt(s.slice(i, i + 2), 16);
  const delta = [1, 3, 5].map(i => rgb(a, i) - rgb(b, i));
  return Math.max(Math.abs(delta[0] + delta[1] + delta[2]) / (3 * 105),
    (Math.max(...delta) - Math.min(...delta)) / 65);
}

const center = (b: number[], axis: number) => (b[axis] + b[axis + 2]) / 2;
const span = (b: number[], axis: number) => b[axis + 2] - b[axis];
function intersection(a: number[], b: number[]) {
  const overlap = (i: number) => Math.max(0, Math.min(a[i+2], b[i+2]) - Math.max(a[i], b[i]));
  return overlap(0) * overlap(1);
}
const area = (b: number[]) => span(b, 0) * span(b, 1);
// Confidence belongs to the source observation. Relax spatial tolerances, never drop an ID.
const slack = (r: ReferenceMark) => 1 + Math.max(0, .6 - r.confidence);

function errors(r: ReferenceMark, m: MatchedMark) {
  const box = m.box!;
  const shift = (axis: number) => Math.abs(center(box, axis) - center(r.box, axis)) /
    Math.max(.028, Math.min(.055, .16 * span(r.box, axis)));
  const scale = (axis: number) => Math.abs(span(box, axis) - span(r.box, axis)) /
    Math.max(.024, .24 * span(r.box, axis));
  const seasonal = ["terrain","tree","shrub","water"].includes(r.kind);
  const color = seasonal ? "unknown" : key(r.color), material = seasonal ? "unknown" : key(r.material);
  return [
    { name: "horizontal shift", score: shift(0) },
    { name: "vertical shift", score: shift(1) },
    { name: "width rescaled", score: scale(0) },
    { name: "height rescaled", score: scale(1) },
    { name: "color changed", score: color === "unknown" || key(m.color) === "unknown" ? 0 : colorError(color, key(m.color)) },
    { name: "material changed", score: material !== "unknown" && material !== key(m.material) && key(m.material) !== "unknown" ? 2 : 0 },
    { name: "unverified color", score: color !== "unknown" && key(m.color) === "unknown" ? 2 : 0 },
    { name: "unverified material", score: material !== "unknown" && key(m.material) === "unknown" ? 2 : 0 },
  ];
}

function reversals(r: ReferenceMark, box: number[], refs: Map<string, ReferenceMark>, matches: Map<string, MatchedMark>) {
  const swaps: string[] = [];
  // Distinct IDs can still describe a single visible post or pane. Compare
  // across batches, allowing nested and originally overlapping features.
  for (const other of refs.values()) {
    if (r === other || r.kind !== other.kind || intersection(r.box, other.box) > 0) continue;
    const candidate = matches.get(other.id)?.box;
    if (candidate && intersection(box, candidate) >= .85 * Math.max(area(box), area(candidate))) {
      swaps.push("same visible instance as " + other.id);
      break;
    }
  }
  for (const axis of [0, 1]) {
    const move = center(box, axis) - center(r.box, axis);
    if (Math.abs(move) <= .018 * slack(r)) continue;
    for (const other of refs.values()) {
      const match = matches.get(other.id);
      if (other === r || !match?.box) continue;
      const before = center(other.box, axis) - center(r.box, axis);
      const after = center(match.box, axis) - center(box, axis);
      const margin = .026 * Math.max(slack(r), slack(other));
      if (before * move > 0 && before * after < 0 && Math.min(Math.abs(before), Math.abs(after)) > margin) {
        swaps.push((axis ? "up/down" : "left/right") + " order reversed with " + other.id);
        break;
      }
    }
  }
  return swaps;
}

/** All issues are local to an instance. A gain in one item or dimension cannot offset a loss in another. */
export function auditLayout(source: ReferenceMark[], candidate: MatchedMark[], prior?: MatchedMark[]): Issue[] {
  const issues: Issue[] = [];
  const refs = index(source, "reference", issues);
  const matches = index(candidate, "candidate", issues, refs);
  const baseline = prior === undefined ? undefined : index(prior, "previous view", issues, refs);
  for (const [id, r] of refs) {
    const m = matches.get(id), prev = baseline?.get(id);
    if (!m) continue; // An explicit coverage or validation issue already exists.
    const reasons: string[] = [];
    let regressed = false;
    if (!m.box) {
      reasons.push("missing instance");
      regressed = !!prev?.box;
    } else {
      const old = prev?.box ? errors(r, prev) : undefined;
      errors(r, m).forEach(({ name, score }, i) => {
        // Require a margin beyond normal annotation jitter before rejecting a previously better match.
        const worse = old && score - old[i].score > .65 * slack(r);
        if (worse || score > slack(r)) reasons.push(name);
        if (worse) regressed = true;
      });
      const order = reversals(r, m.box, refs, matches);
      reasons.push(...order);
      if (prev?.box && baseline && order.length) {
        const previous = reversals(r, prev.box, refs, baseline);
        if (order.some(msg => !previous.includes(msg))) regressed = true;
      }
      const lost = new Set(m.lost.map(key)), wasLost = new Set(prev?.lost.map(key));
      if (lost.size) {
        const indices = (r.details ?? []).flatMap((detail, i) => lost.has(key(detail)) ? [i + 1] : []);
        reasons.push("lost details " + (indices.length === lost.size ? indices.join("/") : "(" + lost.size + ")"));
        if (prev?.box && [...lost].some(d => !wasLost.has(d))) regressed = true;
      }
    }
    if (reasons.length) {
      if (regressed) reasons.push("regression from previous view");
      if (r.confidence < .6) reasons.push("uncertain reference, verify visually");
      issues.push({ id, reason: reasons.join(", ") });
    }
  }
  return issues;
}
