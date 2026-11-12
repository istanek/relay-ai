import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contractInput, fakeProvider, jevAnswers, reply, tempWorkspace, useProvider } from './helpers.mjs';
import { addMessage, closeDb, createConversation, getAgentState, listMessages, saveVerification } from '../lib/storage/db.ts';
import { beginRun, stopRun } from '../lib/agent/runs.ts';
import { executeRun } from '../lib/agent/execution.ts';
import { getBot, saveBot } from '../lib/team/bots.ts';
import { delegatedRuns } from '../lib/team/delegation.ts';
import { pinCodingConfig, prepareCodingConfig, saveCodingOrchestrationConfig } from '../lib/team/codingOrchestrationState.ts';
import { finalReviewEvidence } from '../lib/review/finalReviewEvidence.ts';
import { codingReviewState } from '../lib/team/codingOrchestration.ts';
import { verificationIsCurrent } from '../lib/review/artifactVerification.ts';
import { queueMessage, queuedMessages } from '../lib/agent/steering.ts';
import { recordExternalOperation, operationsForRun } from '../lib/tools/toolOperations.ts';
import { reserveTaskRound, taskRequestAllowance } from '../lib/team/taskCoordinator.ts';
import { PROGRESS_CORRECTION } from '../lib/agent/runProgress.ts';
import { pendingApprovals, decideApproval } from '../lib/tools/toolApprovals.ts';

const initial = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

// Actual runChat through executeRun, actual child dispatch/files/checks/reviewer.
// Only provider responses are scripted; this is not a successful live-model trial.
async function scenario(mode = 'complete') {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  const source = 'export const VERSION = "v2";\n// Reviewed current implementation.\n';
  const contract = contractInput({ objective: 'Deliver the current source with measured checks and review', scope: ['result.js'], constraints: [],
    acceptance: ['VERSION is v2'], checks: [{ kind: 'file_contains', target: 'result.js', expected: mode === 'failed' ? 'v3' : 'v2', description: 'Exact output version' }],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }],
    finalReviews: [{ botId: 'reviewer', paths: ['result.js'] }], decisions: [], risks: [] });
  let owner = 0, worker = 0, reviewer = 0, closing = 0, closingRows = [], remaining = Infinity, entry, conversation;
  let correctionSeen = false, reviewRequests = 0;
  const events = [];
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: '' } }] }));
    if (body.model === 'worker-model') return reply(response, worker++ === 0
      ? { calls: [{ name: 'write_file', args: { path: 'result.js', content: source } }] }
      : { content: 'The implementation is saved. The parent must inspect, verify and read the reviewer findings.' });
    if (body.model === 'review-model') return reply(response, reviewer++ === 0
      ? { calls: [{ name: 'read_file', args: { path: 'result.js', max_lines: mode === 'partial-review' ? 1 : 200 } }] }
      : { content: 'The inspected source exports VERSION v2. No source defect was found in the inspected portion; unexecuted behavior remains unverified.' });
    const tools = body.tools?.length;
    if (!tools) {
      closing++; closingRows = listMessages(conversation.id).filter(row => row.role === 'tool').map(row => row.id);
      assert.ok(correctionSeen || mode === 'round-limit', 'An actual action-capable correction precedes stagnation closure');
      // Inspection now verifies automatically even if the model omits its own
      // verify_task call. This case still exercises genuinely missing evidence
      // at the recorded-only gate, which may not start a new check to replace it.
      if (mode === 'missing-verification') saveVerification(conversation.id, null);
      if (mode === 'stale') writeFileSync(join(temp.path, 'result.js'), source + '// later external edit\n');
      if (mode === 'steering') queueMessage(conversation.id, entry.run.id, 'Also change the output to v3.');
      if (mode === 'remote-unknown') recordExternalOperation(entry.run.id, temp.path, 'browser', { action: 'click' }, 'Remote request was dispatched, outcome remains unknown.');
      if (mode === 'deadline') remaining = 500;
      if (mode === 'shared-limit') while ((taskRequestAllowance(entry.run.id)?.usableRequests ?? 0) > 0) reserveTaskRound(entry.run.id);
      if (mode === 'stop') stopRun(entry.run.id);
      return reply(response, { content: mode === 'empty' ? '' : 'The [current source](result.js) is delivered. The recorded version check and current source review support this result; unexecuted behavior is not claimed.',
        ...(mode === 'partial' ? { finish: 'length' } : {}),
        ...(mode === 'tool-response' ? { calls: [{ name: 'write_file', args: { path: 'forbidden.txt', content: 'must never execute' } }] } : {}) });
    }
    correctionSeen ||= body.messages.some(message => typeof message.content === 'string' && message.content.includes(PROGRESS_CORRECTION));
    const step = owner++;
    if (step === 0) return reply(response, { calls: [{ name: 'set_task_contract', args: contract }] });
    if (step === 1) return reply(response, { calls: [{ name: mode === 'required-jev' ? 'write_file' : 'dispatch_coding_worker',
      args: mode === 'required-jev' ? { path: 'result.js', content: source } : { title: 'Implement version', prompt: 'Write result.js exporting VERSION v2. Return actual results.' } }] });
    if (step === 2 && mode !== 'missing-review') return reply(response, { calls: [{ name: 'delegate_tasks', args: { tasks: [{ bot_id: 'reviewer', title: 'Current source review', prompt: 'Read result.js and report concrete current-source findings and limitations. Do not execute behavior.' }] } }] });
    if (step === 3 && mode !== 'missing-owner-read') return reply(response, { calls: [{ name: 'read_file', args: { path: 'result.js' } }] });
    if (step === 4 && mode !== 'missing-verification') return reply(response, { calls: [
      ...(mode === 'in-progress-plan' ? [{ name: 'update_plan', args: { steps: [{ step: 'Reconcile progress report with final verification', status: 'in_progress' }] } }] : []),
      { name: 'verify_task', args: {} },
    ] });
    return reply(response, { calls: Array.from({ length: 9 }, () => ({ name: 'list_files', args: {} })) });
  }); cleanup.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), AGENT_AUTO_LEARN: 'false',
    SPARK_MCP_SERVERS: '', IMAGE_GENERATOR_ENDPOINT: '', AGENT_MAX_RUN_SECONDS: '0',
    LLM_CONTEXT_TOKENS: '65536', LLM_MAX_TOKENS: '4096', LLM_MAX_ROUNDS: mode === 'round-limit' ? '6' : '30', SPARK_TASK_MAX_ROUNDS: '200' });
  saveBot({ ...getBot('coder'), endpoint: 'test', model: 'worker-model' });
  saveBot({ ...getBot('reviewer'), endpoint: 'test', model: 'review-model' });
  if (mode === 'required-jev') {
    const jev = await fakeProvider((body, response) => { if (body.questions?.unsupported_completion) reviewRequests++; response.end(JSON.stringify(jevAnswers(body))); });
    cleanup.push(() => jev.close());
    Object.assign(process.env, { TYPESAFE_ENABLED: 'true', TYPESAFE_API_KEY: 'local-test-key', TYPESAFE_BASE_URL: jev.url });
  }
  conversation = createConversation('Stagnation final delivery', 'spark');
  entry = beginRun(conversation.id, temp.path, 'test', 'owner-model'); entry.remainingMs = () => remaining;
  if (mode !== 'required-jev') { saveCodingOrchestrationConfig({ orchestratorBotId: 'spark', workerBotId: 'coder', maxRepairs: 1 }); pinCodingConfig(entry.run.id, prepareCodingConfig()); }
  addMessage(conversation.id, 'user', 'Implement result.js, obtain current source findings, inspect and verify, then deliver the result.', { runId: entry.run.id });
  const outcome = await executeRun(entry, event => events.push(event), mode === 'terminal-change' ? { beforeFinish: async () => writeFileSync(join(temp.path, 'result.js'), source + '// changed at terminal fence') } : {});
  const rows = listMessages(conversation.id), laterTools = rows.filter(row => row.role === 'tool' && !closingRows.includes(row.id));
  assert.equal(closing, 1, 'The bounded action loop receives exactly one closing response');
  assert.deepEqual(laterTools, [], 'Recorded-only completion cannot dispatch verification, review, recovery or any provider tool');
  assert.ok(provider.requests.length < 20);
  return { ...outcome, entry, conversation, temp, source, rows, events, correctionSeen, reviewRequests,
    current: verificationIsCurrent(conversation.id, temp.path), finalReview: finalReviewEvidence(entry.run.id), ownerGap: codingReviewState(entry.run.id, true) };
}

test('stagnation closing response passes ordinary current owner, verification and teammate gates before completing', { timeout: 30000 }, async () => {
  const s = await scenario();
  assert.equal(s.run.status, 'completed', s.run.error); assert.equal(s.run.error, '');
  assert.equal(s.current, true); assert.equal(s.finalReview.complete, true); assert.equal(s.ownerGap, null);
  assert.equal(delegatedRuns(s.run.id).length, 2);
  assert.ok(s.correctionSeen);
  assert.equal(readFileSync(join(s.temp.path, 'result.js'), 'utf8'), s.source);
});

// The plan is informational, and a reviewer's answer after the last change is the review (no line coverage).
for (const mode of ['partial-review', 'in-progress-plan']) test(`stagnation closing completes on recorded evidence: ${mode}`, { timeout: 30000 }, async () => {
  const s = await scenario(mode);
  assert.equal(s.run.status, 'completed', s.run.error);
  assert.equal(s.current, true); assert.equal(s.finalReview.complete, true); assert.equal(s.ownerGap, null);
  if (mode === 'in-progress-plan') assert.equal(getAgentState(s.conversation.id).plan[0].status, 'in_progress', 'The plan is not a completion gate');
});

test('a verified stagnation closing completes without a new Jev answer review (an uncertain Jev only warns on verified work)', { timeout: 30000 }, async () => {
  const s = await scenario('required-jev');
  assert.equal(s.run.status, 'completed', s.run.error);
  assert.equal(s.reviewRequests, 1, 'Only the original consultant review ran; no closing answer review is dispatched');
});

for (const mode of ['failed', 'missing-verification', 'stale', 'missing-review', 'missing-owner-read', 'steering', 'remote-unknown', 'empty', 'partial', 'tool-response', 'terminal-change']) {
  test(`stagnation closing retains incomplete outcome: ${mode}`, { timeout: 30000 }, async () => {
    const s = await scenario(mode);
    assert.equal(s.run.status, 'needs_review', s.run.error);
    if (mode === 'failed') assert.equal(getAgentState(s.conversation.id).verification.passed, false);
    if (mode === 'steering') assert.ok(queuedMessages(s.conversation.id).some(item => item.content.includes('v3')));
    if (mode === 'remote-unknown') assert.ok(operationsForRun(s.run.id).some(operation => operation.state === 'remote_outcome_unknown'));
    if (mode === 'required-jev') assert.equal(s.reviewRequests, 1, 'Only the original consultant review ran; no closing answer review is dispatched');
    if (mode === 'partial') assert.ok(s.rows.some(row => row.state === 'error' && row.detail.includes('partial')));
  });
}
// Limit closings are judged on recorded evidence like stagnation closings: verified, reviewed work is not lost to a limit.
for (const mode of ['deadline', 'shared-limit', 'round-limit']) test(`a ${mode} closing with verified and reviewed work completes on recorded evidence`, { timeout: 30000 }, async () => {
  const s = await scenario(mode);
  assert.equal(s.run.status, 'completed', s.run.error);
  assert.equal(s.current, true); assert.equal(s.finalReview.complete, true);
});
test('Stop wins over a complete stagnation closing response', { timeout: 30000 }, async () => {
  const s = await scenario('stop'); assert.equal(s.run.status, 'stopped');
});

for (const scopeOnly of [false, true]) test(`a stagnant research summary cannot acquire completion from ${scopeOnly ? 'a genuine empty output-scope receipt' : 'absence of artifact obligations'}`, async () => {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  let count = 0, closing = 0;
  const provider = await fakeProvider((body, response) => {
    if (!body.tools?.length) { closing++; return reply(response, { content: 'I have not obtained the requested research; the remaining work is unfinished.' }); }
    const step = count++;
    if (scopeOnly && step === 0) return reply(response, { calls: [{ name: 'run_command', args: { command: 'node --version', outputs: [] } }] });
    if (scopeOnly && step === 1) return reply(response, { calls: [{ name: 'verify_task', args: { outputs: [] } }] });
    return reply(response, { calls: Array.from({ length: 9 }, () => ({ name: 'list_files', args: {} })) });
  }); cleanup.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), AGENT_AUTO_LEARN: 'false',
    AGENT_MAX_RUN_SECONDS: '0', LLM_MAX_ROUNDS: '20', LLM_CONTEXT_TOKENS: '65536' });
  const chat = createConversation('Unfinished research', 'spark'), entry = beginRun(chat.id, temp.path, 'test', 'test-model');
  addMessage(chat.id, 'user', 'Research the unresolved question.', { runId: entry.run.id });
  const result = await executeRun(entry);
  assert.equal(result.run.status, 'needs_review'); assert.equal(closing, 1);
  assert.match(result.run.error, /repeated inspections/);
  assert.doesNotMatch(result.run.error, /Verification incomplete/);
  const verification = getAgentState(chat.id).verification;
  if (scopeOnly) {
    assert.ok(verification, JSON.stringify(listMessages(chat.id).filter(row => row.name === 'verify_task').map(row => ({ content: row.content, detail: row.detail }))));
    assert.equal(verification.passed, true, 'The production receipt only acknowledges no file outputs');
    assert.deepEqual(verification.results, []); assert.deepEqual(verification.artifacts, []);
    assert.equal(verificationIsCurrent(chat.id, temp.path), true, 'Current empty scope is not substantive completion evidence');
    assert.equal(listMessages(chat.id).filter(row => row.name === 'verify_task').length, 1, 'No automatic extra verification ran');
  } else assert.equal(verification, null);
});

test('an actual approved handoff cannot finish with a stale transfer acknowledgement in its stagnation summary', { timeout: 30000 }, async () => {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  let closing = 0;
  const provider = await fakeProvider((body, response) => {
    if (body.model === 'owner-model') return reply(response, { calls: [{ name: 'handoff_to_bot', args: { bot_id: 'coder', reason: 'Mia should implement the requested output.' } }] });
    if (!body.tools?.length) { closing++; return reply(response, { content: 'Please approve the transfer to Mia.' }); }
    return reply(response, { calls: Array.from({ length: 9 }, () => ({ name: 'list_files', args: {} })) });
  }); cleanup.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), AGENT_AUTO_LEARN: 'false',
    AGENT_MAX_RUN_SECONDS: '0', LLM_MAX_ROUNDS: '20', LLM_CONTEXT_TOKENS: '65536' });
  saveBot({ ...getBot('coder'), name: 'Mia', endpoint: 'test', model: 'recipient-model' });
  const chat = createConversation('Stagnant handoff', 'spark'), entry = beginRun(chat.id, temp.path, 'test', 'owner-model');
  addMessage(chat.id, 'user', 'Ask Mia to implement the requested output.', { runId: entry.run.id });
  const running = executeRun(entry);
  const approval = (async () => {
    for (let i = 0; i < 1000; i++) {
      const item = pendingApprovals(chat.id).find(value => value.tool === 'handoff_to_bot');
      if (item) { decideApproval(item.id, entry.run.id, true); return; }
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('Expected the ordinary named handoff approval');
  })();
  const [result] = await Promise.all([running, approval]);
  assert.equal(result.run.status, 'needs_review'); assert.match(result.run.error, /transfer.*approved.*did not continue/i);
  assert.equal(closing, 1);
  const rows = listMessages(chat.id);
  assert.equal(rows.filter(row => row.name === 'handoff_to_bot').length, 1);
  assert.ok(rows.some(row => row.state === 'rejected' && row.content.includes('Please approve')));
  assert.equal(rows.some(row => row.name === 'verify_task' || row.name === 'review_answer'), false);
});
