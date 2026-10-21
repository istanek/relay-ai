import test from 'node:test';
import assert from 'node:assert/strict';
import { createChromeTabBridge } from '../electron/chrome-tab-bridge.js';
import { createRelayTabClient } from '../extensions/relay-tab/client.js';

const origin = `chrome-extension://${'a'.repeat(32)}`;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function event() {
  const handlers = new Set();
  return { addListener: fn => handlers.add(fn), removeListener: fn => handlers.delete(fn), emit: (...args) => { for (const fn of handlers) fn(...args); } };
}
async function fixture(t, options = {}) {
  const methods = [], requests = [], stops = [], state = { loader: 'document-one', hook: undefined, getHook: undefined, images: 0, attachments: 0, detachments: 0 };
  const tab = { id: 7, url: 'https://fixture.example/article', title: 'Fixture', width: 1000, height: 800 };
  const api = { tabs: { query: async () => [tab], async get() { await state.getHook?.(); return { ...tab }; }, onRemoved: event(), onUpdated: event() },
    debugger: { onDetach: event(), onEvent: event(), async attach() { state.attachments++; }, async detach() { state.detachments++; },
      async sendCommand(_target, method, params) {
        methods.push({ method, params });
        const override = await state.hook?.(method, params);
        if (override !== undefined) return override;
        if (method === 'Page.enable') return {};
        if (method === 'Emulation.setFocusEmulationEnabled') return {};
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: state.loader, url: tab.url } } };
        if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { clientWidth: 985, clientHeight: 800, scale: 1 } };
        if (method === 'Page.captureScreenshot') return { data: Buffer.from(`fixture-image-${++state.images}`).toString('base64') };
        if (method.startsWith('Input.')) return {};
        assert.fail(`Unexpected method: ${method}`);
      } } };
  const bridge = createChromeTabBridge({ commandTimeoutMs: options.bridgeTimeoutMs ?? 1000, pollTimeoutMs: 40, onStop: reason => stops.push(reason) });
  const client = createRelayTabClient({ chromeApi: api, commandTimeoutMs: options.commandTimeoutMs ?? 80, fetchImpl: (url, init) => {
    requests.push({ path: new URL(url).pathname, body: JSON.parse(init.body) });
    return fetch(url, { ...init, headers: { ...init.headers, Origin: origin } });
  } });
  t.after(async () => { await client.dispose(); await bridge.dispose(); });
  options.beforeConnect?.({ api, state, client, bridge });
  await client.connect((await bridge.begin()).code);
  return { bridge, client, api, state, tab, methods, requests, stops };
}

test('one renderer read failure retries only the read and returns a fresh bound image', async t => {
  const f = await fixture(t), before = await f.bridge.capture(); let failures = 0;
  f.state.hook = method => { if (method === 'Page.captureScreenshot' && failures++ === 0) throw new Error('Temporary rendering failure'); };
  const after = await f.bridge.capture();
  assert.notEqual(after.data, before.data);
  assert.equal(f.state.attachments, 1); assert.equal(f.state.detachments, 0);
  assert.equal(f.methods.some(c => c.method.startsWith('Input.')), false);
  assert.equal(f.client.status().state, 'connected');
});

test('exhausted capture failures pause the read without returning old pixels or disconnecting', async t => {
  const f = await fixture(t), before = await f.bridge.capture(); let failures = 0;
  f.state.hook = method => { if (method === 'Page.captureScreenshot') { failures++; throw new Error('Temporary rendering failure'); } };
  await assert.rejects(f.bridge.capture(), { code: 'chrome_read_unavailable' });
  assert.equal(failures, 3, 'read retries have a strict attempt limit');
  assert.equal(f.bridge.active(), true); assert.equal(f.state.detachments, 0);
  f.state.hook = undefined;
  const after = await f.bridge.capture(); assert.notEqual(after.data, before.data);
  assert.equal(f.state.attachments, 1);
});

test('missing frame, invalid image and stalled tabs lookup recover without a new connection', async t => {
  for (const mode of ['frame', 'image', 'tabs']) {
    const f = await fixture(t, { commandTimeoutMs: 25 }), late = deferred();
    if (mode === 'tabs') f.state.getHook = () => late.promise;
    else f.state.hook = method => method === (mode === 'frame' ? 'Page.getFrameTree' : 'Page.captureScreenshot') ? {} : undefined;
    await assert.rejects(f.bridge.capture(), { code: 'chrome_read_unavailable' });
    f.state.hook = undefined; f.state.getHook = undefined;
    const fresh = await f.bridge.capture();
    late.resolve(); await pause(20);
    assert.equal(f.bridge.active(), true); assert.ok(fresh.target.binding);
    assert.equal(f.state.attachments, 1); assert.equal(f.state.detachments, 0);
  }
});

test('late read completion after cancellation cannot satisfy the next capture', async t => {
  const f = await fixture(t, { commandTimeoutMs: 500 }), late = deferred(), started = deferred();
  f.state.hook = method => { if (method === 'Page.captureScreenshot') { started.resolve(); return late.promise; } };
  const abort = new AbortController(), capture = f.bridge.capture(abort.signal);
  await started.promise; abort.abort();
  await assert.rejects(capture, { code: 'chrome_read_unavailable' });
  f.state.hook = undefined;
  const next = f.bridge.capture();
  late.resolve({ data: Buffer.from('late-retired-image').toString('base64') });
  const fresh = await next;
  assert.equal(Buffer.from(fresh.data.split(',')[1], 'base64').toString().startsWith('fixture-image-'), true);
  assert.equal(f.bridge.active(), true); assert.equal(f.state.detachments, 0);
});

test('inspect rendering failure preserves viewing but never authorizes input using an earlier result', async t => {
  const f = await fixture(t), sourceId = f.bridge.target().id;
  f.state.hook = method => { if (method === 'Page.getLayoutMetrics') throw new Error('Renderer is swapping'); };
  await assert.rejects(f.bridge.inspect(sourceId), { code: 'chrome_read_unavailable' });
  assert.equal(f.methods.some(c => c.method.startsWith('Input.')), false);
  f.state.hook = undefined;
  assert.ok((await f.bridge.inspect(sourceId)).binding); assert.equal(f.bridge.active(), true);
});

test('public cross-origin navigation retains the exact tab but rejects old image coordinates', async t => {
  const f = await fixture(t), before = await f.bridge.capture(), source = f.bridge.target().id;
  f.tab.url = 'https://different.example/calculator'; f.state.loader = 'document-two';
  f.api.tabs.onUpdated.emit(7, { url: f.tab.url, status: 'loading' });
  f.api.debugger.onEvent.emit({ tabId: 7 }, 'Page.frameNavigated', { frame: { id: 'main', loaderId: f.state.loader, url: f.tab.url } });
  await assert.rejects(f.bridge.execute(before.target, { action: 'click', x: 500, y: 500 }), { code: 'chrome_target_changed' });
  assert.equal(f.methods.some(c => c.method.startsWith('Input.')), false);
  const after = await f.bridge.capture();
  await f.bridge.execute(after.target, { action: 'scroll', x: 500, y: 500, steps: -2 });
  assert.equal(f.bridge.target().id, source); assert.equal(f.state.attachments, 1);
});

test('navigation during a click interrupts remaining input while retaining read-only viewing', async t => {
  const f = await fixture(t), before = await f.bridge.capture();
  f.state.hook = (method, params) => {
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') {
      f.tab.url = 'https://different.example/next'; f.state.loader = 'document-two';
      f.api.tabs.onUpdated.emit(7, { url: f.tab.url });
    }
  };
  await assert.rejects(f.bridge.execute(before.target, { action: 'click', x: 500, y: 500 }), { code: 'chrome_input_interrupted' });
  assert.deepEqual(f.methods.filter(c => c.method.startsWith('Input.')).map(c => c.params.type), ['mousePressed']);
  assert.equal(f.bridge.active(), true); assert.ok((await f.bridge.capture()).target.binding);
  await assert.rejects(f.bridge.execute(before.target, { action: 'type', text: 'never replay' }));
  assert.equal(f.methods.some(c => c.method === 'Input.insertText'), false, 'the interrupted action invalidates its old image binding');
});

test('input failures are never retried or disguised as recoverable read failures', async t => {
  const f = await fixture(t), before = await f.bridge.capture(); let calls = 0;
  f.state.hook = method => { if (method === 'Input.insertText') { calls++; throw new Error('Input outcome is unknown'); } };
  await assert.rejects(f.bridge.execute(before.target, { action: 'type', text: 'one attempt' }));
  assert.equal(calls, 1); assert.equal(f.bridge.active(), false);
});

test('revoking an input receipt stops remaining events but keeps fresh viewing available', async t => {
  const f = await fixture(t), before = await f.bridge.capture(), pressed = deferred(), resume = deferred();
  f.state.hook = (method, params) => {
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') { pressed.resolve(); return resume.promise; }
  };
  const abort = new AbortController(), execution = f.bridge.execute(before.target, { action: 'click', x: 500, y: 500 }, abort.signal);
  await pressed.promise; abort.abort(); await assert.rejects(execution);
  assert.equal(f.bridge.active(), true, 'revoking control is independent of viewing');
  resume.resolve(); f.state.hook = undefined;
  assert.ok((await f.bridge.capture()).target.binding);
  assert.deepEqual(f.methods.filter(c => c.method.startsWith('Input.')).map(c => c.params.type), ['mousePressed']);
  assert.ok(f.requests.some(r => r.path === '/result' && r.body.error === 'action_revoked'));
  assert.equal(f.client.status().state, 'connected'); assert.equal(f.state.detachments, 0);
});

test('protected/local navigation and actual tab/debugger loss still revoke the share with fixed diagnostics', async t => {
  for (const reason of ['protected_target', 'tab_closed', 'debugger_detached']) {
    const f = await fixture(t);
    if (reason === 'protected_target') f.api.tabs.onUpdated.emit(7, { url: 'http://127.0.0.1/private' });
    if (reason === 'tab_closed') f.api.tabs.onRemoved.emit(7);
    if (reason === 'debugger_detached') f.api.debugger.onDetach.emit({ tabId: 7 });
    for (let n = 0; n < 100 && f.bridge.active(); n++) await pause(5);
    assert.equal(f.bridge.active(), false); assert.equal(f.client.status().state, 'idle');
    assert.equal(f.requests.find(r => r.path === '/disconnect').body.reason, reason);
    assert.equal(f.stops.at(-1).reason, reason);
  }
});

test('a restarted worker can adopt only this extension\'s surviving debugger attachment', async t => {
  const f = await fixture(t, { beforeConnect({ api, state }) {
    api.debugger.attach = async () => { state.attachments++; throw new Error('Another debugger is already attached to the tab with id: 7.'); };
  } });
  assert.equal(f.client.status().state, 'connected');
  assert.equal(f.methods[0].method, 'Page.getFrameTree', 'ownership is proven using a fixed read-only command');
  assert.equal(f.state.attachments, 1); assert.equal(f.state.detachments, 0);
  assert.ok((await f.bridge.capture()).target.binding);
  assert.equal(f.methods.some(c => c.method.startsWith('Input.')), false, 'worker recovery never restores or sends input');
  await f.client.disconnect(); assert.equal(f.state.detachments, 1, 'the newly owned attachment can be stopped normally');
});

test('a different debugger or policy denial is never detached or taken over', async t => {
  for (const failure of ['Another debugger is already attached to the tab with id: 7.', 'Screenshot capture is restricted by policy.']) {
    let state, commands = 0;
    await assert.rejects(fixture(t, { beforeConnect(f) {
      state = f.state;
      f.api.debugger.attach = async () => { throw new Error(failure); };
      f.api.debugger.sendCommand = async () => { commands++; throw new Error('Debugger is not attached to the tab with id: 7.'); };
    } }));
    assert.equal(commands, failure.startsWith('Another debugger') ? 1 : 0);
    assert.equal(state.detachments, 0);
  }
});

test('a canceled ownership probe cannot take over or detach a newer connection', async t => {
  const entered = deferred(), resume = deferred(); let controlled, probes = 0;
  const original = fixture(t, { commandTimeoutMs: 1000, beforeConnect(f) {
    controlled = f;
    f.api.debugger.attach = async () => { f.state.attachments++; throw new Error('Another debugger is already attached to the tab with id: 7.'); };
    f.state.hook = method => {
      if (method === 'Page.getFrameTree' && probes++ === 0) { entered.resolve(); return resume.promise; }
    };
  } });
  const canceled = assert.rejects(original, { code: 'disconnected' });
  await entered.promise;
  const stopping = controlled.client.disconnect();
  const invitation = await controlled.bridge.begin();
  const replacement = controlled.client.connect(invitation.code);
  resume.resolve(); await stopping; await canceled; await replacement;
  assert.equal(controlled.client.status().state, 'connected');
  assert.equal(controlled.state.attachments, 2); assert.equal(controlled.state.detachments, 0);
  assert.ok((await controlled.bridge.capture()).target.binding);
});
