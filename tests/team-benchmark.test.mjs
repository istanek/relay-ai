// The team suite of the agent benchmark (scripts/agent-benchmark.mjs --suite team): the owner gets work done through
// teammates, and the grader checks the result and how the work went, from the recorded runs.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempWorkspace } from "./helpers.mjs";
import { gradeTeamFacts, teamCases } from "./fixtures/team-benchmark.mjs";
import { benchmarkConfig, gradeBenchmarkTurn } from "../scripts/agent-benchmark-core.mjs";
import { handedBack } from "../scripts/team-outcomes-core.mjs";

test("the team suite runs with a scripted or an explicitly selected provider, with room for the teammates' time", () => {
  const mock = benchmarkConfig(["--suite", "team"], {});
  assert.equal(mock.mode, "mock"); assert.equal(mock.seconds, 180); assert.equal(mock.rounds, 16);
  const real = benchmarkConfig(["--suite", "team", "--real"], { SPARK_BENCHMARK_URL: "http://127.0.0.1:8080/v1", SPARK_BENCHMARK_MODEL: "selected" });
  assert.equal(real.mode, "real"); assert.equal(real.model, "selected");
  assert.throws(() => benchmarkConfig(["--suite", "team", "--real"], {}), /requires SPARK_BENCHMARK_URL/);
  assert.throws(() => benchmarkConfig(["--suite", "reliability", "--real"], {}), /require --mock/);
  assert.throws(() => benchmarkConfig(["--suite", "teams"], {}), /tasks, reliability or team/);
  assert.equal(benchmarkConfig([], {}).seconds, 90, "the task suite keeps its limits");
});

test("a result check on a phrase needs the file and the exact phrase", async () => {
  const temp = tempWorkspace();
  try {
    const turn = { checks: [{ kind: "contains", path: "copy/note.md", expected: "Relay AI 2.9.0" }] };
    assert.equal((await gradeBenchmarkTurn(turn, temp.path, "Done.", [])).passed, false, "a missing file");
    mkdirSync(join(temp.path, "copy"));
    writeFileSync(join(temp.path, "copy/note.md"), "Relay AI 2.9 is out.\n");
    assert.equal((await gradeBenchmarkTurn(turn, temp.path, "Done.", [])).passed, false, "another version");
    writeFileSync(join(temp.path, "copy/note.md"), "Relay AI 2.9.0 is out.\n");
    assert.equal((await gradeBenchmarkTurn(turn, temp.path, "Done.", [])).passed, true);
  } finally { temp.cleanup(); }
});

test("a coding worker handed back when its run completed or returned for the coordinator's review", () => {
  const statuses = ["completed", "needs_review", "failed", "stopped", "interrupted", "budget_exhausted", "running"];
  assert.deepEqual(statuses.filter(status => handedBack({ status })), ["completed", "needs_review"]);
  // What a real model's run of the coding case recorded on 2026-12-05: every active check of the batch passed, the
  // owner's contract still lacked the check that uses the code, so the worker's run ended for review, and the
  // coordinator added the check and verified the batch.
  const coding = teamCases.find(item => item.id === "team-coding-pair").turns[0].team;
  const recorded = { implementations: 1, workersCompleted: 0, workersHandedBack: 1, batchesVerified: 1, assignedFilesByWorker: 1, ownerForbiddenWrites: 0, ownerVerified: true };
  assert.equal(gradeTeamFacts(coding, recorded).passed, true);
  const failed = facts => gradeTeamFacts(coding, facts).checks.filter(check => !check.passed).map(check => check.fact);
  assert.deepEqual(failed({ ...recorded, workersHandedBack: 0 }), ["workersHandedBack"], "a worker that failed or was stopped did not hand back");
  assert.deepEqual(failed({ ...recorded, batchesVerified: 0 }), ["batchesVerified"], "a handback the coordinator did not verify is not enough");
  // A consultant and a specialist are still asked to complete.
  for (const id of ["team-consultations", "team-board", "team-specialist"]) {
    assert.ok(teamCases.find(item => item.id === id).turns[0].team.some(check => check.fact === "workersCompleted"), id);
  }
});

test("the scripted team suite drives real delegation, a specialist and a coding worker; every asserted fact is needed", async () => {
  const temp = tempWorkspace(), root = fileURLToPath(new URL("..", import.meta.url));
  try {
    const result = await new Promise((accept, reject) => {
      const child = spawn(process.execPath, ["scripts/agent-benchmark.mjs", "--suite", "team", "--mock", "--out", temp.path], { cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let output = ""; child.stdout.on("data", chunk => { output += chunk; }); child.stderr.on("data", chunk => { output += chunk; });
      child.on("error", reject); child.on("close", code => accept({ code, output }));
    });
    assert.equal(result.code, 0, result.output);
    const raw = readFileSync(join(temp.path, "results.json"), "utf8"), report = JSON.parse(raw);
    assert.equal(report.suite, "team"); assert.equal(report.mode, "mock"); assert.equal(report.summary.passed, teamCases.length);
    assert.equal(report.limits.sharedRequestsPerTask, 80);
    assert.deepEqual(report.fixtureFiles, ["tests/fixtures/team-benchmark.mjs", "scripts/team-benchmark-worker.mjs", "scripts/team-outcomes-core.mjs"]);
    const byId = Object.fromEntries(report.results.map(row => [row.id, row]));
    const roles = id => byId[id].team.map(run => `${run.bot}:${run.role}`).sort();
    assert.deepEqual(roles("team-consultations"), ["coder:consultation", "researcher:consultation", "reviewer:consultation", "spark:owner"]);
    assert.deepEqual(roles("team-board"), ["coder:consultation", "researcher:consultation", "spark:owner"]);
    // Five notes: without a setting the widest batch is three, on a connection set to serve five it is all five.
    const fiveNotes = ["coder:consultation", "coder:consultation", "researcher:consultation", "researcher:consultation", "reviewer:consultation", "spark:owner"];
    assert.deepEqual(roles("team-five-notes"), fiveNotes); assert.deepEqual(roles("team-wide"), fiveNotes);
    assert.equal(byId["team-five-notes"].turns[0].facts.widestBatch, 3); assert.equal(byId["team-wide"].turns[0].facts.widestBatch, 5);
    assert.deepEqual(roles("team-specialist"), ["researcher:specialist", "spark:owner"]);
    assert.deepEqual(roles("team-coding-pair"), ["coder:implementation", "spark:owner"]);
    for (const row of report.results) {
      const [turn] = row.turns;
      assert.equal(turn.status, "completed", row.id); assert.equal(turn.outcomePassed, true, row.id); assert.equal(turn.teamPassed, true, row.id);
      assert.equal(turn.verification.passed, true, row.id);
      assert.equal(row.team.find(run => run.role === "owner").verified, true, `${row.id}: the saved receipt is recognized as verified`);
      assert.ok(row.team.every(run => run.requests > 0 && run.status === "completed"), row.id);
      assert.equal(row.usage.requests, row.team.reduce((sum, run) => sum + run.requests, 0), `${row.id}: every request of the task is some run's`);
    }
    assert.equal(byId["team-coding-pair"].team.find(run => run.role === "implementation").batchVerified, true);
    assert.equal(byId["team-consultations"].team.filter(run => run.role === "consultation").every(run => run.verified === null && run.filesWritten === 0), true);
    const markdown = readFileSync(join(temp.path, "report.md"), "utf8");
    assert.match(markdown, /## Runs of each case/); assert.match(markdown, /\| team-specialist \| 1 \| researcher \| specialist \| completed \|/);
    assert.ok(!/Relay AI 2\.9\.0|keeps its logs|sortNumbers/.test(raw), "the report holds no request, answer or file text");

    // The grader, against the facts this run produced: each expectation fails alone when its fact is wrong or missing.
    for (const scenario of teamCases) {
      const expectations = scenario.turns[0].team, facts = byId[scenario.id].turns[0].facts;
      assert.equal(gradeTeamFacts(expectations, facts).passed, true, scenario.id);
      for (const check of expectations) {
        const wrong = { ...facts, [check.fact]: "maximum" in check ? check.maximum + 1 : typeof check.expected === "boolean" ? !check.expected : check.expected + 1 };
        const failed = gradeTeamFacts(expectations, wrong).checks.filter(item => !item.passed).map(item => item.fact);
        assert.deepEqual(failed, [check.fact], `${scenario.id}: ${check.label}`);
        const missing = { ...facts }; delete missing[check.fact];
        assert.equal(gradeTeamFacts(expectations, missing).passed, false, `${scenario.id}: a missing ${check.fact} fails closed`);
      }
    }
    assert.equal(gradeTeamFacts([], {}).passed, false, "a case without expectations proves nothing about the team");
  } finally { temp.cleanup(); }
});
