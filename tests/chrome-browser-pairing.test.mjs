import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createChromeTabBridge } from '../electron/chrome-tab-bridge.js';
import { createChromeTabTrustStore } from '../electron/chrome-tab-trust.js';
import { createRelayTabClient } from '../extensions/relay-tab/client.js';
import { tempWorkspace } from './helpers.mjs';

const origin = `chrome-extension://${'a'.repeat(32)}`;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const event = () => ({ addListener() {}, removeListener() {} });
async function fixture(t, options = {}) {
  const temp = await tempWorkspace();
  const store = createChromeTabTrustStore({ filePath: join(temp.path, 'trust.json') });
  const bridge = createChromeTabBridge({ trustStore: store, pollTimeoutMs: 40, commandTimeoutMs: 600, ...options.bridge });
  const state = { tab: { id: 7, url: 'chrome://extensions', title: 'Extensions', width: 900, height: 700 }, queries: 0, gets: 0, attachments: 0, methods: [], requests: [], values: {}, hooks: {} };
  const chromeApi = {
    runtime: { id: 'a'.repeat(32) },
    storage: { local: {
      async setAccessLevel() {}, async get(key) { return { [key]: state.values[key] }; },
      async set(value) { await state.hooks.store?.(); Object.assign(state.values, value); },
      async remove(key) { delete state.values[key]; },
    } },
    tabs: { onRemoved: event(), onUpdated: event(),
      async query() { state.queries++; await state.hooks.query?.(); return [{ ...state.tab }]; },
      async get() { state.gets++; return { ...state.tab, id: 7 }; },
    },
    debugger: { onDetach: event(), onEvent: event(),
      async attach() { state.attachments++; }, async detach() {},
      async sendCommand(_target, method) {
        state.methods.push(method);
        if (method === 'Page.enable' || method === 'Emulation.setFocusEmulationEnabled') return {};
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: 'doc', url: 'https://fixture.example' } } };
        if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { clientWidth: 900, clientHeight: 700, scale: 1 } };
        if (method === 'Page.captureScreenshot') return { data: Buffer.from('own-synthetic-pixels').toString('base64') };
        assert.fail('Unexpected CDP input');
      },
    },
  };
  const transport = async (url, init) => {
    const path = new URL(url).pathname; state.requests.push(path);
    await state.hooks.request?.(path, init);
    const response = await fetch(url, { ...init, headers: { ...init.headers, Origin: origin, Connection: 'close' } });
    state.lastResponse = { path, status: response.status };
    return response;
  };
  const client = createRelayTabClient({ chromeApi, fetchImpl: transport, commandTimeoutMs: 60, ...options.client });
  t.after(async () => { await client.dispose(); await bridge.dispose(); await temp.cleanup(); });
  const begin = async options => {
    const invitation = await bridge.begin(options);
    const endpoint = `http://127.0.0.1:${invitation.code.split('.')[0]}`;
    const rpc = async (path, data, extra = {}) => {
      const response = await fetch(endpoint + path, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', Connection: 'close', ...extra }, body: JSON.stringify(data), cache: 'no-store' });
      return { status: response.status, value: await response.json() };
    };
    return { ...invitation, endpoint, rpc };
  };
  return { store, bridge, state, client, begin };
}
function assertNoPageAccess(state) {
  assert.deepEqual([state.queries, state.gets, state.attachments, state.methods.length], [0, 0, 0, 0]);
  assert.equal(state.requests.some(path => ['/pair', '/reconnect', '/poll', '/authorize'].includes(path)), false);
}
async function forgetProof(f, invitation, token) {
  const key = createHash('sha256').update(origin).update('\0').update(Buffer.from(token, 'base64url')).digest();
  const credentialId = createHash('sha256').update('relay-tab-credential-v1\0').update(key).digest('hex');
  const challenge = randomBytes(32).toString('base64url');
  const response = await invitation.rpc('/proof', { credentialId, challenge, purpose: 'forget' });
  assert.equal(response.status, 200);
  const nonce = response.value.nonce, port = Number(new URL(invitation.endpoint).port);
  const proof = createHmac('sha256', key).update(JSON.stringify(['relay-tab-client-v1', origin, port, challenge, nonce, 'forget'])).digest('base64url');
  const forgotten = await invitation.rpc('/forget', { credentialId, challenge, nonce, proof });
  assert.equal(forgotten.status, 200); assert.equal(f.store.hasTrusted(), false);
}

test('pair browser from chrome://extensions without querying, attaching, capturing or starting a share; later request automatically reads the active tab', async t => {
  const f = await fixture(t), invitation = await f.begin({ browserOnly: true });
  const status = await f.client.pairBrowser(invitation.code, { allowAutomatic: true });
  assert.equal(status.remembered, true); assert.equal(status.automatic, true); assert.equal(status.state, 'idle');
  assertNoPageAccess(f.state); assert.equal(f.bridge.status().state, 'paired');
  assert.equal(f.bridge.active(), false); assert.equal(f.bridge.target(), null);
  const saved = structuredClone(f.state.values.relayPairing);
  await f.client.pairBrowser('not-a-new-code'); // Old pairing survives without HTTP or tab access.
  assert.deepEqual(f.state.values.relayPairing, saved); assertNoPageAccess(f.state);
  f.bridge.reset(); f.state.tab.url = 'https://fixture.example';
  await f.begin({ automatic: true });
  await f.client.tryAutomaticConnect();
  assert.equal(f.client.status().state, 'connected', JSON.stringify({ status: f.client.status(), paths: f.state.requests, lastResponse: f.state.lastResponse, queries: f.state.queries, methods: f.state.methods }));
  assert.equal(f.state.attachments, 1); assert.ok((await f.bridge.capture()).target.binding);
  assert.equal(f.state.requests.filter(path => path === '/pair-browser').length, 1);
});

test('durable storage precedes browser pairing acknowledgement and no page access occurs while saving', async t => {
  const f = await fixture(t), gate = deferred(), entered = deferred();
  f.state.hooks.store = () => { entered.resolve(); return gate.promise; };
  const invitation = await f.begin({ browserOnly: true });
  const pairing = f.client.pairBrowser(invitation.code, { allowAutomatic: true });
  await entered.promise;
  assert.equal(f.bridge.status().state, 'pairing'); assertNoPageAccess(f.state);
  assert.equal(f.state.requests.includes('/pair-browser-ack'), false);
  gate.resolve(); await pairing;
  assert.equal(f.bridge.status().state, 'paired');
});

test('a second popup cannot present browser pairing as complete while its acknowledgement is pending', async t => {
  const f = await fixture(t), gate = deferred(), entered = deferred();
  f.state.hooks.request = path => { if (path === '/pair-browser-ack') { entered.resolve(); return gate.promise; } };
  const invitation = await f.begin({ browserOnly: true });
  const pairing = f.client.pairBrowser(invitation.code, { allowAutomatic: true });
  await entered.promise;
  assert.ok(f.state.values.relayPairing, 'the credential is durable before acknowledging');
  assert.equal(f.client.status().remembered, false); assert.equal(f.client.status().automatic, false);
  assert.equal(f.bridge.status().state, 'pairing'); assertNoPageAccess(f.state);
  gate.resolve(); await pairing;
  assert.equal(f.client.status().remembered, true); assert.equal(f.bridge.status().state, 'paired');
});

test('cancelling an invitation before ack removes the rejected credential and permits a fresh browser pairing', async t => {
  const f = await fixture(t), gate = deferred(), entered = deferred();
  f.state.hooks.request = path => { if (path === '/pair-browser-ack') { entered.resolve(); return gate.promise; } };
  const invitation = await f.begin({ browserOnly: true });
  const rejected = assert.rejects(f.client.pairBrowser(invitation.code, { allowAutomatic: true }), { code: 'connection_failed' });
  await entered.promise;
  const replacement = await f.begin({ browserOnly: true });
  gate.resolve(); await rejected;
  assert.equal(f.client.status().remembered, false); assert.equal(f.state.values.relayPairing, undefined);
  assert.equal(f.bridge.status().state, 'pairing'); assert.equal(f.store.hasTrusted(), false);
  f.state.hooks.request = undefined;
  await f.client.pairBrowser(replacement.code, { allowAutomatic: true });
  assert.equal(f.bridge.status().state, 'paired'); assertNoPageAccess(f.state);
});

test('a failed storage write never confirms browser trust and cancel revokes only its pending credential', async t => {
  const f = await fixture(t), invitation = await f.begin({ browserOnly: true });
  f.state.hooks.store = () => { throw new Error('mock storage failure'); };
  await assert.rejects(f.client.pairBrowser(invitation.code), { code: 'storage_unavailable' });
  assert.equal(f.client.status().remembered, false); assert.equal(f.bridge.status().state, 'pairing');
  assert.equal(f.state.requests.includes('/pair-browser-ack'), false); assertNoPageAccess(f.state);
  f.bridge.reset(); assert.equal(f.store.hasTrusted(), false);
});

test('timed out storage cannot revive pairing, send a late ack or leave a browser credential after it finishes', async t => {
  const f = await fixture(t, { client: { pairingTimeoutMs: 80 } }), gate = deferred(), entered = deferred();
  t.after(() => gate.resolve());
  f.state.hooks.store = () => { entered.resolve(); return gate.promise; };
  const invitation = await f.begin({ browserOnly: true });
  const rejected = assert.rejects(f.client.pairBrowser(invitation.code, { allowAutomatic: true }), { code: 'pairing_timeout' });
  await entered.promise; await rejected;
  gate.resolve(); await wait(20);
  assert.equal(f.client.status().remembered, false); assert.equal(f.state.values.relayPairing, undefined);
  assert.equal(f.state.requests.includes('/pair-browser-ack'), false); assertNoPageAccess(f.state);
});

test('Forget during browser pairing cancels the pending write before a late acknowledgement', async t => {
  const f = await fixture(t), gate = deferred(), entered = deferred();
  f.state.hooks.store = () => { entered.resolve(); return gate.promise; };
  const invitation = await f.begin({ browserOnly: true });
  const rejected = assert.rejects(f.client.pairBrowser(invitation.code, { allowAutomatic: true }));
  await entered.promise;
  const forget = f.client.forget(); gate.resolve(); await forget; await rejected;
  assert.equal(f.client.status().remembered, false); assert.equal(f.state.values.relayPairing, undefined);
  assert.equal(f.state.requests.includes('/pair-browser-ack'), false); assertNoPageAccess(f.state);
});

test('browser confirmation is origin-bound, one-use and cannot acknowledge a replacement invitation', async t => {
  const f = await fixture(t), old = await f.begin({ browserOnly: true });
  assert.equal((await old.rpc('/pair', { code: old.code, name: 'Forbidden share' })).status, 403);
  const issued = (await old.rpc('/pair-browser', { code: old.code })).value;
  assert.equal((await old.rpc('/pair-browser', { code: old.code })).status, 403);
  assert.equal((await old.rpc('/pair-browser-ack', { receipt: issued.receipt }, { Origin: `chrome-extension://${'b'.repeat(32)}` })).status, 403);
  const next = await f.begin({ browserOnly: true });
  assert.equal((await next.rpc('/pair-browser-ack', { receipt: issued.receipt })).status, 403);
  assert.equal(f.bridge.status().state, 'pairing'); assert.equal(f.store.hasTrusted(), false);
  const fresh = (await next.rpc('/pair-browser', { code: next.code })).value;
  assert.equal((await next.rpc('/pair-browser-ack', { receipt: fresh.receipt })).status, 200);
  assert.equal((await next.rpc('/pair-browser-ack', { receipt: fresh.receipt })).status, 403);
  f.bridge.reset(); assert.equal(f.store.hasTrusted(), true, 'acknowledged trust survives closing the invitation');
});

test('Forget before or after browser acknowledgement cannot leave paired status or accept a late ack', async t => {
  for (const ack of [false, true]) {
    const f = await fixture(t), invitation = await f.begin({ browserOnly: true });
    const issued = (await invitation.rpc('/pair-browser', { code: invitation.code })).value;
    if (ack) assert.equal((await invitation.rpc('/pair-browser-ack', { receipt: issued.receipt })).status, 200);
    await forgetProof(f, invitation, issued.trustToken);
    assert.equal(f.bridge.status().state, 'idle');
    const fresh = await f.begin({ browserOnly: true });
    assert.equal((await fresh.rpc('/pair-browser-ack', { receipt: issued.receipt })).status, 403);
  }
});

test('an automatic or legacy tab invitation cannot be used for browser-only pairing', async t => {
  for (const options of [{ automatic: true }, {}]) {
    const f = await fixture(t), invitation = await f.begin(options);
    assert.equal((await invitation.rpc('/pair-browser', { code: invitation.code })).status, 403);
    assert.equal(f.store.hasTrusted(), false); assert.equal(f.bridge.active(), false);
  }
});

test('current-tab check returns only identity match and preserves the source on false, unavailable and cancellation', async t => {
  const f = await fixture(t), invitation = await f.begin({ browserOnly: true });
  await f.client.pairBrowser(invitation.code, { allowAutomatic: true });
  f.state.tab.url = 'https://fixture.example'; await f.begin({ automatic: true }); await f.client.tryAutomaticConnect();
  const source = f.bridge.target(), methodCount = f.state.methods.length, getCount = f.state.gets;
  assert.equal(await f.bridge.currentTab(), true);
  f.state.tab.id = 8; assert.equal(await f.bridge.currentTab(), false);
  f.state.tab.id = 7; f.state.tab.url = 'chrome://settings'; assert.equal(await f.bridge.currentTab(), false);
  assert.deepEqual(f.bridge.target(), source);
  assert.equal(f.state.methods.length, methodCount); assert.equal(f.state.gets, getCount); assert.equal(f.state.attachments, 1);
  f.state.tab.url = 'https://fixture.example';
  const gate = deferred(); f.state.hooks.query = () => gate.promise;
  await assert.rejects(f.bridge.currentTab(), { code: 'chrome_read_unavailable' });
  const abort = new AbortController(), checking = f.bridge.currentTab(abort.signal), rejected = assert.rejects(checking, { code: 'chrome_read_unavailable' });
  abort.abort(); await rejected;
  f.state.hooks.query = undefined; gate.resolve();
  assert.equal(await f.bridge.currentTab(), true); assert.deepEqual(f.bridge.target(), source);
});
