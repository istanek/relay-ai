import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { GET, POST } from '../app/api/portable-app-export/route.ts';
import { POST as download } from '../app/api/portable-export/route.ts';
import { decryptPortableConnection } from '../lib/integrations/portableConnection.ts';
import { checkHttpRequest } from '../lib/security/httpPerimeter.ts';
import { closeDb } from '../lib/storage/db.ts';
import { useProvider } from './helpers.mjs';

const original = { ...process.env };
const previousBridge = globalThis.__sparkPortableAppExport;
const fixtureKey = 'portable-app-fixture-api-key-never-real';
const password = 'portable app fixture passphrase';
const origin = 'http://127.0.0.1:3210';
const profileCopies = [];
afterEach(() => {
  closeDb();
  delete globalThis.__sparkPortableExportBusy;
  if (previousBridge) globalThis.__sparkPortableAppExport = previousBridge;
  else delete globalThis.__sparkPortableAppExport;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
  profileCopies.length = 0;
});
const status = () => ({ available: true, architecture: 'arm64', appVersion: '1.8.0' });
function setup() {
  useProvider('https://unselected.example/v1', { SPARK_PORTABLE_FIXER: '0', LLM_ENDPOINTS: 'nvidia',
    LLM_NVIDIA_URL: 'https://inference-api.nvidia.com/v1', LLM_NVIDIA_TYPE: 'openai',
    LLM_NVIDIA_LABEL: 'NVIDIA Inference', LLM_NVIDIA_KEY: fixtureKey, LLM_NVIDIA_MODEL: 'saved-model' });
  globalThis.__sparkPortableAppExport = {
    status: async () => status(),
    pickDestination: async () => ({ token: 'native-chosen-folder', path: 'E:\\' }),
    start: async input => {
      assert.equal(input.destinationToken, 'native-chosen-folder');
      profileCopies.push(input.profile);
      return { ...status(), job: { id: 'export-job', state: 'copying', completedBytes: 0, totalBytes: 250 } };
    },
    cancel: async ({ jobId }) => {
      assert.equal(jobId, 'export-job');
      return { ...status(), job: { id: jobId, state: 'cancelled', completedBytes: 10, totalBytes: 250 } };
    },
  };
}
const selection = (extra = {}) => ({ action: 'start', destinationToken: 'native-chosen-folder',
  endpointId: 'nvidia', model: 'chosen-model', password, ...extra });
const request = (value, extraHeaders = {}) => new Request(`${origin}/api/portable-app-export`, {
  method: 'POST', headers: { host: '127.0.0.1:3210', origin, 'content-type': 'application/json', ...extraHeaders }, body: JSON.stringify(value),
});
async function safeResponse(response, code) {
  assert.equal(response.status, code);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const text = await response.text();
  for (const secret of [fixtureKey, password]) assert.ok(!text.includes(secret), 'no plaintext secret in HTTP response');
  return JSON.parse(text);
}

test('full export uses native destination and sends only the selected encrypted connection to copying', async () => {
  setup();
  assert.deepEqual(await safeResponse(await GET(), 200), status());
  assert.deepEqual(await safeResponse(await POST(request({ action: 'pick' })), 200), { token: 'native-chosen-folder', path: 'E:\\' });
  const result = await safeResponse(await POST(request(selection())), 202);
  assert.equal(result.job.state, 'copying');
  assert.equal(profileCopies.length, 1);
  const profile = profileCopies[0];
  assert.deepEqual(Object.keys(profile).sort(), ['connection', 'vault', 'version']);
  assert.deepEqual(profile.connection, { baseUrl: 'https://inference-api.nvidia.com/v1', type: 'openai', label: 'NVIDIA Inference', model: 'chosen-model' });
  assert.ok(!JSON.stringify(profile).includes(fixtureKey));
  assert.ok(!JSON.stringify(profile).includes(password));
  assert.equal((await decryptPortableConnection(profile.vault, password)).apiKey, fixtureKey);
  assert.equal((await safeResponse(await POST(request({ action: 'cancel', jobId: 'export-job' })), 200)).job.state, 'cancelled');
  assert.equal(process.env.LLM_NVIDIA_MODEL, 'saved-model');
});

test('rejects arbitrary destination paths, supplied keys, permissions, bot and architecture overrides', async () => {
  setup();
  for (const extra of [{ destination: 'C:\\' }, { path: 'C:\\' }, { apiKey: 'override' }, { baseUrl: 'https://other.example' },
    { profile: { commands: 'allowed' } }, { botId: 'spark' }, { architecture: 'x64' }]) {
    await safeResponse(await POST(request(selection(extra))), 400);
  }
  for (const value of [null, [], {}, { action: 'pick', path: 'C:\\' }, { action: 'cancel', jobId: '' },
    selection({ destinationToken: '../other' }), selection({ model: '' }), selection({ password: 'short' })]) {
    await safeResponse(await POST(request(value)), 400);
  }
  assert.equal(profileCopies.length, 0);
});

test('missing desktop bridge, unavailable package and portable mode fail closed', async () => {
  setup(); delete globalThis.__sparkPortableAppExport;
  assert.equal((await safeResponse(await GET(), 200)).available, false);
  await safeResponse(await POST(request(selection())), 503);
  setup(); globalThis.__sparkPortableAppExport.status = async () => ({ available: false, architecture: 'arm64' });
  await safeResponse(await POST(request(selection())), 503);
  process.env.SPARK_PORTABLE_FIXER = '1';
  await safeResponse(await GET(), 404);
  await safeResponse(await POST(request({ action: 'pick' })), 404);
  assert.equal(profileCopies.length, 0);
});

test('cross-origin or oversized submissions never open a dialog or copy files', async () => {
  setup();
  globalThis.__sparkPortableAppExport.pickDestination = async () => { assert.fail('No native dialog should open'); };
  await safeResponse(await POST(request({ action: 'pick' }, { origin: 'https://external.example' })), 403);
  await safeResponse(await POST(request(selection(), { 'content-type': 'text/plain' })), 403);
  await safeResponse(await POST(request(selection(), { 'content-length': String(24 * 1024 + 1) })), 413);
  let cancelled = false;
  const stream = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(8192).fill(65)); }, cancel() { cancelled = true; } });
  await safeResponse(await POST(new Request(`${origin}/api/portable-app-export`, { method: 'POST', duplex: 'half',
    headers: { origin, 'content-type': 'application/json' }, body: stream })), 413);
  assert.equal(cancelled, true); assert.equal(profileCopies.length, 0);
});

test('native dialog cancellation does not start export or touch credentials', async () => {
  setup();
  globalThis.__sparkPortableAppExport.pickDestination = async () => ({ cancelled: true });
  assert.deepEqual(await safeResponse(await POST(request({ action: 'pick' })), 200), { cancelled: true });
  assert.equal(profileCopies.length, 0);
});

test('locked, missing and duplicate connections cannot seed a portable app', async () => {
  setup();
  for (const value of ['', 'not-needed', '[redacted]', 'saved-encrypted:LLM_NVIDIA_KEY']) {
    process.env.LLM_NVIDIA_KEY = value;
    await safeResponse(await POST(request(selection())), 400);
  }
  process.env.LLM_NVIDIA_KEY = fixtureKey;
  await safeResponse(await POST(request(selection({ endpointId: 'unknown' }))), 400);
  process.env.LLM_ENDPOINTS = 'nvidia,nvidia';
  await safeResponse(await POST(request(selection())), 400);
  assert.equal(profileCopies.length, 0);
});

test('native failures are sanitized and release shared encryption lock for retry', async () => {
  setup();
  globalThis.__sparkPortableAppExport.start = async () => { throw new Error(`Native exception ${fixtureKey} ${password}`); };
  await safeResponse(await POST(request(selection())), 400);
  assert.equal(globalThis.__sparkPortableExportBusy, false);
  globalThis.__sparkPortableAppExport.pickDestination = async () => { throw new Error(fixtureKey); };
  await safeResponse(await POST(request({ action: 'pick' })), 400);
  setup(); await safeResponse(await POST(request(selection())), 202);
});

test('copying job and concurrent file/full-app exports are bounded to one encryption operation', async () => {
  setup();
  globalThis.__sparkPortableAppExport.status = async () => ({ ...status(), job: { id: 'current', state: 'copying', completedBytes: 0, totalBytes: 100 } });
  await safeResponse(await POST(request(selection())), 409);
  assert.equal(profileCopies.length, 0);
  setup();
  const app = POST(request(selection()));
  const connection = download(request({ endpointId: 'nvidia', model: 'chosen-model', password }));
  assert.deepEqual((await Promise.all([app, connection])).map(response => response.status).sort(), [202, 429]);
  assert.equal(globalThis.__sparkPortableExportBusy, false);
});

test('HTTP perimeter authorizes the new API only inside authenticated main app', () => {
  setup();
  const session = { origin, token: 'a'.repeat(64) };
  const authenticated = () => request({ action: 'pick' }, { 'x-spark-desktop-session': session.token });
  assert.equal(checkHttpRequest(authenticated(), { session }), null);
  assert.equal(checkHttpRequest(request({ action: 'pick' }), { session }).status, 401);
  process.env.SPARK_PORTABLE_FIXER = '1';
  assert.equal(checkHttpRequest(authenticated(), { session }).status, 404);
});
