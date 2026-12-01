import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { acquireInference, inferenceAdmissionSnapshot, inferencePolicy } from '../lib/models/inferenceAdmission.ts';
import { isModelRouter, noteServerProps } from '../lib/models/serverRole.ts';
import { clearModelContextCache, modelContext } from '../lib/models/modelContext.ts';
import { streamTurn } from '../lib/models/provider.ts';
import { closeDb } from '../lib/storage/db.ts';

// The llama.cpp port of NVIDIA PAIR as it answered on 2026-12-01: one port, a model on this machine and one on another.
const CAP = 'bottlecapai/ThinkingCap-Qwen3.8-27B-GGUF:Q4_K_M', NEMOTRON = 'nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-4GB:Q4_K_M';
const LIST = { data: [
  { id: CAP, status: { value: 'sleeping' }, meta: { n_ctx: 185600, n_ctx_train: 262144 } },
  { id: NEMOTRON, status: { value: 'loaded' }, meta: { n_ctx: 65536, n_ctx_train: 65536 } }] };
const ROUTER_PROPS = { role: 'router', max_instances: 4, models_autoload: true, model_alias: 'llama-server', model_path: 'none',
  default_generation_settings: { params: null, n_ctx: 0 }, build_info: 'b11146-7fe450e19' };

const cleanup = [], env = { ...process.env };
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  clearModelContextCache(); closeDb();
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
  assert.deepEqual(inferenceAdmissionSnapshot(), [], 'Every request releases its permit');
});

/** `props`: what /props?model=<ID> answers for a model, by ID; any other model gets the router's "not found". `chat(body, response, count)` answers a chat request. */
async function router({ props = {}, list = LIST, routerProps = ROUTER_PROPS, chat = () => {} } = {}) {
  const seen = { props: [], templates: 0, chats: [] };
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://router');
    const json = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (request.method === 'GET' && url.pathname === '/v1/models') return json(200, list);
    if (request.method === 'GET' && url.pathname === '/props') {
      const model = url.searchParams.get('model');
      seen.props.push(model);
      if (model === null) return json(200, routerProps);
      return props[model] ? json(200, props[model]) : json(400, { error: { code: 400, message: `model '${model}' not found`, type: 'invalid_request_error' } });
    }
    let text = '';
    request.setEncoding('utf8');
    request.on('data', chunk => { text += chunk; });
    request.on('end', () => {
      if (url.pathname === '/apply-template') { seen.templates += 1; return json(400, { error: { code: 400, message: 'model name is missing from the request' } }); }
      const body = JSON.parse(text);
      seen.chats.push(body);
      chat(body, response, seen.chats.length);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  cleanup.push(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }), () => noteServerProps(baseUrl, null));
  return { seen, baseUrl, endpoint: { id: 'pair', label: 'NVIDIA PAIR', baseUrl, type: 'openai', apiKey: 'not-needed' } };
}
const turn = (endpoint, model, facts = {}) => ({ endpoint, model, maxTokens: 64, temperature: 0, enableThinking: false, ...facts });
const callbacks = { onDelta() {}, onThinking() {}, useTools: false };
const message = [{ role: 'user', content: 'Say ok.' }];
const open = (response, content) => { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`); };
const close = response => response.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } })}\n\ndata: [DONE]\n\n`);
const until = async fn => { for (let i = 0; i < 400; i++) { if (fn()) return; await delay(5); } assert.fail('Condition timed out'); };

test('each model of a llama.cpp router has a lane of its own, and one model still answers one request at a time', async () => {
  const url = 'http://localhost:8080/v1/chat/completions';
  cleanup.push(() => noteServerProps(url, null));
  assert.equal(inferencePolicy(url, 'pair', CAP).key, inferencePolicy(url, 'pair', NEMOTRON).key, 'a server that has not said what it is keeps one lane');
  noteServerProps('http://127.0.0.1:8080/v1', ROUTER_PROPS);
  assert.equal(isModelRouter(url), true, 'every loopback name is the same server');
  const cap = inferencePolicy(url, 'pair', CAP), nemotron = inferencePolicy(url, 'pair', NEMOTRON);
  assert.notEqual(cap.key, nemotron.key);
  assert.deepEqual([cap.limit, nemotron.limit], [1, 1]);
  assert.equal(inferencePolicy('http://localhost:8090/v1/chat/completions', 'pair', CAP).key, inferencePolicy('http://localhost:8090/v1/chat/completions', 'pair', NEMOTRON).key,
    'another port is another server');
  process.env.LLM_PAIR_MAX_CONCURRENT_REQUESTS = '2';
  assert.equal(inferencePolicy(url, 'pair', CAP).limit, 2, 'a configured limit counts for each model');
  delete process.env.LLM_PAIR_MAX_CONCURRENT_REQUESTS;

  const first = await acquireInference(url, 'pair', null, CAP);
  const other = await acquireInference(url, 'pair', null, NEMOTRON);
  let admitted = false;
  const second = acquireInference(url, 'pair', null, CAP).then(release => { admitted = true; return release; });
  await delay(20);
  assert.equal(admitted, false, 'the same model waits');
  assert.deepEqual(inferenceAdmissionSnapshot().map(lane => [lane.active, lane.queued]).sort(), [[1, 0], [1, 1]]);
  other(); first();
  (await second)();

  // A single llama-server on that port again (the router was stopped): its /props names no role, and the lane is the server's.
  noteServerProps('http://localhost:8080/v1', { model_alias: CAP, chat_template: 'fixture' });
  assert.equal(inferencePolicy(url, 'pair', CAP).key, inferencePolicy(url, 'pair', NEMOTRON).key);
});

test('two chats on different models of a router answer at the same time once a run has read what the server is', async () => {
  const held = [];
  const pair = await router({ chat: (body, response) => { if (body.model === CAP) { open(response, 'cap'); held.push(response); } else { open(response, 'nemotron'); close(response); } } });
  // Before any run or the model menu has read /props, the port is one server and its requests take turns.
  const slow = streamTurn(message, turn(pair.endpoint, CAP), callbacks);
  await until(() => held.length === 1);
  const waiting = streamTurn(message, turn(pair.endpoint, NEMOTRON), callbacks);
  await delay(60);
  assert.equal(pair.seen.chats.length, 1, 'the other model waited for the slot');
  close(held.shift());
  assert.deepEqual([(await slow).content, (await waiting).content], ['cap', 'nemotron']);

  // A run's discovery reads /props; from then on each model has its lane.
  await modelContext(pair.endpoint, NEMOTRON, 100_000);
  assert.equal(isModelRouter(pair.baseUrl), true);
  const long = streamTurn(message, turn(pair.endpoint, CAP), callbacks);
  await until(() => held.length === 1);
  assert.equal((await streamTurn(message, turn(pair.endpoint, NEMOTRON), callbacks)).content, 'nemotron', 'answered while the other model was still answering');
  const next = streamTurn(message, turn(pair.endpoint, CAP), callbacks);
  await delay(60);
  assert.equal(pair.seen.chats.filter(body => body.model === CAP).length, 2, 'a second request for the busy model waits for it');
  close(held.shift());
  assert.equal((await long).content, 'cap');
  await until(() => held.length === 1);
  close(held.shift());
  assert.equal((await next).content, 'cap');
});
