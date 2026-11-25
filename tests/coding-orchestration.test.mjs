import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { tempWorkspace, fakeProvider, reply, useProvider, jevAnswers } from "./helpers.mjs";
import { addAttachment, addMessage, closeDb, createConversation, db, finishRun, getAgentState, getJudgment, getRun, listMessages, saveJudgment, saveVerification, setSetting } from "../lib/storage/db.ts";
import { getBot } from "../lib/team/bots.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeRun } from "../lib/agent/execution.ts";
import { availableTools, executeTool } from "../lib/tools/tools.ts";
import { asWorker, asCodingWorker, CODING_WORKER_BATCH_TURNS } from "../lib/team/workerPolicy.ts";
import { codingArtifactPaths, codingChildren, codingInstruction, codingStore, codingTask, codingOrchestrationConfig, prepareCodingConfig, pinCodingConfig, saveCodingOrchestrationConfig } from "../lib/team/codingOrchestrationState.ts";
import { declareRunArtifacts, recordRunArtifacts, registeredArtifacts } from "../lib/review/artifactRegistry.ts";
import { dispatchCodingWorker, codingReviewGap, codingReviewState } from "../lib/team/codingOrchestration.ts";
import { listFileChanges, trackedFileMutation } from "../lib/tools/fileChanges.ts";
import { acquireWorkspaceWriter, operationsForRun, releaseWorkspaceWriter, runToolOperation } from "../lib/tools/toolOperations.ts";
import { taskContext, markTaskAction, recordTaskContract, reserveTaskRound } from "../lib/team/taskCoordinator.ts";
import { pendingApprovals, decideApproval } from "../lib/tools/toolApprovals.ts";
import { readWorkspaceFile } from "../lib/tools/workspace.ts";
import { buildReceipt } from "../lib/storage/receipts.ts";
import { codingReviewApplicability } from "../lib/review/reviewApplicability.ts";
import { codingAssignment } from "../lib/team/codingAssignment.ts";
import { humanConversationContext, renderHumanConversation } from "../lib/prompt/humanConversationContext.ts";
import { recall } from "../lib/prompt/observations.ts";
import { receiptReviewSummary, runNotice } from "../lib/review/reviewPresentation.ts";
import { checkpointCodingWorker, evaluateFinalAnswer, runInspectedCodingVerification } from "../lib/agent/runLoopCompletion.ts";
import { queueMessage, removeQueuedMessage } from "../lib/agent/steering.ts";
import { registerRunResource } from "../lib/agent/runResources.ts";
import { readConfig, resolveEndpoint } from "../lib/models/provider.ts";
import { RunProgress } from "../lib/agent/runProgress.ts";
import { createPlanningEvidence, requiredRunEvidence } from "../lib/prompt/runEvidenceContext.ts";
import { contractForModel, defineContract } from "../lib/harness/contract.ts";
import { POST as chat } from "../app/api/chat/route.ts";
import { GET as conversationSnapshot } from "../app/api/conversations/[id]/route.ts";
import { GET as conversationList } from "../app/api/conversations/route.ts";
import { installFakeBrowser } from "./fakeBrowser.mjs";
import { GET as configGet, POST as configPost } from "../app/api/coding-orchestration/route.ts";

const initial = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  delete globalThis.__sparkChatBrowser; delete globalThis.sparkBrowserRuns;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const sortCheck = { kind: "file_exists", target: "sort.cjs", description: "Result module; existing project test exercises numeric sorting" };
// set_task_contract input: one behavior requirement proven by the project test pinned at handoff. `checks` replaces the
// requirement's checks; `more` adds requirements.
const contractArgs = (checks = [sortCheck], more = []) => ({ objective: "Repair numeric sorting",
  requirements: [{ requirement: "Numeric ascending order", kind: "behavior", checks, projectChecks: ["Existing project test: ."] }, ...more] });
// The stored contract a run records directly. Commands are allowed here only to stand for contracts saved by older builds.
const contract = (runId, checks, more) => defineContract(contractArgs(checks, more), null, { runId, policy: { allowCommands: true }, frozen: false }).contract;
const legacyCommand = { kind: "command", target: "node check.cjs", description: "Legacy parent command" };
// Model flows also link the project test with revise_checks: a first set_task_contract cannot see it yet (the
// "(project true)" test below pins that). Once it can, this call changes nothing.
const linkProjectTest = { name: "revise_checks", args: { projectChecks: [{ requirement: "r1", names: ["Existing project test: ."] }] } };
const source = "module.exports = values => [...values].sort((a,b) => a-b);\n";
async function setup(handler, { persistent = false } = {}) {
  const tmp = tempWorkspace(); cleanup.push(() => { if (persistent) closeDb(); tmp.cleanup(); });
  const provider = await fakeProvider(handler ?? ((_body, res) => reply(res, { content: "Done." }))); cleanup.push(() => provider.close());
  useProvider(provider.url, { LLM_CONTEXT_TOKENS: "65536", SPARK_TASK_MAX_ROUNDS: "80", LLM_MAX_ROUNDS: "16", ...(persistent ? { SPARK_CHAT_DB: join(tmp.path, "profile.sqlite") } : {}) });
  Object.assign(process.env, { SPARK_AGENT_HOME: join(tmp.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(tmp.path, "config.env"), AGENT_WORKSPACE: tmp.path, SPARK_MCP_SERVERS: "" });
  writeFileSync(join(tmp.path, "sort.cjs"), "module.exports = values => [...values].sort();\n");
  writeFileSync(join(tmp.path, "check.cjs"), "require('node:assert/strict').deepEqual(require('./sort.cjs')([10,2,1]),[1,2,10]);\n");
  writeFileSync(join(tmp.path, "package.json"), JSON.stringify({ scripts: { test: "node check.cjs" } }));
  assert.ok(!process.versions.electron || process.env.SPARK_TEST_NODE, "Electron tests require the actual Node distribution for project npm checks");
  setSetting("development.node", process.env.SPARK_TEST_NODE || process.execPath);
  const main = { ...getBot(), endpoint: "test", model: "main-model" }, worker = { ...getBot("coder"), endpoint: "test", model: "worker-model" };
  setSetting("bot_profiles", JSON.stringify([main, worker]));
  saveCodingOrchestrationConfig({ orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1 });
  return { root: tmp.path, provider, main, worker };
}
function parent(setup, { pin = true, checks = true, resume, conversation } = {}) {
  const conv = conversation ?? createConversation("Coding task"), entry = beginRun(conv.id, setup.root, "test", "main-model", undefined, { resume });
  cleanup.push(() => { if (getRun(entry.run.id)?.status === "running") finishRun(entry.run.id, "stopped"); releaseWorkspaceWriter(entry.run.id); entry.dispose(); });
  addMessage(conv.id, "user", "Repair the numeric sort and verify it.", { runId: entry.run.id });
  if (pin) pinCodingConfig(entry.run.id, prepareCodingConfig());
  if (checks) recordTaskContract(entry.run.id, contract(entry.run.id));
  return { entry, conv, context: { conversationId: conv.id, runId: entry.run.id, workspace: setup.root, bot: setup.main, signal: entry.controller.signal, endpoint: "test", model: "main-model" } };
}
function goodWorker() { let n = 0; return (body, response) => { assert.equal(body.model, "worker-model"); reply(response, ++n % 2 === 1 ? { calls: [{ name: "write_file", args: { path: "sort.cjs", content: source } }] } : { content: "Sort changed; original check passes." }); }; }
const task = { title: "Repair sort", prompt: "Fix sort.cjs numeric sort. Preserve input, run original checks." };
const waitFor = async fn => { const until = Date.now() + 10000; while (!fn()) { if (Date.now() > until) throw new Error("Timed out waiting for fixture condition"); await new Promise(resolve => setTimeout(resolve, 10)); } return fn(); };
const enableJev = provider => Object.assign(process.env, { TYPESAFE_ENABLED: "true", TYPESAFE_API_KEY: "isolated-fixture-key", TYPESAFE_BASE_URL: provider.url });
const codingNA = { applicability: "not_applicable", reason: "coding_orchestration" };

test('a worker that keeps editing its journal yields; the owner verifies failure and continues to a real repair without Continue', async () => {
  let main = 0, worker = 0, p;
  const s = await setup((body, response) => {
    if (body.model === 'worker-model') {
      const step = worker++;
      if (step < CODING_WORKER_BATCH_TURNS) return reply(response, { calls: [{ name: 'write_file', args: {
        path: 'journal.md', content: `Reviewed the same unresolved numeric-sort requirement again: ${step}.\n`,
      } }] });
      if (step === CODING_WORKER_BATCH_TURNS) {
        assert.equal(body.tools, undefined, 'The scheduling handback starts after the previous tool completed');
        assert.match(JSON.stringify(body.messages), /Worker checkpoint:/);
        assert.equal(readFileSync(join(s.root, 'journal.md'), 'utf8'), `Reviewed the same unresolved numeric-sort requirement again: ${step - 1}.\n`);
        return reply(response, { content: 'Only the journal was updated. Numeric sorting remains broken; the parent should assign that repair.' });
      }
      if (step === CODING_WORKER_BATCH_TURNS + 1) return reply(response, { calls: [
        { name: 'write_file', args: { path: 'sort.cjs', content: source } },
        { name: 'verify_task', args: {} },
      ] });
      return reply(response, { content: 'Numeric sort repaired; the original check passed.' });
    }
    const step = main++;
    assert.ok(step < 5, 'The same parent finishes without a manual continuation');
    if (step === 1) {
      const first = codingChildren(p.entry.run.id)[0];
      assert.equal(first.status, 'needs_review');
      assert.match(first.error, /Worker checkpoint:/);
      assert.equal(getRun(p.entry.run.id).status, 'running');
      assert.equal(listMessages(first.conversation_id).filter(row => row.name === 'verify_task').length, 0, 'No invented verification');
    }
    if (step === 2) assert.equal(getAgentState(p.conv.id).verification.passed, false, 'The original failure survives the handback');
    reply(response, [
      { calls: [{ name: 'dispatch_coding_worker', args: task }] },
      { calls: [{ name: 'read_file', args: { path: 'sort.cjs' } }, { name: 'read_file', args: { path: 'journal.md' } }] },
      { calls: [{ name: 'dispatch_coding_worker', args: task }] },
      { calls: [{ name: 'read_file', args: { path: 'sort.cjs' } }] },
      { content: 'I reviewed the actual repaired source and the original numeric-sort check now passes.' },
    ][step]);
  });
  Object.assign(process.env, { SPARK_TASK_MAX_ROUNDS: '200', LLM_MAX_ROUNDS: '160' });
  p = parent(s);
  const originalContract = JSON.stringify(getAgentState(p.conv.id).contract);
  const result = await executeRun(p.entry);
  assert.equal(result.run.status, 'completed', result.run.error);
  assert.equal(worker, CODING_WORKER_BATCH_TURNS + 3);
  assert.equal(main, 5);
  assert.equal(codingChildren(p.entry.run.id).length, 2);
  assert.equal(taskContext(p.entry.run.id).roundLimit, 200, 'Scheduling does not lower or renew the shared task allowance');
  assert.equal(JSON.stringify(getAgentState(p.conv.id).contract), originalContract);
  assert.deepEqual(listMessages(p.conv.id).filter(row => row.name === 'verify_task').map(row => row.state), ['error', 'done']);
  assert.equal(readFileSync(join(s.root, 'check.cjs'), 'utf8'), "require('node:assert/strict').deepEqual(require('./sort.cjs')([10,2,1]),[1,2,10]);\n");
});

test('worker scheduling leaves owners, reviewers, queued steering, Stop and existing closing reasons alone', async () => {
  const s = await setup(), p = parent(s);
  const ctx = { runId: p.entry.run.id, signal: p.entry.controller.signal };
  const fresh = () => ({ finalReason: '', status: 'completed', closingStatus: 'budget_exhausted', stagnating: false });
  const owner = fresh(); checkpointCodingWorker(ctx, owner, 1000); assert.equal(owner.finalReason, '');
  const reviewer = fresh(); asWorker(() => checkpointCodingWorker(ctx, reviewer, 1000)); assert.equal(reviewer.finalReason, '');
  const early = fresh(); asCodingWorker(() => checkpointCodingWorker(ctx, early, CODING_WORKER_BATCH_TURNS - 1)); assert.equal(early.finalReason, '');
  const queued = queueMessage(p.conv.id, p.entry.run.id, 'New instruction to deliver first.');
  const steering = fresh(); asCodingWorker(() => checkpointCodingWorker(ctx, steering, 1000)); assert.equal(steering.finalReason, '');
  removeQueuedMessage(p.conv.id, queued.id);
  const closing = { ...fresh(), finalReason: 'Existing failed-check handback' };
  asCodingWorker(() => checkpointCodingWorker(ctx, closing, 1000)); assert.equal(closing.finalReason, 'Existing failed-check handback');
  const before = getAgentState(p.conv.id), handback = fresh();
  asCodingWorker(() => checkpointCodingWorker(ctx, handback, CODING_WORKER_BATCH_TURNS));
  assert.equal(handback.closingCause, 'worker_handback'); assert.equal(handback.closingStatus, 'needs_review');
  assert.deepEqual(getAgentState(p.conv.id), before, 'No plan, contract or check is marked complete');
  p.entry.controller.abort(new Error('Stop'));
  const stopped = fresh(); asCodingWorker(() => checkpointCodingWorker(ctx, stopped, 1000)); assert.equal(stopped.finalReason, '');
});

test('a verified owner finishes without a forced plan turn; the plan stays informative and unchanged checks are not rerun', async () => {
  let main = 0, worker = 0, p;
  const steps = [{ step: 'Implement and review', status: 'in_progress' }, { step: 'Explain input preservation', status: 'pending' }];
  const s = await setup((body, response) => {
    if (body.model === 'worker-model') return reply(response, worker++ === 0
      ? { calls: [{ name: 'write_file', args: { path: 'sort.cjs', content: source } }] }
      : { content: 'Numeric sorting implemented and tested.' });
    const step = main++;
    assert.ok(step < 3);
    if (step === 2) {
      assert.ok(body.tools.some(tool => tool.function.name === 'read_file'), 'A passing verification does not narrow the owner to a plan-only turn');
      assert.equal(getAgentState(p.conv.id).verification.passed, true);
    }
    reply(response, [
      { calls: [{ name: 'update_plan', args: { steps, notes: 'Old diagnosis: numeric sorting fails.' } }, { name: 'dispatch_coding_worker', args: task }] },
      { calls: [{ name: 'read_file', args: { path: 'sort.cjs' } }] },
      { content: 'Numeric sort is fixed and verified. It copies the array before sorting, preserving the input.' },
    ][step]);
  });
  p = parent(s);
  const result = await executeRun(p.entry);
  assert.equal(result.run.status, 'completed', result.run.error);
  assert.deepEqual([main, worker], [3, 2]);
  assert.deepEqual(getAgentState(p.conv.id).plan.map(item => item.status), steps.map(item => item.status), 'The harness never marks plan steps complete');
  assert.equal(listMessages(p.conv.id).filter(row => row.name === 'verify_task').length, 1, 'No re-execution of unchanged checks');
});

test('intake checkpoints identify contract then dispatch, without premature owner source review', async () => {
  const s = await setup(), p = parent(s, { checks: false });
  for (const brief of [false, true]) {
    const checkpoint = requiredRunEvidence(p.conv.id, p.entry.run.id, brief);
    assert.match(checkpoint, /Next action: set_task_contract/);
    assert.doesNotMatch(checkpoint, /Finish missing current source reads/);
  }
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id));
  for (const brief of [false, true]) assert.match(requiredRunEvidence(p.conv.id, p.entry.run.id, brief), /Next action: dispatch_coding_worker/);
  const plain = parent(s, { pin: false, checks: false });
  assert.doesNotMatch(requiredRunEvidence(plain.conv.id, plain.entry.run.id, true), /Coding intake/);
});

// When the parts of a coding contract are written is said in one place, the coordinator's instruction. The contract
// tools take a check at any time, so nothing else holds the order (owner decision of 2026-11-25).
test("the coordinator is told to record the requirements before dispatch and a page's browser checks once the page exists", async () => {
  const s = await setup(), p = parent(s, { checks: false });
  const instruction = codingInstruction(p.entry.run.id);
  assert.match(instruction, /Define the original contract BEFORE dispatch: the requirements, with structured file_exists\/file_contains output paths and source_url criteria/);
  assert.match(instruction, /Write the browser checks of a page once it exists: for a page the worker creates, after its handback, when you have read the source/);
  assert.match(instruction, /for a page already in the workspace, read it first and they may come before dispatch/);
  assert.doesNotMatch(instruction, /browser assertions and source_url criteria BEFORE dispatch/, "Browser checks are no longer asked for before the page exists");
  const plain = parent(s, { pin: false, checks: false });
  assert.equal(codingInstruction(plain.entry.run.id), "", "A run that is not a coding task gets no such instruction");
});

for (const hasProject of [true, false]) test(`a coding behavior requirement links only discovered project checks, without executing them or weakening the requirement (project ${hasProject})`, async () => {
  const s = await setup(), p = parent(s, { checks: false });
  if (!hasProject) writeFileSync(join(s.root, 'package.json'), '{}');
  writeFileSync(join(s.root, 'check.cjs'), "require('node:fs').writeFileSync('check-ran.txt','ran');\n" + readFileSync(join(s.root, 'check.cjs'), 'utf8'));
  const saved = (await executeTool('set_task_contract', contractArgs(), p.context)).result;
  assert.equal(saved.saved, true);
  const stored = getAgentState(p.conv.id).contract;
  assert.equal(stored.requirements[0].kind, 'behavior', 'The requirement is not weakened to an artifact');
  assert.deepEqual(stored.checks.map(check => check.kind), ['file_exists']);
  assert.equal(existsSync(join(s.root, 'check-ran.txt')), false, 'Discovery never executes project scripts');
  assert.equal(getAgentState(p.conv.id).verification, null, 'Linking a real check is not evidence of success');
  if (!hasProject) {
    assert.match(saved.notSaved?.[0]?.problems?.[0] ?? '', /unknown project check "Existing project test: \."; available: none/);
    assert.equal(stored.requirements[0].projectChecks, undefined, 'Absent project checks are never invented');
    assert.match(saved.note, /r1 still need a check/, 'A file check alone does not prove behavior');
    return;
  }
  // The workspace has this project test (revise_checks accepts the same name right after), so the first contract
  // must be able to link it too.
  assert.equal(saved.notSaved, undefined, JSON.stringify(saved.notSaved));
  assert.deepEqual(stored.requirements[0].projectChecks, ['Existing project test: .']);
  assert.match(saved.note, /Run verify_task/);
});

test('an incomplete coding contract is saved, names the unproven requirement and links a discovered project check later without granting acceptance', async () => {
  const s = await setup(), p = parent(s, { checks: false });
  writeFileSync(join(s.root, 'check.cjs'), "require('node:fs').writeFileSync('check-ran.txt','ran');\n" + readFileSync(join(s.root, 'check.cjs'), 'utf8'));
  const input = { objective: 'Repair sorting', requirements: [
    { requirement: 'Result module exists', kind: 'artifact', checks: [{ kind: 'file_exists', target: 'sort.cjs', description: 'Result module' }] },
    { requirement: 'Numeric ascending order', kind: 'behavior' },
  ] };
  const saved = (await executeTool('set_task_contract', input, p.context)).result;
  assert.equal(saved.saved, true);
  assert.equal(saved.notSaved, undefined);
  assert.match(saved.note, /^Saved\. r2 still need a check/);
  assert.deepEqual(getAgentState(p.conv.id).contract.checks.map(check => check.requirement), ['r1'], 'No guessed mapping');
  assert.equal(getAgentState(p.conv.id).verification, null);
  assert.equal(existsSync(join(s.root, 'check-ran.txt')), false);
  const linked = (await executeTool('revise_checks', { projectChecks: [{ requirement: 'r2', names: ['Existing project test: .'] }] }, p.context)).result;
  assert.equal(linked.saved, true); assert.equal(linked.notSaved, undefined);
  assert.match(linked.note, /Run verify_task/);
  assert.deepEqual(getAgentState(p.conv.id).contract.requirements[1].projectChecks, ['Existing project test: .']);
  assert.equal(getAgentState(p.conv.id).verification, null, 'Registration still needs actual checks');
  assert.equal(existsSync(join(s.root, 'check-ran.txt')), false);
});

test('the bounded no-progress correction leads an intake owner to contract and real worker handback', async () => {
  let main = 0, p;
  const worker = goodWorker();
  const s = await setup((body, response) => {
    if (body.model === 'worker-model') return worker(body, response);
    main++;
    if (main === 1) return reply(response, { calls: Array.from({ length: 8 }, () => ({ name: 'read_file', args: { path: 'sort.cjs' } })) });
    if (main === 2) {
      assert.ok(body.messages.some(m => typeof m.content === 'string' && m.content.includes('Next action: set_task_contract')));
      return reply(response, { calls: [{ name: 'set_task_contract', args: contractArgs() }, linkProjectTest] });
    }
    if (main === 3) return reply(response, { calls: [{ name: 'dispatch_coding_worker', args: task }] });
    if (main === 4) return reply(response, { calls: [{ name: 'read_file', args: { path: 'sort.cjs' } }] });
    return reply(response, { content: 'The source is repaired and the original numeric test passed.' });
  });
  p = parent(s, { checks: false });
  const result = await executeRun(p.entry);
  assert.equal(result.run.status, 'completed', result.run.error);
  assert.equal(codingChildren(p.entry.run.id).length, 1);
  assert.equal(readFileSync(join(s.root, 'sort.cjs'), 'utf8'), source);
  assert.equal(getAgentState(p.conv.id).verification.passed, true);
  assert.doesNotMatch(requiredRunEvidence(p.conv.id, p.entry.run.id, true), /Coding intake/);
});

test("the owner verifies inspected work before a final answer, once for unchanged bytes", async () => {
  let main = 0;
  const worker = goodWorker();
  let p;
  const s = await setup((body, response) => {
    if (body.model === 'worker-model') return worker(body, response);
    main++;
    if (main === 1) return reply(response, { calls: [{ name: 'dispatch_coding_worker', args: task }] });
    if (main === 2) {
      assert.equal(getAgentState(p.conv.id).verification, null, 'Worker success does not replace owner source inspection');
      assert.deepEqual(getAgentState(p.conv.id).contract.reviews, []);
      for (const brief of [false, true]) {
        const checkpoint = requiredRunEvidence(p.conv.id, p.entry.run.id, brief);
        assert.match(checkpoint, /Owner source review at checkpoint/);
        assert.match(checkpoint, /"phase":"read"/);
        assert.match(checkpoint, /sort\.cjs/, 'The owner sees the actual missing source even without an independent reviewer');
      }
      return reply(response, { calls: [{ name: 'read_file', args: { path: 'sort.cjs' } }] });
    }
    const checks = listMessages(p.conv.id).filter(row => row.name === 'verify_task');
    assert.equal(checks.length, 1, 'Repeated unchanged reads do not rerun project tests');
    assert.ok(checks[0].tool_call_id.startsWith('inspect_verify_'));
    assert.equal(getAgentState(p.conv.id).verification.passed, true);
    assert.match(requiredRunEvidence(p.conv.id, p.entry.run.id, true), /Owner source review at checkpoint: \{"phase":"current"\}/);
    if (main < 5) return reply(response, { calls: [{ name: 'read_file', args: { path: 'sort.cjs' } }] });
    return reply(response, { content: 'I reviewed the actual source and the original numeric test passed.' });
  });
  p = parent(s);
  const frozen = JSON.stringify(getAgentState(p.conv.id).contract);
  const result = await executeRun(p.entry);
  assert.equal(result.run.status, 'completed', result.run.error);
  assert.equal(main, 5);
  assert.equal(JSON.stringify(getAgentState(p.conv.id).contract), frozen);
  const historical = createPlanningEvidence(p.conv.id, p.entry.run.id);
  const projection = historical.read();
  assert.equal(projection.text, requiredRunEvidence(p.conv.id, p.entry.run.id));
  assert.equal(projection.briefText, requiredRunEvidence(p.conv.id, p.entry.run.id, true));
  // A request's historical budget projection cannot certify later disk bytes.
  writeFileSync(join(s.root, 'sort.cjs'), source + '\n// External edit after the snapshot.\n');
  assert.equal(historical.read(), projection);
  assert.equal(codingReviewState(p.entry.run.id).phase, 'read');
  const next = createPlanningEvidence(p.conv.id, p.entry.run.id).read();
  assert.notEqual(next.briefText, projection.briefText);
  assert.match(next.briefText, /"phase":"read"/);
});

test("automatic inspection checks retain failures and verify again only after a real repair", async () => {
  let main = 0, worker = 0, p;
  const s = await setup((body, response) => {
    if (body.model === 'worker-model') {
      worker++;
      if (worker % 2) return reply(response, { calls: [{ name: 'write_file', args: { path: 'sort.cjs', content: worker === 1 ? 'module.exports = values => [...values].sort();\n' : source } }] });
      return reply(response, { content: worker === 2 ? 'Numeric sorting still fails the unchanged test.' : 'Numeric sorting is repaired.' });
    }
    main++;
    if (main === 1 || main === 5) return reply(response, { calls: [{ name: 'dispatch_coding_worker', args: task }] });
    if ([2, 3, 4, 6].includes(main)) {
      if (main === 3 || main === 4) {
        assert.equal(getAgentState(p.conv.id).verification.passed, false);
        assert.equal(listMessages(p.conv.id).filter(row => row.name === 'verify_task').length, 1);
      }
      return reply(response, { calls: [{ name: 'read_file', args: { path: 'sort.cjs' } }] });
    }
    return reply(response, { content: 'I inspected the repaired source and the original test now passes.' });
  });
  p = parent(s);
  const result = await executeRun(p.entry);
  assert.equal(result.run.status, 'completed', result.run.error);
  const checks = listMessages(p.conv.id).filter(row => row.name === 'verify_task');
  assert.deepEqual(checks.map(row => row.state), ['error', 'done']);
  assert.equal(codingChildren(p.entry.run.id).length, 2);
  assert.equal(readFileSync(join(s.root, 'check.cjs'), 'utf8'), "require('node:assert/strict').deepEqual(require('./sort.cjs')([10,2,1]),[1,2,10]);\n");
});

test("source exposure retries depend on actual coverage, not new receipts for unrelated repeated reads", async () => {
  let main = 0, p;
  const worker = goodWorker();
  const s = await setup((body, response) => {
    if (body.model === 'worker-model') return worker(body, response);
    main++;
    if (main === 1) return reply(response, { calls: [{ name: 'dispatch_coding_worker', args: task }] });
    if (main === 2 || main === 3) return reply(response, { calls: [{ name: 'read_file', args: { path: 'sort.cjs' } }] });
    const checks = listMessages(p.conv.id).filter(row => row.name === 'verify_task');
    if (main === 4) {
      assert.equal(checks.length, 1, 'Unrelated repeated reads do not re-execute unchanged failed checks');
      assert.equal(getAgentState(p.conv.id).verification.passed, false);
      return reply(response, { calls: [{ name: 'read_file', args: { path: 'reference.txt' } }] });
    }
    assert.equal(checks.length, 2, 'New valid source coverage permits the actual next check');
    assert.equal(getAgentState(p.conv.id).verification.passed, true);
    return reply(response, { content: 'The reference was read and the original numeric test passed.' });
  });
  writeFileSync(join(s.root, 'reference.txt'), 'The numbers must sort numerically.\n');
  p = parent(s);
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id, undefined, [{ requirement: 'Read the reference', kind: 'source',
    checks: [{ kind: 'source_read', target: 'reference.txt', expected: '1', description: 'Read the complete reference' }] }]));
  const result = await executeRun(p.entry);
  assert.equal(result.run.status, 'completed', result.run.error);
  assert.equal(main, 5);
});

test("inspection transition respects missing source, queued input, deadlines, Stop and shutdown writes", async () => {
  const s = await setup(goodWorker()), p = parent(s);
  await dispatchCodingWorker(task, p.context);
  const deps = {
    ctx: { conversationId: p.conv.id, runId: p.entry.run.id, root: s.root, signal: p.entry.controller.signal, emit: () => {}, settings: readConfig(), roster: [s.main, s.worker], maxRounds: 8, summaryReserveMs: 1000, summaryTimeReached: () => false, progress: new RunProgress() },
    speaker: { bot: s.main, endpoint: resolveEndpoint('test'), model: 'main-model', handoffs: 0 },
    ledger: { toolCount: 0 }, verdict: { status: 'completed', closingStatus: 'budget_exhausted', finalReason: '', stagnating: false },
  };
  const inspect = async () => {
    const read = await executeTool('read_file', { path: 'sort.cjs' }, p.context);
    addMessage(p.conv.id, 'tool', JSON.stringify(read.result), { runId: p.entry.run.id, name: 'read_file', state: 'done' });
  };
  const check = () => runInspectedCodingVerification(deps, 'boundary');
  await check(); assert.equal(deps.ledger.toolCount, 0);
  await inspect();
  const queued = queueMessage(p.conv.id, p.entry.run.id, 'Also check a new requirement.');
  await check(); assert.equal(deps.ledger.toolCount, 0);
  removeQueuedMessage(p.conv.id, queued.id);
  deps.ctx.summaryTimeReached = () => true;
  await check(); assert.equal(deps.ledger.toolCount, 0);
  deps.ctx.summaryTimeReached = () => false;
  const interrupt = new AbortController(); interrupt.abort();
  await runInspectedCodingVerification(deps, 'interrupted', interrupt.signal);
  assert.equal(deps.ledger.toolCount, 0);
  let settled;
  registerRunResource(p.entry.run.id, { id: 'shutdown-write', kind: 'test', settled: new Promise(resolve => { settled = resolve; }),
    cancel: () => { writeFileSync(join(s.root, 'sort.cjs'), source + '// changed during shutdown\n'); settled(true); } });
  await check(); assert.equal(deps.ledger.toolCount, 0, 'Shutdown invalidates the source review, requiring a new read');
  await inspect();
  await check(); assert.equal(deps.ledger.toolCount, 1);
  const refused = listMessages(p.conv.id).filter(row => row.name === 'verify_task').at(-1);
  assert.equal(refused.state, 'error');
  assert.match(refused.content, /changed after the check plan was prepared/, 'An untracked shutdown write cannot silently replace the worker-pinned check inputs');
  assert.equal(getAgentState(p.conv.id).verification, null);
  await check(); assert.equal(deps.ledger.toolCount, 1);
  p.entry.controller.abort(new DOMException('Stopped by user', 'AbortError'));
  await assert.rejects(check(), { name: 'AbortError' });
  assert.equal(deps.ledger.toolCount, 1);
});

test("coding assignment delivers original and steering separately from an incorrect coordinator diagnosis", async () => {
  const s = await setup((body, res) => {
    const text = body.messages.map(row => row.content).filter(value => typeof value === 'string').join('\n');
    assert.match(text, /Human conversation instructions and context \(verbatim/);
    assert.match(text, /Repair the numeric sort and verify it/);
    assert.match(text, /Latest user instruction/);
    assert.match(text, /Keep equal values in their original order/);
    assert.match(text, /proposed diagnosis \(not verified facts\)/);
    assert.match(text, /Sort strings lexicographically/);
    reply(res, { content: 'The proposed string comparison conflicts with the numeric sort requirement; no edit made.' });
  });
  const p = parent(s);
  taskContext(p.entry.run.id); // Capture the original before subsequent steering.
  addMessage(p.conv.id, 'user', 'Keep equal values in their original order.', { runId: p.entry.run.id });
  const originalContract = JSON.stringify(getAgentState(p.conv.id).contract);
  await dispatchCodingWorker({ title: 'Repair sort', prompt: 'Sort strings lexicographically.' }, p.context);
  assert.equal(JSON.stringify(getAgentState(p.conv.id).contract), originalContract);
  assert.equal(readFileSync(join(s.root, 'sort.cjs'), 'utf8'), 'module.exports = values => [...values].sort();\n');
});

// A check is the coordinator's work as much as the assignment is. Told only to keep the checks fixed, a worker whose
// assignment said 53/27/20 and whose inherited check said 53/28/19 took the check for the oracle and rewrote a
// correct page to pass it (live run of 2026-11-24).
test("the assignment says what to do when a check and the assignment disagree", async () => {
  const s = await setup(), p = parent(s), recipient = createConversation('Recipient', 'coder');
  addMessage(p.conv.id, 'user', 'Each arrow press moves the slider by one.', { runId: p.entry.run.id });
  const text = codingAssignment(p.entry.run.id, recipient.id, 'After three ArrowUps the values are 53/27/20.');
  assert.ok(text.includes("Keep inherited acceptance checks fixed."));
  assert.ok(text.endsWith("An acceptance check is the coordinator's work too and can be wrong. When a check expects something other than the human "
    + "instructions or this assignment, do not choose between them and do not change working code to pass the check: answer, name both, "
    + "and the coordinator corrects one."), text.slice(-320));
  assert.equal(s.provider.requests.length, 0);
});

test("long coding originals remain exactly recallable only inside the assigned conversation", async () => {
  const s = await setup(), p = parent(s), recipient = createConversation('Recipient', 'coder');
  const original = 'Preserve all requirements: ' + 'žluťoučký '.repeat(900) + 'FINAL REQUIREMENT: retain empty inputs';
  addMessage(p.conv.id, 'user', original, { runId: p.entry.run.id });
  const text = codingAssignment(p.entry.run.id, recipient.id, 'Do the assigned repair.');
  const carried = JSON.parse(text.split('Human conversation instructions and context (verbatim unless explicitly excerpted):\n')[1].split('\n\n')[0]);
  assert.equal(carried.excerpted, true);
  assert.ok(carried.text.length <= 6000);
  let restored = '', page = 1, record;
  do { record = recall(carried.recall.handle, page++, recipient.id); restored += record.text; } while (page <= record.pages);
  assert.equal(restored, renderHumanConversation(humanConversationContext(p.conv.id, p.entry.run.id)));
  assert.ok(restored.includes(original));
  assert.equal(recall(carried.recall.handle, 1, p.conv.id), null);
  assert.equal(s.provider.requests.length, 0);
});

test("repair assignments carry recorded failures but reject an unrelated task's evidence", async () => {
  const s = await setup(), p = parent(s), recipient = createConversation('Repair', 'coder');
  const childConversation = createConversation('Previous worker', 'coder');
  const child = beginRun(childConversation.id, s.root, 'test', 'worker-model', undefined, { parentRunId: p.entry.run.id });
  cleanup.push(() => child.dispose());
  const row = addMessage(childConversation.id, 'tool', JSON.stringify({ command: 'node check.cjs', exitCode: 1,
    stdout: '', stderr: 'expected [1,2,10], actual [1,10,2]' }), { runId: child.run.id, name: 'run_command', state: 'error' });
  finishRun(child.run.id, 'needs_review'); child.dispose();
  const packet = codingAssignment(p.entry.run.id, recipient.id, 'My hypothesis is a data issue.', child.run.id);
  assert.ok(packet.includes(row.id));
  assert.match(packet, /expected \[1,2,10\], actual \[1,10,2\]/);
  assert.match(packet, /historical, may be stale/);
  const other = parent(s);
  assert.doesNotMatch(codingAssignment(other.entry.run.id, recipient.id, 'Other task', child.run.id), /expected \[1,2,10\]/);
});

for (const maxRunSeconds of [0, 900]) test(`actual coding dispatch honors ${maxRunSeconds === 0 ? "unlimited user time" : "the finite child time bound"} and parent Stop`, async () => {
  let arrived = false;
  const s = await setup(() => { arrived = true; });
  process.env.AGENT_MAX_RUN_SECONDS = String(maxRunSeconds);
  process.env.SPARK_TASK_MAX_ROUNDS = "0";
  const p = parent(s), pending = dispatchCodingWorker(task, p.context);
  await waitFor(() => arrived);
  const child = codingChildren(p.entry.run.id)[0], active = globalThis.sparkChatRuns.get(child.id);
  assert.ok(active);
  if (maxRunSeconds === 0) assert.equal(active.remainingMs(), Infinity);
  else assert.ok(active.remainingMs() > (maxRunSeconds - 10) * 1000 && active.remainingMs() <= maxRunSeconds * 1000, "Child shares the configured task allowance rather than a hidden five-minute cap");
  assert.equal(taskContext(child.id).roundLimit, 0);
  assert.equal(taskContext(child.id).roundsRemaining, null);
  const stopped = assert.rejects(pending, /stopp|abort/i);
  stopRun(p.entry.run.id); await stopped;
  assert.equal(getRun(child.id).status, "stopped");
  assert.equal(s.provider.requests.length, 1, "Stop does not create a replacement worker or request");
});

test("a coding worker can finish more than twelve tool rounds without consuming the parent's review reserve", async () => {
  let n = 0;
  const s = await setup((_body, response) => {
    const index = n++;
    reply(response, index < 12 ? { calls: [{ name: "read_file", args: { path: `reference-${index}.txt` } }] }
      : index === 12 ? { calls: [{ name: "write_file", args: { path: "sort.cjs", content: source } }] }
      : { content: "Numeric sort fixed after inspecting the twelve supplied references." });
  });
  for (let i = 0; i < 12; i++) writeFileSync(join(s.root, `reference-${i}.txt`), `Reference ${i}: independent fixture content ${i * 17}.`);
  const p = parent(s);
  await dispatchCodingWorker(task, p.context);
  assert.equal(codingChildren(p.entry.run.id)[0].status, "completed");
  assert.equal(readFileSync(join(s.root, "sort.cjs"), "utf8"), source);
  assert.equal(n, 14);
  assert.ok(taskContext(p.entry.run.id).roundsRemaining >= 4);
});

test("a legacy frozen placeholder cannot dispatch a worker to manufacture a wrapper", { skip: process.platform !== "win32" }, async () => {
  const s = await setup(), p = parent(s, { checks: false });
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id, [
    { kind: "file_exists", target: "sort.cjs", description: "Output exists" },
    { kind: "command", target: "spark-missing-browser-check-fixture manual verification steps", description: "Real UI behavior" },
  ]));
  markTaskAction(p.entry.run.id);
  const original = JSON.stringify(getAgentState(p.conv.id).contract);
  await assert.rejects(dispatchCodingWorker(task, p.context), /contract has command checks.*revise_checks.*No worker was started/s);
  assert.equal(codingChildren(p.entry.run.id).length, 0);
  assert.equal(s.provider.requests.length, 0);
  assert.equal(JSON.stringify(getAgentState(p.conv.id).contract), original);
});

test("coding worker browser events and snapshots keep child session ownership in the verified parent chat", async () => {
  let step = 0, releaseWorker;
  const s = await setup((body, response) => {
    assert.equal(body.model, "worker-model");
    if (++step === 1) reply(response, { calls: [{ name: "write_file", args: { path: "sort.cjs", content: source } }, { name: "browser", args: { action: "open", url: "fixture.html" } }] });
    else releaseWorker = () => reply(response, { content: "Updated the sort and opened the page." });
  });
  writeFileSync(join(s.root, "fixture.html"), "<p>Browser fixture</p>");
  const bridge = installFakeBrowser({ pages: { "fixture.html": { title: "Browser fixture", text: "Browser fixture", elements: [] } } });
  cleanup.push(() => bridge.uninstall());
  const p = parent(s), events = [];
  const pending = dispatchCodingWorker(task, { ...p.context, emit: event => events.push(event) });
  try {
    await waitFor(() => releaseWorker);
    const child = codingChildren(p.entry.run.id)[0];
    const expected = { conversationId: child.conversation_id, runId: child.id, parent: { conversationId: p.conv.id, runId: p.entry.run.id } };
    assert.deepEqual(events.filter(event => event.type === "browser_view"), [{ type: "browser_view", ...expected }]);
    assert.ok(bridge.calls.every(call => call.session === child.id));
    const snapshot = await (await conversationSnapshot(new Request(`http://localhost/api/conversations/${p.conv.id}`), { params: Promise.resolve({ id: p.conv.id }) })).json();
    assert.deepEqual(snapshot.browserView, { kind: "browser", ...expected }, "returning to the parent discovers the running child's view");
    const unrelated = createConversation("Unrelated");
    const other = await (await conversationSnapshot(new Request(`http://localhost/api/conversations/${unrelated.id}`), { params: Promise.resolve({ id: unrelated.id }) })).json();
    assert.equal(other.browserView, undefined);
  } finally { releaseWorker?.(); await pending; }
  const ended = await (await conversationSnapshot(new Request(`http://localhost/api/conversations/${p.conv.id}`), { params: Promise.resolve({ id: p.conv.id }) })).json();
  assert.equal(ended.browserView, undefined, "a finished child's closed session is not restored");
});

test("ordinary coding-word chat keeps end-of-run Jev; N/A requires a persisted coding task", async () => {
  const s = await setup((body, response) => body.questions
    ? response.end(JSON.stringify(jevAnswers(body))) : reply(response, { content: "Numeric sorting compares numbers rather than their string representations." }));
  enableJev(s.provider);
  const p = parent(s, { pin: false, checks: false });
  assert.equal(codingReviewApplicability(p.entry.run.id), undefined);
  assert.ok(!availableTools(s.main, p.conv.id).some(tool => tool.function.name === "review_answer"));
  await assert.rejects(executeTool("review_answer", {}, p.context), /Unknown tool review_answer/i);
  const result = await executeRun(p.entry);
  assert.equal(result.run.status, "completed", result.run.error);
  const receipt = JSON.parse(result.run.receipt);
  assert.equal(receipt.jevReview, undefined); assert.ok(receipt.semanticReview); assert.ok(getJudgment(p.entry.run.id));
  assert.ok(s.provider.requests.some(body => body.questions?.addresses_request), "ordinary tasks still call the end-of-run reviewer");
  assert.ok(listMessages(p.conv.id).some(row => row.name === "review_answer"));
});

test("coding applicability preserves historical judgments and does not exempt unrelated research children", async () => {
  const s = await setup(), p = parent(s);
  assert.deepEqual(codingReviewApplicability(p.entry.run.id), codingNA);
  const conv = createConversation("Read-only research", "coder");
  const child = beginRun(conv.id, s.root, "test", "worker-model", undefined, { parentRunId: p.entry.run.id, botId: "coder" });
  cleanup.push(() => child.dispose());
  db().prepare("INSERT INTO delegated_runs VALUES (?,?,?)").run(child.run.id, p.entry.run.id, "Research child");
  assert.equal(codingReviewApplicability(child.run.id), undefined);
  assert.equal(buildReceipt(child.run.id).jevReview, undefined);
  const historical = { status: "concern", detail: "A stored historical concern.", coverage: "full", judgments: {} };
  saveJudgment(p.entry.run.id, "historical", {}, historical);
  const receipt = buildReceipt(p.entry.run.id);
  assert.deepEqual(receipt.semanticReview, historical); assert.equal(receipt.jevReview, undefined);
  assert.equal(receiptReviewSummary(receipt).label, "Jev: concern found");
});

test("coding opt-in and config are explicit; ordinary and research workers cannot dispatch writes", async () => {
  const s = await setup(), p = parent(s, { pin: false });
  assert.deepEqual(codingOrchestrationConfig(), { orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 1, autoRouting: true });
  assert.ok(!availableTools(s.main, p.conv.id).some(t => t.function.name === "dispatch_coding_worker"));
  assert.ok(availableTools(s.main, p.conv.id).some(t => t.function.name === "write_file"));
  assert.equal(buildReceipt(p.entry.run.id).codingWorkers, undefined);
  await assert.rejects(dispatchCodingWorker(task, p.context), /explicitly enabled/);
  pinCodingConfig(p.entry.run.id, prepareCodingConfig());
  assert.ok(availableTools(s.main, p.conv.id).some(t => t.function.name === "dispatch_coding_worker"));
  assert.ok(!availableTools(s.main, p.conv.id).some(t => t.function.name === "handoff_to_bot"));
  assert.ok(!availableTools(s.main, p.conv.id).some(t => ["write_file", "edit_file"].includes(t.function.name)));
  await assert.rejects(executeTool("write_file", { path: "forbidden.txt", content: "no" }, p.context), /coding coordinator cannot/i);
  await assert.rejects(executeTool("edit_file", { path: "sort.cjs", old_text: ".sort()", new_text: ".sort((a,b)=>a-b)" }, p.context), /coding coordinator cannot/i);
  assert.equal(existsSync(join(s.root, "forbidden.txt")), false);
  assert.match(readFileSync(join(s.root, "sort.cjs"), "utf8"), /\.sort\(\)/);
  assert.equal(taskContext(p.entry.run.id).actionsStarted, false);
  await assert.rejects(asWorker(() => executeTool("write_file", { path: "forbidden.txt", content: "no" }, p.context)), /read and search/);
  await assert.rejects(asWorker(() => executeTool("dispatch_coding_worker", task, p.context)), /read and search/);
  for (const name of ["delegate_tasks", "dispatch_coding_worker", "handoff_to_bot", "set_task_contract", "memory"]) assert.ok(!asCodingWorker(() => availableTools(undefined, p.conv.id)).some(t => t.function.name === name));
  await assert.rejects(executeTool("handoff_to_bot", { bot_id: "coder", reason: "Take over" }, p.context), /coding coordinator cannot/i);
  assert.throws(() => saveCodingOrchestrationConfig({ orchestratorBotId: "missing", workerBotId: "coder", maxRepairs: 1 }), /no longer exists/);
  assert.throws(() => saveCodingOrchestrationConfig({ orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 3 }), /zero to two/);
  assert.equal(s.provider.requests.length, 0);
});

test("ordinary chat keeps the main bot's direct write and edit tools executable", async () => {
  const s = await setup(), p = parent(s, { pin: false, checks: false });
  const names = availableTools(s.main, p.conv.id).map(tool => tool.function.name);
  assert.ok(names.includes("write_file")); assert.ok(names.includes("edit_file")); assert.ok(!names.includes("dispatch_coding_worker"));
  await executeTool("write_file", { path: "ordinary.txt", content: "first version" }, p.context);
  await executeTool("edit_file", { path: "ordinary.txt", old_text: "first", new_text: "second" }, p.context);
  assert.equal(readFileSync(join(s.root, "ordinary.txt"), "utf8"), "second version");
  assert.equal(codingTask(p.entry.run.id), null); assert.equal(codingChildren(p.entry.run.id).length, 0);
  assert.equal(s.provider.requests.length, 0);
});

test("command checks block coding dispatch until replaced with revise_checks; the coordinator cannot add new ones", async () => {
  const s = await setup(goodWorker()), p = parent(s, { checks: false });
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id, [legacyCommand]));
  await assert.rejects(dispatchCodingWorker(task, p.context), /contract has command checks.*revise_checks.*No worker was started/s);
  assert.equal(taskContext(p.entry.run.id).actionsStarted, false);
  assert.equal(codingChildren(p.entry.run.id).length, 0); assert.equal(s.provider.requests.length, 0);
  const commandRefused = result => assert.match(result.notSaved?.[0]?.problems.join(" ") ?? "", /command checks are not available in this role/);
  commandRefused((await executeTool("revise_checks", { checks: [{ requirement: "r1", ...legacyCommand }] }, p.context)).result);
  const replaced = (await executeTool("revise_checks", { checks: [{ check: "c1", reason: "The coordinator proves behavior with the project test pinned at handoff, not a command.", ...sortCheck }] }, p.context)).result;
  assert.equal(replaced.saved, true, JSON.stringify(replaced));
  const checks = getAgentState(p.conv.id).contract.checks;
  assert.deepEqual(checks.filter(check => check.kind === "command").map(check => check.state), ["superseded"], "The replaced command stays visible, never active");
  assert.ok(checks.some(check => check.kind === "file_exists" && check.state === "active" && check.replaces === "c1"));
  assert.equal((await dispatchCodingWorker(task, p.context)).result.status, "completed");
  const replay = (await executeTool("set_task_contract", contractArgs([sortCheck, legacyCommand]), p.context)).result;
  commandRefused(replay);
  assert.equal(replay.saved, false);
  assert.deepEqual(getAgentState(p.conv.id).contract.checks, checks);
});

test("parent image preparation starts the work; replaying the contract is idempotent and changed requirements are refused", async () => {
  const worker = goodWorker(); let images = 0;
  const imageBytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#446688" } }).png().toBuffer();
  const s = await setup((body, response, count, request) => {
    if (request.url.endsWith("/images/generations")) {
      images++;
      response.end(JSON.stringify({ data: [{ b64_json: imageBytes.toString("base64") }] }));
    } else worker(body, response, count, request);
  });
  process.env.IMAGE_GENERATOR_ENDPOINT = "test";
  const p = parent(s);
  const frozen = JSON.stringify(getAgentState(p.conv.id).contract);
  await assert.rejects(executeTool("run_command", { command: "Set-Content should-not-exist.txt changed" }, p.context), /coding coordinator cannot/i);
  assert.equal(existsSync(join(s.root, "should-not-exist.txt")), false);
  assert.equal(taskContext(p.entry.run.id).actionsStarted, false, "A refused command does not start the work");
  assert.deepEqual(operationsForRun(p.entry.run.id), []);
  const image = await executeTool("generate_image", { prompt: "Create the requested brand image before the website phase." }, p.context);
  assert.equal(images, 1); assert.equal(existsSync(join(s.root, image.result.path)), true);
  assert.equal(taskContext(p.entry.run.id).actionsStarted, true);
  const frozenVersion = taskContext(p.entry.run.id).contractVersion;
  assert.equal((await executeTool("set_task_contract", contractArgs(), p.context)).result.saved, false);
  assert.equal(taskContext(p.entry.run.id).contractVersion, frozenVersion, "Replaying identical criteria is an idempotent acknowledgement");
  await assert.rejects(executeTool("set_task_contract", { ...contractArgs(), objective: "Replace the frozen goal" }, p.context), /requirements are fixed.*revise_checks.*Nothing was saved/s);
  assert.equal((await dispatchCodingWorker(task, p.context)).result.status, "completed");
  assert.equal(codingChildren(p.entry.run.id).length, 1);
  assert.equal(readFileSync(join(s.root, "sort.cjs"), "utf8"), source);
  assert.equal(JSON.stringify(getAgentState(p.conv.id).contract), frozen, "Image preparation and worker preserve the original checks");
});

test("a parent arbitrary command is unavailable regardless of expected outputs", async () => {
  const s = await setup(), p = parent(s);
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id, []));
  await assert.rejects(executeTool("run_command", { command: "Set-Content should-not-exist.txt changed" }, p.context), /coding coordinator cannot/i);
  assert.equal(taskContext(p.entry.run.id).actionsStarted, false);
  assert.equal(existsSync(join(s.root, "should-not-exist.txt")), false);
  assert.deepEqual(operationsForRun(p.entry.run.id), []);
});

test("a frozen command-only task without recorded artifact scope reports the actual blocker", async () => {
  const s = await setup(), p = parent(s);
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id, [legacyCommand]));
  markTaskAction(p.entry.run.id);
  await assert.rejects(dispatchCodingWorker(task, p.context), /contract has command checks.*revise_checks/s);
  assert.equal(codingChildren(p.entry.run.id).length, 0); assert.equal(s.provider.requests.length, 0);
});

test("a legacy command-only coding task cannot regain parent executable strings through Continue", async () => {
  const s = await setup(goodWorker()), p = parent(s);
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id, [legacyCommand]));
  // Persist the state an older build allowed: a frozen command-only contract and a completed worker write.
  const conv = createConversation("Earlier coding worker", "coder");
  const child = beginRun(conv.id, s.root, "test", "worker-model", undefined, { parentRunId: p.entry.run.id, botId: "coder" });
  cleanup.push(() => child.dispose());
  db().prepare("INSERT INTO delegated_runs VALUES (?,?,?)").run(child.run.id, p.entry.run.id, "Earlier worker");
  codingStore().prepare("INSERT INTO coding_workers VALUES (?,?,?,1)").run(child.run.id, taskContext(p.entry.run.id).taskId, p.entry.run.id);
  const original = readWorkspaceFile("sort.cjs", s.root);
  addMessage(conv.id, "tool", JSON.stringify({ path: original.path, sha256: original.sha256, verified: true }), { name: "write_file", runId: child.run.id, state: "done" });
  markTaskAction(child.run.id); finishRun(child.run.id, "completed"); child.dispose();
  finishRun(p.entry.run.id, "needs_review"); p.entry.dispose();
  const resumed = parent(s, { conversation: p.conv, pin: false, checks: false, resume: true });
  assert.equal(taskContext(resumed.entry.run.id).actionsStarted, true);
  await assert.rejects(dispatchCodingWorker(task, resumed.context), /contract has command checks.*revise_checks/s);
  assert.equal(codingChildren(resumed.entry.run.id).length, 1);
  assert.match(codingReviewGap(resumed.entry.run.id), /sort.cjs/);
});

test("need-worker reminder does not consume parent source-review recovery after hash-only verification", async () => {
  let m = 0, w = 0;
  const s = await setup((body, response) => {
    if (body.model === "worker-model") return reply(response, ++w === 1 ? { calls: [{ name: "write_file", args: { path: "sort.cjs", content: source } }] } : { content: "Worker checks pass." });
    assert.ok(!body.tools?.some(tool => ["write_file", "edit_file"].includes(tool.function.name)));
    const actions = [
      { content: "The coding task is complete." },
      { calls: [{ name: "dispatch_coding_worker", args: task }] },
      { calls: [{ name: "run_command", args: { command: 'node -e "console.log(require(\'node:crypto\').createHash(\'sha256\').update(require(\'node:fs\').readFileSync(\'sort.cjs\')).digest(\'hex\'))"' } }, { name: "verify_task", args: {} }] },
      { content: "Worker reports success. I checked the hash and will run the final checks." },
      { calls: [{ name: "read_file", args: { path: "sort.cjs" } }, { name: "verify_task", args: {} }] },
      { content: "I read the worker's current source and the original numeric test passed." },
    ];
    reply(response, actions[m++] ?? { content: "Unexpected extra response." });
  });
  const p = parent(s), events = [];
  const result = await executeRun(p.entry, event => events.push(event));
  assert.equal(result.run.status, "completed", result.run.error);
  assert.equal(m, 6);
  const rows = listMessages(p.conv.id), checks = rows.filter(row => row.name === "verify_task");
  assert.equal(checks.length, 2);
  assert.equal(checks[0].state, "error"); assert.match(checks[0].content, /Coding review incomplete:.*read_file/);
  assert.equal(checks[1].state, "done");
  assert.equal(events.filter(event => event.type === "replace_reply").length, 0);
  assert.deepEqual(events.filter(event => event.type === "correction").map(event => event.reason.match(/^(?:The worker's result has not been reviewed yet: )?(No coding worker has run|The main bot must read)/)?.[1]),
    ["No coding worker has run", "The main bot must read"], "Each distinct unfinished state is pointed out on its own");
  assert.equal(rows.filter(row => row.role === "assistant" && row.state === "rejected").length, 0);
  assert.ok(result.answer.endsWith(rows.filter(row => row.role === "assistant" && row.state === "done" && row.content).at(-1).content));
  assert.equal(codingReviewState(p.entry.run.id, true), null);
});

test("repeated missing source review retains the final blocker text with needs_review", async () => {
  let m = 0, w = 0;
  const blocker = "The worker finished, but I have not inspected the current source. The independent review is unfinished.";
  const s = await setup((body, response) => {
    if (body.model === "worker-model") return reply(response, ++w === 1 ? { calls: [{ name: "write_file", args: { path: "sort.cjs", content: source } }] } : { content: "Worker checks pass." });
    reply(response, ++m === 1 ? { calls: [{ name: "dispatch_coding_worker", args: task }] } : { content: blocker });
  });
  const p = parent(s), events = [];
  const result = await executeRun(p.entry, event => events.push(event));
  assert.equal(result.run.status, "needs_review");
  assert.match(result.run.error, /^The worker's result has not been reviewed yet: .*read_file.*The task is unfinished: the same state was reported again/);
  assert.ok(result.answer.endsWith(blocker)); assert.equal(m, 4, "The same unfinished state is pointed out twice, then the run ends");
  assert.equal(events.filter(event => event.type === "replace_reply").length, 0);
  assert.equal(events.filter(event => event.type === "correction" && event.reason.startsWith("The worker's result has not been reviewed yet:")).length, 3);
  const final = listMessages(p.conv.id).filter(row => row.role === "assistant" && row.content).at(-1);
  assert.equal(final.state, "done"); assert.equal(final.content, blocker);
});

test("explicit post-worker verify refuses before approval, while no-child baseline and Continue prologue still run", async () => {
  const s = await setup(goodWorker()), p = parent(s);
  writeFileSync(join(s.root, "sort.cjs"), source);
  const baseline = (await executeTool("verify_task", {}, p.context)).result;
  assert.equal(baseline.checksPassed, true, "Scoped baseline verification before dispatch stays available");
  assert.equal(baseline.passed, false, "No worker handoff means the existing project behavior check has not run");
  assert.equal(baseline.acceptanceCoverage.requirements[0].state, "unverified");
  await dispatchCodingWorker(task, p.context);
  setSetting("harness.settings", JSON.stringify({ approvalMode: "ask", contextTokens: 65536, maxRunSeconds: 60, typeSafeEnabled: false }));
  const before = db().prepare("SELECT count(*) n FROM tool_operations WHERE run_id=?").get(p.entry.run.id).n;
  await assert.rejects(executeTool("verify_task", {}, p.context), /Coding review incomplete:.*read_file/);
  assert.deepEqual(pendingApprovals(p.conv.id), []);
  assert.equal(db().prepare("SELECT count(*) n FROM tool_operations WHERE run_id=?").get(p.entry.run.id).n, before);
  assert.equal(getAgentState(p.conv.id).verification, null);
  setSetting("harness.settings", JSON.stringify({ approvalMode: "auto", contextTokens: 65536, maxRunSeconds: 60, typeSafeEnabled: false }));
  finishRun(p.entry.run.id, "needs_review"); p.entry.dispose(); releaseWorkspaceWriter(p.entry.run.id);
  const resumed = parent(s, { conversation: p.conv, pin: false, checks: false, resume: true });
  assert.equal((await executeTool("verify_task", {}, { ...resumed.context, verificationIntent: "resume" })).result.passed, true);
  await assert.rejects(executeTool("verify_task", {}, resumed.context), /Coding review incomplete:.*read_file/);
});

test("explicit file outputs repair a legacy worker directory before source review without bypassing it", async () => {
  const s = await setup(goodWorker()), p = parent(s);
  await dispatchCodingWorker(task, p.context);
  const child = codingChildren(p.entry.run.id)[0];
  mkdirSync(join(s.root, "assets"));
  writeFileSync(join(s.root, "assets", "notes.txt"), "Delivered asset documentation\n");
  declareRunArtifacts(child.id, s.root, ["assets"], "run_command");
  const frozen = structuredClone(getAgentState(p.conv.id).contract);
  await assert.rejects(executeTool("verify_task", { outputs: ["sort.cjs", "assets/notes.txt"] }, p.context), /Coding review incomplete:.*read_file/);
  assert.ok(!registeredArtifacts(p.entry.run.id, true).some(row => row.path === "assets"));
  assert.ok(registeredArtifacts(p.entry.run.id, true).some(row => row.path === "assets/notes.txt" && row.sha256));
  assert.deepEqual(getAgentState(p.conv.id).contract, frozen);
  assert.equal(getAgentState(p.conv.id).verification, null);
  for (const path of ["sort.cjs", "assets/notes.txt"]) addMessage(p.conv.id, "tool", JSON.stringify(readWorkspaceFile(path, s.root)),
    { name: "read_file", runId: p.entry.run.id, state: "done" });
  assert.equal((await executeTool("verify_task", {}, p.context)).result.passed, true);
});

// Live ABYSS run, 2026-11-10: the coordinator first checked file_exists "abyss-demo/images/" and later replaced it with
// the image itself. The review gate still read the replaced check, called the folder "unreadable" and refused every
// verify_task for half an hour.
test("verification and review read one list of deliverables: a replaced check counts nowhere, and a folder is refused when written", async () => {
  const s = await setup(goodWorker()), p = parent(s, { checks: false });
  // Saved directly, as a contract from an older build could be; the tool now refuses a folder target when it is written.
  const folderCheck = { kind: "file_exists", target: "assets", description: "Asset folder" };
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id, [sortCheck, folderCheck]));
  mkdirSync(join(s.root, "assets")); writeFileSync(join(s.root, "assets", "notes.txt"), "Delivered asset documentation\n");
  await dispatchCodingWorker(task, p.context);
  for (const path of ["sort.cjs", "assets/notes.txt"]) addMessage(p.conv.id, "tool", JSON.stringify(readWorkspaceFile(path, s.root)),
    { name: "read_file", runId: p.entry.run.id, state: "done" });
  const blocked = codingReviewState(p.entry.run.id);
  assert.equal(blocked.phase, "blocked");
  assert.match(blocked.reason, /Cannot verify assets: it is a folder, and deliverables and checks name files/);
  await assert.rejects(executeTool("verify_task", { outputs: ["sort.cjs", "assets/notes.txt"] }, p.context), /it is a folder/);
  await executeTool("revise_checks", { checks: [{ check: "c2", reason: "Check the delivered file, not its folder.", kind: "file_exists", target: "assets/notes.txt" }] }, p.context);
  assert.equal(codingReviewState(p.entry.run.id), null, "the replaced folder check is not a deliverable any more");
  assert.equal((await executeTool("verify_task", { outputs: ["sort.cjs", "assets/notes.txt"] }, p.context)).result.passed, true);
  const folder = (await executeTool("revise_checks", { checks: [{ requirement: "r1", kind: "file_exists", target: "assets/" }] }, p.context)).result;
  assert.equal(folder.saved, false);
  assert.match(JSON.stringify(folder.notSaved), /name the file, not the folder assets\//, "a folder target is refused when it is written");
  const existing = (await executeTool("revise_checks", { checks: [{ requirement: "r1", kind: "file_contains", target: "assets", expected: "x" }] }, p.context)).result;
  assert.match(JSON.stringify(existing.notSaved), /name the file, not the folder assets/, "an existing folder is refused without a trailing slash too");
});

// Audit 2026-11-11: a sound file among the deliverables had to be "read with read_file", which refuses binary files, so
// verify_task stayed refused and the run ended as needs_review however many times it was continued.
test("the review asks for reads only of files read_file can show", async () => {
  const s = await setup(goodWorker()), p = parent(s, { checks: false });
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id, [sortCheck,
    { kind: "file_exists", target: "click.wav", description: "Click sound" }, { kind: "file_exists", target: "legacy.txt", description: "Legacy notes" }]));
  writeFileSync(join(s.root, "click.wav"), Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x01, 0x00]));
  writeFileSync(join(s.root, "legacy.txt"), Buffer.from([0x50, 0xf8, 0xed, 0x6c, 0x69, 0x9a]));
  await dispatchCodingWorker(task, p.context);
  const asked = codingReviewState(p.entry.run.id).reason;
  assert.match(asked, /read_file: sort\.cjs\. /, "only the readable source is asked for");
  assert.doesNotMatch(asked, /click\.wav|legacy\.txt/);
  addMessage(p.conv.id, "tool", JSON.stringify(readWorkspaceFile("sort.cjs", s.root)), { name: "read_file", runId: p.entry.run.id, state: "done" });
  assert.equal(codingReviewState(p.entry.run.id), null);
  assert.equal((await executeTool("verify_task", {}, p.context)).result.passed, true);
});

test("a stopped owner cannot rewrite legacy output declarations", async () => {
  const s = await setup(goodWorker()), p = parent(s);
  mkdirSync(join(s.root, "assets")); writeFileSync(join(s.root, "assets", "notes.txt"), "Asset\n");
  declareRunArtifacts(p.entry.run.id, s.root, ["assets"], "run_command");
  const before = registeredArtifacts(p.entry.run.id, true);
  stopRun(p.entry.run.id);
  await assert.rejects(executeTool("verify_task", { outputs: ["assets/notes.txt"] }, p.context));
  assert.deepEqual(registeredArtifacts(p.entry.run.id, true), before);
});

test("image artifact review requires parent pixels of the current version while source review remains strict", async () => {
  let workerRound = 0;
  const s = await setup((_body, response) => reply(response, ++workerRound === 1
    ? { calls: [{ name: "write_file", args: { path: "sort.cjs", content: source } }] }
    : workerRound === 2 ? { calls: [{ name: "view_image", args: { path: "assets/hero.png" } }] }
    : { content: "Sort changed; image viewed." })), p = parent(s);
  const imagePath = "assets/hero.png"; mkdirSync(join(s.root, "assets"));
  const paint = color => sharp({ create: { width: 8, height: 8, channels: 3, background: color } }).png().toFile(join(s.root, imagePath));
  await paint("#345678");
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id, [sortCheck,
    { kind: "file_exists", target: imagePath, description: "Brand image is available to the site" }]));
  const saveView = async (context = p.context, pixels = true) => {
    const outcome = await executeTool("view_image", { path: imagePath }, context);
    const row = addMessage(context.conversationId, "tool", JSON.stringify(outcome.result), { runId: context.runId, name: "view_image", state: "done" });
    if (pixels) for (const image of outcome.images) addAttachment(row.id, image);
    return { row, outcome };
  };
  await saveView();
  await paint("#456789"); // Earlier parent pixels do not review this new version; worker pixels cannot replace them.
  await new Promise(resolve => setTimeout(resolve, 5));
  await dispatchCodingWorker(task, p.context);
  const child = codingChildren(p.entry.run.id)[0];
  assert.ok(listMessages(child.conversation_id).some(row => row.name === "view_image" && row.state === "done"), "Worker inspected the actual image before completing");
  const metadataOnly = await saveView(p.context, false);
  let review = codingReviewState(p.entry.run.id);
  assert.match(review.reason, /read_file: sort\.cjs/);
  assert.match(review.reason, /view_image: assets\/hero\.png/);
  assert.ok(!review.reason.includes("read_file: assets/hero.png"));
  for (const image of metadataOnly.outcome.images) addAttachment(metadataOnly.row.id, image);
  review = codingReviewState(p.entry.run.id);
  assert.match(review.reason, /read_file: sort\.cjs/);
  assert.ok(!review.reason.includes("view_image:"), "Fresh parent pixels satisfy only the binary image requirement");
  addMessage(p.conv.id, "tool", JSON.stringify(readWorkspaceFile("sort.cjs", s.root)), { name: "read_file", runId: p.entry.run.id, state: "done" });
  assert.equal(codingReviewState(p.entry.run.id), null);
  await paint("#987654");
  assert.match(codingReviewState(p.entry.run.id).reason, /view_image: assets\/hero\.png/, "Changing the file invalidates the earlier pixel evidence");
  await saveView();
  assert.equal(codingReviewState(p.entry.run.id), null);
  assert.equal((await executeTool("verify_task", {}, p.context)).result.passed, true);
  assert.equal(codingReviewState(p.entry.run.id, true), null);
  // A subsequent worker which leaves these exact bytes alone does not erase
  // the owner's already recorded review; a new image version still does.
  await dispatchCodingWorker(task, p.context);
  assert.equal(codingReviewState(p.entry.run.id), null);
  await paint("#123456");
  assert.match(codingReviewState(p.entry.run.id).reason, /view_image: assets\/hero\.png/);
});

test("after Continue the main bot's earlier reads and views count while the files are as it saw them", async () => {
  // Live run 2026-11-12: each Continue asked for the page's 570 lines, the narration and three unchanged images again.
  const s = await setup(goodWorker()), p = parent(s);
  const imagePath = "assets/hero.png"; mkdirSync(join(s.root, "assets"));
  await sharp({ create: { width: 8, height: 8, channels: 3, background: "#345678" } }).png().toFile(join(s.root, imagePath));
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id, [sortCheck, { kind: "file_exists", target: imagePath, description: "Brand image is available to the site" }]));
  await dispatchCodingWorker(task, p.context);
  assert.match(codingReviewState(p.entry.run.id).reason, /read_file: sort\.cjs.*view_image: assets\/hero\.png/s);
  addMessage(p.conv.id, "tool", JSON.stringify(readWorkspaceFile("sort.cjs", s.root)), { name: "read_file", runId: p.entry.run.id, state: "done" });
  const view = await executeTool("view_image", { path: imagePath }, p.context);
  const row = addMessage(p.conv.id, "tool", JSON.stringify(view.result), { runId: p.entry.run.id, name: "view_image", state: "done" });
  for (const image of view.images) addAttachment(row.id, image);
  assert.equal(codingReviewState(p.entry.run.id), null);
  // The run ends, on a model server's error say, and the task is continued in a new run of the same chat.
  finishRun(p.entry.run.id, "failed"); p.entry.dispose(); releaseWorkspaceWriter(p.entry.run.id);
  const resumed = parent(s, { conversation: p.conv, pin: false, checks: false, resume: true });
  assert.equal(codingReviewState(resumed.entry.run.id), null, "nothing changed since the main bot read the source and viewed the image");
  // What changed since is asked for again, and only that.
  writeFileSync(join(s.root, "sort.cjs"), `${source}// changed outside the task\n`);
  const gap = codingReviewState(resumed.entry.run.id);
  assert.match(gap.reason, /read_file: sort\.cjs/); assert.ok(!gap.reason.includes("view_image"));
  // Another chat's reads never count: a worker's own look at the file is not the main bot's.
  const child = codingChildren(resumed.entry.run.id)[0];
  addMessage(child.conversation_id, "tool", JSON.stringify(readWorkspaceFile("sort.cjs", s.root)), { name: "read_file", runId: child.id, state: "done" });
  assert.match(codingReviewState(resumed.entry.run.id).reason, /read_file: sort\.cjs/);
});

test("browser evidence does not require redundant source review, while generated art and requested screenshots still require fresh parent pixels", async () => {
  const s = await setup(goodWorker()), p = parent(s);
  const incidental = "assets/capture.png", requested = "assets/requested.png", generated = "screenshots/browser-generated.png";
  mkdirSync(join(s.root, "assets")); mkdirSync(join(s.root, "screenshots"));
  for (const path of [incidental, requested, generated]) {
    await sharp({ create: { width: 8, height: 8, channels: 3, background: "#345678" } }).png().toFile(join(s.root, path));
  }
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id, [sortCheck,
    { kind: "file_exists", target: requested, description: "Requested screenshot deliverable" }]));
  await dispatchCodingWorker(task, p.context);
  const child = codingChildren(p.entry.run.id)[0];
  // Preserve the producers recorded by actual tool results; identical image formats and misleading
  // names must not determine which files are product outputs and which are browser observations.
  recordRunArtifacts(child.id, s.root, [incidental, requested], "browser");
  recordRunArtifacts(child.id, s.root, [generated], "generate_image");
  const provenance = registeredArtifacts(child.id);
  assert.deepEqual(codingArtifactPaths(p.entry.run.id).sort(), [generated, "sort.cjs"].sort());
  addMessage(p.conv.id, "tool", JSON.stringify(readWorkspaceFile("sort.cjs", s.root)), { name: "read_file", runId: p.entry.run.id, state: "done" });
  let review = codingReviewState(p.entry.run.id);
  assert.match(review.reason, /assets\/requested\.png/);
  assert.match(review.reason, /screenshots\/browser-generated\.png/);
  assert.ok(!review.reason.includes(incidental), "Incidental browser captures remain evidence rather than creating another product review");
  for (const path of [generated, requested]) {
    const outcome = await executeTool("view_image", { path }, p.context);
    const row = addMessage(p.conv.id, "tool", JSON.stringify(outcome.result), { name: "view_image", runId: p.entry.run.id, state: "done" });
    for (const image of outcome.images) addAttachment(row.id, image);
  }
  assert.equal(codingReviewState(p.entry.run.id), null);
  assert.deepEqual(registeredArtifacts(child.id), provenance, "Filtering review obligations cannot delete or rewrite retained browser provenance");
  assert.ok(provenance.filter(row => row.producer === "browser").every(row => row.bytes > 0 && /^[a-f0-9]{64}$/.test(row.sha256)));
  assert.equal((await executeTool("verify_task", {}, p.context)).result.passed, true);
  assert.equal(codingReviewState(p.entry.run.id, true), null);
});

test("a large artifact the main bot has seen is reviewed where the worker changed it, and read whole again when the change is not accounted for", async () => {
  // Audit 2026-10-21: re-reading large single-file demos whole after every worker pass cost 50k+ tokens a review cycle.
  const lines = Array.from({ length: 1000 }, (_, index) => `// line ${index + 1}`);
  lines[0] = "module.exports = values => [...values].sort((a,b) => a-b);";
  let w = 0;
  const s = await setup((_body, response) => reply(response, ++w === 1 ? { calls: [{ name: "edit_file", args: { path: "sort.cjs", old_text: "// line 500\n", new_text: "// line 500, reviewed\n" } }] } : { content: "Edited one comment." }));
  writeFileSync(join(s.root, "sort.cjs"), `${lines.join("\n")}\n`);
  const p = parent(s);
  const read = (start, count) => addMessage(p.conv.id, "tool", JSON.stringify(readWorkspaceFile("sort.cjs", s.root, start, count)), { name: "read_file", runId: p.entry.run.id, state: "done" });
  read(1, 2000);
  await new Promise(resolve => setTimeout(resolve, 5));
  await dispatchCodingWorker(task, p.context);
  assert.equal(readFileSync(join(s.root, "sort.cjs"), "utf8").split("\n")[499], "// line 500, reviewed");
  const gap = codingReviewState(p.entry.run.id);
  assert.equal(gap.phase, "read"); assert.match(gap.reason, /sort\.cjs \(missing lines 469-530\)/, "the changed line and 30 on either side, not 1-1001");
  read(460, 80);
  assert.equal(codingReviewState(p.entry.run.id), null, "those lines read after the worker are the review");
  // A change no recorded edit explains (a command, say) cannot be narrowed down: the whole file again.
  writeFileSync(join(s.root, "sort.cjs"), readFileSync(join(s.root, "sort.cjs"), "utf8").replace("// line 10\n", "// line ten\n"));
  assert.match(codingReviewState(p.entry.run.id).reason, /with read_file: sort\.cjs\. Read all missing lines/);
});

test("the handback names what the review needs as read_file calls, and reading exactly those is the review", async () => {
  // Audit 2026-11-11 (D4): the main bot learned the lines from a refused verify_task, one refusal after another.
  const lines = Array.from({ length: 1000 }, (_, index) => `// line ${index + 1}`);
  lines[0] = "module.exports = values => [...values].sort((a,b) => a-b);";
  let w = 0;
  const s = await setup((_body, response) => reply(response, [
    { calls: [{ name: "edit_file", args: { path: "sort.cjs", old_text: "// line 500\n", new_text: "// line 500, reviewed\n" } }] }, { content: "Edited one comment." },
    { content: "Nothing to change." },
  ][w++]));
  writeFileSync(join(s.root, "sort.cjs"), `${lines.join("\n")}\n`);
  const p = parent(s);
  const read = (start, count) => addMessage(p.conv.id, "tool", JSON.stringify(readWorkspaceFile("sort.cjs", s.root, start, count)), { name: "read_file", runId: p.entry.run.id, state: "done" });
  read(1, 2000);
  await new Promise(resolve => setTimeout(resolve, 5));
  const handback = (await dispatchCodingWorker(task, p.context)).result;
  assert.deepEqual(handback.sourceToRead, [{ path: "sort.cjs", start_line: 469, max_lines: 62 }], "the changed line and 30 on either side, as the gate would ask");
  assert.match(handback.requiredNext, /^Read the source the review needs yourself: each entry of sourceToRead is one read_file call, and they can all go in one round\. Then inspect recorded workerEvidence and run verify_task\. Required outputs that do not exist yet/);
  assert.equal(handback.imagesToView, undefined);
  assert.equal(codingReviewState(p.entry.run.id).phase, "read", "naming the lines is not reading them: the gate is unchanged");
  for (const call of handback.sourceToRead) read(call.start_line, call.max_lines);
  assert.equal(codingReviewState(p.entry.run.id), null, "exactly the named reads are the review");
  // A second batch that changes nothing the main bot has not read: nothing to read again, and the handback says so.
  await new Promise(resolve => setTimeout(resolve, 5));
  const again = (await dispatchCodingWorker({ title: "Look again", prompt: "Check sort.cjs once more." }, p.context)).result;
  assert.equal(again.sourceToRead, undefined);
  assert.match(again.requiredNext, /^The source is as you last saw it, so there is nothing to read again: inspect recorded workerEvidence, then run verify_task\. Required outputs/);
  assert.equal(codingReviewState(p.entry.run.id), null);
});

test("a worker's edit that failed does not widen the review: the completed edits still account for every change", async () => {
  // Live run 2026-11-11: one refused edit_file made the gate ask for the whole page instead of the three changed places.
  const lines = Array.from({ length: 1000 }, (_, index) => `// line ${index + 1}`);
  lines[0] = "module.exports = values => [...values].sort((a,b) => a-b);";
  let w = 0;
  const s = await setup((_body, response) => reply(response, ++w === 1 ? { calls: [{ name: "edit_file", args: { path: "sort.cjs", old_text: "// line 500\n", new_text: "// line 500, reviewed\n" } }] } : { content: "Edited one comment." }));
  writeFileSync(join(s.root, "sort.cjs"), `${lines.join("\n")}\n`);
  const p = parent(s);
  const read = (start, count) => addMessage(p.conv.id, "tool", JSON.stringify(readWorkspaceFile("sort.cjs", s.root, start, count)), { name: "read_file", runId: p.entry.run.id, state: "done" });
  read(1, 2000);
  await new Promise(resolve => setTimeout(resolve, 5));
  await dispatchCodingWorker(task, p.context);
  const child = codingChildren(p.entry.run.id).at(-1), owner = { conversationId: child.conversation_id, runId: child.id, workspace: s.root };
  // An operation of that worker that threw before it wrote anything, as a refused edit does.
  assert.throws(() => trackedFileMutation("sort.cjs", "edit_file", owner, () => { throw new Error("Cannot overwrite sort.cjs. No file changed."); }), /No file changed/);
  assert.equal(listFileChanges(child.id, "sort.cjs").changes.some(change => change.state === "failed"), true);
  assert.match(codingReviewState(p.entry.run.id).reason, /sort\.cjs \(missing lines 469-530\)/, "still the changed line and 30 on either side");
  // A change nothing recorded accounts for breaks the chain as before, failed operation or not: the whole file again.
  writeFileSync(join(s.root, "sort.cjs"), readFileSync(join(s.root, "sort.cjs"), "utf8").replace("// line 10\n", "// line ten\n"));
  assert.match(codingReviewState(p.entry.run.id).reason, /with read_file: sort\.cjs\. Read all missing lines/);
});

test("a repair worker's one-line edit does not stand in for an earlier worker's rewrite the main bot only glanced at", async () => {
  // Review 2026-10-21: forty lines read to diagnose made the first worker's version "seen", so only the repair was reviewed.
  const lines = Array.from({ length: 1000 }, (_, index) => `// line ${index + 1}`);
  lines[0] = "module.exports = values => [...values].sort((a,b) => a-b);";
  const rewritten = lines.map((line, index) => index >= 100 && index < 900 ? `// rewritten ${index + 1}` : line);
  let w = 0;
  const s = await setup((_body, response) => reply(response, [
    { calls: [{ name: "write_file", args: { path: "sort.cjs", content: `${rewritten.join("\n")}\n` } }] }, { content: "Rewrote the middle." },
    { calls: [{ name: "edit_file", args: { path: "sort.cjs", old_text: "// line 950\n", new_text: "// line 950, repaired\n" } }] }, { content: "Repaired one line." },
  ][w++]));
  writeFileSync(join(s.root, "sort.cjs"), `${lines.join("\n")}\n`);
  const p = parent(s);
  const read = (start, count) => addMessage(p.conv.id, "tool", JSON.stringify(readWorkspaceFile("sort.cjs", s.root, start, count)), { name: "read_file", runId: p.entry.run.id, state: "done" });
  read(1, 2000);
  await new Promise(resolve => setTimeout(resolve, 5));
  await dispatchCodingWorker(task, p.context);
  read(1, 40);
  await new Promise(resolve => setTimeout(resolve, 5));
  await dispatchCodingWorker({ title: "Repair line 950", prompt: "Fix the comment on line 950 of sort.cjs." }, p.context);
  assert.equal(codingChildren(p.entry.run.id).length, 2);
  const gap = codingReviewState(p.entry.run.id);
  assert.equal(gap.phase, "read"); assert.match(gap.reason, /sort\.cjs \(missing lines 70-980\)/, "both workers' changes since the version the main bot read whole");
  read(60, 930);
  assert.equal(codingReviewState(p.entry.run.id), null);
});

test("a version reviewed where it had changed is known: the next worker's change is measured from it, not from the last version read whole", async () => {
  // Live run 2026-11-12: five repairs of a few lines each, and after every one the main bot was asked for some 500 of
  // the page's 570 lines, because only the first version had ever been read whole.
  const lines = Array.from({ length: 1000 }, (_, index) => `// line ${index + 1}`);
  lines[0] = "module.exports = values => [...values].sort((a,b) => a-b);";
  const edit = line => ({ calls: [{ name: "edit_file", args: { path: "sort.cjs", old_text: `// line ${line}\n`, new_text: `// line ${line}, repaired\n` } }] });
  let w = 0;
  const s = await setup((_body, response) => reply(response, [edit(500), { content: "Repaired 500." }, edit(950), { content: "Repaired 950." }, edit(100), { content: "Repaired 100." }][w++]));
  writeFileSync(join(s.root, "sort.cjs"), `${lines.join("\n")}\n`);
  saveCodingOrchestrationConfig({ orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 2 });
  const p = parent(s);
  const read = (start, count) => addMessage(p.conv.id, "tool", JSON.stringify(readWorkspaceFile("sort.cjs", s.root, start, count)), { name: "read_file", runId: p.entry.run.id, state: "done" });
  const batch = async title => { await new Promise(resolve => setTimeout(resolve, 5)); return (await dispatchCodingWorker({ title, prompt: `${title} in sort.cjs.` }, p.context)).result; };
  read(1, 2000);
  assert.deepEqual((await batch("Repair line 500")).sourceToRead, [{ path: "sort.cjs", start_line: 469, max_lines: 62 }]);
  read(469, 62);
  assert.equal(codingReviewState(p.entry.run.id), null);
  // The second repair: only its own lines, because the version before it was reviewed.
  assert.deepEqual((await batch("Repair line 950")).sourceToRead, [{ path: "sort.cjs", start_line: 919, max_lines: 62 }]);
  assert.match(codingReviewState(p.entry.run.id).reason, /sort\.cjs \(missing lines 919-980\)/);
  // A version read only in part is not known: the third repair is measured from the last reviewed one.
  read(919, 20);
  assert.deepEqual((await batch("Repair line 100")).sourceToRead, [{ path: "sort.cjs", start_line: 69, max_lines: 62 }, { path: "sort.cjs", start_line: 919, max_lines: 62 }]);
  read(69, 62); read(919, 62);
  assert.equal(codingReviewState(p.entry.run.id), null);
});

test("each unfinished coding review state is pointed out with concrete actions, at most twice before needs_review", async () => {
  let workerRound = 0;
  const s = await setup((_body, response) => reply(response, ++workerRound % 2 === 1
    ? { calls: [{ name: "write_file", args: { path: "sort.cjs", content: source + (workerRound > 1 ? "// Refined by the second worker.\n" : "") } }] }
    : { content: "Sort implementation updated." })), p = parent(s);
  const verdict = { finalReason: "", closingStatus: "budget_exhausted", status: "completed", stagnating: false };
  const ctx = { conversationId: p.conv.id, runId: p.entry.run.id, root: s.root, emit: () => {}, settings: readConfig(), roster: [], maxRounds: 12,
    summaryReserveMs: 1000, summaryTimeReached: () => false, progress: new RunProgress(), signal: p.entry.controller.signal };
  const deps = { ctx, speaker: { bot: s.main, endpoint: resolveEndpoint("test"), model: "main-model", handoffs: 0 }, guard: { pendingReply: false, repair: false, repairs: 0 },
    counters: { semanticRepairs: 0, outputRecoveries: 0, streamRecoveries: 0 }, verdict,
    ledger: { promptTokens: 0, completionTokens: 0, generatedChars: 0, rounds: 0, toolCount: 0, contextTokens: 0, contextWindow: 0, servedModel: "main-model", modelsUsed: new Set() }, identity: () => {} };
  let retracted = 0, round = 0, annotated = 0, stored;
  const evaluate = () => { stored = addMessage(p.conv.id, "assistant", "Review still pending.", { runId: p.entry.run.id }); return evaluateFinalAnswer(deps,
    { round: round++, storedId: stored.id, content: stored.content, retractCandidate: () => retracted++, markCorrected: () => annotated++ }); };
  const note = () => listMessages(p.conv.id).find(row => row.id === stored.id).runtime_note;
  assert.equal(codingReviewState(p.entry.run.id).phase, "worker"); assert.equal(await evaluate(), "continue");
  // Audit 2026-11-11: before any worker has run there is no result to review, and the step is to dispatch, not to wait.
  assert.match(note(), /^TASK NOT FINISHED\. No coding worker has run.*What you can do:\n- Record the task contract .*dispatch_coding_worker/s);
  assert.doesNotMatch(note(), /Wait for the coding worker|has not been reviewed yet/);
  const first = await dispatchCodingWorker(task, p.context);
  assert.equal(codingReviewState(p.entry.run.id).phase, "read"); assert.equal(await evaluate(), "continue");
  assert.match(note(), /must read .*sort\.cjs.*What you can do:\n- Read the files the worker changed \(read_file\), then run verify_task\./s);
  addMessage(p.conv.id, "tool", JSON.stringify(readWorkspaceFile("sort.cjs", s.root)), { name: "read_file", runId: p.entry.run.id, state: "done" });
  // A historical check with identical artifacts is still older than the worker; it cannot satisfy the parent's fresh check.
  saveVerification(p.conv.id, { ...getAgentState(first.result.conversationId).verification, checkedAt: 0 });
  assert.equal(codingReviewState(p.entry.run.id, true).phase, "verification"); assert.equal(await evaluate(), "continue");
  assert.match(note(), /has not passed fresh structured and harness-owned checks/);
  const second = await dispatchCodingWorker(task, p.context);
  assert.equal(codingReviewState(p.entry.run.id).phase, "read", "A changed version requires a new review");
  assert.notEqual(codingReviewState(p.entry.run.id, true).childRunId, first.result.runId);
  assert.equal(codingReviewState(p.entry.run.id, true).childRunId, second.result.runId);
  assert.equal(await evaluate(), "continue", "The unread source state was pointed out once before");
  assert.equal(await evaluate(), "break", "The same unfinished state cannot loop indefinitely"); assert.equal(retracted, 0); assert.equal(annotated, 5);
  assert.equal(note(), "", "The stopping answer gets no further note");
  assert.equal(verdict.status, "needs_review");
  assert.match(verdict.finalReason, /^The worker's result has not been reviewed yet: .*sort\.cjs.*The task is unfinished: the same state was reported again without changes\.$/s);
});

test("actual main-worker-main flow transfers writer, reviews current files and runs parent command checks", async () => {
  let m = 0, w = 0;
  const s = await setup((body, response) => {
    if (body.questions) return response.end(JSON.stringify(jevAnswers(body)));
    if (body.model === "worker-model") {
      assert.ok(body.tools?.some(t => t.function.name === "write_file"));
      assert.ok(!body.tools?.some(t => t.function.name === "delegate_tasks"));
      return reply(response, ++w === 1 ? { calls: [{ name: "write_file", args: { path: "sort.cjs", content: source } }] } : { content: "Changed sort.cjs; check passes." });
    }
    const calls = [[{ name: "set_task_contract", args: contractArgs() }, linkProjectTest], [{ name: "dispatch_coding_worker", args: task }], [{ name: "read_file", args: { path: "sort.cjs" } }]];
    reply(response, m < calls.length ? { calls: calls[m++] } : { content: "The worker fixed numeric sorting. I inspected sort.cjs and checked it with the original test." });
  });
  enableJev(s.provider);
  const p = parent(s, { checks: false });
  acquireWorkspaceWriter(p.entry.run.id, s.root);
  const result = await executeRun(p.entry);
  assert.equal(result.run.status, "completed", result.run.error);
  assert.equal(readFileSync(join(s.root, "sort.cjs"), "utf8"), source);
  const [child] = codingChildren(p.entry.run.id);
  assert.equal(child.status, "completed"); assert.notEqual(child.conversation_id, p.conv.id);
  const receipt = JSON.parse(result.run.receipt);
  assert.equal(receipt.changes.length, 0, "worker writes must not be attributed to the main bot");
  assert.deepEqual(receipt.codingWorkers, [{ runId: child.id, conversationId: child.conversation_id, status: "completed", recordedChanges: 1 }]);
  assert.equal(taskContext(child.id).taskId, taskContext(p.entry.run.id).taskId);
  assert.ok(taskContext(p.entry.run.id).roundsUsed >= 6);
  assert.ok(listMessages(p.conv.id).some(r => r.name === "verify_task" && r.state === "done"));
  assert.equal(codingReviewGap(p.entry.run.id, true), null);
  assert.equal(getAgentState(p.conv.id).verification.passed, true);
  for (const run of [result.run, child]) {
    const saved = JSON.parse(run.receipt);
    assert.deepEqual(saved.jevReview, codingNA); assert.equal(saved.semanticReview, null); assert.equal(getJudgment(run.id), null);
    assert.ok(!listMessages(run.conversation_id).some(row => row.run_id === run.id && row.name === "review_answer"));
    assert.equal(receiptReviewSummary(saved).tone, "neutral"); assert.equal(runNotice(run), null);
    assert.equal(saved.verification.passed, true, "both roles still run real checks");
  }
  assert.ok(!s.provider.requests.some(body => body.questions?.addresses_request || body.questions?.unsupported_completion), "coding answers make no semantic review request");
  assert.equal(db().prepare("SELECT count(*) n FROM workspace_write_owners").get().n, 0);
});

test("prepared coding requests preserve the semantic contract and scoped exact recall across SQLite reopen and Continue", async () => {
  let calls = 0, expectedContract;
  const requests = [], assignments = ["Implement numeric sorting.\n  Keep exact assigned scope and whitespace.\n", "Inspect the same numeric implementation after Continue.\n"];
  const assignmentLabel = "Coordinator's assigned batch and proposed diagnosis (not verified facts):\n";
  const s = await setup((body, response) => {
    assert.equal(body.model, "worker-model");
    const index = calls++, ordinal = Math.floor(index / 4), step = index % 4;
    assert.ok(ordinal < 2, "Both actual workers finish in four fixture responses, including explicit contract recall");
    const block = body.messages.find(message => typeof message.content === "string" && message.content.startsWith("[Run context from the app, not a user request]"));
    const user = body.messages.find(message => message.role === "user" && typeof message.content === 'string'
      && message.content.includes(assignmentLabel + assignments[ordinal] + '\n\n'));
    assert.ok(block && user, "The assignment is byte-for-byte preserved and the durable block reaches the actual provider request");
    assert.equal((block.content + user.content).split(expectedContract).length - 1, 0, "Executable checks do not displace source in the permanent request prefix");
    const projected = JSON.parse(block.content.match(/Task contract[^\n]*:\n(\{[^\n]+\})/)[1]);
    const canonical = JSON.parse(expectedContract);
    assert.equal(projected.contract, contractForModel(canonical), "The objective, every requirement and the check ids are preserved exactly");
    const childRunId = projected.recall.replace(/^contract:/, "");
    assert.equal(taskContext(childRunId).contractVersion, projected.contractVersion);
    assert.ok(taskContext(childRunId).parentRunId, "The retrieval reference belongs to the actual child attempt");
    assert.notEqual(childRunId, canonical.runId, "Worker recall uses its own conversation, not its parent's private ID");
    if (step === 1) {
      const recalled = JSON.parse(body.messages.findLast(message => message.role === "tool").content);
      assert.equal(JSON.stringify(JSON.parse(recalled.text.slice(recalled.text.indexOf("\n") + 1).trim()).contract), expectedContract,
        "The worker's actual recall result retains every canonical check and coverage link");
    }
    requests.push({ block: block.content, user: user.content });
    reply(response, step === 0 ? { calls: [{ name: "history_recall", args: { query: projected.recall } }] }
      : step === 1 ? { calls: [{ name: "read_file", args: { path: "sort.cjs" } }] }
      : step === 2 ? { calls: [{ name: "write_file", args: { path: "sort.cjs", content: source } }] }
      : { content: "Assigned numeric implementation is ready for parent review." });
  }, { persistent: true });
  const p = parent(s);
  expectedContract = JSON.stringify(getAgentState(p.conv.id).contract);
  const first = await dispatchCodingWorker({ ...task, prompt: assignments[0] }, p.context);
  assert.equal(first.result.status, "completed");
  const rows = listMessages(first.result.conversationId);
  const savedBlock = db().prepare("SELECT context_block FROM runs WHERE id=?").get(first.result.runId).context_block;
  assert.ok(savedBlock.includes(`contract:${first.result.runId}`));
  assert.ok(!savedBlock.includes(expectedContract));
  assert.equal(JSON.stringify(getAgentState(first.result.conversationId).contract), expectedContract, "The canonical child contract remains complete");
  assert.equal(rows.find(row => row.role === "user").content, requests[0].user);
  assert.ok(requests[0].user.includes(assignmentLabel + assignments[0] + '\n\n'));
  assert.deepEqual(requests.slice(0, 4).map(request => request.block), Array(4).fill(requests[0].block), "Later requests append without rewriting the contract prefix");
  assert.equal((await executeTool("set_task_contract", contractArgs([]), p.context)).result.saved, false, "Omitting checks after work started never deletes them");
  const originalTask = taskContext(p.entry.run.id).taskId;
  finishRun(p.entry.run.id, "needs_review"); p.entry.dispose(); releaseWorkspaceWriter(p.entry.run.id);
  closeDb();
  assert.deepEqual(listMessages(first.result.conversationId), rows, "Reopening SQLite never rewrites already-sent rows");
  assert.equal(db().prepare("SELECT context_block FROM runs WHERE id=?").get(first.result.runId).context_block, savedBlock);
  const resumed = parent(s, { conversation: p.conv, pin: false, checks: false, resume: true });
  assert.equal(taskContext(resumed.entry.run.id).taskId, originalTask);
  assert.equal(JSON.stringify(getAgentState(p.conv.id).contract), expectedContract);
  const second = await dispatchCodingWorker({ ...task, prompt: assignments[1] }, resumed.context);
  assert.equal(second.result.status, "completed");
  assert.equal(JSON.stringify(getAgentState(second.result.conversationId).contract), expectedContract);
  assert.deepEqual(requests.slice(4).map(request => request.block), Array(4).fill(requests[4].block));
  assert.deepEqual(listMessages(first.result.conversationId), rows, "A new child leaves the old prompt/evidence untouched");
  assert.equal(calls, 8);
});

test("partial implementation hands failed future criteria back without scope expansion; only the owner completes all batches", async () => {
  let m = 0, w = 0, p;
  const future = "__batch_b_ready__", completeSource = `${source}// ${future}\n`;
  const batchA = { title: "Batch A: numeric sort only", prompt: "Implement numeric sorting only. Do not add the Batch B marker. Return to the parent for Batch B." };
  const batchB = { title: "Batch B: future marker", prompt: `Add the assigned ${future} marker to sort.cjs, retaining the numeric implementation.` };
  const s = await setup((body, response) => {
    if (body.model === "worker-model") {
      const step = w++;
      assert.ok(step < 4, "No worker is given an automatic repair turn outside its assigned batch");
      assert.match(JSON.stringify(body.messages), /Failed inherited checks do not authorize scope expansion/);
      return reply(response, step % 2 === 0
        ? { calls: [{ name: "write_file", args: { path: "sort.cjs", content: step === 0 ? source : completeSource } }] }
        : { content: step === 1 ? "Batch A is implemented. Batch B remains assigned to the parent." : "Batch B is implemented; returning actual results for parent review." });
    }
    const step = m++;
    assert.ok(step < 6, "The parent can finish after two bounded batches and its actual review");
    if (step === 1) {
      assert.equal(w, 2, "The first batch returned without a forced worker repair turn");
      assert.equal(readFileSync(join(s.root, "sort.cjs"), "utf8"), source, "Batch A did not implement the future criterion");
      assert.equal(codingChildren(p.entry.run.id)[0].status, "needs_review");
    }
    if (step === 3) {
      assert.equal(getRun(p.entry.run.id).status, "running", "Premature owner completion was refused");
      assert.equal(getAgentState(p.conv.id).verification.passed, false);
      assert.match(JSON.stringify(body.messages), /TASK NOT FINISHED\. Failed checks: c2 Batch B's future marker exists/);
    }
    const rounds = [
      { calls: [{ name: "dispatch_coding_worker", args: batchA }] },
      { calls: [{ name: "read_file", args: { path: "sort.cjs" } }, { name: "verify_task", args: {} }] },
      { content: "The whole task is complete." },
      { calls: [{ name: "dispatch_coding_worker", args: batchB }] },
      { calls: [{ name: "read_file", args: { path: "sort.cjs" } }, { name: "verify_task", args: {} }] },
      { content: "Both batches are complete. I inspected the final source and all original checks pass." },
    ];
    reply(response, rounds[step]);
  });
  p = parent(s, { checks: false });
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id, [sortCheck,
    { kind: "file_contains", target: "sort.cjs", expected: future, description: "Batch B's future marker exists" }]));
  const originalContract = getAgentState(p.conv.id).contract;
  const result = await executeRun(p.entry);
  assert.equal(result.run.status, "completed", result.run.error);
  assert.deepEqual([m, w], [6, 4]);
  const [first, second] = codingChildren(p.entry.run.id);
  assert.deepEqual([first.status, second.status], ["needs_review", "completed"]);
  assert.match(first.error, /Worker handback/);
  const firstState = getAgentState(first.conversation_id), lastState = getAgentState(second.conversation_id);
  assert.equal(firstState.verification.passed, false);
  assert.ok(firstState.verification.results.some(row => row.check.expected === future && !row.passed));
  assert.ok(firstState.verification.results.some(row => row.check.kind === "command" && row.passed), "The real project check passed for Batch A");
  assert.equal(listMessages(first.conversation_id).filter(row => row.name === "verify_task").length, 1);
  for (const state of [firstState, lastState, getAgentState(p.conv.id)]) assert.deepEqual(state.contract, originalContract, "All roles retain the original whole-task criteria");
  assert.equal(lastState.verification.passed, true);
  assert.equal(getAgentState(p.conv.id).verification.passed, true);
  assert.deepEqual(listMessages(p.conv.id).filter(row => row.name === "verify_task").map(row => row.state), ["error", "done"]);
  assert.equal(codingReviewGap(p.entry.run.id, true), null);
  assert.equal(readFileSync(join(s.root, "sort.cjs"), "utf8"), completeSource);
});

test("missing future outputs permit partial verification and the next batch, but never owner completion", async () => {
  let main = 0, worker = 0, p;
  const readme = "Numeric sort usage and original test instructions.\n";
  const s = await setup((body, response) => {
    if (body.model === "worker-model") {
      const step = worker++;
      assert.ok(step < 4, "Two bounded workers hand back without inventing later-batch work");
      return reply(response, step % 2 === 0
        ? { calls: [{ name: "write_file", args: step === 0 ? { path: "sort.cjs", content: source } : { path: "docs/README.md", content: readme } }] }
        : { content: step === 1 ? "Numeric sort implemented; documentation remains for the next batch." : "Documentation written; handing back for owner review." });
    }
    const step = main++;
    assert.ok(step < 7, "The owner finishes after the missing output is implemented and reviewed");
    if (step === 1) {
      assert.equal(existsSync(join(s.root, "docs/README.md")), false, "The first worker hands its failed checks back instead of implementing the next batch");
      assert.equal(codingChildren(p.entry.run.id)[0].status, "needs_review");
      const state = codingReviewState(p.entry.run.id);
      assert.equal(state.phase, "read", "Missing future README does not hide unread existing code");
      assert.match(state.reason, /sort\.cjs/);
    }
    if (step === 2) assert.match(listMessages(p.conv.id).filter(row => row.name === "verify_task").at(-1).content, /Coding review incomplete/);
    if (step === 3) {
      assert.equal(codingReviewState(p.entry.run.id).phase, "implementation");
      assert.equal(codingReviewState(p.entry.run.id, true).phase, "implementation", "Missing outputs still prevent completion");
      const verification = getAgentState(p.conv.id).verification;
      assert.equal(verification.passed, false, "Partial check results remain failed");
      assert.ok(verification.results.some(row => row.check.target === "docs/README.md" && !row.passed));
      assert.ok(verification.results.some(row => row.check.kind === "command" && row.passed), "The original project test really ran");
      for (const brief of [false, true]) {
        const checkpoint = requiredRunEvidence(p.conv.id, p.entry.run.id, brief);
        assert.match(checkpoint, /"phase":"implementation"/);
        assert.match(checkpoint, /dispatch_coding_worker/);
        assert.doesNotMatch(checkpoint, /Finish missing current source reads|No coding worker has run/);
      }
    }
    if (step === 4) {
      assert.equal(getRun(p.entry.run.id).status, "running", "Premature completion was refused");
      assert.match(JSON.stringify(body.messages), /TASK NOT FINISHED\. [^"]*Required outputs are still missing: docs\/README\.md[^"]*dispatch the next coding batch/);
    }
    if (step === 5) {
      const gap = codingReviewState(p.entry.run.id);
      assert.equal(gap.phase, "read");
      assert.match(gap.reason, /README\.md/);
      assert.doesNotMatch(gap.reason, /sort\.cjs/, "Unchanged reviewed source stays reviewed");
    }
    reply(response, [
      { calls: [{ name: "dispatch_coding_worker", args: { title: "Numeric sort", prompt: "Implement sort.cjs only. Documentation is a later batch." } }] },
      { calls: [{ name: "verify_task", args: {} }] },
      { calls: [{ name: "read_file", args: { path: "sort.cjs" } }] },
      { content: "The whole task is complete." },
      { calls: [{ name: "dispatch_coding_worker", args: { title: "Documentation", prompt: "Create docs/README.md with usage and test instructions. Preserve existing implementation." } }] },
      { calls: [{ name: "read_file", args: { path: "docs/README.md" } }] },
      { content: "Implementation and documentation are delivered, inspected and verified against all original checks." },
    ][step]);
  });
  p = parent(s, { checks: false });
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id, [sortCheck,
    { kind: "file_exists", target: "docs/README.md", description: "Deliver usage and test instructions" }]));
  const originalContract = getAgentState(p.conv.id).contract;
  const result = await executeRun(p.entry);
  assert.equal(result.run.status, "completed", result.run.error);
  assert.deepEqual([main, worker], [7, 4]);
  assert.deepEqual(codingChildren(p.entry.run.id).map(child => child.status), ["needs_review", "completed"]);
  assert.deepEqual(getAgentState(p.conv.id).contract, originalContract);
  assert.equal(getAgentState(p.conv.id).verification.passed, true);
  assert.equal(codingReviewGap(p.entry.run.id, true), null);
  assert.equal(readFileSync(join(s.root, "docs/README.md"), "utf8"), readme);
  assert.deepEqual(listMessages(p.conv.id).filter(row => row.name === "verify_task").map(row => row.state), ["error", "error", "done"]);
});

test("an invalid existing output remains blocked rather than being assigned as missing work", async () => {
  const s = await setup(goodWorker()), p = parent(s);
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id, [sortCheck,
    { kind: "file_exists", target: "README.md", description: "Required document" }]));
  await dispatchCodingWorker(task, p.context);
  addMessage(p.conv.id, "tool", JSON.stringify(readWorkspaceFile("sort.cjs", s.root)), { name: "read_file", runId: p.entry.run.id, state: "done" });
  assert.equal(codingReviewState(p.entry.run.id).phase, "implementation");
  mkdirSync(join(s.root, "README.md"));
  assert.equal(codingReviewState(p.entry.run.id).phase, "blocked");
  await assert.rejects(executeTool("verify_task", {}, p.context), /expected a file/);
});

test("worker prose or its own verification cannot satisfy current parent artifact review", async () => {
  const s = await setup(goodWorker()), p = parent(s);
  const out = await dispatchCodingWorker(task, p.context);
  assert.equal(out.result.status, "completed"); assert.match(codingReviewGap(p.entry.run.id), /main bot must read/);
  for (const malformed of ["{broken", "null", '{}', '{"changes":[null]}', '{"changes":[{"path":"invented"}]}']) {
    db().prepare("UPDATE runs SET receipt=? WHERE id=?").run(malformed, out.result.runId);
    assert.equal(buildReceipt(p.entry.run.id).codingWorkers[0].recordedChanges, null);
  }
  db().prepare("UPDATE runs SET receipt=? WHERE id=?").run('{"changes":[]}', out.result.runId);
  assert.equal(buildReceipt(p.entry.run.id).codingWorkers[0].recordedChanges, 0);
  assert.equal(getAgentState(p.conv.id).verification, null);
  const value = readWorkspaceFile("sort.cjs", s.root);
  addMessage(p.conv.id, "tool", JSON.stringify(value), { name: "read_file", runId: p.entry.run.id, state: "done" });
  assert.equal(codingReviewGap(p.entry.run.id), null);
  assert.match(codingReviewGap(p.entry.run.id, true), /fresh structured and harness-owned checks/);
  await executeTool("verify_task", {}, p.context);
  assert.equal(codingReviewGap(p.entry.run.id, true), null);
  writeFileSync(join(s.root, "sort.cjs"), source + "// changed after review\n");
  assert.match(codingReviewGap(p.entry.run.id), /main bot must read/);
});

test("parent review normalizes path spellings and requires complete line coverage at the current hash", async () => {
  const s = await setup(goodWorker()), p = parent(s);
  mkdirSync(join(s.root, "src")); writeFileSync(join(s.root, "src/extra.cjs"), "// first\n// second\n// third\n");
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id, [sortCheck, { kind: "file_exists", target: "./src/extra.cjs", description: "Additional code" }]));
  await dispatchCodingWorker(task, p.context);
  const recordRead = (path, first, count) => addMessage(p.conv.id, "tool", JSON.stringify(readWorkspaceFile(path, s.root, first, count)), { name: "read_file", runId: p.entry.run.id, state: "done" });
  recordRead("sort.cjs"); recordRead("src/extra.cjs", 1, 1);
  assert.match(codingReviewGap(p.entry.run.id), /extra.cjs/);
  recordRead("src/extra.cjs", 2, 2);
  assert.match(codingReviewGap(p.entry.run.id), /extra.cjs/); // trailing empty fourth line still not shown
  recordRead("src/extra.cjs", 4, 1);
  assert.equal(codingReviewGap(p.entry.run.id), null);
});

test("complete owner source exposure survives a worker handback at the same hash, but checks must be fresh", async () => {
  const s = await setup(goodWorker()), p = parent(s);
  writeFileSync(join(s.root, "sort.cjs"), source);
  const record = value => addMessage(p.conv.id, "tool", JSON.stringify(value), { name: "read_file", runId: p.entry.run.id, state: "done" });
  record((await executeTool("read_file", { path: "sort.cjs" }, p.context)).result);
  await dispatchCodingWorker(task, p.context);
  assert.equal(codingReviewGap(p.entry.run.id), null);
  assert.equal(codingReviewState(p.entry.run.id, true).phase, "verification", "Source exposure is not passing verification");
  await executeTool("verify_task", {}, p.context);
  assert.equal(codingReviewGap(p.entry.run.id, true), null);
  writeFileSync(join(s.root, "sort.cjs"), source + "// Later mutation\n");
  assert.equal(codingReviewState(p.entry.run.id).phase, "read", "A changed version must be inspected again");
});

test("owner source pages combine across handback only at the current hash and exact content", async () => {
  const s = await setup(goodWorker(), { persistent: true }), p = parent(s);
  writeFileSync(join(s.root, "SPEC.md"), "First requirement\nSecond requirement\nThird requirement");
  recordTaskContract(p.entry.run.id, contract(p.entry.run.id, [sortCheck,
    { kind: "file_exists", target: "SPEC.md", description: "Original specification retained" }]));
  const record = value => addMessage(p.conv.id, "tool", JSON.stringify(value), { name: "read_file", runId: p.entry.run.id, state: "done" });
  const first = (await executeTool("read_file", { path: "SPEC.md", max_lines: 1 }, p.context)).result;
  record(first);
  await dispatchCodingWorker(task, p.context);
  record((await executeTool("read_file", { path: "sort.cjs" }, p.context)).result);
  assert.match(codingReviewGap(p.entry.run.id), /SPEC.md \(missing lines 2-3\)/);
  const rest = (await executeTool("read_file", { path: "SPEC.md", start_line: 2 }, p.context)).result;
  record(rest);
  assert.equal(rest.sourceInspection.complete, true, "The cursor and completion gate share the same version-bound evidence");
  assert.equal(codingReviewGap(p.entry.run.id), null);
  closeDb();
  assert.equal(codingReviewGap(p.entry.run.id), null, "SQLite reopen preserves recorded exposure");
  writeFileSync(join(s.root, "SPEC.md"), "Changed requirement\nSecond requirement\nThird requirement");
  const changed = readWorkspaceFile("SPEC.md", s.root);
  record({ ...first, sha256: changed.sha256 });
  assert.equal(codingReviewState(p.entry.run.id).phase, "read", "A current hash alone cannot certify stale source text");
  record((await executeTool("read_file", { path: "SPEC.md" }, p.context)).result);
  assert.equal(codingReviewGap(p.entry.run.id), null);
});

test("changed source cannot execute stale handoff checks and children cannot weaken acceptance checks", async () => {
  const s = await setup(goodWorker()), p = parent(s);
  enableJev(s.provider);
  await dispatchCodingWorker(task, p.context);
  const before = getAgentState(p.conv.id).contract;
  for (const [name, args] of [["set_task_contract", contractArgs([])],
    ["revise_checks", { checks: [{ check: "c1", reason: "A worker trying to swap the inherited check for an easier one.", kind: "file_exists", target: "check.cjs" }] }]]) {
    // The refusal names the coding worker's own tools; it used to quote the consultant's "may only read and search" (audit 2026-11-11, C15).
    await assert.rejects(asCodingWorker(() => executeTool(name, args, p.context)), /unknown|A coding worker may read, write and edit files, run commands, use the browser and run verify_task\. Hand anything else back to the parent; no action was executed/, name);
  }
  await assert.rejects(asWorker(() => executeTool("revise_checks", { checks: [] }, p.context)), /Delegated workers may only read and search/, "a consultant keeps its own words");
  assert.equal((await executeTool("set_task_contract", contractArgs([]), p.context)).result.saved, false, "Omitting checks after work started never deletes them");
  await assert.rejects(executeTool("set_task_contract", contractArgs([sortCheck], [{ requirement: "Also sort strings", kind: "behavior" }]), p.context), /requirements are fixed.*revise_checks/s);
  assert.deepEqual(getAgentState(p.conv.id).contract, before);
  writeFileSync(join(s.root, "sort.cjs"), "module.exports = values => values.sort();\n");
  addMessage(p.conv.id, "tool", JSON.stringify(readWorkspaceFile("sort.cjs", s.root)), { name: "read_file", runId: p.entry.run.id, state: "done" });
  await assert.rejects(executeTool("verify_task", {}, p.context), /changed after.*prepared/);
  assert.match(codingReviewGap(p.entry.run.id, true), /fresh structured and harness-owned checks/);
  const receipt = buildReceipt(p.entry.run.id);
  assert.deepEqual(receipt.jevReview, codingNA); assert.equal(receipt.verification, null);
  assert.equal(receiptReviewSummary(receipt).tone, "neutral");
  assert.ok(!s.provider.requests.some(body => body.questions?.addresses_request || body.questions?.unsupported_completion), "failed code checks do not fall back to a probabilistic review; advisory skill suggestions are independent");
});

test("new coding children preserve the durable proportional parent reserve even for auxiliary dispatch", async () => {
  const s = await setup(goodWorker()), p = parent(s);
  await dispatchCodingWorker(task, p.context);
  const child = codingChildren(p.entry.run.id)[0], context = taskContext(child.id);
  assert.equal(codingStore().prepare("SELECT parent_reserve FROM coding_worker_budgets WHERE run_id=?").get(child.id).parent_reserve, 24);
  db().prepare("UPDATE agent_tasks SET rounds_used=round_limit-24 WHERE id=?").run(context.taskId);
  // Completed is allowed here to exercise the same ledger path used by auxiliary work; it still cannot spend the reserve.
  assert.throws(() => reserveTaskRound(child.id, { allowCompleted: true, request: { purpose: "auxiliary", endpoint: "test", model: "worker-model" } }), /reserving 24/);
  assert.equal(taskContext(p.entry.run.id).roundsRemaining, 24);
  db().prepare("UPDATE agent_tasks SET rounds_used=round_limit-4 WHERE id=?").run(context.taskId);
  await assert.rejects(dispatchCodingWorker(task, p.context), /at least five/);
  reserveTaskRound(p.entry.run.id);
  assert.equal(taskContext(p.entry.run.id).roundsRemaining, 3);
});

test("repair cap and pinned worker persist across Continue without resetting shared budget", async () => {
  const s = await setup(goodWorker()), p = parent(s);
  await dispatchCodingWorker(task, p.context);
  finishRun(p.entry.run.id, "needs_review"); p.entry.dispose(); releaseWorkspaceWriter(p.entry.run.id);
  const resumed = parent(s, { conversation: p.conv, pin: false, checks: false, resume: true });
  assert.equal(codingTask(resumed.entry.run.id).maxRepairs, 1);
  assert.equal(codingChildren(resumed.entry.run.id).length, 1);
  await dispatchCodingWorker({ ...task, prompt: "Recheck same concrete sort behavior." }, resumed.context);
  await assert.rejects(dispatchCodingWorker(task, resumed.context), /repair limit is exhausted/);
  assert.equal(codingChildren(resumed.entry.run.id).length, 2);
  assert.deepEqual(buildReceipt(p.entry.run.id).codingWorkers.map(worker => worker.runId), [codingChildren(p.entry.run.id)[0].id]);
  assert.deepEqual(buildReceipt(resumed.entry.run.id).codingWorkers.map(worker => worker.runId), [codingChildren(resumed.entry.run.id)[1].id]);
  const frozenVersion = taskContext(resumed.entry.run.id).contractVersion;
  assert.equal(recordTaskContract(resumed.entry.run.id, contract(resumed.entry.run.id)).unchanged, true);
  assert.equal(taskContext(resumed.entry.run.id).contractVersion, frozenVersion);
  assert.equal((await executeTool("set_task_contract", contractArgs([]), resumed.context)).result.saved, false, "Continue does not reopen the started task's checks for removal");
  assert.equal(taskContext(resumed.entry.run.id).contractVersion, frozenVersion);
  assert.ok(taskContext(resumed.entry.run.id).roundsUsed >= 4);
});

test("automatic coding repairs share a persisted budget across Continue without the legacy fixed repair cap", async () => {
  const s = await setup(goodWorker()), p = parent(s, { pin: false });
  const configured = { ...codingOrchestrationConfig(), maxRepairs: 0 };
  pinCodingConfig(p.entry.run.id, prepareCodingConfig(configured, undefined, true));
  assert.equal(codingTask(p.entry.run.id).repairPolicy, "budget");
  assert.equal(codingTask(p.entry.run.id).maxRepairs, 0);
  const first = await dispatchCodingWorker(task, p.context);
  assert.equal(first.result.status, "completed");
  const second = await dispatchCodingWorker({ ...task, prompt: "Recheck the numeric ordering against the same fixed checks." }, p.context);
  assert.equal(second.result.status, "completed", "automatic policy permits a second worker even with legacy maxRepairs=0");
  assert.equal(second.result.repairPolicy, "orchestrator_decides_within_shared_budget");
  assert.equal(second.result.remainingRepairs, undefined);
  assert.equal(second.result.remainingRequests, taskContext(p.entry.run.id).roundsRemaining);
  const beforeContinue = taskContext(p.entry.run.id);
  finishRun(p.entry.run.id, "needs_review"); p.entry.dispose(); releaseWorkspaceWriter(p.entry.run.id);
  const resumed = parent(s, { conversation: p.conv, pin: false, checks: false, resume: true });
  assert.equal(codingTask(resumed.entry.run.id).repairPolicy, "budget");
  assert.equal(taskContext(resumed.entry.run.id).taskId, beforeContinue.taskId);
  assert.equal(taskContext(resumed.entry.run.id).roundsRemaining, beforeContinue.roundsRemaining);
  assert.equal(taskContext(resumed.entry.run.id).roundsUsed, beforeContinue.roundsUsed);
  const third = await dispatchCodingWorker({ ...task, prompt: "Inspect and recheck the same task after continuation." }, resumed.context);
  assert.equal(third.result.status, "completed");
  const children = codingChildren(resumed.entry.run.id);
  assert.equal(children.length, 3); assert.deepEqual(children.map(child => child.ordinal), [1, 2, 3]);
  assert.ok(children.every(child => child.status === "completed"));
  assert.ok(children.every(child => taskContext(child.id).taskId === beforeContinue.taskId));
  assert.ok(taskContext(resumed.entry.run.id).roundsUsed > beforeContinue.roundsUsed);
  // Spend the remaining allowance through the shared ledger, not by resetting its counter.
  while (taskContext(resumed.entry.run.id).roundsRemaining > 4) reserveTaskRound(resumed.entry.run.id);
  const beforeRefused = s.provider.requests.length;
  await assert.rejects(dispatchCodingWorker(task, resumed.context), /at least five/);
  assert.equal(codingChildren(resumed.entry.run.id).length, 3); assert.equal(s.provider.requests.length, beforeRefused);
  assert.equal(taskContext(resumed.entry.run.id).roundsRemaining, 4);
  finishRun(resumed.entry.run.id, "needs_review"); resumed.entry.dispose(); releaseWorkspaceWriter(resumed.entry.run.id);
  const again = parent(s, { conversation: p.conv, pin: false, checks: false, resume: true });
  assert.equal(taskContext(again.entry.run.id).roundsRemaining, 4);
  await assert.rejects(dispatchCodingWorker(task, again.context), /at least five/);
  assert.equal(codingChildren(again.entry.run.id).length, 3);
});

test("active and unknown operations prevent dispatch instead of releasing their writer", async () => {
  const s = await setup(), p = parent(s);
  await assert.rejects(runToolOperation("run_command", { command: "uncertain fixture" }, p.entry.run.id, s.root, async () => { throw new Error("transport lost after start"); }), /transport/);
  await assert.rejects(dispatchCodingWorker(task, p.context), /not settled.*termination proof/);
  assert.equal(codingChildren(p.entry.run.id).length, 0);
  assert.equal(s.provider.requests.length, 0);
  assert.equal(db().prepare("SELECT run_id FROM workspace_write_owners").get().run_id, p.entry.run.id);
});

test("worker Ask approval is bound to child, visible from parent; rejection stops both", async () => {
  const s = await setup(goodWorker()), p = parent(s);
  setSetting("harness.settings", JSON.stringify({ approvalMode: "ask", contextTokens: 65536, maxRunSeconds: 60, typeSafeEnabled: false }));
  const work = dispatchCodingWorker(task, p.context);
  const pending = await waitFor(() => pendingApprovals(p.conv.id)[0]);
  assert.notEqual(pending.runId, p.entry.run.id); assert.equal(pending.parentRunId, p.entry.run.id);
  assert.notEqual(pending.conversationId, p.conv.id);
  const listing = (await (await conversationList()).json()).conversations;
  const parentChat = listing.find(chat => chat.id === p.conv.id);
  assert.equal(parentChat.awaitingApproval, true, "Team activity exposes the worker approval on its visible parent chat");
  assert.equal(parentChat.lastRunId, p.entry.run.id);
  assert.equal(listing.some(chat => chat.id === pending.conversationId), false, "Do not count the hidden worker as another task");
  decideApproval(pending.id, pending.runId, false);
  await assert.rejects(work, /Stopped by the user/);
  assert.equal(p.entry.controller.signal.aborted, true);
  assert.equal(getRun(pending.runId).status, "stopped");
  assert.deepEqual(pendingApprovals(p.conv.id), []);
  assert.equal((await (await conversationList()).json()).conversations.find(chat => chat.id === p.conv.id).awaitingApproval, false);
});

test("Stop propagates to a child waiting on its provider and keeps one serial child", async () => {
  let started = false;
  const s = await setup((_body, response) => { started = true; response.writeHead(200, { "content-type": "text/event-stream" }); response.write(": waiting\n\n"); }), p = parent(s);
  const work = dispatchCodingWorker(task, p.context);
  await waitFor(() => started);
  await assert.rejects(dispatchCodingWorker(task, p.context), /already running/);
  stopRun(p.entry.run.id);
  await assert.rejects(work, /Stopped by the user/);
  const [child] = codingChildren(p.entry.run.id); assert.equal(child.status, "stopped");
  assert.equal(db().prepare("SELECT count(*) n FROM workspace_write_owners").get().n, 0);
});

test("settings endpoint validates same origin and chat rejects mode changes and missing config before starting", async () => {
  const s = await setup(), p = parent(s, { pin: false });
  assert.equal((await configGet()).status, 200);
  const body = { orchestratorBotId: "spark", workerBotId: "coder", maxRepairs: 0 };
  const req = origin => new Request("http://localhost/api/coding-orchestration", { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });
  assert.equal((await configPost(req("https://other.example"))).status, 403);
  assert.deepEqual(await (await configPost(req("http://localhost"))).json(), { ...body, autoRouting: true });
  finishRun(p.entry.run.id, "needs_review"); p.entry.dispose();
  const response = await chat(new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify({ conversationId: p.conv.id, resume: true, codingTask: true, message: { content: "Continue" } }) }));
  assert.equal(response.status, 400); assert.match((await response.json()).error, /preserves the original mode/);
  assert.equal(s.provider.requests.length, 0);
});

// Audit 2026-11-11: after six batches lost to a model that did not answer, the task could never dispatch again, even
// once the server was back; and a Continue the next morning still waited the full five minutes.
test("waiting for the worker's model counts from the last failure, and gives up only while the failures are recent", async () => {
  const { workerModelWait, workerModelUnavailable } = await import("../lib/team/codingOrchestration.ts");
  const down = ended => ({ id: `w${ended}`, status: "failed", error: 'Model endpoint "Local" returned 503.', ended });
  const now = 1_000_000;
  assert.deepEqual(workerModelWait([], now), { streak: 0, waitMs: 0, giveUp: false });
  assert.deepEqual(workerModelWait([down(now - 5_000)], now), { streak: 1, waitMs: 25_000, giveUp: false });
  assert.deepEqual(workerModelWait([down(now - 40_000)], now), { streak: 1, waitMs: 0, giveUp: false }, "the wait already passed");
  const six = Array.from({ length: 6 }, (_, index) => down(now - 600_000 + index * 60_000));
  assert.deepEqual(workerModelWait(six, now - 200_000), { streak: 6, waitMs: 200_000, giveUp: true }, "six in a row, the last one a minute ago");
  assert.deepEqual(workerModelWait(six, now + 3_600_000), { streak: 6, waitMs: 0, giveUp: false }, "an hour later the next batch may try again");
  assert.equal(workerModelWait([down(now - 1_000), { id: "ok", status: "needs_review", error: "Worker handback", ended: now }], now).streak, 0);
  for (const error of ['Could not reach the model connection "Remote" (UND_ERR_CONNECT_TIMEOUT).', "fetch failed", "The model stopped producing output."])
    assert.equal(workerModelUnavailable({ status: "failed", error }), true, error);
  assert.equal(workerModelUnavailable({ status: "failed", error: "The browser did not answer within 30 s." }), false, "a browser timeout is not the model");
});

test("a batch whose model never answered is not a repair attempt; one that ran and failed is", async () => {
  const { repairAttempts } = await import("../lib/team/codingOrchestration.ts");
  const worked = { status: "needs_review", error: "" }, silent = { status: "failed", error: "Could not reach the model connection (fetch failed)." };
  assert.deepEqual(repairAttempts([worked, silent, silent]), [worked]);
  assert.equal(repairAttempts([{ status: "failed", error: "The worker's checks failed." }, { status: "stopped", error: "" }]).length, 2);
  assert.equal(repairAttempts([]).length, 0);
});

// UI check ui-coding-orchestration, 2026-11-12: the user addresses a colleague, the route gives the code to the worker
// with the coordinator reviewing, and the chat stays with the colleague. The coordinator's set_task_contract was
// refused as "Only the task's active owner…" because the owner was compared with the chat's bot; no worker ever started.
test("the coordinator of a coding task records its contract in a chat that belongs to another bot", async () => {
  const s = await setup(), colleagueChat = createConversation("Asked a colleague", "coder");
  const p = parent(s, { checks: false, conversation: colleagueChat });
  assert.equal(codingTask(p.entry.run.id)?.orchestratorBotId, "spark");
  assert.equal(getAgentState(p.conv.id).contract, null);
  // The coordinator speaks in the run: it owns the task, whoever the chat belongs to.
  const saved = (await executeTool("set_task_contract", contractArgs(), p.context)).result;
  assert.equal(saved.saved, true, JSON.stringify(saved));
  assert.equal(getAgentState(p.conv.id).contract.requirements.length, 1);
  // Its checks can be revised the same way, by the same function.
  const linked = (await executeTool("revise_checks", linkProjectTest.args, p.context)).result;
  assert.equal(linked.error, undefined, JSON.stringify(linked));
  // The colleague is not the owner: the bot the chat belongs to cannot change the coordinator's contract.
  assert.throws(() => recordTaskContract(p.entry.run.id, contract(p.entry.run.id), [], "coder"), /Only the task's active owner may record or change its contract/);
  // A call that names no bot is judged by the chat's bot, as before: here that is the colleague, so it is refused too.
  assert.throws(() => recordTaskContract(p.entry.run.id, contract(p.entry.run.id)), /Only the task's active owner/);
  assert.doesNotThrow(() => recordTaskContract(p.entry.run.id, contract(p.entry.run.id), [], "spark"));
});
