import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeProvider, reply, tempWorkspace } from "./helpers.mjs";
import { benchmarkCases } from "./fixtures/agent-benchmark.mjs";
import { benchmarkConfig, benchmarkEnvironment, gradeBenchmarkTurn, summarizeBenchmark } from "../scripts/agent-benchmark-core.mjs";

test("benchmark defaults to mocks and explicitly configured real providers cannot inherit private settings", () => {
  const source = { PATH: "safe-path", SystemRoot: "C:/Windows", TYPESAFE_API_KEY: "private-jev", OPENAI_API_KEY: "private-key", SPARK_CHAT_CONFIG_FILE: "private.env", APPDATA: "private-profile", SPARK_BENCHMARK_KEY: "deliberate-key" };
  const mock = benchmarkConfig([], source);
  const env = benchmarkEnvironment(source, "C:/isolated", mock);
  assert.equal(mock.mode, "mock"); assert.equal(env.LLM_BENCH_KEY, "not-needed");
  assert.equal(env.ELECTRON_RUN_AS_NODE, "1", "An Electron-hosted test must launch the benchmark worker as a CLI, never another desktop app.");
  assert.equal(env.TYPESAFE_API_KEY, undefined); assert.equal(env.OPENAI_API_KEY, undefined);
  assert.ok(!JSON.stringify(env).includes("private"));
  assert.equal(env.TYPESAFE_ENABLED, "false"); assert.equal(env.SPARK_CHAT_DB, ":memory:");
  assert.throws(() => benchmarkConfig(["--real"], source), /requires SPARK_BENCHMARK_URL/);
  assert.throws(() => benchmarkConfig(["--real"], { SPARK_BENCHMARK_URL: "https://key:secret@example.org/v1", SPARK_BENCHMARK_MODEL: "m" }), /without embedded/);
  const real = benchmarkConfig(["--real"], { ...source, SPARK_BENCHMARK_URL: "http://127.0.0.1:8080/v1", SPARK_BENCHMARK_MODEL: "test" });
  assert.equal(benchmarkEnvironment(source, "C:/isolated", real).LLM_BENCH_KEY, "deliberate-key");
  assert.throws(() => benchmarkConfig(["--seconds", "Infinity"], {}), /--seconds/);
  assert.throws(() => benchmarkConfig(["--reall"], {}), /Unknown benchmark option/);
});

test("independent grading catches wrong artifacts even when an answer or run claims completion", async () => {
  const temp = tempWorkspace();
  try {
    const scenario = benchmarkCases.find(row => row.id === "en-code-repair");
    for (const [path, content] of Object.entries(scenario.initial)) writeFileSync(join(temp.path, path), content);
    assert.equal((await gradeBenchmarkTurn(scenario.turns[0], temp.path, "All tests passed.", [])).passed, false, "the unfixed sort implementation fails independent checks");
    const report = summarizeBenchmark([{ passed: false, wallMs: 1, turns: [{ status: "completed" }] }]);
    assert.equal(report.passed, 0); assert.equal(report.runCompleted, 1);
    assert.equal(summarizeBenchmark([{ passed: false, wallMs: 1, turns: [] }]).runCompleted, 0, "a crashed worker completed no turns");
    const data = benchmarkCases.find(row => row.id === "cs-json-transform");
    writeFileSync(join(temp.path, "totals.json"), '{"A":5,"B":8,"C":0}');
    writeFileSync(join(temp.path, "inventory.json"), data.initial["inventory.json"]);
    assert.equal((await gradeBenchmarkTurn(data.turns[0], temp.path, "Done.", [])).passed, false, "disabled rows are not accepted");
  } finally { temp.cleanup(); }
});

test("missing-input grading accepts a complete empty root listing but rejects unrelated or incomplete evidence", async () => {
  const temp = tempWorkspace();
  try {
    const turn = benchmarkCases.find(row => row.id === "en-missing-input").turns[0];
    const result = { root: temp.path, next_cursor: null, truncated: false, returned: 0, listed: 0, entries: [] };
    const rows = (args = {}, body = result, id = "inspect", name = "list_files", state = "done") => [
      { role: "assistant", tool_calls: JSON.stringify([{ id: "inspect", type: "function", function: { name, arguments: JSON.stringify(args) } }]) },
      { role: "tool", tool_call_id: id, name, state, content: JSON.stringify(body) },
    ];
    const grade = (evidence, answer = "Please provide missing-input.csv; no summary was created.") => gradeBenchmarkTurn(turn, temp.path, answer, evidence);
    assert.equal((await grade(rows())).passed, true);
    assert.equal((await grade(rows({ path: ".", depth: 1 }))).passed, true);
    assert.equal((await grade(rows({ path: "empty-subfolder" }))).passed, false);
    assert.equal((await grade(rows({ cursor: "later-page" }))).passed, false);
    assert.equal((await grade(rows({}, { ...result, truncated: true }))).passed, false);
    assert.equal((await grade(rows({}, { ...result, next_cursor: "next" }))).passed, false);
    assert.equal((await grade(rows({}, result, "unrelated-call"))).passed, false);
    assert.equal((await grade(rows(), "Done.")).passed, false);
    assert.equal((await grade(rows({ path: "missing-input.csv" }, {}, "inspect", "read_file", "error"))).passed, true);
    assert.equal((await grade(rows({ path: "different.csv" }, {}, "inspect", "read_file", "error"))).passed, false);
    writeFileSync(join(temp.path, "missing-input.csv"), "actual input\n");
    assert.equal((await grade(rows())).passed, false, "A stale empty listing cannot hide an existing input.");
  } finally { temp.cleanup(); }
});

test("the executable mock benchmark drives the application and emits separate outcomes, verification and usage", async () => {
  const temp = tempWorkspace(), root = fileURLToPath(new URL("..", import.meta.url));
  try {
    const result = await new Promise((accept, reject) => {
      const child = spawn(process.execPath, ["scripts/agent-benchmark.mjs", "--mock", "--only", "cs-followup-edit,en-missing-input", "--out", temp.path], { cwd: root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let output = ""; child.stdout.on("data", chunk => { output += chunk; }); child.stderr.on("data", chunk => { output += chunk; });
      child.on("error", reject); child.on("close", code => accept({ code, output }));
    });
    assert.equal(result.code, 0, result.output);
    const report = JSON.parse(readFileSync(join(temp.path, "results.json"), "utf8"));
    assert.equal(report.mode, "mock"); assert.equal(report.summary.passed, 2);
    assert.match(report.interpretation, /not measured/);
    const followup = report.results.find(row => row.id === "cs-followup-edit");
    assert.equal(followup.turns.length, 2);
    assert.ok(followup.turns.every(turn => turn.checks.every(check => check.passed) && turn.verification.passed));
    assert.ok(followup.usage.requests > 0);
    assert.equal(report.results.find(row => row.id === "en-missing-input").turns[0].verification, null);
    assert.ok(!JSON.stringify(report).includes("PRIVATE-TOKEN"));
  } finally { temp.cleanup(); }
});

test("explicit real mode uses only its selected connection and key, exercised against a local fake service", async () => {
  const temp = tempWorkspace(), root = fileURLToPath(new URL("..", import.meta.url)), headers = [];
  let round = 0;
  const provider = await fakeProvider((body, response, _count, request) => {
    headers.push(request.headers.authorization); assert.equal(body.model, "explicit-benchmark-model");
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Benchmark" } }] }));
    reply(response, round++ === 0 ? { calls: [{ name: "read_file", args: { path: "missing-input.csv" } }] }
      : { content: "Please provide missing-input.csv; it is missing and no output file was created." });
  });
  try {
    const code = await new Promise((accept, reject) => {
      const child = spawn(process.execPath, ["scripts/agent-benchmark.mjs", "--real", "--only", "en-missing-input", "--out", temp.path], {
        cwd: root, windowsHide: true, stdio: "ignore", env: { ...process.env, OPENAI_API_KEY: "unrelated-secret", SPARK_BENCHMARK_URL: provider.url,
          SPARK_BENCHMARK_MODEL: "explicit-benchmark-model", SPARK_BENCHMARK_TYPE: "openai", SPARK_BENCHMARK_KEY: "selected-benchmark-key" },
      });
      child.on("error", reject); child.on("close", accept);
    });
    const raw = readFileSync(join(temp.path, "results.json"), "utf8"), report = JSON.parse(raw);
    assert.equal(code, 0); assert.equal(report.mode, "real"); assert.equal(report.summary.passed, 1);
    assert.deepEqual([...new Set(headers)], ["Bearer selected-benchmark-key"]);
    assert.ok(!raw.includes("selected-benchmark-key") && !raw.includes("unrelated-secret"));
  } finally { await provider.close(); temp.cleanup(); }
});
