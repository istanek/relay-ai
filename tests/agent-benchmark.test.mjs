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
  assert.equal(env.AGENT_NOBODY_ANSWERS, "1", "Nobody answers a benchmark's approval card: the worker is told so and refuses instead of waiting.");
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

// A benchmark's new profile has no PowerShell module analysis cache, and without one the first cmdlet of every command
// reads all installed modules. GitHub's Windows runner names a prepared cache in this variable.
test("a benchmark worker keeps the machine's PowerShell module analysis cache", () => {
  const env = source => benchmarkEnvironment({ PATH: "safe-path", ...source }, "C:/isolated", benchmarkConfig([], {}));
  assert.equal(env({ PSModuleAnalysisCachePath: "C:/cache/ModuleAnalysisCache" }).PSModuleAnalysisCachePath, "C:/cache/ModuleAnalysisCache");
  assert.equal("PSModuleAnalysisCachePath" in env({}), false);
});

// The reliability suite's cases are the cards: its worker answers them through the app's own endpoint
// (scripts/harness-regression-worker.mjs). Told that nobody answers, it would be refused what it is there to approve.
test("the worker of the reliability suite, whose script answers approval cards, is not told that nobody answers", () => {
  const env = args => benchmarkEnvironment({ PATH: "safe-path" }, "C:/isolated", benchmarkConfig(args, {}));
  assert.equal("AGENT_NOBODY_ANSWERS" in env(["--suite", "reliability"]), false);
  for (const suite of ["tasks", "team"]) assert.equal(env(["--suite", suite]).AGENT_NOBODY_ANSWERS, "1", suite);
  assert.equal(env(["--suite", "recorded", "--cases", "C:/cases"]).AGENT_NOBODY_ANSWERS, "1", "recorded");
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
    // The independent grade alone missed invalid contract calls in the scripted task.
    assert.ok(followup.turns.every(turn => turn.status === "completed" && turn.toolErrors === 0));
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

test("--reasoning sets the connection's thinking and its response limit, and off stays what every earlier report ran with", () => {
  const env = args => benchmarkEnvironment({ PATH: "safe-path" }, "C:/isolated", benchmarkConfig(args, {}));
  const quiet = env([]);
  assert.equal(quiet.LLM_ENABLE_THINKING, "false"); assert.equal(quiet.LLM_MAX_TOKENS, "2048"); assert.equal("LLM_BENCH_REASONING" in quiet, false);
  // A caller that builds its own configuration, as before the option existed, gets the same environment.
  const { reasoning: _reasoning, maxTokens: _maxTokens, ...earlier } = benchmarkConfig([], {});
  assert.deepEqual(benchmarkEnvironment({ PATH: "safe-path" }, "C:/isolated", earlier), quiet);
  const high = env(["--reasoning", "high"]);
  assert.equal(high.LLM_ENABLE_THINKING, "true"); assert.equal(high.LLM_BENCH_REASONING, "high");
  assert.equal(high.LLM_MAX_TOKENS, "16384", "a thought is spent from the response limit, so a thinking run gets the app's own default");
  const auto = env(["--reasoning", "auto"]);
  assert.equal(auto.LLM_ENABLE_THINKING, "true"); assert.equal("LLM_BENCH_REASONING" in auto, false, "Auto is a connection with no setting of its own");
  assert.equal(env(["--reasoning", "low", "--max-tokens", "4096"]).LLM_MAX_TOKENS, "4096");
  assert.equal(env(["--max-tokens", "1024"]).LLM_MAX_TOKENS, "1024");
  assert.throws(() => benchmarkConfig(["--reasoning", "deep"], {}), /--reasoning must be one of off, auto, low, medium, high, max/);
  assert.throws(() => benchmarkConfig(["--suite", "reliability", "--reasoning", "high"], {}), /scripted/);
  assert.throws(() => benchmarkConfig(["--max-tokens", "64"], {}), /--max-tokens/);
  assert.equal(benchmarkConfig(["--seconds", "900"], {}).seconds, 900);
  assert.throws(() => benchmarkConfig(["--seconds", "901"], {}), /--seconds/);
});

test("a run with thinking on asks the model to think and reports what the thinking cost, without its text", async () => {
  const temp = tempWorkspace(), root = fileURLToPath(new URL("..", import.meta.url)), bodies = [];
  const THOUGHT = "PRIVATE-THOUGHT the file may be missing, so read it before anything else.";
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Benchmark" } }] }));
    bodies.push(body);
    reply(response, bodies.length === 1 ? { thinking: THOUGHT, calls: [{ name: "read_file", args: { path: "missing-input.csv" } }] }
      : { content: "Please provide missing-input.csv; it is missing and no output file was created." });
  });
  const run = (out, extra) => new Promise((accept, reject) => {
    const child = spawn(process.execPath, ["scripts/agent-benchmark.mjs", "--real", "--only", "en-missing-input", "--out", out, ...extra], {
      cwd: root, windowsHide: true, stdio: "ignore", env: { ...process.env, SPARK_BENCHMARK_URL: provider.url, SPARK_BENCHMARK_MODEL: "thinking-model" } });
    child.on("error", reject); child.on("close", accept);
  });
  try {
    assert.equal(await run(join(temp.path, "high"), ["--reasoning", "high"]), 0);
    const asked = bodies.splice(0);
    assert.ok(asked.length >= 2);
    assert.ok(asked.every(body => body.chat_template_kwargs?.enable_thinking === true), "every request of the run asks for thinking");
    assert.ok(asked.every(body => body.max_tokens <= 16384 && body.max_tokens > 2048), "and has the app's own response limit to spend");
    const raw = readFileSync(join(temp.path, "high", "results.json"), "utf8"), report = JSON.parse(raw);
    assert.equal(report.summary.passed, 1);
    assert.equal(report.provider.reasoning, "high"); assert.equal(report.limits.maxTokens, 16384);
    const thinking = report.results[0].turns[0].thinking;
    assert.equal(thinking.level, "high"); assert.equal(thinking.thoughtBytes, Buffer.byteLength(THOUGHT));
    assert.equal(report.summary.thoughtBytes, Buffer.byteLength(THOUGHT));
    const markdown = readFileSync(join(temp.path, "high", "report.md"), "utf8");
    assert.match(markdown, /Reasoning: high\. Response limit: 16384 tokens\./); assert.match(markdown, /## Thinking per turn/);
    assert.ok(!raw.includes("PRIVATE-THOUGHT") && !markdown.includes("PRIVATE-THOUGHT"), "a report holds the size of a thought, never its text");

    assert.equal(await run(join(temp.path, "off"), []), 0);
    assert.ok(bodies.length >= 2 && bodies.every(body => body.chat_template_kwargs?.enable_thinking === false), "without the option nothing asks for thinking");
    const quiet = JSON.parse(readFileSync(join(temp.path, "off", "results.json"), "utf8"));
    assert.equal(quiet.provider.reasoning, "off"); assert.equal(quiet.limits.maxTokens, 2048);
    assert.doesNotMatch(readFileSync(join(temp.path, "off", "report.md"), "utf8"), /## Thinking per turn/);
  } finally { await provider.close(); temp.cleanup(); }
});
