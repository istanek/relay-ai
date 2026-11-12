import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { addMessage, closeDb, createConversation, finishRun, getAgentState, getRun, listMessages, saveContract } from '../lib/storage/db.ts';
import { beginRun, stopRun } from '../lib/agent/runs.ts';
import { runChat } from '../lib/agent/llm.ts';
import { RunProgress, PROGRESS_CORRECTION } from '../lib/agent/runProgress.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

const cleanup = [], original = { ...process.env };
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
const source = 'broken sample data\nkeep this line';
const hash = text => createHash('sha256').update(text).digest('hex');
const reads = () => Array.from({ length: 8 }, () => ({ name: 'read_file', args: { path: 'page.txt' } }));
const repair = () => ({ name: 'edit_file', args: { path: 'page.txt', old_text: 'broken', new_text: 'repaired', expected_hash: hash(source) } });
const canRepair = body => Boolean(body.tools?.some(tool => tool.function.name === 'edit_file'));
const hasCorrection = body => body.messages.some(message => typeof message.content === 'string' && message.content.includes(PROGRESS_CORRECTION));
function fixture() {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  useProvider('http://127.0.0.1:1/v1', { LLM_MAX_ROUNDS: '20', LLM_CONTEXT_TOKENS: '65536', SPARK_CHAT_DB: join(temp.path, 'profile.sqlite') });
  process.env.SPARK_AGENT_HOME = join(temp.path, 'agent');
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, 'config.env');
  writeFileSync(join(temp.path, 'page.txt'), source);
  const chat = createConversation('Correction delivery'), entry = beginRun(chat.id, temp.path, 'test', 'test-model');
  cleanup.push(() => { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); });
  addMessage(chat.id, 'user', 'Repair page.txt and preserve all other text.', { runId: entry.run.id });
  saveContract(chat.id, { objective: 'Repair sample', scope: ['page.txt'], constraints: [], acceptance: ['Sample repaired'], checks: [{ kind: 'file_contains', target: 'page.txt', expected: 'repaired sample data', description: 'Original data check' }], decisions: [], risks: [], runId: entry.run.id });
  return { chat, entry, content: () => readFileSync(join(temp.path, 'page.txt'), 'utf8'), messages: () => listMessages(chat.id),
    run: () => runChat(chat.id, () => {}, { runId: entry.run.id, workspace: temp.path, endpoint: 'test', model: 'test-model', signal: entry.controller.signal }) };
}
async function serve(handler) {
  const provider = await fakeProvider(handler); cleanup.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url; return provider;
}

test('an undelivered warning cannot stop a batch; a completed corrective opportunity bounds unchanged work and fresh results reset it', () => {
  const progress = new RunProgress(), result = { path: 'page.txt', content: source, sha256: hash(source), startLine: 1, totalLines: 2 };
  progress.observe('read_file', {}, result, 'done');
  for (let n = 0; n < 12; n++) {
    assert.equal(progress.observe('read_file', {}, result, 'done').stop, false);
    progress.instruction(); // Rendering a pending warning is not delivery.
  }
  progress.correctionDelivered();
  for (let n = 0; n < 2; n++) { assert.equal(progress.observe('read_file', {}, result, 'done').stop, false); progress.correctionDelivered(); }
  assert.equal(progress.observe('browser', { action: 'click' }, { changed: 'Quantity: 2' }, 'done').fresh, true);
  for (let n = 0; n < 10; n++) assert.equal(progress.observe('browser', { action: 'click' }, { changed: 'Quantity: 2' }, 'done').stop, false, 'New evidence resets delivery; the next warning needs a fresh opportunity');
  progress.correctionDelivered();
  for (let n = 0; n < 3; n++) { const measured = progress.observe('browser', { action: 'click' }, { changed: 'Quantity: 2' }, 'done'); assert.equal(measured.stop, n === 2); progress.correctionDelivered(); }
});

for (const transport of ['normal', 'context-rejection', 'interrupted-stream']) test(`production batch gives the model a real corrective edit opportunity after ${transport}`, async () => {
  const f = fixture();
  const provider = await serve((body, response, count) => {
    if (count === 1) return reply(response, { calls: reads() });
    if (count === 2 && transport === 'context-rejection') { response.writeHead(400); return response.end('maximum context length is 32768 tokens'); }
    if (count === 2 && transport === 'interrupted-stream') return reply(response, { content: 'Incomplete repair candidate', calls: [repair()], finish: '' });
    if (hasCorrection(body) && canRepair(body) && f.content() === source) return reply(response, { calls: [repair()] });
    reply(response, { content: f.content().startsWith('repaired') ? 'The sample is repaired.' : 'The sample is unfinished.' });
  });
  const result = await f.run();
  assert.equal(result.status, 'completed');
  assert.equal(f.content(), 'repaired sample data\nkeep this line');
  assert.ok(provider.requests.some(body => hasCorrection(body) && canRepair(body)), 'Correction must reach an action-capable request, not only its closing summary');
  assert.equal(f.messages().filter(row => row.name === 'edit_file' && row.state === 'done').length, 1, 'Transport recovery does not execute partial or duplicate writes');
  const verification = getAgentState(f.chat.id).verification;
  assert.equal(verification?.passed, true);
  assert.equal(verification.artifacts.find(file => file.path === 'page.txt').sha256, hash(f.content()));
});

test('production batch still stops repeated unchanged work after the correction is delivered', async () => {
  const f = fixture();
  const provider = await serve((body, response) => canRepair(body) ? reply(response, { calls: reads() }) : reply(response, { content: 'The sample remains unfinished.' }));
  const result = await f.run();
  assert.equal(result.status, 'needs_review');
  assert.equal(provider.requests.length, 3);
  assert.ok(hasCorrection(provider.requests[1]) && canRepair(provider.requests[1]));
  assert.equal(canRepair(provider.requests[2]), false);
  assert.equal(f.messages().filter(row => row.name === 'read_file' && row.state === 'done').length, 16, 'Both finite tool batches finish before the no-progress outcome is committed');
  assert.equal(f.messages().filter(row => row.name === 'read_file' && row.state === 'error').length, 0, 'A pending stagnation decision must not refuse the remainder of the response');
  assert.equal(f.content(), source);
});

test('a productive edit later in the original batch is not refused by an undelivered warning', async () => {
  const f = fixture();
  await serve((_body, response, count) => count === 1 ? reply(response, { calls: [...reads(), repair()] }) : reply(response, { content: 'The sample is repaired.' }));
  assert.equal((await f.run()).status, 'completed');
  assert.equal(f.content(), 'repaired sample data\nkeep this line');
  assert.equal(getAgentState(f.chat.id).verification?.passed, true);
});

test('three stale reads followed by a productive edit in the corrective batch complete normally', async () => {
  const f = fixture();
  await serve((body, response, count) => {
    if (count === 1) return reply(response, { calls: reads() });
    if (count === 2) {
      assert.ok(hasCorrection(body) && canRepair(body));
      return reply(response, { calls: [...reads().slice(0, 3), repair()] });
    }
    reply(response, { content: 'The sample is repaired.' });
  });
  assert.equal((await f.run()).status, 'completed');
  assert.equal(f.content(), 'repaired sample data\nkeep this line');
  assert.equal(getAgentState(f.chat.id).verification?.passed, true);
});

test('a corrected no-tool answer cannot loop automatic verification of unchanged failed inputs', async () => {
  const f = fixture();
  const provider = await serve((_body, response, count) => count === 1
    ? reply(response, { calls: reads() }) : reply(response, { content: 'Everything is complete.' }));
  const result = await f.run();
  assert.equal(result.status, 'needs_review');
  assert.equal(provider.requests.length, 4, 'One failed automatic verification; the same unfinished state may be explained twice, the third time ends the run');
  assert.ok(hasCorrection(provider.requests[1]) && canRepair(provider.requests[1]));
  assert.equal(f.messages().filter(row => row.name === 'verify_task').length, 1, 'Repeated prose cannot re-execute an unchanged failed checker');
  assert.equal(getAgentState(f.chat.id).verification?.passed, false);
  assert.equal(f.content(), source);
  assert.match(result.reason, /^Failed checks: c1 Original data check: Expected text is missing.*The task is unfinished: the same state was reported again/);
});

test('closing the existing plan before the answer cannot bypass failing artifact verification', async () => {
  const f = fixture();
  const plan = status => ({ name: 'update_plan', args: { steps: [{ step: 'Repair page.txt', status }] } });
  await serve((_body, response, count) => {
    if (count === 1) return reply(response, { calls: [plan('in_progress'), ...reads()] });
    if (count === 2) return reply(response, { calls: [...reads().slice(0, 2), plan('completed')] });
    reply(response, { content: 'The plan is completed.' });
  });
  const result = await f.run();
  assert.equal(result.status, 'needs_review');
  assert.equal(f.content(), source);
  assert.equal(getAgentState(f.chat.id).verification?.passed, false);
  assert.equal(f.messages().filter(row => row.name === 'verify_task').length, 1);
  assert.match(result.reason, /^Failed checks: c1 Original data check: Expected text is missing/);
});

test('Stop during the correction response remains terminal and prevents its proposed edit', async () => {
  const f = fixture();
  await serve((body, response, count) => {
    if (count === 1) return reply(response, { calls: reads() });
    assert.ok(hasCorrection(body) && canRepair(body));
    stopRun(f.entry.run.id);
    reply(response, { calls: [repair()] });
  });
  await assert.rejects(f.run(), error => error.name === 'AbortError');
  assert.ok(getRun(f.entry.run.id).cancel_requested);
  assert.equal(f.content(), source);
  assert.equal(f.messages().filter(row => row.name === 'edit_file' && row.state === 'done').length, 0);
});
