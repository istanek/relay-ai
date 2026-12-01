import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ModelNotOfferedError, modelNotOffered } from '../lib/models/modelEndpointError.ts';
import { assertLocalModelOffered, assertModelOffered, clearModelListings, listedAsleep, connectionModels, connectionsOffering, isListedSleeping, listedContext, missingModels, modelOffered, parseListedModels } from '../lib/models/modelAvailability.ts';
import { effectiveContext } from '../lib/client/effectiveContext.ts';
import { firstByteMs } from '../lib/models/modelStreamWatchdog.ts';
import { streamTurn } from '../lib/models/provider.ts';
import { failureNotice } from '../lib/review/reviewPresentation.ts';
import { closeDb } from '../lib/storage/db.ts';

// NVIDIA PAIR gives each engine a port of its own, and each port lists only its engine's models. Real answers of 2026-12-01.
const TENSORFOLD = { data: [{ id: 'GLM-5.3-Flash-EXL3', context_length: 1048576, max_model_len: 1048576, reasoning: { default_enabled: true, supported_efforts: ['max', 'high', 'low'] } }] };
const LLAMA = { data: [
  { id: 'bottlecapai/ThinkingCap-Qwen3.8-27B-GGUF:Q4_K_M', status: { value: 'sleeping' }, meta: { n_ctx: 185600 } },
  { id: 'nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-4GB:Q4_K_M', status: { value: 'loaded' }, meta: { n_ctx: 65536, n_ctx_train: 1048576 } }] };
const NO_NODE = '{"error":"no available node advertises the requested model"}';

const cleanup = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); clearModelListings(); closeDb(); });
const original = { ...process.env };
afterEach(() => { for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original); });

/** A router that lists `models` (or fails with `listStatus`) and answers every chat request with `chat`. */
async function router({ models, listStatus = 200, chat, props = false }) {
  const seen = { list: 0, chat: 0, props: 0 };
  const server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/v1/models') {
      seen.list++;
      if (listStatus !== 200) { response.writeHead(listStatus); response.end('nope'); return; }
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(models)); return;
    }
    // Only a llama.cpp server itself answers /props; a router in front of engines does not.
    if (request.method === 'GET' && request.url === '/props') { seen.props++; response.writeHead(props ? 200 : 404); response.end(props ? '{"model_alias":"loaded"}' : 'Not found'); return; }
    request.resume();
    request.on('end', () => { seen.chat++; chat(response); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return { seen, baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
}
const connection = (baseUrl, extra = {}) => ({ id: 'pair', label: 'NV PAIR', baseUrl, type: 'openai', apiKey: 'not-needed', ...extra });
const streamed = response => {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }) + '\n\n');
  response.end('data: [DONE]\n\n');
};
const turn = (endpoint, model) => ({ endpoint, model, maxTokens: 64, temperature: 0, enableThinking: false });
const callbacks = { onDelta() {}, onThinking() {}, useTools: false };

test('a router that has no node for the model, and a model not found, are settings; any other 502 or 503 is an outage', () => {
  assert.equal(modelNotOffered(502, NO_NODE), true);
  assert.equal(modelNotOffered(404, '{"error":"model \'glm\' not found"}'), true);
  assert.equal(modelNotOffered(404, '{"error":{"code":"model_not_found","message":"The model does not exist"}}'), true);
  assert.equal(modelNotOffered(400, '{"error":{"message":"The model `x` does not exist"}}'), true);
  for (const [status, body] of [[502, 'Bad Gateway'], [503, '{"error":"overloaded"}'], [504, ''], [429, '{"error":"slow down"}'], [500, 'no available node advertises the requested model']]) {
    assert.equal(modelNotOffered(status, body), false, `${status} ${body}`);
  }
});

test('a model the connection does not offer is refused at once, with the connection and what it offers', async () => {
  const pair = await router({ models: LLAMA, chat: response => streamed(response) });
  const endpoint = connection(pair.baseUrl);
  await assert.rejects(assertModelOffered(endpoint, 'GLM-5.3-Flash-EXL3'), error => {
    assert.ok(error instanceof ModelNotOfferedError);
    assert.deepEqual(error.available, LLAMA.data.map(item => item.id));
    assert.match(error.message, new RegExp(`Model "GLM-5.3-Flash-EXL3" is not offered by the connection "NV PAIR" \\(${pair.baseUrl.replaceAll('.', '\\.')}\\)\\. Available: bottlecapai/ThinkingCap`));
    return true;
  });
  await assertModelOffered(endpoint, 'nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-4GB:Q4_K_M');
  assert.equal(pair.seen.list, 1, 'the list is kept for 30 seconds');
  assert.equal(pair.seen.chat, 0);
});

test('the connection\'s own Model ID, an unreadable list and an Anthropic connection are not judged', async () => {
  const pair = await router({ models: LLAMA, chat: () => {} });
  assert.deepEqual(await modelOffered(connection(pair.baseUrl, { model: 'GLM-5.3-Flash-EXL3' }), 'GLM-5.3-Flash-EXL3'), { offered: true, available: [] });
  const broken = await router({ models: {}, listStatus: 500, chat: () => {} });
  assert.equal((await modelOffered(connection(broken.baseUrl), 'GLM-5.3-Flash-EXL3')).offered, true);
  const empty = await router({ models: { data: [] }, chat: () => {} });
  assert.equal((await modelOffered(connection(empty.baseUrl), 'GLM-5.3-Flash-EXL3')).offered, true, 'an empty list says nothing');
  assert.equal((await modelOffered(connection('http://127.0.0.1:9/v1'), 'GLM-5.3-Flash-EXL3')).offered, true, 'unreachable: the request goes out as before');
  assert.equal((await modelOffered(connection(pair.baseUrl, { type: 'anthropic' }), 'claude')).offered, true);
  assert.equal(await connectionModels(connection(pair.baseUrl, { type: 'anthropic' })), null);
});

test('a llama.cpp server with one model serves any model ID; a router with one model does not', async () => {
  // Local · llama.cpp: the model menu's name need not be the name the server was started with.
  const single = await router({ models: { data: [{ id: 'qwen-thinking' }] }, props: true, chat: () => {} });
  assert.equal((await modelOffered(connection(single.baseUrl), 'digest-model')).offered, true);
  // NVIDIA PAIR's TensorFold port lists its one model and rejects any other.
  const tensorfold = await router({ models: TENSORFOLD, chat: () => {} });
  assert.deepEqual(await modelOffered(connection(tensorfold.baseUrl), 'digest-model'), { offered: false, available: ['GLM-5.3-Flash-EXL3'] });
  // A server with several models is a router whatever else it answers.
  const several = await router({ models: LLAMA, props: true, chat: () => {} });
  assert.equal((await modelOffered(connection(several.baseUrl), 'digest-model')).offered, false);
});

test('before a run only a server on this machine or network is asked; a hosted gateway is not refused beforehand', async () => {
  const pair = await router({ models: LLAMA, chat: () => {} });
  await assert.rejects(assertLocalModelOffered(connection(pair.baseUrl), 'GLM-5.3-Flash-EXL3'), ModelNotOfferedError);
  // No request is made: the gateway's own rejection is read when it comes.
  await assertLocalModelOffered(connection('https://gateway.example.com/v1'), 'vendor/model:nitro');
});

test('callers that ask at the same time share one request, and a single-model server is asked for /props once', async () => {
  const pair = await router({ models: LLAMA, chat: () => {} });
  const endpoint = connection(pair.baseUrl);
  const answers = await Promise.all([connectionModels(endpoint), modelOffered(endpoint, 'GLM-5.3-Flash-EXL3'), connectionModels(endpoint)]);
  assert.equal(pair.seen.list, 1); assert.equal(answers[0].length, 2); assert.equal(answers[1].offered, false);
  // A caller that stops does not take the list away from the others.
  clearModelListings();
  const stopped = new AbortController(), stopping = connectionModels(endpoint, stopped.signal), waiting = connectionModels(endpoint);
  stopped.abort(new Error('stopped'));
  await assert.rejects(stopping, /stopped/); assert.equal((await waiting).length, 2);
  const single = await router({ models: { data: [{ id: 'qwen-thinking' }] }, props: true, chat: () => {} });
  for (const model of ['digest-model', 'review-model', 'digest-model']) assert.equal((await modelOffered(connection(single.baseUrl), model)).offered, true);
  assert.equal(single.seen.props, 1); assert.equal(single.seen.list, 1);
});

test('only a server on this machine or network is asked whether the model sleeps; a manual Model ID is looked up too', async () => {
  const pair = await router({ models: LLAMA, chat: () => {} });
  const sleeping = 'bottlecapai/ThinkingCap-Qwen3.8-27B-GGUF:Q4_K_M', awake = 'nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-4GB:Q4_K_M';
  assert.equal(await listedAsleep(connection(pair.baseUrl), sleeping), true);
  assert.equal(await listedAsleep(connection(pair.baseUrl, { model: sleeping }), sleeping), true);
  assert.equal(await listedAsleep(connection(pair.baseUrl), awake), false);
  assert.equal(await listedAsleep(connection(pair.baseUrl), 'not-listed'), false);
  assert.equal(await listedAsleep(connection('https://gateway.example.com/v1'), sleeping), false, 'no request is made to a hosted service');
  assert.equal(await listedAsleep(connection(pair.baseUrl, { type: 'anthropic' }), sleeping), false);
});

test('Ollama lists a model with its tag; the bare name is offered', async () => {
  const ollama = await router({ models: { data: [{ id: 'qwen3:latest' }, { id: 'gemma3:27b' }] }, chat: () => {} });
  const endpoint = connection(ollama.baseUrl, { type: 'ollama' });
  assert.equal((await modelOffered(endpoint, 'qwen3')).offered, true);
  assert.equal((await modelOffered(endpoint, 'gemma3')).offered, false);
});

test('Continue proposes the other connections that offer the model', async () => {
  const llama = await router({ models: LLAMA, chat: () => {} }), tensorfold = await router({ models: TENSORFOLD, chat: () => {} });
  const direct = await router({ models: TENSORFOLD, chat: () => {} }), down = await router({ models: {}, listStatus: 503, chat: () => {} });
  const endpoints = [connection(llama.baseUrl), connection(tensorfold.baseUrl, { id: 'tf', label: 'NV PAIR TensorFold' }),
    connection(direct.baseUrl, { id: 'spark', label: 'Spark 2X' }), connection(down.baseUrl, { id: 'down', label: 'Down' })];
  assert.deepEqual((await connectionsOffering(endpoints, 'GLM-5.3-Flash-EXL3', 'pair')).map(item => item.id), ['tf', 'spark']);
});

test('PAIR\'s lists give the loaded window and the sleeping flag; llama.cpp\'s loaded window wins over its trained one', () => {
  const [glm] = parseListedModels(TENSORFOLD), [thinking, nemotron] = parseListedModels(LLAMA);
  assert.deepEqual(glm, { id: 'GLM-5.3-Flash-EXL3', context: 1048576 });
  assert.deepEqual(thinking, { id: 'bottlecapai/ThinkingCap-Qwen3.8-27B-GGUF:Q4_K_M', context: 185600, sleeping: true });
  assert.deepEqual(nemotron, { id: 'nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-4GB:Q4_K_M', context: 65536 });
  assert.equal(listedContext({ max_model_len: 32768 }), 32768);
  assert.equal(listedContext({ meta: { n_ctx_train: 262144 } }), 262144, 'only when no loaded window is reported');
  assert.equal(listedContext({ id: 'x' }), undefined);
  assert.equal(isListedSleeping(LLAMA.data[0]), true); assert.equal(isListedSleeping(LLAMA.data[1]), false); assert.equal(isListedSleeping({ status: 'sleeping' }), true);
  assert.deepEqual(parseListedModels({ data: [{ id: '' }, {}, null, 7] }), []);
});

test('a run\'s window is the least of the Agent setting, the server cap and the model\'s own', () => {
  assert.equal(effectiveContext(1_000_000, null, 185_600), 185_600);
  assert.equal(effectiveContext(1_000_000, 65_536, 185_600), 65_536);
  assert.equal(effectiveContext(32_768, null, 1_048_576), 32_768);
  assert.equal(effectiveContext(262_144, undefined, undefined), 262_144);
  assert.equal(effectiveContext(undefined, null, undefined), 0);
});

test('after a change of address the models that the new list lacks are named; the connection\'s own Model ID never is', () => {
  const listed = LLAMA.data.map(item => item.id);
  assert.deepEqual(missingModels(listed, [{ name: 'the default model', model: 'GLM-5.3-Flash-EXL3' }, { name: 'bot Coder', model: listed[0] }, { name: 'bot None', model: '' }]), [{ name: 'the default model', model: 'GLM-5.3-Flash-EXL3' }]);
  assert.deepEqual(missingModels(listed, [{ name: 'the default model', model: 'GLM-5.3-Flash-EXL3' }], 'GLM-5.3-Flash-EXL3'), []);
  assert.deepEqual(missingModels([], [{ name: 'x', model: 'y' }]), [], 'no list, no warning');
});

test('a 502 that says no node advertises the model is not retried and names what the connection offers', async () => {
  const pair = await router({ models: LLAMA, chat: response => { response.writeHead(502, { 'content-type': 'application/json' }); response.end(NO_NODE); } });
  const endpoint = connection(pair.baseUrl, { model: 'something-else' });
  await assert.rejects(streamTurn([{ role: 'user', content: 'hi' }], turn(endpoint, 'GLM-5.3-Flash-EXL3'), callbacks), error => {
    assert.ok(error instanceof ModelNotOfferedError);
    assert.match(error.message, /Model "GLM-5\.3-Flash-EXL3" is not offered by the connection "NV PAIR".*Available: bottlecapai\/ThinkingCap/);
    return true;
  });
  assert.equal(pair.seen.chat, 1, 'one request, no retry');
});

test('any other 502 is still an outage and is retried', async () => {
  let count = 0;
  const pair = await router({ models: LLAMA, chat: response => { count++; if (count === 1) { response.writeHead(502); response.end('Bad Gateway'); } else streamed(response); } });
  const result = await streamTurn([{ role: 'user', content: 'hi' }], turn(connection(pair.baseUrl), 'nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-4GB:Q4_K_M'), callbacks);
  assert.equal(result.content, 'ok'); assert.equal(count, 2);
});

test('a sleeping model is reported as loading while its first byte is awaited, and that is not a retry', async () => {
  const events = [];
  const pair = await router({ models: LLAMA, chat: response => setTimeout(() => streamed(response), 120) });
  const result = await streamTurn([{ role: 'user', content: 'hi' }], turn(connection(pair.baseUrl), 'bottlecapai/ThinkingCap-Qwen3.8-27B-GGUF:Q4_K_M'),
    { ...callbacks, onModelLoading: loading => events.push(['loading', loading]), onRetryWait: retry => events.push(['retry', retry]) });
  assert.equal(result.content, 'ok');
  assert.deepEqual(events, [['loading', true], ['loading', false]]);
  // The same model within half a minute is awake: nothing is reported again.
  const again = [];
  await streamTurn([{ role: 'user', content: 'hi' }], turn(connection(pair.baseUrl), 'bottlecapai/ThinkingCap-Qwen3.8-27B-GGUF:Q4_K_M'), { ...callbacks, onModelLoading: loading => again.push(loading) });
  assert.deepEqual(again, []);
});

test('the wait for a first byte is 180 seconds unless LLM_FIRST_BYTE_SECONDS says otherwise, and never under 30', () => {
  assert.equal(firstByteMs({}), 180_000);
  assert.equal(firstByteMs({ LLM_FIRST_BYTE_SECONDS: '240' }), 240_000);
  assert.equal(firstByteMs({ LLM_FIRST_BYTE_SECONDS: '5' }), 30_000);
  assert.equal(firstByteMs({ LLM_FIRST_BYTE_SECONDS: 'soon' }), 180_000);
});

test('the run banner offers Continue with another model, for the thrown error and for the raw 502', () => {
  const thrown = failureNotice('Model "GLM-5.3-Flash-EXL3" is not offered by the connection "NV PAIR" (http://localhost:8080/v1). Available: a, b.');
  assert.equal(thrown.title, 'Model not offered'); assert.equal(thrown.canContinue, true);
  assert.match(thrown.message, /“NV PAIR” does not offer “GLM-5\.3-Flash-EXL3”, so nothing was sent/);
  const raw = failureNotice(`Model endpoint "NV PAIR" returned 502. ${NO_NODE}`);
  assert.equal(raw.title, 'Model not offered'); assert.equal(raw.canContinue, true);
  assert.equal(failureNotice('Model endpoint "NV PAIR" returned 502. Bad Gateway').title, 'Model server error');
});
