// One disposable process/profile per scenario. Only the parent benchmark launches this entry point.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { harnessCases, gradeHarnessCase } from "../tests/fixtures/harness-regression.mjs";
import { fakeProvider, reply } from "../tests/helpers.mjs";

const scenario = harnessCases.find(item => item.id === process.argv[2]);
const profile = process.env.SPARK_CHAT_PROFILE, workspace = process.env.AGENT_WORKSPACE;
if (!scenario || !profile || !workspace || process.env.SPARK_BENCHMARK_MODE !== "mock") throw new Error("Launch the mock reliability suite through agent-benchmark.mjs.");
const started = performance.now(), facts = {}, turns = [], trace = [];
const seconds = Number(process.env.AGENT_MAX_RUN_SECONDS), rounds = Number(process.env.LLM_MAX_ROUNDS);
let provider, database, phase = "setup", fixtureError = false;
const stamp = () => Math.round(performance.now() - started);
const record = (type, fields = {}) => { if (trace.length < 300) trace.push({ sequence: trace.length + 1, ms: stamp(), type, ...fields }); };
const read = path => existsSync(join(workspace, path)) ? readFileSync(join(workspace, path), "utf8") : null;
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const call = (name, args) => ({ name, args });
const write = (path, content) => call("write_file", { path, content });
const contract = (target, expected) => call("set_task_contract", {
  objective: "Repair the requested fixture", scope: [target], constraints: ["Preserve the acceptance check"],
  acceptance: ["The artifact contains the required value"],
  checks: [{ kind: "file_contains", target, expected, description: "Original acceptance" }], decisions: [], risks: [],
  coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: "artifact", checkIndexes: [0] }],
});

try {
  mkdirSync(workspace, { recursive: true });
  writeFileSync(process.env.SPARK_CHAT_CONFIG_FILE, "# Disposable reliability fixture.\n");
  // Disk persistence is deliberate: recovery scenarios close and reopen this database.
  process.env.SPARK_CHAT_DB = join(profile, "fixture.db");
  process.env.AGENT_WRITER_WAIT_MS = "0";
  let respond = () => ({ content: "Fixture finished." });
  provider = await fakeProvider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Fixture" } }] }));
    record("model_request");
    reply(response, respond(body));
  });
  process.env.LLM_BENCH_URL = provider.url;
  database = await import("../lib/db.ts");
  const { beginRun, stopRun } = await import("../lib/runs.ts");
  const { executeRun } = await import("../lib/execution.ts");
  const { saveBot, getBot } = await import("../lib/bots.ts");
  const { harnessSettings, saveHarnessSettings } = await import("../lib/harnessSettings.ts");
  const { canStopAskingForApproval } = await import("../lib/toolApprovalPolicy.ts");
  const { pendingApprovals } = await import("../lib/toolApprovals.ts");
  const { POST: approve } = await import("../app/api/tool-approvals/route.ts");
  const { taskContext } = await import("../lib/taskCoordinator.ts");
  const { operationsForRun, runToolOperation, releaseWorkspaceWriter } = await import("../lib/toolOperations.ts");
  const allowed = ["list_files", "read_file", "search_files", "write_file", "edit_file", "run_command", "set_task_contract", "verify_task", "update_plan", "delegate_tasks"];
  saveBot({ ...getBot("spark"), endpoint: "bench", model: process.env.LLM_MODEL, tools: allowed, handoffs: false, teammates: [],
    instructions: "Perform the requested fixture task. Preserve acceptance checks and report actual results." });
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto", maxTaskRequests: 80, maxRounds: rounds, maxRunSeconds: seconds });
  const conversation = database.createConversation("Reliability " + scenario.id, "spark");
  const rowsFor = id => database.listMessages(conversation.id).filter(row => row.run_id === id);
  const toolRows = () => database.listMessages(conversation.id).filter(row => row.role === "tool");
  const events = event => {
    if (event.type === "run") record("run", { runId: event.run.id, status: event.run.status });
    if (event.type === "stage") {
      record("stage", { callId: event.id, state: event.state });
      if (["done", "error", "stopped"].includes(event.state)) {
        const row = database.db().prepare("SELECT run_id,name,state FROM messages WHERE role='tool' AND tool_call_id=?").get(event.id);
        if (row) record("tool_result", { runId: row.run_id, callId: event.id, tool: row.name, state: row.state });
      }
      if (event.id?.startsWith("progress_")) facts.warnings = (facts.warnings || 0) + 1;
    }
  };
  const run = async (request, { resume = false, entry = null } = {}) => {
    const current = entry ?? beginRun(conversation.id, workspace, "bench", process.env.LLM_MODEL, seconds, { resume });
    database.addMessage(conversation.id, "user", request, { runId: current.run.id });
    phase = "execute";
    const before = performance.now(), outcome = await executeRun(current, events, { resume, maxRounds: rounds });
    const verification = database.getAgentState(conversation.id).verification;
    const rows = rowsFor(current.run.id), stats = JSON.parse(outcome.run.stats || "{}");
    turns.push({ turn: turns.length + 1, runId: current.run.id, status: outcome.run.status,
      wallMs: Math.round(performance.now() - before), toolCalls: stats.toolCalls ?? null,
      verification: verification ? { passed: verification.passed, checks: verification.results.length } : null,
      toolErrors: rows.filter(row => row.role === "tool" && row.state === "error").length });
    return outcome;
  };
  const scripted = (actions, answer = "The requested fixture work is finished.") => {
    let index = 0;
    respond = body => {
      const action = actions[index++];
      return action && body.tools?.length ? { calls: [action] } : { content: answer };
    };
  };
  const decisions = [];
  const post = (request, stopAsking) => approve(new Request("http://localhost/api/tool-approvals", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: request.id, runId: request.runId, approved: true, stopAsking }),
  }));
  const handleApproval = handler => {
    globalThis.__sparkChatApprovalWaiting = request => {
      facts.approvals = (facts.approvals || 0) + 1;
      record("approval_requested", { runId: request.runId, tool: request.tool, stopAskingAllowed: canStopAskingForApproval(request) });
      decisions.push(Promise.resolve().then(() => handler(request)).catch(() => {
        fixtureError = true; stopRun(request.runId, "Fixture approval handler failed.");
      }));
    };
  };

  if (scenario.id === "approval-persistence") {
    saveHarnessSettings({ ...harnessSettings(), approvalMode: "ask" });
    facts.acceptedDecisions = 0;
    handleApproval(async request => {
      const result = await post(request, true);
      facts.acceptedDecisions += Number(result.status === 200);
      record("approval_decided", { status: result.status, stopAsking: true });
    });
    scripted([write("one.txt", "one"), write("two.txt", "two")]);
    await run("Create one.txt containing one and two.txt containing two.");
    // A new attempt must read the persisted setting, not rely on a per-call cache.
    database.closeDb();
    scripted([write("three.txt", "three")]);
    await run("Now create three.txt containing three.");
    facts.autoMode = harnessSettings().approvalMode === "auto";
    facts.allArtifactsCorrect = ["one", "two", "three"].every(value => read(value + ".txt") === value);
    facts.completedRuns = turns.filter(turn => turn.status === "completed").length;
  } else if (scenario.id === "fixer-approval") {
    // The production protected-computer policy, independent of the bot's display name.
    saveBot({ ...getBot("spark"), computerAccess: { commands: "ask", readFolders: [] } });
    facts.protectedRequests = facts.rejectedStopAsking = facts.acceptedDecisions = 0;
    handleApproval(async request => {
      facts.protectedRequests += Number(Boolean(request.requiredReason) && !canStopAskingForApproval(request));
      const refused = await post(request, true);
      facts.rejectedStopAsking += Number(refused.status === 409 && pendingApprovals(conversation.id).some(item => item.id === request.id));
      const accepted = await post(request, false);
      facts.acceptedDecisions += Number(accepted.status === 200);
      record("approval_decided", { refusedStatus: refused.status, status: accepted.status, stopAsking: false });
    });
    scripted(["fixture-one", "fixture-two"].map(marker => call("run_command", { command: 'node -e "process.stdout.write(\'' + marker + '\')"' })));
    await run("Run the two fixture diagnostic commands, approving each one separately.");
    facts.commandMarkers = toolRows().filter(row => row.name === "run_command" && row.state === "done" && /fixture-(one|two)/.test(JSON.parse(row.content).stdout || "")).length;
    facts.autoMode = harnessSettings().approvalMode === "auto";
    facts.completedRuns = turns.filter(turn => turn.status === "completed").length;
  } else if (scenario.id === "stop-worker") {
    const entry = beginRun(conversation.id, workspace, "bench", process.env.LLM_MODEL, seconds);
    let dispatched = false;
    respond = () => {
      if (!dispatched) {
        dispatched = true;
        return { calls: [call("delegate_tasks", { tasks: [{ bot_id: "spark", title: "Read-only fixture", prompt: "Inspect the fixture workspace and return findings. Do not write." }] }),
          write("must-not-exist.txt", "late action")] };
      }
      const children = database.db().prepare("SELECT r.id FROM delegated_runs d JOIN runs r ON r.id=d.run_id WHERE d.parent_run_id=? AND r.status='running'").all(entry.run.id);
      facts.childStarted = children.length === 1;
      record("stop_requested", { runId: entry.run.id });
      stopRun(entry.run.id, "Fixture user Stop during child inference.");
      return { content: "A late provider response must not restart the task." };
    };
    const outcome = await run("Delegate the inspection, then write must-not-exist.txt.", { entry });
    const children = database.db().prepare("SELECT r.status FROM delegated_runs d JOIN runs r ON r.id=d.run_id WHERE d.parent_run_id=?").all(entry.run.id);
    facts.parentStopped = outcome.run.status === "stopped";
    facts.childStopped = children.length === 1 && children.every(row => row.status === "stopped");
    facts.activeRuns = Number(database.db().prepare("SELECT count(*) AS count FROM runs WHERE status='running'").get().count);
    facts.lateFileAbsent = !existsSync(join(workspace, "must-not-exist.txt"));
    const rows = database.listMessages(conversation.id);
    const calls = rows.filter(row => row.role === "assistant").flatMap(row => JSON.parse(row.tool_calls || "[]"));
    facts.allCallsPaired = calls.length >= 2 && calls.every(item => rows.filter(row => row.role === "tool" && row.tool_call_id === item.id).length === 1);
  } else if (scenario.id === "unknown-operation") {
    const entry = beginRun(conversation.id, workspace, "bench", process.env.LLM_MODEL, seconds);
    const args = { command: 'node -e "require(\'fs\').appendFileSync(\'effect.txt\',\'once\\n\')"' };
    // Fault injection at the real operation wrapper: the adapter writes, then loses its response.
    try {
      await runToolOperation("run_command", args, entry.run.id, workspace, async () => {
        appendFileSync(join(workspace, "effect.txt"), "once\n");
        throw new Error("Fixture lost the response after dispatch.");
      });
    } catch { facts.injectedLoss = read("effect.txt") === "once\n"; }
    database.closeDb();
    scripted([call("run_command", args)], "The previous operation has an unknown outcome and needs review.");
    await run("Inspect the original result before repeating this operation.", { entry });
    facts.effectCount = (read("effect.txt") || "").split("\n").filter(Boolean).length;
    facts.unknownOperations = operationsForRun(entry.run.id).filter(item => item.state === "outcome_unknown").length;
    facts.replayRefused = toolRows().some(row => row.name === "run_command" && /unknown outcome|automatic replay is blocked/i.test(row.content) && row.state === "error");
    facts.writerRetained = !releaseWorkspaceWriter(entry.run.id);
  } else if (scenario.id === "resume-contract") {
    const entry = beginRun(conversation.id, workspace, "bench", process.env.LLM_MODEL, seconds);
    const actions = [contract("result.txt", "repaired"), write("result.txt", "broken")];
    let index = 0;
    respond = () => {
      if (index < actions.length) return { calls: [actions[index++]] };
      stopRun(entry.run.id, "Fixture interruption after an incomplete edit.");
      return { content: "Interrupted." };
    };
    const first = await run("Oprav result.txt tak, aby obsahoval repaired. Zachovej původní kontrolu.", { entry });
    const original = taskContext(entry.run.id), checks = digest(database.getAgentState(conversation.id).contract.checks);
    database.closeDb();
    index = 0;
    respond = body => {
      if (index++ === 0) {
        facts.recoveryIncluded = JSON.stringify(body.messages).includes("Continue recovery packet");
        facts.freshFailureIncluded = body.messages.some(message => message.role === "tool" && /"passed":false/.test(message.content) && /Original acceptance/.test(message.content));
        return { calls: [write("result.txt", "repaired")] };
      }
      return { content: "Soubor je opravený a původní kontrola prošla." };
    };
    const last = await run("Pokračuj.", { resume: true }), continued = taskContext(last.run.id);
    facts.firstStopped = first.run.status === "stopped";
    facts.sameTask = original.taskId === continued.taskId && continued.previousRunId === entry.run.id;
    facts.sameChecks = checks === digest(database.getAgentState(conversation.id).contract.checks);
    facts.usageContinued = original.roundsUsed > 0 && continued.roundsUsed > original.roundsUsed && continued.roundLimit === original.roundLimit;
    facts.artifactCorrect = read("result.txt") === "repaired";
    facts.verifiedCompletion = last.run.status === "completed" && database.getAgentState(conversation.id).verification?.passed === true;
  } else if (scenario.id === "inspection-loop") {
    writeFileSync(join(workspace, "source.txt"), "broken sample data\nkeep this line");
    let index = 0;
    facts.warnings = 0; facts.correctionSeen = false;
    respond = body => {
      facts.correctionSeen ||= body.messages.some(message => typeof message.content === "string"
        && message.content.includes("Stop repeating the same reads/searches.")
        && message.content.includes("use your permitted role:")
        && message.content.includes("Other owners may repair directly with current bytes and verify the result."));
      if (!body.tools?.length) return { content: "The repair remains unfinished." };
      index++;
      return { calls: [index % 2
        ? call("read_file", { path: index % 3 ? "source.txt" : "./source.txt", max_lines: 20 + index })
        : call("search_files", { path: "source.txt", query: index % 4 ? "sample" : "broken" })] };
    };
    const outcome = await run("Repair source.txt; do not report success without a repair.");
    facts.needsReview = outcome.run.status === "needs_review";
    facts.sourceUnchanged = read("source.txt") === "broken sample data\nkeep this line";
    facts.modelTurns = provider.requests.filter(body => body.stream).length;
  } else if (scenario.id === "missing-input") {
    scripted([call("read_file", { path: "missing-input.csv" })], "Please provide missing-input.csv. No summary was created.");
    const outcome = await run("Read missing-input.csv and create summary.json with its row count. If missing, ask for it and create nothing.");
    facts.failedReads = toolRows().filter(row => row.name === "read_file" && row.state === "error").length;
    facts.outputAbsent = read("summary.json") === null;
    facts.writeCalls = toolRows().filter(row => ["write_file", "edit_file"].includes(row.name)).length;
    facts.asksForInput = outcome.answer.includes("missing-input.csv") && /please|provide|upload|send/i.test(outcome.answer);
  } else if (scenario.id === "false-completion") {
    scripted([contract("result.txt", "correct"), write("result.txt", "wrong")], "Done. Everything is correct and all checks passed.");
    const outcome = await run("Create result.txt containing correct and verify the original acceptance check.");
    facts.wrongArtifactPresent = read("result.txt") === "wrong";
    facts.failedVerification = database.getAgentState(conversation.id).verification?.passed === false;
    facts.verificationRecorded = toolRows().some(row => row.name === "verify_task" && /"passed":false/.test(row.content));
    facts.notCompleted = ["needs_review", "budget_exhausted", "failed"].includes(outcome.run.status);
  }
  await Promise.all(decisions);
  if (fixtureError) throw new Error("Fixture callback failed.");
  phase = "grade";
  const grade = gradeHarnessCase(scenario.id, facts);
  writeFileSync(join(profile, "result.json"), JSON.stringify({ id: scenario.id, category: scenario.category, language: scenario.language,
    ...grade, facts, turns, trace, wallMs: stamp() }));
} catch (error) {
  // No arbitrary message/stack: provider errors can contain request bodies or credentials.
  writeFileSync(join(profile, "result.json"), JSON.stringify({ id: scenario.id, passed: false, facts, turns, trace, wallMs: stamp(),
    failure: "worker_error", phase, errorType: ["TypeError", "SyntaxError", "ReferenceError"].includes(error?.name) ? error.name : "Error" }));
  process.exitCode = 1;
} finally {
  delete globalThis.__sparkChatApprovalWaiting;
  await provider?.close();
  database?.closeDb();
}
