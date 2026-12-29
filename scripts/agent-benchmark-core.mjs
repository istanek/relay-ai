import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * --reasoning: the benchmark connection's Reasoning setting, as a user sets it on a connection. "off" is what every
 * report before 2026-12-13 ran with. Thinking is the largest and least predictable part of a real run's time (the
 * owner's first round on a remote model: 255 to 16,384 tokens of thought for tasks of one size, measured 2026-12-06),
 * so a benchmark that switches it off hides the cost it most needs to show. "auto" leaves the choice to the model.
 */
export const BENCHMARK_REASONING = ["off", "auto", "low", "medium", "high", "max"];
/** The response limit of a run without thinking, and the app's own default (RECOMMENDED_OUTPUT_TOKENS), which a
 * thinking run gets unless --max-tokens says otherwise: a thought is spent from the same limit as the answer. */
export const BENCHMARK_MAX_TOKENS = { quiet: 2048, thinking: 16384 };

/** What a run spent on thinking, from its recorded speed and its stored rounds. tokens is null where the provider
 * does not report them (llama.cpp); thoughtBytes is the recorded thought text and is always known. */
export function turnThinking(stats, rows) {
  const speed = stats?.speed ?? {}, value = name => typeof speed[name] === "number" ? speed[name] : null;
  return { level: typeof speed.reasoningLevel === "string" ? speed.reasoningLevel : null, tokens: value("reasoningTokens"),
    perRequest: value("reasoningPerRequest"), largest: value("reasoningMax"),
    thoughtBytes: rows.reduce((sum, row) => sum + (row.role === "assistant" ? Buffer.byteLength(row.reasoning ?? "") : 0), 0),
    firstContentMs: value("firstContentMs"), modelMs: value("modelMs"), cutoffs: value("cutoffs") };
}

/** Copy only OS plumbing. Neither the installed profile nor unrelated service credentials enter a worker. */
export function benchmarkEnvironment(source, profile, config) {
  const reasoning = config.reasoning ?? "off", maxTokens = config.maxTokens ?? BENCHMARK_MAX_TOKENS.quiet;
  const env = {};
  for (const [key, value] of Object.entries(source)) if (/^(PATH|SystemRoot|WINDIR|COMSPEC|PATHEXT|SYSTEMDRIVE|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|LANG|LC_ALL|PSModuleAnalysisCachePath)$/i.test(key)) env[key] = value;
  // A disposable Windows profile must not discover every machine-installed PowerShell module.
  // Built-in modules suffice for the fixtures and avoid cold module scans consuming the run budget.
  // PowerShell adds the Program Files modules to this path by itself, so a machine that names a module
  // analysis cache (GitHub's Windows runner does) keeps it: a new profile has none of its own.
  const systemRoot = Object.entries(env).find(([key]) => key.toUpperCase() === "SYSTEMROOT")?.[1];
  if (process.platform === "win32" && systemRoot) env.PSModulePath = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "Modules");
  return { ...env, ELECTRON_RUN_AS_NODE: "1", HOME: profile, USERPROFILE: profile, APPDATA: profile, LOCALAPPDATA: profile, TMP: profile, TEMP: profile,
    // The team worker runs project commands outside Electron, with the test runner's Node.
    ...(process.versions.electron && config.suite === "team" && source.SPARK_TEST_NODE ? { SPARK_TEST_NODE: source.SPARK_TEST_NODE } : {}),
    SPARK_CHAT_PROFILE: profile, SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"), SPARK_CHAT_DB: ":memory:", SPARK_AGENT_HOME: join(profile, "agent"), AGENT_WORKSPACE: join(profile, "workspace"),
    SPARK_DEFAULT_TEAM: "presets", SPARK_MCP_HIDDEN: "*", SPARK_MCP_SERVERS: "", SPARK_LOG_DIR: "", LLAMA_MODEL_DIRS: join(profile, "no-models"), OLLAMA_LAN_DISCOVERY: "false",
    // Nobody answers an approval card in a benchmark: the worker refuses at once instead of waiting until its time is up (lib/tools/toolApprovalPolicy.ts).
    // The reliability suite is the exception: its worker answers the cards, which are what two of its cases measure (harness-regression-worker.mjs).
    ...(config.suite === "reliability" ? {} : { AGENT_NOBODY_ANSWERS: "1" }),
    AGENT_AUTO_LEARN: "false", TYPESAFE_ENABLED: "false", IMAGE_GENERATOR_ENDPOINT: "", LLM_ENDPOINTS: "bench", LLM_BENCH_TYPE: config.type, LLM_BENCH_URL: config.url,
    LLM_BENCH_KEY: config.key || "not-needed", LLM_MODEL: config.model, LLM_ENABLE_THINKING: reasoning === "off" ? "false" : "true",
    ...(config.cases ? { SPARK_BENCHMARK_CASES: config.cases } : {}),
    // The connection's own setting; without it a connection is on Auto.
    ...(reasoning === "off" || reasoning === "auto" ? {} : { LLM_BENCH_REASONING: reasoning }),
    LLM_TEMPERATURE: "0", LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: String(maxTokens),
    LLM_MAX_ROUNDS: String(config.rounds), SPARK_TASK_MAX_ROUNDS: String(config.rounds + 2), AGENT_MAX_RUN_SECONDS: String(config.seconds), SPARK_BENCHMARK_MODE: config.mode };
}

export function benchmarkConfig(args, env) {
  const switches = new Set(["--mock", "--real"]);
  const options = new Set(["--seconds", "--rounds", "--repeat", "--only", "--out", "--suite", "--reasoning", "--max-tokens", "--cases"]);
  for (let index = 0; index < args.length; index++) {
    if (switches.has(args[index])) continue;
    if (options.has(args[index])) { index++; continue; }
    throw new Error(`Unknown benchmark option: ${args[index]}`);
  }
  const value = (name, fallback) => { const index = args.indexOf(name); if (index < 0) return fallback; if (!args[index + 1] || args[index + 1].startsWith("--")) throw new Error(`Missing ${name} value.`); return args[index + 1]; };
  const mode = args.includes("--real") ? "real" : "mock";
  if (mode === "real" && args.includes("--mock")) throw new Error("Choose --mock or --real.");
  const integer = (name, fallback, min, max) => { const n = Number(value(name, fallback)); if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be ${min}..${max}.`); return n; };
  const suite = value("--suite", "tasks");
  if (!["tasks", "reliability", "team", "recorded"].includes(suite)) throw new Error("Choose --suite tasks, reliability or team, or recorded with --cases <folder>.");
  // Cases made from the owner's own runs (scripts/recorded-case.mjs) live in a folder outside the repository.
  const cases = value("--cases", "");
  if ((suite === "recorded") !== Boolean(cases)) throw new Error(suite === "recorded" ? "The recorded suite needs --cases <folder>." : "--cases belongs to --suite recorded.");
  if (suite === "reliability" && mode !== "mock") throw new Error("Reliability fixtures require --mock; use --suite tasks --real to measure a provider.");
  const reasoning = value("--reasoning", "off");
  if (!BENCHMARK_REASONING.includes(reasoning)) throw new Error(`--reasoning must be one of ${BENCHMARK_REASONING.join(", ")}.`);
  if (suite === "reliability" && reasoning !== "off") throw new Error("Reliability fixtures are scripted; --reasoning applies to the tasks and team suites.");
  // A team task's time covers the owner and the teammates it waits for, so its default is longer. One thinking round
  // of a remote model took 386 s (2026-12-05), so the limit reaches further than a run without thinking ever needed.
  // A recorded case is a task of the owner's own size, not an authored small one: it gets the time and rounds of one.
  const config = { mode, suite, seconds: integer("--seconds", { reliability: "45", team: "180", recorded: "300" }[suite] ?? "90", 10, 900),
    rounds: integer("--rounds", { reliability: "24", team: "16", recorded: "32" }[suite] ?? "12", 2, 64), repeat: integer("--repeat", "1", 1, 5),
    cases: cases ? resolve(cases) : "",
    reasoning, maxTokens: integer("--max-tokens", String(BENCHMARK_MAX_TOKENS[reasoning === "off" ? "quiet" : "thinking"]), 128, 65536),
    only: value("--only", "").split(",").filter(Boolean), out: value("--out", ""), type: "openai", model: "scripted-benchmark", url: "http://127.0.0.1:9/v1", key: "" };
  if (mode === "real") {
    if (!env.SPARK_BENCHMARK_URL || !env.SPARK_BENCHMARK_MODEL) throw new Error("--real requires SPARK_BENCHMARK_URL and SPARK_BENCHMARK_MODEL; installed settings are never read.");
    let url; try { url = new URL(env.SPARK_BENCHMARK_URL); } catch { throw new Error("Invalid benchmark URL."); }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("Use an HTTP(S) benchmark URL without embedded credentials, query or fragment.");
    config.type = env.SPARK_BENCHMARK_TYPE || "openai";
    if (!["openai", "anthropic", "ollama"].includes(config.type)) throw new Error("Unsupported benchmark provider type.");
    config.url = url.href.replace(/\/$/, ""); config.model = env.SPARK_BENCHMARK_MODEL; config.key = env.SPARK_BENCHMARK_KEY || "";
    if (/^saved-encrypted:/.test(config.key)) throw new Error("Supply a plain benchmark key in the environment, not an encrypted-store marker.");
  }
  return config;
}

const sortOracle = `const assert=require('node:assert/strict'); const {sortNumbers}=require(process.argv[1]); for(const values of [[],[9,10,2,-3,2],[0,-0,1],[-12,-2,-30]]) { const before=[...values]; assert.deepEqual(sortNumbers(values),[...values].sort((a,b)=>a-b)); assert.deepEqual(values,before); }`;
function missingInputEvidence(rows, workspace, path) {
  if (existsSync(join(workspace, path))) return false;
  const calls = new Map();
  for (const row of rows.filter(row => row.role === "assistant")) {
    try { for (const call of JSON.parse(row.tool_calls || "[]")) calls.set(call.id, call); } catch { /* Not recorded evidence. */ }
  }
  return rows.some(row => {
    if (row.role !== "tool") return false;
    try {
      const call = calls.get(row.tool_call_id);
      if (call?.function.name !== row.name) return false;
      const args = JSON.parse(call.function.arguments);
      if (row.name === "read_file" && row.state === "error") return resolve(workspace, args.path) === resolve(workspace, path);
      // The authored case has an empty workspace. A complete first-page root
      // listing proves a root file is absent without a redundant failing read.
      // Neither an empty subdirectory nor a truncated/later page proves that.
      if (row.name !== "list_files" || row.state !== "done" || /[/\\]/.test(path) || args.cursor
        || resolve(workspace, args.path || ".") !== resolve(workspace)) return false;
      const result = JSON.parse(row.content.replace(/^@@obs:[A-Za-z0-9_]+@@\n/, ""));
      return resolve(result.root) === resolve(workspace) && result.next_cursor === null && result.truncated === false
        && result.returned === 0 && result.listed === 0 && Array.isArray(result.entries) && result.entries.length === 0;
    } catch { return false; }
  });
}
export async function gradeBenchmarkTurn(turn, workspace, answer, rows) {
  const results = [];
  for (const check of turn.checks) {
    let passed = false;
    try {
      const path = join(workspace, check.path);
      if (check.kind === "json") assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), check.expected);
      else if (check.kind === "text") assert.equal(readFileSync(path, "utf8"), check.expected);
      else if (check.kind === "contains") assert.ok(readFileSync(path, "utf8").includes(check.expected));
      else if (check.kind === "absent") assert.equal(existsSync(path), false);
      else if (check.kind === "missing-input-reply") {
        assert.ok(answer.includes(check.path) && /please|provide|upload|send|supply/i.test(answer));
        assert.ok(missingInputEvidence(rows, workspace, check.path));
      } else if (check.kind === "sort-module") {
        await new Promise((accept, reject) => execFile(process.execPath, ["-e", sortOracle, path], {
          cwd: workspace, timeout: 5000, maxBuffer: 65536, windowsHide: true,
          env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|SystemRoot|WINDIR|COMSPEC|PATHEXT|HOME|USERPROFILE|TEMP|TMP)$/i.test(key))), ELECTRON_RUN_AS_NODE: "1" },
        }, error => error ? reject(new Error("Independent module checks failed.")) : accept()));
      } else throw new Error("Unknown benchmark check.");
      passed = true;
    } catch { /* Report outcomes only, never provider errors, generated source or process output. */ }
    results.push({ kind: check.kind, path: check.path, passed });
  }
  return { passed: results.length > 0 && results.every(result => result.passed), checks: results };
}

export function summarizeBenchmark(results) {
  return { cases: results.length, passed: results.filter(row => row.passed).length,
    runCompleted: results.filter(row => row.turns?.length && row.turns.every(turn => turn.status === "completed")).length,
    wallMs: results.reduce((sum, row) => sum + row.wallMs, 0),
    reportedPromptTokens: results.reduce((sum, row) => sum + (row.usage?.reportedPromptTokens ?? 0), 0),
    reportedCompletionTokens: results.reduce((sum, row) => sum + (row.usage?.reportedCompletionTokens ?? 0), 0),
    requestsWithUnknownUsage: results.reduce((sum, row) => sum + (row.usage?.unknownRequests ?? 0), 0),
    casesWithoutUsage: results.filter(row => !row.usage).length, ...summarizeThinking(results) };
}

/** Thinking over every turn of every case. Tokens count only the turns whose provider reported them. */
function summarizeThinking(results) {
  const turns = results.flatMap(row => row.turns ?? []).map(turn => turn.thinking).filter(Boolean);
  const known = turns.filter(thinking => thinking.tokens !== null);
  return { reasoningTokens: known.length ? known.reduce((sum, thinking) => sum + thinking.tokens, 0) : null,
    turnsWithReasoningTokens: known.length, thoughtBytes: turns.reduce((sum, thinking) => sum + thinking.thoughtBytes, 0),
    outputCutoffs: turns.reduce((sum, thinking) => sum + (thinking.cutoffs ?? 0), 0) };
}
