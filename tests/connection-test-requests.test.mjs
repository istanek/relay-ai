import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { POST as testConnection } from '../app/api/agent-settings/test/route.ts';
import { connectionSettings } from '../lib/models/connections.ts';
import { clearModelListings, connectionModels } from '../lib/models/modelAvailability.ts';
import { closeDb } from '../lib/storage/db.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const cleanup = [], env = { ...process.env };
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  clearModelListings(); closeDb();
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
});

/** A model server that counts what it is asked. `list`: what it answers to /v1/models; null: HTTP 401. */
async function server(list) {
  const seen = [];
  const http = createServer((request, response) => {
    seen.push(`${request.method} ${request.url}`);
    if (!list) { response.writeHead(401, { 'content-type': 'application/json' }); return response.end('{"error":"no key"}'); }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(request.url === '/v1/models' ? list : {}));
  });
  await new Promise(resolve => http.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => new Promise(resolve => { http.closeAllConnections(); http.close(resolve); }));
  return { seen, url: `http://127.0.0.1:${http.address().port}/v1` };
}
function setup() {
  useProvider('http://127.0.0.1:1/v1');
  const root = tempWorkspace(); cleanup.push(() => { closeDb(); root.cleanup(); });
  process.env.SPARK_CHAT_CONFIG_FILE = join(root.path, 'config.env');
}
const press = async draft => (await testConnection(new Request('http://localhost/api/agent-settings/test', { method: 'POST',
  headers: { 'content-type': 'application/json' }, body: JSON.stringify(draft) }))).json();

// What NVIDIA PAIR listed on 2026-12-02: a model on this machine names the window it was trained for and the one it runs with.
const LLAMA = { data: [
  { id: 'local/inkling', context_length: 1048576, status: { value: 'loaded' }, meta: { n_ctx: 131072, n_ctx_train: 1048576 } },
  { id: 'remote/thinkingcap', status: { value: 'unloaded' } }] };
const TENSORFOLD = { data: [{ id: 'GLM-5.3-Flash-EXL3', context_length: 1048576, max_model_len: 1048576 }] };

test('one press of Test connection asks the server for its list once, and reads the names and the windows from that answer', async () => {
  setup();
  const fake = await server(LLAMA);
  const result = await press({ ...connectionSettings().endpoints[0], baseUrl: fake.url });
  // ui-tailscale counts this: 2.9.0 asked a second time for the windows (the desktop suite of 2026-12-02).
  assert.deepEqual(fake.seen, ['GET /v1/models']);
  assert.deepEqual(result.models, ['local/inkling', 'remote/thinkingcap']);
  assert.deepEqual(result.contexts, { 'local/inkling': 131072 }, 'the window the model runs with; none for a model that names none');
  assert.equal(result.error, null);
  // What a run remembered of this connection is forgotten, so the next run asks the server itself.
  await connectionModels({ id: 'test', label: 'Test', baseUrl: fake.url, type: 'openai', apiKey: 'not-needed' });
  assert.deepEqual(fake.seen, ['GET /v1/models', 'GET /v1/models']);
});

test('a connection with several addresses asks each of them once, and a server that refuses is asked once too', async () => {
  setup();
  const llama = await server(LLAMA), tensorfold = await server(TENSORFOLD), off = await server(null);
  const result = await press({ ...connectionSettings().endpoints[0], baseUrl: tensorfold.url, extraUrls: [llama.url, off.url] });
  assert.deepEqual([llama.seen, tensorfold.seen, off.seen], [['GET /v1/models'], ['GET /v1/models'], ['GET /v1/models']]);
  assert.deepEqual(result.models, ['GLM-5.3-Flash-EXL3', 'local/inkling', 'remote/thinkingcap']);
  assert.deepEqual(result.contexts, { 'GLM-5.3-Flash-EXL3': 1048576, 'local/inkling': 131072 });
  assert.deepEqual(result.skipped, [off.url]);
  // A server that only refuses: one request, its error, and no windows.
  const refused = await press({ ...connectionSettings().endpoints[0], baseUrl: off.url });
  assert.deepEqual(off.seen, ['GET /v1/models', 'GET /v1/models']);
  assert.deepEqual([refused.models, refused.contexts, refused.error], [[], {}, 'Endpoint returned 401.']);
});
