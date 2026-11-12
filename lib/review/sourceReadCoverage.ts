/** Exact source inspection across whole-line pages and bounded fragments of a
 * large line. Callers validate the run, tool provenance and full-file SHA first.
 * A fragment never counts as a line until its complete current text was shown. */
function inspectSource(values: readonly Record<string, unknown>[], currentText: string) {
  const lines = currentText.split(/\r?\n/), covered = new Set<number>();
  const columns = new Map<number, { total: number; ranges: { first: number; last: number }[] }>();
  for (const value of values) {
    if (value.error || value.totalLines !== lines.length || !Number.isSafeInteger(value.startLine) || Number(value.startLine) < 1) continue;
    const start = Number(value.startLine) - 1;
    if (typeof value.content === "string") {
      const actual = value.content.split(/\r?\n/);
      if (start + actual.length > lines.length || actual.some((line, index) => line !== lines[start + index])) continue;
      actual.forEach((_, index) => covered.add(start + index + 1));
    } else if (value.fragment && typeof value.fragment === "object") {
      const fragment = value.fragment as Record<string, unknown>;
      if (fragment.line !== start + 1 || typeof fragment.text !== "string"
        || !Number.isSafeInteger(fragment.startColumn) || !Number.isSafeInteger(fragment.endColumn)
        || !Number.isSafeInteger(fragment.totalColumns) || start >= lines.length) continue;
      const first = Number(fragment.startColumn), last = Number(fragment.endColumn), text = Array.from(lines[start]);
      if (fragment.totalColumns !== text.length || first < 1 || last < first || last > text.length
        || fragment.text !== text.slice(first - 1, last).join("")) continue;
      const entry = columns.get(start + 1) ?? { total: text.length, ranges: [] };
      entry.ranges.push({ first, last }); columns.set(start + 1, entry);
    }
  }
  for (const [line, entry] of columns) {
    let next = 1;
    for (const range of entry.ranges.sort((a, b) => a.first - b.first)) {
      if (range.first > next) break;
      next = Math.max(next, range.last + 1);
    }
    if (next > entry.total) covered.add(line);
  }
  const ranges: { first: number; last: number }[] = [];
  for (const line of [...covered].sort((a, b) => a - b)) {
    const previous = ranges.at(-1);
    if (previous && previous.last + 1 === line) previous.last = line;
    else ranges.push({ first: line, last: line });
  }
  let nextLine = 1;
  for (const range of ranges) {
    if (range.first > nextLine) break;
    nextLine = Math.max(nextLine, range.last + 1);
  }
  let nextColumn = 1;
  for (const range of columns.get(nextLine)?.ranges ?? []) {
    if (range.first > nextColumn) break;
    nextColumn = Math.max(nextColumn, range.last + 1);
  }
  const next = nextLine <= lines.length ? { start_line: nextLine,
    ...(nextColumn > 1 ? { start_column: nextColumn } : {}),
    max_lines: Math.min(2000, (ranges.find(range => range.first > nextLine)?.first ?? lines.length + 1) - nextLine) } : undefined;
  return { totalLines: lines.length, ranges, next };
}

export function sourceReadCoverage(values: readonly Record<string, unknown>[], currentText: string) {
  const { totalLines, ranges } = inspectSource(values, currentText);
  return { totalLines, ranges };
}

/** Rebuilt from exact recorded pages, not the model's recollection of requested
 * ranges. Inspection is source exposure only; it never certifies task success. */
export function sourceReadPosition(values: readonly Record<string, unknown>[], currentText: string) {
  const { totalLines, ranges, next } = inspectSource(values, currentText);
  return { readLines: ranges.reduce((count, range) => count + range.last - range.first + 1, 0), totalLines,
    complete: !next, ...(next ? { next } : {}) };
}
