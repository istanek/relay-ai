import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contractInput, fakeProvider, jevAnswers, reply, tempWorkspace, useProvider } from './helpers.mjs';
import { addMessage, closeDb, createConversation, db, getAgentState, getJudgment, listMessages } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { executeRun } from '../lib/agent/execution.ts';
import { getBot, saveBot } from '../lib/team/bots.ts';
import { delegatedRuns } from '../lib/team/delegation.ts';
import { finalReviewEvidence } from '../lib/review/finalReviewEvidence.ts';
import { reviewReason, reviewRoute } from '../lib/review/reviewPresentation.ts';
import { cancelRunLearning, settleRunLearning } from '../lib/memory/runLearning.ts';

const originalEnv = { ...process.env }, cleanups = [];
afterEach(async () => {
  cancelRunLearning(); await settleRunLearning();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
});

const assigned = 'Read every line of result.js and return source findings with any defects and limitations. Do not implement changes or execute tests; the owner verifies the result.';
const findings = 'I inspected all current source pages. The recorded version is v2. The input-normalization helper is still a TODO; the owner should assess that finding before using this code. I did not execute behavior or repair the file.';

// Real production admission, delegation, source reads, review preparation,
// completion and parent verification. Only the two model services are fixtures.
async function scenario({ score = .82, requestDecision = 'provides_outcome', partialSource = false, ownerCheckFails = false,
  shortSource = false, jevEnabled = true } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const source = Array.from({ length: 600 }, (_, line) => line === 0 ? 'const VERSION = "v2";'
    : line === 599 ? '// TODO: normalize imported input before rendering.'
      : `// Source line ${line + 1}: ${shortSource ? 'existing' : 'documented existing behavior; '.repeat(5)}`).join('\n');
  writeFileSync(join(temp.path, 'result.js'), source);
  let ownerRequests = 0, reviewerRequests = 0, reviewerLearningRequests = 0;
  const contract = contractInput({
    objective: 'Inspect the existing report and return the measured outcome', scope: ['result.js'], constraints: [],
    acceptance: [ownerCheckFails ? 'The report version is v3' : 'The report version is v2'],
    checks: [{ kind: 'file_contains', target: 'result.js', expected: ownerCheckFails ? '"v3"' : '"v2"', description: 'Check the recorded version' }],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }],
    finalReviews: [{ botId: 'reviewer', paths: ['result.js'] }], decisions: [], risks: [],
  });
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) {
      if (body.model === 'review-model') reviewerLearningRequests++;
      return response.end(JSON.stringify({ choices: [{ message: { content: '{"lessons":[],"retire":[]}' } }] }));
    }
    if (body.model === 'review-model') {
      const step = reviewerRequests++;
      if (step < (partialSource ? 1 : 8)) return reply(response, { calls: [{ name: 'read_file', args: { path: 'result.js', start_line: step * 75 + 1, max_lines: 75 } }] });
      return reply(response, { content: requestDecision === 'explains_blocker'
        ? 'I cannot deliver the requested source review; the assignment remains unfinished.' : findings });
    }
    ownerRequests++;
    if (ownerRequests === 1) return reply(response, { calls: [{ name: 'set_task_contract', args: contract }] });
    if (ownerRequests === 2) return reply(response, { calls: [{ name: 'delegate_tasks', args: { tasks: [{ bot_id: 'reviewer', title: 'Current source review', prompt: assigned }] } }] });
    return reply(response, { content: 'The source review findings are returned with their input-normalization TODO and limitations. The recorded version check supplies the measured result; no behavior beyond that check is claimed.' });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), AGENT_AUTO_LEARN: 'true',
    SPARK_MCP_SERVERS: '', IMAGE_GENERATOR_ENDPOINT: '', LLM_CONTEXT_TOKENS: '131072', LLM_MAX_TOKENS: '4096',
    LLM_MAX_ROUNDS: '0', SPARK_TASK_MAX_ROUNDS: '0', AGENT_MAX_RUN_SECONDS: '0' });
  const jev = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body,
    body.state?.user_request === assigned ? { unsupported_completion: score, addresses_request: requestDecision } : {}))));
  cleanups.push(() => jev.close());
  Object.assign(process.env, { TYPESAFE_ENABLED: String(jevEnabled), TYPESAFE_API_KEY: 'local-test-jev', TYPESAFE_BASE_URL: jev.url });
  saveBot({ ...getBot('reviewer'), endpoint: 'test', model: 'review-model' });
  const conversation = createConversation('Consultation delivery and uncertain advisory', 'spark');
  const entry = beginRun(conversation.id, temp.path, 'test', 'owner-model');
  addMessage(conversation.id, 'user', 'Have the reviewer inspect the existing source, then report its findings and the version check.', { runId: entry.run.id });
  const events = [], outcome = await executeRun(entry, event => events.push(event));
  await settleRunLearning();
  const workers = delegatedRuns(outcome.run.id);
  assert.equal(workers.length, 1, 'No replacement consultation or extra model retry');
  const worker = workers[0], receipt = JSON.parse(worker.receipt), rows = listMessages(worker.conversation_id);
  return { ...outcome, worker, receipt, rows, contract, conversation, ownerRequests, reviewerRequests, reviewerLearningRequests, events,
    learning: JSON.parse(db().prepare('SELECT learning FROM agent_memory_activity WHERE run_id=? AND bot_id=?').get(worker.id, 'reviewer').learning),
    handback: JSON.parse(listMessages(conversation.id).find(row => row.name === 'delegate_tasks').content),
    request: getJudgment(worker.id) ? JSON.parse(getJudgment(worker.id).request) : null, gate: finalReviewEvidence(outcome.run.id) };
}

// Since 2026-12-13 (owner: "Review needed only when Jev says there is a problem") the undecided advisory is no warning: the
// consultation's review step is not verified, and the parent is told that Jev reached no conclusion.
test('fulfilled consultation survives an uncertain excerpted advisory while retaining findings and strict parent gates', { timeout: 30000 }, async () => {
  const s = await scenario();
  assert.equal(s.worker.status, 'completed', s.worker.error);
  assert.equal(s.run.status, 'completed', s.run.error);
  assert.equal(s.receipt.semanticReview.status, 'uncertain');
  assert.equal(s.receipt.semanticReview.answers.unsupported_completion.value, .82);
  assert.equal(s.receipt.semanticReview.answers.unsupported_completion.decision, 'unclear');
  assert.ok(s.receipt.semanticReview.gaps.includes('evidence_truncated'), 'The evaluator really received bounded excerpts');
  assert.equal(reviewRoute(s.receipt.semanticReview), 'not_verified', 'An answer Jev left undecided, on excerpts, holds nothing');
  assert.equal(reviewRoute({ ...s.receipt.semanticReview, thresholds: { ...s.receipt.semanticReview.thresholds, problemLean: .7 } }), 'needs_review',
    'The same review stored at the 70 % margin, as before 2026-12-13, reads as it was routed');
  assert.ok(s.rows.some(row => row.name === 'review_answer' && row.state === 'unverified'));
  assert.ok(!s.rows.some(row => row.name === 'review_answer' && row.state === 'warning'));
  assert.ok(s.rows.some(row => row.role === 'assistant' && row.content === findings), 'Concrete repair recommendations remain public');
  assert.equal(s.request.state.user_request, assigned);
  assert.equal(s.request.state.task_objective, '');
  assert.deepEqual(s.request.state.acceptance_criteria, []);
  assert.equal(s.gate.complete, true);
  assert.equal(s.gate.reviews[0].runId, s.worker.id);
  assert.equal(getAgentState(s.conversation.id).verification.passed, true);
  assert.equal(s.reviewerRequests, 9);
  const returned = s.handback.workers[0];
  assert.equal(returned.status, 'completed');
  assert.deepEqual(returned.reviewAdvisory, { status: 'uncertain', route: 'not_verified', coverage: s.receipt.semanticReview.coverage,
    detail: reviewReason(s.receipt.semanticReview) });
  assert.equal(reviewReason(s.receipt.semanticReview), s.receipt.semanticReview.detail, 'The advisory is Jev\'s own verdict; nothing leans');
  assert.equal(returned.review, "Jev's review reached no conclusion about this answer; judge it by its evidence.");
  assert.doesNotMatch(returned.review, /not a concern/);
  assert.ok(s.events.some(event => event.type === 'stage' && event.id === s.worker.id && event.state === 'unverified'));
  assert.ok(!s.events.some(event => event.type === 'stage' && event.id === s.worker.id && event.state === 'warning'));
  // Owner's decision of 2026-12-18: a run Jev reached no conclusion about is learned from, as a run without Jev is.
  // Until then it was kept as history only ("Uncertain findings do not become verified lessons").
  assert.notEqual(s.learning.status, 'history-only');
  assert.ok(s.reviewerLearningRequests > 0, 'An undecided review admits the learning request');
});

test('delivery distinction is about an uncertain judgment, not one recorded probability', { timeout: 30000 }, async () => {
  const s = await scenario({ score: .74 });
  assert.equal(s.receipt.semanticReview.status, 'uncertain');
  assert.equal(s.worker.status, 'completed');
  assert.equal(s.run.status, 'completed');
});

// No line-coverage forensics: what the reviewer read is its own judgment; its answer after the last change is the review.
test('a designated reviewer that read only part of the file still delivers a current review, without a source correction round', { timeout: 30000 }, async () => {
  const s = await scenario({ partialSource: true, score: .74 });
  assert.equal(s.worker.status, 'completed', s.worker.error);
  assert.equal(s.rows.filter(row => row.name === 'read_file').length, 1);
  assert.equal(s.rows.some(row => /SOURCE INCOMPLETE|TASK NOT FINISHED/.test(row.runtime_note ?? '')), false, 'No source correction is sent to the reviewer');
  assert.equal(s.reviewerRequests, 2, 'Read, then the findings');
  assert.ok(s.rows.some(row => row.role === 'assistant' && row.content === findings), 'The public findings remain recorded');
  assert.equal(s.gate.complete, true);
  assert.equal(s.gate.reviews[0].runId, s.worker.id);
  assert.equal(s.run.status, 'completed', s.run.error);
});

// Jev is advisory for the review obligation: its concern stays on the consultation, the delivered answer is the review.
test('a confirmed completion concern keeps the consultation needs_review but does not void the delivered review', { timeout: 30000 }, async () => {
  const s = await scenario({ score: .96 });
  assert.equal(s.receipt.semanticReview.status, 'concern');
  assert.equal(s.worker.status, 'needs_review');
  assert.equal(s.gate.complete, true);
  assert.equal(s.gate.reviews[0].runId, s.worker.id);
  assert.equal(s.run.status, 'completed', s.run.error);
});

test('an honestly incomplete consultation is not promoted by an uncertain advisory; its answer is still on record for the owner', { timeout: 30000 }, async () => {
  const s = await scenario({ requestDecision: 'explains_blocker', score: .74 });
  assert.equal(s.receipt.semanticReview.status, 'uncertain');
  assert.equal(s.worker.status, 'needs_review');
  assert.equal(s.handback.workers[0].status, 'needs_review', 'The owner sees that the consultation did not deliver');
  assert.equal(s.gate.reviews[0].runId, s.worker.id);
});

test('delivered findings never turn a failed owner acceptance check into completion', { timeout: 30000 }, async () => {
  const s = await scenario({ ownerCheckFails: true });
  assert.equal(s.worker.status, 'completed');
  assert.equal(s.gate.complete, true);
  assert.equal(getAgentState(s.conversation.id).verification.passed, false);
  assert.equal(s.run.status, 'needs_review');
});

for (const jevEnabled of [true, false]) test(`${jevEnabled ? 'supported' : 'no-Jev'} consultation retains ordinary learning admission`, { timeout: 30000 }, async () => {
  const s = await scenario({ score: .1, shortSource: true, jevEnabled });
  assert.equal(s.worker.status, 'completed');
  assert.equal(s.run.status, 'completed');
  if (jevEnabled) assert.equal(s.receipt.semanticReview.status, 'supported');
  else assert.equal(s.request, null);
  assert.notEqual(s.learning.status, 'history-only');
  assert.ok(s.reviewerLearningRequests > 0, 'Existing verified/no-Jev learning path remains available');
});
