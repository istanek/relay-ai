import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';
import { addMessage, closeDb, createConversation, getAgentState, listMessages } from '../lib/db.ts';
import { beginRun } from '../lib/runs.ts';
import { executeRun } from '../lib/execution.ts';
import { getBot, saveBot } from '../lib/bots.ts';
import { delegatedRuns } from '../lib/delegation.ts';
import { finalReviewEvidence } from '../lib/finalReviewEvidence.ts';

const initial = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

// Production owner -> delegate_tasks -> executeRun -> actual HTTP request bodies.
// Scripted provider responses exercise lifecycle and evidence, not live-model reliability.
async function scenario(mode = 'finish-pages') {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  const source = Array.from({ length: 80 }, (_, i) => i === 0 ? 'const VERSION = "v2";' : `// current line ${i + 1}`).join('\n');
  writeFileSync(join(temp.path, 'result.js'), source);
  const paths = ['result.js'];
  if (mode === 'many-files') for (let index = 1; index < 32; index++) {
    const path = `support-${index}.js`; paths.push(path); writeFileSync(join(temp.path, path), `// source ${index}`);
  }
  let owner = 0, child = 0, corrections = 0;
  const workerRequests = [];
  const provider = await fakeProvider((body, response) => {
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: '' } }] }));
    if (body.model === 'review-model') {
      workerRequests.push(body);
      const names = (body.tools ?? []).map(tool => tool.function.name);
      assert.equal(names.some(name => ['delegate_tasks', 'verify_task', 'browser', 'run_command', 'write_file'].includes(name)), false);
      const step = child++;
      if (step === 0 && mode !== 'no-evidence') return reply(response, { calls: [{ name: 'read_file', args: {
        path: 'result.js', max_lines: ['stale', 'changed-then-read'].includes(mode) ? 100 : 20 } }] });
      if (step === 1 && ['stale', 'changed-then-read'].includes(mode)) writeFileSync(join(temp.path, 'result.js'), source + '\n// New current revision');
      const corrected = body.messages.some(message => typeof message.content === 'string' && message.content.includes('FINAL REVIEW SOURCE INCOMPLETE'));
      if (corrected) {
        corrections++;
        if (['finish-pages', 'changed-then-read'].includes(mode) && corrections === 1) {
          const start = mode === 'finish-pages' ? 21 : 1;
          assert.ok(body.messages.some(message => typeof message.content === 'string' && message.content.includes(`"start_line":${start}`)),
            'The actual next model request identifies the first missing current source page');
          return reply(response, { calls: [{ name: 'read_file', args: { path: 'result.js', start_line: start, max_lines: 100 } }] });
        }
      }
      return reply(response, { content: 'Current source findings: the inspected lines export VERSION v2. Unread sections and behavior are not verified; these findings are not whole-task approval.' });
    }
    const step = owner++;
    if (step === 0) return reply(response, { calls: [{ name: 'set_task_contract', args: {
      objective: 'Inspect the current source and report the measured version', scope: mode === 'many-files' ? ['result.js and support-1.js through support-31.js'] : paths, constraints: [],
      acceptance: ['The source exports v2'], checks: [{ kind: 'file_contains', target: 'result.js', expected: 'v2', description: 'Actual version' }],
      coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }],
      ...(mode !== 'ordinary' ? { finalReviews: [{ botId: 'reviewer', paths }] } : {}), decisions: [], risks: [] } }] });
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
  assert.deepEqual(getAgentState(chat.id).contract.finalReviews, mode === 'ordinary' ? undefined : [{ botId: 'reviewer', paths }]);
  const workers = delegatedRuns(entry.run.id);
  assert.equal(workers.length, 1, 'The same reviewer finishes or returns its precise gap; no replacement review is dispatched');
  return { ...outcome, worker: workers[0], workerRows: listMessages(workers[0].conversation_id), workerRequests, corrections,
    evidence: finalReviewEvidence(entry.run.id) };
}

for (const mode of ['finish-pages', 'changed-then-read']) test(`designated reviewer completes missing current pages in its own loop: ${mode}`, async () => {
  const s = await scenario(mode);
  assert.equal(s.worker.status, 'completed', s.worker.error);
  assert.equal(s.run.status, 'completed', s.run.error);
  assert.equal(s.evidence.complete, true);
  assert.ok(s.corrections > 0);
  assert.equal(s.workerRows.filter(row => row.name === 'read_file').length, 2);
  assert.ok(s.workerRows.some(row => row.runtime_note.includes('FINAL REVIEW SOURCE INCOMPLETE')));
});
for (const mode of ['refuses-pages', 'stale', 'no-evidence']) test(`designated reviewer cannot complete missing current source: ${mode}`, async () => {
  const s = await scenario(mode);
  assert.equal(s.worker.status, 'needs_review', s.worker.error);
  assert.equal(s.run.status, 'needs_review'); assert.equal(s.evidence.complete, false);
  assert.match(s.worker.error, /Final review source incomplete/);
  assert.equal(s.corrections, 1, 'One bounded correction for this unchanged inspection gap');
  assert.ok(s.workerRequests.length <= 3);
  assert.ok(s.workerRows.some(row => row.role === 'assistant' && row.content.includes('Unread sections')),
    'Honest partial findings remain in the original journal');
});
test('ordinary consultation without a canonical final-review obligation may return scoped partial findings', async () => {
  const s = await scenario('ordinary');
  assert.equal(s.worker.status, 'completed', s.worker.error); assert.equal(s.run.status, 'completed', s.run.error);
  assert.equal(s.corrections, 0); assert.equal(s.workerRows.filter(row => row.name === 'read_file').length, 1);
});
test('a maximum-size declared review uses a bounded next-page correction without implying the other files were read', async () => {
  const s = await scenario('many-files');
  assert.equal(s.worker.status, 'needs_review'); assert.equal(s.evidence.complete, false);
  const note = s.workerRows.find(row => row.runtime_note.includes('FINAL REVIEW SOURCE INCOMPLETE')).runtime_note;
  assert.match(note, /32 file\(s\) still need source inspection/);
  assert.match(note, /"start_line":21/);
  assert.doesNotMatch(note, /support-31\.js/);
  assert.ok(note.length < 1800, `A single bounded next-page instruction is sufficient (${note.length} chars)`);
  assert.equal(s.corrections, 1);
});
