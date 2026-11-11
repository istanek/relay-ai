/** A bounded, browser-safe line diff. Large replacements remain accurate, but
 * use a replace block instead of an expensive minimal alignment. */
export type DiffLine = { kind: "same" | "added" | "removed"; text: string; before: number | null; after: number | null };
export type LineDiff = { lines: DiffLine[]; added: number; removed: number; simplified: boolean; tooLarge: boolean; lineEndingsChanged: boolean };
const MAX_LINES = 12_000;
export function lineDiff(before: string, after: string): LineDiff {
  const split = (text: string) => text ? text.split("\n", MAX_LINES + 1).map(line => line.endsWith("\r") ? line.slice(0, -1) : line) : [];
  const a = split(before), b = split(after);
  const result: LineDiff = { lines: [], added: 0, removed: 0, simplified: false, tooLarge: a.length > MAX_LINES || b.length > MAX_LINES, lineEndingsChanged: false };
  if (result.tooLarge) return result;
  let prefix = 0, suffix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - suffix - 1] === b[b.length - suffix - 1]) suffix++;
  let ai = 0, bi = 0;
  const add = (kind: DiffLine["kind"], text: string) => {
    result.lines.push({ kind, text, before: kind === "added" ? null : ++ai, after: kind === "removed" ? null : ++bi });
    if (kind === "added") result.added++;
    if (kind === "removed") result.removed++;
  };
  for (let i = 0; i < prefix; i++) add("same", a[i]);
  const n = a.length - prefix - suffix, m = b.length - prefix - suffix;
  if ((n + 1) * (m + 1) > 1_000_000) {
    result.simplified = true;
    for (let i = 0; i < n; i++) add("removed", a[prefix + i]);
    for (let j = 0; j < m; j++) add("added", b[prefix + j]);
  } else {
    const width = m + 1, table = new Uint32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = a[prefix + i] === b[prefix + j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && a[prefix + i] === b[prefix + j]) { add("same", a[prefix + i]); i++; j++; }
      else if (i < n && (j >= m || table[(i + 1) * width + j] >= table[i * width + j + 1])) add("removed", a[prefix + i++]);
      else add("added", b[prefix + j++]);
    }
  }
  for (let i = a.length - suffix; i < a.length; i++) add("same", a[i]);
  result.lineEndingsChanged = before !== after && result.added === 0 && result.removed === 0;
  return result;
}
