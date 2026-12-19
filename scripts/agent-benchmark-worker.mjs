// One disposable process/profile per case, launched only by agent-benchmark.mjs.
import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { benchmarkCases } from "../tests/fixtures/agent-benchmark.mjs";
import { gradeBenchmarkTurn, turnThinking } from "./agent-benchmark-core.mjs";
import { gradeRecordedTurn, loadRecordedCases } from "./recorded-case-core.mjs";

// A recorded case (scripts/recorded-case.mjs) comes from the folder the main script was given; an authored one from the fixture.
const recorded = process.env.SPARK_BENCHMARK_CASES;
const scenario = (recorded ? loadRecordedCases(recorded) : benchmarkCases).find(item => item.id === process.argv[2]);
const profile = process.env.SPARK_CHAT_PROFILE, workspace = process.env.AGENT_WORKSPACE;
if (!scenario || !profile || !workspace || !["mock", "real"].includes(process.env.SPARK_BENCHMARK_MODE)) throw new Error("Launch through agent-benchmark.mjs.");
const resultPath = join(profile, "result.json"), started = performance.now();
let provider, database, phase = "setup", failure = "worker_error";
try {
  mkdirSync(workspace, { recursive: true });
  writeFileSync(process.env.SPARK_CHAT_CONFIG_FILE, "# Isolated benchmark; credentials remain in the environment.\n");
  const initial = recorded ? join(scenario.folder, "initial") : "";
  if (recorded && existsSync(initial)) cpSync(initial, workspace, { recursive: true });
  for (const [name, content] of Object.entries(scenario.initial ?? {})) { const path = join(workspace, name); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); }
  // A recorded run has no script of its own: without one a mock run would only show a model that does nothing.
  if (process.env.SPARK_BENCHMARK_MODE === "mock" && scenario.turns.some(turn => !Array.isArray(turn.mock))) { failure = "no_mock_plan"; throw new Error(failure); }
  let activeTurn, step = 0;
  if (process.env.SPARK_BENCHMARK_MODE === "mock") {
    const { fakeProvider, reply } = await import("../tests/helpers.mjs");
    provider = await fakeProvider((body, response) => {
      if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Benchmark" } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }));
      const action = activeTurn.mock[step++];
      reply(response, action && body.tools?.length ? { calls: [action] } : { content: activeTurn.answer ?? "Done." });
    });
    process.env.LLM_BENCH_URL = provider.url;
  }
  database = await import("../lib/storage/db.ts");
  const { beginRun } = await import("../lib/agent/runs.ts");
  const { executeRun } = await import("../lib/agent/execution.ts");
  const { saveBot, getBot } = await import("../lib/team/bots.ts");
  // A command check means what it meant in the recorded run: the app's own command host runs it.
  const { runWorkspaceCommand } = await import("../lib/tools/workspace.ts");
  saveBot({ ...getBot("spark"), handoffs: false, teammates: [], endpoint: "bench", model: process.env.LLM_MODEL,
    instructions: "Complete the user's bounded workspace task, inspect the supplied files, preserve unrelated content, and verify the result. If an input is missing, explain that and ask for it. Do not use network services or files outside this workspace.",
    tools: ["list_files", "read_file", "write_file", "edit_file", "run_command", "set_task_contract", "verify_task", "update_plan"] });
  const conversation = database.createConversation(`Benchmark ${scenario.id}`, "spark");
  const turns = [];
  phase = "execute";
  // Every turn is a new run in the case's one conversation, and nothing is cleared between turns. The app begins a new
  // task for a new message (beginTaskInChat in lib/team/taskCoordinator.ts), so a turn after the first starts here with
  // the contract and the saved verification of the turn before it, which a follow-up message in the app does not have.
  // Whether it should start as in the app is an open decision, because it changes what a report measures
  // (docs/AGENT-BENCHMARK.md, under the table of cases).
  for (const [index, turn] of scenario.turns.entries()) {
    activeTurn = turn; step = 0;
    const entry = beginRun(conversation.id, workspace, "bench", process.env.LLM_MODEL, Number(process.env.AGENT_MAX_RUN_SECONDS));
    database.addMessage(conversation.id, "user", turn.request, { runId: entry.run.id });
    const before = performance.now();
    const outcome = await executeRun(entry, () => {}, { maxRounds: Number(process.env.LLM_MAX_ROUNDS) });
    const rows = database.listMessages(conversation.id).filter(row => row.run_id === entry.run.id);
    phase = "grade";
    const grade = recorded ? await gradeRecordedTurn(turn, { workspace, initial, runCommand: command => runWorkspaceCommand(command, 120000, workspace) })
      : await gradeBenchmarkTurn(turn, workspace, outcome.answer, rows);
    let stats = {}; try { stats = JSON.parse(outcome.run.stats || "{}"); } catch { /* Missing metrics stay null. */ }
    const verification = database.getAgentState(conversation.id).verification;
    turns.push({ turn: index + 1, status: outcome.run.status, wallMs: Math.round(performance.now() - before), ...grade,
      rounds: stats.rounds ?? null, toolCalls: stats.toolCalls ?? null, promptTokens: stats.promptTokens ?? null, completionTokens: stats.completionTokens ?? null, usageEstimated: stats.estimated ?? null,
      verification: verification ? { passed: verification.passed, checks: verification.results.length } : null,
      thinking: turnThinking(stats, rows),
      toolErrors: rows.filter(row => row.role === "tool" && row.state === "error").length,
      answerBytes: Buffer.byteLength(outcome.answer), answerSha256: createHash("sha256").update(outcome.answer).digest("hex") });
    phase = "execute";
  }
  // This records all requests the app put in its task ledger, separately from chat-only run stats.
  const usageRows = database.db().prepare("SELECT quality,prompt_tokens,completion_tokens FROM task_usage").all();
  const usage = { requests: usageRows.length, reportedRequests: usageRows.filter(row => row.quality === "reported").length,
    estimatedRequests: usageRows.filter(row => row.quality === "estimated").length, unknownRequests: usageRows.filter(row => row.quality === "unknown").length,
    reportedPromptTokens: usageRows.filter(row => row.quality === "reported").reduce((sum, row) => sum + (row.prompt_tokens ?? 0), 0),
    reportedCompletionTokens: usageRows.filter(row => row.quality === "reported").reduce((sum, row) => sum + (row.completion_tokens ?? 0), 0) };
  writeFileSync(resultPath, JSON.stringify({ id: scenario.id, category: scenario.category, language: scenario.language,
    passed: turns.every(turn => turn.passed && ["completed", "needs_review"].includes(turn.status)), wallMs: Math.round(performance.now() - started), turns, usage }));
} catch {
  writeFileSync(resultPath, JSON.stringify({ id: scenario.id, passed: false, wallMs: Math.round(performance.now() - started), failure, phase, turns: [] }));
  process.exitCode = 1;
} finally {
  await provider?.close();
  database?.closeDb();
}
