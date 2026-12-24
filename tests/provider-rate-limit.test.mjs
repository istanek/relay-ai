import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { retryAfterMilliseconds, providerRetry } from '../lib/models/providerRetry.ts';
import { requestNotReceived } from '../lib/models/modelEndpointError.ts';
import { resolveEndpoint, streamTurn } from '../lib/models/provider.ts';
import { InterruptedModelStreamError } from '../lib/models/interruptedStream.ts';
import { addMessage, closeDb, createConversation, db, finishRun, getRun, listMessages } from '../lib/storage/db.ts';
import { beginRun, stopRun } from '../lib/agent/runs.ts';
import { taskContext } from '../lib/team/taskCoordinator.ts';
import { withTaskUsageContext } from '../lib/team/taskUsageContext.ts';
import { runChat } from '../lib/agent/llm.ts';
import { executeRun } from '../lib/agent/execution.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

// These are real loopback HTTP/SQLite/agent-loop checks, not a claim about a
// remote gateway's eventual recovery. No external model or credentials are used.
const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
const history = [{ role: 'user', content: 'Local transport fixture' }];
const callbacks = { onDelta() {}, onThinking() {}, useTools: false };
const config = (url, protocol = 'openai') => ({ endpoint: { id: 'retry-probe', label: 'Local retry probe', baseUrl: url, type: protocol, apiKey: 'fixture-key' },
  model: 'fixture', maxTokens: 512, temperature: 0, enableThinking: false, ...(protocol === 'ollama' ? { ollamaContext: 32768 } : {}) });
async function server(handler) { const provider = await fakeProvider(handler); cleanup.push(() => provider.close()); return provider; }
function throttled(response, retryAfter, body = { error: { type: 'throttling_error', code: '429', message: 'TPM rate limit exceeded' } }) {
  response.writeHead(429, { 'content-type': 'application/json', ...(retryAfter === undefined ? {} : { 'retry-after': retryAfter }) });
  response.end(JSON.stringify(body));
}
function success(response, protocol) {
  if (protocol === 'openai') return reply(response, { content: 'Recovered' });
  if (protocol === 'ollama') {
    response.writeHead(200, { 'content-type': 'application/x-ndjson' });
    response.end(JSON.stringify({ message: { content: 'Recovered' }, done: true, done_reason: 'stop', prompt_eval_count: 3, eval_count: 1 }) + '\n'); return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = value => response.write('data: ' + JSON.stringify(value) + '\n\n');
  send({ type: 'message_start', message: { model: 'fixture', usage: { input_tokens: 3, output_tokens: 0 } } });
  send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
  send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Recovered' } });
  send({ type: 'content_block_stop', index: 0 });
  send({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } });
  send({ type: 'message_stop' }); response.end();
}

test('Retry-After preserves seconds and dates, rejects unrepresentable waits, and only explicit quota codes fail fast', () => {
  const now = Date.UTC(2026, 10, 3, 12);
  assert.equal(retryAfterMilliseconds('0', now), 0);
  assert.equal(retryAfterMilliseconds('0.2', now), 200);
  assert.equal(retryAfterMilliseconds('11', now), 11000);
  assert.equal(retryAfterMilliseconds(new Date(now + 120000).toUTCString(), now), 120000);
  assert.equal(retryAfterMilliseconds(new Date(now - 10000).toUTCString(), now), 0);
  for (const invalid of ['', 'no date', '-4', 'NaN']) assert.equal(retryAfterMilliseconds(invalid, now), undefined);
  assert.equal(providerRetry(429, 1, null, '{}', now).delayMs, 60000);
  assert.equal(providerRetry(429, 2, null, '{}', now).delayMs, 120000);
  assert.equal(providerRetry(503, 2, null, '{}', now).delayMs, 600);
  assert.equal(providerRetry(429, 3, '0', '{}', now), undefined);
  for (const code of ['insufficient_quota', 'billing_hard_limit_reached']) {
    assert.equal(providerRetry(429, 1, '0', JSON.stringify({ error: { code } }), now), undefined);
    assert.equal(providerRetry(429, 1, '0', JSON.stringify({ error: { type: code } }), now), undefined);
  }
  assert.equal(providerRetry(429, 1, null, JSON.stringify({ error: { type: 'throttling_error', message: 'TPM limit exceeded; insufficient_quota appears only in prose' } }), now).delayMs, 60000);
  assert.equal(retryAfterMilliseconds('9'.repeat(400), now), Infinity);
  assert.equal(providerRetry(429, 1, '9'.repeat(400), '{}', now), undefined);
  assert.equal(providerRetry(429, 1, '2147484', '{}', now).delayMs, 2147484000);
});

test('a request counts as not received on HTTP 408, or on a 400 that says its body was incomplete', () => {
  const error = message => JSON.stringify({ error: { message, type: 'invalid_request_error' } });
  assert.equal(requestNotReceived(408, ''), true);
  assert.equal(requestNotReceived(400, error('incomplete request body')), true);
  assert.equal(requestNotReceived(400, 'Incomplete request body'), true, 'a plain-text error is read as it is');
  assert.equal(requestNotReceived(400, JSON.stringify({ error: 'incomplete request body' })), true);
  assert.equal(requestNotReceived(400, error('max_tokens must be positive')), false);
  // The request is echoed by some gateways: only the error's own message counts.
  assert.equal(requestNotReceived(400, JSON.stringify({ error: { message: 'Bad value' }, request: 'incomplete request body' })), false);
  assert.equal(requestNotReceived(500, error('incomplete request body')), false, 'a failing server is a different rule');
});

for (const protocol of ['openai', 'anthropic', 'ollama']) {
  test(`${protocol}: HTTP rate wait outlives semantic idle and resumes once with preserved request body`, async () => {
    // The idle limit also covers the first request, which sets up the connection and can take over 100 ms on a busy machine.
    // Both times leave room for that; the wait stays the longer one, which is what this test is about.
    const times = [], waits = [];
    const provider = await server((_body, response, count) => { times.push(Date.now()); if (count === 1) throttled(response, '1.5'); else success(response, protocol); });
    const result = await streamTurn(history, config(provider.url, protocol), { ...callbacks, semanticIdleMs: 1000, onRetryWait: value => waits.push(value) });
    assert.equal(result.content, 'Recovered'); assert.equal(provider.requests.length, 2);
    assert.deepEqual(provider.requests[0], provider.requests[1]);
    assert.ok(times[1] - times[0] >= 1500); assert.equal(waits[0].delayMs, 1500); assert.equal(waits[0].source, 'retry-after'); assert.equal(waits[1], null);
  });

  test(`${protocol}: Stop during rate wait preserves its reason and does not dispatch a retry`, async () => {
    const provider = await server((_body, response) => throttled(response));
    const controller = new AbortController(), reason = new DOMException('Stopped by user during provider cooldown.', 'AbortError');
    let waits = 0;
    await assert.rejects(streamTurn(history, config(provider.url, protocol), { ...callbacks, signal: controller.signal,
      onRetryWait: value => { if (value) { waits++; assert.equal(value.delayMs, 60000); assert.equal(value.source, 'rate-window'); setTimeout(() => controller.abort(reason), 20); } } }), error => error === reason);
    await delay(30); assert.equal(provider.requests.length, 1); assert.equal(waits, 1);
  });

  // Live run 2026-11-12: one such answer from a model server ended a task's first run as failed after 29 minutes.
  test(`${protocol}: a request the server did not receive whole is sent once more, and only once`, async () => {
    const refuse = message => (_body, response) => { response.writeHead(400, { 'content-type': 'application/json' }); response.end(JSON.stringify({ error: { message, type: 'invalid_request_error' } })); };
    const incomplete = refuse('incomplete request body'), waits = [];
    const provider = await server((body, response, count) => (count === 1 ? incomplete(body, response) : success(response, protocol)));
    const result = await streamTurn(history, config(provider.url, protocol), { ...callbacks, onRetryWait: value => { if (value) waits.push(value); } });
    assert.equal(result.content, 'Recovered'); assert.equal(provider.requests.length, 2);
    assert.deepEqual(provider.requests[0], provider.requests[1], 'the same request, not a changed one');
    assert.deepEqual(waits.map(value => [value.status, value.retry, value.delayMs]), [[400, 1, 300]]);
    // A second such answer is the server's to explain: the error reaches the run.
    const broken = await server(incomplete);
    await assert.rejects(streamTurn(history, config(broken.url, protocol), callbacks), /400.*incomplete request body/);
    assert.equal(broken.requests.length, 2);
    // Any other 400 is about the request itself and is not sent again.
    const refused = await server(refuse('The prompt contains a blocked word.'));
    await assert.rejects(streamTurn(history, config(refused.url, protocol), callbacks), /400.*blocked word/);
    assert.equal(refused.requests.length, 1);
  });

  test(`${protocol}: explicit hard quota preserves the provider error without retry`, async () => {
    const provider = await server((_body, response) => throttled(response, '0', { error: { code: 'insufficient_quota', message: 'Account quota exhausted.' } }));
    await assert.rejects(streamTurn(history, config(provider.url, protocol), callbacks), /429.*insufficient_quota/);
    assert.equal(provider.requests.length, 1);
  });
}

test('actual HTTP Retry-After above ten seconds is not shortened and the idle watchdog stays paused only while waiting', { timeout: 20000 }, async () => {
  const times = [];
  const provider = await server((_body, response, count) => { times.push(Date.now()); if (count === 1) throttled(response, '11'); else reply(response, { content: 'Recovered' }); });
  const result = await streamTurn(history, config(provider.url), { ...callbacks, semanticIdleMs: 500 });
  assert.equal(result.content, 'Recovered'); assert.equal(times.length, 2); assert.ok(times[1] - times[0] >= 11000);
  const stuck = await server((_body, response, count) => { if (count === 1) throttled(response, '0.2'); else response.flushHeaders(); });
  await assert.rejects(streamTurn(history, config(stuck.url), { ...callbacks, semanticIdleMs: 100 }), error => error instanceof InterruptedModelStreamError && error.causeKind === 'idle');
  assert.equal(stuck.requests.length, 2, 'The watchdog is armed again after the cooldown.');
});

test('caller deadline and huge valid server delay remain cancellable without overflowing into an immediate retry', async () => {
  for (const advertised of ['1', '2147484']) {
    const provider = await server((_body, response) => throttled(response, advertised));
    const signal = AbortSignal.timeout(100);
    await assert.rejects(streamTurn(history, config(provider.url), { ...callbacks, signal }), error => error === signal.reason && error.name === 'TimeoutError');
    assert.equal(provider.requests.length, 1);
  }
  const overflow = await server((_body, response) => throttled(response, '9'.repeat(400)));
  await assert.rejects(streamTurn(history, config(overflow.url), callbacks), /429.*throttling_error/);
  assert.equal(overflow.requests.length, 1, 'An unrepresentable minimum wait must fail, not retry early.');
});

test('zero-delay server advice is honored and transient rejection remains bounded to two retries', async () => {
  const provider = await server((_body, response) => throttled(response, '0'));
  const waits = [];
  await assert.rejects(streamTurn(history, config(provider.url), { ...callbacks, onRetryWait: value => { if (value) waits.push(value); } }), /429.*TPM rate limit exceeded/);
  assert.equal(provider.requests.length, 3); assert.deepEqual(waits.map(value => [value.retry, value.delayMs]), [[1, 0], [2, 0]]);
});

async function owned(handler, cap = 8) {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  const provider = await server(handler);
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_TASK_MAX_ROUNDS: String(cap), LLM_MAX_TOKENS: '4096', SPARK_MCP_SERVERS: '' });
  const entry = beginRun(createConversation('Rate retry accounting', 'spark').id, temp.path, 'test', 'fixture', 30);
  cleanup.push(() => { if (getRun(entry.run.id)?.status === 'running') { stopRun(entry.run.id); finishRun(entry.run.id, 'stopped'); } entry.dispose(); });
  return { temp, provider, entry, cfg: { ...config(provider.url), endpoint: resolveEndpoint('test') } };
}

test('HTTP rate retries charge the existing shared request budget; exhaustion blocks redispatch', async () => {
  const { provider, entry, cfg } = await owned((_body, response) => throttled(response, '0'), 1);
  await assert.rejects(withTaskUsageContext(entry.run.id, () => streamTurn(history, cfg, callbacks)), /shared limit of 1/);
  assert.equal(provider.requests.length, 1); assert.equal(taskContext(entry.run.id).roundsUsed, 1);
  const rows = db().prepare('SELECT error,quality FROM task_usage').all();
  assert.equal(rows.length, 1); assert.equal(rows[0].error, 'HTTP 429'); assert.equal(rows[0].quality, 'unknown');
});

test('the production agent loop exposes rate waiting and executes a returned file action exactly once', async () => {
  const { temp, provider, entry } = await owned((_body, response, count) => {
    if (count === 1) throttled(response, '0.1');
    else if (count === 2) reply(response, { calls: [{ name: 'write_file', args: { path: 'one.txt', content: 'Written once.' } }] });
    else reply(response, { content: 'Created the requested text file.' });
  });
  addMessage(entry.run.conversation_id, 'user', 'Create one.txt with the text Written once.', { runId: entry.run.id });
  const events = [];
  const outcome = await runChat(entry.run.conversation_id, event => events.push(event), { endpoint: 'test', model: 'fixture', workspace: temp.path, runId: entry.run.id, signal: entry.controller.signal });
  assert.equal(outcome.status, 'completed'); assert.equal(readFileSync(join(temp.path, 'one.txt'), 'utf8'), 'Written once.');
  assert.equal(provider.requests.length, 3); assert.equal(taskContext(entry.run.id).roundsUsed, 3);
  assert.equal(listMessages(entry.run.conversation_id).filter(row => row.role === 'tool' && row.name === 'write_file').length, 1);
  const waiting = events.filter(event => event.type === 'stage' && event.id.startsWith('provider_wait_'));
  assert.deepEqual(waiting.map(event => event.state), ['active', 'done']); assert.match(waiting[0].detail, /HTTP 429/);
});

test('ordinary Stop cancels the production loop during cooldown and closes the waiting stage', async () => {
  const { provider, entry } = await owned((_body, response) => throttled(response));
  addMessage(entry.run.conversation_id, 'user', 'Create a text file.', { runId: entry.run.id });
  const events = [];
  const outcome = await executeRun(entry, event => {
    events.push(event);
    if (event.type === 'stage' && event.id.startsWith('provider_wait_') && event.state === 'active') setTimeout(() => stopRun(entry.run.id), 20);
  });
  assert.equal(outcome.run.status, 'stopped'); assert.equal(provider.requests.length, 1); assert.equal(taskContext(entry.run.id).roundsUsed, 1);
  assert.equal(listMessages(entry.run.conversation_id).filter(row => row.role === 'tool').length, 0);
  assert.deepEqual(events.filter(event => event.type === 'stage' && event.id.startsWith('provider_wait_')).map(event => event.state), ['active', 'stopped']);
});

test('an unowned chat without a caller signal can finish its cooldown without masking the provider response', async () => {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  const provider = await server((_body, response, count) => { if (count === 1) throttled(response, '0'); else reply(response, { content: 'Ready.' }); });
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent') });
  const conversation = createConversation('Unowned cooldown', 'spark');
  addMessage(conversation.id, 'user', 'Say ready.');
  const events = [];
  const outcome = await runChat(conversation.id, event => events.push(event), { endpoint: 'test', model: 'fixture', workspace: temp.path });
  assert.equal(outcome.status, 'completed'); assert.equal(provider.requests.length, 2);
  assert.deepEqual(events.filter(event => event.type === 'stage' && event.id.startsWith('provider_wait_')).map(event => event.state), ['active', 'done']);
});

test('an already accepted partial stream is never replayed by HTTP rate retry logic', async () => {
  const provider = await server((_body, response) => { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.end('data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n'); });
  await assert.rejects(streamTurn(history, config(provider.url), callbacks), error => error instanceof InterruptedModelStreamError);
  assert.equal(provider.requests.length, 1);
});
