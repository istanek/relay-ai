import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createHmac } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { createChromeTabBridge } from '../electron/chrome-tab-bridge.js';
import { createChromeTabTrustStore } from '../electron/chrome-tab-trust.js';
import { createRelayTabClient, allowedPage, parsePairCode, connectionErrorMessage, jpegSize } from '../extensions/relay-tab/client.js';

const origin = `chrome-extension://${'a'.repeat(32)}`;
const rememberedToken = 't'.repeat(42) + 's';
const rememberedNonce = Buffer.alloc(32, 2).toString('base64url');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate) { for (let n = 0; n < 100; n++) { if (predicate()) return; await pause(5); } assert.fail('State did not settle'); }
function event() { const handlers = new Set(); return { addListener: fn => handlers.add(fn), removeListener: fn => handlers.delete(fn), emit: (...args) => { for (const fn of handlers) fn(...args); } }; }
function chromeFixture() {
  const commands = [], attachments = [], detachments = [], queries = [];
  const state = { tab: { id: 7, windowId: 1, active: true, url: 'https://fixture.example/form', title: 'Already signed in', width: 1000, height: 800 }, loader: 'loaded-document', width: 985, height: 800, scale: 1, zoom: 1, offsetX: 0, offsetY: 0, pageY: 0, hook: null };
  const api = {
    runtime: { id: 'a'.repeat(32) },
    tabs: { onRemoved: event(), onUpdated: event(), onActivated: event(), onAttached: event(), async query(options) { queries.push(options); return [state.tab]; }, async get(id) { assert.equal(id, 7); return { ...state.tab }; } },
    debugger: { onDetach: event(), onEvent: event(), async attach(target, version) { attachments.push({ target, version }); }, async detach(target) { detachments.push(target); },
      async sendCommand(target, method, params) {
        assert.deepEqual(target, { tabId: 7 }); commands.push({ method, params });
        const override = state.hook ? await state.hook(method, params) : undefined;
        if (override !== undefined) return override;
        if (method === 'Page.enable') return {};
        if (method === 'Emulation.setFocusEmulationEnabled') { state.rendering = params.enabled; return {}; }
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main-frame', loaderId: state.loader, url: state.tab.url } } };
        if (method === 'Page.getLayoutMetrics') return { cssVisualViewport: { clientWidth: state.width, clientHeight: state.height, scale: state.scale, zoom: state.zoom, offsetX: state.offsetX, offsetY: state.offsetY, pageY: state.pageY } };
        if (method === 'Page.captureScreenshot') return { data: '/9j/2Q==' };
        if (method === 'Input.dispatchMouseEvent') { if (params.type === 'mouseWheel') state.pageY += params.deltaY; return {}; }
        if (['Input.insertText', 'Input.dispatchKeyEvent'].includes(method)) return {};
        assert.fail(`Unexpected CDP method: ${method}`);
      } },
  };
  return { api, commands, attachments, detachments, queries, state };
}
function pairingStorage(initial) {
  const values = initial ? structuredClone(initial) : {}, writes = [], levels = [];
  let beforeSet;
  return { values, writes, levels, set beforeSet(value) { beforeSet = value; }, api: {
    async setAccessLevel(value) { levels.push(value); },
    async get(key) { return { [key]: structuredClone(values[key]) }; },
    async set(value) { if (beforeSet) await beforeSet(); Object.assign(values, structuredClone(value)); writes.push(structuredClone(value)); },
    async remove(key) { delete values[key]; writes.push({ removed: key }); },
  } };
}
function rememberedTransport(options = {}) {
  const requests = [];
  return { requests, fetch: async (url, init) => {
    const path = new URL(url).pathname, body = JSON.parse(init.body);
    requests.push({ path, body, headers: init.headers });
    if (options.beforeFetch) await options.beforeFetch(path, body);
    if (path === '/pair') return Response.json({ token: 's'.repeat(43), trustToken: rememberedToken });
    if (path === '/proof') return Response.json({ nonce: rememberedNonce, proof: options.proof ? await options.proof(body, url) : serverProof(body.challenge, Number(new URL(url).port), origin, rememberedNonce, body.purpose) });
    if (path === '/reconnect') return Response.json({ token: 'r'.repeat(43) });
    if (path === '/poll') return new Promise((_resolve, reject) => {
      if (init.signal.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
      init.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    });
    return Response.json({ ok: true });
  } };
}
function serverProof(challenge, port, proofOrigin = origin, nonce = rememberedNonce, purpose = 'connect', side = 'server') {
  const key = createHash('sha256').update(proofOrigin).update('\0').update(Buffer.from(rememberedToken, 'base64url')).digest();
  return createHmac('sha256', key).update(JSON.stringify([`relay-tab-${side}-v1`, proofOrigin, port, challenge, nonce, purpose])).digest('base64url');
}
async function setup(t, options = {}) {
  const fixture = chromeFixture(), requests = [];
  if (options.hook) fixture.state.hook = options.hook;
  options.beforeConnect?.(fixture);
  const bridge = createChromeTabBridge({ commandTimeoutMs: 2000, pollTimeoutMs: 40 });
  const transport = async (url, init) => {
    requests.push({ path: new URL(url).pathname, body: JSON.parse(init.body) });
    if (options.beforeFetch) await options.beforeFetch(url, init, fixture, bridge);
    return fetch(url, { ...init, headers: { ...init.headers, Origin: origin } });
  };
  const client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl: transport, commandTimeoutMs: options.commandTimeoutMs ?? 200, ...(options.scaleImage ? { scaleImage: options.scaleImage } : {}) });
  t.after(async () => { await client.dispose(); bridge.dispose(); });
  const pairing = await bridge.begin(); await client.connect(pairing.code);
  return { ...fixture, client, bridge, requests };
}
/** A JPEG that is only a header: SOI, JFIF, a baseline frame header of this size, EOI. Enough for jpegSize. */
function jpegHeader(width, height) {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xd9]).toString('base64');
}

test('existing chosen tab stays selected, authenticated state is untouched, and only fixed CDP input is sent', async t => {
  const f = await setup(t);
  assert.deepEqual(f.queries, [{ active: true, currentWindow: true }]);
  assert.deepEqual(f.attachments, [{ target: { tabId: 7 }, version: '1.3' }]);
  assert.equal(f.client.status().state, 'connected');
  const target = await f.bridge.inspect(f.bridge.target().id);
  const initialActions = f.commands.filter(x => x.method.startsWith('Input.')); assert.equal(initialActions.length, 0, 'connecting and inspecting never sends input');
  await f.bridge.execute(target, { action: 'scroll', x: 500, y: 500, steps: -2 });
  assert.equal(f.state.pageY, 240);
  // The scroll moved the page under every coordinate taken before it. The scroll position is now part of the
  // binding, so a click aimed from the pre-scroll image is refused before any input instead of landing elsewhere.
  await assert.rejects(f.bridge.execute(target, { action: 'click', x: 500, y: 250 }), /changed since the observed image\. No input was sent/);
  const scrolled = await f.bridge.inspect(f.bridge.target().id);
  await f.bridge.execute(scrolled, { action: 'click', x: 500, y: 250 });
  await f.bridge.execute(scrolled, { action: 'type', text: '123,45 $(literal)' });
  await f.bridge.execute(scrolled, { action: 'key', key: 'Enter' });
  const inputs = f.commands.filter(x => x.method.startsWith('Input.'));
  assert.equal(inputs.length, 6);
  assert.deepEqual(inputs[1], { method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x: 499.5, y: 199.75, button: 'left', clickCount: 1 } });
  assert.equal(inputs[3].params.text, '123,45 $(literal)');
  assert.equal(f.requests.filter(r => r.path === '/authorize').length, 6, 'each input subevent must be authorized while still pending');
  assert.equal((await f.bridge.capture()).data, 'data:image/jpeg;base64,/9j/2Q==');
  assert.equal(f.commands.filter(x => x.method === 'Page.captureScreenshot').length, 1, 'captures request fresh pixels');
  assert.equal(f.commands.some(x => /navigate|bringToFront|Cookie|Runtime|Target|activate/i.test(x.method)), false);
});

test('connecting from the extension install page explains the required tab and leaves the pairing code usable', async t => {
  const fixture = chromeFixture(), bridge = createChromeTabBridge({ pollTimeoutMs: 40 });
  let requests = 0;
  const client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl: (url, init) => {
    requests++;
    return fetch(url, { ...init, headers: { ...init.headers, Origin: origin } });
  } });
  t.after(async () => { await client.dispose(); bridge.dispose(); });
  const { code } = await bridge.begin();
  fixture.state.tab.url = 'chrome://extensions/';
  await assert.rejects(client.connect(code), cause => {
    assert.equal(cause.code, 'unsupported_page');
    assert.match(connectionErrorMessage(cause), /Open a normal website in Chrome/);
    assert.match(connectionErrorMessage(cause), /extensions page/);
    return true;
  });
  assert.equal(requests, 0, 'unsupported page never contacts Relay');
  assert.equal(fixture.attachments.length, 0, 'unsupported page never attaches debugger');
  assert.equal(bridge.status().state, 'pairing');
  assert.match(client.status().error, /extensions page/, 'reopening the popup retains the actionable explanation');
  fixture.state.tab.url = 'https://fixture.example/form';
  await client.connect(code);
  assert.equal(client.status().state, 'connected', 'same unexpired code works after selecting a website');
});

test('connection feedback never reflects browser diagnostics, URLs or pairing secrets', () => {
  const secretDiagnostic = 'private-url-and-pairing-secret';
  for (const code of ['unsupported_page', 'invalid_code', 'unsupported_viewport', 'target_changed', 'connection_failed', 'disconnected', 'operation_timeout', secretDiagnostic, undefined, 'toString']) {
    const message = connectionErrorMessage({ code, message: secretDiagnostic });
    assert.equal(typeof message, 'string');
    assert.ok(message.length > 20);
    assert.equal(message.includes(secretDiagnostic), false);
  }
  assert.match(connectionErrorMessage({ code: 'invalid_code' }), /complete pairing code/);
});

test('a click can navigate within the chosen origin and fresh image bindings continue without pairing', async t => {
  const f = await setup(t), initialSource = f.bridge.target().id;
  const before = await f.bridge.capture();
  f.state.hook = async (method, params) => {
    if (method !== 'Input.dispatchMouseEvent' || params.type !== 'mouseReleased') return;
    f.state.hook = null; f.state.loader = 'loans-document'; f.state.tab.url = 'https://fixture.example/loans';
    f.api.tabs.onUpdated.emit(7, { status: 'loading', url: f.state.tab.url });
    f.api.debugger.onEvent.emit({ tabId: 7 }, 'Page.frameNavigated', { frame: { id: 'main-frame', loaderId: f.state.loader, url: f.state.tab.url } });
  };
  assert.deepEqual(await f.bridge.execute(before.target, { action: 'click', x: 497, y: 77 }), { executed: true });
  assert.equal(f.bridge.active(), true); assert.equal(f.bridge.target().id, initialSource);
  const after = await f.bridge.capture();
  await assert.rejects(f.bridge.execute(before.target, { action: 'type', text: '600000' }), { code: 'chrome_target_changed' });
  assert.equal(f.commands.filter(command => command.method === 'Input.insertText').length, 0, 'old observation never types into a different document');
  await f.bridge.execute(after.target, { action: 'type', text: '600000' });
  assert.equal(f.commands.filter(command => command.method === 'Input.insertText').length, 1);
  f.state.tab.url += '#calculator';
  f.api.debugger.onEvent.emit({ tabId: 7 }, 'Page.navigatedWithinDocument', { frameId: 'main-frame', url: f.state.tab.url });
  const sameDocument = await f.bridge.capture();
  await f.bridge.execute(sameDocument.target, { action: 'scroll', x: 500, y: 500, steps: -2 });
  assert.equal(f.client.status().state, 'connected'); assert.equal(f.attachments.length, 1);
});

test('capture binds a stable page after a read-only navigation race', async t => {
  const f = await setup(t); let captures = 0;
  f.state.hook = async method => { if (method === 'Page.captureScreenshot' && ++captures === 1) f.state.loader = 'new-document'; };
  const frame = await f.bridge.capture();
  assert.equal(captures, 2, 'only read-only capture is retried');
  await f.bridge.execute(frame.target, { action: 'type', text: '42' });
  assert.equal(f.commands.filter(command => command.method === 'Input.insertText').length, 1);
});

test('a high-DPI frame is scaled whole to 1600 px; one still too large is named and keeps the tab connected', async t => {
  // A 3840 px capture of an image-heavy page passed the 2 MB limit and paused sharing as read_unavailable (audit,
  // 2026-10-21). Scaling the whole image keeps coordinates 0..1000 on the same viewport; nothing is clipped.
  assert.deepEqual(jpegSize(Buffer.from(jpegHeader(3840, 2160), 'base64')), { width: 3840, height: 2160 });
  assert.equal(jpegSize(Buffer.from('/9j/2Q==', 'base64')), null, 'no frame header: nothing to scale');
  const scaled = [];
  let output = jpegHeader(1600, 900);
  const f = await setup(t, { scaleImage: async (data, width, height) => { scaled.push({ data, width, height }); return output; } });
  f.state.hook = async method => method === 'Page.captureScreenshot' ? { data: jpegHeader(3840, 2160) } : undefined;
  const frame = await f.bridge.capture();
  assert.deepEqual(scaled, [{ data: jpegHeader(3840, 2160), width: 3840, height: 2160 }]);
  assert.equal(frame.data, `data:image/jpeg;base64,${jpegHeader(1600, 900)}`);
  await f.bridge.execute(frame.target, { action: 'click', x: 500, y: 500 });
  const click = f.commands.find(command => command.method === 'Input.dispatchMouseEvent');
  assert.deepEqual([click.params.x, click.params.y], [499.5, 399.5], 'the click still maps onto the CSS viewport');
  f.state.hook = async method => method === 'Page.captureScreenshot' ? { data: jpegHeader(1600, 900) } : undefined;
  await f.bridge.capture();
  assert.equal(scaled.length, 1, 'a frame already within 1600 px is sent as captured');
  f.state.hook = async method => method === 'Page.captureScreenshot' ? { data: jpegHeader(3840, 2160) } : undefined;
  output = 'A'.repeat(2_000_000);
  const screenshots = f.commands.filter(command => command.method === 'Page.captureScreenshot').length;
  await assert.rejects(f.bridge.capture(), error => error.code === 'chrome_read_unavailable' && error.reason === 'image_too_large');
  assert.equal(f.commands.filter(command => command.method === 'Page.captureScreenshot').length, screenshots + 1, 'the same page is not captured three times');
  assert.equal(f.bridge.active(), true, 'an oversized frame pauses viewing; it does not disconnect the tab');
  output = null;
  f.state.hook = async method => method === 'Page.captureScreenshot' ? { data: jpegHeader(3840, 2160) } : undefined;
  assert.equal((await f.bridge.capture()).data, `data:image/jpeg;base64,${jpegHeader(3840, 2160)}`, 'a worker that cannot scale sends the frame within the limit');
});

test('navigation between input subevents stops uncertain input while preserving viewing', async t => {
  const f = await setup(t), target = (await f.bridge.capture()).target;
  f.state.hook = async (method, params) => { if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') f.state.loader = 'new-document'; };
  await assert.rejects(f.bridge.execute(target, { action: 'click', x: 500, y: 500 }), { code: 'chrome_input_interrupted' });
  assert.equal(f.bridge.active(), true);
  assert.deepEqual(f.commands.filter(command => command.method.startsWith('Input.')).map(command => command.params.type), ['mousePressed']);
});

test('an action that scrolls the page itself completes; only the next action needs a new observation', async t => {
  // PageDown, or Tab to a field below the fold, scrolls the page during its own keyDown. 0.3.5 first bound the scroll
  // position on every subevent, so the keyUp found a "changed" page and the whole session ended (review, 2026-10-20).
  for (const key of ['PageDown', 'Tab']) {
    const f = await setup(t), target = await f.bridge.inspect(f.bridge.target().id);
    f.state.hook = async (method, params) => { if (method === 'Input.dispatchKeyEvent' && params.type === 'keyDown') f.state.pageY += 600; };
    assert.deepEqual(await f.bridge.execute(target, { action: 'key', key }), { executed: true });
    assert.deepEqual(f.commands.filter(x => x.method === 'Input.dispatchKeyEvent').map(x => x.params.type), ['keyDown', 'keyUp'], `${key}: the release is sent`);
    assert.equal(f.bridge.active(), true, `${key}: the session stays connected`);
    // The page under the old image has moved, so that image may no longer aim anything.
    f.state.hook = null;
    await assert.rejects(f.bridge.execute(target, { action: 'click', x: 500, y: 250 }), { code: 'chrome_target_changed' });
    assert.equal(f.commands.filter(x => x.method === 'Input.dispatchMouseEvent').length, 0, 'no input from the pre-scroll image');
    await f.bridge.execute(await f.bridge.inspect(f.bridge.target().id), { action: 'click', x: 500, y: 250 });
  }
  // A focus that scrolls between press and release is the same: the click finishes.
  const f = await setup(t), target = await f.bridge.inspect(f.bridge.target().id);
  f.state.hook = async (method, params) => { if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') f.state.pageY += 300; };
  assert.deepEqual(await f.bridge.execute(target, { action: 'click', x: 500, y: 900 }), { executed: true });
  assert.deepEqual(f.commands.filter(x => x.method === 'Input.dispatchMouseEvent').map(x => x.params.type), ['mousePressed', 'mouseReleased']);
  assert.equal(f.bridge.active(), true);
});

test('the shared tab keeps rendering while Relay covers Chrome, only while it is the active tab of its window', async t => {
  // 2026-10-20: with Relay in front, Chrome treated the covered window as hidden and stopped rendering; a wheel then
  // never left Chrome (operation_timeout) and screenshots stalled. Focus emulation keeps the shared page rendering.
  const f = await setup(t);
  const emulation = () => f.commands.filter(x => x.method === 'Emulation.setFocusEmulationEnabled').map(x => x.params.enabled);
  const switchTo = async (active, event = { tabId: active ? 7 : 8, windowId: 1 }) => { f.state.tab.active = active; f.api.tabs.onActivated.emit(event); await pause(20); };
  assert.deepEqual(emulation(), [true]);
  assert.ok(f.commands.findIndex(x => x.method === 'Emulation.setFocusEmulationEnabled') < f.commands.findIndex(x => x.method === 'Page.getFrameTree'), 'before the first read');
  // A new document can land in a new renderer: asserted again.
  f.state.tab.url = 'https://fixture.example/next'; f.state.loader = 'next-document';
  f.api.debugger.onEvent.emit({ tabId: 7 }, 'Page.frameNavigated', { frame: { id: 'main-frame', loaderId: f.state.loader, url: f.state.tab.url } });
  await until(() => emulation().length === 2);
  // A switch in another window leaves the shared tab active in its own: nothing changes.
  await switchTo(true, { tabId: 30, windowId: 2 });
  assert.deepEqual(emulation(), [true, true]);
  // Another tab in its window: released (Chrome can hang a screenshot of a focus-emulated background tab); back: on.
  await switchTo(false);
  assert.deepEqual(emulation(), [true, true, false]);
  await switchTo(true);
  assert.deepEqual(emulation(), [true, true, false, true]);
  // Dragged into another window where it is not the active tab: judged by where it is now.
  f.state.tab.active = false; f.api.tabs.onAttached.emit(7, { newWindowId: 3, newPosition: 1 }); await pause(20);
  assert.deepEqual(emulation(), [true, true, false, true, false]);
  await switchTo(true, { tabId: 7, windowId: 3 });
  assert.equal(f.state.rendering, true);
  // Away and straight back while a navigation re-asserts it: Chrome ends where the user is, and Relay knows it.
  f.state.loader = 'third-document';
  f.api.debugger.onEvent.emit({ tabId: 7 }, 'Page.frameNavigated', { frame: { id: 'main-frame', loaderId: f.state.loader, url: f.state.tab.url } });
  f.state.tab.active = false; f.api.tabs.onActivated.emit({ tabId: 8, windowId: 3 });
  f.state.tab.active = true; f.api.tabs.onActivated.emit({ tabId: 7, windowId: 3 });
  await pause(30);
  assert.equal(f.state.rendering, true);
  await f.bridge.execute(await f.bridge.inspect(f.bridge.target().id), { action: 'scroll', x: 500, y: 500, steps: -1 });
  assert.equal(f.commands.filter(x => x.method === 'Input.dispatchMouseEvent').length, 1, 'still rendering, so a real wheel');
  assert.equal(f.bridge.active(), true);
  assert.equal(f.commands.some(x => /bringToFront|activate/i.test(x.method)), false, 'Chrome is never raised above Relay');
});

test('a navigation while the user switches away cannot leave a background tab focus-emulated', async t => {
  // Review, 2026-10-20: the navigation re-assert used to overwrite the user's newer wish ("off"), leaving emulation on a
  // background tab - the crbug.com/377715191 screenshot-hang state - with Relay believing it rendered.
  const f = await setup(t);
  f.state.hook = async method => { if (method === 'Emulation.setFocusEmulationEnabled') await pause(30); };
  f.state.tab.active = false; f.api.tabs.onActivated.emit({ tabId: 8, windowId: 1 });
  await pause(10);
  f.state.loader = 'redirected-document';
  f.api.debugger.onEvent.emit({ tabId: 7 }, 'Page.frameNavigated', { frame: { id: 'main-frame', loaderId: f.state.loader, url: f.state.tab.url } });
  await pause(120);
  assert.equal(f.state.rendering, false, 'Chrome ends with emulation off');
  assert.deepEqual(f.commands.filter(x => x.method === 'Emulation.setFocusEmulationEnabled').map(x => x.params.enabled), [true, false]);
});

test("a switch during a scroll's authorization still avoids the wheel; an unknown emulation state is never trusted", async t => {
  let switchDuringAuthorization = false;
  const f = await setup(t, { beforeFetch: async (url, _init, fixture) => {
    if (!switchDuringAuthorization || new URL(url).pathname !== '/authorize') return;
    switchDuringAuthorization = false;
    fixture.state.tab.active = false; fixture.api.tabs.onActivated.emit({ tabId: 8, windowId: 1 });
    await pause(20);
  } });
  f.state.hook = async method => {
    if (method === 'Page.createIsolatedWorld') return { executionContextId: 31 };
    if (method === 'Runtime.evaluate') return { result: { value: true } };
    if (method === 'Emulation.setFocusEmulationEnabled' && f.state.refuse) throw new Error('Not now');
  };
  switchDuringAuthorization = true;
  await f.bridge.execute(await f.bridge.inspect(f.bridge.target().id), { action: 'scroll', x: 500, y: 500, steps: -2 });
  assert.equal(f.commands.some(x => x.method === 'Input.dispatchMouseEvent'), false, 'decided after the switch: no wheel');
  assert.equal(f.commands.filter(x => x.method === 'Runtime.evaluate').length, 1);
  // Chrome refuses to switch it back on: its state is unknown, so the next scroll still avoids the wheel...
  f.state.refuse = true; f.state.tab.active = true; f.api.tabs.onActivated.emit({ tabId: 7, windowId: 1 }); await pause(20);
  await f.bridge.execute(await f.bridge.inspect(f.bridge.target().id), { action: 'scroll', x: 500, y: 500, steps: -2 });
  assert.equal(f.commands.some(x => x.method === 'Input.dispatchMouseEvent'), false);
  // ...and the next wish is sent again rather than assumed.
  f.state.refuse = false; f.api.tabs.onActivated.emit({ tabId: 7, windowId: 1 }); await pause(20);
  assert.equal(f.state.rendering, true);
  await f.bridge.execute(await f.bridge.inspect(f.bridge.target().id), { action: 'scroll', x: 500, y: 500, steps: -2 });
  assert.equal(f.commands.filter(x => x.method === 'Input.dispatchMouseEvent').length, 1);
  // A failed "off" leaves Chrome's state unknown too: the next "off" is sent, not skipped as already done.
  f.state.refuse = true; f.state.tab.active = false; f.api.tabs.onActivated.emit({ tabId: 8, windowId: 1 }); await pause(20);
  f.state.refuse = false; f.api.tabs.onActivated.emit({ tabId: 9, windowId: 1 }); await pause(20);
  assert.equal(f.state.rendering, false, 'emulation really ends on the background tab');
});

test('a tab that is no longer active when connecting finishes is not focus-emulated', async t => {
  const f = await setup(t, { beforeConnect: fixture => { fixture.state.tab.active = false; } });
  assert.deepEqual(f.commands.filter(x => x.method === 'Emulation.setFocusEmulationEnabled').map(x => x.params.enabled), [false]);
  assert.notEqual(f.state.rendering, true);
});

test('the isolated-world scroll moves what a wheel at that point would move', () => {
  // Runs the exact function the extension sends, against a small DOM model: innermost element that can still move that
  // way, chaining outward at its end, the page last; instant, so nothing waits for a frame.
  const source = readFileSync(new URL('../extensions/relay-tab/client.js', import.meta.url), 'utf8');
  const scrollAt = source.match(/const scrollAt = `([\s\S]*?)`;/)[1];
  const element = (name, overflowY, scrollHeight, clientHeight, parentElement) => ({ name, overflowY, scrollHeight, clientHeight, scrollTop: 0, parentElement, calls: [],
    scrollBy(options) { this.calls.push(options); this.scrollTop = Math.max(0, Math.min(this.scrollHeight - this.clientHeight, this.scrollTop + options.top)); } });
  const run = (hit, root, deltaY) => runInNewContext(`(${scrollAt})(10, 20, ${deltaY})`, {
    document: { scrollingElement: root, documentElement: root, elementFromPoint: (x, y) => { assert.deepEqual([x, y], [10, 20]); return hit; } },
    getComputedStyle: e => ({ overflowY: e.overflowY }) });
  const root = element('root', 'visible', 5000, 800, null);
  const panel = element('panel', 'auto', 1200, 300, root);
  const text = element('text', 'visible', 20, 20, panel);
  assert.equal(run(text, root, 240), true); assert.equal(panel.scrollTop, 240); assert.equal(root.scrollTop, 0, 'the panel under the point, not the page');
  assert.deepEqual({ ...panel.calls[0] }, { top: 240, left: 0, behavior: 'instant' });
  panel.scrollTop = 900;
  assert.equal(run(text, root, 240), true); assert.equal(root.scrollTop, 240, 'a panel at its end passes the scroll on');
  assert.equal(run(text, root, -240), true); assert.equal(panel.scrollTop, 660, 'upwards the panel can move again');
  const clipped = element('clipped', 'hidden', 900, 300, root);
  assert.equal(run(clipped, root, 240), true); assert.equal(clipped.scrollTop, 0, 'overflow hidden is not scrolled'); assert.equal(root.scrollTop, 480);
  assert.equal(run(null, root, -1000), true); assert.equal(root.scrollTop, 0, 'nothing under the point: the page');
  assert.equal(run(null, root, -240), false, 'already at the top: reports that nothing moved');
});

test('without rendering, a scroll moves what the wheel would have moved, from an isolated world, with no wheel sent', async t => {
  // A background tab, or a Chrome that refuses focus emulation: a wheel would wait for a frame that never comes.
  for (const variant of ['background tab', 'emulation refused']) {
    const refuse = async method => { if (method === 'Emulation.setFocusEmulationEnabled') throw new Error('Not supported'); };
    const f = await setup(t, variant === 'emulation refused' ? { hook: refuse } : {});
    const emulations = () => f.commands.filter(x => x.method === 'Emulation.setFocusEmulationEnabled').length;
    assert.equal(f.client.status().state, 'connected', `${variant}: connecting does not depend on it`);
    if (variant === 'background tab') { f.state.tab.active = false; f.api.tabs.onActivated.emit({ tabId: 8, windowId: 1 }); }
    await until(() => emulations() === (variant === 'background tab' ? 2 : 1));
    await pause(5);
    const target = await f.bridge.inspect(f.bridge.target().id);
    const evaluated = [];
    f.state.hook = async (method, params) => {
      if (method === 'Page.createIsolatedWorld') { assert.equal(params.frameId, 'main-frame'); return { executionContextId: 31 }; }
      if (method === 'Runtime.evaluate') { evaluated.push(params); f.state.pageY += 240; return { result: { value: true } }; }
    };
    assert.deepEqual(await f.bridge.execute(target, { action: 'scroll', x: 500, y: 500, steps: -2 }), { executed: true });
    assert.equal(f.commands.some(x => x.method === 'Input.dispatchMouseEvent'), false, `${variant}: no wheel was sent`);
    assert.equal(evaluated.length, 1);
    assert.equal(evaluated[0].contextId, 31, 'in the isolated world, never the page world');
    assert.match(evaluated[0].expression, /scrollBy\(\{ top: deltaY, left: 0, behavior: 'instant' \}\)/);
    assert.match(evaluated[0].expression, /\)\(499\.5, 399\.5, 240\)$/, 'at the observed point, wheel direction and distance');
    assert.equal(f.state.pageY, 240);
    assert.equal(f.requests.filter(r => r.path === '/authorize').length, 1, 'authorized like any input');
    assert.equal(f.bridge.active(), true);
  }
});

test('a screenshot that stalls is requested a second time instead of failing the read', async t => {
  // Chrome 155 with a minimized window: one screenshot stalls until the next one is requested.
  const f = await setup(t, { commandTimeoutMs: 1500 });
  let shots = 0, releaseFirst;
  f.state.hook = async method => {
    if (method !== 'Page.captureScreenshot' || ++shots > 1) return;
    await new Promise(resolve => { releaseFirst = resolve; });
  };
  const started = Date.now(), frame = await f.bridge.capture();
  assert.equal(frame.data, 'data:image/jpeg;base64,/9j/2Q==');
  assert.equal(shots, 2, 'a second request after the first stalled');
  assert.ok(Date.now() - started < 1400, 'well inside the command limit');
  releaseFirst();
  assert.equal(f.bridge.active(), true);
  // A screenshot that answers in time is never doubled.
  f.state.hook = null;
  await f.bridge.capture();
  assert.equal(f.commands.filter(x => x.method === 'Page.captureScreenshot').length, 3);
});

test('a capture taken while the page is scrolling is retried by Relay without pausing the share or ending the session', async t => {
  // The image and its binding must agree, so a scroll during the capture still fails the capture. It must fail as a
  // moving page (chrome_frame_changed, retried with the share and its control grant kept by lib/integrations/screenRoute.ts), not as
  // an unreadable tab (chrome_read_unavailable, which pauses the share and revokes control) - review, 2026-10-20.
  const f = await setup(t);
  f.state.hook = async method => { if (method === 'Page.captureScreenshot') f.state.pageY += 40; };
  await assert.rejects(f.bridge.capture(), { code: 'chrome_frame_changed' });
  assert.equal(f.commands.filter(x => x.method === 'Page.captureScreenshot').length, 3, 'the extension still tried three times');
  assert.equal(f.bridge.active(), true); assert.equal(f.client.status().state, 'connected');
  // A page that changed document during the capture keeps the old, pausing report.
  f.state.hook = async method => { if (method === 'Page.captureScreenshot') f.state.loader = `document-${f.commands.length}`; };
  await assert.rejects(f.bridge.capture(), { code: 'chrome_read_unavailable' });
  // Once the page settles, the next capture binds it.
  f.state.hook = null;
  const frame = await f.bridge.capture();
  assert.equal(frame.target.scrollBound, true);
  await f.bridge.execute(frame.target, { action: 'click', x: 500, y: 500 });
});

test('page/zoom/viewport changes reject old observations without disconnecting or sending input', async t => {
  for (const change of ['width', 'zoom']) {
    const f = await setup(t); const target = await f.bridge.inspect(f.bridge.target().id);
    f.state[change]++;
    await assert.rejects(f.bridge.execute(target, { action: 'click', x: 500, y: 500 }), /document or viewport changed/);
    assert.equal(f.commands.some(x => x.method.startsWith('Input.')), false);
    assert.equal(f.bridge.active(), true);
    const fresh = await f.bridge.capture();
    await f.bridge.execute(fresh.target, { action: 'click', x: 500, y: 500 });
  }
  const f = await setup(t); const target = await f.bridge.inspect(f.bridge.target().id);
  f.state.scale = 2; f.state.offsetX = 4;
  await assert.rejects(f.bridge.execute(target, { action: 'click', x: 500, y: 500 }), /could not complete/);
  assert.equal(f.commands.some(x => x.method.startsWith('Input.')), false, 'unsupported pinch zoom does not guess coordinates');
});

test('normalized screenshot coordinates include scrollbar extent and divide out normal browser zoom', async t => {
  const f = await setup(t); f.state.zoom = 1.25; f.state.width = 788; f.state.height = 640;
  const target = await f.bridge.inspect(f.bridge.target().id);
  await f.bridge.execute(target, { action: 'click', x: 990, y: 500 });
  const input = f.commands.find(x => x.method === 'Input.dispatchMouseEvent');
  assert.equal(input.params.x, .99 * (1000 / 1.25 - 1));
  assert.equal(input.params.y, .5 * (800 / 1.25 - 1));
});

test('protected navigation, closing and debugger detachment revoke the selected tab', async t => {
  for (const mode of ['navigation', 'same-document', 'protected', 'close', 'detach']) {
    const f = await setup(t);
    f.api.tabs.onRemoved.emit(99); f.api.debugger.onDetach.emit({ tabId: 99 });
    assert.equal(f.client.status().state, 'connected');
    if (mode === 'navigation') f.api.debugger.onEvent.emit({ tabId: 7 }, 'Page.frameNavigated', { frame: { id: 'main-frame', loaderId: 'new', url: 'http://127.0.0.1/' } });
    if (mode === 'same-document') f.api.debugger.onEvent.emit({ tabId: 7 }, 'Page.navigatedWithinDocument', { frameId: 'main-frame', url: 'chrome://settings' });
    if (mode === 'protected') f.api.tabs.onUpdated.emit(7, { url: 'chrome://settings' });
    if (mode === 'close') f.api.tabs.onRemoved.emit(7);
    if (mode === 'detach') f.api.debugger.onDetach.emit({ tabId: 7 });
    assert.equal(f.client.status().state, 'idle');
    await until(() => !f.bridge.active());
    await assert.rejects(f.bridge.capture(), /connection ended/);
  }
});

test('Stop between click press and release prevents the queued release and all later input', async t => {
  let count = 0;
  const f = await setup(t, { beforeFetch(url, _init, _fixture, bridge) {
    if (new URL(url).pathname === '/authorize' && ++count === 2) bridge.reset();
  } });
  const target = await f.bridge.inspect(f.bridge.target().id);
  await assert.rejects(f.bridge.execute(target, { action: 'click', x: 500, y: 500 }), /connection ended/);
  await until(() => f.client.status().state === 'idle');
  const inputs = f.commands.filter(x => x.method.startsWith('Input.'));
  assert.equal(inputs.length, 1); assert.equal(inputs[0].params.type, 'mousePressed');
  assert.equal(f.attachments.length, 1, 'no automatic reconnection/retry');
});

test('source navigation while an operation awaits authorization sends no input', async t => {
  const f = await setup(t, { beforeFetch(url, _init, fixture) {
    if (new URL(url).pathname === '/authorize') { fixture.state.loader = 'replacement'; fixture.api.tabs.onUpdated.emit(7, { status: 'loading' }); }
  } });
  const target = await f.bridge.inspect(f.bridge.target().id);
  await assert.rejects(f.bridge.execute(target, { action: 'type', text: '42' }));
  assert.equal(f.commands.some(x => x.method.startsWith('Input.')), false);
  assert.equal(f.bridge.active(), true, 'same-origin navigation leaves viewing available');
});

test('late attach cleanup finishes before reconnecting the same tab and cannot detach the replacement', async t => {
  const fixture = chromeFixture(), bridge = createChromeTabBridge({ commandTimeoutMs: 1000, pollTimeoutMs: 40 });
  let release;
  fixture.api.debugger.attach = async (target, version) => {
    fixture.attachments.push({ target, version });
    if (fixture.attachments.length === 1) await new Promise(resolve => { release = resolve; });
  };
  const client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl: (url, init) => fetch(url, { ...init, headers: { ...init.headers, Origin: origin } }) });
  t.after(async () => { await client.dispose(); bridge.dispose(); });
  const { code } = await bridge.begin();
  const first = client.connect(code), rejected = assert.rejects(first, /disconnected/);
  await until(() => Boolean(release));
  const replacement = client.connect(code);
  await pause(5); assert.equal(fixture.attachments.length, 1, 'replacement waits for the old native attach/detach');
  release(); await rejected; await replacement;
  assert.equal(fixture.attachments.length, 2); assert.equal(fixture.detachments.length, 1);
  assert.equal(client.status().state, 'connected');
  await bridge.capture();
  assert.equal(fixture.detachments.length, 1, 'old cleanup did not touch the new session');
});

test('unsupported commands, internal pages and malformed pair codes never become generic debugger access', async t => {
  for (const url of ['chrome://settings', 'chrome-extension://aaaa/page', 'file:///tmp/file', 'http://localhost:3210', 'http://sub.localhost/', 'http://127.1/', 'http://2130706433/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'https://user:pass@example.test/']) assert.equal(allowedPage(url), false, url);
  for (const url of ['https://example.test', 'http://192.168.1.1/', 'https://corporate/', 'https://host.internal/', 'http://[2001:db8::1]/']) assert.equal(allowedPage(url), true, url);
  for (const code of ['http://evil.test', '443.' + 'a'.repeat(32), '65536.' + 'a'.repeat(32), '9000.short']) assert.throws(() => parsePairCode(code));
  const fixture = chromeFixture(); let sent = false; const results = [];
  const client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl: async (url, init) => {
    const path = new URL(url).pathname; let value = {};
    if (path === '/pair') value = { token: 'a'.repeat(43) };
    if (path === '/poll') { value = sent ? { stop: true } : { command: { id: 'x', op: 'Runtime.evaluate', params: { expression: 'secret' }, expiresAt: Date.now() + 1000 } }; sent = true; }
    if (path === '/result') results.push(JSON.parse(init.body));
    return new Response(JSON.stringify(value));
  } }); t.after(() => client.dispose());
  await client.connect('9000.' + 'a'.repeat(32)); await until(() => client.status().state === 'idle');
  assert.equal(results[0].ok, false); assert.equal(fixture.commands.some(x => x.method.startsWith('Runtime.')), false);
  const manifest = JSON.parse(readFileSync(new URL('../extensions/relay-tab/manifest.json', import.meta.url)));
  assert.equal(manifest.minimum_chrome_version, '120');
  assert.deepEqual(manifest.permissions, ['debugger', 'activeTab', 'storage', 'tabs', 'alarms']);
  // 0.3.9, not 0.3.8: the redesign changed the popup and gave the worker a `disconnect` message for its Stop sharing.
  // The version is the only thing Relay's "Reload Relay Tab" notice compares (electron/chrome-tab-bridge.js), so
  // code that changes under an unchanged number leaves a browser still running the old worker unnamed.
  assert.equal(manifest.version, '0.3.9');
  assert.equal(manifest.externally_connectable, undefined); assert.equal(manifest.content_scripts, undefined);
});

test('pairing remembers only its credential and address; restart needs an explicit connect without another code', async t => {
  const storage = pairingStorage(), first = chromeFixture(), transport = rememberedTransport();
  first.api.storage = { local: storage.api };
  const client = createRelayTabClient({ chromeApi: first.api, fetchImpl: transport.fetch });
  t.after(() => client.dispose());
  await client.ready();
  assert.equal(transport.requests.length, 0); assert.equal(first.attachments.length, 0);
  await client.connect('9000.' + 'a'.repeat(32));
  assert.equal(client.status().remembered, true);
  assert.deepEqual(storage.values, { relayPairing: { version: 1, endpoint: 'http://127.0.0.1:9000', trustToken: rememberedToken, automatic: false } });
  assert.deepEqual(storage.levels, [{ accessLevel: 'TRUSTED_CONTEXTS' }]);
  assert.equal(JSON.stringify(storage.values).includes('Already signed in'), false);
  assert.equal(JSON.stringify(storage.values).includes('fixture.example'), false);
  assert.equal(JSON.stringify(storage.values).includes('s'.repeat(43)), false, 'temporary session token is not persisted');
  await client.dispose();

  const restarted = chromeFixture(), nextTransport = rememberedTransport(); restarted.api.storage = { local: storage.api };
  const next = createRelayTabClient({ chromeApi: restarted.api, fetchImpl: nextTransport.fetch }); t.after(() => next.dispose());
  await next.ready();
  assert.deepEqual(next.status(), { state: 'idle', error: '', remembered: true, automatic: false });
  await pause(10);
  assert.equal(restarted.attachments.length, 0); assert.equal(nextTransport.requests.length, 0, 'loading a saved pairing does not reconnect or share');
  await next.connect();
  assert.equal(nextTransport.requests[0].path, '/proof');
  assert.deepEqual(Object.keys(nextTransport.requests[1].body).sort(), ['challenge', 'credentialId', 'name', 'nonce', 'proof']);
  assert.equal(nextTransport.requests[1].body.name, 'Already signed in');
  assert.equal(nextTransport.requests[0].body.purpose, 'connect');
  assert.equal(nextTransport.requests[1].body.proof, serverProof(nextTransport.requests[0].body.challenge, 9000, origin, rememberedNonce, 'connect', 'client'));
  assert.equal(JSON.stringify(nextTransport.requests).includes(rememberedToken), false, 'remembered credential never goes back over HTTP');
  assert.equal(nextTransport.requests[1].path, '/reconnect');
  assert.equal(nextTransport.requests.some(request => request.path === '/pair'), false);
  assert.equal(restarted.commands.some(command => command.method.startsWith('Input.')), false);
  assert.equal(storage.writes.length, 1, 'reconnect does not persist a session token');
});

test('unavailable Relay closes the attempted session but preserves pairing for a later explicit attempt', async t => {
  const storage = pairingStorage({ relayPairing: { version: 1, endpoint: 'http://127.0.0.1:9000', trustToken: rememberedToken } });
  const fixture = chromeFixture(), transport = rememberedTransport({ beforeFetch(path) { if (path === '/reconnect') throw new Error('private network diagnostic'); } });
  fixture.api.storage = { local: storage.api };
  const client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl: transport.fetch }); t.after(() => client.dispose());
  await client.ready();
  await assert.rejects(client.connect(), { code: 'reconnect_failed' });
  assert.equal(client.status().remembered, true); assert.equal(client.status().state, 'idle');
  assert.match(client.status().error, /Keep Relay running and ask it to read/);
  assert.equal(client.status().error.includes('private network diagnostic'), false);
  assert.equal(fixture.attachments.length, 1); assert.equal(fixture.detachments.length, 1);
  assert.equal(transport.requests.length, 2); assert.equal(storage.writes.length, 0, 'no automatic reconnect or forgotten trust after a network failure');
  assert.equal(fixture.commands.some(command => command.method.startsWith('Input.')), false);
});

test('forget removes local pairing even when Relay is offline and never requests a new session', async t => {
  const storage = pairingStorage({ relayPairing: { version: 1, endpoint: 'http://127.0.0.1:9000', trustToken: rememberedToken } });
  const fixture = chromeFixture(), transport = rememberedTransport({ beforeFetch(path) { if (path === '/forget') throw new Error('offline'); } });
  fixture.api.storage = { local: storage.api };
  const client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl: transport.fetch }); t.after(() => client.dispose());
  await client.ready(); await client.forget();
  assert.deepEqual(storage.values, {}); assert.equal(client.status().remembered, false);
  assert.equal(transport.requests.length, 2); assert.equal(transport.requests[0].path, '/proof'); assert.equal(transport.requests[1].path, '/forget');
  assert.deepEqual(Object.keys(transport.requests[1].body).sort(), ['challenge', 'credentialId', 'nonce', 'proof']);
  assert.equal(transport.requests[0].body.purpose, 'forget');
  assert.equal(transport.requests[1].body.proof, serverProof(transport.requests[0].body.challenge, 9000, origin, rememberedNonce, 'forget', 'client'));
  assert.equal(JSON.stringify(transport.requests).includes(rememberedToken), false);
  assert.equal(transport.requests[1].headers.Authorization, undefined);
  await assert.rejects(client.connect(), { code: 'pairing_required' });
  assert.equal(fixture.attachments.length, 0);
});

test('a forget Relay did not confirm says so and points to Forget in Relay; a confirmed one does not', async t => {
  // Relay listens only while it waits for a page request, so /forget usually fails and Relay kept the browser as
  // "paired" with no word about it in the popup (audit, 2026-10-21).
  for (const [mode, unconfirmed] of [['refused', true], ['rejected', true], ['confirmed', false]]) {
    const storage = pairingStorage({ relayPairing: { version: 1, endpoint: 'http://127.0.0.1:9000', trustToken: rememberedToken, automatic: true } });
    const fixture = chromeFixture(), transport = rememberedTransport();
    fixture.api.storage = { local: storage.api };
    const fetchImpl = mode === 'refused' ? async () => { throw new TypeError('Failed to fetch'); }
      : async (url, init) => mode === 'rejected' && new URL(url).pathname === '/forget' ? Response.json({ error: 'Denied.' }, { status: 403 }) : transport.fetch(url, init);
    const client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl }); t.after(() => client.dispose());
    await client.ready(); await client.forget();
    const status = client.status();
    assert.equal(status.remembered, false, mode);
    assert.equal(status.error, unconfirmed ? connectionErrorMessage({ code: 'forget_unconfirmed' }) : '', mode);
  }
  assert.match(connectionErrorMessage({ code: 'forget_unconfirmed' }), /Relay did not confirm it.*Share screen > Forget paired browsers/);
});

test('forget retries only a transport-interrupted proof once, with the same deadline and no mutation replay', async t => {
  for (const mode of ['once', 'offline', 'invalid-proof', 'forget-failed', 'proof-refused']) {
    const storage = pairingStorage({ relayPairing: { version: 1, endpoint: 'http://127.0.0.1:9000', trustToken: rememberedToken } });
    const fixture = chromeFixture(); fixture.api.storage = { local: storage.api };
    const transport = rememberedTransport({ proof: mode === 'invalid-proof' ? () => 'x'.repeat(43) : undefined });
    const requests = [];
    const client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl: async (url, init) => {
      const path = new URL(url).pathname; requests.push({ path, signal: init.signal, url });
      if (path === '/proof' && mode === 'proof-refused') return Response.json({}, { status: 403 });
      if (path === '/proof' && (requests.length === 1 || mode === 'offline')) throw new TypeError('socket closed');
      if (path === '/forget' && mode === 'forget-failed') throw new TypeError('socket closed after sending');
      return transport.fetch(url, init);
    } });
    t.after(() => client.dispose());
    await client.ready(); await client.forget();
    assert.deepEqual(storage.values, {});
    assert.equal(client.status().remembered, false);
    assert.equal(requests.filter(row => row.path === '/proof').length, mode === 'proof-refused' ? 1 : 2, mode);
    assert.equal(requests.filter(row => row.path === '/forget').length, ['once', 'forget-failed'].includes(mode) ? 1 : 0, mode);
    assert.ok(requests.every(row => row.signal === requests[0].signal && row.url.startsWith('http://127.0.0.1:9000/')));
    assert.equal(client.status().error, mode === 'once' ? '' : connectionErrorMessage({ code: 'forget_unconfirmed' }), mode);
    assert.equal(fixture.attachments.length, 0);
    assert.equal(JSON.stringify(transport.requests).includes(rememberedToken), false);
  }
});

test('forget during delayed pairing storage cannot revive remembered credentials', async t => {
  const storage = pairingStorage(), fixture = chromeFixture(), transport = rememberedTransport();
  let release;
  storage.beforeSet = () => new Promise(resolve => { release = resolve; }); fixture.api.storage = { local: storage.api };
  const client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl: transport.fetch }); t.after(() => client.dispose());
  const connecting = client.connect('9000.' + 'a'.repeat(32)), rejected = assert.rejects(connecting, { code: 'disconnected' });
  await until(() => Boolean(release));
  const forgetting = client.forget(); await pause(5); release();
  await rejected; await forgetting;
  assert.deepEqual(storage.values, {}); assert.equal(client.status().remembered, false); assert.equal(client.status().state, 'idle');
  assert.equal(fixture.detachments.length, 1);
  assert.equal(transport.requests.some(request => request.path === '/poll'), false);
  assert.equal(transport.requests.some(request => request.path === '/forget'), true);
  assert.equal(transport.requests.some(request => request.path === '/disconnect'), false, '/forget reaches the listener before it closes');
});

test('invalid stored endpoints or protocol versions never become a network destination', async t => {
  for (const value of [
    { version: 2, endpoint: 'http://127.0.0.1:9000', trustToken: rememberedToken },
    { version: 1, endpoint: 'http://evil.example:9000', trustToken: rememberedToken },
    { version: 1, endpoint: 'http://127.0.0.1:9000/path', trustToken: rememberedToken },
    { version: 1, endpoint: 'http://127.0.0.1:65536', trustToken: rememberedToken },
    { version: 1, endpoint: 'http://127.0.0.1:9000', trustToken: 't'.repeat(43) },
    { version: 1, endpoint: 'http://127.0.0.1:9000', trustToken: 'short' },
  ]) {
    const storage = pairingStorage({ relayPairing: value }), fixture = chromeFixture(), transport = rememberedTransport(); fixture.api.storage = { local: storage.api };
    const client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl: transport.fetch }); t.after(() => client.dispose());
    await client.ready(); await assert.rejects(client.connect(), { code: 'pairing_required' });
    assert.equal(client.status().remembered, false); assert.equal(transport.requests.length, 0); assert.equal(fixture.attachments.length, 0);
  }
});

test('popup preserves old pairing and requires one explicit automatic preference without repasting its code', async () => {
  const nodes = new Map(), sent = [];
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, { value: '', hidden: false, disabled: false, textContent: '', listeners: {}, addEventListener(name, callback) { this.listeners[name] = callback; }, focus() { this.focused = true; } });
    return nodes.get(id);
  };
  let reply = { state: 'idle', remembered: true };
  runInNewContext(readFileSync(new URL('../extensions/relay-tab/popup.js', import.meta.url), 'utf8'), {
    document: { querySelector: get }, chrome: { runtime: { async sendMessage(message) { sent.push(message); return reply; } } },
  });
  await until(() => get('#pair').disabled === false);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [{ action: 'status' }]);
  assert.equal(get('#pairing').hidden, true); assert.equal(get('#pair').hidden, true); assert.equal(get('#forget').hidden, false);
  assert.match(get('#status').textContent, /Browser paired/);
  assert.equal(get('#automatic').checked, false, 'an older pairing does not silently expand its access');
  reply = { state: 'idle', remembered: true, automatic: true };
  get('#automatic').checked = true; get('#automatic').listeners.change();
  await until(() => get('#automatic').disabled === false);
  assert.deepEqual(JSON.parse(JSON.stringify(sent.at(-1))), { action: 'automatic', enabled: true });
  assert.match(get('#status').textContent, /Ask Relay to read/);
  reply = { state: 'idle', remembered: false };
  get('#forget').listeners.click(); await until(() => get('#forget').disabled === false);
  assert.equal(sent.at(-1).action, 'forget'); assert.equal(get('#code').value, '');
  assert.equal(get('#pairing').hidden, false); assert.equal(get('#forget').hidden, true);
  assert.equal(get('#automatic').checked, true, 'a new pairing displays its default before the user confirms');
  get('#automatic').checked = false; get('#automatic').listeners.change();
  const count = sent.length;
  get('#code').value = '9000.' + 'c'.repeat(32);
  get('#pair').listeners.click(); await until(() => get('#pair').disabled === false);
  assert.equal(sent.length, count + 1);
  assert.equal(sent.at(-1).allowAutomatic, false, 'the first pairing preserves an unchecked choice');
});

test('automatic requests authenticate before reading a tab and preserve an explicit saved opt-in', async t => {
  const fixture = chromeFixture(), storage = pairingStorage({ relayPairing: { version: 1, endpoint: 'http://127.0.0.1:9000', trustToken: rememberedToken } });
  fixture.api.storage = { local: storage.api };
  const transport = rememberedTransport({ beforeFetch(path) { if (path === '/proof') assert.equal(fixture.queries.length, 0, 'authenticate before querying the active tab'); } });
  const client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl: transport.fetch }); t.after(() => client.dispose());
  await client.ready();
  assert.equal(client.status().automatic, false, 'old saved pairing does not imply new automatic sharing consent');
  await client.tryAutomaticConnect();
  assert.equal(transport.requests.length, 0); assert.equal(fixture.queries.length, 0);
  await client.setAutomatic(true); assert.equal(storage.values.relayPairing.automatic, true);
  await client.tryAutomaticConnect();
  assert.equal(client.status().state, 'connected');
  assert.deepEqual(fixture.queries, [{ active: true, lastFocusedWindow: true }]);
  const proof = transport.requests.find(request => request.path === '/proof');
  assert.equal(proof.body.purpose, 'automatic_connect');
  assert.equal(transport.requests.find(request => request.path === '/reconnect').body.automatic, true);
  assert.equal(fixture.commands.some(command => command.method.startsWith('Input.')), false);
  await client.setAutomatic(false);
  assert.equal(client.status().state, 'connected', 'disabling future automatic reads does not change the active explicit session');
});

test('untrusted, absent and cancelled automatic invitations cannot inspect or attach any tab', async t => {
  for (const mode of ['absent', 'untrusted', 'cancelled']) {
    const fixture = chromeFixture(), storage = pairingStorage({ relayPairing: { version: 1, endpoint: 'http://127.0.0.1:9000', trustToken: rememberedToken, automatic: true } });
    fixture.api.storage = { local: storage.api }; let release, entered;
    const wait = new Promise(resolve => { entered = resolve; });
    const transport = rememberedTransport({ async beforeFetch(path) { if (mode === 'cancelled' && path === '/proof') { entered(); await new Promise(resolve => { release = resolve; }); } },
      proof: body => mode === 'untrusted' ? 'x'.repeat(42) + 'w' : serverProof(body.challenge, 9000, origin, rememberedNonce, body.purpose) });
    const client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl: mode === 'absent' ? async () => { throw Error('closed port'); } : transport.fetch }); t.after(() => client.dispose());
    const attempt = client.tryAutomaticConnect();
    if (mode === 'cancelled') { await wait; await client.setAutomatic(false); release(); }
    assert.equal((await attempt).state, 'idle');
    assert.equal(fixture.queries.length, 0); assert.equal(fixture.attachments.length, 0);
  }
});

test('an automatic probe says when Relay did not answer at all, so the watcher can back off', async t => {
  for (const [mode, unreachable] of [['refused', true], ['no invitation', false], ['untrusted', false]]) {
    const fixture = chromeFixture(), storage = pairingStorage({ relayPairing: { version: 1, endpoint: 'http://127.0.0.1:9000', trustToken: rememberedToken, automatic: true } });
    fixture.api.storage = { local: storage.api };
    const transport = rememberedTransport({ proof: body => mode === 'untrusted' ? 'x'.repeat(42) + 'w' : serverProof(body.challenge, 9000, origin, rememberedNonce, body.purpose) });
    const fetchImpl = mode === 'refused' ? async () => { throw new TypeError('Failed to fetch'); }
      : mode === 'no invitation' ? async () => Response.json({ error: 'Denied.' }, { status: 403 }) : transport.fetch;
    const client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl }); t.after(() => client.dispose());
    const result = await client.tryAutomaticConnect();
    assert.equal(result.state, 'idle', mode);
    assert.equal(result.unreachable === true, unreachable, mode);
    assert.equal(fixture.queries.length, 0, mode);
  }
});

test('automatic opt-out during tab lookup prevents a late debugger attach even when re-enabled', async t => {
  const fixture = chromeFixture(), storage = pairingStorage({ relayPairing: { version: 1, endpoint: 'http://127.0.0.1:9000', trustToken: rememberedToken, automatic: true } });
  fixture.api.storage = { local: storage.api }; let release, entered;
  const lookup = new Promise(resolve => { entered = resolve; });
  fixture.api.tabs.query = async options => { fixture.queries.push(options); entered(); await new Promise(resolve => { release = resolve; }); return [fixture.state.tab]; };
  const transport = rememberedTransport(), client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl: transport.fetch }); t.after(() => client.dispose());
  const attempt = client.tryAutomaticConnect(); await lookup;
  await client.setAutomatic(false); await client.setAutomatic(true); release();
  assert.equal((await attempt).state, 'idle');
  assert.equal(fixture.attachments.length, 0, 'a later enable cannot revive the canceled request');
  assert.equal(transport.requests.some(request => request.path === '/reconnect'), false);
});

test('preference writes, forgetting and manual lookup exclude new automatic attempts before awaiting', async t => {
  for (const mode of ['preference', 'forget', 'manual']) {
    const fixture = chromeFixture(), storage = pairingStorage({ relayPairing: { version: 1, endpoint: 'http://127.0.0.1:9000', trustToken: rememberedToken, automatic: true } });
    fixture.api.storage = { local: storage.api }; let release, entered;
    const waiting = new Promise(resolve => { entered = resolve; });
    const hold = async () => { entered(); await new Promise(resolve => { release = resolve; }); };
    if (mode === 'preference') storage.beforeSet = hold;
    if (mode === 'forget') { const remove = storage.api.remove; storage.api.remove = async key => { await hold(); await remove(key); }; }
    if (mode === 'manual') fixture.api.tabs.query = async options => { fixture.queries.push(options); await hold(); return [fixture.state.tab]; };
    const transport = rememberedTransport(), client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl: transport.fetch }); t.after(() => client.dispose());
    await client.ready();
    const pending = mode === 'preference' ? client.setAutomatic(false) : mode === 'forget' ? client.forget() : client.connect('9000.' + 'a'.repeat(32));
    await waiting;
    const queries = fixture.queries.length, requests = transport.requests.length;
    assert.equal((await client.tryAutomaticConnect()).state, 'idle');
    assert.equal(fixture.queries.length, queries); assert.equal(transport.requests.length, requests);
    release(); await pending;
  }
});

test('remembered client reconnects to the restarted real loopback bridge only inside a new explicit share window', async t => {
  const temporaryRoot = fileURLToPath(new URL('./.tmp/', import.meta.url)); mkdirSync(temporaryRoot, { recursive: true });
  const directory = mkdtempSync(path.join(temporaryRoot, 'relay-extension-trust-')), filePath = path.join(directory, 'trust.json');
  t.after(() => { assert.ok(path.resolve(directory).startsWith(path.resolve(temporaryRoot) + path.sep)); rmSync(directory, { recursive: true, force: true }); });
  const storage = pairingStorage(), fixture = chromeFixture(); fixture.api.storage = { local: storage.api };
  const transport = (url, init) => fetch(url, { ...init, headers: { ...init.headers, Origin: origin } });
  const store = createChromeTabTrustStore({ filePath });
  const firstBridge = createChromeTabBridge({ trustStore: store, pollTimeoutMs: 40 });
  const firstClient = createRelayTabClient({ chromeApi: fixture.api, fetchImpl: transport });
  t.after(async () => { await firstClient.dispose(); await firstBridge.dispose(); });
  const firstPairing = await firstBridge.begin(); await firstClient.connect(firstPairing.code);
  assert.equal(firstClient.status().remembered, true); assert.equal(store.hasTrusted(), true);
  const endpoint = storage.values.relayPairing.endpoint;
  assert.equal(endpoint, `http://127.0.0.1:${firstPairing.code.split('.')[0]}`);
  await firstClient.dispose(); await firstBridge.dispose();

  const restoredStore = createChromeTabTrustStore({ filePath }), nextFixture = chromeFixture(); nextFixture.api.storage = { local: storage.api };
  const nextBridge = createChromeTabBridge({ trustStore: restoredStore, pollTimeoutMs: 40 });
  const nextClient = createRelayTabClient({ chromeApi: nextFixture.api, fetchImpl: transport });
  t.after(async () => { await nextClient.dispose(); await nextBridge.dispose(); });
  await nextClient.ready();
  assert.equal(nextClient.status().remembered, true); assert.equal(nextFixture.attachments.length, 0);
  await assert.rejects(nextClient.connect(), { code: 'reconnect_failed' });
  assert.equal(nextBridge.active(), false, 'saved credential cannot open Relay sharing by itself');
  assert.equal(nextClient.status().remembered, true);
  const nextPairing = await nextBridge.begin();
  assert.equal(nextPairing.remembered, true); assert.equal(`http://127.0.0.1:${nextPairing.code.split('.')[0]}`, endpoint);
  await nextClient.connect();
  assert.equal(nextClient.status().state, 'connected'); assert.ok(nextBridge.active());
  assert.equal(nextFixture.commands.some(command => command.method.startsWith('Input.')), false);
  await nextBridge.capture();
  await nextClient.setAutomatic(true); await nextClient.disconnect();
  await until(() => !nextBridge.active());
  const beforeQueries = nextFixture.queries.length;
  await nextBridge.begin(); await nextClient.tryAutomaticConnect();
  assert.equal(nextFixture.queries.length, beforeQueries, 'a manual invitation cannot silently select the active tab');
  await nextBridge.begin({ automatic: true });
  assert.equal((await nextClient.tryAutomaticConnect()).state, 'connected');
  assert.deepEqual(nextFixture.queries.at(-1), { active: true, lastFocusedWindow: true });
  assert.equal(nextFixture.commands.some(command => command.method.startsWith('Input.')), false, 'automatic read attaches read-only');
  await nextBridge.capture();
  await nextClient.forget();
  assert.equal(nextClient.status().remembered, false); assert.deepEqual(storage.values, {});
  assert.equal(restoredStore.hasTrusted(), false, 'forget revokes the actual Relay browser credential');
  assert.equal(nextBridge.active(), false);
});

test('forget followed by re-pairing accepts the displayed invitation even when forgetting overlaps its creation', async t => {
  for (const automatic of [false, true]) for (const delayed of [false, true]) {
    const temporaryRoot = fileURLToPath(new URL('./.tmp/', import.meta.url)); mkdirSync(temporaryRoot, { recursive: true });
    const directory = mkdtempSync(path.join(temporaryRoot, 'relay-extension-repair-'));
    t.after(() => { assert.ok(path.resolve(directory).startsWith(path.resolve(temporaryRoot) + path.sep)); rmSync(directory, { recursive: true, force: true }); });
    const storage = pairingStorage(), fixture = chromeFixture(); fixture.api.storage = { local: storage.api };
    const store = createChromeTabTrustStore({ filePath: path.join(directory, 'trust.json') });
    const bridge = createChromeTabBridge({ trustStore: store, pollTimeoutMs: 40 });
    let hold = false, release, entered;
    const forgettingRequests = [];
    const waiting = new Promise(resolve => { entered = resolve; });
    const client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl: async (url, init) => {
      if (hold && new URL(url).pathname === '/proof') {
        hold = false; entered(); await new Promise(resolve => { release = resolve; });
      }
      const requestPath = new URL(url).pathname;
      try {
        const response = await fetch(url, { ...init, headers: { ...init.headers, Origin: origin, Connection: 'close' } });
        if (['/proof', '/forget'].includes(requestPath)) forgettingRequests.push({ path: requestPath, status: response.status });
        return response;
      } catch (cause) {
        if (['/proof', '/forget'].includes(requestPath)) forgettingRequests.push({ path: requestPath, error: cause?.code || cause?.cause?.code || cause?.name });
        throw cause;
      }
    } });
    t.after(async () => { release?.(); await client.dispose(); await bridge.dispose(); });
    const first = await bridge.begin(); await client.connect(first.code, { allowAutomatic: true });
    if (automatic) {
      await client.disconnect(); await until(() => !bridge.active());
      await bridge.begin({ automatic: true });
      assert.equal((await client.tryAutomaticConnect()).state, 'connected');
    }
    await bridge.capture();
    let fresh;
    if (delayed) {
      hold = true; const forgetting = client.forget(); await waiting;
      fresh = await bridge.begin();
      release(); await forgetting;
    } else {
      fresh = await bridge.begin();
      await client.forget();
    }
    assert.equal(client.status().remembered, false); assert.deepEqual(storage.values, {});
    assert.equal(store.hasTrusted(), false, `server forgot the ${automatic ? 'automatic' : 'manual'} credential (${delayed ? 'delayed' : 'existing'} invitation; port retained: ${fresh.code.split('.')[0] === first.code.split('.')[0]}; ${JSON.stringify(forgettingRequests)})`);
    assert.equal(bridge.status().state, 'pairing', 'the invitation shown before Forget completed remains available');
    await client.connect(fresh.code, { allowAutomatic: true });
    assert.equal(client.status().state, 'connected'); assert.equal(client.status().remembered, true);
    assert.equal(client.status().automatic, true); assert.equal(store.hasTrusted(), true);
    await bridge.capture();
    assert.equal(fixture.commands.some(command => command.method.startsWith('Input.')), false);
  }
});

test('an unrelated or replaying process on the remembered port never receives the pairing credential', async t => {
  for (const mode of ['unrelated', 'wrong-port', 'wrong-origin', 'wrong-purpose', 'wrong-nonce', 'replay', 'noncanonical']) {
    const storage = pairingStorage({ relayPairing: { version: 1, endpoint: 'http://127.0.0.1:9000', trustToken: rememberedToken } });
    const fixture = chromeFixture(); fixture.api.storage = { local: storage.api };
    const challenges = [], transport = rememberedTransport({ proof(body) {
      challenges.push(body.challenge);
      if (mode === 'unrelated') return 'x'.repeat(42) + 'w';
      if (mode === 'wrong-port') return serverProof(body.challenge, 9001, origin, rememberedNonce, body.purpose);
      if (mode === 'wrong-origin') return serverProof(body.challenge, 9000, `chrome-extension://${'b'.repeat(32)}`, rememberedNonce, body.purpose);
      if (mode === 'wrong-purpose') return serverProof(body.challenge, 9000, origin, rememberedNonce, body.purpose === 'forget' ? 'connect' : 'forget');
      if (mode === 'wrong-nonce') return serverProof(body.challenge, 9000, origin, Buffer.alloc(32, 3).toString('base64url'), body.purpose);
      if (mode === 'replay') return serverProof('A'.repeat(43), 9000, origin, rememberedNonce, body.purpose);
      return 'x'.repeat(43);
    } });
    const client = createRelayTabClient({ chromeApi: fixture.api, fetchImpl: transport.fetch }); t.after(() => client.dispose());
    await client.ready(); await assert.rejects(client.connect(), { code: 'reconnect_failed' });
    assert.equal(client.status().remembered, true);
    await client.forget();
    assert.equal(client.status().remembered, false, 'local forgetting still succeeds without an authenticated server');
    assert.deepEqual(transport.requests.map(request => request.path), ['/proof', '/proof']);
    assert.equal(challenges.length, 2); assert.notEqual(challenges[0], challenges[1], 'each authentication uses a new random challenge');
    for (const request of transport.requests) {
      assert.deepEqual(Object.keys(request.body).sort(), ['challenge', 'credentialId', 'purpose']);
      assert.match(request.body.credentialId, /^[a-f0-9]{64}$/);
      assert.match(request.body.challenge, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(JSON.stringify(request).includes(rememberedToken), false);
      assert.equal(request.headers.Authorization, undefined);
    }
    assert.equal(fixture.commands.some(command => command.method.startsWith('Input.')), false);
  }
});


