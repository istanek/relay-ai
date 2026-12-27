import { requestedSlice } from "../harness/tableComparison";

/** Bounded, descriptive cross-checks for small, complete, plain tables.
 * Never infer a business rule or grant a verification pass from these statistics.
 * Skip quoted or partial inputs. Only bounded integers contribute to sums. */
export function tableSummary(file: { path: string; content?: string; truncated: boolean; startLine: number }, instructions = "") {
  if (!file.content || file.truncated || file.startLine !== 1 || file.content.length > 32_768 || /["\0]/.test(file.content)) return;
  const separator = /\.csv$/i.test(file.path) ? "," : /\.tsv$/i.test(file.path) ? "\t" : null;
  if (!separator) return;
  const [columns, ...rows] = file.content.replace(/^\uFEFF/, "").replace(/\r?\n$/, "").split(/\r?\n/).map(line => line.split(separator));
  if (columns.length < 2 || columns.length > 12 || rows.length < 2 || rows.length > 512) return;
  if (new Set(columns.map(name => name.toLowerCase())).size !== columns.length || !columns.every(name => /^[\w -]{1,40}$/.test(name))) return;
  if (rows.some(row => row.length !== columns.length || row.some(cell => !cell || cell.trim() !== cell))) return;
  const ids = columns.flatMap((name, i) => /(?:^|[_ -])id$/i.test(name) ? [i] : []);
  const measures = columns.flatMap((name, i) => !ids.includes(i) && rows.every(row => /^-?(?:0|[1-9]\d{0,10})$/.test(row[i])) ? [i] : []);
  // Keep the categories together. A sum across all statuses can easily be
  // mistaken for a sum over just one status. Never drop a dimension to fit.
  const dimensions = columns.flatMap((_, i) => ids.includes(i) || measures.includes(i) ? [] : [i]);
  // A low-cardinality category can partition sums for the other dimensions.
  // Show every value of a partition or none. The request determines which rows count.
  function partitions(data: string[][], delimiter: string) {
    if (dimensions.length < 2 || !measures.length) return;
    const filters = dimensions.map(column => ({ column, values: new Set(data.map(row => row[column])) }))
      .filter(filter => filter.values.size > 1 && filter.values.size <= 8)
      .sort((a, b) => a.values.size - b.values.size);
    const views = [];
    for (const { column, values } of filters) {
      const by = dimensions.filter(i => i !== column);
      const header = [...by, ...measures].map(i => columns[i]).join(delimiter);
      const slices = [];
      for (const value of [...values].sort()) {
        const selected = data.filter(row => row[column] === value);
        const sums = new Map<string, number[]>();
        for (const row of selected) {
          const key = by.map(i => row[i]).join(delimiter);
          const totals = sums.get(key) ?? measures.map(() => 0);
          measures.forEach((i, j) => { totals[j] += Number(row[i]); });
          sums.set(key, totals);
        }
        const lines = [...sums.keys()].sort().map(key => [key, ...sums.get(key)!].join(delimiter));
        slices.push({ value, rows: selected.length, groupedSums: [header, ...lines].join("\n") });
      }
      const view = { filterColumn: columns[column], slices };
      if (JSON.stringify([...views, view]).length > 950) break;
      views.push(view);
    }
    return views.length ? views : undefined;
  }
  function profile(data: string[][]) {
    const groups = new Map<string, string[][]>();
    for (const row of data) {
      const key = JSON.stringify(dimensions.map(i => row[i]));
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(row);
      if (groups.size > 16) return;
    }
    const counts = dimensions.map(i => {
      const values = [...new Set(data.map(row => row[i]))].sort();
      return [columns[i], Object.fromEntries(values.map(value => [value, data.filter(row => row[i] === value).length]))];
    });
    const breakdown = [...groups.keys()].sort().map(key => {
      const members = groups.get(key)!;
      const sums = measures.map(j => [columns[j], members.reduce((sum, row) => sum + Number(row[j]), 0)]);
      const by = Object.fromEntries(dimensions.map(i => [columns[i], members[0][i]]));
      return { by, count: members.length, ...(sums.length ? { sums: Object.fromEntries(sums) } : {}) };
    });
    return { rows: data.length, counts: Object.fromEntries(counts), breakdown };
  }
  const key = ids.length === 1 ? ids[0] : undefined;
  const latest = key === undefined ? undefined : new Map(rows.map(row => [row[key], row]));
  const repeated = latest && latest.size < rows.length;
  const data = repeated ? [...latest.values()] : rows;
  const stats = profile(data);
  if (!stats) return;
  const summary = repeated && key !== undefined
    ? { allRows: { rows: rows.length }, lastRowPerKey: { key: columns[key], ...stats } }
    : { allRows: stats };
  const views = partitions(data, separator);
  if (views) {
    const projected = { ...summary, groupedAfter: repeated ? "lastRowPerKey" : "allRows", partitions: views };
    const focus = requestedSlice(instructions.toLowerCase(), projected);
    if (focus && summary.lastRowPerKey) {
      // Keep the full source visible. For a single explicit filter, competing tables
      // for excluded groups are distracting, but their counts still matter.
      const { key, rows, counts } = summary.lastRowPerKey;
      const selected = { allRows: summary.allRows, lastRowPerKey: { key, rows, counts }, groupedAfter: projected.groupedAfter,
        focus: { kept: focus.kept, excluded: focus.excluded.map(({ value, rows }) => ({ value, rows })) } };
      if (JSON.stringify(selected).length <= 2400) return selected;
    }
    if (JSON.stringify(projected).length <= 2400) return projected;
  }
  if (JSON.stringify(summary).length <= 1600) return summary;
}
