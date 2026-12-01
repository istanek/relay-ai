import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { ModelNotOfferedError } from '../lib/models/modelEndpointError.ts';
import { assertLocalModelOffered, clearModelListings, connectionModels, connectionUrls, connectionsOffering, listedAsleep, markModelAwake, modelOffered,
  routedEndpoint } from '../lib/models/modelAvailability.ts';
import { listModels } from '../lib/models/modelDiscovery.ts';
import { modelContext } from '../lib/models/modelContext.ts';
import { completeText, readConfig, streamTurn } from '../lib/models/provider.ts';
import { connectionConfigValues, connectionSettings, resolveConnectionDraft } from '../lib/models/connections.ts';
import { closeDb } from '../lib/storage/db.ts';

// NVIDIA PAIR gives each engine a port of its own, and each port lists and serves only its engine's models (2026-12-01).
const GLM = 'GLM-5.3-Flash-EXL3', CAP = 'bottlecapai/ThinkingCap-Qwen3.8-27B-GGUF:Q4_K_M', NEMOTRON = 'nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-4GB:Q4_K_M';
const TENSORFOLD = { data: [{ id: GLM, context_length: 1048576, max_model_len: 1048576 }] };
const LLAMA = { data: [{ id: CAP, status: { value: 'sleeping' }, meta: { n_ctx: 185600 } }, { id: NEMOTRON, status: { value: 'loaded' }, meta: { n_ctx: 65536, n_ctx_train: 1048576 } }] };

const cleanup = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); clearModelListings(); closeDb(); });
const original = { ...process.env };
afterEach(() => { for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original); });

/** One port of the router: lists `models`, and answers a chat request only for a model it lists, as PAIR does. */
async function port(models) {
  const seen = { list: 0, chat: [] };
  const server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/v1/models') { seen.list++; response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(models)); return; }
    if (request.method === 'GET') { response.writeHead(404); response.end('Not found'); return; }
    let body = '';
    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      const asked = JSON.parse(body);
      seen.chat.push(asked.model);
      if (!models.data.some(item => item.id === asked.model)) { response.writeHead(502, { 'content-type': 'application/json' }); response.end('{"error":"no available node advertises the requested model"}'); return; }
      if (asked.stream) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }) + '\n\n');
        response.end('data: [DONE]\n\n'); return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { content: 'a title' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return { seen, baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
}
const DOWN = 'http://127.0.0.1:9/v1';
const connection = (baseUrl, extraUrls, extra = {}) => ({ id: 'pair', label: 'NV PAIR', baseUrl, extraUrls, type: 'openai', apiKey: 'not-needed', ...extra });
const turn = (endpoint, model) => ({ endpoint, model, maxTokens: 64, temperature: 0, enableThinking: false });
const callbacks = { onDelta() {}, onThinking() {}, useTools: false };

test('a connection with several addresses lists the models of all of them, and skips one that does not answer', async () => {
  const llama = await port(LLAMA), tensorfold = await port(TENSORFOLD);
  const pair = connection(llama.baseUrl, [tensorfold.baseUrl, DOWN]);
  assert.deepEqual(connectionUrls(pair), [llama.baseUrl, tensorfold.baseUrl, DOWN]);
  assert.deepEqual((await connectionModels(pair)).map(item => item.id), [CAP, NEMOTRON, GLM]);
  const listed = await listModels(pair);
  assert.deepEqual(listed.models, [CAP, NEMOTRON, GLM]);
  assert.equal(listed.error, null);
  assert.equal(listed.baseUrl, llama.baseUrl);
  assert.deepEqual(listed.skipped, [DOWN], 'the connection test names the address the model menu leaves out');
  const none = await listModels(connection(DOWN, ['http://127.0.0.1:1/v1']));
  assert.deepEqual(none.models, []);
  assert.ok(none.error, 'no address answers: the first address says why');
  assert.equal(await connectionModels(connection(DOWN, ['http://127.0.0.1:1/v1'])), null);
  assert.equal((await listModels(connection(llama.baseUrl))).skipped, undefined, 'one address is listed as before');
});

test('each model is sent to the address that lists it', async () => {
  const llama = await port(LLAMA), tensorfold = await port(TENSORFOLD);
  const pair = connection(llama.baseUrl, [tensorfold.baseUrl]);
  const routed = await routedEndpoint(pair, GLM);
  assert.equal(routed.baseUrl, tensorfold.baseUrl);
  assert.deepEqual(routed.extraUrls, [llama.baseUrl], 'the copy still names the whole connection');
  assert.equal(routed.id, 'pair');
  assert.equal(await routedEndpoint(routed, GLM), routed, 'routing again changes nothing');
  assert.equal(await routedEndpoint(pair, NEMOTRON), pair, 'the first address serves it');
  assert.equal(await routedEndpoint(pair, 'not-listed'), pair, 'a model no address lists stays where the connection points');
  const single = connection(llama.baseUrl);
  assert.equal(await routedEndpoint(single, GLM), single);
  assert.equal(llama.seen.list, 1, 'one request for the list per address');

  // The run's routed copy and an auxiliary completion given the connection itself both reach the right port.
  assert.equal((await streamTurn([{ role: 'user', content: 'hi' }], turn(routed, GLM), callbacks)).content, 'ok');
  assert.equal(await completeText(pair, GLM, 'Title.', 'hi'), 'a title');
  assert.equal(await completeText(pair, NEMOTRON, 'Title.', 'hi'), 'a title');
  assert.deepEqual(tensorfold.seen.chat, [GLM, GLM]);
  assert.deepEqual(llama.seen.chat, [NEMOTRON]);
});

test('the window and the sleep of a model are read at its own address', async () => {
  const llama = await port(LLAMA), tensorfold = await port(TENSORFOLD);
  const pair = connection(tensorfold.baseUrl, [llama.baseUrl]);
  assert.equal((await modelContext(pair, NEMOTRON, 1_000_000)).limit, 65536);
  assert.equal((await modelContext(pair, GLM, 1_000_000)).limit, 1_000_000);
  assert.equal(await listedAsleep(await routedEndpoint(pair, CAP), CAP), true);
  markModelAwake(await routedEndpoint(pair, CAP), CAP);
  assert.equal(await listedAsleep(pair, CAP), false, 'the request that woke it is remembered for the connection');
});

test('a model none of the addresses lists is refused before sending, unless an address could not be read', async () => {
  const llama = await port(LLAMA), tensorfold = await port(TENSORFOLD);
  const pair = connection(llama.baseUrl, [tensorfold.baseUrl]);
  assert.equal((await modelOffered(pair, GLM)).offered, true);
  await assert.rejects(assertLocalModelOffered(pair, 'qwen-elsewhere'), error => {
    assert.ok(error instanceof ModelNotOfferedError);
    assert.deepEqual(error.available, [CAP, NEMOTRON, GLM]);
    assert.ok(error.message.includes(`"NV PAIR" (${llama.baseUrl}, ${tensorfold.baseUrl})`), error.message);
    return true;
  });
  // The model may be the one of the port that is down: not judged, and the server's own answer is read instead.
  assert.deepEqual(await modelOffered(connection(llama.baseUrl, [DOWN]), GLM), { offered: true, available: [] });
  const sent = await streamTurn([{ role: 'user', content: 'hi' }], turn(connection(llama.baseUrl, [DOWN]), GLM), callbacks).catch(error => error);
  assert.ok(sent instanceof ModelNotOfferedError, 'the 502 of the address it went to is still a setting, not an outage');
  assert.equal(llama.seen.chat.length, 1, 'and it is not retried');
  // Continue proposes a connection by what all of its addresses list.
  const other = { ...connection(DOWN, [tensorfold.baseUrl]), id: 'other', label: 'Other' };
  assert.deepEqual((await connectionsOffering([pair, other, connection(llama.baseUrl)], GLM, 'none')).map(item => item.id), ['pair', 'other']);
});

test('the further addresses are saved with the connection and read back', () => {
  Object.assign(process.env, { LLM_ENDPOINTS: 'pair', LLM_PAIR_URL: 'http://127.0.0.1:8080/v1', LLM_PAIR_LABEL: 'NV PAIR', LLM_PAIR_TYPE: 'openai', LLM_MODEL: GLM });
  const draft = { id: 'pair', label: 'NV PAIR', baseUrl: 'http://127.0.0.1:8080/v1', type: 'openai', model: '', contextTokens: null,
    extraUrls: ['http://127.0.0.1:8090/v1/', '', ' http://127.0.0.1:8080/v1 ', 'http://127.0.0.1:8090/v1'] };
  assert.deepEqual(resolveConnectionDraft(draft).extraUrls, ['http://127.0.0.1:8090/v1'], 'blank, repeated and the Base URL itself are dropped');
  const values = connectionConfigValues({ endpoints: [draft], defaultModel: GLM, searchProvider: 'duckduckgo' });
  assert.equal(values.LLM_PAIR_EXTRA_URLS, 'http://127.0.0.1:8090/v1');
  Object.assign(process.env, values);
  assert.deepEqual(readConfig().endpoints[0].extraUrls, ['http://127.0.0.1:8090/v1']);
  assert.deepEqual(connectionSettings().endpoints[0].extraUrls, ['http://127.0.0.1:8090/v1']);
  // Without the field nothing changes for a connection with one address.
  const plain = connectionConfigValues({ endpoints: [{ ...draft, extraUrls: undefined }], defaultModel: GLM, searchProvider: 'duckduckgo' });
  assert.equal(plain.LLM_PAIR_EXTRA_URLS, '');
  Object.assign(process.env, plain);
  assert.equal('extraUrls' in readConfig().endpoints[0], false);
  // Removing the connection clears them.
  Object.assign(process.env, values);
  const removed = connectionConfigValues({ endpoints: [{ ...draft, id: 'other', extraUrls: [] }], defaultModel: GLM, searchProvider: 'duckduckgo' });
  assert.equal(removed.LLM_PAIR_EXTRA_URLS, '');

  assert.throws(() => resolveConnectionDraft({ ...draft, extraUrls: ['ftp://127.0.0.1/v1'] }), /HTTP\(S\) server URL/);
  assert.throws(() => resolveConnectionDraft({ ...draft, extraUrls: ['http://127.0.0.1:8090/v1 x'] }), /cannot contain spaces/);
  assert.throws(() => resolveConnectionDraft({ ...draft, extraUrls: 'http://127.0.0.1:8090/v1' }), /must be a list/);
  assert.throws(() => resolveConnectionDraft({ ...draft, extraUrls: [1, 2, 3, 4, 5].map(n => `http://127.0.0.1:900${n}/v1`) }), /up to 4 further/);
  assert.throws(() => resolveConnectionDraft({ ...draft, type: 'anthropic', extraUrls: ['http://127.0.0.1:8090/v1'] }), /Ollama or OpenAI-compatible/);
});

test('a saved key does not follow the connection to a further address on another server', () => {
  Object.assign(process.env, { LLM_ENDPOINTS: 'hosted', LLM_HOSTED_URL: 'https://one.example.com/v1', LLM_HOSTED_LABEL: 'Hosted', LLM_HOSTED_TYPE: 'openai',
    LLM_HOSTED_KEY: 'sk-saved-key-0123456789', LLM_HOSTED_EXTRA_URLS: 'https://two.example.com/v1' });
  const draft = { id: 'hosted', label: 'Hosted', baseUrl: 'https://one.example.com/v1', type: 'openai', model: '', contextTokens: null };
  assert.equal(resolveConnectionDraft({ ...draft, extraUrls: ['https://two.example.com/v1'] }).apiKey, 'sk-saved-key-0123456789', 'the addresses it already had keep the key');
  assert.equal(resolveConnectionDraft({ ...draft, baseUrl: 'https://two.example.com/v1', extraUrls: [] }).apiKey, 'sk-saved-key-0123456789', 'so does one of them alone');
  assert.throws(() => resolveConnectionDraft({ ...draft, extraUrls: ['https://two.example.com/v1', 'https://three.example.com/v1'] }), /server address changed/);
  assert.equal(resolveConnectionDraft({ ...draft, extraUrls: ['https://three.example.com/v1'], apiKey: 'sk-entered-again-0123456789' }).apiKey, 'sk-entered-again-0123456789');
  assert.equal(resolveConnectionDraft({ ...draft, extraUrls: ['https://three.example.com/v1'], removeKey: true }).apiKey, '');
});
