import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fakeProvider, tempWorkspace, useProvider } from './helpers.mjs';
import { addMessage, closeDb, createConversation, db, finishRun, setSetting } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { taskContext, reserveTaskRound } from '../lib/team/taskCoordinator.ts';
import { POST as suggest } from '../app/api/bots/suggest/route.ts';
import { bindRoutingUsageToRun } from '../lib/review/jevRoutingUsage.ts';
import { jevUsageForRun } from '../lib/review/jevUsage.ts';
const original = { ...process.env }, cleanups = [];
afterEach(async () => { for (const fn of cleanups.splice(0).reverse()) await fn(); closeDb(); for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original); });
const req = body => new Request('http://localhost/api/bots/suggest', { method: 'POST', headers: { origin: 'http://localhost', 'content-type': 'application/json' }, body: JSON.stringify(body) });
async function setup(handler) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler || ((body, response) => response.end(JSON.stringify({ choices: [{ message: { content: '{"choice":"stay","clear":true}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 47, completion_tokens: 12 } }))));
  cleanups.push(() => provider.close()); useProvider(provider.url, { SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_LOG_DIR: join(temp.path, 'logs') });
  return { temp, provider };
}
test('selected-model preflight binds actual usage once, consumes root allowance, and never masquerades as Jev', async () => {
  const { temp, provider } = await setup();
  setSetting('harness.settings', JSON.stringify({ typeSafeEnabled: false, maxTaskRequests: 1 }));
  const source = createConversation('Source', 'spark'), prompt = 'Do this yourself; no delegation. ROUTE_ONLY_PRIVATE_SENTINEL';
  const response = await suggest(req({ botId: 'spark', conversationId: source.id, message: prompt, endpoint: 'test', model: 'selected-model' }));
  assert.equal(response.status, 200); const result = await response.json();
  assert.equal(result.coding, null); assert.equal(provider.requests.length, 1); assert.equal(provider.requests[0].model, 'selected-model');
  const entry = beginRun(source.id, temp.path, 'test', 'selected-model'); cleanups.push(() => { finishRun(entry.run.id, 'stopped'); entry.dispose(); });
  addMessage(source.id, 'user', prompt, { runId: entry.run.id });
  assert.equal(bindRoutingUsageToRun(result.jevUsageBatch, entry.run.id, source.id, 'wrong prompt'), false);
  assert.equal(taskContext(entry.run.id).roundsUsed, 0);
  assert.equal(bindRoutingUsageToRun(result.jevUsageBatch, entry.run.id, source.id, prompt), true);
  assert.equal(taskContext(entry.run.id).roundsUsed, 1); assert.equal(taskContext(entry.run.id).roundsRemaining, 0);
  assert.throws(() => reserveTaskRound(entry.run.id), /budget|allowance/i);
  assert.equal(bindRoutingUsageToRun(result.jevUsageBatch, entry.run.id, source.id, prompt), false);
  assert.equal(taskContext(entry.run.id).roundsUsed, 1); assert.equal(jevUsageForRun(entry.run.id).requests, 0);
  const usage = db().prepare('SELECT * FROM task_usage WHERE run_id=?').all(entry.run.id);
  assert.equal(usage.length, 1); assert.equal(usage[0].purpose, 'start_task_route_current_model');
  assert.equal(usage[0].prompt_tokens, 47); assert.equal(usage[0].completion_tokens, 12); assert.equal(usage[0].quality, 'reported');
  const recorded = db().prepare('SELECT * FROM routing_model_requests').all();
  assert.equal(recorded.length, 1); assert.ok(!JSON.stringify(recorded).includes('ROUTE_ONLY_PRIVATE_SENTINEL'));
});
test('transport failure is bounded to two actual dispatches and carries failed usage without authorizing transfer', async () => {
  const { temp, provider } = await setup((_body, response) => { response.writeHead(503); response.end('{}'); });
  const source = createConversation('Unavailable', 'spark'), prompt = 'Create a calculator app';
  const response = await suggest(req({ botId: 'spark', conversationId: source.id, message: prompt, endpoint: 'test', model: 'unavailable-model' }));
  const result = await response.json(); assert.equal(result.coding, null); assert.equal(result.suggestion, null); assert.match(result.notice, /unavailable/);
  assert.equal(provider.requests.length, 2);
  const entry = beginRun(source.id, temp.path, 'test', 'unavailable-model'); cleanups.push(() => { finishRun(entry.run.id, 'stopped'); entry.dispose(); });
  addMessage(source.id, 'user', prompt, { runId: entry.run.id });
  assert.equal(bindRoutingUsageToRun(result.jevUsageBatch, entry.run.id, source.id, prompt), true);
  assert.equal(taskContext(entry.run.id).roundsUsed, 2);
  assert.ok(db().prepare('SELECT error FROM task_usage WHERE run_id=?').all(entry.run.id).every(row => row.error === 'HTTP 503'));
});

test('delayed confirmation still charges routing after later classification cleanup and only binds once', async () => {
  const { temp } = await setup();
  setSetting('harness.settings', JSON.stringify({ typeSafeEnabled: false, maxTaskRequests: 2 }));
  const source = createConversation('Delayed confirmation', 'spark'), prompt = 'Do this yourself; no delegation.';
  const result = await (await suggest(req({ botId: 'spark', conversationId: source.id, message: prompt, endpoint: 'test', model: 'selected-model' }))).json();
  const yesterday = Date.now() - 25 * 60 * 60 * 1000;
  db().prepare('UPDATE jev_routing_batches SET created=? WHERE id=?').run(yesterday, result.jevUsageBatch);
  db().prepare('UPDATE routing_model_requests SET started=? WHERE batch_id=?').run(yesterday, result.jevUsageBatch);
  // A later routing request triggers both cleanup paths while the first remains unsubmitted.
  await suggest(req({ botId: 'spark', conversationId: source.id, message: 'A separate task', endpoint: 'test', model: 'selected-model' }));
  const entry = beginRun(source.id, temp.path, 'test', 'selected-model');
  cleanups.push(() => { finishRun(entry.run.id, 'stopped'); entry.dispose(); });
  addMessage(source.id, 'user', prompt, { runId: entry.run.id });
  assert.equal(bindRoutingUsageToRun(result.jevUsageBatch, entry.run.id, source.id, 'Another prompt'), false);
  assert.equal(bindRoutingUsageToRun(result.jevUsageBatch, entry.run.id, source.id, prompt), true);
  assert.equal(taskContext(entry.run.id).roundsUsed, 1);
  assert.equal(taskContext(entry.run.id).roundsRemaining, 1);
  assert.equal(bindRoutingUsageToRun(result.jevUsageBatch, entry.run.id, source.id, prompt), false);
  assert.equal(db().prepare('SELECT count(*) AS n FROM task_usage WHERE run_id=?').get(entry.run.id).n, 1);
});
test('unknown selected endpoint and malformed model fields never silently dispatch to another connection', async () => {
  const { provider } = await setup();
  const result = await (await suggest(req({ botId: 'spark', message: 'Create a calculator', endpoint: 'missing', model: 'selected-model' }))).json();
  assert.equal(result.coding, null); assert.equal(provider.requests.length, 0);
  for (const fields of [{ endpoint: {} }, { model: [] }, { model: 'x'.repeat(301) }]) assert.equal((await suggest(req({ botId: 'spark', message: 'Create a calculator', ...fields }))).status, 400);
  assert.equal(provider.requests.length, 0);
});
