import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { addMessage, closeDb, createConversation, db, finishRun, getAgentState, getRun, listMessages, setSetting } from '../lib/storage/db.ts';
import { getBot } from '../lib/team/bots.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { executeRun } from '../lib/agent/execution.ts';
import { codingChildren, pinCodingConfig, prepareCodingConfig, saveCodingOrchestrationConfig } from '../lib/team/codingOrchestrationState.ts';
import { recordTaskContract } from '../lib/team/taskCoordinator.ts';
import { defineContract } from '../lib/harness/contract.ts';
import { releaseWorkspaceWriter } from '../lib/tools/toolOperations.ts';
import { listFileChanges } from '../lib/tools/fileChanges.ts';
import { splitHandle } from '../lib/prompt/observations.ts';
import { RunProgress, PROGRESS_CORRECTION } from '../lib/agent/runProgress.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

const cleanup = [], original = { ...process.env };
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
const hash = text => createHash('sha256').update(text).digest('hex');
const originalSource = 'module.exports = values => [...values].sort();\n';
const repairedSource = 'module.exports = values => [...values].sort((a,b) => a-b);\n';
const read = () => ({ name: 'read_file', args: { path: 'sort.cjs' } });
const toolValue = row => JSON.parse(splitHandle(row.content).content);

test('a productive partial coding handback reaches the parent after its stale corrective batch', async () => {
  const tmp = tempWorkspace(); cleanup.push(() => { closeDb(); tmp.cleanup(); });
  let mainRounds = 0, workerRounds = 0, nextParentAction = false;
  const provider = await fakeProvider((body, response) => {
    if (body.model === 'worker-model') {
      if (++workerRounds === 1) return reply(response, { calls: [{ name: 'write_file', args: { path: 'sort.cjs', content: repairedSource } }] });
      return reply(response, { content: 'Numeric sorting was repaired. The remaining requirement in remaining.txt is outside this assigned batch and is unfinished.' });
    }
    if (!body.tools?.length) return reply(response, { content: 'The overall task remains unfinished.' });
    if (++mainRounds === 1) return reply(response, { calls: Array.from({ length: 5 }, read) });
    if (mainRounds === 2) {
      assert.ok(body.messages.some(message => typeof message.content === 'string' && message.content.includes(PROGRESS_CORRECTION)));
      return reply(response, { calls: [...Array.from({ length: 3 }, read), { name: 'dispatch_coding_worker', args: {
        title: 'Repair numeric sorting only', prompt: 'Repair sort.cjs numeric sorting only; preserve the original checks and remaining.txt. Return the actual result and any out-of-batch failures. This is one batch, not overall completion.',
      } }] });
    }
    if (mainRounds === 3) {
      nextParentAction = true;
      return reply(response, { calls: [read(), { name: 'read_file', args: { path: 'remaining.txt' } }, { name: 'verify_task', args: {} }] });
    }
    reply(response, { content: 'The numeric sorting batch is repaired; remaining.txt still fails its unchanged requirement. The whole task is unfinished.' });
  });
  cleanup.push(() => provider.close());
  useProvider(provider.url, { SPARK_CHAT_DB: join(tmp.path, 'profile.sqlite'), LLM_CONTEXT_TOKENS: '65536', SPARK_TASK_MAX_ROUNDS: '80', LLM_MAX_ROUNDS: '16' });
  Object.assign(process.env, { SPARK_AGENT_HOME: join(tmp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(tmp.path, 'config.env'), AGENT_WORKSPACE: tmp.path, SPARK_MCP_SERVERS: '' });
  writeFileSync(join(tmp.path, 'sort.cjs'), originalSource);
  writeFileSync(join(tmp.path, 'remaining.txt'), 'unfinished');
  writeFileSync(join(tmp.path, 'check.cjs'), "const a=require('node:assert/strict'); a.deepEqual(require('./sort.cjs')([10,2,1]),[1,2,10]); a.equal(require('node:fs').readFileSync('remaining.txt','utf8'),'READY');\n");
  writeFileSync(join(tmp.path, 'package.json'), JSON.stringify({ scripts: { test: 'node check.cjs' } }));
  setSetting('development.node', process.execPath);
  setSetting('bot_profiles', JSON.stringify([{ ...getBot(), endpoint: 'test', model: 'main-model' }, { ...getBot('coder'), endpoint: 'test', model: 'worker-model' }]));
  saveCodingOrchestrationConfig({ orchestratorBotId: 'spark', workerBotId: 'coder', maxRepairs: 1 });
  const chat = createConversation('Productive partial handback'), entry = beginRun(chat.id, tmp.path, 'test', 'main-model');
  cleanup.push(() => { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); releaseWorkspaceWriter(entry.run.id); entry.dispose(); });
  addMessage(chat.id, 'user', 'Fix numeric sorting and complete the remaining requirement, without changing the original test.', { runId: entry.run.id });
  pinCodingConfig(entry.run.id, prepareCodingConfig());
  const contract = defineContract({ objective: 'Fix numeric sorting and the remaining requirement', requirements: [
    { requirement: 'Sort numbers numerically', kind: 'behavior', checks: [{ kind: 'file_exists', target: 'sort.cjs', description: 'Original numeric sort artifact' }], projectChecks: ['Existing project test: .'] },
    { requirement: 'Complete the remaining requirement', kind: 'behavior', checks: [{ kind: 'file_contains', target: 'remaining.txt', expected: 'READY', description: 'Original remaining requirement' }], projectChecks: ['Existing project test: .'] },
  ] }, null, { runId: entry.run.id, policy: { allowCommands: false }, frozen: false }).contract;
  recordTaskContract(entry.run.id, contract);
  const result = await executeRun(entry);
  const children = codingChildren(entry.run.id), child = children[0];
  assert.equal(children.length, 1);
  assert.equal(child.status, 'needs_review', 'A useful batch does not imply acceptance of the whole task');
  assert.equal(readFileSync(join(tmp.path, 'sort.cjs'), 'utf8'), repairedSource);
  const changes = listFileChanges(child.id).changes;
  assert.equal(changes.length, 1);
  assert.equal(changes[0].state, 'completed');
  assert.equal(changes[0].after.sha256, hash(repairedSource), 'The child actually committed the changed bytes');
  assert.equal(getAgentState(child.conversation_id).verification?.passed, false);
  const handback = listMessages(chat.id).find(row => row.name === 'dispatch_coding_worker');
  assert.ok(nextParentAction, 'A changed child artifact must reset pending parent stagnation and permit the next action-capable model turn');
  assert.equal(handback.state, 'done', 'A delivered needs_review result is not a failed dispatch');
  assert.equal(toolValue(handback).status, 'needs_review');
  assert.ok(toolValue(handback).workerError, 'Keep the child verification failure distinct from dispatch failure');
  assert.equal(toolValue(handback).error, undefined);
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM run_context_events WHERE run_id=? AND delivery_id=? AND kind='result'").get(entry.run.id, handback.id).n, 1, 'The partial result is durably delivered exactly once');
  assert.equal(result.run.status, 'needs_review');
  assert.deepEqual(getAgentState(chat.id).contract.requirements, contract.requirements);
  assert.deepEqual(getAgentState(chat.id).contract.checks, contract.checks, 'The handback neither drops nor replaces the original checks');
  assert.equal(getAgentState(chat.id).verification?.passed, false, 'Returning control must never accept unfinished checks');
});

function handback() {
  return { runId: 'child-a', conversationId: 'chat-a', workerBotId: 'coder', status: 'needs_review', workerError: 'Other checks remain incomplete', answer: 'One batch repaired.',
    artifacts: [{ path: 'sort.cjs', sha256: hash(repairedSource), bytes: repairedSource.length }], evidenceError: '', remainingRequests: 100,
    workerEvidence: { browser: { total: 0, omitted: 0, observations: [], note: 'Recorded observations only' }, verification: { passed: false, current: false, checkedAt: 1, omitted: 0,
      results: [{ passed: false, kind: 'command', description: 'Existing project test: .', detail: 'Exit 1: remaining requirement' }] } } };
}
test('coding handback progress ignores child identities, prose, timestamps and repeated unchanged findings', () => {
  const progress = new RunProgress(), first = handback();
  assert.equal(progress.observe('dispatch_coding_worker', {}, first, 'done').fresh, true);
  for (let n = 0; n < 4; n++) {
    const repeated = structuredClone(first);
    Object.assign(repeated, { runId: `child-${n}`, conversationId: `chat-${n}`, answer: `New explanation ${n}`, workerError: `Different wording ${n}`, remainingRequests: 99 - n });
    repeated.workerEvidence.verification.checkedAt = n + 2;
    assert.equal(progress.observe('dispatch_coding_worker', { title: `Retry ${n}` }, repeated, 'done').fresh, false, 'Identical artifacts and check facts are not new work');
  }
  progress.correctionDelivered();
  for (let n = 0; n < 3; n++) progress.observe('dispatch_coding_worker', {}, first, 'done');
  assert.equal(progress.shouldStop(), true);
  const changed = structuredClone(first); changed.artifacts[0].sha256 = hash('another actual source version');
  assert.equal(progress.observe('dispatch_coding_worker', {}, changed, 'done').fresh, true);
  assert.equal(progress.shouldStop(), false, 'A changed recorded source version restores the parent opportunity');
  const checked = structuredClone(changed); checked.workerEvidence.verification.results[0].passed = true; checked.workerEvidence.verification.results[0].detail = 'Exit 0';
  assert.equal(progress.observe('dispatch_coding_worker', {}, checked, 'done').fresh, true);
});

test('an empty failed worker handback does not manufacture progress merely by being delivered', () => {
  const progress = new RunProgress();
  for (let n = 0; n < 4; n++) assert.equal(progress.observe('dispatch_coding_worker', {}, { runId: `child-${n}`, status: 'failed', workerError: `Failure ${n}`, answer: '', artifacts: [],
    workerEvidence: { browser: { total: 0, observations: [] }, verification: null } }, 'done').fresh, false);
});

test('a worker returning the file version already read by the parent does not imply a mutation', () => {
  const progress = new RunProgress(), result = handback();
  result.workerEvidence.verification = null;
  progress.observe('read_file', {}, { path: 'sort.cjs', sha256: hash(repairedSource), content: repairedSource, startLine: 1 }, 'done');
  assert.equal(progress.observe('dispatch_coding_worker', {}, result, 'done').fresh, false);
  result.artifacts[0].sha256 = hash('changed on disk');
  assert.equal(progress.observe('dispatch_coding_worker', {}, result, 'done').fresh, true);
});

test('coding handback browser progress uses observed facts rather than delivery identity or timing', () => {
  const progress = new RunProgress(), first = handback();
  first.artifacts = [];
  first.workerEvidence.verification = null;
  first.workerEvidence.browser = { total: 1, omitted: 0, observations: [{ messageId: 'browser-a', action: 'snapshot', state: 'done', errorCount: 0, errors: [], failedRequests: [],
    summary: 'Loaded page in 0.2 s', observationExcerpt: '[e1] button: Quantity 1', excerpted: false, beforeLaterEditOrCommand: false }] };
  assert.equal(progress.observe('dispatch_coding_worker', {}, first, 'done').fresh, true);
  const repeated = structuredClone(first), observation = repeated.workerEvidence.browser.observations[0];
  observation.messageId = 'browser-b'; observation.summary = 'Loaded page in 0.3 s'; observation.observationExcerpt = '[e42] button: Quantity 1';
  assert.equal(progress.observe('dispatch_coding_worker', {}, repeated, 'done').fresh, false);
  observation.observationExcerpt = '[e42] button: Quantity 2';
  assert.equal(progress.observe('dispatch_coding_worker', {}, repeated, 'done').fresh, true, 'Actually changed control text is new evidence even when acceptance remains incomplete');
});
