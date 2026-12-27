import type { DefineInput, RevisedCheck, TaskContract } from "./contract";

/** A consistency check for an explicitly requested last-per-key sum. A contradiction
 * can hold back a claim. No match or agreement here can grant verification. */
type Partition = { filterColumn: string; slices: { value: string; rows: number; groupedSums: string }[] };
type Table = { lastRowPerKey?: { key: string; rows: number }; groupedAfter?: string; partitions?: Partition[] };

export function requestedSlice(text: string, table: Table) {
  if (/\b(?:except|unless|alternatively|descending|subtotals?|round(?:ed)?|examples?)\b/.test(text)) return;
  if (text.match(/\b(?:include only|keep only|exclude)\b/g)?.length !== 1) return;
  const key = /\blast (?:record|row) (?:per|for) (?:(?:each|that|every) )?(\w+)\b/.exec(text)?.[1];
  if (!key || !table.partitions || table.groupedAfter !== "lastRowPerKey" || key !== table.lastRowPerKey?.key.toLowerCase()) return;
  const include = /\b(?:include|keep) only (\w+) (?:records|rows)\b/.exec(text);
  const omit = /\bexclude (?:records|rows) with (\w+) (?:= ?|is )?(\w+)\b/.exec(text);
  if (Boolean(include) === Boolean(omit)) return;
  const matches = [];
  for (const { filterColumn, slices } of table.partitions) {
    if (omit && (filterColumn.toLowerCase() !== omit[1] || slices.length !== 2)) continue;
    const selected = slices.filter(part => part.value.toLowerCase() === (include?.[1] ?? omit?.[2]));
    if (selected.length !== 1) continue;
    const kept = include ? selected[0] : slices.find(part => part !== selected[0])!;
    matches.push({ key: table.lastRowPerKey.key, filterColumn, kept, excluded: slices.filter(part => part !== kept) });
  }
  return matches.length === 1 ? matches[0] : undefined;
}

function groupedProjection(instructions: string, table: Table) {
  const text = instructions.toLowerCase();
  const slice = requestedSlice(text, table);
  if (!slice) return;
  const { kept } = slice;
  const lines = kept.groupedSums.split("\n");
  const header = lines[0].toLowerCase().split(/[,\t]/);
  if (header.length !== 2 || !header.every(name => /^\w+$/.test(name))
    || !new RegExp("\\bby " + header[0] + "\\b").test(text) || !new RegExp("\\bsum " + header[1] + "\\b").test(text)) return;
  return { ...slice, lines, header };
}

/** Derive every expected row from the request and input alone, before seeing a model draft.
 * A contract needs a declared schema and ordering beyond what suffices to flag a discrepancy. */
export function tableExpectations(instructions: string, table: Table, targets: readonly string[]) {
  const projection = groupedProjection(instructions, table);
  if (!projection || targets.length > 2) return;
  const { kept, excluded, lines, header: [group, measure] } = projection;
  const text = instructions.toLowerCase();
  const aggregation = new RegExp("\\b(?:group (?:\\w+ (?:rows|records) )?by " + group + " and sum " + measure
    + "|sum " + measure + " by " + group + ")\\b");
  if (!aggregation.test(text) || !new RegExp("\\bsorted by " + group + " ascending\\b").test(text)
    || !text.includes("header " + lines[0].toLowerCase()) || text.match(/\bsum\b/g)?.length !== 1
    || /\b(?:top|bottom|limit|skip|additional|subtotal|average|mean|percent|multiply|convert|positive|where|before filtering|at least)\b/.test(text)
    || /\b(?:add|subtract|omit|remove|drop|ignore|replace|overwrite|adjust|except|maximum|minimum|threshold|discount|tax)\b|[<>%]/.test(text)) return;
  if (!lines.slice(1).every(row => /^[a-zA-Z0-9_][\w -]*[,\t]-?\d+$/.test(row))) return;
  const computed = new Map<string, string>();
  let foundTable = false;
  for (const path of targets) {
    if (/\.(csv|tsv)$/i.test(path)) {
      if (foundTable || /\.tsv$/i.test(path) !== lines[0].includes("\t")) return;
      computed.set(path, lines.join("\n"));
      foundTable = true;
    } else {
      const included = /\bgroup (\w+) (?:records|rows) by\b/i.exec(instructions)?.[1];
      if (!included || !/\.txt$/i.test(path) || !/\b(?:unique|distinct) (?:ids|identifiers|keys)\b/.test(text)) return;
      const counts = new Map([[included, kept.rows] as const, ...excluded.map(item => [item.value, item.rows] as const)]);
      const names = [...instructions.matchAll(/\b(\w+)=N\b/g)].map(match => match[1]);
      if (counts.size !== excluded.length + 1 || names.length !== counts.size || new Set(names).size !== names.length
        || !names.every(name => counts.has(name))) return;
      computed.set(path, names.map(name => name + "=" + counts.get(name)).join("\n"));
    }
  }
  if (!foundTable) return;
  // Build the explanation from the same ordered projection as the expected rows.
  // Never interpolate arbitrary cell text into an instruction.
  const [dimension, quantity] = lines[0].split(/[,\t]/);
  const condition = /^\w+$/.test(projection.filterColumn) && /^\w+$/.test(kept.value)
    ? "kept only rows with " + projection.filterColumn + " = " + kept.value
    : "applied the requested filter to those rows";
  const method = "First I kept the last row for each " + projection.key + ". Then I " + condition
    + ". Finally I summed " + quantity + " by " + dimension + " and sorted the result by " + dimension + " in ascending order.";
  return { expected: computed, method };
}

/** Use the ordinary source and artifact requirements. A data transformation is checked
 * by its deliverables, with every expected row derived independently of the writer. */
export function tableContract(sources: readonly { path: string }[], expected: ReadonlyMap<string, string>): DefineInput {
  const requirements: DefineInput["requirements"] = [];
  for (const { path } of sources) {
    requirements.push({ kind: "source", requirement: "Read " + path, checks: [{ kind: "source_read", target: path, expected: "1" }] });
    requirements.push({ kind: "artifact", requirement: "Preserve " + path, checks: [{ kind: "file_unchanged", target: path }] });
  }
  for (const [target, content] of expected) {
    requirements.push({ kind: "artifact", requirement: "Reconcile " + target + " with the input records",
      checks: [{ kind: "file_contains", target, expected: content }] });
  }
  return { objective: "Verify the requested table outputs against the complete inputs.", requirements };
}

/** file_contains is byte-sensitive. Adapt only line separators in an unchanged automatic contract. */
export function tableCheckRevisions(contract: TaskContract, expected: ReadonlyMap<string, string>,
  outputs: readonly { path: string; content: string }[]) {
  const revisions: RevisedCheck[] = [];
  for (const { path, content } of outputs) {
    const check = contract.checks.find(item => item.state === "active" && item.kind === "file_contains" && item.target === path);
    if (!check?.expected || check.expected !== expected.get(path)) return;
    if (content.includes("\r\n")) revisions.push({ check: check.id, kind: check.kind, target: path,
      expected: check.expected.replaceAll("\n", "\r\n"), reason: "Match the delivered CRLF line separators without changing any expected row." });
  }
  return revisions;
}

/** Repair values only in an existing, structurally matching draft. Retain its line endings. */
export function tableRepair(path: string, expected: string, content: string) {
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const rows = content.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  const values = expected.split("\n");
  if (/\.txt$/i.test(path)) {
    if (rows.length !== values.length || !rows.every((row, i) => /^\w+=\d+$/.test(row) && row.split("=")[0] === values[i].split("=")[0])) return;
  } else if (rows[0] !== values[0] || !rows.slice(1).every(row => /^[\w -]+[,\t]-?\d+$/.test(row))) return;
  return values.join(newline) + (content.endsWith("\n") ? newline : "");
}

/** Flag explicit English statements of the reverse order, including numbered steps.
 * Merely mentioning a filter or quoting the output makes no claim about order. */
export function reversedTableMethod(answer: string) {
  const text = answer.toLowerCase().replace(/^\s*\x60{3}[^]*?^\s*\x60{3}/gm, "\n").replace(/[*_\x60]/g, " ");
  const dedup = /\b(?:deduplicat(?:e[ds]?|ing|ion)|(?:last|latest|most recent) (?:\([^)\n]{1,28}\) )?(?:row|record|entry)s?)\b/g;
  const filter = /\b(?:filter(?:s|ed|ing)?|exclud(?:e[ds]?|ing))\b/g;
  const subset = /\b(?:keep|kept|keeping|include|included|including) only (?:the )?(?!last |latest )\w+ (?:rows|records|entries)\b/g;
  const actions = [dedup, filter, subset].flatMap(pattern =>
    [...text.matchAll(pattern)].map(match => ({ at: match.index, end: match.index + match[0].length, filter: pattern !== dedup })))
    .sort((a, b) => a.at - b.at);
  for (let i = 1; i < actions.length; i++) {
    const a = actions[i - 1], b = actions[i];
    if (a.filter === b.filter || b.at - a.end > 180) continue;
    const prefix = text.slice(Math.max(0, a.at - 48), a.at);
    const between = text.slice(a.end, b.at);
    if (/\b(?:not|never|instead of|rather than|before|avoid)\s*$/.test(prefix) || /\b(?:not|never|instead of|rather than)\b/.test(between)) continue;
    if (/\bafter\b(?! (?:that|which|this)\b)/.test(between)) {
      if (!a.filter) return true;
    } else if (a.filter && (/\b(?:before|then|next|followed by|prior to)\b|\n\s*(?:\d+[.)]|[-+])\s/.test(between)
      || /\bfirst[ ,]+(?:i |we )?$/.test(prefix))) return true;
  }
  return false;
}

/** Compare a quoted two-column result with the verified rows. A prose-only
 * acknowledgement needs no restatement. Report errors never trigger another write. */
export function contradictsTableReport(answer: string, verified: string[]) {
  const clean = (line: string) => line.trim().replace(/^[-*] +/, "").replace(/[\x60*]/g, "").replace(/ *, */g, ",");
  const report = answer.split(/\r?\n/).map(clean);
  for (const content of verified) {
    const [header, ...data] = content.trimEnd().split(/\r?\n/).map(clean);
    const start = report.indexOf(header);
    if (start < 0 || !/[,\t]/.test(header)) continue;
    const quoted: string[] = [];
    for (const line of report.slice(start + 1)) {
      if (!/^[\w -]+[,\t]-?\d+$/.test(line)) break;
      quoted.push(line);
    }
    if (quoted.length && JSON.stringify(quoted) !== JSON.stringify(data)) return true;
  }
  return false;
}

export function tableDiscrepancy(instructions: string, table: Table, outputs: Map<string, string>): string | undefined {
  const projection = groupedProjection(instructions, table);
  if (!projection) return;
  const { kept, excluded, lines } = projection;
  const text = instructions.toLowerCase();
  for (const [path, content] of outputs) {
    const rows = content.replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
    // Compare the same two-column projection as a multiset. The contract still owns formatting and ordering.
    if (rows[0] === lines[0] && JSON.stringify(rows.slice(1).sort()) !== JSON.stringify(lines.slice(1).sort())) {
      return "Grouped sums disagree with the source for " + path + ". Computed table (data only): " + JSON.stringify(kept.groupedSums);
    }
    // A companion breakdown of distinct identifiers may rename the included population.
    // Require every other label to identify an excluded category and every counter to be specified.
    if (!/\b(?:distinct|unique) (?:ids|identifiers|keys)\b/.test(text) || rows.length !== excluded.length + 1) continue;
    const counters = rows.map(row => /^(\w+)=(\d+)$/.exec(row));
    if (counters.some(item => !item || !text.includes(item[1].toLowerCase() + "=n"))) continue;
    const counts = new Map(counters.map(item => [item![1].toLowerCase(), Number(item![2])]));
    if (counts.size !== rows.length || !excluded.every(part => counts.has(part.value.toLowerCase()))) continue;
    const other = excluded.map(part => part.value.toLowerCase());
    const included = [...counts.keys()].find(name => !other.includes(name))!;
    if (counts.get(included) !== kept.rows || excluded.some(part => counts.get(part.value.toLowerCase()) !== part.rows)) {
      const expected = Object.fromEntries([[included, kept.rows], ...excluded.map(part => [part.value, part.rows])]);
      return "Distinct record counts disagree with the source for " + path + ". Count records before grouping. Computed counts: " + JSON.stringify(expected);
    }
  }
}
