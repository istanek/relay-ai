import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempWorkspace } from "./helpers.mjs";
import { compareReports, comparisonMarkdown, NotComparable } from "../scripts/agent-benchmark-compare.mjs";

// The gate of a change made without the owner: the candidate stands only when no case passes less often.
const turn = (thoughtBytes = 0) => ({ status: "completed", thinking: { thoughtBytes } });
const row = (id, passed, wallMs, attempt = 1, tokens = 1000, thoughtBytes = 0) => ({ id, attempt, passed, wallMs, turns: [turn(thoughtBytes)],
  usage: { reportedPromptTokens: tokens, reportedCompletionTokens: 0 } });
const report = (results, extra = {}) => ({ schema: "agent-benchmark-v1", suite: "tasks", mode: "real", revision: "a".repeat(40), dirty: false, created: "2026-12-13T10:00:00.000Z",
  fixtureSha256: "f".repeat(64), provider: { type: "openai", model: "model-a", reasoning: "off" }, limits: { repeats: 1 }, results, ...extra });

test("a case that passes less often makes the candidate worse, whatever else got better", () => {
  const baseline = report([row("one", true, 1000), row("two", true, 1000), row("three", false, 1000)]);
  const candidate = report([row("one", true, 500), row("two", false, 500), row("three", true, 500)], { provider: { type: "openai", model: "model-b", reasoning: "high" } });
  const result = compareReports(baseline, candidate);
  assert.equal(result.verdict, "worse"); assert.equal(result.worse, true);
  assert.deepEqual(result.counts, { regressed: 1, missing: 0, fixed: 1, same: 1, new: 0 });
  assert.deepEqual(result.cases.map(item => [item.id, item.change]), [["one", "same"], ["two", "regressed"], ["three", "fixed"]]);
  assert.equal(result.time.ratio, 0.5); assert.equal(result.slower, false);
  const markdown = comparisonMarkdown(result);
  assert.match(markdown, /Verdict: \*\*worse\*\*\./);
  assert.match(markdown, /Baseline: model-a, reasoning off, revision aaaaaaaaaaaa\./); assert.match(markdown, /Candidate: model-b, reasoning high/);
  assert.match(markdown, /\| two \| regressed \| 1\/1 \| 0\/1 \| 1000 \| 500 \|/);
  assert.match(markdown, /With fewer than three, a difference of one case can be chance/);
});

test("the same outcomes are not worse, and time and tokens are reported without deciding", () => {
  const baseline = report([row("one", true, 1000, 1, 1000, 100), row("two", false, 1000, 1, 1000, 100)]);
  const slow = report([row("one", true, 3000, 1, 4000, 900), row("two", false, 3000, 1, 4000, 900)]);
  const result = compareReports(baseline, slow);
  assert.equal(result.verdict, "same"); assert.equal(result.worse, false);
  assert.equal(result.slower, true, "three times the time is past the default 1.25");
  assert.deepEqual(result.time, { baseline: 2000, candidate: 6000, ratio: 3 });
  assert.deepEqual(result.tokens, { baseline: 2000, candidate: 8000, ratio: 4 });
  assert.deepEqual(result.thoughtBytes, { baseline: 200, candidate: 1800, ratio: 9 });
  assert.equal(compareReports(baseline, slow, { slower: 4 }).slower, false);
  assert.match(comparisonMarkdown(result), /Verdict: \*\*same\*\*, and slower than 1\.25 times the baseline\./);
  const better = compareReports(baseline, report([row("one", true, 1000), row("two", true, 1000)]));
  assert.equal(better.verdict, "better"); assert.equal(better.worse, false);
});

test("pass rates over repeated attempts are compared, and a case the candidate did not run counts against it", () => {
  const three = (id, passes) => [1, 2, 3].map(attempt => row(id, attempt <= passes, 1000 * attempt, attempt));
  const baseline = report([...three("one", 3), ...three("two", 2)], { limits: { repeats: 3 } });
  const candidate = report([...three("one", 2), ...three("two", 2), ...three("extra", 3)], { limits: { repeats: 3 } });
  const result = compareReports(baseline, candidate);
  assert.equal(result.verdict, "worse");
  assert.deepEqual(result.cases.map(item => [item.id, item.change]), [["one", "regressed"], ["two", "same"], ["extra", "new"]]);
  assert.equal(result.cases[0].baseline.medianMs, 2000, "the median of three attempts");
  assert.doesNotMatch(comparisonMarkdown(result), /can be chance/);
  const partial = compareReports(baseline, report(three("one", 3), { limits: { repeats: 3 } }));
  assert.equal(partial.verdict, "worse"); assert.equal(partial.counts.missing, 1);
  assert.match(comparisonMarkdown(partial), /\| two \| missing \| 2\/3 \| not run \|/);
});

test("reports that were not run over the same thing are refused, not compared", () => {
  const base = report([row("one", true, 1000)]);
  assert.throws(() => compareReports(base, report([row("one", true, 1000)], { suite: "team" })), NotComparable);
  assert.throws(() => compareReports(base, report([row("one", true, 1000)], { mode: "mock" })), /One report is real and the other mock/);
  assert.throws(() => compareReports(base, report([row("one", true, 1000)], { fixtureSha256: "0".repeat(64) })), /cases or their grader changed/);
  assert.throws(() => compareReports(base, { results: [] }), /candidate is not a benchmark report/);
  const allowed = compareReports(base, report([row("one", true, 1000)], { fixtureSha256: "0".repeat(64) }), { allowFixtureChange: true });
  assert.equal(allowed.fixtureChanged, true); assert.match(comparisonMarkdown(allowed), /cases are matched by id/);
});

test("the command's exit code is the gate: 0 not worse, 1 worse, 2 not comparable", () => {
  const temp = tempWorkspace(), root = fileURLToPath(new URL("..", import.meta.url));
  try {
    const file = (name, value) => { const path = join(temp.path, name); writeFileSync(path, JSON.stringify(value)); return path; };
    const good = file("good.json", report([row("one", true, 1000)])), bad = file("bad.json", report([row("one", false, 1000)]));
    const mock = file("mock.json", report([row("one", true, 1000)], { mode: "mock" }));
    const run = (...args) => spawnSync(process.execPath, ["scripts/agent-benchmark-compare.mjs", ...args], { cwd: root, encoding: "utf8", windowsHide: true });
    const same = run(good, good, "--out", join(temp.path, "same.md"));
    assert.equal(same.status, 0, same.stderr); assert.match(same.stdout, /Verdict: \*\*same\*\*/);
    assert.match(readFileSync(join(temp.path, "same.md"), "utf8"), /# Benchmark comparison/);
    const worse = run(good, bad, "--json");
    assert.equal(worse.status, 1); assert.equal(JSON.parse(worse.stdout).verdict, "worse");
    assert.equal(run(bad, good).status, 0, "a candidate that passes more often stands");
    assert.equal(run(good, mock).status, 2);
    assert.equal(run(good).status, 2); assert.equal(run(good, bad, "--slower", "0.5").status, 2);
    assert.equal(run(good, join(temp.path, "absent.json")).status, 2);
  } finally { temp.cleanup(); }
});
