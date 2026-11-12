import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contractInput, fakeProvider, jevAnswers, reply, tempWorkspace, useProvider } from './helpers.mjs';
import { addMessage, closeDb, createConversation, getAgentState, listMessages } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { executeRun } from '../lib/agent/execution.ts';
import { getBot, saveBot } from '../lib/team/bots.ts';
import { delegatedRuns, requestedReviewNote } from '../lib/team/delegation.ts';
import { finalReviewEvidence } from '../lib/review/finalReviewEvidence.ts';
import { cancelRunLearning, settleRunLearning } from '../lib/memory/runLearning.ts';

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  cancelRunLearning(); await settleRunLearning();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

async function scenario({ omitReview = false, changeBeforeFinish = false, internalBookkeeping = false, forgedModelCalls = false, repairs = 1 } = {}) {
  let runId;
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  let ownerRequests = 0, reviewerRequests = 0;
  const contract = contractInput({ objective: 'Save and independently review the report', scope: ['result.txt'], constraints: [],
    acceptance: ['The final report is v2'], checks: [{ kind: 'file_contains', target: 'result.txt', expected: 'v2', description: 'The report is v2' }],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }],
    finalReviews: [{ botId: 'reviewer', paths: ['result.txt', 'review-notes.txt'] }], decisions: [], risks: [] });
  const delegate = { calls: [{ name: 'delegate_tasks', args: { tasks: [{ bot_id: 'reviewer', title: 'Final report review', prompt: 'Read result.txt and review-notes.txt; return concrete findings on these current files.' }] } }] };
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: '{"lessons":[],"retire":[]}' } }] }));
    if (body.model === 'review-model') {
      reviewerRequests++;
      const step = (reviewerRequests - 1) % (internalBookkeeping ? forgedModelCalls ? 6 : 5 : 3);
      if (internalBookkeeping && step === 4 && forgedModelCalls) return reply(response, { calls:
        ['review_answer', 'recover_output', 'recover_stream', 'learn_run'].map(name => ({ name, args: {} })) });
      if (internalBookkeeping && step >= 4) return reply(response, { content: 'I inspected both current files and returned source findings; unexecuted behavior remains unverified.' });
      if (internalBookkeeping && step === 3) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        return response.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Interrupted findings' } }] })}\n\n`);
      }
      if (internalBookkeeping && step === 2) return reply(response, { thinking: 'The response budget ended before the final findings.', finish: 'length' });
      return reply(response, step < 2 ? { calls: [{ name: 'read_file', args: { path: step === 0 ? 'result.txt' : 'review-notes.txt' } }] }
        : { content: 'I inspected both current files. The report contains the recorded version and the review notes describe its scope. These are source findings, not a claim about unexecuted behavior.' });
    }
    ownerRequests++;
    if (ownerRequests === 1) return reply(response, { calls: [{ name: 'set_task_contract', args: contract }] });
    if (ownerRequests === 2) return reply(response, { calls: [{ name: 'write_file', args: { path: 'result.txt', content: 'v1' } }] });
    if (ownerRequests === 3) return reply(response, delegate);
    if (ownerRequests === 4) return reply(response, { calls: [{ name: 'write_file', args: { path: 'result.txt', content: 'v2',
      expected_hash: createHash('sha256').update('v1').digest('hex') } }] });
    if (ownerRequests === 5) return reply(response, { content: 'The final report is complete and has been reviewed.' });
    if (ownerRequests === 6 && !omitReview) {
      assert.ok(body.messages.some(message => typeof message.content === 'string' && message.content.includes('TASK NOT FINISHED. Review by')),
        'Ordinary model context must explain that the previous review predates the repair');
      return reply(response, delegate);
    }
    // Further repairs, each answered too early and then reviewed: write, answer, review.
    const later = ownerRequests - 7, repair = Math.floor(later / 3) + 2;
    if (!omitReview && later >= 0 && repair <= repairs) {
      if (later % 3 === 0) return reply(response, { calls: [{ name: 'write_file', args: { path: 'result.txt', content: `v2, repair ${repair}`,
        expected_hash: createHash('sha256').update(repair === 2 ? 'v2' : `v2, repair ${repair - 1}`).digest('hex') } }] });
      if (later % 3 === 1) return reply(response, { content: 'The report is repaired and complete.' });
      return reply(response, delegate);
    }
    return reply(response, { content: omitReview ? 'The report is saved, but I cannot obtain the required new review.' : 'The report is saved, verified and reviewed on the current files.' });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
    AGENT_AUTO_LEARN: 'false', TYPESAFE_ENABLED: 'false', SPARK_MCP_SERVERS: '', IMAGE_GENERATOR_ENDPOINT: '',
    LLM_MAX_ROUNDS: '0', SPARK_TASK_MAX_ROUNDS: '0', AGENT_MAX_RUN_SECONDS: '0' });
  if (internalBookkeeping) {
    const jev = await fakeProvider((body, response) => response.end(JSON.stringify(jevAnswers(body))));
    cleanups.push(() => jev.close());
    Object.assign(process.env, { TYPESAFE_ENABLED: 'true', TYPESAFE_API_KEY: 'local-test-jev', TYPESAFE_BASE_URL: jev.url, AGENT_AUTO_LEARN: 'true' });
  }
  saveBot({ ...getBot('reviewer'), endpoint: 'test', model: 'review-model' });
  writeFileSync(join(temp.path, 'review-notes.txt'), 'Report scope: one recorded version.');
  const conversation = createConversation('Final review flow', 'spark');
  const entry = beginRun(conversation.id, temp.path, 'test', 'owner-model'); runId = entry.run.id;
  addMessage(conversation.id, 'user', 'Write result.txt, then have Sage review the final report and review-notes.txt.', { runId: entry.run.id });
  // A recorded write of a reviewed file after the answer, before the run is committed.
  const outcome = await executeRun(entry, () => {}, changeBeforeFinish ? { beforeFinish: async () => {
    writeFileSync(join(temp.path, 'review-notes.txt'), 'Changed after the reviewed version.');
    addMessage(conversation.id, 'tool', JSON.stringify({ path: 'review-notes.txt', bytes: 35 }), { runId, name: 'write_file', state: 'done' });
  } } : {});
  if (internalBookkeeping) await settleRunLearning();
  return { ...outcome, conversation, entry, ownerRequests, reviewerRequests, rows: listMessages(conversation.id) };
}

test('actual dispatch and completion loop obtain a fresh final review after a later write, without accepting the earlier review', { timeout: 30000 }, async () => {
  const s = await scenario();
  assert.equal(s.run.status, 'completed', s.run.error);
  assert.equal(s.ownerRequests, 7); assert.equal(s.reviewerRequests, 6);
  const reviews = delegatedRuns(s.run.id);
  assert.equal(reviews.length, 2); assert.ok(reviews.every(run => run.status === 'completed'));
  assert.equal(finalReviewEvidence(s.run.id).complete, true);
  assert.ok(s.rows.some(row => row.runtime_note.includes("TASK NOT FINISHED. Review by Sage: The files changed after reviewer's last review")));
  assert.equal(getAgentState(s.conversation.id).verification.passed, true);
  // Each review comes back marked as the one the task asks for, with what a later change to its files costs
  // (live run 2026-11-12: two cosmetic findings of a clean review were repaired, and two more rounds followed).
  const handed = s.rows.filter(row => row.role === 'tool' && row.name === 'delegate_tasks' && row.state === 'done').map(row => JSON.parse(row.content).workers[0]);
  assert.equal(handed.length, 2);
  for (const worker of handed) assert.equal(worker.requestedReview, requestedReviewNote(['result.txt', 'review-notes.txt']));
  assert.match(handed[0].requestedReview, /^This is the review the task asks for, and it covers result\.txt, review-notes\.txt as they are now\. Repair what has to be repaired: a change to these files then needs one more review/);
});

test('advice that is no review the task asks for carries no review note', { timeout: 30000 }, async () => {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  let owner = 0;
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: '{"lessons":[],"retire":[]}' } }] }));
    if (body.model === 'review-model') return reply(response, { content: 'The plan reads well.' });
    return reply(response, ++owner === 1 ? { calls: [{ name: 'delegate_tasks', args: { tasks: [{ bot_id: 'reviewer', title: 'Second opinion', prompt: 'Is this plan sound?' }] } }] }
      : { content: 'Sage finds the plan sound.' });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
    AGENT_AUTO_LEARN: 'false', TYPESAFE_ENABLED: 'false', SPARK_MCP_SERVERS: '', IMAGE_GENERATOR_ENDPOINT: '' });
  saveBot({ ...getBot('reviewer'), endpoint: 'test', model: 'review-model' });
  const conversation = createConversation('Advice', 'spark'), entry = beginRun(conversation.id, temp.path, 'test', 'owner-model');
  addMessage(conversation.id, 'user', 'Ask Sage whether the plan is sound.', { runId: entry.run.id });
  const outcome = await executeRun(entry, () => {});
  assert.equal(outcome.run.status, 'completed', outcome.run.error);
  const worker = JSON.parse(listMessages(conversation.id).find(row => row.role === 'tool' && row.name === 'delegate_tasks').content).workers[0];
  assert.equal(worker.answer, 'The plan reads well.');
  assert.ok(!('requestedReview' in worker));
});

// Live run 2026-11-12: three repairs, each reviewed when the run said so. The third "files changed after the last
// review" was counted as the same state repeated and ended the run; the owner had done what it was told every time.
test('a review asked for again after each repair is progress, not the same state repeated', { timeout: 60000 }, async () => {
  const s = await scenario({ repairs: 3 });
  assert.equal(s.run.status, 'completed', s.run.error);
  assert.equal(delegatedRuns(s.run.id).length, 4);
  assert.equal(s.rows.filter(row => row.runtime_note.includes("The files changed after reviewer's last review")).length, 3);
  assert.equal(finalReviewEvidence(s.run.id).complete, true);
  assert.equal(s.ownerRequests, 13); assert.equal(s.reviewerRequests, 12);
});

test('actual delegated review remains valid after automatically recorded Jev, output/stream recovery and learning', { timeout: 30000 }, async () => {
  const s = await scenario({ internalBookkeeping: true });
  const reviews = delegatedRuns(s.run.id);
  assert.equal(reviews.length, 2);
  for (const review of reviews) {
    assert.equal(review.status, 'completed');
    const rows = listMessages(review.conversation_id);
    for (const name of ['recover_output', 'recover_stream', 'review_answer', 'learn_run']) {
      assert.ok(rows.some(row => row.role === 'tool' && row.name === name), `Production must actually record ${name}`);
    }
  }
  assert.equal(s.run.status, 'completed', s.run.error);
  assert.equal(finalReviewEvidence(s.run.id).complete, true);
  assert.equal(getAgentState(s.conversation.id).verification.passed, true);
  assert.equal(s.ownerRequests, 7); assert.equal(s.reviewerRequests, 10);
});

// Provider-requested calls with reserved bookkeeping names are denied before they run, so they change nothing and the
// reviewer stays read-only: its answer after the last change is still the review.
test('actual provider calls cannot impersonate the loop bookkeeping even when their requested names match', { timeout: 30000 }, async () => {
  const s = await scenario({ internalBookkeeping: true, forgedModelCalls: true });
  for (const review of delegatedRuns(s.run.id)) {
    const rows = listMessages(review.conversation_id);
    const fakeRequest = rows.find(row => row.role === 'assistant' && JSON.parse(row.tool_calls || '[]').length === 4);
    assert.ok(fakeRequest, 'The real provider request must reach production tool dispatch');
    for (const [index, call] of JSON.parse(fakeRequest.tool_calls).entries()) {
      assert.equal(call.id, `${fakeRequest.id}_${index}`, 'Provider IDs are rewritten rather than trusted');
      const result = rows.find(row => row.role === 'tool' && row.tool_call_id === call.id);
      assert.equal(result.state, 'error', 'The worker policy must continue denying reserved non-tools');
    }
  }
  assert.equal(finalReviewEvidence(s.run.id).complete, true);
  assert.equal(s.run.status, 'completed', s.run.error);
});

test('an unchanged missing final review ends honestly without automatically dispatching or manufacturing approval', { timeout: 30000 }, async () => {
  const s = await scenario({ omitReview: true });
  assert.equal(s.run.status, 'needs_review');
  // The same unfinished state is pointed out twice; the third answer ends the run with that reason.
  assert.match(s.run.error, /^Review by Sage: The files changed after .*the same state was reported again without changes/);
  assert.equal(s.ownerRequests, 7); assert.equal(s.reviewerRequests, 3);
  assert.equal(delegatedRuns(s.run.id).length, 1);
  assert.equal(finalReviewEvidence(s.run.id).complete, false);
  assert.equal(getAgentState(s.conversation.id).verification.passed, true, 'Functional checks do not prove final participation');
});

test('a final review-only artifact also participates in the terminal freshness fence', { timeout: 30000 }, async () => {
  const s = await scenario({ changeBeforeFinish: true });
  assert.equal(s.run.status, 'needs_review');
  assert.match(s.run.error, /final reviewed files or review evidence changed before completion was committed/);
  assert.equal(finalReviewEvidence(s.run.id).reviews[0].status, 'stale');
  assert.equal(finalReviewEvidence(s.run.id).complete, false);
});
