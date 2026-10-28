import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempWorkspace } from "./helpers.mjs";
import { harnessCases, gradeHarnessCase } from "./fixtures/harness-regression.mjs";
import { benchmarkConfig } from "../scripts/agent-benchmark-core.mjs";
import { benchmarkJUnit, benchmarkFailureMarkdown } from "../scripts/agent-benchmark-report.mjs";

const launch = args => new Promise((accept, reject) => {
  const child = spawn(process.execPath, ["scripts/agent-benchmark.mjs", "--suite", "reliability", ...args], {
    cwd: fileURLToPath(new URL("..", import.meta.url)), windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, TYPESAFE_API_KEY: "DO-NOT-EXPORT-SECRET", OPENAI_API_KEY: "DO-NOT-EXPORT-SECRET" },
  });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  child.on("error", reject);
  child.on("close", code => accept({ code, output }));
});

test("reliability fixtures cannot silently turn into live model evaluations", () => {
  const config = benchmarkConfig(["--suite", "reliability"], { SPARK_BENCHMARK_KEY: "private-value" });
  assert.equal(config.mode, "mock");
  assert.equal(config.seconds, 45);
  assert.equal(config.rounds, 24);
  assert.equal(config.key, "");
  assert.throws(() => benchmarkConfig(["--suite", "reliability", "--real"], {}), /require --mock/);
  assert.throws(() => benchmarkConfig(["--suite", "typo"], {}), /Choose --suite/);
  for (const scenario of harnessCases) assert.equal(gradeHarnessCase(scenario.id, {}).passed, false, scenario.id + " rejects missing evidence");
});

test("eight real lifecycle scenarios pass and every independent invariant rejects corrupted evidence", { timeout: 120000 }, async () => {
  const temp = tempWorkspace();
  try {
    const result = await launch(["--out", temp.path]);
    const raw = readFileSync(join(temp.path, "results.json"), "utf8"), report = JSON.parse(raw);
    assert.equal(result.code, 0, result.output + "\n" + readFileSync(join(temp.path, "report.md"), "utf8"));
    assert.equal(report.suite, "reliability");
    assert.equal(report.mode, "mock");
    assert.equal(report.summary.passed, 8);
    assert.equal(report.results.length, harnessCases.length);
    assert.equal(report.host.platform, process.platform);
    assert.equal(report.host.arch, process.arch);
    assert.match(report.fixtureSha256, /^[a-f0-9]{64}$/);
    assert.doesNotMatch(raw, /DO-NOT-EXPORT-SECRET|Bearer |"command":|"content":/);
    assert.match(readFileSync(join(temp.path, "junit.xml"), "utf8"), /tests="8" failures="0"/);
    for (const row of report.results) {
      assert.equal(gradeHarnessCase(row.id, row.facts).passed, true, row.id);
      assert.ok(row.trace.length > 0 && row.trace.length <= 300);
      assert.ok(row.trace.every((event, index) => event.sequence === index + 1 && (index === 0 || event.ms >= row.trace[index - 1].ms)));
      for (const check of row.checks) {
        // These mutations represent real forbidden outcomes: an extra approval, a replayed effect,
        // lost acceptance checks, an invented artifact, or a false completion status.
        const bad = { ...row.facts, [check.fact]: "maximum" in check ? check.maximum + 1
          : typeof check.expected === "boolean" ? !check.expected : check.expected + 1 };
        const grade = gradeHarnessCase(row.id, bad);
        assert.equal(grade.passed, false, row.id + ": " + check.fact);
        assert.equal(grade.checks.filter(item => !item.passed).length, 1);
        const failure = { ...row, ...grade };
        assert.ok(benchmarkFailureMarkdown([failure]).join("\n").includes(check.label));
        assert.match(benchmarkJUnit({ ...report, results: [failure] }), /failures="1"/);
      }
    }
    const stop = report.results.find(row => row.id === "stop-worker");
    assert.equal(stop.turns[0].status, "stopped", "An expected Stop passes the scenario without pretending the task completed.");
    const ordinary = report.results.find(row => row.id === "approval-persistence");
    const decision = ordinary.trace.findIndex(event => event.type === "approval_decided");
    const tool = ordinary.trace.findIndex(event => event.type === "tool_result" && event.tool === "write_file");
    assert.ok(decision >= 0 && tool > decision, "The trace preserves approval-before-execution order.");
  } finally { temp.cleanup(); }
});

test("a deliberately insufficient round budget exits nonzero and exports the failed invariants", { timeout: 30000 }, async () => {
  const temp = tempWorkspace();
  try {
    const result = await launch(["--only", "inspection-loop", "--rounds", "2", "--out", temp.path]);
    assert.equal(result.code, 1, result.output);
    const report = JSON.parse(readFileSync(join(temp.path, "results.json"), "utf8"));
    assert.equal(report.summary.passed, 0);
    assert.equal(report.limits.roundsPerTurn, 2);
    assert.ok(report.results[0].checks.some(check => !check.passed));
    assert.match(readFileSync(join(temp.path, "junit.xml"), "utf8"), /tests="1" failures="1"/);
    assert.match(readFileSync(join(temp.path, "report.md"), "utf8"), /## Failures/);
  } finally { temp.cleanup(); }
});

test("JUnit escapes diagnostic labels and preserves worker failures without invented successful turns", () => {
  const report = { suite: "reliability", results: [
    { id: "fixture", attempt: 1, passed: false, wallMs: 20, turns: [], failure: "worker_timeout", phase: "execute" },
    { id: "fixture-two", attempt: 1, passed: false, wallMs: 20, turns: [], checks: [{ label: 'Expected <safe> & "once"', passed: false }] },
  ] };
  const xml = benchmarkJUnit(report);
  assert.match(xml, /tests="2" failures="2"/);
  assert.match(xml, /worker_timeout during execute/);
  assert.match(xml, /&lt;safe&gt; &amp; &quot;once&quot;/);
  assert.doesNotMatch(xml, /<safe>/);
});
