#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { benchmarkCases } from "../tests/fixtures/agent-benchmark.mjs";
import { harnessCases } from "../tests/fixtures/harness-regression.mjs";
import { teamCases } from "../tests/fixtures/team-benchmark.mjs";
import { benchmarkConfig, benchmarkEnvironment, summarizeBenchmark } from "./agent-benchmark-core.mjs";
import { loadRecordedCases, recordedFixtureHash } from "./recorded-case-core.mjs";
import { benchmarkJUnit, benchmarkFailureMarkdown, thinkingLine, thinkingTable } from "./agent-benchmark-report.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), ".."), args = process.argv.slice(2);
if (args.includes("--help")) {
  console.log("node scripts/agent-benchmark.mjs [--suite tasks | reliability | team | recorded --cases folder] [--mock | --real] [--only id,id] [--repeat 1..5] [--seconds 10..900] [--rounds 2..64] [--reasoning off|auto|low|medium|high|max] [--max-tokens 128..65536] [--out directory]\nReliability uses authored mock scenarios only. --reasoning runs the model with its thinking on (off by default) and reports what the thinking cost. --real measures task or team fixtures through an explicitly selected provider. See docs/AGENT-BENCHMARK.md.");
  process.exit(0);
}
let config;
try { config = benchmarkConfig(args, process.env); } catch (error) { console.error(error.message); process.exit(2); }
// A suite's fixtures are what its fingerprint covers: the cases, and the driver where the driver holds expectations.
let recorded = [];
if (config.suite === "recorded") {
  try { recorded = loadRecordedCases(config.cases); } catch (error) { console.error(error.message); process.exit(2); }
  if (!recorded.length) { console.error(`No recorded case in ${config.cases}. Make one with scripts/recorded-case.mjs.`); process.exit(2); }
}
const suite = {
  // The owner's own runs as cases (scripts/recorded-case.mjs): the tasks worker runs them, judged by their recorded contract checks.
  recorded: { cases: recorded, worker: "agent-benchmark-worker.mjs", folder: "recorded", fixtures: [] },
  tasks: { cases: benchmarkCases, worker: "agent-benchmark-worker.mjs", folder: "", fixtures: ["tests/fixtures/agent-benchmark.mjs"] },
  reliability: { cases: harnessCases, worker: "harness-regression-worker.mjs", folder: "reliability", fixtures: ["tests/fixtures/harness-regression.mjs", "scripts/harness-regression-worker.mjs"] },
  team: { cases: teamCases, worker: "team-benchmark-worker.mjs", folder: "team", fixtures: ["tests/fixtures/team-benchmark.mjs", "scripts/team-benchmark-worker.mjs", "scripts/team-outcomes-core.mjs"] },
}[config.suite];
const cases = suite.cases;
const selected = cases.filter(item => !config.only.length || config.only.includes(item.id));
if (!selected.length || config.only.some(id => !selected.some(item => item.id === id))) { console.error("Unknown benchmark case. Available: " + cases.map(item => item.id).join(", ")); process.exit(2); }
const out = resolve(config.out || join(root, "tests/.tmp/agent-benchmark", suite.folder));
mkdirSync(out, { recursive: true });
console.log(`${config.suite} ${config.mode} benchmark: ${selected.length} cases × ${config.repeat}; ${config.mode === "mock" ? "scripted harness checks, not model-quality or real-latency evidence" : "real provider calls explicitly enabled; generated commands run with this user's OS permissions"}.${config.reasoning === "off" ? "" : ` Reasoning ${config.reasoning}, response limit ${config.maxTokens} tokens.`}`);
const results = [];
for (let attempt = 1; attempt <= config.repeat; attempt++) for (const scenario of selected) {
  const profile = mkdtempSync(join(tmpdir(), "spark-agent-benchmark-")), resultPath = join(profile, "result.json");
  const started = performance.now();
  try {
    const outcome = await new Promise(accept => {
      const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", pathToFileURL(join(root, "tests/register.mjs")).href, join(root, "scripts", suite.worker), scenario.id],
        { cwd: profile, windowsHide: true, env: benchmarkEnvironment(process.env, profile, config), stdio: "ignore" });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        if (process.platform === "win32" && child.pid) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        else child.kill("SIGKILL");
      }, (config.seconds * (scenario.maxTurns ?? scenario.turns.length) + 30) * 1000);
      child.on("error", () => { clearTimeout(timer); accept({ code: null, timedOut }); });
      child.on("close", code => { clearTimeout(timer); accept({ code, timedOut }); });
    });
    let result;
    try {
      result = JSON.parse(readFileSync(resultPath, "utf8"));
      if (result.id !== scenario.id || typeof result.passed !== "boolean" || !Number.isFinite(result.wallMs) || !Array.isArray(result.turns)) throw new Error("Invalid worker report.");
    } catch {
      result = { id: scenario.id, passed: false, wallMs: Math.round(performance.now() - started),
        failure: outcome.timedOut ? "worker_timeout" : existsSync(resultPath) ? "invalid_worker_report" : "worker_failed", turns: [] };
    }
    if (outcome.code !== 0 || outcome.timedOut) { result.passed = false; result.failure ??= outcome.timedOut ? "worker_timeout" : "worker_failed"; }
    results.push({ ...result, attempt });
    console.log(`${result.passed ? "PASS" : "FAIL"} ${scenario.id} (${result.wallMs} ms${result.failure ? ", " + result.failure + (result.phase ? " in " + result.phase : "") : ""})`);
  } finally {
    // Delete only the temporary directory created above, never a caller-supplied path.
    const rel = relative(resolve(tmpdir()), resolve(profile));
    if (!rel.startsWith("spark-agent-benchmark-") || rel.includes("..") || isAbsolute(rel)) throw new Error("Unsafe benchmark cleanup path.");
    try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { console.warn("A locked benchmark temporary directory remains for manual cleanup."); }
  }
}
const revision = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout?.trim() || "unknown";
const dirty = Boolean(spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).stdout?.trim());
// A recorded case is named, never quoted: its folder is the owner's and its text stays there.
const fixtureFiles = config.suite === "recorded" ? selected.map(item => `recorded:${item.id}`) : suite.fixtures;
const fixtureHash = createHash("sha256");
for (const [index, path] of suite.fixtures.entries()) {
  if (index) fixtureHash.update("\0");
  fixtureHash.update(readFileSync(join(root, path)));
}
const fixtureSha256 = config.suite === "recorded" ? recordedFixtureHash(selected) : fixtureHash.digest("hex");
const report = { schema: "agent-benchmark-v1", created: new Date().toISOString(), suite: config.suite, mode: config.mode, revision, dirty,
  host: { platform: process.platform, arch: process.arch, node: process.version },
  fixtureFiles, fixtureSha256,
  provider: { type: config.type, model: config.model, reasoning: config.reasoning },
  limits: { secondsPerTurn: config.seconds, roundsPerTurn: config.rounds, repeats: config.repeat, maxTokens: config.maxTokens },
  interpretation: config.mode === "mock" ? "Scripted application regression checks only; model quality, provider latency and cost are not measured." : "Small authored development tasks, not held-out accuracy. Source research uses supplied local files; no live-web accuracy claim.",
  jev: "disabled for this task benchmark; evaluate front judgments separately", usage: "Application task-ledger tokens; missing usage is unknown, not zero. Mock token usage is synthetic. Monetary cost is not estimated.",
  summary: summarizeBenchmark(results), results };
if (config.suite === "reliability") {
  report.limits.sharedRequestsPerTask = 80;
  report.usage = "Reliability fixtures measure control flow and artifacts only; model quality, token cost and real provider latency are not evaluated.";
}
if (config.suite === "recorded") report.interpretation = config.mode === "mock"
  ? "Recorded cases run from their own scripted plans: the cases and the harness work; no model is measured."
  : "The owner's recorded tasks, each judged by the checks of its recorded run's own contract: whether a later run does the task as that run defined done, not an independent oracle.";
if (config.suite === "team") {
  report.limits.sharedRequestsPerTask = 80;
  if (config.mode === "real") report.interpretation = "Small authored team tasks, not held-out accuracy: whether an owner gets bounded work done through its teammates, and at what cost in requests and time, under this harness.";
}
writeFileSync(join(out, "results.json"), JSON.stringify(report, null, 2) + "\n");
const lines = ["# Agent benchmark", "", `Suite: ${report.suite}. Mode: ${report.mode}. Revision: ${revision}${dirty ? " (working tree modified)" : ""}.`,
  `Host: ${report.host.platform}/${report.host.arch}, Node ${report.host.node}.`, report.interpretation, "",
  `Independent outcomes passed: ${report.summary.passed}/${report.summary.cases}. All turns reported completed: ${report.summary.runCompleted}/${report.summary.cases}.`,
  `Wall time: ${report.summary.wallMs} ms. Reported ledger tokens: ${report.summary.reportedPromptTokens} input / ${report.summary.reportedCompletionTokens} output. Unknown-usage requests: ${report.summary.requestsWithUnknownUsage}; cases with no usage record: ${report.summary.casesWithoutUsage}.`, report.usage, thinkingLine(report), "",
  "| case | attempt | outcome | run statuses | ms | app verification |", "| --- | --- | --- | --- | --- | --- |",
  ...results.map(row => `| ${row.id} | ${row.attempt} | ${row.passed ? "pass" : "fail"} | ${row.turns.map(turn => turn.status).join(", ") || row.failure} | ${row.wallMs} | ${row.turns.map(turn => turn.verification === null ? "not run" : turn.verification.passed ? "passed" : "failed").join(", ")} |`)];
if (config.reasoning !== "off") lines.push(...thinkingTable(results));
// Who did what in each team case: one line per recorded run, the owner's first.
if (config.suite === "team") lines.push("", "## Runs of each case", "", "| case | attempt | bot | role | ended as | requests | ms |", "| --- | --- | --- | --- | --- | --- | --- |",
  ...results.flatMap(row => (row.team ?? []).map(run => `| ${row.id} | ${row.attempt} | ${run.bot} | ${run.role} | ${run.status} | ${run.requests} | ${run.elapsedMs ?? "unknown"} |`)));
writeFileSync(join(out, "report.md"), [...lines, ...benchmarkFailureMarkdown(results)].join("\n") + "\n");
writeFileSync(join(out, "junit.xml"), benchmarkJUnit(report));
console.log(`Report: ${join(out, "report.md")}`);
process.exitCode = results.every(row => row.passed) ? 0 : 1;
