// One disposable process/profile per team case, launched only by agent-benchmark.mjs --suite team.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { teamCases, gradeTeamFacts } from "../tests/fixtures/team-benchmark.mjs";
import { gradeBenchmarkTurn, turnThinking } from "./agent-benchmark-core.mjs";
import { handedBack, teamRunRows } from "./team-outcomes-core.mjs";

const scenario = teamCases.find(item => item.id === process.argv[2]);
const profile = process.env.SPARK_CHAT_PROFILE, workspace = process.env.AGENT_WORKSPACE;
if (!scenario || !profile || !workspace || !["mock", "real"].includes(process.env.SPARK_BENCHMARK_MODE)) throw new Error("Launch through agent-benchmark.mjs --suite team.");
const resultPath = join(profile, "result.json"), started = performance.now();
const seconds = Number(process.env.AGENT_MAX_RUN_SECONDS), rounds = Number(process.env.LLM_MAX_ROUNDS), model = process.env.LLM_MODEL;
const TEAMMATES = ["researcher", "coder", "reviewer"];
const OWNER_TOOLS = ["list_files", "read_file", "search_files", "write_file", "edit_file", "run_command", "set_task_contract", "revise_checks", "verify_task", "update_plan",
  "delegate_tasks", "dispatch_coding_worker"];
// A role narrows this further: a consultant only reads, a specialist writes its assigned files, a coding worker implements.
// update_plan keeps a teammate's notes, and with it a delegated teammate also reads the team board (lib/team/teamBoard.ts).
const TEAMMATE_TOOLS = ["list_files", "read_file", "search_files", "write_file", "edit_file", "run_command", "verify_task", "update_plan"];
const slashes = value => String(value ?? "").replaceAll("\\", "/").replace(/^\.\//, "");
const under = (path, roots) => roots.some(root => path === root || path.startsWith(root.endsWith("/") ? root : root + "/"));
let provider, database, phase = "setup";

/** Who a request speaks for: "owner", or the bot ID of a teammate working for it (the persona line of lib/team/bots.ts). */
function speaker(body) {
  const head = (body.messages ?? []).filter(message => message.role === "system").map(message => typeof message.content === "string" ? message.content : JSON.stringify(message.content)).join("\n");
  const bot = /Active bot: [^\n]*? \(bot_id ([A-Za-z0-9_-]+)\)\./.exec(head)?.[1];
  return bot && head.includes("Complete the parent's bounded subtask") ? bot : "owner";
}

try {
  mkdirSync(workspace, { recursive: true });
  writeFileSync(process.env.SPARK_CHAT_CONFIG_FILE, "# Isolated team benchmark; credentials remain in the environment.\n");
  for (const [name, content] of Object.entries(scenario.initial)) { const path = join(workspace, name); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, content); }
  let activeTurn;
  const steps = new Map();
  if (process.env.SPARK_BENCHMARK_MODE === "mock") {
    const { fakeProvider, reply } = await import("../tests/helpers.mjs");
    provider = await fakeProvider((body, response) => {
      if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Benchmark" } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }));
      // Teammates work at the same time, so each speaker has its own place in its own script. A teammate with two
      // tasks at once has a script for each, found by what the task names (`when`).
      const who = speaker(body), scripts = who === "owner" ? { calls: activeTurn.mock, answer: activeTurn.answer } : activeTurn.workers?.[who];
      const asked = Array.isArray(scripts) ? (body.messages ?? []).filter(message => message.role === "user").map(message => String(message.content)).join("\n") : "";
      const script = Array.isArray(scripts) ? scripts.find(item => asked.includes(item.when)) : scripts;
      const place = `${who}\n${script?.when ?? ""}`, step = steps.get(place) ?? 0;
      const action = script?.calls[step];
      if (action && body.tools?.length) { steps.set(place, step + 1); return reply(response, { calls: [action].flat() }); }
      reply(response, { content: script?.answer ?? "Nothing is scripted for this speaker." });
    });
    process.env.LLM_BENCH_URL = provider.url;
  }
  // A case on a connection that serves several requests at once: the setting a user would write for it.
  if (scenario.serves) process.env.LLM_BENCH_MAX_CONCURRENT_REQUESTS = String(scenario.serves);
  database = await import("../lib/storage/db.ts");
  const { beginRun } = await import("../lib/agent/runs.ts");
  const { executeRun } = await import("../lib/agent/execution.ts");
  const { saveBot, getBot } = await import("../lib/team/bots.ts");
  const { boardSources } = await import("../lib/team/teamBoard.ts");
  const { harnessSettings, saveHarnessSettings } = await import("../lib/storage/harnessSettings.ts");
  const { pinCodingConfig, prepareCodingConfig, saveCodingOrchestrationConfig } = await import("../lib/team/codingOrchestrationState.ts");
  for (const id of TEAMMATES) saveBot({ ...getBot(id), handoffs: false, teammates: [], endpoint: "bench", model, tools: TEAMMATE_TOOLS,
    instructions: "Complete the bounded task you are given in this workspace and report exactly what you found or wrote. Do not use network services or files outside this workspace." });
  saveBot({ ...getBot("spark"), handoffs: false, teammates: TEAMMATES, endpoint: "bench", model, tools: OWNER_TOOLS,
    instructions: "Lead the user's bounded workspace task with your teammates the way the request says, check what they return, preserve unrelated content and verify the result. Do not use network services or files outside this workspace." });
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto", maxTaskRequests: 80, maxRounds: rounds, maxRunSeconds: seconds });
  if (scenario.coding) {
    // Project checks need Node and npm even when the worker itself runs under Electron.
    const nodeRuntime = process.versions.electron ? process.env.SPARK_TEST_NODE : process.execPath;
    if (!nodeRuntime) throw new Error("The native test runner must supply SPARK_TEST_NODE");
    database.setSetting("development.node", nodeRuntime);
    saveCodingOrchestrationConfig({ orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1 });
  }
  const conversation = database.createConversation(`Team benchmark ${scenario.id}`, "spark");
  const turns = [];
  phase = "execute";
  for (const [index, turn] of scenario.turns.entries()) {
    activeTurn = turn; steps.clear();
    const entry = beginRun(conversation.id, workspace, "bench", model, seconds);
    database.addMessage(conversation.id, "user", turn.request, { runId: entry.run.id });
    if (scenario.coding) pinCodingConfig(entry.run.id, prepareCodingConfig());
    const before = performance.now();
    const outcome = await executeRun(entry, () => {}, { maxRounds: rounds });
    const messages = database.listMessages(conversation.id), rows = messages.filter(row => row.run_id === entry.run.id);
    phase = "grade";
    const grade = await gradeBenchmarkTurn(turn, workspace, outcome.answer, rows);
    // How the work went, from the recorded runs: every run of the case so far, the owner's and its teammates'.
    const recorded = teamRunRows(database.db()).rows, children = recorded.filter(row => row.role !== "owner"), owners = recorded.filter(row => row.role === "owner");
    const ownerCalls = messages.filter(row => row.role === "assistant").flatMap(row => { try { return JSON.parse(row.tool_calls || "[]"); } catch { return []; } })
      .map(item => { try { return { name: item.function.name, path: slashes(JSON.parse(item.function.arguments).path) }; } catch { return { name: item?.function?.name ?? "", path: "" }; } });
    const written = new Set(children.flatMap(row => { try { return JSON.parse(database.getRun(row.runId).receipt || "{}").changes ?? []; } catch { return []; } }).map(change => slashes(change.path)));
    const delivered = database.db().prepare(`SELECT count(*) AS count FROM run_context_events WHERE kind='result' AND run_id IN (${owners.map(() => "?").join(",") || "''"})`).get(...owners.map(row => row.runId)).count;
    // What the teammates read, as the team board lists it: a source read by two of them was read once too often.
    const readBy = new Map();
    for (const row of children) for (const source of Object.values(boardSources(database.taskWorkerRows(row.runId))).flat()) readBy.set(source, (readBy.get(source) ?? 0) + 1);
    const childIds = children.map(row => row.runId);
    const boardReads = database.db().prepare(`SELECT count(DISTINCT delivery_id) AS count FROM run_context_events
      WHERE kind='retrieved' AND source_message_id IS NULL AND run_id IN (${childIds.map(() => "?").join(",") || "''"})`).get(...childIds).count;
    const facts = { workers: children.length, workersCompleted: children.filter(row => row.status === "completed").length, workerBots: new Set(children.map(row => row.botId)).size,
      consultations: children.filter(row => row.role === "consultation").length, specialists: children.filter(row => row.role === "specialist").length,
      implementations: children.filter(row => row.role === "implementation").length, workerFiles: children.reduce((sum, row) => sum + row.filesWritten, 0),
      batchesVerified: children.filter(row => row.batchVerified === true).length, resultsDelivered: Number(delivered),
      boardReads: Number(boardReads), repeatedReads: [...readBy.values()].reduce((sum, count) => sum + count - 1, 0),
      // A coding worker hands back for review as often as it completes; a consultant or a specialist is asked to complete.
      workersHandedBack: children.filter(handedBack).length,
      // The most workers one delegate_tasks call returned: how wide the owner's widest batch was.
      widestBatch: Math.max(0, ...messages.filter(row => row.role === "tool" && row.name === "delegate_tasks" && row.state === "done")
        .map(row => { try { return JSON.parse(row.content.replace(/^@@obs:[A-Za-z0-9_]+@@\n/, "")).workers.length; } catch { return 0; } })),
      // Read from the saved receipt the way the outcome report reads a profile, not from the run's own claim.
      ownerVerified: owners.at(-1)?.verified === true,
      assignedFilesByWorker: (scenario.assigned ?? []).filter(path => written.has(path)).length,
      ownerForbiddenReads: ownerCalls.filter(item => ["read_file", "search_files"].includes(item.name) && under(item.path, scenario.ownerMustNotRead ?? [])).length,
      ownerForbiddenWrites: ownerCalls.filter(item => ["write_file", "edit_file"].includes(item.name) && under(item.path, scenario.ownerMustNotWrite ?? [])).length };
    const team = gradeTeamFacts(turn.team, facts);
    let stats = {}; try { stats = JSON.parse(outcome.run.stats || "{}"); } catch { /* Missing metrics stay null. */ }
    const verification = database.getAgentState(conversation.id).verification;
    turns.push({ turn: index + 1, status: outcome.run.status, wallMs: Math.round(performance.now() - before),
      passed: grade.passed && team.passed, outcomePassed: grade.passed, teamPassed: team.passed, checks: [...grade.checks, ...team.checks], facts,
      rounds: stats.rounds ?? null, toolCalls: stats.toolCalls ?? null, promptTokens: stats.promptTokens ?? null, completionTokens: stats.completionTokens ?? null, usageEstimated: stats.estimated ?? null,
      verification: verification ? { passed: verification.passed, checks: verification.results.length } : null,
      // The owner's own thinking; a teammate's is in its own run.
      thinking: turnThinking(stats, rows),
      toolErrors: rows.filter(row => row.role === "tool" && row.state === "error").length,
      answerBytes: Buffer.byteLength(outcome.answer), answerSha256: createHash("sha256").update(outcome.answer).digest("hex") });
    phase = "execute";
  }
  const usageRows = database.db().prepare("SELECT quality,prompt_tokens,completion_tokens FROM task_usage").all();
  const usage = { requests: usageRows.length, reportedRequests: usageRows.filter(row => row.quality === "reported").length,
    estimatedRequests: usageRows.filter(row => row.quality === "estimated").length, unknownRequests: usageRows.filter(row => row.quality === "unknown").length,
    reportedPromptTokens: usageRows.filter(row => row.quality === "reported").reduce((sum, row) => sum + (row.prompt_tokens ?? 0), 0),
    reportedCompletionTokens: usageRows.filter(row => row.quality === "reported").reduce((sum, row) => sum + (row.completion_tokens ?? 0), 0) };
  // Who did what, without run IDs or any text of the work: the same rows the outcome report groups.
  const team = teamRunRows(database.db()).rows.map(row => ({ bot: row.botId, role: row.role, kind: row.kind, model: row.model, status: row.status, verified: row.verified,
    batchVerified: row.batchVerified, filesWritten: row.filesWritten, requests: row.usage.requests, inputTokens: row.usage.inputTokens, outputTokens: row.usage.outputTokens, elapsedMs: row.elapsedMs }));
  writeFileSync(resultPath, JSON.stringify({ id: scenario.id, category: scenario.category, language: scenario.language,
    passed: turns.every(turn => turn.passed && ["completed", "needs_review"].includes(turn.status)), wallMs: Math.round(performance.now() - started), turns, usage, team }));
} catch (error) {
  // No arbitrary message or stack: a provider error can carry a request body or a credential.
  writeFileSync(resultPath, JSON.stringify({ id: scenario.id, passed: false, wallMs: Math.round(performance.now() - started), failure: "worker_error", phase,
    errorType: ["TypeError", "SyntaxError", "ReferenceError", "RangeError"].includes(error?.name) ? error.name : "Error", turns: [] }));
  process.exitCode = 1;
} finally {
  await provider?.close();
  database?.closeDb();
}
