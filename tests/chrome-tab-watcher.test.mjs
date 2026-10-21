import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createAutomaticTabWatcher } from '../extensions/relay-tab/watcher.js';

const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
function event() {
  const handlers = new Set();
  return { addListener: fn => handlers.add(fn), removeListener: fn => handlers.delete(fn),
    emit: (...args) => { for (const fn of handlers) fn(...args); }, size: () => handlers.size };
}
function fixture(initial = {}) {
  const status = { state: 'idle', remembered: true, automatic: true, ...initial };
  const timers = new Map(), probes = [], reads = [], alarms = [];
  let next = 0, hook;
  const api = { runtime: { onStartup: event(), onInstalled: event() },
    storage: { local: { async get(key) { reads.push(key); } } },
    alarms: { onAlarm: event(), async create(...args) { alarms.push(['create', ...args]); }, async clear(name) { alarms.push(['clear', name]); } } };
  const client = { async ready() {}, status: () => ({ ...status }), async tryAutomaticConnect() { probes.push(probes.length); return hook?.(); } };
  const watcher = createAutomaticTabWatcher({ chromeApi: api, client,
    setTimeoutImpl(fn, delay) { const id = ++next; timers.set(id, { fn, delay }); return id; }, clearTimeoutImpl(id) { timers.delete(id); } });
  return { status, timers, probes, reads, alarms, api, client, watcher, set hook(value) { hook = value; },
    async tick() { const first = timers.entries().next().value; assert.ok(first, 'a tick is scheduled'); timers.delete(first[0]); first[1].fn(); await flush(); } };
}

test('automatic watcher is dormant for an old pairing and starts only after explicit preference', async t => {
  const f = fixture({ automatic: false }); t.after(() => f.watcher.dispose());
  f.watcher.start(); await f.tick();
  assert.equal(f.probes.length, 0); assert.equal(f.reads.length, 0); assert.equal(f.timers.size, 0);
  assert.deepEqual(f.alarms, [['clear', 'relay-tab-automatic']]);
  f.status.automatic = true; f.watcher.wake(); await f.tick();
  assert.equal(f.probes.length, 1); assert.deepEqual(f.reads, ['relayPairing']);
  assert.deepEqual(f.alarms.at(-1), ['create', 'relay-tab-automatic', { periodInMinutes: 0.5 }]);
  assert.equal([...f.timers.values()][0].delay, 2000);
});

test('unpaired profiles never poll, and an active tab session is never replaced by background watching', async t => {
  const f = fixture({ remembered: false }); t.after(() => f.watcher.dispose());
  f.watcher.start(); await f.tick(); assert.equal(f.probes.length, 0); assert.equal(f.timers.size, 0);
  f.status.remembered = true; f.status.state = 'connected'; f.watcher.wake(); await f.tick();
  assert.equal(f.probes.length, 0); assert.equal(f.reads.length, 1);
  f.status.state = 'idle'; await f.tick(); assert.equal(f.probes.length, 1);
});

test('overlapping wakes and alarms never overlap connection attempts', async t => {
  const f = fixture(); t.after(() => f.watcher.dispose());
  let finish;
  f.hook = () => new Promise(resolve => { finish = resolve; });
  f.watcher.start(); await f.tick();
  f.watcher.wake(); f.api.runtime.onStartup.emit(); f.api.alarms.onAlarm.emit({ name: 'relay-tab-automatic' });
  await flush(); assert.equal(f.probes.length, 1); assert.equal(f.timers.size, 0);
  finish(); await flush(); assert.equal([...f.timers.values()][0].delay, 0);
  f.hook = undefined; await f.tick(); assert.equal(f.probes.length, 2);
});

test('closed Relay is a quiet bounded retry and disabling automatic connection clears its alarm', async t => {
  const f = fixture(); t.after(() => f.watcher.dispose());
  f.hook = () => { throw new Error('offline'); };
  f.watcher.start(); await f.tick(); assert.equal(f.probes.length, 1);
  assert.equal([...f.timers.values()][0].delay, 2000);
  f.status.automatic = false; f.watcher.wake(); await f.tick();
  assert.equal(f.probes.length, 1); assert.equal(f.timers.size, 0);
  assert.deepEqual(f.alarms.at(-1), ['clear', 'relay-tab-automatic']);
});

test('refused connections back off to 8 s and any answer from Relay restores the 2 s pace', async t => {
  // Relay listens only while a page request waits: a closed or idle Relay refused every 2 s probe, about 43,000 a day
  // (audit, 2026-10-21). The cap keeps a page request answered well inside its 40 s window.
  const f = fixture(); t.after(() => f.watcher.dispose());
  f.hook = () => ({ state: 'idle', unreachable: true });
  const delays = [];
  f.watcher.start();
  for (let n = 0; n < 5; n++) { await f.tick(); delays.push([...f.timers.values()][0].delay); }
  assert.deepEqual(delays, [4000, 8000, 8000, 8000, 8000]);
  f.hook = () => ({ state: 'idle' });
  await f.tick(); assert.equal([...f.timers.values()][0].delay, 2000, 'Relay answered: no invitation now, but it is running');
  f.hook = () => ({ state: 'idle', unreachable: true });
  await f.tick(); assert.equal([...f.timers.values()][0].delay, 4000, 'a new run of refusals starts again from the bottom');
  f.status.state = 'connected';
  await f.tick(); assert.equal([...f.timers.values()][0].delay, 2000, 'a live session is an answer too');
});

test('startup, install and the recovery alarm wake a restarted worker without opening a popup', async t => {
  const f = fixture(); t.after(() => f.watcher.dispose());
  assert.equal(f.timers.size, 0);
  f.api.alarms.onAlarm.emit({ name: 'unrelated' }); assert.equal(f.timers.size, 0);
  f.api.runtime.onStartup.emit(); await f.tick(); assert.equal(f.probes.length, 1);
  f.api.runtime.onInstalled.emit(); await f.tick(); assert.equal(f.probes.length, 2);
  f.api.alarms.onAlarm.emit({ name: 'relay-tab-automatic' }); await f.tick(); assert.equal(f.probes.length, 3);
  f.watcher.dispose(); assert.equal(f.timers.size, 0);
  assert.equal(f.api.runtime.onStartup.size(), 0); assert.equal(f.api.runtime.onInstalled.size(), 0); assert.equal(f.api.alarms.onAlarm.size(), 0);
});

test('disposing while readiness is pending cannot probe or create later work', async () => {
  const f = fixture(); let finish;
  f.client.ready = () => new Promise(resolve => { finish = resolve; });
  f.watcher.start(); await f.tick(); f.watcher.dispose(); finish(); await flush();
  assert.equal(f.probes.length, 0); assert.equal(f.reads.length, 0); assert.equal(f.timers.size, 0);
});

test('background accepts preference changes only from its own popup and forwards the first-pair choice', async () => {
  const received = [], replies = []; let listener, wakes = 0, starts = 0;
  const client = { ready: async () => {}, status: () => ({ remembered: true, automatic: true }),
    pairBrowser: async (...args) => received.push(['pairBrowser', ...args]), setAutomatic: async enabled => received.push(['automatic', enabled]) };
  const source = readFileSync(new URL('../extensions/relay-tab/background.js', import.meta.url), 'utf8').replace(/^import .*;\r?\n/gm, '');
  const chrome = { runtime: { id: 'trusted', getURL: path => `chrome-extension://trusted/${path}`, onMessage: { addListener(fn) { listener = fn; } } } };
  runInNewContext(source, { chrome, createRelayTabClient: () => client, connectionErrorMessage: () => 'Error',
    createAutomaticTabWatcher: () => ({ start() { starts++; }, wake() { wakes++; } }) });
  const sender = { id: 'trusted', url: 'chrome-extension://trusted/popup.html' };
  assert.equal(starts, 1);
  assert.equal(listener({ action: 'automatic', enabled: true }, { ...sender, url: 'https://untrusted.example' }, () => {}), false);
  assert.equal(listener({ action: 'automatic', enabled: 'yes' }, sender, () => {}), false);
  assert.equal(listener({ action: 'automatic', enabled: true }, sender, value => replies.push(value)), true);
  await flush(); assert.deepEqual(received[0], ['automatic', true]);
  listener({ action: 'pairBrowser', code: 'test-code', allowAutomatic: false }, sender, value => replies.push(value));
  await flush(); assert.deepEqual(JSON.parse(JSON.stringify(received[1])), ['pairBrowser', 'test-code', { allowAutomatic: false }]);
  assert.equal(wakes, 2); assert.equal(replies.length, 2);
});

