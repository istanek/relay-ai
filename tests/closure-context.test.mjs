import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, db, finishRun, getAgentState, insertRun, listMessages, saveContract } from '../lib/db.ts';
import { bindRunToTask, recordTaskContract, taskContext } from '../lib/taskCoordinator.ts';
import { codingStore } from '../lib/codingOrchestrationState.ts';
import { executeTool } from '../lib/tools.ts';
import { finalReviewEvidence } from '../lib/finalReviewEvidence.ts';
import { requiredRunEvidence } from '../lib/runEvidenceContext.ts';
import { prepareMessages, requiredInputReserve } from '../lib/context.ts';
import { resolveEndpoint } from '../lib/provider.ts';
import { runChat } from '../lib/llm.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

const initial = { ...process.env }, cleanups = [];
afterEach(async () => { closeDb(); for (const cleanup of cleanups.splice(0)) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial); });

async function fixture({ reviewers = ['reviewer'] } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const provider = await fakeProvider((_body, response) => reply(response, { content: 'The report and independent findings are available. The caveat in the findings remains explicitly unverified.' }));
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, TYPESAFE_ENABLED: 'false', LLAMA_MAX_CTX: '32768', LLAMA_MAX_TOKENS: '6144' });
  const chat = createConversation('Current closure evidence', 'spark');
  insertRun({ id: 'root', conversation_id: chat.id, status: 'running', workspace: temp.path, endpoint: 'test', model: 'test', started: Date.now() });
  addMessage(chat.id, 'user', 'Deliver report.txt with the explicitly named final reviewers. Preserve unresolved caveats.', { runId: 'root' });
  bindRunToTask('root');
  const contract = { objective: 'Deliver report', scope: ['report.txt'], constraints: ['Keep caveats'], acceptance: ['Report contains measured result'],
    checks: [{ kind: 'file_contains', target: 'report.txt', expected: 'measured', description: 'Measured report' }],
    decisions: [], risks: [], proposedBy: 'agent', runId: 'root', coverageVersion: 1,
    coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }],
    finalReviews: reviewers.map(botId => ({ botId, paths: ['report.txt'] })) };
  recordTaskContract('root', contract);
  const root = { id: 'root', conversation_id: chat.id, workspace: temp.path };
  let sequence = 0;
  function record(run, name, args, result, state = 'done') {
    const id = `call-${++sequence}`;
    addMessage(run.conversation_id, 'assistant', '', { runId: run.id, toolCalls: JSON.stringify([{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }]) });
    return addMessage(run.conversation_id, 'tool', JSON.stringify(result), { runId: run.id, name, toolCallId: id, state });
  }
  async function call(run, name, args) {
    const outcome = await executeTool(name, args, { conversationId: run.conversation_id, runId: run.id, workspace: run.workspace, signal: new AbortController().signal });
    return { result: outcome.result, row: record(run, name, args, outcome.result, outcome.result.error ? 'error' : 'done') };
  }
  async function review({ id = `review-${++sequence}`, botId = 'reviewer', status = 'completed', read = true } = {}) {
    const child = createConversation('Title is not an obligation', botId);
    insertRun({ id, conversation_id: child.id, status: 'running', workspace: temp.path, endpoint: 'test', model: 'test', started: Date.now() + sequence });
    db().prepare('UPDATE runs SET bot_snapshot=? WHERE id=?').run(JSON.stringify({ id: botId, name: 'Named reviewer' }), id);
    bindRunToTask(id, { parentRunId: 'root' }); db().prepare('INSERT INTO delegated_runs VALUES (?,?,?)').run(id, 'root', 'Source review');
    const run = { id, conversation_id: child.id, workspace: temp.path };
    if (read) await call(run, 'read_file', { path: 'report.txt' });
    const answer = 'Current source inspected. Important caveat: this observation is not approval of untested behavior.';
    addMessage(child.id, 'assistant', answer, { runId: id, state: 'done' }); finishRun(id, status);
    const handback = record(root, 'delegate_tasks', { tasks: [{ bot_id: botId, task: 'Read source' }] }, { workers: [{ runId: id, bot: { id: botId }, status, answer }] });
    return { run, handback };
  }
  await call(root, 'write_file', { path: 'report.txt', content: 'A measured result with an explicit caveat.' });
  await call(root, 'read_file', { path: 'report.txt' });
  return { temp, provider, chat, root, contract, call, record, review };
}

const closure = text => JSON.parse(text.split('\nClosure evidence at checkpoint: ')[1].split('\n')[0]);

test('brief owner checkpoint preserves selected current review, scoped handback and current verification even after newer failed consultations', async () => {
  const s = await fixture(); const current = await s.review({ id: 'current-review' });
  const verification = await s.call(s.root, 'verify_task', { outputs: ['report.txt'] });
  assert.equal(verification.result.passed, true);
  await s.review({ id: 'failed-later', status: 'failed', read: false });
  await s.review({ id: 'stopped-later', status: 'stopped', read: false });
  const originals = listMessages(s.chat.id);
  const text = requiredRunEvidence(s.chat.id, 'root', true), data = closure(text);
  assert.equal(data.reviewsComplete, true); assert.equal(data.reviews[0].status, 'current');
  assert.equal(data.reviews[0].runId, current.run.id); assert.equal(data.reviews[0].messageId, current.handback.id);
  assert.equal(data.verification.current, true); assert.equal(data.verification.coverageComplete, true);
  assert.equal(data.verification.messageId, verification.row.id);
  assert.equal(data.sources[0].sha256, getAgentState(s.chat.id).verification.artifacts[0].sha256);
  assert.equal(data.evidenceVersion, finalReviewEvidence('root').fingerprint);
  assert.match(text, /not approval/); assert.ok(text.length < 3500);
  const recalled = await executeTool('history_recall', { query: data.reviews[0].messageId }, { conversationId: s.chat.id, workspace: s.temp.path });
  assert.match(recalled.result.text, /Important caveat/); assert.deepEqual(listMessages(s.chat.id), originals);
});

test('actual compacted owner HTTP request retains closure facts after old handback is omitted, without changing any verdict', async () => {
  const s = await fixture(); const current = await s.review({ id: 'required-current-review' });
  const verification = await s.call(s.root, 'verify_task', { outputs: ['report.txt'] });
  for (let n = 0; n < 65; n++) s.record(s.root, 'list_files', {}, { entries: [`historical listing ${n} ` + 'previous context '.repeat(n < 63 ? 500 : 1100)] });
  const cfg = { endpoint: resolveEndpoint('test'), model: 'test', contextTokens: 32768, maxTokens: 6144, outputReserve: 16384,
    temperature: 0, enableThinking: false, skipAuxiliaryReduction: true, agentIdentity: 'Stable identity context. '.repeat(400),
    runContext: { runId: 'root', block: 'The original plan still calls for final review. Later canonical evidence supersedes this historical plan.' } };
  cfg.maxTokens = Math.min(cfg.maxTokens, 32768 - requiredInputReserve(s.chat.id, 78, cfg, s.temp.path));
  const prepared = await prepareMessages(s.chat.id, 78, cfg, s.temp.path);
  assert.ok(prepared.omittedIds.includes(current.handback.id));
  assert.equal(getAgentState(s.chat.id).compaction.evidence.brief, true, 'Exercise the actual lossy brief branch, not only the helper');
  const checkpoint = prepared.messages.find(row => typeof row.content === 'string' && row.content.includes('Required task evidence'));
  assert.equal(closure(checkpoint.content).reviews[0].runId, current.run.id);
  assert.equal(closure(checkpoint.content).verification.messageId, verification.row.id);
  const before = finalReviewEvidence('root');
  await runChat(s.chat.id, () => {}, { runId: 'root', endpoint: 'test', model: 'test', workspace: s.temp.path });
  const wire = s.provider.requests.find(body => Array.isArray(body.messages));
  assert.ok(wire, 'The production loop sent its request to the local scripted HTTP provider');
  const actual = wire.messages.find(row => typeof row.content === 'string' && row.content.includes('Closure evidence at checkpoint'));
  assert.equal(closure(actual.content).reviews[0].messageId, current.handback.id);
  assert.equal(closure(actual.content).verification.current, true);
  assert.deepEqual(finalReviewEvidence('root'), before, 'Context projection cannot approve findings or mutate authoritative evidence');
});

test('a source-read checkpoint distinguishes deferred freshness from failed verification', async () => {
  const s = await fixture(); await s.review();
  const contract = { ...s.contract, checks: [...s.contract.checks,
    { kind: 'source_read', target: 'report.txt', expected: '1', description: 'Full report read' }] };
  recordTaskContract('root', contract);
  const checked = await s.call(s.root, 'verify_task', { outputs: ['report.txt'] });
  assert.equal(checked.result.passed, true);
  const data = closure(requiredRunEvidence(s.chat.id, 'root', true));
  assert.equal(data.verification.current, null);
  assert.equal(data.verification.recordedPassed, true);
  assert.match(data.verification.freshness, /unknown is not a failed check/);
});

test('missing, incomplete and stale obligations stay explicit and a changed source invalidates both review and verification', async () => {
  const s = await fixture({ reviewers: ['reviewer', 'second', 'third'] }); await s.review({ id: 'one-current' });
  await s.review({ id: 'partial-second', botId: 'second', read: false });
  await s.call(s.root, 'verify_task', { outputs: ['report.txt'] });
  let data = closure(requiredRunEvidence(s.chat.id, 'root', true));
  assert.equal(data.reviewsComplete, false); assert.deepEqual(data.reviews.map(r => r.status), ['current', 'incomplete', 'missing']);
  writeFileSync(join(s.temp.path, 'report.txt'), 'Changed measured source outside the saved review.');
  data = closure(requiredRunEvidence(s.chat.id, 'root', true));
  assert.notEqual(data.reviews[0].status, 'current'); assert.equal(data.verification.current, false);
});

test('a fresh task and a foreign mutable contract cannot borrow previous closure facts', async () => {
  const s = await fixture(); await s.review(); await s.call(s.root, 'verify_task', { outputs: ['report.txt'] });
  saveContract(s.chat.id, { ...s.contract, runId: 'foreign', acceptance: ['unrelated'] });
  assert.equal(closure(requiredRunEvidence(s.chat.id, 'root', true)).verification.current, false);
  finishRun('root', 'completed');
  insertRun({ id: 'fresh', conversation_id: s.chat.id, status: 'running', workspace: s.temp.path, endpoint: 'test', model: 'test', started: Date.now() + 100 });
  bindRunToTask('fresh');
  assert.equal(requiredRunEvidence(s.chat.id, 'fresh', true), '');
  assert.equal(requiredRunEvidence('foreign-chat', 'root', true), '');
});

test('Continue can recall prior current findings while its own source-inspection duty remains independently incomplete', async () => {
  const s = await fixture(); const review = await s.review({ id: 'prior-current-review' });
  await s.call(s.root, 'verify_task', { outputs: ['report.txt'] });
  const implementation = createConversation('Implementation', 'coder'), taskId = taskContext('root').taskId;
  insertRun({ id: 'implementation', conversation_id: implementation.id, status: 'running', workspace: s.temp.path, endpoint: 'test', model: 'test', started: Date.now() });
  bindRunToTask('implementation', { parentRunId: 'root' }); finishRun('implementation', 'completed');
  codingStore().prepare('INSERT INTO coding_tasks VALUES (?,?,?)').run(taskId, s.chat.id, '{}');
  db().prepare('INSERT INTO coding_workers VALUES (?,?,?,?)').run('implementation', taskId, 'root', 1);
  finishRun('root', 'stopped');
  insertRun({ id: 'continued', conversation_id: s.chat.id, status: 'running', workspace: s.temp.path, endpoint: 'test', model: 'test', started: Date.now() + 100 });
  bindRunToTask('continued', { resume: true });
  const data = closure(requiredRunEvidence(s.chat.id, 'continued', true));
  assert.equal(data.reviews[0].runId, review.run.id); assert.equal(data.reviews[0].status, 'current');
  assert.equal(data.reviews[0].messageId, review.handback.id);
  assert.equal(data.ownerSourceReview.phase, 'read');
  assert.equal(data.verification.current, true, 'Current checks are distinct from the new attempt\'s own source inspection');
  const recalled = await executeTool('history_recall', { query: data.reviews[0].messageId }, { conversationId: s.chat.id, runId: 'continued', workspace: s.temp.path });
  assert.match(recalled.result.text, /Important caveat/);
});

test('all twelve declared review statuses fit the brief projection without silently dropping an obligation', async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `reviewer-${i}-` + 'x'.repeat(87));
  const s = await fixture({ reviewers: ids });
  for (const botId of ids) await s.review({ botId });
  await s.call(s.root, 'verify_task', { outputs: ['report.txt'] });
  const text = requiredRunEvidence(s.chat.id, 'root', true), data = closure(text);
  assert.equal(data.reviews.length, 12); assert.equal(data.reviewsComplete, true);
  assert.deepEqual(data.reviews.map(row => row.botId), ids);
  assert.ok(data.reviews.every(row => row.messageId && row.status === 'current'));
  assert.ok(text.length < 4000, `Maximum declared reviewer count stays bounded: ${text.length}`);
});
