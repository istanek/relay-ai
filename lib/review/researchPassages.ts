/** Selection is lexical relevance inside an already URL-paired source, never evidence that a claim is true.
 * Every returned passage preserves the original text. The marker identifies gaps, not a generated summary. */
export const SOURCE_PASSAGE_SEPARATOR = "\n[… source text omitted …]\n";
const MIN_WINDOW = 450, MAX_WINDOWS = 3;
const normalized = (value: string) => value.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "");
const STOP = new Set("the a an of to and or in on at for by with from is are was were be been this that it its as not no but do does did have has had according source sources see more také taky jsou jako který která které nebo podle zdroj zdroje tento tato bylo byla byl bude není pro při jde se si na ve do od že je a i v s z o u k".split(" ").map(normalized));
const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
type Feature = { text: string; weight: number; exact: boolean };
type Hit = { start: number; end: number; feature: number };
type Window = { start: number; end: number };

function features(claim: string): Feature[] {
  const found = new Map<string, Feature>();
  const add = (text: string, weight: number, exact: boolean) => {
    const key = normalized(text);
    if (text.length < 3 || text.length > 180 || found.size >= 96) return;
    if ((found.get(key)?.weight ?? 0) < weight) found.set(key, { text, weight, exact });
  };
  // A quoted phrase or code literal is a stronger anchor than its individual common words.
  for (const match of claim.matchAll(/`([^`\n]{3,180})`|["“„]([^"“”\n]{3,180})["“”]|'([^'\n]{3,180})'/gu)) {
    add(match[1] || match[2] || match[3], 48, true);
  }
  for (const match of claim.matchAll(/(?:--?)?[\p{L}\p{N}][\p{L}\p{N}._/+:-]*/gu)) {
    const token = match[0].replace(/[.:/-]+$/, "");
    if (/[._/+:-]/.test(token) || /\p{L}/u.test(token) && /\d/.test(token)) add(token, /[._/+:-]/.test(token) ? 64 : 12, true);
    else if (/^\d{3,}$/.test(token)) add(token, 8, true);
  }
  for (const match of claim.matchAll(/[\p{L}\p{N}]+/gu)) {
    if (!STOP.has(normalized(match[0]))) add(match[0], 1, false);
  }
  return [...found.values()];
}

function hitsIn(text: string, anchors: Feature[]): Hit[] {
  const hits: Hit[] = [], words = new Map<string, number>();
  anchors.forEach((anchor, feature) => {
    if (!anchor.exact) { words.set(normalized(anchor.text), feature); return; }
    // An identifier must not match a longer filename/version (v1.2 is not v1.20).
    // Slashes may surround a filename inside a URL/path without changing its identity.
    const edge = "[\\p{L}\\p{N}_.+\\-]";
    // A sentence-ending dot is punctuation, but .20 or .bak continues the identifier.
    const pattern = new RegExp(`(?<!${edge})${escaped(anchor.text)}(?:(?=\\.(?:\\s|$))|(?!${edge}))`, "giu");
    for (const match of text.matchAll(pattern)) hits.push({ start: match.index!, end: match.index! + match[0].length, feature });
  });
  for (const match of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    const feature = words.get(normalized(match[0]));
    if (feature !== undefined) hits.push({ start: match.index!, end: match.index! + match[0].length, feature });
  }
  return hits.sort((a, b) => a.start - b.start || a.end - b.end);
}

function windowAt(center: number, width: number, length: number): Window {
  const start = Math.max(0, Math.min(length - width, Math.floor(center - width / 2)));
  return { start, end: Math.min(length, start + width) };
}
function firstHit(hits: Hit[], start: number): number {
  let low = 0, high = hits.length;
  while (low < high) { const middle = (low + high) >>> 1; if (hits[middle].start < start) low = middle + 1; else high = middle; }
  return low;
}
function covered(hits: Hit[], window: Window): Set<number> {
  const found = new Set<number>();
  for (let index = firstHit(hits, window.start); index < hits.length && hits[index].start < window.end; index++) {
    if (hits[index].end <= window.end) found.add(hits[index].feature);
  }
  return found;
}
function merge(windows: Window[]): Window[] {
  const result: Window[] = [];
  for (const window of windows.sort((a, b) => a.start - b.start)) {
    const last = result.at(-1);
    if (last && window.start <= last.end) last.end = Math.max(last.end, window.end);
    else result.push({ ...window });
  }
  return result;
}
function intactSlice(text: string, window: Window): string {
  let { start, end } = window;
  // JS lengths are UTF-16 units. Moving a boundary inward preserves both the limit and astral characters.
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start]) && /[\uD800-\uDBFF]/.test(text[start - 1])) start++;
  if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) end--;
  return text.slice(start, end);
}

/** At most three ordered windows with surrounding context; total UTF-16 length, including separators, is <= limit.
 * Distinct anchors count once, so repeated metadata cannot outvote one exact filename. When nothing matches, retain
 * the beginning rather than inventing a relevant passage. Small budgets use one window; three need at least 1,400 chars. */
export function sourcePassage(text: string, claim: string, limit: number): string {
  const budget = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0;
  if (!budget) return "";
  if (text.length <= budget) return text;
  const separator = SOURCE_PASSAGE_SEPARATOR.length;
  const count = Math.max(1, Math.min(MAX_WINDOWS, Math.floor((budget + separator) / (MIN_WINDOW + separator))));
  const width = Math.floor((budget - (count - 1) * separator) / count);
  const anchors = features(claim), hits = hitsIn(text, anchors);
  if (!hits.length) return intactSlice(text, { start: 0, end: budget });
  const candidates = new Map<number, { window: Window; features: Set<number> }>();
  for (const hit of hits) {
    const window = windowAt((hit.start + hit.end) / 2, width, text.length);
    // Nearby hits share almost all their context. Bucket only candidate centers, never original text offsets.
    const bucket = Math.floor(window.start / 32);
    if (!candidates.has(bucket)) candidates.set(bucket, { window, features: covered(hits, window) });
  }
  const selected: Window[] = [], seen = new Set<number>();
  for (let index = 0; index < count; index++) {
    let best: { window: Window; features: Set<number> } | undefined, bestAnchor = -1, bestWords = -1;
    for (const candidate of candidates.values()) {
      let anchorScore = 0, wordScore = 0;
      for (const feature of candidate.features) if (!seen.has(feature)) {
        if (anchors[feature].exact) anchorScore += anchors[feature].weight;
        else wordScore++;
      }
      if (!anchorScore && !wordScore) continue;
      if (anchorScore > bestAnchor || anchorScore === bestAnchor && wordScore > bestWords) { best = candidate; bestAnchor = anchorScore; bestWords = wordScore; }
    }
    if (!best) break;
    selected.push(best.window); for (const feature of best.features) seen.add(feature);
  }
  if (!selected.length) return intactSlice(text, { start: 0, end: budget });
  // If fewer distinct passages are useful, give them more surrounding context. Merging can only reduce total length.
  const expandedWidth = Math.floor((budget - (selected.length - 1) * separator) / selected.length);
  const windows = merge(selected.map(window => windowAt((window.start + window.end) / 2, expandedWidth, text.length)));
  return windows.map(window => intactSlice(text, window)).join(SOURCE_PASSAGE_SEPARATOR);
}
