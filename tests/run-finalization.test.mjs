import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';
import { addMessage, closeDb, createConversation, db, deleteConversation, finishRun, getRun, listMessages, listRuns } from '../lib/db.ts';
import { activeRun, beginRun, stopAllRuns } from '../lib/runs.ts';
import { executeRun } from '../lib/execution.ts';
import { cancelRunLearning, pendingRunLearning, settleRunLearning, startRunLearning } from '../lib/runLearning.ts';
import { prepareRunLearning } from '../lib/learning.ts';
import { resolveEndpoint } from '../lib/provider.ts';
import { acquireWorkspaceWriter } from '../lib/toolOperations.ts';
import { taskContext } from '../lib/taskCoordinator.ts';
import { POST as postChat } from '../app/api/chat/route.ts';

const original = { ...process.env }, cleanups = [], entries = [];
afterEach(async () => {
  cancelRunLearning(); await settleRunLearning();
  for (const entry of entries.splice(0)) { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); }
  delete globalThis.__sparkChatBrowser; delete globalThis.sparkBrowserRuns;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
});
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function bounded(promise) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Lifecycle did not settle independently of optional learning')), 5000); })]); }
  finally { clearTimeout(timer); }
}
async function setup(handler, learning = false) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close());
  useProvider(provider.url, { SPARK_CHAT_DB: join(temp.path, 'profile.db'), AGENT_WORKSPACE: temp.path,
    SPARK_AGENT_HOME: join(temp.path, 'agent'), AGENT_AUTO_LEARN: String(learning), SPARK_TASK_MAX_ROUNDS: '30', SPARK_MCP_SERVERS: '' });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, 'config.env');
  return temp.path;
}
function begin(conversationId, root) {
  const entry = beginRun(conversationId, root, 'test', 'test-model'); entries.push(entry); return entry;
}
function send(conversationId, content) {
  return postChat(new Request('http://localhost/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ conversationId, endpoint: 'test', model: 'test-model', message: { content } }) }));
}

test('a real chat API follow-up starts during slow optional learning and cannot replace the completed receipt evidence', async () => {
  let turns = 0, learningRequest;
  const learningStarted = deferred();
  const contract = { objective: 'Read original notes', scope: ['notes.md'], constraints: [], acceptance: ['The marker is present'],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }],
    checks: [{ kind: 'file_contains', target: 'notes.md', expected: 'original-alpha', description: 'Original marker' }], decisions: [], risks: [] };
  const root = await setup((body, response) => {
    if (!body.stream) { learningRequest = body; learningStarted.resolve(); return; }
    turns++;
    if (turns === 1) return reply(response, { calls: [{ name: 'set_task_contract', args: contract }] });
    if (turns === 2) return reply(response, { calls: [{ name: 'read_file', args: { path: 'notes.md' } }] });
    if (turns === 3) return reply(response, { calls: [{ name: 'verify_task', args: {} }] });
    reply(response, { content: turns === 4 ? 'notes.md contains original-alpha, as checked.' : 'Follow-up acknowledged.' });
  }, true);
  writeFileSync(join(root, 'notes.md'), 'original-alpha');
  const conversation = createConversation('Lifecycle fixture');
  const response = await send(conversation.id, 'Read notes.md and verify that original-alpha is present.');
  assert.equal(response.status, 200);
  const stream = await bounded(response.text());
  await bounded(learningStarted.promise);
  const first = listRuns(conversation.id)[0], receipt = JSON.parse(first.receipt);
  assert.equal(first.status, 'completed'); assert.ok(stream.includes('"type":"done"'));
  assert.equal(activeRun(conversation.id), undefined);
  assert.equal(pendingRunLearning(), 1, 'Optional provider request is still pending after terminal notification');
  assert.equal(receipt.contract.objective, contract.objective); assert.equal(receipt.verification.passed, true);
  assert.equal(db().prepare('SELECT count(*) n FROM workspace_write_owners WHERE run_id=?').get(first.id).n, 0);
  const evidence = JSON.parse(learningRequest.messages.at(-1).content);
  assert.ok(evidence.evidence.some(row => row.excerpt.includes('original-alpha')));
  const followup = await send(conversation.id, 'Say follow-up acknowledged.');
  assert.equal(followup.status, 200, 'The completed run must not return the old running-agent 409');
  assert.match(await bounded(followup.text()), /Follow-up acknowledged/);
  await bounded(settleRunLearning(first.id));
  assert.equal(pendingRunLearning(), 0, 'The new turn cancels superseded optional work');
  assert.equal(getRun(first.id).receipt, first.receipt, 'Later turns and background work never rebuild old acceptance from current agent_state');
  const second = listRuns(conversation.id).at(-1);
  assert.notEqual(taskContext(first.id).taskId, taskContext(second.id).taskId);
  assert.equal(db().prepare("SELECT count(*) n FROM task_usage WHERE run_id=? AND purpose='learning'").get(first.id).n, 1);
  assert.ok(!listMessages(conversation.id).some(row => row.run_id === first.id && row.content.includes('Follow-up acknowledged')));
});

test('browser cleanup precedes durable completion and terminal events; the next run owns no stale writer', async () => {
  const root = await setup((_body, response) => reply(response, { content: 'Ready.' }));
  const conversation = createConversation('Browser cleanup'), entry = begin(conversation.id, root);
  addMessage(conversation.id, 'user', 'Say Ready.', { runId: entry.run.id });
  acquireWorkspaceWriter(entry.run.id, root);
  const closing = deferred(), release = deferred(), events = [];
  globalThis.sparkBrowserRuns = new Map([[entry.run.id, {}]]);
  globalThis.__sparkChatBrowser = { version: 1, close: async id => { assert.equal(id, entry.run.id); closing.resolve(); await release.promise; } };
  const work = executeRun(entry, event => {
    events.push(event);
    if (event.type === 'done' || event.type === 'run' && event.run.status !== 'running') {
      assert.equal(activeRun(conversation.id), undefined);
      assert.equal(db().prepare('SELECT count(*) n FROM workspace_write_owners WHERE run_id=?').get(entry.run.id).n, 0);
    }
  });
  await bounded(closing.promise);
  assert.equal(getRun(entry.run.id).status, 'running', 'Polling must not report completion while resources are still being closed');
  assert.equal(activeRun(conversation.id)?.id, entry.run.id);
  assert.ok(!events.some(event => event.type === 'done'));
  release.resolve(); await bounded(work);
  const next = begin(conversation.id, root); acquireWorkspaceWriter(next.run.id, root);
  assert.equal(getRun(entry.run.id).status, 'completed');
});

test('an observer throwing on the first run event still reaches terminal persistence and disposal', async () => {
  const root = await setup(() => assert.fail('A failed initial observer must not dispatch a model'));
  const conversation = createConversation('Observer failure'), entry = begin(conversation.id, root);
  await assert.rejects(executeRun(entry, () => { throw new Error('Observer detached'); }), /Observer detached/);
  assert.equal(getRun(entry.run.id).status, 'failed');
  assert.equal(activeRun(conversation.id), undefined);
  begin(conversation.id, root);
});

test('a late learning response cannot recreate deleted history or learned notes', async () => {
  const requested = deferred(); let respond;
  const root = await setup((_body, response) => { respond = text => response.end(JSON.stringify({ choices: [{ message: { content: text } }] })); requested.resolve(); }, true);
  const conversation = createConversation('Deleted learning'), entry = begin(conversation.id, root);
  addMessage(conversation.id, 'user', 'Remember the test command.', { runId: entry.run.id });
  const source = addMessage(conversation.id, 'tool', 'Run tests with node scripts/test.mjs', { runId: entry.run.id, name: 'read_file', state: 'done' });
  finishRun(entry.run.id, 'completed'); entry.dispose();
  const plan = prepareRunLearning(conversation.id, entry.run.id, root, resolveEndpoint('test'), 'test-model');
  assert.ok(!('status' in plan)); startRunLearning([plan]); await bounded(requested.promise);
  deleteConversation(conversation.id);
  respond(JSON.stringify({ lessons: [{ kind: 'method', topic: 'tests', note: 'Run this project test suite using node scripts/test.mjs.', sourceId: source.id, quote: 'node scripts/test.mjs' }], retire: [] }));
  await bounded(settleRunLearning());
  assert.equal(getRun(entry.run.id), null);
  assert.equal(db().prepare('SELECT count(*) n FROM agent_memories').get().n, 0);
  assert.equal(db().prepare('SELECT count(*) n FROM agent_journal').get().n, 0);
});

test('app shutdown cancels optional jobs without reopening or changing their completed run', async () => {
  const requested = deferred();
  const root = await setup(() => requested.resolve(), true);
  const conversation = createConversation('Shutdown learning'), entry = begin(conversation.id, root);
  addMessage(conversation.id, 'tool', 'The test command is node scripts/test.mjs', { runId: entry.run.id, name: 'read_file', state: 'done' });
  finishRun(entry.run.id, 'completed'); entry.dispose();
  startRunLearning([prepareRunLearning(conversation.id, entry.run.id, root, resolveEndpoint('test'), 'test-model')]);
  await bounded(requested.promise); stopAllRuns(); await bounded(settleRunLearning());
  assert.equal(pendingRunLearning(), 0); assert.equal(getRun(entry.run.id).status, 'completed');
});
