import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { acquireInference, inferenceAdmissionSnapshot, inferencePolicy } from '../lib/models/inferenceAdmission.ts';
import { isModelRouter, noteServerProps } from '../lib/models/serverRole.ts';
import { clearModelContextCache, modelContext } from '../lib/models/modelContext.ts';
import { listedContext, modelOffered } from '../lib/models/modelAvailability.ts';
import { rejectionWords } from '../lib/models/modelEndpointError.ts';
import { knownTemplate } from '../lib/models/reasoning.ts';
import { streamTurn } from '../lib/models/provider.ts';
import { closeDb } from '../lib/storage/db.ts';
import { QWEN38_TEMPLATE } from './fixtures/chat-templates.mjs';
import { tempWorkspace } from './helpers.mjs';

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
      if (props[model] === 'busy') return json(503, { error: { code: 503, message: 'Loading model', type: 'unavailable_error' } });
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
  return { seen, props, baseUrl, endpoint: { id: 'pair', label: 'NVIDIA PAIR', baseUrl, type: 'openai', apiKey: 'not-needed' } };
}
// What /props?model=<ThinkingCap> answered while the model slept, of the keys discovery reads.
const CAP_PROPS = { default_generation_settings: { n_ctx: 185600 }, total_slots: 4, model_alias: CAP, modalities: { vision: true, audio: false },
  chat_template: QWEN38_TEMPLATE, build_info: 'b11146-7fe450e19', is_sleeping: true };
/** ThinkingCap's template raises on a system message that is not the first, and llama-server answers HTTP 500 with these 337 bytes' words. */
const strict = (body, response) => {
  if (body.messages.slice(1).some(item => item.role === 'system')) {
    response.writeHead(500, { 'content-type': 'application/json' });
    return response.end(JSON.stringify({ error: { code: 500, message: 'Jinja Exception: System message must be at the beginning.', type: 'server_error' } }));
  }
  open(response, 'ok'); close(response);
};
const noted = [{ role: 'system', content: 'Policy.' }, { role: 'user', content: 'Hi.' }, { role: 'system', content: 'Note: the time is 18:25.' }];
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

test('a router is asked for the model\'s own /props, so its template, window and image input are known before the first request', async () => {
  const pair = await router({ props: { [CAP]: CAP_PROPS }, chat: strict });
  const facts = await modelContext(pair.endpoint, CAP, 1_000_000);
  assert.deepEqual(pair.seen.props, [null, CAP], 'the router\'s /props, then the model\'s');
  assert.equal(facts.limit, 185600, 'the window the model is loaded with, not the agent setting');
  assert.equal(facts.systemMessagesFirst, true);
  assert.equal(facts.supportsImages, true);
  assert.deepEqual(facts.template, { switch: 'on', effort: { values: ['low', 'medium', 'xhigh'] }, thinks: true });
  assert.deepEqual(knownTemplate(pair.endpoint, CAP), facts.template, 'the model menu shows this model\'s levels');
  // The router's /apply-template loads a sleeping model before it answers, so it is not asked.
  assert.equal(pair.seen.templates, 0);
  assert.equal(facts.pastReasoning, 'run');
  // The first request already has the system messages first: no HTTP 500 after the model has loaded, and nothing sent twice.
  assert.equal((await streamTurn(noted, turn(pair.endpoint, CAP, facts), callbacks)).content, 'ok');
  assert.equal(pair.seen.chats.length, 1);
  assert.deepEqual(pair.seen.chats[0].messages.map(item => item.role), ['system', 'user']);
  assert.match(pair.seen.chats[0].messages[0].content, /Policy\.[\s\S]*Note: the time is 18:25\./);
});

test('a model the router does not answer /props for keeps what the router and the list say, and its rejection still teaches the order', async () => {
  // NVIDIA PAIR answers HTTP 400 "model not found" to /props?model= for the model on this machine, though it lists and serves it.
  const pair = await router({ props: { [CAP]: CAP_PROPS }, chat: strict });
  const facts = await modelContext(pair.endpoint, NEMOTRON, 1_000_000);
  assert.deepEqual(pair.seen.props, [null, NEMOTRON]);
  assert.equal(facts.limit, 65536, 'the window its list entry names');
  assert.deepEqual([facts.systemMessagesFirst, facts.supportsImages, facts.template, facts.pastReasoning], [false, undefined, undefined, undefined]);
  assert.equal((await streamTurn(noted, turn(pair.endpoint, NEMOTRON, facts), callbacks)).content, 'ok');
  assert.deepEqual(pair.seen.chats.map(body => body.messages.map(item => item.role)), [['system', 'user', 'system'], ['system', 'user']]);
});

test('a router that does not answer for the model this time leaves what its template was known to be', async () => {
  const pair = await router({ props: { [CAP]: CAP_PROPS } });
  await modelContext(pair.endpoint, CAP, 1_000_000);
  pair.props[CAP] = 'busy';
  const later = await modelContext(pair.endpoint, CAP, 1_000_000);
  assert.equal(later.limit, 185600, 'the list still names the window');
  assert.equal(later.template, undefined);
  assert.deepEqual(knownTemplate(pair.endpoint, CAP), { switch: 'on', effort: { values: ['low', 'medium', 'xhigh'] }, thinks: true });
  // "Not found" is an answer: the model has no template the router can name, and nothing stale is kept.
  delete pair.props[CAP];
  await modelContext(pair.endpoint, CAP, 1_000_000);
  assert.equal(knownTemplate(pair.endpoint, CAP), undefined);
});

test('a router with one model serves only that model; a llama-server with one model serves any model ID', async () => {
  const one = { data: [LIST.data[1]] };
  // Both answer /props. The router says what it is, and rejects a model it does not list.
  const pair = await router({ list: one });
  assert.deepEqual(await modelOffered(pair.endpoint, 'digest-model'), { offered: false, available: [NEMOTRON] });
  assert.equal(isModelRouter(pair.baseUrl), true, 'and its lanes are per model from here on');
  const single = await router({ list: one, routerProps: { model_alias: NEMOTRON, chat_template: 'fixture', default_generation_settings: { n_ctx: 65536 } } });
  assert.equal((await modelOffered(single.endpoint, 'digest-model')).offered, true);
  assert.equal(isModelRouter(single.baseUrl), false);
});

test('the log of a rejected request keeps the server\'s own error message, cut short, and never the body', async () => {
  assert.equal(rejectionWords('{"error":{"code":500,"message":"Jinja Exception: System message must be at the beginning.","type":"server_error"}}'),
    'Jinja Exception: System message must be at the beginning.');
  assert.equal(rejectionWords('{"error":"no available node advertises the requested model"}'), 'no available node advertises the requested model');
  assert.equal(rejectionWords('<html>\n  <body>\n    502 Bad Gateway\n  </body>\n</html>'), '<html> <body> 502 Bad Gateway </body> </html>');
  // A gateway that echoes the request after its message: only the first 200 characters are kept.
  const echoed = rejectionWords(JSON.stringify({ error: { message: `Invalid request. ${'x'.repeat(190)} Received messages: the user's whole prompt` } }));
  assert.equal(echoed.length, 200);
  assert.doesNotMatch(echoed, /whole prompt/);

  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  process.env.SPARK_LOG_DIR = join(temp.path, 'logs');
  delete process.env.SPARK_LOG_LEVEL;
  const pair = await router({ chat: strict });
  assert.equal((await streamTurn(noted, turn(pair.endpoint, NEMOTRON), callbacks)).content, 'ok');
  const rejected = readFileSync(join(temp.path, 'logs', 'spark-chat.log'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    .filter(row => row.event === 'provider.rejected');
  assert.deepEqual(rejected.map(row => [row.status, row.kind, row.said]), [[500, 'system-first', 'Jinja Exception: System message must be at the beginning.']]);
  assert.equal(JSON.stringify(rejected).includes('Policy.'), false, 'nothing of the request');
});

test('a model the router has not loaded takes its window from the launch arguments, or from what it last reported', async () => {
  // NVIDIA PAIR after a start: status "unloaded", meta null, and the arguments the model will be started with.
  const launch = (...extra) => ({ value: 'unloaded', args: ['C:\pair\llama-server.exe', '--host', '127.0.0.1', '--port', '0', '--sleep-idle-seconds', '300', ...extra] });
  assert.equal(listedContext({ id: 'm', status: launch('--ctx-size', '131072'), meta: null }), 131072);
  assert.equal(listedContext({ id: 'm', status: launch('-c', '8192') }), 8192);
  assert.equal(listedContext({ id: 'm', status: launch('--ctx-size', '131072'), meta: { n_ctx: 65536 } }), 65536, 'what the loaded model reports wins');
  assert.equal(listedContext({ id: 'm', status: launch('--ctx-size', '131072', '--parallel', '4') }), undefined, 'several slots may each get a share');
  assert.equal(listedContext({ id: 'm', status: launch('--ctx-size', '131072', '-np', '1') }), 131072);
  assert.equal(listedContext({ id: 'm', status: launch('--ctx-size', '0') }), undefined, '0 means the model\'s own');
  assert.equal(listedContext({ id: 'm', status: launch() }), undefined);
  assert.equal(listedContext({ id: 'm', status: 'unloaded' }), undefined);

  const INKLING = 'DavidAU/Inkling-2-Mini-26B:Q4_K_M';
  const list = { data: [{ id: INKLING, status: launch('--ctx-size', '131072'), meta: null }, LIST.data[0]] };
  const pair = await router({ list, props: { [CAP]: CAP_PROPS } });
  assert.equal((await modelContext(pair.endpoint, INKLING, 1_000_000)).limit, 131072, 'not the agent setting');
  assert.equal((await modelContext(pair.endpoint, CAP, 1_000_000)).limit, 185600);
  // The router then unloads the other model: no meta, no --ctx-size (its window is automatic), and /props?model= is busy.
  list.data[1] = { id: CAP, status: launch(), meta: null };
  pair.props[CAP] = 'busy';
  assert.equal((await modelContext(pair.endpoint, CAP, 1_000_000)).limit, 185600, 'the window it last reported');
  assert.equal((await modelContext(pair.endpoint, CAP, 100_000)).limit, 100_000, 'never more than was asked for');
  // Saving connections forgets it, and a model that never reported one has only the setting.
  clearModelContextCache();
  assert.equal((await modelContext(pair.endpoint, CAP, 1_000_000)).limit, 1_000_000);
});

test('the window a model runs with counts before the one its list declares, and an unstarted model is not asked for its /props', async () => {
  // NVIDIA PAIR, 2026-12-02, a model on this machine: context_length is what it was trained for, meta.n_ctx what it runs with.
  const args = ['C:\pair\llama-server.exe', '--port', '52157', '--sleep-idle-seconds', '300', '--ctx-size', '131072'];
  assert.equal(listedContext({ id: 'm', context_length: 1048576, status: { value: 'loaded', args }, meta: { n_ctx: 131072, n_ctx_train: 1048576 } }), 131072);
  assert.equal(listedContext({ id: 'm', context_length: 1048576, status: { value: 'unloaded', args }, meta: null }), 131072, 'not loaded yet: the launch argument');
  assert.equal(listedContext({ id: 'm', context_length: 32768, meta: { n_ctx: 131072 } }), 32768, 'whichever is smaller');
  // TensorFold and vLLM say only what the model takes; a llama.cpp entry without a loaded window says what it was trained for.
  assert.equal(listedContext({ id: 'm', context_length: 1048576, max_model_len: 1048576 }), 1048576);
  assert.equal(listedContext({ id: 'm', meta: { n_ctx_train: 262144 } }), 262144);

  const LOCAL = 'lmstudio-community/Inkling-2-Mini-GGUF:Q4_K_M';
  const list = { data: [{ id: LOCAL, context_length: 1048576, status: { value: 'unloaded', args }, meta: null }, LIST.data[0], LIST.data[1]] };
  const pair = await router({ list, props: { [CAP]: CAP_PROPS, [LOCAL]: CAP_PROPS } });
  // Asking the router about a model it has not started makes it load the model: two at once, on that day.
  const unstarted = await modelContext(pair.endpoint, LOCAL, 1_000_000);
  assert.deepEqual(pair.seen.props, [null], 'only the router itself was asked');
  assert.deepEqual([unstarted.limit, unstarted.systemMessagesFirst, unstarted.template], [131072, false, undefined]);
  // A model that sleeps, and one that is loaded, are asked as before: their server runs and answers without loading.
  await modelContext(pair.endpoint, CAP, 1_000_000);
  await modelContext(pair.endpoint, NEMOTRON, 1_000_000);
  assert.deepEqual(pair.seen.props, [null, null, CAP, null, NEMOTRON]);
  // What the template of a model was known to be stays while it is not started.
  list.data[1] = { id: CAP, status: { value: 'loading' }, meta: null };
  const starting = await modelContext(pair.endpoint, CAP, 1_000_000);
  assert.equal(pair.seen.props.filter(model => model === CAP).length, 1);
  assert.deepEqual([starting.limit, Boolean(knownTemplate(pair.endpoint, CAP))], [185600, true]);
});
