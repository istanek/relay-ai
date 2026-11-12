import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contractInput, fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';
import { contractForModel } from '../lib/harness/contract.ts';
import { addMessage, closeDb, createConversation, db, finishRun, getAgentState, getRun, listMessages, runContextBlocks } from '../lib/storage/db.ts';
import { beginRun, stopRun } from '../lib/agent/runs.ts';
import { delegateTasks } from '../lib/team/delegation.ts';
import { getBot, saveBot } from '../lib/team/bots.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { taskContext } from '../lib/team/taskCoordinator.ts';
import { runEvidenceContract } from '../lib/prompt/runEvidenceContext.ts';

const initial = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const contract = () => ({ objective: 'Review every requested shop behavior against current source.', scope: ['shop.html'],
  constraints: ['Retain all original controls and existing customer data.', 'Use source evidence only; browser behavior remains the parent responsibility.'],
  acceptance: Array.from({ length: 18 }, (_, index) => `Criterion ${String(index + 1).padStart(2, '0')}: preserve feature-${index + 1}, exact state transitions, error feedback and accessible keyboard behavior.`),
  decisions: ['Keep each criterion independent; a passed subset is not full acceptance.'], risks: ['Source inspection alone does not prove measured browser behavior.'],
  checks: Array.from({ length: 18 }, (_, index) => ({ kind: 'file_contains', target: 'shop.html', description: `Frozen feature-${index + 1} marker`, expected: `feature-${index + 1}` })),
  coverageVersion: 1, coverage: Array.from({ length: 18 }, (_, index) => ({ acceptanceIndex: index, kind: 'artifact', checkIndexes: [index] })) });

async function setup(handler) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
    LLM_CONTEXT_TOKENS: '32768', LLM_MAX_TOKENS: '16384', LLM_MAX_ROUNDS: '0', SPARK_TASK_MAX_ROUNDS: '0', AGENT_MAX_RUN_SECONDS: '0' });
  saveBot({ ...getBot('reviewer'), endpoint: 'test', model: 'review-model' });
  const conversation = createConversation('Canonical review owner');
  const owner = beginRun(conversation.id, temp.path, 'test', 'owner-model');
  addMessage(conversation.id, 'user', 'Review the full shop requirements.', { runId: owner.run.id });
  const release = entry => { stopRun(entry.run.id); if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); };
  cleanups.push(() => release(owner));
  const context = entry => ({ conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal,
    bot: { ...getBot('spark'), teammates: ['reviewer'] } });
  await executeTool('set_task_contract', contractInput(contract()), context(owner));
  return { temp, provider, conversation, owner, context, release };
}
const strings = body => body.messages.flatMap(message => typeof message.content === 'string' ? [message.content]
  : (message.content ?? []).filter(part => part.type === 'text').map(part => part.text));
const projectedContract = body => {
  const text = strings(body).find(value => value.includes('Task contract (agent-proposed interpretation;'));
  if (!text) return null;
  return JSON.parse(text.slice(text.indexOf('Task contract (agent-proposed interpretation;')).split('\n')[1]);
};

test('real consultation dispatch carries all canonical requirements on every provider request, including after compaction', async () => {
  const requests = [];
  const s = await setup((body, response) => {
    requests.push(body);
    const index = requests.length;
    reply(response, index <= 24 ? { content: `Source note ${index}: inspected evidence only; behavior remains unverified.`,
      calls: [{ name: 'read_file', args: { path: `source-${index}.txt`, max_lines: 120 } }] }
      : { content: 'Source review findings are returned to the parent. No browser tests were run.' });
  });
  for (let index = 1; index <= 24; index++) writeFileSync(join(s.temp.path, `source-${index}.txt`),
    Array.from({ length: 120 }, (_, line) => `source-${index} line-${line}: ${'independent source evidence '.repeat(3)}`).join('\n'));
  const before = db().prepare('SELECT * FROM task_contracts ORDER BY task_id,version').all();
  const canonical = runEvidenceContract(s.conversation.id, s.owner.run.id).contract;
  const [child] = await delegateTasks([{ bot_id: 'reviewer', title: 'Full source review', prompt: 'Inspect source-1.txt through source-24.txt, then return source findings. Review against the task contract.' }], s.context(s.owner));
  assert.equal(child.status, 'completed', child.error);
  assert.equal(requests.length, 25);
  assert.ok(getAgentState(child.conversationId).omittedIds.length > 0, 'The actual delegated loop must compact its real tool history');
  assert.equal(getAgentState(child.conversationId).contract, null, 'Consultation must not receive an independently editable contract copy');
  assert.equal(canonical.requirements.length, 18);
  for (const body of requests) {
    const projected = projectedContract(body);
    assert.ok(projected, 'Actual consultation provider request must contain the canonical contract');
    assert.deepEqual(projected, { contract: contractForModel(canonical), contractVersion: 1, recall: `contract:${child.runId}` });
    for (const requirement of canonical.requirements) assert.ok(projected.contract.includes(`${requirement.id} [${requirement.kind}] ${requirement.text}`), requirement.id);
    const names = body.tools.map(tool => tool.function.name);
    assert.ok(names.includes('read_file') && names.includes('history_recall'));
    for (const forbidden of ['browser', 'run_command', 'verify_task', 'write_file', 'edit_file', 'set_task_contract']) assert.ok(!names.includes(forbidden), `Consultation gained ${forbidden}`);
  }
  const storedBlock = runContextBlocks(child.conversationId).get(child.runId);
  assert.ok(requests.every(body => strings(body).some(value => value.includes(storedBlock))), 'One fixed stored block survives all compaction boundaries');
  assert.deepEqual(runEvidenceContract(child.conversationId, child.runId).contract, canonical);
  assert.deepEqual(db().prepare('SELECT * FROM task_contracts ORDER BY task_id,version').all(), before);
  assert.equal(taskContext(child.runId).taskId, taskContext(s.owner.run.id).taskId);
  assert.ok(listMessages(child.conversationId).every(row => !['browser', 'run_command', 'verify_task'].includes(row.name)));
  await assert.rejects(executeTool('history_recall', { query: `contract:${s.owner.run.id}` }, { conversationId: child.conversationId, workspace: s.temp.path }), /does not belong/);
});

test('a fresh task consultation cannot borrow the earlier owner task contract or a foreign run contract', async () => {
  const s = await setup((_body, response) => reply(response, { content: 'Independent source consultation; no earlier task assumed.' }));
  const oldTask = taskContext(s.owner.run.id).taskId, before = db().prepare('SELECT * FROM task_contracts ORDER BY task_id,version').all();
  s.release(s.owner);
  const next = beginRun(s.conversation.id, s.temp.path, 'test', 'owner-model');
  cleanups.push(() => s.release(next));
  addMessage(s.conversation.id, 'user', 'A different task: explain this standalone text.', { runId: next.run.id });
  assert.notEqual(taskContext(next.run.id).taskId, oldTask);
  assert.equal(runEvidenceContract(s.conversation.id, next.run.id).contract, null);
  assert.ok(getAgentState(s.conversation.id).contract, 'The stale owner projection exists, so this exercises canonical task isolation');
  const [child] = await delegateTasks([{ bot_id: 'reviewer', title: 'Different task', prompt: 'Explain this standalone text without using an earlier task.' }], s.context(next));
  assert.equal(child.status, 'completed', child.error);
  assert.equal(s.provider.requests.length, 1);
  assert.equal(projectedContract(s.provider.requests[0]), null);
  for (const criterion of contract().acceptance) assert.ok(!strings(s.provider.requests[0]).some(text => text.includes(criterion)));
  assert.equal(getAgentState(child.conversationId).contract, null);
  assert.equal(runEvidenceContract(child.conversationId, child.runId).contract, null);
  assert.equal(runEvidenceContract(child.conversationId, s.owner.run.id), null);
  assert.deepEqual(db().prepare('SELECT * FROM task_contracts ORDER BY task_id,version').all(), before);
});
