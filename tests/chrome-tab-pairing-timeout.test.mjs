import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createRelayTabClient, connectionErrorMessage } from '../extensions/relay-tab/client.js';

const code = '9000.' + 'a'.repeat(32);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function event() { const handlers = new Set(); return { addListener: fn => handlers.add(fn), removeListener: fn => handlers.delete(fn), emit: value => { for (const fn of handlers) fn(value); } }; }
function fixture({ pairingTimeoutMs = 40 } = {}) {
  const tab = { id: 7, url: 'https://fixture.example/form', title: 'Fixture', width: 1000, height: 800 };
  const attachments = [], detachments = [], requests = [], values = {}, gates = {};
  const api = {
    runtime: { id: 'a'.repeat(32) },
    storage: { local: { async setAccessLevel() {}, async get(key) { await gates.storage?.(); return { [key]: values[key] }; }, async set(value) { await gates.set?.(); Object.assign(values, value); }, async remove(key) { await gates.remove?.(); delete values[key]; } } },
    tabs: { onRemoved: event(), onUpdated: event(), async query() { await gates.query?.(); return [tab]; }, async get() { return tab; } },
    debugger: { onDetach: event(), onEvent: event(), async attach() { attachments.push(tab.id); await gates.attach?.(); }, async detach() { detachments.push(tab.id); api.debugger.onDetach.emit({ tabId: tab.id }); }, async sendCommand(_target, method) {
      if (method === 'Page.enable' || method === 'Emulation.setFocusEmulationEnabled') return {};
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'frame', loaderId: 'document', url: tab.url } } };
      if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { clientWidth: 1000, clientHeight: 800, scale: 1, zoom: 1, offsetX: 0, offsetY: 0 } };
      assert.fail(`Unexpected CDP method: ${method}`);
    } },
  };
  const transport = async (url, init) => {
    const path = new URL(url).pathname; requests.push(path);
    if (path === '/pair') { await gates.pair?.(init.signal); return Response.json({ token: 's'.repeat(43), trustToken: 't'.repeat(42) + 's' }); }
    if (path === '/poll') return new Promise((_resolve, reject) => {
      if (init.signal.aborted) { reject(new Error('aborted')); return; }
      init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    return Response.json({});
  };
  const client = createRelayTabClient({ chromeApi: api, fetchImpl: transport, pairingTimeoutMs });
  return { client, api, gates, attachments, detachments, requests, values };
}
function background(client) {
  let listener;
  const chrome = { runtime: { id: 'trusted', getURL: path => `chrome-extension://trusted/${path}`, onMessage: { addListener(fn) { listener = fn; } } } };
  const source = readFileSync(new URL('../extensions/relay-tab/background.js', import.meta.url), 'utf8').replace(/^import .*;\r?\n/gm, '');
  runInNewContext(source, { chrome, createRelayTabClient: () => client, connectionErrorMessage,
    createAutomaticTabWatcher: () => ({ start() {}, wake() {} }) });
  return message => new Promise(resolve => {
    assert.equal(listener(message, { id: 'trusted', url: 'chrome-extension://trusted/popup.html' }, resolve), true);
  });
}

test('a stalled Chrome query or attach ends the automatic connection attempt by its deadline', async t => {
  for (const kind of ['query', 'attach']) {
    const f = fixture(), gate = deferred(), entered = deferred();
    f.gates[kind] = () => { entered.resolve(); return gate.promise; };
    t.after(async () => { gate.resolve(); await f.client.dispose(); });
    const response = assert.rejects(f.client.connect(code, { allowAutomatic: true }), { code: 'pairing_timeout' });
    await entered.promise;
    await response;
    assert.equal(f.client.status().state, 'idle');
    assert.match(f.client.status().error, /did not finish connecting in time/);
    assert.equal(f.requests.length, 0);
    gate.resolve(); await delay(5);
    assert.equal(f.client.status().state, 'idle', 'a late API result cannot complete the canceled request');
    assert.equal(f.detachments.length, kind === 'attach' ? 1 : 0);
  }
});

test('a late timed-out tab lookup cannot attach or replace a newer connection', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const f = fixture(), gate = deferred(), entered = deferred();
  t.after(async () => { gate.resolve(); await f.client.dispose(); });
  f.gates.query = () => { entered.resolve(); return gate.promise; };
  const expired = assert.rejects(f.client.connect(code), { code: 'pairing_timeout' });
  await entered.promise;
  t.mock.timers.tick(40);
  await expired;
  f.gates.query = undefined;
  await f.client.connect(code, { allowAutomatic: true });
  gate.resolve(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.client.status().state, 'connected');
  assert.equal(f.attachments.length, 1); assert.equal(f.detachments.length, 0);
  assert.equal(f.requests.filter(path => path === '/pair').length, 1);
});

test('a late timed-out native attach is detached before the replacement attaches', async t => {
  const f = fixture({ pairingTimeoutMs: 100 }), gate = deferred();
  t.after(async () => { gate.resolve(); await f.client.dispose(); });
  f.gates.attach = () => gate.promise;
  await assert.rejects(f.client.connect(code), { code: 'pairing_timeout' });
  f.gates.attach = undefined;
  const replacement = f.client.connect(code);
  await delay(5);
  assert.equal(f.attachments.length, 1, 'replacement cannot bypass an unresolved native operation');
  gate.resolve(); await replacement;
  assert.equal(f.attachments.length, 2); assert.equal(f.detachments.length, 1);
  assert.equal(f.client.status().state, 'connected');
  await delay(10);
  assert.equal(f.detachments.length, 1, 'old cleanup cannot detach the newer owner');
});

test('an older attempt timing out does not invalidate a newer pending tab lookup', async t => {
  const f = fixture({ pairingTimeoutMs: 120 }), old = deferred(), latest = deferred();
  t.after(async () => { old.resolve(); latest.resolve(); await f.client.dispose(); });
  f.gates.query = () => old.promise;
  const expired = assert.rejects(f.client.connect(code), { code: 'pairing_timeout' });
  await delay(60);
  f.gates.query = () => latest.promise;
  const replacement = f.client.connect(code);
  await expired; latest.resolve(); await replacement; old.resolve(); await delay(5);
  assert.equal(f.client.status().state, 'connected');
  assert.equal(f.attachments.length, 1);
});

test('the handshake deadline includes initial storage readiness and cancels late startup work', async t => {
  const f = fixture(), gate = deferred();
  f.gates.storage = () => gate.promise;
  t.after(async () => { gate.resolve(); await f.client.dispose(); });
  await assert.rejects(f.client.connect(code), { code: 'pairing_timeout' });
  gate.resolve(); await delay(5);
  assert.equal(f.attachments.length, 0); assert.equal(f.requests.length, 0);
  await f.client.connect(code);
  assert.equal(f.client.status().state, 'connected');
});

test('the initial popup status receives a storage timeout instead of waiting forever', async t => {
  const f = fixture(), gate = deferred();
  f.gates.storage = () => gate.promise;
  t.after(async () => { gate.resolve(); await f.client.dispose(); });
  const response = await background(f.client)({ action: 'status' });
  assert.equal(response.state, 'idle');
  assert.match(response.error, /did not finish accessing its saved pairing/);
  assert.equal(f.attachments.length, 0); assert.equal(f.requests.length, 0);
  gate.resolve(); await f.client.ready();
});

test('forget replies and clears remembered pairing without waiting for a pending native attach', async t => {
  const f = fixture({ pairingTimeoutMs: 1000 }), gate = deferred(), entered = deferred();
  t.after(async () => { gate.resolve(); await f.client.dispose(); });
  await f.client.connect(code, { allowAutomatic: true }); await f.client.disconnect();
  f.gates.attach = () => { entered.resolve(); return gate.promise; };
  const pending = f.client.connect(code).then(() => null, cause => cause);
  await entered.promise;
  const reply = background(f.client)({ action: 'forget' });
  assert.equal(await Promise.race([reply.then(() => true), delay(80).then(() => false)]), true,
    'local forgetting must finish before the native attach resolves');
  assert.equal((await reply).remembered, false); assert.equal(f.values.relayPairing, undefined);
  assert.equal(f.client.status().automatic, false);
  gate.resolve(); assert.equal((await pending).code, 'disconnected'); await delay(5);
  assert.equal(f.detachments.length, 2, 'both the original connection and the canceled late attach are cleaned up');
  assert.equal(f.client.status().state, 'idle');
  assert.equal(f.requests.filter(path => path === '/pair').length, 1);
});

test('stalled preference and forget writes return bounded errors while preserving storage serialization', async t => {
  const f = fixture(), gate = deferred();
  t.after(async () => { gate.resolve(); await f.client.dispose(); });
  await f.client.connect(code, { allowAutomatic: true }); await f.client.disconnect();
  f.gates.set = () => gate.promise;
  await assert.rejects(f.client.setAutomatic(false), { code: 'storage_timeout' });
  assert.equal(f.client.status().automatic, false, 'opt-out takes effect before its disk write settles');
  await assert.rejects(f.client.forget(), { code: 'storage_timeout' });
  assert.ok(f.values.relayPairing, 'forget cannot bypass the older pending storage write');
  gate.resolve(); await delay(5);
  assert.equal(f.values.relayPairing, undefined);
  assert.equal(f.client.status().remembered, false, 'late completion finishes in request order');
});

test('a timed-out pair response is aborted and cannot start polling after it returns', async t => {
  const f = fixture(), gate = deferred(); let signal;
  f.gates.pair = value => { signal = value; return gate.promise; };
  t.after(async () => { gate.resolve(); await f.client.dispose(); });
  await assert.rejects(f.client.connect(code), { code: 'pairing_timeout' });
  assert.equal(signal.aborted, true); gate.resolve(); await delay(5);
  assert.equal(f.client.status().state, 'idle');
  assert.equal(f.requests.includes('/poll'), false);
  assert.equal(f.detachments.length, 1);
});

test('a completed connection clears the deadline and remains connected', async t => {
  const f = fixture(); t.after(() => f.client.dispose());
  await f.client.connect(code); await delay(70);
  assert.equal(f.client.status().state, 'connected');
  assert.equal(f.detachments.length, 0);
});
