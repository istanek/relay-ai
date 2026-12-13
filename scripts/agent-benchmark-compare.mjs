#!/usr/bin/env node
/**
 * Compares two reports of scripts/agent-benchmark.mjs over the same cases and says whether the second is worse.
 *
 *   node scripts/agent-benchmark-compare.mjs <baseline results.json> <candidate results.json> [--slower 1.25] [--json] [--out file.md]
 *
 * A change that is to be made without the owner (another model for a role, another depth of thinking, another wording
 * of a persona) needs something to try itself on and a rule for going back. This is the rule: run the benchmark before
 * and after, and the candidate stands only when this command exits 0.
 *
 *   exit 0  not worse: no case passes less often, and every case of the baseline was run
 *   exit 1  worse: a case passes less often than before, or a case of the baseline is missing
 *   exit 2  the two reports cannot be compared (another suite, other cases, mock against real, an unreadable file)
 *
 * Time and tokens never make a candidate "worse" by themselves: they are reported, and a candidate that takes more
 * than --slower times the baseline's time (1.25 by default) is marked slower for the reader to weigh. With one attempt
 * per case a difference of one case can be chance; the report says how many attempts each side has.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const median = values => values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] : null;
const sum = values => values.reduce((total, value) => total + value, 0);
const ratio = (candidate, baseline) => baseline > 0 ? Number((candidate / baseline).toFixed(2)) : null;

/** One side's attempts of one case, reduced to what is compared. */
function side(rows) {
  const turns = rows.flatMap(row => row.turns ?? []);
  return { attempts: rows.length, passed: rows.filter(row => row.passed).length, medianMs: median(rows.map(row => row.wallMs)),
    tokens: sum(rows.map(row => (row.usage?.reportedPromptTokens ?? 0) + (row.usage?.reportedCompletionTokens ?? 0))),
    thoughtBytes: sum(turns.map(turn => turn.thinking?.thoughtBytes ?? 0)) };
}
const rate = value => value.attempts ? value.passed / value.attempts : 0;

export class NotComparable extends Error {}

/**
 * baseline, candidate: parsed results.json. Returns the verdict and one row per case. Throws NotComparable when the two
 * were not run over the same thing. allowFixtureChange compares reports whose cases or grader differ, by case id.
 */
export function compareReports(baseline, candidate, { slower = 1.25, allowFixtureChange = false } = {}) {
  for (const [name, report] of [["baseline", baseline], ["candidate", candidate]])
    if (report?.schema !== "agent-benchmark-v1" || !Array.isArray(report.results)) throw new NotComparable(`The ${name} is not a benchmark report.`);
  if (baseline.suite !== candidate.suite) throw new NotComparable(`The reports are of different suites: ${baseline.suite} and ${candidate.suite}.`);
  if (baseline.mode !== candidate.mode) throw new NotComparable(`One report is ${baseline.mode} and the other ${candidate.mode}.`);
  if (baseline.fixtureSha256 !== candidate.fixtureSha256 && !allowFixtureChange)
    throw new NotComparable("The cases or their grader changed between the two reports (fixtureSha256). "
      + "Run both on the same fixtures, or pass --allow-fixture-change.");
  const group = report => report.results.reduce((byId, row) => byId.set(row.id, [...(byId.get(row.id) ?? []), row]), new Map());
  const before = group(baseline), after = group(candidate);
  const cases = [...new Set([...before.keys(), ...after.keys()])].map(id => {
    const a = before.has(id) ? side(before.get(id)) : null, b = after.has(id) ? side(after.get(id)) : null;
    const change = !a ? "new" : !b ? "missing" : rate(b) < rate(a) ? "regressed" : rate(b) > rate(a) ? "fixed" : "same";
    return { id, change, baseline: a, candidate: b };
  });
  const shared = cases.filter(row => row.baseline && row.candidate);
  const total = key => ({ baseline: sum(shared.map(row => row.baseline[key] ?? 0)), candidate: sum(shared.map(row => row.candidate[key] ?? 0)) });
  const time = total("medianMs"), tokens = total("tokens"), thought = total("thoughtBytes");
  const worse = cases.some(row => row.change === "regressed" || row.change === "missing");
  const timeRatio = ratio(time.candidate, time.baseline);
  return { verdict: worse ? "worse" : cases.some(row => row.change === "fixed") ? "better" : "same", worse,
    slower: timeRatio !== null && timeRatio > slower, slowerThan: slower,
    attempts: { baseline: baseline.limits?.repeats ?? null, candidate: candidate.limits?.repeats ?? null },
    counts: Object.fromEntries(["regressed", "missing", "fixed", "same", "new"].map(change => [change, cases.filter(row => row.change === change).length])),
    time: { ...time, ratio: timeRatio }, tokens: { ...tokens, ratio: ratio(tokens.candidate, tokens.baseline) },
    thoughtBytes: { ...thought, ratio: ratio(thought.candidate, thought.baseline) },
    sides: Object.fromEntries([["baseline", baseline], ["candidate", candidate]].map(([name, report]) => [name, {
      revision: report.revision, dirty: report.dirty,
      model: report.provider?.model ?? null, reasoning: report.provider?.reasoning ?? "off", created: report.created }])),
    fixtureChanged: baseline.fixtureSha256 !== candidate.fixtureSha256, cases };
}

const shown = value => value === null || value === undefined ? "unknown" : String(value);
const passes = value => value ? `${value.passed}/${value.attempts}` : "not run";
export function comparisonMarkdown(result) {
  const { sides, counts } = result, describe = name => `${shown(sides[name].model)}, reasoning ${sides[name].reasoning}, revision `
    + `${String(sides[name].revision).slice(0, 12)}${sides[name].dirty ? " (working tree modified)" : ""}`;
  const few = [result.attempts.baseline, result.attempts.candidate].some(count => count !== null && count < 3);
  const slower = result.slower ? `, and slower than ${result.slowerThan} times the baseline` : "";
  return ["# Benchmark comparison", "", `Verdict: **${result.verdict}**${slower}.`, "",
    `Baseline: ${describe("baseline")}.`, `Candidate: ${describe("candidate")}.`,
    ...(result.fixtureChanged ? ["The cases or their grader differ between the two reports; cases are matched by id."] : []), "",
    `Cases: ${counts.regressed} pass less often, ${counts.missing} missing from the candidate, ${counts.fixed} pass more often, `
      + `${counts.same} the same, ${counts.new} new.`,
    `Time over the shared cases (median per case): ${result.time.baseline} ms to ${result.time.candidate} ms (ratio ${shown(result.time.ratio)}).`,
    `Reported tokens: ${result.tokens.baseline} to ${result.tokens.candidate} (ratio ${shown(result.tokens.ratio)}). `
      + `Thought recorded: ${result.thoughtBytes.baseline} to ${result.thoughtBytes.candidate} bytes (ratio ${shown(result.thoughtBytes.ratio)}).`,
    `Attempts per case: ${shown(result.attempts.baseline)} and ${shown(result.attempts.candidate)}.`
      + (few ? " With fewer than three, a difference of one case can be chance: repeat before acting on it." : ""), "",
    "| case | change | baseline passed | candidate passed | baseline ms | candidate ms |", "| --- | --- | --- | --- | --- | --- |",
    ...result.cases.map(row => `| ${row.id} | ${row.change} | ${passes(row.baseline)} | ${passes(row.candidate)} | `
      + `${shown(row.baseline?.medianMs)} | ${shown(row.candidate?.medianMs)} |`), ""].join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2), files = [], options = {};
  let json = false, out = "";
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--json") json = true;
    else if (arg === "--allow-fixture-change") options.allowFixtureChange = true;
    else if (arg === "--slower" || arg === "--out") {
      const value = args[++index];
      if (!value || value.startsWith("--")) { console.error(`Missing ${arg} value.`); process.exit(2); }
      if (arg === "--out") out = value;
      else if (!(Number(value) >= 1 && Number(value) <= 100)) { console.error("--slower must be a number from 1 to 100."); process.exit(2); }
      else options.slower = Number(value);
    } else if (arg.startsWith("--")) { console.error(`Unknown option: ${arg}`); process.exit(2); }
    else files.push(arg);
  }
  if (files.length !== 2) {
    console.error("node scripts/agent-benchmark-compare.mjs <baseline results.json> <candidate results.json> "
      + "[--slower 1.25] [--allow-fixture-change] [--json] [--out file.md]");
    process.exit(2);
  }
  try {
    const [baseline, candidate] = files.map(file => {
      try { return JSON.parse(readFileSync(file, "utf8")); } catch { throw new NotComparable(`Cannot read ${file} as JSON.`); }
    });
    const result = compareReports(baseline, candidate, options), markdown = comparisonMarkdown(result);
    if (out) writeFileSync(out, markdown);
    console.log(json ? JSON.stringify(result, null, 2) : markdown);
    process.exitCode = result.worse ? 1 : 0;
  } catch (error) {
    if (!(error instanceof NotComparable)) throw error;
    console.error(error.message); process.exitCode = 2;
  }
}
