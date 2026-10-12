#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { benchmarkCases } from "../tests/fixtures/agent-benchmark.mjs";
import { benchmarkConfig, benchmarkEnvironment, summarizeBenchmark } from "./agent-benchmark-core.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), ".."), args = process.argv.slice(2);
if (args.includes("--help")) {
  console.log("node scripts/agent-benchmark.mjs [--mock | --real] [--only id,id] [--repeat 1..5] [--seconds 10..300] [--rounds 2..24] [--out directory]\n--real uses only SPARK_BENCHMARK_URL, SPARK_BENCHMARK_MODEL, optional SPARK_BENCHMARK_TYPE and SPARK_BENCHMARK_KEY. See docs/AGENT-BENCHMARK.md.");
  process.exit(0);
}
let config;
try { config = benchmarkConfig(args, process.env); } catch (error) { console.error(error.message); process.exit(2); }
const selected = benchmarkCases.filter(item => !config.only.length || config.only.includes(item.id));
if (!selected.length || config.only.some(id => !selected.some(item => item.id === id))) { console.error("Unknown benchmark case. Available: " + benchmarkCases.map(item => item.id).join(", ")); process.exit(2); }
const out = resolve(config.out || join(root, "tests/.tmp/agent-benchmark"));
mkdirSync(out, { recursive: true });
console.log(`${config.mode} benchmark: ${selected.length} cases × ${config.repeat}; ${config.mode === "mock" ? "scripted harness checks, not model-quality or real-latency evidence" : "real provider calls explicitly enabled; generated commands run with this user's OS permissions"}.`);
const results = [];
for (let attempt = 1; attempt <= config.repeat; attempt++) for (const scenario of selected) {
  const profile = mkdtempSync(join(tmpdir(), "spark-agent-benchmark-")), resultPath = join(profile, "result.json");
  const started = performance.now();
  try {
    const outcome = await new Promise(accept => {
      const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", pathToFileURL(join(root, "tests/register.mjs")).href, join(root, "scripts/agent-benchmark-worker.mjs"), scenario.id],
        { cwd: profile, windowsHide: true, env: benchmarkEnvironment(process.env, profile, config), stdio: "ignore" });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        if (process.platform === "win32" && child.pid) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        else child.kill("SIGKILL");
      }, (config.seconds * scenario.turns.length + 30) * 1000);
      child.on("error", () => { clearTimeout(timer); accept({ code: null, timedOut }); });
      child.on("close", code => { clearTimeout(timer); accept({ code, timedOut }); });
    });
    const result = existsSync(resultPath) ? JSON.parse(readFileSync(resultPath, "utf8"))
      : { id: scenario.id, passed: false, wallMs: Math.round(performance.now() - started), failure: outcome.timedOut ? "worker_timeout" : "worker_failed", turns: [] };
    if (outcome.code !== 0 || outcome.timedOut) result.passed = false;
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
const report = { schema: "agent-benchmark-v1", created: new Date().toISOString(), mode: config.mode, revision, dirty,
  fixtureSha256: createHash("sha256").update(readFileSync(join(root, "tests/fixtures/agent-benchmark.mjs"))).digest("hex"),
  provider: { type: config.type, model: config.model }, limits: { secondsPerTurn: config.seconds, roundsPerTurn: config.rounds, repeats: config.repeat },
  interpretation: config.mode === "mock" ? "Scripted application regression checks only; model quality, provider latency and cost are not measured." : "Small authored development tasks, not held-out accuracy. Source research uses supplied local files; no live-web accuracy claim.",
  jev: "disabled for this task benchmark; evaluate front judgments separately", usage: "Application task-ledger tokens; missing usage is unknown, not zero. Mock token usage is synthetic. Monetary cost is not estimated.",
  summary: summarizeBenchmark(results), results };
writeFileSync(join(out, "results.json"), JSON.stringify(report, null, 2) + "\n");
const lines = ["# Agent benchmark", "", `Mode: ${report.mode}. Revision: ${revision}${dirty ? " (working tree modified)" : ""}.`, report.interpretation, "",
  `Independent outcomes passed: ${report.summary.passed}/${report.summary.cases}. All turns reported completed: ${report.summary.runCompleted}/${report.summary.cases}.`,
  `Wall time: ${report.summary.wallMs} ms. Reported ledger tokens: ${report.summary.reportedPromptTokens} input / ${report.summary.reportedCompletionTokens} output. Unknown-usage requests: ${report.summary.requestsWithUnknownUsage}; cases with no usage record: ${report.summary.casesWithoutUsage}.`, report.usage, "",
  "| case | attempt | outcome | run statuses | ms | app verification |", "| --- | --- | --- | --- | --- | --- |",
  ...results.map(row => `| ${row.id} | ${row.attempt} | ${row.passed ? "pass" : "fail"} | ${row.turns.map(turn => turn.status).join(", ") || row.failure} | ${row.wallMs} | ${row.turns.map(turn => turn.verification === null ? "not run" : turn.verification.passed ? "passed" : "failed").join(", ")} |`)];
writeFileSync(join(out, "report.md"), lines.join("\n") + "\n");
console.log(`Report: ${join(out, "report.md")}`);
process.exitCode = results.every(row => row.passed) ? 0 : 1;
