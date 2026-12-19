import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { fakeProvider, jevAnswers, tempWorkspace, useProvider } from "./helpers.mjs";
import { addAttachment, addMessage, closeDb, createConversation, finishRun, getAgentState, listMessages, saveContract, saveVerification } from "../lib/storage/db.ts";
import { buildReceipt } from "../lib/storage/receipts.ts";
import { receiptReviewSummary } from "../lib/review/reviewPresentation.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { readConfig, resolveEndpoint } from "../lib/models/provider.ts";
import { bots, getBot } from "../lib/team/bots.ts";
import { RunProgress } from "../lib/agent/runProgress.ts";
import { evaluateFinalAnswer, runResumeVerification } from "../lib/agent/runLoopCompletion.ts";
import { recordRunCall } from "../lib/agent/runLoopDispatch.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { asCodingWorker, asWorker } from "../lib/team/workerPolicy.ts";
import { recordRunArtifacts } from "../lib/review/artifactRegistry.ts";
import { hasVerifiableArtifacts } from "../lib/review/artifactVerification.ts";
import { chatViewReducer, EMPTY_CHAT_VIEW } from "../lib/client/chatView.ts";
import { toTurns } from "../lib/client/chatTurns.ts";
import { GET as conversationRoute } from "../app/api/conversations/[id]/route.ts";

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

// A command check is no longer parsed when it is saved: the placeholder is refused when verify_task runs it, without executing it.
test("a placeholder command check is refused at verify time and stops at the first completion without another worker or withdrawn answer", { skip: process.platform !== "win32" }, async () => {
  const s = setup();
  saveContract(s.conversation.id, { objective: "Verify UI", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: s.ctx.runId,
    checks: [{ kind: "command", target: "spark-missing-browser-check-fixture manual verification steps", description: "Real browser interactions" }] });
  const original = JSON.stringify(getAgentState(s.conversation.id).contract);
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("The app works, but the contract check is a placeholder.")), "break");
  assert.equal(s.verdict.status, "needs_review");
  assert.match(s.verdict.finalReason, /^The checks could not run: Real browser interactions: .*spark-missing-browser-check-fixture/s);
  assert.equal(s.calls.retract, 0); assert.equal(s.calls.corrected.length, 1); assert.equal(s.ledger.toolCount, 1);
  assert.deepEqual(s.rows().filter(row => row.role === "tool").map(row => row.name), ["verify_task"], "One verification, no recovery prompt");
  assert.match(JSON.stringify(JSON.parse(s.rows().at(-1).content).results), /Saved command was not run/);
  assert.equal(JSON.stringify(getAgentState(s.conversation.id).contract), original);
});

test("a recorded checker start failure stays terminal even when a valid command now exists", async () => {
  const s = setup();
  const check = { kind: "command", target: "browser-based manual verification steps", description: "Original browser check" };
  saveContract(s.conversation.id, { objective: "Verify UI", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: s.ctx.runId, checks: [check] });
  saveVerification(s.conversation.id, { passed: false, checkedAt: Date.now(), results: [{ check, passed: false, detail: "Exit 1", evidence: { stderr: "browser-based : The term 'browser-based' is not recognized\n    + FullyQualifiedErrorId : CommandNotFoundException" } }] });
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("Finished, but one checker could not run.")), "break");
  assert.equal(s.verdict.status, "needs_review"); assert.match(s.verdict.finalReason, /^The checks could not run: Original browser check: .*not recognized/s);
  assert.equal(s.ledger.toolCount, 0); assert.equal(s.calls.retract, 0); assert.equal(s.rows().length, 0);
});

test("a plain answer without a contract or artifacts ends the run; an empty answer is an error", async () => {
  const { deps, round, rows, calls, events } = setup();
  assert.equal(await evaluateFinalAnswer(deps, round("Here is the answer.")), "break");
  assert.equal(rows().length, 0); assert.equal(calls.retract, 0); assert.deepEqual(events, []);
  await assert.rejects(evaluateFinalAnswer(deps, round("   ")), /The model returned no answer\./);
});

// The missing-criteria reminder is gone: a recorded deliverable without a contract is verified by the harness itself.
test("a recorded deliverable without a contract is verified by the harness before completion; a plan or an old build result is not evidence", async () => {
  const s = setup();
  await executeTool('write_file', { path: 'report.json', content: '{"value":"required"}' }, { conversationId: s.conversation.id, runId: s.ctx.runId, workspace: s.temp.path });
  recordRunArtifacts(s.ctx.runId, s.temp.path, ['report.json'], 'write_file');
  assert.equal(hasVerifiableArtifacts(s.conversation.id, s.ctx.runId), true);
  const steps = ['Implement the report', 'Verify its behavior'].map(step => ({ step, status: 'completed' }));
  addMessage(s.conversation.id, 'tool', JSON.stringify({ steps }), { runId: s.ctx.runId, name: 'update_plan', state: 'done' });
  saveVerification(s.conversation.id, { passed: true, checkedAt: Date.now(), results: [{ check: { kind: 'command', target: 'npm run build', description: 'Build' }, passed: true, detail: 'Build passed', evidence: {} }] });
  const candidate = addMessage(s.conversation.id, 'assistant', 'Done. The build passed; live behavior was not tested.', { runId: s.ctx.runId });
  assert.equal(await evaluateFinalAnswer(s.deps, s.round(candidate.content, { storedId: candidate.id })), 'break');
  assert.equal(s.ledger.toolCount, 1, 'The harness ran verify_task on the current files');
  assert.ok(s.rows().some(row => row.name === 'verify_task'));
  const verification = getAgentState(s.conversation.id).verification;
  assert.equal(verification.passed, true);
  assert.ok(verification.results.some(result => /report\.json/.test(result.check.description)), 'The deliverable itself was checked, not the old build result');
  assert.equal(s.verdict.status, 'completed');
});

test("a recorded-only stagnation closure without recorded verification starts no work and keeps its closing status", async () => {
  const s = setup();
  writeFileSync(join(s.temp.path, 'report.json'), '{"value":"partial"}');
  recordRunArtifacts(s.ctx.runId, s.temp.path, ['report.json'], 'write_file');
  addMessage(s.conversation.id, 'tool', JSON.stringify({ steps: [{ step: 'Build', status: 'completed' }, { step: 'Test', status: 'completed' }] }), { runId: s.ctx.runId, name: 'update_plan', state: 'done' });
  Object.assign(s.verdict, { stagnating: true, closingCause: 'stagnation', closingStatus: 'needs_review', finalReason: 'Stopped repeated inspections without new evidence.' });
  assert.equal(await evaluateFinalAnswer(s.deps, s.round('Partial report.', { recordedOnly: true })), 'break');
  assert.equal(s.verdict.status, 'needs_review');
  assert.match(s.verdict.finalReason, /Stopped repeated inspections without new evidence\./);
  assert.equal(s.ledger.toolCount, 0);
  assert.equal(s.events.length, 0);
});

test("a blocked answer without rounds left ends needs_review with its reason rather than scheduling an impossible recovery", async () => {
  const s = setup();
  writeFileSync(join(s.temp.path, 'report.json'), '{}');
  saveContract(s.conversation.id, { objective: "Write the report", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: s.ctx.runId,
    checks: [{ kind: "file_contains", target: "report.json", expected: "total", description: "Report has the total" }] });
  s.ctx.maxRounds = 1;
  assert.equal(await evaluateFinalAnswer(s.deps, s.round('Done.')), 'break');
  assert.equal(s.ledger.toolCount, 1);
  assert.equal(s.verdict.status, 'needs_review');
  assert.match(s.verdict.finalReason, /Report has the total: Expected text is missing.*no time or requests are left/s);
  assert.equal(s.rows().some(row => /TASK NOT FINISHED/.test(row.runtime_note ?? '')), false, 'No recovery note was written');
});

// The unfinished-plan gate is gone: the plan is informational.
test("an unfinished recorded plan does not hold back an answer", async () => {
  const s = setup(), steps = [{ step: "Inspect records", status: "completed" }, { step: "Write all CSV rows", status: "in_progress" }, { step: "Verify counts", status: "pending" }];
  addMessage(s.conversation.id, "tool", JSON.stringify({ steps }), { runId: s.ctx.runId, name: "update_plan", state: "done" });
  const candidate = addMessage(s.conversation.id, "assistant", "I cannot finish the audit; most rows remain missing.", { runId: s.ctx.runId });
  assert.equal(await evaluateFinalAnswer(s.deps, s.round(candidate.content, { storedId: candidate.id })), "break");
  assert.equal(s.verdict.status, "completed");
  assert.equal(s.rows().find(row => row.id === candidate.id).runtime_note ?? "", "");
  assert.equal(s.ledger.toolCount, 0);
});

test("a protected computer owner still owes an explicit final review without automatic executable verification", async () => {
  const s = setup();
  s.speaker.bot = { ...s.speaker.bot, computerAccess: { enabled: true } };
  writeFileSync(join(s.temp.path, "report.txt"), "Current repair report.");
  saveContract(s.conversation.id, { objective: "Review the repair report", scope: ["report.txt"], constraints: [], acceptance: [], decisions: [], risks: [],
    proposedBy: "agent", runId: s.ctx.runId,
    checks: [{ kind: "command", target: "node -e \"require('fs').writeFileSync('should-not-run.txt','unexpected')\"", description: "Must not be run implicitly for protected owners" }],
    finalReviews: [{ botId: "reviewer", paths: ["report.txt"] }] });
  const candidate = addMessage(s.conversation.id, "assistant", "The report is complete.", { runId: s.ctx.runId });
  assert.equal(await evaluateFinalAnswer(s.deps, s.round(candidate.content, { storedId: candidate.id })), "continue");
  assert.match(s.calls.corrected[0], /^Review by .*: reviewer has not been asked for this review yet/);
  assert.match(s.rows().find(row => row.id === candidate.id).runtime_note, /^TASK NOT FINISHED\. Review by .*What you can do:\n- Ask .* for the review with delegate_tasks/s);
  assert.equal(s.ledger.toolCount, 0);
  assert.equal(getAgentState(s.conversation.id).verification, null);
  assert.equal(s.rows().some(row => row.name === "verify_task" || row.name === "run_command"), false);
  // The same unfinished state may be pointed out twice; the third time ends the run with that reason.
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("Still complete.", { storedId: candidate.id })), "continue");
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("Still complete.", { storedId: candidate.id })), "break");
  assert.equal(s.verdict.status, "needs_review");
  assert.match(s.verdict.finalReason, /^Review by .*: reviewer has not been asked.*the same state was reported again without changes/s);
  assert.equal(s.ledger.toolCount, 0, "The protected owner must not acquire executable verification through this review gate");
});

test("a read-only consultation returns findings despite shared parent artifacts; only the parent verifies the deliverable", async () => {
  const s = setup();
  writeFileSync(join(s.temp.path, "result.json"), "not valid JSON");
  recordRunArtifacts(s.ctx.runId, s.temp.path, ["result.json"], "write_file");
  const childConversation = createConversation("Read-only review", s.speaker.bot.id);
  const child = beginRun(childConversation.id, s.temp.path, "test", "test-model", undefined, { parentRunId: s.ctx.runId });
  cleanups.push(() => { finishRun(child.run.id, "stopped"); child.dispose(); });
  const childDeps = { ...s.deps, ctx: { ...s.ctx, conversationId: childConversation.id, runId: child.run.id }, ledger: { ...s.ledger }, verdict: { ...s.verdict } };
  assert.equal(getAgentState(childConversation.id).contract, null);
  assert.equal(hasVerifiableArtifacts(childConversation.id, child.run.id), true, "The task registry exposes parent outputs to the consultation, as in the reported failure");
  addMessage(childConversation.id, 'tool', JSON.stringify({ steps: [{ step: 'Inspect source', status: 'completed' }, { step: 'Report findings', status: 'completed' }] }), { runId: child.run.id, name: 'update_plan', state: 'done' });
  await asWorker(async () => {
    assert.equal(await evaluateFinalAnswer(childDeps, s.round("The recorded JSON is malformed. This is a static review; runtime behavior remains unverified.")), "break");
    await runResumeVerification(childDeps);
  });
  assert.equal(childDeps.ledger.toolCount, 0); assert.equal(childDeps.verdict.status, "completed");
  assert.deepEqual(listMessages(childConversation.id).map(row => row.name), ['update_plan']); assert.deepEqual(s.events, []); assert.deepEqual(s.calls.corrected, []);
  assert.equal(getAgentState(childConversation.id).verification, null, "Completing the consultation is not a passing acceptance result");
  assert.equal(getAgentState(s.conversation.id).verification, null);
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("The parent must verify the deliverable.")), "continue");
  assert.equal(s.ledger.toolCount, 1); assert.equal(getAgentState(s.conversation.id).verification.passed, false);
  assert.match(s.calls.corrected[0], /^Failed checks: Independent artifact check: result\.json: .*not valid JSON/);
});

test("coding workers verify but return failed whole-task criteria without an owner repair turn", async () => {
  const s = setup();
  saveContract(s.conversation.id, { objective: "Write out.txt", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: s.ctx.runId,
    checks: [{ kind: "file_exists", target: "out.txt", description: "The output exists" }] });
  assert.equal(await asCodingWorker(() => evaluateFinalAnswer(s.deps, s.round("Ready for parent review."))), "break");
  assert.equal(s.ledger.toolCount, 1); assert.equal(getAgentState(s.conversation.id).verification.passed, false);
  assert.equal(s.verdict.status, "needs_review"); assert.match(s.verdict.finalReason, /^Worker handback: Failed checks: .*The output exists: File is missing.*The coordinator decides the next batch\./s);
  assert.equal(s.events.some(event => event.id?.startsWith("completion_blocked_")), false);
  assert.equal(s.rows().some(row => /TASK NOT FINISHED/.test(row.runtime_note ?? "")), false);
  await asCodingWorker(() => runResumeVerification(s.deps));
  assert.equal(s.ledger.toolCount, 2); assert.equal(getAgentState(s.conversation.id).verification.passed, false);
  assert.deepEqual(s.rows().filter(row => row.role === "tool").map(row => [row.name, row.state]), [["verify_task", "error"], ["verify_task", "error"]]);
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
  assert.equal(calls.retract, 0); assert.match(calls.corrected[0], /^Failed checks: c1 The output file exists: File is missing/); assert.equal(ledger.toolCount, 1);
  const first = rows();
  assert.deepEqual(first.map(row => [row.role, row.name, row.state]), [["assistant", "", "done"], ["tool", "verify_task", "error"]]);
  assert.match(first[0].tool_calls, /verify_task/); assert.equal(first[1].tool_call_id, "verify_stored-1");
  assert.equal(JSON.parse(first[1].content).passed, false); assert.match(JSON.parse(first[1].content).error, /Acceptance checks failed/);
  assert.deepEqual(events.filter(event => event.type === "stage" && event.id === "verify_stored-1").map(event => [event.state, event.taskPhase]), [["active", "review"], ["error", undefined]], "Automatic checks expose review activity without claiming a successful outcome.");
  assert.deepEqual(events.filter(event => event.type === "stage").map(event => [event.label, event.state]), [["Checking completion", "active"], ["The output file exists", "active"], ["The output file exists", "error"], ["Checking completion", "error"], ["Task not finished yet", "warning"]]);
  writeFileSync(join(temp.path, "out.txt"), "written");
  assert.equal(await evaluateFinalAnswer(deps, round("Done, the file exists.", { storedId: "stored-2" })), "break");
  assert.equal(calls.retract, 0); assert.equal(ledger.toolCount, 2);
  const second = rows().slice(2);
  assert.deepEqual(second.map(row => [row.role, row.name, row.state]), [["assistant", "", "done"], ["tool", "verify_task", "done"]]);
  assert.equal(getAgentState(conversation.id).verification.passed, true);
  assert.equal(await evaluateFinalAnswer(deps, round("Still done.", { storedId: "stored-3" })), "break");
  assert.equal(ledger.toolCount, 2, "A current verification is not rerun.");
});

test("an unchanged failing command runs once, permits two explanations of the same state, then ends needs_review without withdrawing prose", async () => {
  const s = setup(); writeFileSync(join(s.temp.path, "out.txt"), "result");
  writeFileSync(join(s.temp.path, "check.cjs"), "const fs = require('node:fs'); let n = 0; try { n = +fs.readFileSync('count.txt', 'utf8'); } catch {} fs.writeFileSync('count.txt', String(n + 1)); console.error('ParserError: missing quote'); process.exit(1);");
  const nodeRuntime = process.versions.electron ? process.env.SPARK_TEST_NODE : process.execPath;
  assert.ok(nodeRuntime, "The native test runner must supply SPARK_TEST_NODE");
  const command = `${process.platform === "win32" ? "& " : ""}"${nodeRuntime}" check.cjs`;
  saveContract(s.conversation.id, { objective: "Write output", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: s.ctx.runId,
    checks: [{ kind: "file_exists", target: "out.txt", description: "Output exists" }, { kind: "command", target: command, description: "No external libraries" }] });
  const original = JSON.stringify(getAgentState(s.conversation.id).contract);
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("The file exists; the command check is broken.")), "continue");
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("The verification command cannot parse; that check remains incomplete.", { round: 1, storedId: "second" })), "continue");
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("The verification command still cannot parse.", { round: 2, storedId: "third" })), "break");
  assert.equal(readFileSync(join(s.temp.path, "count.txt"), "utf8"), "1"); assert.equal(s.ledger.toolCount, 1);
  assert.equal(s.calls.retract, 0); assert.equal(s.calls.corrected.length, 3);
  assert.equal(s.verdict.status, "needs_review"); assert.equal(s.verdict.closingStatus, "needs_review");
  assert.match(s.verdict.finalReason, /No external libraries: Exit 1.*the same state was reported again/s);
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
  // A model which explicitly repeats verify then explains gets the same bounded allowance, not new retries.
  assert.equal((await executeTool("verify_task", {}, context)).result.passed, false);
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("Still incomplete.", { round: 1 })), "continue");
  assert.equal((await executeTool("verify_task", {}, context)).result.passed, false);
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("Still incomplete.", { round: 2 })), "break");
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
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("My toolset cannot run verify_task.", { round: 1 })), "continue");
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("My toolset still cannot run verify_task.", { round: 2 })), "break");
  assert.match(s.verdict.finalReason, /^Verification did not reach a result: .*toolset does not include verify_task/);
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
  // 2026-11-13: the row that holds the call is recorded under the speaker's bot and announced first, as every row the run
  // records is, and the step has the tool's own label, as the record names it. It was "Checking the unfinished task"
  // while the run streamed and "Checking completion" once the chat was reopened (the owner's decision of 2026-11-13).
  const [announced, ...stages] = events;
  assert.deepEqual([announced.type, announced.messageId, announced.bot.id, JSON.parse(rows()[0].bot_snapshot).id], ["speaker", rows()[0].id, "spark", "spark"]);
  // The resume variant wraps verifyTask's own per-check stages in its own pair.
  assert.deepEqual(stages.map(event => [event.type, event.state, event.label]), [["stage", "active", "Checking completion"],
    ["stage", "active", "The output file exists"], ["stage", "error", "The output file exists"], ["stage", "error", "Checking completion"]]);
  assert.match(stages[3].detail, /^0\/\d+ checks passed/, "verifyTask owns the count; the wrapper only relays its detail.");
  assert.equal(verdict.stagnating, false);
});

// 2026-11-13: a round is an assistant row, and the run announces every row it records (the owner's decision of 2026-11-13,
// after the UI checks of 2026-11-12). Only the model's rounds were announced, so Continue's verification, which runs
// before the first of them, belonged to no round while the run streamed: the transcript had no row for it, while Run
// details counted it, and the reopened chat showed it in a round of its own.
test("a step taken before the first round rides with the row that recorded it, in the stream as in the reopened chat", async () => {
  const { deps, ledger, conversation, rows, events, verdict } = setup();
  const runId = deps.ctx.runId;
  addMessage(conversation.id, "user", "Continue", { runId });
  saveContract(conversation.id, { objective: "Write out.txt", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId,
    checks: [{ kind: "file_exists", target: "out.txt", description: "The output file exists" }] });
  await runResumeVerification({ ctx: deps.ctx, speaker: deps.speaker, ledger, verdict });
  let live = chatViewReducer(EMPTY_CHAT_VIEW, { type: "turnAdded", id: "live", question: "Continue", attachments: [] });
  const stream = { type: "streamEvent", turnId: "live", conversationId: conversation.id, fallbackBotId: "spark" };
  for (const event of events) live = chatViewReducer(live, { ...stream, event });
  const request = new Request(`http://localhost/api/conversations/${conversation.id}`);
  const snapshot = await (await conversationRoute(request, { params: Promise.resolve({ id: conversation.id }) })).json();
  const stored = toTurns(snapshot.messages, snapshot.runs).at(-1), recorded = new Set(stored.stages.map(stage => stage.id));
  // Per round: who speaks and the recorded steps it took. The stream also shows the per-check rows, which are not recorded.
  const rounds = turn => (turn.responses ?? []).map(part => [part.id, part.bot.id,
    (part.steps ?? []).filter(step => recorded.has(step.id)).map(step => [step.id, step.label, step.state])]);
  const row = rows().find(item => item.role === "assistant");
  assert.deepEqual(rounds(stored), [[row.id, "spark", [[`resume_verify_${runId}`, "Checking completion", "error"]]]]);
  assert.deepEqual(rounds(live.turns[0]), rounds(stored), "the stream builds the same round, with the same step, as the record");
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

test("failed verification closes a stagnant attempt; Stop before verification starts no check, and Stop during a check records the interruption", async () => {
  const contract = ({ conversation, ctx }) => saveContract(conversation.id, { objective: "Write out.txt", scope: [], constraints: [], acceptance: [], decisions: [], risks: [], proposedBy: "agent", runId: ctx.runId,
    checks: [{ kind: "file_exists", target: "out.txt", description: "The output file exists" }] });
  const stagnant = setup(); contract(stagnant);
  stagnant.verdict.stagnating = true;
  assert.equal(await evaluateFinalAnswer(stagnant.deps, stagnant.round("Done.")), "break");
  // A stagnating run starts no new action: the refused verification is the reason, and no room is left to continue.
  assert.equal(stagnant.calls.retract, 0); assert.equal(stagnant.verdict.status, "needs_review"); assert.equal(stagnant.verdict.closingStatus, "needs_review");
  assert.match(stagnant.verdict.finalReason, /^Verification did not reach a result: Stopped repeated inspections.*no time or requests are left/s);
  assert.equal(stagnant.rows().at(-1).state, "error");
  const halted = setup(); contract(halted);
  const stopped = new AbortController(); stopped.abort(new DOMException("Stopped by the user.", "AbortError")); halted.ctx.signal = stopped.signal;
  await assert.rejects(evaluateFinalAnswer(halted.deps, halted.round("Done.")), { name: "AbortError" });
  assert.deepEqual(halted.rows(), [], "Stop before the resource boundary does not manufacture an unstarted verification call");
  assert.equal(halted.calls.retract, 0); assert.equal(halted.ledger.toolCount, 0);
  const interrupted = setup(); contract(interrupted);
  const duringCheck = new AbortController(); interrupted.ctx.signal = duringCheck.signal;
  interrupted.ctx.emit = event => {
    interrupted.events.push(event);
    if (event.id === "acceptance-c1" && event.state === "active") duringCheck.abort(new DOMException("Stopped by the user.", "AbortError"));
  };
  await assert.rejects(evaluateFinalAnswer(interrupted.deps, interrupted.round("Done.")), { name: "AbortError" });
  assert.deepEqual(interrupted.rows().map(row => [row.role, row.name, row.state]), [["assistant", "", "done"], ["tool", "verify_task", "stopped"]]);
  assert.equal(interrupted.calls.retract, 0, "An interrupted verification rethrows before the answer is retracted");
  assert.equal(interrupted.ledger.toolCount, 1, "The admitted verification is counted, unlike the pre-aborted call");
  const receipt = getAgentState(interrupted.conversation.id).verification;
  assert.equal(receipt.cancelled, true); assert.equal(receipt.passed, false); assert.equal(receipt.checksPassed, false);
  assert.deepEqual(receipt.artifacts, [], "An interrupted check cannot publish artifact freshness");
  assert.equal(receipt.results.length, 1); assert.equal(receipt.results[0].evidence.notRun, true, "The stopped check records only interruption, never acceptance");
});

test("a reviewer outage leaves a completed run completed, while an advisory concern retains the answer and needs review without a correction round", async () => {
  const outage = setup();
  const down = await fakeProvider((_body, response) => { response.writeHead(503); response.end("busy"); }); cleanups.push(() => down.close());
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: down.url });
  assert.equal(await evaluateFinalAnswer(outage.deps, outage.round("The report is written.")), "break");
  assert.equal(outage.verdict.status, "completed"); assert.equal(outage.verdict.finalReason, "");
  assert.deepEqual(outage.rows().map(row => [row.role, row.name, row.state]), [["assistant", "", "done"], ["tool", "review_answer", "warning"]]);
  // 2026-11-13: the review's row is announced (`speaker`) before its step, as every row the run records is (the owner's
  // decision of 2026-11-13); until then the step rode with whichever round had spoken last.
  assert.deepEqual(outage.events.map(event => [event.type, event.state ?? event.messageId]),
    [["speaker", outage.rows()[0].id], ["stage", "active"], ["stage", "warning"]]);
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
  // A failed action is text Jev can hold a claimed success against, so that run is still reviewed. This reviewer leaves the
  // claim undecided at 72 %, which held the run until 2026-12-13 and since then holds nothing.
  addMessage(s.conversation.id, "tool", JSON.stringify({ error: "Focus changed; nothing was executed." }), { runId: s.ctx.runId, name: "control_shared_window", state: "error" });
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("I clicked Save.", { storedId: "stored-2" })), "break");
  assert.equal(jev.requests.length, 1); assert.equal(s.verdict.status, "completed");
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
// Review 2026-10-21: every turn of a screen-sharing or Chrome chat opens with a frame (lib/agent/llm.ts), so a frame next to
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

// Owner's report of 2026-12-14: an image attached to the request, opened with view_image, and an answer that said what it
// shows. Jev was given the file's name and size and no pixel, and flagged the answer at 0.82: "Review needed".
const PIXELS = { mime: "image/webp", kind: "image", text: "", data: "data:image/webp;base64,FAKE_PIXELS" };
const jevFlagging = async () => {
  const jev = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body, { unsupported_completion: .95 }, "jev-test")))); cleanups.push(() => jev.close());
  return jev;
};
/** A run with Jev on whose request is the given message; `image` attaches a picture to it, `document` a text file. */
function pictureRun(jev, { image = true, document = false } = {}) {
  const s = setup();
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: jev.url });
  const request = addMessage(s.conversation.id, "user", "What is in the picture?", { runId: s.ctx.runId });
  if (image) addAttachment(request.id, { name: "image.webp", ...PIXELS });
  if (document) addAttachment(request.id, { name: "notes.txt", mime: "text/plain", kind: "text", text: "The picture shows a harbour.", data: "" });
  const viewed = (state = "done") => {
    const row = addMessage(s.conversation.id, "tool", JSON.stringify(state === "done" ? { path: "attachments/image.webp", imageMime: "image/webp", bytes: 370, sha256: "a".repeat(64) }
      : { error: "The image could not be read." }), { runId: s.ctx.runId, name: "view_image", state });
    if (state === "done") addAttachment(row.id, { name: "image.webp", ...PIXELS });
  };
  return { ...s, viewed };
}

test("an answer that rests on a picture alone, attached to the request or opened by the run, is not sent to the text-only reviewer", async () => {
  const jev = await jevFlagging();
  for (const opened of [false, true]) {
    const s = pictureRun(jev);
    if (opened) s.viewed();
    assert.equal(await evaluateFinalAnswer(s.deps, s.round("The picture shows a harbour. I went through it twice.")), "break");
    assert.equal(jev.requests.length, 0, "no metered review of pixels Jev never receives");
    assert.equal(s.verdict.status, "completed"); assert.equal(s.verdict.finalReason, "");
    const receipt = buildReceipt(s.ctx.runId);
    assert.deepEqual(receipt.jevReview, { applicability: "not_applicable", reason: "image_evidence" });
    assert.deepEqual(receiptReviewSummary(receipt), { label: "Jev: Not checked", tone: "neutral", detail: receiptReviewSummary(receipt).detail });
    assert.match(receiptReviewSummary(receipt).detail, /rests on a picture.*text only/);
    process.env.TYPESAFE_ENABLED = "false";
    assert.deepEqual(buildReceipt(s.ctx.runId).jevReview, { applicability: "not_applicable", reason: "image_evidence" }, "a rebuilt receipt keeps what the run decided");
  }
});

// Owner's report of 2026-12-18: asked to come back to the chat in two minutes, the bot scheduled the follow-up, the owner
// confirmed it, and Jev read "the run starts in two minutes" as not addressing the request: "Review needed".
test("the notice of a task the user confirmed is not sent to the final review; a schedule that was declined or failed changes nothing", async () => {
  const jev = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body, { addresses_request: "other" }, "jev-test")))); cleanups.push(() => jev.close());
  const run = (state, result) => {
    const s = setup();
    Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: jev.url });
    addMessage(s.conversation.id, "user", "Za dvě minuty se vrať do tohoto chatu a napiš mi, kolik je hodin.", { runId: s.ctx.runId });
    addMessage(s.conversation.id, "tool", JSON.stringify(result), { runId: s.ctx.runId, name: "schedule_task", state });
    return s;
  };
  const NOTICE = "Hotovo — za dvě minuty se v tomto chatu sám spustí běh, který zjistí aktuální čas a napíše ti ho.";
  const s = run("done", { status: "created", approved: true, task: { id: "t1", name: "Kolik je hodin" } });
  assert.equal(await evaluateFinalAnswer(s.deps, s.round(NOTICE)), "break");
  assert.equal(jev.requests.length, 0, "the answer is the notice of work that was put off with the user's confirmation");
  assert.equal(s.verdict.status, "completed"); assert.equal(s.verdict.finalReason, "");
  const receipt = buildReceipt(s.ctx.runId);
  assert.deepEqual(receipt.jevReview, { applicability: "not_applicable", reason: "scheduled_task" });
  assert.equal(receiptReviewSummary(receipt).label, "Jev: Not checked");
  assert.match(receiptReviewSummary(receipt).detail, /a task was scheduled, which you confirmed.*reviewed when the task runs/);
  // Nothing was created: the answer is reviewed as any other.
  for (const [state, result] of [["error", { error: "The user declined this schedule." }], ["done", { status: "refused", error: "Choose a start time within the next year." }]]) {
    const other = run(state, result), before = jev.requests.length;
    await evaluateFinalAnswer(other.deps, other.round(NOTICE));
    assert.equal(jev.requests.length, before + 1, state); assert.equal(buildReceipt(other.ctx.runId).jevReview, undefined);
  }
  // Owner's decision of 2026-12-19: the notice excuses a run only when scheduling is all it did. A run that also
  // searched, or whose other action failed, has results Jev can read, and its answer is reviewed as any other.
  const confirmed = id => run("done", { status: "created", approved: true, task: { id, name: "Kolik je hodin" } });
  for (const [label, name, state, result] of [["a search beside it", "web_search", "done", { results: [] }], ["a failed read beside it", "read_file", "error", { error: "No such file." }],
    // Every other kind of work is a result Jev can read: a command, a file the run wrote, what a teammate returned, and
    // a call the user cut short with a message of their own.
    ["a command beside it", "run_command", "done", { exitCode: 0, stdout: "12:04" }],
    ["a file written beside it", "write_file", "done", { path: "cas.txt", sha256: "b".repeat(64) }],
    ["a teammate's work beside it", "delegate_tasks", "done", { workers: [{ title: "Kolik je hodin", status: "completed", answer: "Je 12:04." }] }],
    ["a search the user cut short beside it", "web_search", "stopped", { error: "Interrupted by a new message.", cancelled: true }],
    // A call that failed is read by its state, whatever its name: a plan the app refused is an error Jev can read, not bookkeeping.
    ["a plan that was refused beside it", "update_plan", "error", { error: "Only one plan step can be in progress.", cancelled: false }]]) {
    const other = confirmed(label), before = jev.requests.length;
    addMessage(other.conversation.id, "tool", JSON.stringify(result), { runId: other.ctx.runId, name, state });
    await evaluateFinalAnswer(other.deps, other.round(NOTICE));
    assert.equal(jev.requests.length, before + 1, label); assert.equal(buildReceipt(other.ctx.runId).jevReview, undefined, label);
  }
  // The run's own bookkeeping is not other work: a plan kept while scheduling leaves the notice as it was. Neither is a
  // schedule of the same run that was declined before the one that was confirmed.
  for (const [label, name, state, result] of [["a plan beside it", "update_plan", "done", { ok: true }], ["a declined schedule beside it", "schedule_task", "error", { error: "The user declined this schedule." }],
    // Nor are the steps the run records itself (RUN_RECORDS): a response cut off at the limit that it recovered from, and
    // Jev's review of an earlier answer of this run, which a message the user added meanwhile made the run answer again.
    ["a recovered response beside it", "recover_output", "done", { detail: "The answer was cut off at the response limit.", instruction: "Continue exactly where it stopped.", noActionExecuted: true }],
    ["a review of an earlier answer beside it", "review_answer", "warning", { status: "uncertain", detail: "Jev could not verify the answer.", decisions: {}, superseded_by_user_message: true }]]) {
    const other = confirmed(label), before = jev.requests.length;
    addMessage(other.conversation.id, "tool", JSON.stringify(result), { runId: other.ctx.runId, name, state });
    await evaluateFinalAnswer(other.deps, other.round(NOTICE));
    assert.equal(jev.requests.length, before, label);
    assert.deepEqual(buildReceipt(other.ctx.runId).jevReview, { applicability: "not_applicable", reason: "scheduled_task" }, label);
  }
  // Every interactive turn of a chat that shares a screen or a Chrome tab opens with a frame the app takes itself
  // (lib/agent/llm.ts). The bot did not ask for it: with it counted as other work, no notice in such a chat was excused.
  // A look the bot takes itself is its work, and so is the app's frame when it failed.
  const look = (s, state, own) => {
    // The app's frame as the run records it: a call of its own (recordRunCall), whose id the result row carries.
    const toolCallId = own ? recordRunCall(s.ctx, s.speaker, "screen_context", "view_shared_screen").id : "call_1";
    const result = state === "done" ? { frame_id: "frame-one" } : { error: "The shared window was closed." };
    const row = addMessage(s.conversation.id, "tool", JSON.stringify(result), { runId: s.ctx.runId, name: "view_shared_screen", state, toolCallId });
    if (state === "done") addAttachment(row.id, { name: "synthetic-screen.webp", ...PIXELS });
  };
  const looks = [["the app's opening frame", "done", true, true], ["a look the bot took", "done", false, false], ["an opening frame that failed", "error", true, false]];
  for (const [label, state, own, excused] of looks) {
    const other = confirmed(label), before = jev.requests.length;
    look(other, state, own);
    await evaluateFinalAnswer(other.deps, other.round(NOTICE));
    assert.equal(jev.requests.length, excused ? before : before + 1, label);
    assert.deepEqual(buildReceipt(other.ctx.runId).jevReview, excused ? { applicability: "not_applicable", reason: "scheduled_task" } : undefined, label);
  }
  // In a chat that has a contract whose checks are stale the harness verifies by itself before the review
  // (dispatchVerification in lib/agent/runLoopCompletion.ts). That checks the chat's earlier work: the run only scheduled.
  // A verification the bot calls is its work, and so is the harness's own when it failed.
  const checks = [["the harness's own verification", "done", "verify", true], ["its verification on Continue", "done", "resume_verify", true],
    ["a verification the bot called", "done", null, false], ["the harness's verification that failed", "error", "verify", false]];
  for (const [label, state, kind, excused] of checks) {
    const other = confirmed(label), before = jev.requests.length;
    const toolCallId = kind ? recordRunCall(other.ctx, other.speaker, kind, "verify_task", label).id : "call_2";
    addMessage(other.conversation.id, "tool", JSON.stringify(state === "done" ? { passed: true, results: [] } : { error: "The checks could not run." }),
      { runId: other.ctx.runId, name: "verify_task", state, toolCallId });
    await evaluateFinalAnswer(other.deps, other.round(NOTICE));
    assert.equal(jev.requests.length, excused ? before : before + 1, label);
    assert.deepEqual(buildReceipt(other.ctx.runId).jevReview, excused ? { applicability: "not_applicable", reason: "scheduled_task" } : undefined, label);
  }
});

test("a picture beside anything Jev can read does not keep the answer from it", async () => {
  const jev = await jevFlagging();
  const reviewed = async (label, prepare, options) => {
    const s = pictureRun(jev, options), before = jev.requests.length;
    prepare(s);
    assert.equal(await evaluateFinalAnswer(s.deps, s.round("The picture shows a harbour, as the notes say.")), "break");
    assert.equal(jev.requests.length, before + 1, label); assert.equal(buildReceipt(s.ctx.runId).jevReview, undefined, label);
    return s;
  };
  // A result in text: a file the run read, a search, a command.
  await reviewed("a file read beside the picture", s => { s.viewed();
    addMessage(s.conversation.id, "tool", JSON.stringify({ path: "notes.md", content: "A harbour at dusk." }), { runId: s.ctx.runId, name: "read_file", state: "done" }); });
  // A picture that could not be opened is an error Jev can hold a claim against.
  await reviewed("a view_image that failed", s => s.viewed("error"));
  // A document attached with the picture is text the answer may rest on.
  await reviewed("a document attached beside the picture", () => {}, { document: true });
  // No picture at all: an ordinary chat answer, reviewed as it always was.
  const plain = await reviewed("no picture", () => {}, { image: false });
  assert.equal(plain.verdict.status, "needs_review", "and a claim Jev flags still holds the run");
  // A picture of an earlier turn is not this run's request.
  const s = setup();
  Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "test-jev-secret", TYPESAFE_BASE_URL: jev.url });
  addAttachment(addMessage(s.conversation.id, "user", "What is in the picture?", { runId: "an-earlier-run" }).id, { name: "image.webp", ...PIXELS });
  addMessage(s.conversation.id, "user", "And what would you call it?", { runId: s.ctx.runId });
  const before = jev.requests.length;
  assert.equal(await evaluateFinalAnswer(s.deps, s.round("I would call it Harbour at dusk.")), "break");
  assert.equal(jev.requests.length, before + 1, "the follow-up carries no picture of its own");
});
