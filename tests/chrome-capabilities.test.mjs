import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempWorkspace, useProvider } from './helpers.mjs';
import { closeDb } from '../lib/storage/db.ts';
import { screenRequest } from '../lib/integrations/screenRoute.ts';

const cleanup = [], originalEnv = { ...process.env };
afterEach(() => {
  for (const key of ['__sparkChromeTabs', '__sparkScreenPicker', '__sparkPortableSession']) delete globalThis[key];
  closeDb();
  for (const fn of cleanup.splice(0)) fn();
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
});
function setup() {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  useProvider('http://127.0.0.1:1/v1', { LLM_MODEL: '' });
  Object.assign(process.env, { SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_AGENT_HOME: join(temp.path, 'agent') });
  delete process.env.SPARK_PORTABLE_FIXER;
  return temp;
}
function request(body = {}, origin = 'http://localhost:3210') {
  return screenRequest(new Request('http://localhost:3210/api/screen', { method: 'POST',
    headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ action: 'chromeCapabilities', ...body }) }));
}

test('Chrome setup status works without a chosen model and never reads a page or native sources', async t => {
  setup();
  t.mock.method(globalThis, 'fetch', async () => assert.fail('Status must not contact a model or other network service'));
  const forbidden = () => assert.fail('Status must not enumerate windows, capture a page, pair, or grant control');
  globalThis.__sparkScreenPicker = new Proxy({}, { get: forbidden });
  globalThis.__sparkChromeTabs = new Proxy({ hasRemembered: () => true,
    extension: () => ({ expected: '0.3.7', running: '0.3.7', outdated: false }) }, {
    get(target, key) { return key in target ? target[key] : forbidden(); }
  });
  const response = await request({ endpoint: 'nonexistent', model: '' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { chromeTabSupported: true, chromeBrowserPaired: true,
    chromeExtension: { expected: '0.3.7', running: '0.3.7', outdated: false } });
  const native = await request({ action: 'capabilities', endpoint: 'nonexistent', model: '' });
  assert.equal(native.status, 400, 'Native capture retains its model/endpoint preflight');
});

test('Chrome status reports an unavailable desktop bridge without probing any provider', async t => {
  setup();
  t.mock.method(globalThis, 'fetch', async () => assert.fail('No provider call is needed for Chrome setup'));
  const response = await request();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { chromeTabSupported: false, chromeBrowserPaired: false, chromeExtension: null });
});

test('Chrome setup status retains same-origin and Portable Fixer configuration boundaries', async () => {
  const temp = setup();
  assert.equal((await request({}, 'https://outside.example')).status, 403);
  Object.assign(process.env, { SPARK_PORTABLE_FIXER: '1', SPARK_CHAT_PROFILE: temp.path });
  const response = await request();
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'Unlock and configure Fixer first.' });
});
