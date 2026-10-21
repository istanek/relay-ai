import test from 'node:test';
import assert from 'node:assert/strict';
import { createChromeTabBridge } from '../electron/chrome-tab-bridge.js';
import { createRelayTabClient } from '../extensions/relay-tab/client.js';

const origin = `chrome-extension://${'a'.repeat(32)}`;
const event = () => ({ addListener() {}, removeListener() {} });
async function fixture(t, options = {}) {
  const calls = [], requests = [], state = { loader: 'document-one', childLoader: 'child-one', childUrl: 'https://loan.fixture.example/calculator', editable: true, focused: true, selected: true, guard: 0, bounds: { left: 100, top: 100, width: 800, height: 600 } };
  const tab = { id: 1, url: 'https://fixture.example/calculator', title: 'Fixture', width: 1000, height: 800 };
  const api = { tabs: { query: async () => [tab], get: async () => tab, onRemoved: event(), onUpdated: event() },
    debugger: { attach: async () => {}, detach: async () => {}, onDetach: event(), onEvent: event(),
      async sendCommand(_target, method, params) {
        calls.push({ method, params }); await options.hook?.(method, params, state);
        switch (method) {
          case 'Page.enable': case 'Emulation.setFocusEmulationEnabled': return {};
          case 'Page.getFrameTree': return { frameTree: { frame: { id: 'main', loaderId: state.loader, url: tab.url }, ...(options.iframe ? { childFrames: [{ frame: { id: 'child', loaderId: state.childLoader, url: state.childUrl } }] } : {}) } };
          case 'Page.getLayoutMetrics': return { cssVisualViewport: { clientWidth: 985, clientHeight: 800, scale: 1 } };
          case 'Page.captureScreenshot': return { data: '/9j/2Q==' };
          case 'Page.createIsolatedWorld':
            assert.ok(['main', 'child'].includes(params.frameId));
            if (params.frameId === 'child' && options.inaccessible) throw new Error('Child context is unavailable');
            return { executionContextId: params.frameId === 'main' ? 45 : 46 };
          case 'Runtime.evaluate': return { result: state.editable ? { subtype: 'node', objectId: options.iframe && params.contextId === 45 ? 'iframe-owner' : 'amount-field' } : { subtype: 'null' } };
          case 'Runtime.callFunctionOn':
            if (params.objectId === 'iframe-owner') return { result: { value: params.functionDeclaration.includes('HTMLInputElement') ? false : { ...state.bounds } } };
            state.guard++; assert.equal(params.objectId, 'amount-field'); return { result: { value: state.editable && (!params.arguments[2].value || state.focused) && (!params.arguments[3].value || state.selected) } };
          case 'DOM.describeNode': assert.equal(params.objectId, 'iframe-owner'); return { node: { frameId: 'child' } };
          case 'Runtime.releaseObjectGroup': return {};
          case 'Input.dispatchMouseEvent': case 'Input.dispatchKeyEvent': case 'Input.insertText': return {};
          default: assert.fail(`Unexpected method ${method}`);
        }
      } } };
  const bridge = createChromeTabBridge({ commandTimeoutMs: 2000, pollTimeoutMs: 40 });
  const client = createRelayTabClient({ chromeApi: api, fetchImpl: (url, init) => {
    requests.push({ path: new URL(url).pathname, body: JSON.parse(init.body) });
    return fetch(url, { ...init, headers: { ...init.headers, Origin: origin } });
  } });
  t.after(async () => { await client.dispose(); bridge.dispose(); });
  await client.connect((await bridge.begin()).code);
  return { bridge, client, state, calls, requests, target: (await bridge.capture()).target };
}

test('fill pins an isolated visible field and sends trusted click/select/insert events with exact text', async t => {
  const f = await fixture(t), text = '600000';
  assert.deepEqual(await f.bridge.execute(f.target, { action: 'fill', x: 500, y: 250, text, arbitrary: 'alert(1)' }), { executed: true });
  const inputs = f.calls.filter(c => c.method.startsWith('Input.'));
  assert.deepEqual(inputs.map(c => c.method), ['Input.dispatchMouseEvent', 'Input.dispatchMouseEvent', 'Input.dispatchKeyEvent', 'Input.dispatchKeyEvent', 'Input.insertText']);
  assert.deepEqual(inputs[2].params.commands, ['selectAll']); assert.equal(inputs[4].params.text, text);
  assert.equal(f.requests.filter(r => r.path === '/authorize').length, 5);
  assert.equal(f.state.guard, 6, 'the field is identified once and checked before every input subevent');
  assert.equal(f.calls.filter(c => c.method === 'Runtime.releaseObjectGroup').length, 1);
  const scripts = f.calls.filter(c => c.method.startsWith('Runtime.'));
  assert.equal(JSON.stringify(scripts).includes(text), false, 'typed values are never interpolated into probes');
  assert.equal(JSON.stringify(scripts).includes('alert(1)'), false);
  assert.equal(f.client.status().state, 'connected');
});

test('covered or unsupported field is recoverable before any input', async t => {
  const f = await fixture(t); f.state.editable = false;
  await assert.rejects(f.bridge.execute(f.target, { action: 'fill', x: 500, y: 250, text: '600000' }), { code: 'chrome_field_not_editable' });
  assert.equal(f.calls.some(c => c.method.startsWith('Input.')), false);
  assert.equal(f.client.status().state, 'connected');
  assert.equal(f.calls.filter(c => c.method === 'Runtime.releaseObjectGroup').length, 1);
  f.state.editable = true;
  await f.bridge.execute((await f.bridge.capture()).target, { action: 'fill', x: 500, y: 250, text: '450000' });
});

test('focus stolen by the click never inserts into a different field', async t => {
  const f = await fixture(t, { hook(method, params, state) { if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') state.focused = false; } });
  await assert.rejects(f.bridge.execute(f.target, { action: 'fill', x: 500, y: 250, text: '600000' }));
  assert.deepEqual(f.calls.filter(c => c.method.startsWith('Input.')).map(c => c.params.type), ['mousePressed']);
  assert.equal(f.bridge.active(), false, 'uncertain partial input requires a new user connection/grant');
});

test('navigation between selection and typing never inserts text', async t => {
  const f = await fixture(t, { hook(method, params, state) { if (method === 'Input.dispatchKeyEvent' && params.commands) state.loader = 'replacement-document'; } });
  await assert.rejects(f.bridge.execute(f.target, { action: 'fill', x: 500, y: 250, text: '600000' }), { code: 'chrome_input_interrupted' });
  assert.equal(f.calls.some(c => c.method === 'Input.insertText'), false);
  assert.equal(f.bridge.active(), true);
  assert.ok((await f.bridge.capture()).target.binding);
});

test('Stop after selection revokes the remaining fill input without retry', async t => {
  let bridge;
  const f = await fixture(t, { hook(method, params) { if (method === 'Input.dispatchKeyEvent' && params.commands) bridge.dispose(); } });
  bridge = f.bridge;
  await assert.rejects(bridge.execute(f.target, { action: 'fill', x: 500, y: 250, text: '600000' }));
  assert.equal(f.calls.some(c => c.method === 'Input.insertText'), false);
  assert.equal(f.calls.filter(c => c.method === 'Input.dispatchKeyEvent').length, 1);
});

test('a field replaced or disabled after selection cannot receive the requested text', async t => {
  const f = await fixture(t, { hook(method, params, state) { if (method === 'Input.dispatchKeyEvent' && params.commands) state.editable = false; } });
  await assert.rejects(f.bridge.execute(f.target, { action: 'fill', x: 500, y: 250, text: '600000' }));
  assert.equal(f.calls.some(c => c.method === 'Input.insertText'), false);
  assert.equal(f.bridge.active(), false);
});

test('a page that blocks selectAll never receives appended replacement text', async t => {
  const f = await fixture(t); f.state.selected = false;
  await assert.rejects(f.bridge.execute(f.target, { action: 'fill', x: 500, y: 250, text: '600000' }));
  assert.equal(f.calls.some(c => c.method === 'Input.insertText'), false);
  assert.equal(f.bridge.active(), false);
});

test('fill validates exact bounded text and coordinates before dispatch', async t => {
  const f = await fixture(t);
  for (const action of [{ x: -1, y: 0, text: '1' }, { x: 1, y: 1, text: '1\n' }, { x: 1, y: 1, text: '' }]) {
    await assert.rejects(f.bridge.execute(f.target, { action: 'fill', ...action }));
  }
  assert.equal(f.calls.some(c => c.method.startsWith('Input.')), false);
});

test('same-tab child frame fill translates probes but sends input in the observed top viewport', async t => {
  const f = await fixture(t, { iframe: true });
  await f.bridge.execute(f.target, { action: 'fill', x: 500, y: 250, text: '600000' });
  const click = f.calls.find(c => c.method === 'Input.dispatchMouseEvent');
  assert.equal(click.params.x, 499.5); assert.equal(click.params.y, 199.75);
  const leafGuards = f.calls.filter(c => c.method === 'Runtime.callFunctionOn' && c.params.objectId === 'amount-field');
  assert.equal(leafGuards.at(-1).params.arguments[0].value, 399.5);
  assert.equal(leafGuards.at(-1).params.arguments[1].value, 99.75);
  assert.equal(f.calls.filter(c => c.method === 'DOM.describeNode').length, 6, 'the iframe owner is pinned and rechecked before every input');
});

test('child navigation after the screenshot rejects old coordinates before any input', async t => {
  const f = await fixture(t, { iframe: true }); f.state.childLoader = 'child-two';
  await assert.rejects(f.bridge.execute(f.target, { action: 'fill', x: 500, y: 250, text: '600000' }), { code: 'chrome_target_changed' });
  assert.equal(f.calls.some(c => c.method.startsWith('Input.')), false);
  assert.equal(f.bridge.active(), true);
  await f.bridge.execute((await f.bridge.capture()).target, { action: 'fill', x: 500, y: 250, text: '600000' });
});

test('unavailable or internal child frames are rejected without input or a new browser', async t => {
  for (const inaccessible of [true, false]) {
    const f = await fixture(t, { iframe: true, inaccessible });
    if (!inaccessible) { f.state.childUrl = 'http://127.0.0.1/internal'; f.target = (await f.bridge.capture()).target; }
    await assert.rejects(f.bridge.execute(f.target, { action: 'fill', x: 500, y: 250, text: '600000' }), { code: 'chrome_field_not_editable' });
    assert.equal(f.calls.some(c => c.method.startsWith('Input.')), false);
    assert.equal(f.bridge.active(), true);
  }
});

test('moving an iframe or navigating its child after a click stops remaining input', async t => {
  for (const change of ['geometry', 'document']) {
    const f = await fixture(t, { iframe: true, hook(method, params, state) {
      if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') {
        if (change === 'geometry') state.bounds.left++;
        else state.childLoader = 'replaced-child';
      }
    } });
    await assert.rejects(f.bridge.execute(f.target, { action: 'fill', x: 500, y: 250, text: '600000' }));
    assert.equal(f.calls.some(c => c.method === 'Input.insertText'), false);
    assert.equal(f.bridge.active(), change === 'document', 'document replacement preserves viewing but invalidates old observations');
  }
});
