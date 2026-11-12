import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { closeDb, createConversation, addMessage, db, finishRun, insertRun, saveReceipt } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { bindRunToTask, taskContext } from '../lib/team/taskCoordinator.ts';
import { withTaskUsageContext } from '../lib/team/taskUsageContext.ts';
import { judgeStart, reviewAnswer } from '../lib/review/typesafe.ts';
import { beginJevRequest, finishJevRequest, jevUsageForRun, jevUsageForTask, jevUsageWeek, withJevUsageBatch, bindJevUsageBatch } from '../lib/review/jevUsage.ts';
import { buildReceipt } from '../lib/storage/receipts.ts';
import { GET as getTask } from '../app/api/runs/[id]/task/route.ts';
import { GET as getReceipt } from '../app/api/runs/[id]/receipt/route.ts';
import { jevAnswers, tempWorkspace, useProvider } from './helpers.mjs';

const original = { ...process.env }, originalFetch = globalThis.fetch, cleanups = [];
afterEach(async () => {
  globalThis.fetch = originalFetch;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
});
const secret = 'jev-usage-test-secret';
function setup(handler = body => response(body), cap = 12) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider('http://127.0.0.1:1/v1', { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_MCP_SERVERS: '', SPARK_TASK_MAX_ROUNDS: String(cap) });
  Object.assign(process.env, { TYPESAFE_ENABLED: 'true', TYPESAFE_API_KEY: secret, TYPESAFE_BASE_URL: 'http://127.0.0.1:1/v1' });
  const conversation = createConversation('Usage fixture'), entry = beginRun(conversation.id, temp.path, 'test', 'test-model');
  cleanups.push(() => { finishRun(entry.run.id, 'completed'); entry.dispose(); });
  addMessage(conversation.id, 'user', 'Hello', { runId: entry.run.id });
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'http://127.0.0.1:1/v1/systemone');
    return handler(JSON.parse(init.body), ++calls, init);
  };
  const start = (extra = {}) => judgeStart({ purpose: 'start_task_route', request: `Hello ${secret}`, conversationId: conversation.id,
    questions: { check: { type: 'noul', instructions: 'Does it greet?', criteria: { true: 'Yes', false: 'No' } } }, ...extra });
  return { conversation, entry, start, calls: () => calls };
}
function response(body, usage = { input_tokens: 11, output_tokens: 0 }) {
  return Response.json({ ...jevAnswers(body), usage });
}
const rows = () => db().prepare('SELECT * FROM jev_requests ORDER BY rowid').all().map(row => ({ ...row }));
const context = id => ({ params: Promise.resolve({ id }) });
const apiRequest = new Request('http://localhost:3210/api/runs/test/task');

test('startup calls record real zero tokens and timing without spending a working request', async () => {
  const { entry, start, calls } = setup();
  await withTaskUsageContext(entry.run.id, () => start());
  assert.equal(calls(), 1); assert.equal(taskContext(entry.run.id).roundsUsed, 0);
  const usage = jevUsageForRun(entry.run.id);
  assert.equal(usage.requests, 1); assert.equal(usage.succeeded, 1); assert.equal(usage.inputTokens, 11);
  assert.equal(usage.outputTokens, 0); assert.equal(usage.usageReported, 1); assert.equal(usage.timedRequests, 1);
  assert.ok(usage.durationMs >= 0); assert.ok(usage.trackingSince > 0);
  assert.doesNotMatch(JSON.stringify(rows()), /Hello|jev-usage-test-secret|127\.0\.0\.1/);
});

test('metered judgments and retries count actual attempts exactly once in each independent ledger', async () => {
  const { entry, conversation, calls } = setup((body, n) => n === 1 ? new Response('Busy', { status: 503, headers: { 'retry-after': '0.1' } }) : response(body));
  const review = await withTaskUsageContext(entry.run.id, () => reviewAnswer(conversation.id, entry.run.id, 'Hello. How can I help?'));
  assert.equal(review.status, 'supported'); assert.equal(calls(), 2);
  assert.equal(taskContext(entry.run.id).roundsUsed, 2);
  assert.deepEqual(rows().map(row => [row.status, row.error, row.input_tokens, row.output_tokens]), [
    ['failed', 'HTTP_503', null, null], ['succeeded', '', 11, 0],
  ]);
  const usage = jevUsageForTask(entry.run.id);
  assert.equal(usage.requests, 2); assert.equal(usage.usageReported, 1); assert.equal(usage.failed, 1);
  await withTaskUsageContext(entry.run.id, () => reviewAnswer(conversation.id, entry.run.id, 'Hello. How can I help?'));
  assert.equal(calls(), 2, 'Cached judgment is not another HTTP request.');
});

test('unknown, invalid and partially reported tokens never become fabricated zeros', async () => {
  const { entry, start } = setup((body, n) => response(body, [undefined, {}, { input_tokens: -1, output_tokens: '2' }, { input_tokens: 5 }, { input_tokens: 0, output_tokens: 0 }][n - 1] ?? {}));
  for (let n = 0; n < 5; n++) await start({ runId: entry.run.id });
  assert.deepEqual(rows().map(row => [row.input_tokens, row.output_tokens]), [[null, null], [null, null], [null, null], [5, null], [0, 0]]);
  const usage = jevUsageForRun(entry.run.id);
  assert.equal(usage.inputTokens, 5); assert.equal(usage.outputTokens, 0); assert.equal(usage.usageReported, 1);
});

test('cancelled, disabled, missing key and budget-blocked requests never get dispatch records', async () => {
  const { entry, start, calls } = setup(undefined, 1);
  const controller = new AbortController(); controller.abort();
  await start({ signal: controller.signal });
  delete process.env.TYPESAFE_API_KEY; await start(); process.env.TYPESAFE_API_KEY = secret;
  process.env.TYPESAFE_ENABLED = 'false'; await start(); process.env.TYPESAFE_ENABLED = 'true';
  assert.equal(rows().length, 0);
  await withTaskUsageContext(entry.run.id, () => start({ metered: true }));
  assert.equal(taskContext(entry.run.id).roundsUsed, 1);
  await withTaskUsageContext(entry.run.id, () => start({ metered: true }));
  assert.equal(calls(), 1); assert.equal(rows().length, 1);
});

test('invalid response bodies and transport failures settle safely; semantic invalidity is not HTTP failure', async () => {
  const { entry, start } = setup((_body, n) => {
    if (n === 1) return new Response('{bad');
    if (n === 2) throw new TypeError(`private transport ${secret}`);
    return Response.json({ answers: {}, usage: { input_tokens: 2, output_tokens: 1 } });
  });
  for (let n = 0; n < 3; n++) assert.equal(await start({ runId: entry.run.id }), null);
  assert.deepEqual(rows().map(row => [row.status, row.error]), [['failed', 'InvalidResponse'], ['failed', 'TransportError'], ['succeeded', '']]);
  assert.doesNotMatch(JSON.stringify(rows()), /private|jev-usage-test-secret/);
});

test('optional telemetry write failures neither prevent dispatch nor discard valid judgments', async () => {
  const { entry, start, calls } = setup();
  db().exec("CREATE TRIGGER reject_jev_insert BEFORE INSERT ON jev_requests BEGIN SELECT RAISE(FAIL,'fixture'); END");
  assert.ok(await withTaskUsageContext(entry.run.id, () => start({ metered: true })));
  assert.equal(calls(), 1); assert.equal(taskContext(entry.run.id).roundsUsed, 1); assert.equal(rows().length, 0);
  db().exec("DROP TRIGGER reject_jev_insert; CREATE TRIGGER reject_jev_update BEFORE UPDATE ON jev_requests BEGIN SELECT RAISE(FAIL,'fixture'); END");
  assert.ok(await withTaskUsageContext(entry.run.id, () => start({ metered: true })));
  assert.equal(calls(), 2); assert.equal(taskContext(entry.run.id).roundsUsed, 2);
  assert.equal(rows()[0].status, 'pending');
  db().exec('DROP TRIGGER reject_jev_update');
});

test('pending calls, whole-task Continue and worker totals stay distinct from run and weekly scope', async () => {
  const { conversation, entry } = setup();
  const record = (runId, purpose, usage) => { const id = beginJevRequest({ runId, purpose, model: 'fixture' }); if (usage) finishJevRequest(id, usage); return id; };
  record(entry.run.id, 'start_task_route', { inputTokens: 8, outputTokens: 2, durationMs: 12 });
  const worker = createConversation('Worker');
  insertRun({ id: 'worker', conversation_id: worker.id, status: 'running', workspace: entry.run.workspace, endpoint: 'test', model: 'fixture', started: Date.now() });
  bindRunToTask('worker', { parentRunId: entry.run.id });
  record('worker', 'research_relevance', { durationMs: 7, error: 'HTTP_503' });
  finishRun(entry.run.id, 'needs_review');
  insertRun({ id: 'continued', conversation_id: conversation.id, status: 'running', workspace: entry.run.workspace, endpoint: 'test', model: 'fixture', started: Date.now() + 1 });
  bindRunToTask('continued', { resume: true }); record('continued', 'semantic_review');
  record(undefined, 'start_specialist', { durationMs: 3 });
  assert.equal(jevUsageForRun('worker').requests, 1); assert.equal(jevUsageForTask('continued').requests, 3);
  const task = jevUsageForTask(entry.run.id); assert.equal(task.requests, 3); assert.equal(task.pending, 1);
  assert.equal(task.durationMs, 19); assert.equal(task.timedRequests, 2); assert.equal(task.purposes.length, 3);
  assert.equal(jevUsageWeek().summary.requests, 4);
  const oldest = rows()[0].id; db().prepare('UPDATE jev_requests SET started=? WHERE id=?').run(Date.now() - 8 * 86_400_000, oldest);
  assert.equal(jevUsageWeek().summary.requests, 3); assert.equal(jevUsageForTask(entry.run.id).requests, 3);
});

test('server module copies share batch attribution, binding checks ownership and conversation deletion removes its metadata', async () => {
  const { entry, conversation } = setup();
  const duplicate = await import('../lib/review/jevUsage.ts?server-chunk');
  const id = await withJevUsageBatch('random-batch', async () => duplicate.beginJevRequest({ purpose: 'start_task_route', model: 'fixture', conversationId: conversation.id }));
  finishJevRequest(id, { durationMs: 1, error: secret });
  assert.equal(rows()[0].batch_id, 'random-batch'); assert.equal(rows()[0].error, 'TransportError');
  assert.throws(() => bindJevUsageBatch('random-batch', entry.run.id, 'wrong'), /does not match/);
  bindJevUsageBatch('random-batch', entry.run.id, conversation.id);
  assert.equal(jevUsageForRun(entry.run.id).requests, 1);
  const other = createConversation('Unrelated');
  beginJevRequest({ purpose: 'start_task_route', model: 'fixture', conversationId: other.id });
  db().prepare('DELETE FROM conversations WHERE id=?').run(other.id);
  assert.equal(rows().length, 1);
});

test('task API, receipt building and export expose scopes and include later calls without stale saved totals', async () => {
  const { entry } = setup();
  const id = beginJevRequest({ runId: entry.run.id, purpose: 'start_task_route', model: 'fixture' });
  finishJevRequest(id, { durationMs: 1, inputTokens: 0, outputTokens: 0 });
  const receipt = buildReceipt(entry.run.id); assert.equal(receipt.jevUsage.scope, 'run');
  saveReceipt(entry.run.id, receipt);
  const later = beginJevRequest({ runId: entry.run.id, purpose: 'semantic_review', model: 'fixture' });
  finishJevRequest(later, { durationMs: 2 });
  const task = await (await getTask(apiRequest, context(entry.run.id))).json();
  assert.equal(task.jevUsage.scope, 'task'); assert.equal(task.jevUsage.requests, 2);
  const exported = await (await getReceipt(apiRequest, context(entry.run.id))).json();
  assert.equal(exported.receipt.jevUsage.scope, 'run'); assert.equal(exported.receipt.jevUsage.requests, 2);
});
