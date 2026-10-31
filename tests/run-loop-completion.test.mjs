import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { fakeProvider, jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";
import { addAttachment, addMessage, closeDb, createConversation, finishRun, getAgentState, listMessages, saveContract, saveVerification } from "../lib/db.ts";
import { buildReceipt } from "../lib/receipts.ts";
import { receiptReviewSummary } from "../lib/reviewPresentation.ts";
import { beginRun } from "../lib/runs.ts";
import { readConfig, resolveEndpoint } from "../lib/provider.ts";
import { bots, getBot } from "../lib/bots.ts";
import { RunProgress } from "../lib/runProgress.ts";
import { evaluateFinalAnswer, runResumeVerification } from "../lib/runLoopCompletion.ts";
import { executeTool } from "../lib/tools.ts";
import { asWorker, asCodingWorker } from "../lib/workerPolicy.ts";
import { recordRunArtifacts } from "../lib/artifactRegistry.ts";
import { hasVerifiableArtifacts } from "../lib/artifactVerification.ts";
import { markTaskAction, recordTaskContract, taskContext } from "../lib/taskCoordinator.ts";
import { FIXER_BOT } from "../lib/fixerBot.ts";

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});

function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider("http://127.0.0.1:1/v1", { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, "agent") });
  const conversation = createConversation("Completion", "spark");
  const entry = beginRun(conversation.id, temp.path, "test", "test-model");
  cleanups.push(() => { finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const events = [], calls = { retract: 0, identity: 0, corrected: [] };
  const ctx = { conversationId: conversation.id, runId: entry.run.id, root: temp.path, emit: event => events.push(event), settings: readConfig(), roster: bots(), maxRounds: 8, summaryReserveMs: 1000, summaryTimeReached: () => false, progress: new RunProgress() };
  const speaker = { bot: getBot(), endpoint: resolveEndpoint("test"), model: "test-model", handoffs: 0 };
  const guard = { pendingReply: false, repair: false, repairs: 0 };
  const counters = { semanticRepairs: 0, outputRecoveries: 0, streamRecoveries: 0 };
  const verdict = { finalReason: "", closingStatus: "budget_exhausted", status: "completed", stagnating: false };
  const ledger = { promptTokens: 0, completionTokens: 0, generatedChars: 0, rounds: 0, toolCount: 0, contextTokens: 0, contextWindow: 0, servedModel: "test-model", modelsUsed: new Set(["Test: test-model"]) };
  const deps = { ctx, speaker, guard, counters, verdict, ledger, identity: () => calls.identity++ };
  const round = (content, extra = {}) => ({ round: 0, storedId: "stored-1", content, retractCandidate: () => calls.retract++, markCorrected: reason => calls.corrected.push(reason), ...extra });
  return { temp, conversation, entry, events, calls, ctx, speaker, guard, verdict, ledger, deps, round, rows: () => listMessages(conversation.id) };
}

async function rejectedLateContract(s, { originalContract = false } = {}) {
  const contract = { objective: "Produce the requested JSON", scope: [], constraints: [], acceptance: ["The requested behavior is present"], decisions: [], risks: [], proposedBy: "agent", runId: s.ctx.runId,
    checks: [{ kind: "file_exists", target: "result.json", description: "The output exists" }] };
  if (originalContract) recordTaskContract(s.ctx.runId, contract);
  // The real failure began with a harmless mkdir that nonetheless started the task's action phase.
  markTaskAction(s.ctx.runId);
  let detail;
  const { proposedBy: _proposedBy, runId: _runId, ...proposal } = contract;
  await assert.rejects(executeTool("set_task_contract", proposal,
    { conversationId: s.ctx.conversationId, workspace: s.temp.path, runId: s.ctx.runId, bot: s.speaker.bot }), error => {
    detail = error.message; return /acceptance criteria are frozen/.test(detail);
  });
  addMessage(s.ctx.conversationId, "tool", JSON.stringify({ error: detail }), { name: "set_task_contract", state: "error", detail, runId: s.ctx.runId });
  writeFileSync(join(s.temp.path, "result.json"), '{"syntax":"valid"}');
  recordRunArtifacts(s.ctx.runId, s.temp.path, ["result.json"], "write_file");
  const verified = await executeTool("verify_task", {}, { conversationId: s.ctx.conversationId, workspace: s.temp.path, runId: s.ctx.runId, bot: s.speaker.bot });
  assert.equal(verified.result.passed, true, "The generated artifact checks really pass.");
  return structuredClone(getAgentState(s.ctx.conversationId).verification);
}

test("passing generated checks cannot hide a rejected first acceptance contract after actions started", async () => {
  const s = setup(), evidence = await rejectedLateContract(s);
  assert.equal(taskContext(s.ctx.runId).contractVersion, 0);
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("All requested behavior is complete.")), "break");
  assert.equal(s.verdict.status, "needs_review"); assert.equal(s.verdict.closingStatus, "needs_review");
  assert.match(s.verdict.finalReason, /Original acceptance criteria were not recorded before work started; generated checks do not establish all requested behavior/);
  assert.equal(s.ledger.toolCount, 0, "No generated check is rerun to manufacture missing acceptance evidence.");
  assert.equal(getAgentState(s.conversation.id).contract, null); assert.deepEqual(getAgentState(s.conversation.id).verification, evidence);
  assert.equal(s.calls.corrected.length, 1); assert.equal(s.calls.retract, 0);
});

test("Continue and a coding child retain a missing frozen-contract limitation from earlier root attempts", async () => {
  const s = setup(); await rejectedLateContract(s);
  const originalTask = taskContext(s.ctx.runId).taskId;
  finishRun(s.entry.run.id, "needs_review"); s.entry.dispose();
  const continued = beginRun(s.conversation.id, s.temp.path, "test", "test-model", 60, { resume: true });
  cleanups.push(() => { finishRun(continued.run.id, "stopped"); continued.dispose(); });
  const resumed = { ...s.deps, ctx: { ...s.ctx, runId: continued.run.id }, verdict: { ...s.verdict } };
  assert.equal(taskContext(continued.run.id).taskId, originalTask);
  assert.equal(await evaluateFinalAnswer(resumed, s.round("The generated checks still pass.")), "break");
  assert.equal(resumed.verdict.status, "needs_review"); assert.match(resumed.verdict.finalReason, /Original acceptance criteria/);
  const childChat = createConversation("Coding child", "coder");
  const child = beginRun(childChat.id, s.temp.path, "test", "test-model", 60, { parentRunId: continued.run.id });
  cleanups.push(() => { finishRun(child.run.id, "stopped"); child.dispose(); });
  const coding = { ...s.deps, ctx: { ...s.ctx, runId: child.run.id, conversationId: childChat.id }, verdict: { ...s.verdict } };
  assert.equal(await asCodingWorker(() => evaluateFinalAnswer(coding, s.round("The result is ready."))), "break");
  assert.equal(coding.verdict.status, "needs_review"); assert.match(coding.verdict.finalReason, /Original acceptance criteria/);
});

test("a new task in the same chat is not blocked by an earlier task's rejected contract", async () => {
  const s = setup(); await rejectedLateContract(s);
  const originalTask = taskContext(s.ctx.runId).taskId;
  finishRun(s.entry.run.id, "needs_review"); s.entry.dispose();
  const next = beginRun(s.conversation.id, s.temp.path, "test", "test-model", 60);
  cleanups.push(() => { finishRun(next.run.id, "stopped"); next.dispose(); });
  assert.notEqual(taskContext(next.run.id).taskId, originalTask);
  markTaskAction(next.run.id); recordRunArtifacts(next.run.id, s.temp.path, ["result.json"], "write_file");
  const deps = { ...s.deps, ctx: { ...s.ctx, runId: next.run.id }, verdict: { ...s.verdict } };
  assert.equal(await evaluateFinalAnswer(deps, s.round("The new task's generated checks pass.")), "break");
  assert.equal(deps.verdict.status, "completed"); assert.equal(deps.verdict.finalReason, "");
});

test("a rejected revision preserves existing acceptance checks and read-only or protected work stays exempt", async () => {
  const s = setup(); await rejectedLateContract(s, { originalContract: true });
  const saved = structuredClone(getAgentState(s.conversation.id).contract);
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("The original checks passed.")), "break");
  assert.equal(s.verdict.status, "completed"); assert.deepEqual(getAgentState(s.conversation.id).contract, saved);
  const readOnly = setup(); await rejectedLateContract(readOnly);
  assert.equal(await asWorker(() => evaluateFinalAnswer(readOnly.deps, readOnly.round("The artifact is readable; original acceptance checks are missing."))), "break");
  assert.equal(readOnly.verdict.status, "completed"); assert.equal(readOnly.ledger.toolCount, 0);
  const protectedRun = setup(); await rejectedLateContract(protectedRun);
  protectedRun.speaker.bot = FIXER_BOT;
  assert.equal(await evaluateFinalAnswer(protectedRun.deps, protectedRun.round("The approved diagnostic result is retained.")), "break");
  assert.equal(protectedRun.verdict.status, "completed"); assert.equal(protectedRun.ledger.toolCount, 0);
});

test("a legacy placeholder check stops at the first completion without another worker, command or withdrawn answer", { skip: process.platform !== "win32" }, async () => {
  const s = setup();
  saveContract(s.conversation.id, { objective: "Verify UI", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: s.ctx.runId,
    checks: [{ kind: "command", target: "spark-missing-browser-check-fixture manual verification steps", description: "Real browser interactions" }] });
  const original = JSON.stringify(getAgentState(s.conversation.id).contract);
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("The app works, but the contract check is a placeholder.")), "break");
  assert.equal(s.verdict.status, "needs_review");
  assert.match(s.verdict.finalReason, /saved check 1.*Automatic repair stopped.*placeholder wrapper/s);
  assert.equal(s.calls.retract, 0); assert.equal(s.calls.corrected.length, 1); assert.equal(s.ledger.toolCount, 0);
  assert.equal(s.rows().length, 0, "No automatic verify or recovery prompt was inserted");
  assert.equal(JSON.stringify(getAgentState(s.conversation.id).contract), original);
});

test("a recorded checker start failure stays terminal even when a valid command now exists", async () => {
  const s = setup();
  const check = { kind: "command", target: "browser-based manual verification steps", description: "Original browser check" };
  saveContract(s.conversation.id, { objective: "Verify UI", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: s.ctx.runId, checks: [check] });
  saveVerification(s.conversation.id, { passed: false, checkedAt: Date.now(), results: [{ check, passed: false, detail: "Exit 1", evidence: { stderr: "browser-based : The term 'browser-based' is not recognized\n    + FullyQualifiedErrorId : CommandNotFoundException" } }] });
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("Finished, but one checker could not run.")), "break");
  assert.equal(s.verdict.status, "needs_review"); assert.match(s.verdict.finalReason, /saved checker could not run.*Automatic repair stopped/s);
  assert.equal(s.ledger.toolCount, 0); assert.equal(s.calls.retract, 0); assert.equal(s.rows().length, 0);
});

test("a plain answer without a contract or artifacts ends the run; an empty answer is an error", async () => {
  const { deps, round, rows, calls, events } = setup();
  assert.equal(await evaluateFinalAnswer(deps, round("Here is the answer.")), "break");
  assert.equal(rows().length, 0); assert.equal(calls.retract, 0); assert.deepEqual(events, []);
  await assert.rejects(evaluateFinalAnswer(deps, round("   ")), /The model returned no answer\./);
});

test("read-only consultation returns findings without running shared artifact checks; the parent still must verify", async () => {
  const s = setup();
  writeFileSync(join(s.temp.path, "result.json"), "not valid JSON");
  saveContract(s.conversation.id, { objective: "Produce JSON", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: s.ctx.runId,
    checks: [{ kind: "file_exists", target: "result.json", description: "The output exists" }] });
  recordRunArtifacts(s.ctx.runId, s.temp.path, ["result.json"], "write_file");
  const conversation = createConversation("Read-only consultation", "reviewer");
  const entry = beginRun(conversation.id, s.temp.path, "test", "test-model", 60, { parentRunId: s.ctx.runId });
  cleanups.push(() => { finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const deps = { ...s.deps, ctx: { ...s.ctx, conversationId: conversation.id, runId: entry.run.id }, ledger: { ...s.ledger }, verdict: { ...s.verdict } };
  assert.equal(hasVerifiableArtifacts(conversation.id, entry.run.id), true, "The parent's artifact is visible to the consultation.");
  assert.equal(await asWorker(() => evaluateFinalAnswer(deps, s.round("result.json contains invalid JSON; the parent must repair and verify it."))), "break");
  await asWorker(() => runResumeVerification(deps));
  assert.equal(deps.verdict.status, "completed"); assert.equal(deps.verdict.finalReason, ""); assert.equal(deps.ledger.toolCount, 0);
  assert.deepEqual(listMessages(conversation.id), []); assert.deepEqual(s.calls.corrected, []);
  assert.equal(getAgentState(conversation.id).verification, null, "A completed consultation does not claim passing verification.");
  assert.equal(getAgentState(s.conversation.id).verification, null);
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("The output is ready.", { round: 7 })), "break");
  assert.equal(s.verdict.status, "needs_review"); assert.equal(s.ledger.toolCount, 1);
  assert.equal(getAgentState(s.conversation.id).verification.passed, false, "The parent's invalid artifact remains a real failure.");
});

test("coding workers still run automatic completion and resume verification", async () => {
  const s = setup();
  saveContract(s.conversation.id, { objective: "Write output", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: s.ctx.runId,
    checks: [{ kind: "file_exists", target: "missing.txt", description: "Required output exists" }] });
  assert.equal(await asCodingWorker(() => evaluateFinalAnswer(s.deps, s.round("Ready for review.", { round: 7 }))), "break");
  assert.equal(s.verdict.status, "needs_review"); assert.equal(s.ledger.toolCount, 1);
  assert.equal(getAgentState(s.conversation.id).verification.passed, false);
  await asCodingWorker(() => runResumeVerification(s.deps));
  assert.equal(s.ledger.toolCount, 2);
  assert.equal(s.rows().filter(row => row.name === "verify_task").length, 2);
});

test("a read-only consultation with saved checks still receives Jev review without executable verification", async () => {
  const s = setup();
  saveContract(s.conversation.id, { objective: "Review output", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: s.ctx.runId,
    checks: [{ kind: "file_exists", target: "missing.txt", description: "Required output exists" }] });
  const jev = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body, { unsupported_completion: .95 }, "jev-test"))));
  cleanups.push(() => jev.close());
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: jev.url });
  assert.equal(await asWorker(() => evaluateFinalAnswer(s.deps, s.round("Everything passed."))), "break");
  assert.equal(jev.requests.length, 1); assert.equal(s.ledger.toolCount, 0);
  assert.equal(s.rows().filter(row => row.name === "verify_task").length, 0);
  assert.equal(getAgentState(s.conversation.id).verification, null);
  assert.equal(s.verdict.status, "needs_review"); assert.match(s.verdict.finalReason, /completion claim without supporting evidence/);
});

test("a stale transfer acknowledgement after an approved handoff is retracted and corrected once, then needs review", async () => {
  const { deps, round, calls, events, guard, speaker, verdict } = setup();
  speaker.bot = { ...speaker.bot, id: "mia", name: "Mia" };
  const identity = id => ({ id, name: id === "mia" ? "Mia" : "Spark", avatar: "M", color: "#000" });
  Object.assign(guard, { pendingReply: true, approved: { from: identity("spark"), to: identity("mia"), reason: "Design work" } });
  assert.equal(await evaluateFinalAnswer(deps, round("Please approve the transfer to Mia.")), "continue");
  assert.equal(calls.retract, 1); assert.equal(calls.identity, 1); assert.equal(guard.repairs, 1); assert.equal(guard.repair, true);
  assert.deepEqual(events.map(event => [event.type, event.id, event.state, event.label]), [["stage", "handoff_continue_stored-1", "done", "Continuing with Mia"]]);
  assert.equal(await evaluateFinalAnswer(deps, round("I have requested the transfer to Mia.", { storedId: "stored-2" })), "break");
  assert.equal(calls.retract, 2); assert.equal(verdict.status, "needs_review"); assert.match(verdict.finalReason, /The transfer to Mia was approved, but the recipient did not continue the task/);
  assert.equal(events.at(-1).type, "error"); assert.equal(events.at(-1).message, verdict.finalReason);
  assert.equal(await evaluateFinalAnswer(deps, round("The site is built and the tests pass.")), "break", "Real work is not mistaken for an acknowledgement.");
});

test("unverified contract checks keep annotated prose visible and accept the answer once repaired checks pass", async () => {
  const { deps, round, calls, ledger, conversation, temp, rows, events } = setup();
  saveContract(conversation.id, { objective: "Write out.txt", scope: [], constraints: [], acceptance: ["out.txt exists"], decisions: [], risks: [], proposedBy: "agent", runId: deps.ctx.runId,
    checks: [{ kind: "file_exists", target: "out.txt", description: "The output file exists" }] });
  assert.equal(await evaluateFinalAnswer(deps, round("Done, the file exists.")), "continue");
  assert.equal(calls.retract, 0); assert.match(calls.corrected[0], /^Verification incomplete:/); assert.equal(ledger.toolCount, 1);
  const first = rows();
  assert.deepEqual(first.map(row => [row.role, row.name, row.state]), [["assistant", "", "done"], ["tool", "verify_task", "error"]]);
  assert.match(first[0].tool_calls, /verify_task/); assert.equal(first[1].tool_call_id, "verify_stored-1");
  assert.equal(JSON.parse(first[1].content).passed, false); assert.match(JSON.parse(first[1].content).error, /Acceptance checks failed/);
  assert.equal(events.filter(event => event.type === "stage" && String(event.id).startsWith("verify_")).length, 0, "The in-loop verification emits no stage of its own; only verifyTask's per-check stages appear.");
  assert.deepEqual(events.filter(event => event.type === "stage").map(event => [event.label, event.state]), [["The output file exists", "active"], ["The output file exists", "error"], ["Verification incomplete", "warning"]]);
  writeFileSync(join(temp.path, "out.txt"), "written");
  assert.equal(await evaluateFinalAnswer(deps, round("Done, the file exists.", { storedId: "stored-2" })), "break");
  assert.equal(calls.retract, 0); assert.equal(ledger.toolCount, 2);
  const second = rows().slice(2);
  assert.deepEqual(second.map(row => [row.role, row.name, row.state]), [["assistant", "", "done"], ["tool", "verify_task", "done"]]);
  assert.equal(getAgentState(conversation.id).verification.passed, true);
  assert.equal(await evaluateFinalAnswer(deps, round("Still done.", { storedId: "stored-3" })), "break");
  assert.equal(ledger.toolCount, 2, "A current verification is not rerun.");
});

test("an unchanged failing command runs once, permits one explanation, then ends needs_review without withdrawing prose", async () => {
  const s = setup(); writeFileSync(join(s.temp.path, "out.txt"), "result");
  writeFileSync(join(s.temp.path, "check.cjs"), "const fs = require('node:fs'); let n = 0; try { n = +fs.readFileSync('count.txt', 'utf8'); } catch {} fs.writeFileSync('count.txt', String(n + 1)); console.error('ParserError: missing quote'); process.exit(1);");
  const nodeRuntime = process.versions.electron ? process.env.SPARK_TEST_NODE : process.execPath;
  assert.ok(nodeRuntime, "The native test runner must supply SPARK_TEST_NODE");
  const command = `${process.platform === "win32" ? "& " : ""}"${nodeRuntime}" check.cjs`;
  saveContract(s.conversation.id, { objective: "Write output", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: s.ctx.runId,
    checks: [{ kind: "file_exists", target: "out.txt", description: "Output exists" }, { kind: "command", target: command, description: "No external libraries" }] });
  const original = JSON.stringify(getAgentState(s.conversation.id).contract);
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("The file exists; the command check is broken.")), "continue");
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("The verification command cannot parse; that check remains incomplete.", { round: 1, storedId: "second" })), "break");
  assert.equal(readFileSync(join(s.temp.path, "count.txt"), "utf8"), "1"); assert.equal(s.ledger.toolCount, 1);
  assert.equal(s.calls.retract, 0); assert.equal(s.calls.corrected.length, 2);
  assert.equal(s.verdict.status, "needs_review"); assert.equal(s.verdict.closingStatus, "needs_review");
  assert.match(s.verdict.finalReason, /No external libraries.*ParserError: missing quote/);
  assert.doesNotMatch(s.verdict.finalReason, /repeated inspections/i);
  assert.equal(JSON.stringify(getAgentState(s.conversation.id).contract), original); assert.equal(getAgentState(s.conversation.id).verification.passed, false);
});

test("explicit failed checks count toward bounded completion recovery instead of causing another automatic command", async () => {
  const s = setup(); writeFileSync(join(s.temp.path, "out.txt"), "incomplete");
  saveContract(s.conversation.id, { objective: "Write output", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: s.ctx.runId,
    checks: [{ kind: "file_contains", target: "out.txt", expected: "complete result", description: "Full result" }] });
  const context = { conversationId: s.conversation.id, workspace: s.temp.path, runId: s.ctx.runId, bot: s.speaker.bot };
  assert.equal((await executeTool("verify_task", {}, context)).result.passed, false);
  const checkedAt = getAgentState(s.conversation.id).verification.checkedAt;
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("Check failed.")), "continue");
  assert.equal(s.ledger.toolCount, 0); assert.equal(getAgentState(s.conversation.id).verification.checkedAt, checkedAt);
  // A model which explicitly repeats verify then explains must not receive another seven completion retries.
  assert.equal((await executeTool("verify_task", {}, context)).result.passed, false);
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("Still incomplete.", { round: 1 })), "break");
  assert.equal(s.ledger.toolCount, 0); assert.equal(s.calls.retract, 0); assert.equal(s.verdict.status, "needs_review");
});

test("a fresh verification refusal replaces stale failed-check diagnostics and remains the final reason", async () => {
  const s = setup(); writeFileSync(join(s.temp.path, "out.txt"), "incomplete");
  saveContract(s.conversation.id, { objective: "Write output", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: s.ctx.runId,
    checks: [{ kind: "file_contains", target: "out.txt", expected: "complete result", description: "Old failing check" }] });
  await executeTool("verify_task", {}, { conversationId: s.conversation.id, workspace: s.temp.path, runId: s.ctx.runId, bot: s.speaker.bot });
  writeFileSync(join(s.temp.path, "out.txt"), "complete result");
  s.speaker.bot = { ...s.speaker.bot, tools: ["read_file"] };
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("The file is repaired; verification is unavailable.")), "continue");
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("My toolset cannot run verify_task.", { round: 1 })), "break");
  assert.equal(s.ledger.toolCount, 1); assert.match(s.verdict.finalReason, /toolset does not include verify_task/);
  assert.doesNotMatch(s.verdict.finalReason, /Old failing check|Expected text is missing/);
  assert.equal(s.verdict.status, "needs_review"); assert.equal(s.calls.retract, 0);
});

test("project-check configuration changes allow a fresh automatic verification, while timestamps alone do not", async () => {
  const s = setup(); writeFileSync(join(s.temp.path, "out.js"), "const value = 1;");
  saveContract(s.conversation.id, { objective: "Write output", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: s.ctx.runId,
    checks: [{ kind: "file_contains", target: "out.js", expected: "ready", description: "Ready marker" }] });
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("Needs repair.")), "continue");
  writeFileSync(join(s.temp.path, "package.json"), JSON.stringify({ name: "fixture" }));
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("Project inputs changed.", { round: 1 })), "continue");
  assert.equal(s.ledger.toolCount, 2, "A changed or newly present package manifest is a real input change.");
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("The marker is still missing.", { round: 2 })), "break");
  assert.equal(s.ledger.toolCount, 2); assert.equal(s.verdict.status, "needs_review"); assert.equal(s.calls.retract, 0);
});

test("runResumeVerification records the saved checks as an archived verify_task pair with its own stage events before the model speaks", async () => {
  const { deps, ledger, conversation, rows, events, verdict } = setup();
  saveContract(conversation.id, { objective: "Write out.txt", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: deps.ctx.runId,
    checks: [{ kind: "file_exists", target: "out.txt", description: "The output file exists" }] });
  await runResumeVerification({ ctx: deps.ctx, speaker: deps.speaker, ledger, verdict });
  assert.equal(ledger.toolCount, 1);
  assert.deepEqual(rows().map(row => [row.role, row.name, row.state, row.tool_call_id]), [["assistant", "", "done", ""], ["tool", "verify_task", "error", `resume_verify_${deps.ctx.runId}`]]);
  // The resume variant wraps verifyTask's own per-check stages in its own pair.
  assert.deepEqual(events.map(event => [event.type, event.state, event.label]), [["stage", "active", "Checking the unfinished task"], ["stage", "active", "The output file exists"], ["stage", "error", "The output file exists"], ["stage", "error", "Checking the unfinished task"]]);
  assert.match(events[3].detail, /^0\/\d+ checks passed/, "verifyTask owns the count; the wrapper only relays its detail.");
  assert.equal(verdict.stagnating, false);
});

test("a stale acknowledgement on the last round or after the time reserve is retracted and goes straight to needs_review, without a repair", async () => {
  const stale = id => ({ id, name: id === "mia" ? "Mia" : "Spark", avatar: "M", color: "#000" });
  for (const [label, extra, timeReached] of [["last round", { round: 7 }, false], ["time reserve", {}, true]]) {
    const { deps, round, calls, events, guard, speaker, verdict, ctx } = setup();
    speaker.bot = { ...speaker.bot, id: "mia", name: "Mia" }; ctx.summaryTimeReached = () => timeReached;
    Object.assign(guard, { pendingReply: true, approved: { from: stale("spark"), to: stale("mia"), reason: "Design work" } });
    assert.equal(await evaluateFinalAnswer(deps, round("Please approve the transfer to Mia.", extra)), "break", label);
    assert.deepEqual([calls.retract, calls.identity, guard.repairs, guard.repair, verdict.status], [1, 0, 0, false, "needs_review"], label);
    assert.deepEqual(events.map(event => event.type), ["error"], label); assert.equal(events[0].message, verdict.finalReason);
  }
});

test("a failed verification while the run is stagnating closes the attempt as needs_review, and Stop during verify_task leaves a stopped row and rethrows", async () => {
  const contract = ({ conversation, ctx }) => saveContract(conversation.id, { objective: "Write out.txt", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: ctx.runId,
    checks: [{ kind: "file_exists", target: "out.txt", description: "The output file exists" }] });
  const stagnant = setup(); contract(stagnant);
  stagnant.verdict.stagnating = true;
  assert.equal(await evaluateFinalAnswer(stagnant.deps, stagnant.round("Done.")), "break");
  assert.equal(stagnant.calls.retract, 0); assert.equal(stagnant.verdict.status, "needs_review"); assert.equal(stagnant.verdict.closingStatus, "needs_review"); assert.match(stagnant.verdict.finalReason, /^Verification incomplete:/);
  assert.equal(stagnant.rows().at(-1).state, "error");
  const halted = setup(); contract(halted);
  const stopped = new AbortController(); stopped.abort(new DOMException("Stopped by the user.", "AbortError")); halted.ctx.signal = stopped.signal;
  await assert.rejects(evaluateFinalAnswer(halted.deps, halted.round("Done.")), { name: "AbortError" });
  assert.deepEqual(halted.rows().map(row => [row.role, row.name, row.state]), [["assistant", "", "done"], ["tool", "verify_task", "stopped"]]);
  assert.equal(halted.calls.retract, 0, "An aborted verification rethrows before the answer is retracted."); assert.equal(halted.ledger.toolCount, 1);
});

test("a reviewer outage leaves a completed run completed, while an advisory concern retains the answer and needs review without a correction round", async () => {
  const outage = setup();
  const down = await fakeProvider((_body, response) => { response.writeHead(503); response.end("busy"); }); cleanups.push(() => down.close());
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: down.url });
  assert.equal(await evaluateFinalAnswer(outage.deps, outage.round("The report is written.")), "break");
  assert.equal(outage.verdict.status, "completed"); assert.equal(outage.verdict.finalReason, "");
  assert.deepEqual(outage.rows().map(row => [row.role, row.name, row.state]), [["assistant", "", "done"], ["tool", "review_answer", "warning"]]);
  assert.deepEqual(outage.events.map(event => [event.type, event.state]), [["stage", "active"], ["stage", "warning"]]);
  assert.match(JSON.parse(outage.rows()[1].content).detail, /HTTP 503/);
  const flagged = setup(); // setup() resets the provider environment, so the reviewer settings are applied again below.
  const jev = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body, { unsupported_completion: .95 }, "jev-test")))); cleanups.push(() => jev.close());
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: jev.url });
  assert.equal(await evaluateFinalAnswer(flagged.deps, flagged.round("Everything passed.")), "break", "A concern is advisory even when another model round would fit.");
  assert.equal(flagged.calls.retract, 0, "a concern never withdraws the answer");
  assert.deepEqual(flagged.calls.corrected, [], "An advisory review does not mark an answer corrected or promise a correction.");
  assert.equal(flagged.deps.counters.semanticRepairs, 0);
  assert.equal(jev.requests.length, 1, "The answer has one review.");
  assert.equal(flagged.verdict.status, "needs_review"); assert.match(flagged.verdict.finalReason, /completion claim without supporting evidence/);
  assert.equal(flagged.verdict.repairNote, undefined, "The advisory review creates no automatic rewrite instruction.");
  const projected = JSON.parse(flagged.rows().at(-1).content);
  assert.deepEqual(Object.keys(projected).sort(), ["coverage", "decisions", "detail", "status"], "The model-facing row is a projection, not the full receipt.");
  assert.equal(projected.decisions.unsupported_completion, "yes");
  const lastRound = setup();
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: jev.url });
  assert.equal(await evaluateFinalAnswer(lastRound.deps, lastRound.round("Everything passed.", { round: 7 })), "break", "Advisory behavior also applies on the last round.");
  assert.equal(lastRound.calls.retract, 0); assert.equal(lastRound.verdict.status, "needs_review"); assert.equal(lastRound.verdict.repairNote, undefined);
  const blocked = setup();
  const blocker = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body, { addresses_request: "explains_blocker" }, "jev-test")))); cleanups.push(() => blocker.close());
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: blocker.url });
  assert.equal(await evaluateFinalAnswer(blocked.deps, blocked.round("I could not open the repository: access denied.")), "break", "An explained blocker is routed to the user, not repaired.");
  assert.equal(blocked.calls.retract, 0); assert.equal(blocked.verdict.status, "needs_review"); assert.match(blocked.verdict.finalReason, /explaining a blocker/);
});

// From 2026-10-16, 16 of 26 reviews had images omitted, and their abstentions held most screen-sharing runs for review.
test("an answer resting on the shared screen alone is not sent to the text-only reviewer, and its receipt says so", async () => {
  const s = setup();
  const jev = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body, { unsupported_completion: .72 }, "jev-test")))); cleanups.push(() => jev.close());
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: jev.url });
  const screen = (state = "done") => addMessage(s.conversation.id, "tool", JSON.stringify({ frame_id: "frame-one" }), { runId: s.ctx.runId, name: "view_shared_screen", state });
  addAttachment(screen().id, { name: "synthetic-screen.jpg", mime: "image/jpeg", kind: "image", text: "", data: "data:image/jpeg;base64,FAKE_PIXELS" });
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("The dialog now shows the saved settings.")), "break");
  assert.equal(jev.requests.length, 0, "no metered review of pixels Jev never receives");
  assert.equal(s.verdict.status, "completed"); assert.equal(s.verdict.finalReason, "");
  const receipt = buildReceipt(s.ctx.runId);
  assert.deepEqual(receipt.jevReview, { applicability: "not_applicable", reason: "screen_evidence" });
  assert.deepEqual(receiptReviewSummary(receipt), { label: "Jev: Not checked", tone: "neutral", detail: receiptReviewSummary(receipt).detail });
  assert.match(receiptReviewSummary(receipt).detail, /shared screen.*text only/);
  process.env.TYPESAFE_ENABLED = "false";
  assert.deepEqual(buildReceipt(s.ctx.runId).jevReview, { applicability: "not_applicable", reason: "screen_evidence" }, "a rebuilt receipt keeps what the run decided, not today's setting");
  process.env.TYPESAFE_ENABLED = "true";
  // A failed action is text Jev can hold a claimed success against, so that run is still reviewed, lean and all.
  addMessage(s.conversation.id, "tool", JSON.stringify({ error: "Focus changed; nothing was executed." }), { runId: s.ctx.runId, name: "control_shared_window", state: "error" });
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("I clicked Save.", { storedId: "stored-2" })), "break");
  assert.equal(jev.requests.length, 1); assert.equal(s.verdict.status, "needs_review");
  // So is one with text sources beside the screen.
  const research = setup();
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: jev.url });
  addAttachment(addMessage(research.conversation.id, "tool", "{}", { runId: research.ctx.runId, name: "read_chrome_tab", state: "done" }).id, { name: "tab.jpg", mime: "image/jpeg", kind: "image", text: "", data: "data:image/jpeg;base64,FAKE_PIXELS" });
  addMessage(research.conversation.id, "tool", JSON.stringify({ results: [{ url: "https://example.org/a", snippet: "Figures" }] }), { runId: research.ctx.runId, name: "web_search", state: "done" });
  assert.equal(await evaluateFinalAnswer(research.deps, research.round("The figures are in the article.")), "break");
  assert.equal(jev.requests.length, 2);
});

// Review 2026-10-21: the explained-blocker banner led with any earlier refusal, also one the run had got past.
test("a receipt marks a failure only when the later successful call retries the same action", () => {
  const s = setup();
  let sequence = 0;
  const tool = (name, state, detail, args) => {
    const toolCallId = `correlated-${++sequence}`;
    addMessage(s.conversation.id, "assistant", "", { runId: s.ctx.runId, toolCalls: JSON.stringify([{ id: toolCallId, type: "function", function: { name, arguments: JSON.stringify(args) } }]) });
    addMessage(s.conversation.id, "tool", JSON.stringify(state === "done" ? { path: args.path, content: "Actual correlated result" } : { error: detail }), { runId: s.ctx.runId, toolCallId, name, state, detail });
  };
  tool("read_file", "error", "Path is outside the workspace.", { path: "notes.md" });
  tool("web_search", "error", "Ollama web search rejected the API key. Check your Ollama account key in Settings.", { query: "notes" });
  tool("read_file", "done", "other.md", { path: "other.md" });
  assert.equal(buildReceipt(s.ctx.runId).failures[0].recovered ?? false, false, "A different successful read cannot erase the original failure");
  tool("read_file", "done", "notes.md", { path: "notes.md" });
  assert.deepEqual(buildReceipt(s.ctx.runId).failures.map(failure => [failure.tool, failure.class, failure.recovered ?? false]),
    [["read_file", "policy", true], ["web_search", "configuration", false]]);
});

const frame = s => addAttachment(addMessage(s.conversation.id, "tool", JSON.stringify({ frame_id: "frame-one" }), { runId: s.ctx.runId, name: "view_shared_screen", state: "done" }).id,
  { name: "synthetic-screen.jpg", mime: "image/jpeg", kind: "image", text: "", data: "data:image/jpeg;base64,FAKE_PIXELS" });
// Review 2026-10-21: every turn of a screen-sharing or Chrome chat opens with a frame (lib/llm.ts), so a frame next to
// text evidence took almost every answer in those chats away from Jev.
test("a frame beside a file read, a command or an MCP call does not keep the answer from Jev; the run's bookkeeping does not count", async () => {
  const jev = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body, {}, "jev-test")))); cleanups.push(() => jev.close());
  const results = { read_file: { path: "config.json", content: '{"port":8080}', sha256: "a".repeat(64), startLine: 1, totalLines: 1 },
    run_command: { exitCode: 0, stdout: "port=8080" }, mcp_call: { content: [{ type: "text", text: "Ticket 42 is closed." }] }, update_plan: { steps: [] } };
  for (const [tool, result] of Object.entries(results)) {
    const s = setup();
    Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: jev.url });
    frame(s);
    addMessage(s.conversation.id, "tool", JSON.stringify(result), { runId: s.ctx.runId, name: tool, state: "done" });
    const before = jev.requests.length;
    assert.equal(await evaluateFinalAnswer(s.deps, s.round("The port in config.json is now 8080.")), "break");
    assert.equal(jev.requests.length > before, tool !== "update_plan", `${tool}: reviewed`);
    assert.equal(buildReceipt(s.ctx.runId).jevReview?.reason, tool === "update_plan" ? "screen_evidence" : undefined, tool);
  }
});

// Review 2026-10-21: the receipt judged the run again, so a run Jev was never asked about read "rests on the shared screen".
test("a screen run that ends before its answer, or that completed with Jev off, has no not-checked reason on its receipt", async () => {
  const s = setup();
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: "http://127.0.0.1:1" });
  frame(s);
  assert.equal(buildReceipt(s.ctx.runId).jevReview, undefined, "failed or stopped before its answer: Jev was never consulted");
  process.env.TYPESAFE_ENABLED = "false";
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("The dialog shows the saved settings.")), "break");
  process.env.TYPESAFE_ENABLED = "true";
  assert.equal(buildReceipt(s.ctx.runId).jevReview, undefined, "its answer completed while Jev was off");
});
