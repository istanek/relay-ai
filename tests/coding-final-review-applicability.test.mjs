import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contractInput, fakeProvider, jevAnswers, reply, tempWorkspace, useProvider } from './helpers.mjs';
import { addMessage, closeDb, createConversation, db, getAgentState, getJudgment, getRun, insertRun, listMessages, saveJudgment } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { executeRun } from '../lib/agent/execution.ts';
import { getBot, saveBot } from '../lib/team/bots.ts';
import { delegatedRuns } from '../lib/team/delegation.ts';
import { pinCodingConfig, prepareCodingConfig, saveCodingOrchestrationConfig } from '../lib/team/codingOrchestrationState.ts';
import { codingReviewApplicability } from '../lib/review/reviewApplicability.ts';
import { finalReviewEvidence } from '../lib/review/finalReviewEvidence.ts';
import { buildReceipt } from '../lib/storage/receipts.ts';
import { bindRunToTask, taskContext } from '../lib/team/taskCoordinator.ts';
import { receiptReviewSummary } from '../lib/review/reviewPresentation.ts';

const initial = { ...process.env }, cleanup = [];
const codingNA = { applicability: 'not_applicable', reason: 'coding_orchestration' };
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const assignment = 'Read the actual current result.js and return source findings, defects and limitations. Do not implement or execute tests; the owner verifies behavior.';
const findings = 'I inspected the supplied current source. VERSION is v2. These are source findings; I did not execute behavior. The owner must assess the current checks.';

// Production owner admission -> coding worker mutation -> consultation -> source
// inspection -> verification -> completion. Model/Jev replies are controlled
// HTTP fixtures, not evidence that a real model/service will complete the task.
async function scenario({ partialSource = false, failedOwnerCheck = false, omitOwnerRead = false,
  evidence = 'source', declared = true, coding = true } = {}) {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  const source = 'export const VERSION = "v2";\n' + Array.from({ length: 119 }, (_, i) => '// existing source line ' + (i + 2)).join('\n');
  let ownerCalls = 0, workerCalls = 0, reviewerCalls = 0, reviewerJudgments = 0;
  const contract = contractInput({ objective: 'Repair source and deliver measured findings', scope: ['result.js'], constraints: [],
    acceptance: ['The output version is ' + (failedOwnerCheck ? 'v3' : 'v2')],
    checks: [{ kind: 'file_exists', target: 'result.js', description: 'Deliver the source' },
      { kind: 'file_contains', target: 'result.js', expected: failedOwnerCheck ? '"v3"' : '"v2"', description: 'Check the version' }],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0, 1] }],
    ...(declared ? { finalReviews: [{ botId: 'reviewer', paths: ['result.js'] }] } : {}), decisions: [], risks: [] });
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: '' } }] }));
    if (body.model === 'worker-model') return reply(response, workerCalls++ === 0
      ? { calls: [{ name: 'write_file', args: { path: 'result.js', content: source } }] }
      : { content: 'The source was written. Assess the actual returned check results; this handback is not owner completion.' });
    if (body.model === 'review-model') {
      const step = reviewerCalls++;
      if (evidence === 'research') return reply(response, step === 0
        ? { calls: [{ name: 'history_recall', args: { query: 'source' } }] }
        : step === 1 ? { calls: [{ name: 'read_file', args: { path: 'result.js', max_lines: 200 } }] } : { content: findings });
      if (step === 0) return reply(response, { calls: [{ name: 'read_file', args: { path: 'result.js', max_lines: partialSource ? 10 : 200 } }] });
      if (step === 1 && evidence === 'mixed') return reply(response, { calls: [{ name: 'history_recall', args: { query: 'source' } }] });
      return reply(response, { content: findings });
    }
    const step = ownerCalls++;
    if (step === 0) return reply(response, { calls: [{ name: 'set_task_contract', args: contract }] });
    if (step === 1) return reply(response, { calls: [{ name: coding ? 'dispatch_coding_worker' : 'write_file',
      args: coding ? { title: 'Implement output version', prompt: 'Create result.js exporting VERSION v2. Preserve the frozen contract and report actual checks.' } : { path: 'result.js', content: source } }] });
    if (step === 2) return reply(response, { calls: [{ name: 'delegate_tasks', args: { tasks: [{ bot_id: 'reviewer', title: 'Einstein final code review', prompt: assignment }] } }] });
    if (step === 3 && !omitOwnerRead) return reply(response, { calls: [{ name: 'read_file', args: { path: 'result.js' } }] });
    if (step <= 4) return reply(response, { calls: [{ name: 'verify_task', args: {} }] });
    return reply(response, { content: 'The current source and returned findings are available. The recorded checks describe the measured version; there is no claim of untested behavior.' });
  });
  cleanup.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'),
    SPARK_MCP_SERVERS: '', IMAGE_GENERATOR_ENDPOINT: '', AGENT_AUTO_LEARN: 'false',
    LLM_CONTEXT_TOKENS: '65536', LLM_MAX_TOKENS: '4096', LLM_MAX_ROUNDS: '20', SPARK_TASK_MAX_ROUNDS: '80' });
  const jev = await fakeProvider((body, response) => {
    const final = Boolean(body.questions?.unsupported_completion);
    if (final && body.state?.user_request === assignment) reviewerJudgments++;
    return response.end(JSON.stringify(jevAnswers(body, final && body.state?.user_request === assignment
      ? { unsupported_completion: .96, addresses_request: 'provides_outcome' } : {})));
  });
  cleanup.push(() => jev.close());
  Object.assign(process.env, { TYPESAFE_ENABLED: 'true', TYPESAFE_API_KEY: 'local-test-key', TYPESAFE_BASE_URL: jev.url });
  saveBot({ ...getBot('coder'), endpoint: 'test', model: 'worker-model' });
  saveBot({ ...getBot('reviewer'), endpoint: 'test', model: 'review-model' });
  const conversation = createConversation('Source review policy', 'spark');
  const entry = beginRun(conversation.id, temp.path, 'test', 'owner-model');
  if (coding) {
    saveCodingOrchestrationConfig({ orchestratorBotId: 'spark', workerBotId: 'coder', maxRepairs: 1 });
    pinCodingConfig(entry.run.id, prepareCodingConfig());
  }
  addMessage(conversation.id, 'user', 'Repair result.js, ask the reviewer for findings and inspect and verify the current output.', { runId: entry.run.id });
  const outcome = await executeRun(entry);
  const children = delegatedRuns(entry.run.id).filter(run => JSON.parse(run.bot_snapshot).id === 'reviewer');
  assert.equal(children.length, 1, 'No replacement review or test-only auto retry');
  const child = children[0], task = taskContext(child.id), receipt = JSON.parse(child.receipt);
  return { ...outcome, child, task, receipt, temp, source, contract, conversation, reviewerCalls, reviewerJudgments,
    rows: listMessages(child.conversation_id), gate: finalReviewEvidence(entry.run.id) };
}

test('designated local source consultation uses the coding workflow, with real owner/source/verification gates', { timeout: 30000 }, async () => {
  const s = await scenario();
  assert.equal(s.child.status, 'completed', s.child.error);
  assert.equal(s.run.status, 'completed', s.run.error);
  assert.deepEqual(codingReviewApplicability(s.child.id), codingNA);
  assert.deepEqual(s.receipt.jevReview, codingNA);
  assert.equal(s.receipt.semanticReview, null);
  assert.equal(getJudgment(s.child.id), null);
  assert.equal(s.reviewerJudgments, 0, 'No final Jev evaluation of the code-source consultation');
  assert.equal(s.reviewerCalls, 2);
  assert.ok(s.rows.some(row => row.role === 'assistant' && row.content === findings));
  assert.equal(s.gate.complete, true);
  assert.equal(s.gate.reviews[0].runId, s.child.id);
  assert.equal(getAgentState(s.conversation.id).verification.passed, true);
  assert.ok(listMessages(s.conversation.id).some(row => row.name === 'read_file' && row.run_id === s.run.id));
});

// Jev's concern stays on the consultation; for the owner's review obligation Jev is advisory.
for (const evidence of ['research', 'mixed']) test(evidence + ' evidence by the designated bot keeps actual Jev review and its strong concern', { timeout: 30000 }, async () => {
  const s = await scenario({ evidence });
  assert.ok(s.rows.some(row => row.role === 'tool' && row.name === 'history_recall' && row.state === 'done'), 'Allowed recall really ran');
  assert.ok(s.rows.some(row => row.role === 'tool' && row.name === 'read_file' && row.state === 'done'), 'The designated reviewer also inspected current source');
  assert.equal(codingReviewApplicability(s.child.id), undefined);
  assert.ok(s.reviewerJudgments >= 1);
  assert.equal(s.receipt.semanticReview.status, 'concern');
  assert.equal(s.receipt.semanticReview.answers.unsupported_completion.value, .96);
  assert.equal(s.child.status, 'needs_review');
  assert.equal(s.gate.complete, true);
  assert.equal(s.gate.reviews[0].runId, s.child.id);
  assert.equal(s.run.status, 'completed', s.run.error);
});

for (const options of [{ coding: false }, { declared: false }]) test('ordinary/name-only consultation remains reviewed: ' + JSON.stringify(options), { timeout: 30000 }, async () => {
  const s = await scenario(options);
  assert.equal(codingReviewApplicability(s.child.id), undefined);
  assert.ok(s.reviewerJudgments >= 1);
  assert.equal(s.receipt.semanticReview.status, 'concern');
  assert.equal(s.child.status, 'needs_review');
});

// No line coverage: a code-source reviewer that read part of the file returns its findings without a correction round.
test('a code-source consultation that read part of the file returns its findings as the review', { timeout: 30000 }, async () => {
  const s = await scenario({ partialSource: true });
  assert.deepEqual(codingReviewApplicability(s.child.id), codingNA);
  assert.equal(s.child.status, 'completed', s.child.error);
  assert.equal(s.reviewerCalls, 2, 'Read, then findings');
  assert.ok(s.rows.some(row => row.role === 'assistant' && row.content === findings), 'Findings remain recorded');
  assert.equal(s.reviewerJudgments, 0);
  assert.equal(s.gate.complete, true);
  assert.equal(s.run.status, 'completed', s.run.error);
});

test('source-only reviewer delivery cannot replace owner source inspection', { timeout: 30000 }, async () => {
  const s = await scenario({ omitOwnerRead: true });
  assert.equal(s.child.status, 'completed');
  assert.equal(s.gate.complete, true);
  assert.equal(s.run.status, 'needs_review');
  assert.match(s.run.error, /^The worker's result has not been reviewed yet: The main bot must read the current resulting files/);
});

test('source-only reviewer delivery cannot override failed owner acceptance', { timeout: 30000 }, async () => {
  const s = await scenario({ failedOwnerCheck: true });
  assert.equal(s.child.status, 'completed');
  assert.equal(s.gate.complete, true);
  assert.equal(getAgentState(s.conversation.id).verification.passed, false);
  assert.equal(s.run.status, 'needs_review');
});

test('same-task relation, saved identity, workspace and actual matched source remain mandatory', { timeout: 30000 }, async () => {
  const s = await scenario(), original = getRun(s.child.id);
  const binding = db().prepare('SELECT * FROM task_attempts WHERE run_id=?').get(s.child.id);
  assert.deepEqual(codingReviewApplicability(s.child.id), codingNA);
  db().prepare('DELETE FROM delegated_runs WHERE run_id=?').run(s.child.id);
  assert.equal(codingReviewApplicability(s.child.id), undefined, 'A task relation alone is not a consultation');
  db().prepare('INSERT INTO delegated_runs VALUES (?,?,?)').run(s.child.id, s.run.id, 'Final code review');
  const unrelatedChat = createConversation('Unrelated task', 'spark');
  insertRun({ id: 'unrelated-root', conversation_id: unrelatedChat.id, workspace: s.temp.path,
    status: 'completed', endpoint: 'test', model: 'test', started: Date.now() });
  const unrelated = bindRunToTask('unrelated-root');
  db().prepare('UPDATE task_attempts SET parent_run_id=? WHERE run_id=?').run('unrelated-root', s.child.id);
  assert.equal(codingReviewApplicability(s.child.id), undefined, 'The canonical parent must match the delegated relation');
  db().prepare('UPDATE task_attempts SET parent_run_id=? WHERE run_id=?').run(binding.parent_run_id, s.child.id);
  db().prepare('UPDATE task_attempts SET task_id=? WHERE run_id=?').run(unrelated.taskId, s.child.id);
  assert.equal(codingReviewApplicability(s.child.id), undefined, 'A child in another task cannot borrow a coding parent');
  db().prepare('UPDATE task_attempts SET task_id=? WHERE run_id=?').run(binding.task_id, s.child.id);
  db().prepare('UPDATE runs SET bot_snapshot=? WHERE id=?').run(JSON.stringify({ id: 'unassigned', name: 'Einstein' }), s.child.id);
  assert.equal(codingReviewApplicability(s.child.id), undefined, 'Display names never establish required identity');
  db().prepare('UPDATE runs SET bot_snapshot=? WHERE id=?').run(original.bot_snapshot, s.child.id);
  const other = join(s.temp.path, 'other'); mkdirSync(other);
  writeFileSync(join(other, 'result.js'), s.source);
  db().prepare('UPDATE runs SET workspace=? WHERE id=?').run(other, s.child.id);
  assert.equal(codingReviewApplicability(s.child.id), undefined, 'Even identical source in another workspace is unrelated');
  db().prepare('UPDATE runs SET workspace=? WHERE id=?').run(original.workspace, s.child.id);
  const read = s.rows.find(row => row.name === 'read_file');
  db().prepare('UPDATE messages SET tool_call_id=? WHERE id=?').run('unmatched', read.id);
  assert.equal(codingReviewApplicability(s.child.id), undefined, 'A result without its actual source request is not evidence');
  db().prepare('UPDATE messages SET tool_call_id=? WHERE id=?').run(read.tool_call_id, read.id);
  writeFileSync(join(s.temp.path, 'result.js'), s.source + '\n// external change');
  assert.equal(codingReviewApplicability(s.child.id), undefined, 'A stale claimed SHA cannot establish current source');
});

test('rebuilding an earlier .88 concern preserves the raw judgment and historical status', { timeout: 30000 }, async () => {
  const s = await scenario();
  // Historical receipt fixture, not a production status conversion/migration.
  const historical = { status: 'concern', confidence: .97, detail: 'Stored unsupported completion concern', coverage: 'excerpted',
    gaps: ['tools_omitted'], answers: { unsupported_completion: { value: .88, decision: 'yes' },
      addresses_request: { decision: 'provides_outcome' } } };
  saveJudgment(s.child.id, 'historical-v33-input', { preserved: true }, historical);
  db().prepare("UPDATE runs SET status='needs_review',error=? WHERE id=?").run('Stored unsupported completion concern', s.child.id);
  const before = JSON.stringify({ run: getRun(s.child.id), judgment: getJudgment(s.child.id), rows: listMessages(s.child.conversation_id) });
  const receipt = buildReceipt(s.child.id);
  assert.equal(receipt.status, 'needs_review');
  assert.deepEqual(receipt.semanticReview, historical);
  assert.equal(receipt.jevReview, undefined);
  assert.equal(receiptReviewSummary(receipt).label, 'Jev: concern found');
  assert.equal(JSON.stringify({ run: getRun(s.child.id), judgment: getJudgment(s.child.id), rows: listMessages(s.child.conversation_id) }), before);
});

test('remote/research/recall tools cannot inherit the local-source exemption', { timeout: 30000 }, async () => {
  const s = await scenario();
  for (const name of ['fetch_page', 'web_search', 'x_search', 'mcp_call', 'history_recall', 'obs_recall']) {
    const id = 'mixed-' + name;
    const request = addMessage(s.child.conversation_id, 'assistant', '', { runId: s.child.id,
      toolCalls: JSON.stringify([{ id, type: 'function', function: { name, arguments: '{}' } }]) });
    const result = addMessage(s.child.conversation_id, 'tool', JSON.stringify({ text: 'Additional non-local evidence' }),
      { runId: s.child.id, name, toolCallId: id, state: 'done' });
    assert.equal(codingReviewApplicability(s.child.id), undefined, name);
    db().prepare('DELETE FROM messages WHERE id IN (?,?)').run(request.id, result.id);
  }
  assert.deepEqual(codingReviewApplicability(s.child.id), codingNA);
});
