import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contractInput, fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';
import { addMessage, closeDb, createConversation, getAgentState, listMessages } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { executeRun } from '../lib/agent/execution.ts';
import { getBot, saveBot } from '../lib/team/bots.ts';
import { delegatedRuns } from '../lib/team/delegation.ts';
import { finalReviewEvidence } from '../lib/review/finalReviewEvidence.ts';

const initial = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

// Production owner -> delegate_tasks -> executeRun -> actual HTTP request bodies.
// Scripted provider responses exercise lifecycle and evidence, not live-model reliability.
// A requested review is current when the reviewer answered after the last change of the reviewed files. What it read
// is its own judgment: there is no line-coverage check and no source-correction round inside the reviewer's run.
async function scenario(mode = 'partial') {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  const source = Array.from({ length: 80 }, (_, i) => i === 0 ? 'const VERSION = "v2";' : `// current line ${i + 1}`).join('\n');
  writeFileSync(join(temp.path, 'result.js'), source);
  const paths = ['result.js'];
  if (mode === 'many-files') for (let index = 1; index < 32; index++) {
    const path = `support-${index}.js`; paths.push(path); writeFileSync(join(temp.path, path), `// source ${index}`);
  }
  let owner = 0, child = 0;
  const workerRequests = [];
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: '' } }] }));
    if (body.model === 'review-model') {
      workerRequests.push(body);
      const names = (body.tools ?? []).map(tool => tool.function.name);
      assert.equal(names.some(name => ['delegate_tasks', 'verify_task', 'browser', 'run_command', 'write_file'].includes(name)), false, 'A reviewer is read-only');
      const step = child++;
      if (step === 0 && mode !== 'no-evidence') return reply(response, { calls: [{ name: 'read_file', args: { path: 'result.js', max_lines: 20 } }] });
      return reply(response, { content: 'Current source findings: the inspected lines export VERSION v2. Unread sections and behavior are not verified; these findings are not whole-task approval.' });
    }
    const step = owner++;
    if (step === 0) return reply(response, { calls: [{ name: 'set_task_contract', args: contractInput({
      objective: 'Inspect the current source and report the measured version',
      acceptance: ['The source exports v2'], checks: [{ kind: 'file_contains', target: 'result.js', expected: 'v2', description: 'Actual version' }],
      coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }],
      ...(mode !== 'ordinary' ? { finalReviews: [{ botId: 'reviewer', paths }] } : {}) }) }] });
    if (step === 1) return reply(response, { calls: [{ name: 'delegate_tasks', args: { tasks: [{ bot_id: 'reviewer', title: 'Source consultation',
      prompt: 'Inspect the source and return actual findings. Keep any uninspected scope explicit.' }] } }] });
    return reply(response, { content: 'The source and recorded findings are returned with their stated limitations; only the measured version check is claimed.' });
  }); cleanup.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), AGENT_AUTO_LEARN: 'false',
    TYPESAFE_ENABLED: 'false', AGENT_MAX_RUN_SECONDS: '0', LLM_MAX_ROUNDS: '30', LLM_CONTEXT_TOKENS: '32768' });
  saveBot({ ...getBot('reviewer'), endpoint: 'test', model: 'review-model' });
  const chat = createConversation('Required source review', 'spark'), entry = beginRun(chat.id, temp.path, 'test', 'owner-model');
  addMessage(chat.id, 'user', 'Inspect the existing source and report findings.', { runId: entry.run.id });
  const outcome = await executeRun(entry);
  assert.ok(getAgentState(chat.id).contract, 'The actual contract call must be admitted before testing the declared review');
  assert.deepEqual(getAgentState(chat.id).contract.reviews, mode === 'ordinary' ? [] : [{ reviewer: 'reviewer', paths }]);
  const workers = delegatedRuns(entry.run.id);
  assert.equal(workers.length, 1, 'One consultation; no replacement review is dispatched');
  return { ...outcome, worker: workers[0], workerRows: listMessages(workers[0].conversation_id), workerRequests,
    evidence: finalReviewEvidence(entry.run.id) };
}

for (const mode of ['partial', 'no-evidence', 'many-files']) test(`a designated reviewer's answer after the last change is the review, without a source-correction round: ${mode}`, async () => {
  const s = await scenario(mode);
  assert.equal(s.worker.status, 'completed', s.worker.error);
  assert.equal(s.run.status, 'completed', s.run.error);
  assert.equal(s.evidence.complete, true);
  assert.equal(s.evidence.reviews[0].runId, s.worker.id);
  assert.equal(s.workerRequests.length, mode === 'no-evidence' ? 1 : 2, 'The reviewer answers once; nobody asks it for more pages');
  assert.equal(s.workerRows.some(row => /SOURCE INCOMPLETE|TASK NOT FINISHED/.test(row.runtime_note ?? '')), false);
  assert.ok(s.workerRows.some(row => row.role === 'assistant' && row.content.includes('Unread sections')), 'Its honest scope statement reaches the owner');
});
test('ordinary consultation without a review obligation may return scoped partial findings', async () => {
  const s = await scenario('ordinary');
  assert.equal(s.worker.status, 'completed', s.worker.error); assert.equal(s.run.status, 'completed', s.run.error);
  assert.deepEqual(s.evidence.reviews, []);
  assert.equal(s.workerRows.filter(row => row.name === 'read_file').length, 1);
});
