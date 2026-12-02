import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inferenceAdmissionSnapshot } from '../lib/models/inferenceAdmission.ts';
import { isListedSleeping, listedAsleep } from '../lib/models/modelAvailability.ts';
import { clearModelContextCache } from '../lib/models/modelContext.ts';
import { resolveEndpoint, streamTurn } from '../lib/models/provider.ts';
import { noteServerProps } from '../lib/models/serverRole.ts';
import { closeDb } from '../lib/storage/db.ts';
import { routingAllowance, TASK_ROUTING_TIMEOUT_MS } from '../lib/team/currentModelRouting.ts';
import { automaticTaskRoute } from '../lib/team/taskRouting.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

// What the llama.cpp port of NVIDIA PAIR listed on 2026-12-02: one model answering, one put to sleep after five idle
// minutes, one not started since PAIR did, one starting.
const AWAKE = 'awake-model', ASLEEP = 'sleeping-model', UNLOADED = 'unloaded-model', STARTING = 'loading-model';
const LIST = { data: [
  { id: AWAKE, status: { value: 'loaded' }, meta: { n_ctx: 65536 } },
  { id: ASLEEP, status: { value: 'sleeping' }, meta: { n_ctx: 185600 } },
  { id: UNLOADED, status: { value: 'unloaded', args: ['llama-server.exe', '--port', '0', '--ctx-size', '131072'] }, meta: null },
  { id: STARTING, status: { value: 'loading' }, meta: null }] };

const cleanup = [], env = { ...process.env };
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  clearModelContextCache(); closeDb();
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
  assert.deepEqual(inferenceAdmissionSnapshot(), [], 'Every request releases its permit');
});

/** A router that lists LIST and answers every chat request: a streamed "ok", or the routing answer "stay". */
async function router() {
  const chats = [];
  const server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/v1/models') { response.writeHead(200, { 'content-type': 'application/json' }); return response.end(JSON.stringify(LIST)); }
    if (request.method === 'GET') { response.writeHead(404); return response.end('Not found'); }
    let text = '';
    request.setEncoding('utf8');
    request.on('data', chunk => { text += chunk; });
    request.on('end', () => {
      const body = JSON.parse(text);
      chats.push(body);
      if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: '{"choice":"stay","clear":true}' }, finish_reason: 'stop' }] }));
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } })}\n\n`);
      response.end('data: [DONE]\n\n');
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const temp = tempWorkspace();
  cleanup.push(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }), () => noteServerProps(baseUrl, null), () => { closeDb(); temp.cleanup(); });
  useProvider(baseUrl, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_LOG_DIR: join(temp.path, 'logs') });
  delete process.env.SPARK_LOG_LEVEL;
  const events = name => readFileSync(join(temp.path, 'logs', 'spark-chat.log'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => row.event === name);
  return { chats, events, endpoint: resolveEndpoint('test') };
}

test('a model its router has put to sleep, has not started or is starting must load before it answers', async () => {
  assert.deepEqual(LIST.data.map(isListedSleeping), [false, true, true, true]);
  for (const status of ['sleeping', 'unloaded', 'loading']) assert.equal(isListedSleeping({ status }), true, status);
  for (const entry of [{ status: 'loaded' }, { status: { value: 'failed' } }, {}, null]) assert.equal(isListedSleeping(entry), false);
  const { endpoint } = await router();
  assert.deepEqual(await Promise.all([AWAKE, ASLEEP, UNLOADED, STARTING, 'not-listed'].map(model => listedAsleep(endpoint, model))), [false, true, true, true, false]);
  // The task says "Loading the model…" for one that was never started, as for one that sleeps; neither is a retry.
  const events = [];
  const callbacks = { onDelta() {}, onThinking() {}, useTools: false, onModelLoading: loading => events.push(loading), onRetryWait: retry => events.push(['retry', retry]) };
  assert.equal((await streamTurn([{ role: 'user', content: 'hi' }], { endpoint, model: UNLOADED, maxTokens: 64, temperature: 0, enableThinking: false }, callbacks)).content, 'ok');
  assert.deepEqual(events, [true, false]);
});

test('task routing gives a model that must load the first-byte allowance, and any other model its 25 seconds', async () => {
  await router();
  const ask = model => routingAllowance({ botId: 'spark', message: 'Build a clock.', endpoint: 'test', model });
  assert.equal(TASK_ROUTING_TIMEOUT_MS, 25000);
  assert.deepEqual(await Promise.all([AWAKE, 'not-listed'].map(ask)), [25000, 25000]);
  assert.deepEqual(await Promise.all([ASLEEP, UNLOADED, STARTING].map(ask)), [180000, 180000, 180000], 'LLM_FIRST_BYTE_SECONDS, 180 by default');
  process.env.LLM_FIRST_BYTE_SECONDS = '90';
  assert.equal(await ask(ASLEEP), 90000);
  process.env.LLM_FIRST_BYTE_SECONDS = '10';
  assert.equal(await ask(ASLEEP), 30000, 'never less than the first-byte minimum, nor than the 25 seconds');
  // A bot that no longer exists, like any failure to tell, keeps the 25 seconds; routing then says what is wrong.
  assert.equal(await routingAllowance({ botId: 'no-such-bot', message: 'x', endpoint: 'test', model: ASLEEP }), 25000);
});

test('the routing decision is made with that allowance, and a hosted model is not asked whether it sleeps', async () => {
  const { chats, events } = await router();
  const asleep = await automaticTaskRoute({ botId: 'spark', message: 'What is the capital of France?', endpoint: 'test', model: ASLEEP });
  assert.deepEqual([asleep.coding, asleep.suggestion], [null, null]);
  assert.equal(chats.length, 1, 'the sleeping model was asked, not skipped');
  assert.deepEqual(events('routing.task_started').map(row => row.timeoutMs), [180000]);
  assert.deepEqual(events('routing.task_decision').map(row => [row.timeoutMs, row.source, row.choice, row.decision]), [[180000, 'current_model', 'stay', 'stay']]);
  await automaticTaskRoute({ botId: 'spark', message: 'What is the capital of Spain?', endpoint: 'test', model: AWAKE });
  assert.deepEqual(events('routing.task_decision').map(row => row.timeoutMs), [180000, 25000]);
  // A hosted connection: no list is read to find out, and the allowance is the 25 seconds.
  process.env.LLM_TEST_URL = 'https://gateway.example.com/v1';
  assert.equal(await routingAllowance({ botId: 'spark', message: 'x', endpoint: 'test', model: ASLEEP }), 25000);
});
