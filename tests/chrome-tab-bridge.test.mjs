import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createChromeTabBridge } from '../electron/chrome-tab-bridge.js';
import { createChromeTabTrustStore } from '../electron/chrome-tab-trust.js';
import { tempWorkspace } from './helpers.mjs';

const origin = `chrome-extension://${'a'.repeat(32)}`;
const image = 'data:image/jpeg;base64,/9j/2Q==';
const snapshot = { document: 'document-A', viewport: { width: 800, height: 600, scale: 1 } };
function call(port, route, data = {}, headers = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: route, method: 'POST', agent: false, headers: { Origin: origin, 'Content-Type': 'application/json', ...headers } }, response => {
      let text = ''; response.on('data', chunk => { text += chunk; });
      response.on('end', () => { resolve({ status: response.statusCode, value: JSON.parse(text), headers: response.headers }); });
    }); request.on('error', reject); request.end(JSON.stringify(data));
  });
}
async function connected(t, options = {}) {
  const bridge = createChromeTabBridge({ commandTimeoutMs: 1000, pollTimeoutMs: 40, ...options }); t.after(() => bridge.dispose());
  const pairing = await bridge.begin(), port = Number(pairing.code.split('.')[0]);
  const joined = await call(port, '/pair', { code: pairing.code, name: 'Test page' });
  assert.equal(joined.status, 200);
  const headers = { Authorization: `Bearer ${joined.value.token}` };
  return { bridge, port, pairing, joined, headers, rpc: (route, data = {}, extra = {}) => call(port, route, data, { ...headers, ...extra }) };
}
async function finish(fixture, promise, op, value) {
  // Observe rejection immediately, even when CI delays the HTTP round trip.
  const [result, command] = await Promise.all([promise, (async () => {
    const poll = await fixture.rpc('/poll'); assert.equal(poll.value.command.op, op);
    await fixture.rpc('/result', { id: poll.value.command.id, ok: true, value });
    return poll.value.command;
  })()]);
  return { value: result, command };
}
function credential(token) {
  const key = createHash('sha256').update(origin).update('\0').update(Buffer.from(token, 'base64url')).digest();
  return { key, credentialId: createHash('sha256').update('relay-tab-credential-v1\0').update(key).digest('hex') };
}
function signature(token, port, authentication, purpose, role = 'client') {
  return createHmac('sha256', credential(token).key).update(JSON.stringify([
    `relay-tab-${role}-v1`, origin, port, authentication.challenge, authentication.nonce, purpose,
  ])).digest('base64url');
}
async function authenticate(port, token, purpose) {
  const { credentialId } = credential(token), challenge = randomBytes(32).toString('base64url');
  const response = await call(port, '/proof', { credentialId, challenge, purpose });
  assert.equal(response.status, 200);
  assert.match(response.value.nonce, /^[A-Za-z0-9_-]{43}$/);
  const authentication = { credentialId, challenge, nonce: response.value.nonce };
  assert.equal(response.value.proof, signature(token, port, authentication, purpose, 'server'));
  return { ...authentication, proof: signature(token, port, authentication, purpose) };
}

test('pairing is user-started, expiring, one-use, origin-bound and checks the exact loopback Host', async t => {
  let now = 0;
  const bridge = createChromeTabBridge({ now: () => now }); t.after(() => bridge.dispose());
  assert.deepEqual(bridge.status(), { state: 'idle' }); assert.equal(bridge.target(), null);
  const pairing = await bridge.begin(), port = Number(pairing.code.split('.')[0]);
  assert.match(pairing.code, /^\d+\.[a-f0-9]{32}$/); assert.equal(pairing.expiresAt, 120_000);
  assert.equal((await call(port, '/pair', { code: pairing.code, name: 'Page' }, { Origin: 'https://example.test' })).status, 403);
  assert.equal((await call(port, '/pair', { code: pairing.code, name: 'Page' }, { Host: `localhost:${port}` })).status, 403);
  assert.equal((await call(port, '/pair', { code: pairing.code, name: 'Page' }, { Origin: 'null' })).status, 403);
  now = 120_000;
  assert.equal((await call(port, '/pair', { code: pairing.code, name: 'Page' })).status, 403);
  const second = await bridge.begin(), secondPort = Number(second.code.split('.')[0]);
  const joined = await call(secondPort, '/pair', { code: second.code, name: 'Page' });
  assert.equal(joined.status, 200); assert.match(joined.value.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal((await call(secondPort, '/pair', { code: second.code, name: 'Page' })).status, 403);
  const auth = { Authorization: `Bearer ${joined.value.token}` };
  assert.equal((await call(secondPort, '/poll', {}, { ...auth, Origin: `chrome-extension://${'b'.repeat(32)}` })).status, 403);
  assert.equal((await call(secondPort, '/poll')).status, 403);
  assert.equal((await call(secondPort, '/poll?token=bad', {}, auth)).status, 400);
  assert.equal((await call(secondPort, '/disconnect', {}, auth)).status, 200);
  assert.equal(bridge.active(), false);
});

test('paired bridge serializes inspect, exact issued binding input, fresh captures, and bounded poll responses', async t => {
  const f = await connected(t); const source = f.bridge.target();
  assert.match(source.id, /^chrome:/); assert.equal(source.name, 'Chrome — Test page');
  assert.equal((await f.bridge.availability()).available, true);
  await assert.rejects(f.bridge.inspect('chrome:other'), /connection ended/);
  const observed = await finish(f, f.bridge.inspect(source.id), 'inspect', snapshot);
  assert.equal(observed.value.sourceId, source.id); assert.equal(observed.value.document, undefined, 'binding data stays private');
  const executing = f.bridge.execute(observed.value, { action: 'type', text: '42 $(nothing)', frame_id: 'observation', arbitrary: 'Runtime.evaluate' });
  const poll = await f.rpc('/poll'); assert.equal(poll.value.command.op, 'execute');
  assert.deepEqual(poll.value.command.action, { action: 'type', text: '42 $(nothing)' });
  assert.deepEqual(poll.value.command.expected, snapshot);
  assert.equal((await f.rpc('/authorize', { id: 'wrong' })).status, 409);
  assert.equal((await f.rpc('/authorize', { id: poll.value.command.id })).value.authorized, true);
  assert.equal((await f.rpc('/result', { id: 'wrong', ok: true, value: { executed: true } })).status, 409);
  const capture = f.bridge.capture();
  await f.rpc('/result', { id: poll.value.command.id, ok: true, value: { executed: true } });
  assert.deepEqual(await executing, { executed: true });
  assert.equal((await f.rpc('/authorize', { id: poll.value.command.id })).status, 409, 'consumed action cannot be authorized twice');
  const captured = (await finish(f, capture, 'capture', { data: image, snapshot })).value;
  assert.equal(captured.data, image); assert.equal(captured.target.sourceId, source.id);
  assert.equal(typeof captured.target.binding, 'string');
  // Extension 0.3.4 does not bind the scroll position, so its observations keep Relay's 15 s session limit.
  assert.equal(captured.target.scrollBound, undefined, 'a snapshot without a scroll position is not scroll-bound');
  // 0.3.5 does. Only a fixed flag leaves the bridge; the snapshot, scroll position included, stays private.
  const scrolled = (await finish(f, f.bridge.capture(), 'capture', { data: image, snapshot: { ...snapshot, viewport: { ...snapshot.viewport, pageX: 0, pageY: 640 } } })).value;
  assert.deepEqual(Object.keys(scrolled.target).sort(), ['binding', 'scrollBound', 'sourceId']);
  assert.equal(scrolled.target.scrollBound, true);
  assert.deepEqual((await f.rpc('/poll')).value, {}, 'empty poll is bounded');
  await assert.rejects(f.bridge.execute({ ...observed.value, sourceId: 'chrome:other' }, { action: 'key', key: 'Enter' }), /connection ended/);
  await assert.rejects(f.bridge.execute(observed.value, { action: 'key', key: 'Ctrl+L' }), /Unsupported/);
  await assert.rejects(f.bridge.execute(observed.value, { action: 'type', text: 'abc\n' }), /key actions/);
  await assert.rejects(f.bridge.execute(observed.value, { action: 'click', x: NaN, y: 1 }), /coordinates/);
});

test('remembered browser reconnects after restart only inside a new explicit share and receives no old binding', async t => {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const filePath = join(temp.path, 'chrome-tab-trust.json');
  const first = await connected(t, { trustStore: createChromeTabTrustStore({ filePath }) });
  const trustToken = first.joined.value.trustToken;
  assert.match(trustToken, /^[A-Za-z0-9_-]{43}$/);
  const { value: oldBinding } = await finish(first, first.bridge.inspect(first.bridge.target().id), 'inspect', snapshot);
  await first.bridge.dispose();
  const bridge = createChromeTabBridge({ trustStore: createChromeTabTrustStore({ filePath }), pollTimeoutMs: 40 });
  t.after(() => bridge.dispose());
  assert.equal(bridge.active(), false);
  const request = { credentialId: credential(trustToken).credentialId, challenge: randomBytes(32).toString('base64url'), purpose: 'connect' };
  await assert.rejects(call(first.port, '/proof', request), /ECONNREFUSED/, 'startup does not open a listener or restore sharing');
  const pairing = await bridge.begin(), port = Number(pairing.code.split('.')[0]);
  assert.equal(port, first.port); assert.equal(pairing.remembered, true);
  assert.equal((await call(port, '/poll', {}, first.headers)).status, 403, 'old session token cannot return');
  assert.equal((await call(port, '/proof', request, { Origin: `chrome-extension://${'b'.repeat(32)}` })).status, 403);
  assert.equal((await call(port, '/proof', { ...request, credentialId: '0'.repeat(64) })).status, 403);
  assert.equal((await call(port, '/reconnect', { trustToken, name: 'Page' })).status, 403, 'obsolete raw-credential requests cannot authenticate');
  const authentication = await authenticate(port, trustToken, 'connect');
  assert.equal(JSON.stringify(authentication).includes(trustToken), false);
  const joined = await call(port, '/reconnect', { ...authentication, name: 'Page' });
  assert.equal(joined.status, 200); assert.notEqual(joined.value.token, first.joined.value.token);
  assert.notEqual(bridge.target().id, oldBinding.sourceId);
  assert.equal(joined.value.trustToken, undefined, 'a remembered connection does not rotate or retransmit its long-lived credential');
  await assert.rejects(bridge.execute(oldBinding, { action: 'key', key: 'Enter' }), /connection ended/);
  assert.equal((await call(port, '/reconnect', { ...authentication, name: 'Other page' })).status, 403, 'cannot replace an active shared tab');
  assert.equal((await call(port, '/proof', request)).status, 403, 'new connect proofs cannot be issued during sharing');
  assert.equal((await call(port, '/forget', await authenticate(port, trustToken, 'forget'))).status, 200);
  assert.equal(bridge.active(), false);
  const next = await bridge.begin(); assert.equal(next.remembered, false);
  assert.equal((await call(Number(next.code.split('.')[0]), '/proof', request)).status, 403, 'forget revokes the remembered browser');
});

test('forgetting an old pairing preserves the currently displayed manual or automatic invitation', async t => {
  for (const automatic of [false, true]) {
    const temp = tempWorkspace(); t.after(() => temp.cleanup());
    const trustStore = createChromeTabTrustStore({ filePath: join(temp.path, 'chrome-tab-trust.json') });
    const token = randomBytes(32).toString('base64url'); trustStore.remember(origin, token);
    let now = 0;
    const bridge = createChromeTabBridge({ trustStore, now: () => now }); t.after(() => bridge.dispose());
    const pairing = await bridge.begin({ automatic }), port = Number(pairing.code.split('.')[0]);
    const authentication = await authenticate(port, token, 'forget');
    now = 25_000;
    assert.equal((await call(port, '/forget', authentication)).status, 200);
    assert.equal(trustStore.hasTrusted(), false);
    assert.deepEqual(bridge.status(), { state: 'pairing' }, 'Forget must not close the fresh invitation already visible in Relay');
    assert.equal(bridge.active(), false, 'revoking trust never starts a share');
    const request = { credentialId: credential(token).credentialId, challenge: randomBytes(32).toString('base64url'), purpose: automatic ? 'automatic_connect' : 'connect' };
    assert.equal((await call(port, '/proof', request)).status, 403, 'revoked credentials cannot reconnect');
    now = pairing.expiresAt - 1;
    const joined = await call(port, '/pair', { code: pairing.code, name: 'Fresh pairing' });
    assert.equal(joined.status, 200, 'the same displayed code still pairs');
    assert.notEqual(joined.value.trustToken, token);
    assert.equal((await call(port, '/forget', await authenticate(port, joined.value.trustToken, 'forget'))).status, 200);
    assert.equal(bridge.active(), false, 'Forget still disconnects its own initial paired session');
  }
});

test('forget does not extend the surviving invitation deadline', async t => {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const trustStore = createChromeTabTrustStore({ filePath: join(temp.path, 'chrome-tab-trust.json') });
  const token = randomBytes(32).toString('base64url'); trustStore.remember(origin, token);
  let now = 0;
  const bridge = createChromeTabBridge({ trustStore, now: () => now }); t.after(() => bridge.dispose());
  const pairing = await bridge.begin(), port = Number(pairing.code.split('.')[0]);
  now = pairing.expiresAt - 1;
  assert.equal((await call(port, '/forget', await authenticate(port, token, 'forget'))).status, 200);
  now = pairing.expiresAt;
  assert.equal((await call(port, '/pair', { code: pairing.code, name: 'Expired' })).status, 403);
  assert.equal(bridge.active(), false);
});

test('successful pairing or reconnect invalidates in-flight invitation proofs before a new session starts', async t => {
  for (const reconnect of [false, true]) {
    const temp = tempWorkspace(); t.after(() => temp.cleanup());
    const trustStore = createChromeTabTrustStore({ filePath: join(temp.path, 'chrome-tab-trust.json') });
    const token = randomBytes(32).toString('base64url'); trustStore.remember(origin, token);
    const bridge = createChromeTabBridge({ trustStore }); t.after(() => bridge.dispose());
    const pairing = await bridge.begin(), port = Number(pairing.code.split('.')[0]);
    const delayedForget = await authenticate(port, token, 'forget');
    const joined = reconnect
      ? await call(port, '/reconnect', { ...await authenticate(port, token, 'connect'), name: 'Current page' })
      : await call(port, '/pair', { code: pairing.code, name: 'Current page' });
    assert.equal(joined.status, 200);
    const source = bridge.target();
    assert.equal((await call(port, '/forget', delayedForget)).status, 403, 'an invitation proof cannot affect the new session');
    assert.deepEqual(bridge.target(), source);
    assert.equal(trustStore.verify(origin, token), true);
    const activeToken = reconnect ? token : joined.value.trustToken;
    assert.equal((await call(port, '/forget', await authenticate(port, activeToken, 'forget'))).status, 200);
    assert.equal(bridge.active(), false, 'a fresh proof for the actual session credential still disconnects');
  }
});

test('forgetting a different credential from the same extension origin leaves the current session intact', async t => {
  for (const reconnect of [false, true]) {
    const temp = tempWorkspace(); t.after(() => temp.cleanup());
    const trustStore = createChromeTabTrustStore({ filePath: join(temp.path, 'chrome-tab-trust.json') });
    const oldToken = randomBytes(32).toString('base64url'); trustStore.remember(origin, oldToken);
    const f = await connected(t, { trustStore });
    const currentToken = f.joined.value.trustToken;
    let port = f.port;
    if (reconnect) {
      const next = await f.bridge.begin(); port = Number(next.code.split('.')[0]);
      assert.equal((await call(port, '/reconnect', { ...await authenticate(port, currentToken, 'connect'), name: 'Reconnected' })).status, 200);
    }
    const source = f.bridge.target();
    assert.equal((await call(port, '/forget', await authenticate(port, oldToken, 'forget'))).status, 200);
    assert.equal(trustStore.verify(origin, oldToken), false);
    assert.equal(trustStore.verify(origin, currentToken), true);
    assert.deepEqual(f.bridge.target(), source);
    assert.equal((await call(port, '/forget', await authenticate(port, currentToken, 'forget'))).status, 200);
    assert.equal(f.bridge.active(), false);
  }
});

test('remembered browser cannot bypass an expired share window or redirect a busy saved port', async t => {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const store = createChromeTabTrustStore({ filePath: join(temp.path, 'chrome-tab-trust.json') });
  const trustToken = 'a'.repeat(42) + 'A'; store.remember(origin, trustToken);
  const occupying = http.createServer((_req, res) => { res.writeHead(500); res.end(); });
  await new Promise(resolve => occupying.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => occupying.close(resolve)));
  const busyPort = occupying.address().port; store.setPort(busyPort);
  let now = 0;
  const bridge = createChromeTabBridge({ trustStore: store, now: () => now }); t.after(() => bridge.dispose());
  const pairing = await bridge.begin(), port = Number(pairing.code.split('.')[0]);
  assert.notEqual(port, busyPort); assert.equal(pairing.remembered, false, 'new endpoint requires the code again');
  now = 110_000;
  const authentication = await authenticate(port, trustToken, 'connect');
  now = 120_001;
  assert.equal((await call(port, '/reconnect', { ...authentication, name: 'Page' })).status, 403, 'even an unexpired proof cannot extend the explicit share window');
  assert.equal((await call(port, '/proof', { credentialId: authentication.credentialId, challenge: authentication.challenge, purpose: 'connect' })).status, 403);
  assert.equal(bridge.active(), false);
});

test('proof nonces are single-use, role- and purpose-bound, and canceled invitations revoke them', async t => {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const trustStore = createChromeTabTrustStore({ filePath: join(temp.path, 'chrome-tab-trust.json') });
  const token = randomBytes(32).toString('base64url'); trustStore.remember(origin, token);
  const bridge = createChromeTabBridge({ trustStore }); t.after(() => bridge.dispose());
  const pairing = await bridge.begin(), port = Number(pairing.code.split('.')[0]);
  const reflected = await authenticate(port, token, 'connect');
  const serverProof = signature(token, port, reflected, 'connect', 'server');
  assert.equal((await call(port, '/reconnect', { ...reflected, proof: serverProof, name: 'Page' })).status, 403, 'server response is not a client credential');
  assert.equal((await call(port, '/reconnect', { ...reflected, name: 'Page' })).status, 403, 'failed authentication also consumes the nonce');
  const connect = await authenticate(port, token, 'connect');
  assert.equal((await call(port, '/forget', connect)).status, 403, 'connect permission cannot forget the browser');
  assert.equal(trustStore.hasTrusted(), true);
  assert.equal((await call(port, '/reconnect', { ...connect, name: 'Page' })).status, 403, 'a nonce used on the wrong route cannot be reused');
  const forget = await authenticate(port, token, 'forget');
  assert.equal((await call(port, '/reconnect', { ...forget, name: 'Page' })).status, 403, 'forget permission cannot start sharing');
  assert.equal((await call(port, '/forget', forget)).status, 403);
  assert.equal(trustStore.hasTrusted(), true);
  const canceled = await authenticate(port, token, 'connect');
  bridge.reset();
  const replacement = await bridge.begin(); assert.equal(Number(replacement.code.split('.')[0]), port);
  assert.equal((await call(port, '/reconnect', { ...canceled, name: 'Page' })).status, 403, 'canceling the previous invitation invalidates its issued proofs');
  const current = await authenticate(port, token, 'connect');
  const joined = await call(port, '/reconnect', { ...current, name: 'Current page' });
  assert.equal(joined.status, 200);
  const source = bridge.target();
  assert.equal((await call(port, '/reconnect', { ...current, name: 'Replacement page' })).status, 403);
  assert.deepEqual(bridge.target(), source);
  const finalForget = await authenticate(port, token, 'forget');
  assert.equal((await call(port, '/forget', finalForget)).status, 200);
  assert.equal(bridge.active(), false); assert.equal(trustStore.hasTrusted(), false);
  const afterForget = await bridge.begin();
  assert.equal((await call(Number(afterForget.code.split('.')[0]), '/forget', finalForget)).status, 403, 'a successful forget proof cannot replay into a later invitation');
});

test('connect and forget proofs expire at thirty seconds without extending invitation or session permissions', async t => {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const trustStore = createChromeTabTrustStore({ filePath: join(temp.path, 'chrome-tab-trust.json') });
  const token = randomBytes(32).toString('base64url'); trustStore.remember(origin, token);
  let now = 0;
  const bridge = createChromeTabBridge({ trustStore, now: () => now }); t.after(() => bridge.dispose());
  const pairing = await bridge.begin(), port = Number(pairing.code.split('.')[0]);
  const expired = await authenticate(port, token, 'connect');
  now = 30_000;
  assert.equal((await call(port, '/reconnect', { ...expired, name: 'Page' })).status, 403);
  assert.equal(bridge.active(), false); assert.equal(trustStore.hasTrusted(), true);
  const fresh = await authenticate(port, token, 'connect');
  now = 59_999;
  assert.equal((await call(port, '/reconnect', { ...fresh, name: 'Page' })).status, 200, 'a fresh proof within its deadline succeeds');
  const expiredForget = await authenticate(port, token, 'forget'), source = bridge.target();
  now = 89_999;
  assert.equal((await call(port, '/forget', expiredForget)).status, 403);
  assert.deepEqual(bridge.target(), source); assert.equal(trustStore.hasTrusted(), true, 'expired forget cannot revoke trust or disrupt the active share');
  const freshForget = await authenticate(port, token, 'forget');
  assert.equal((await call(port, '/forget', freshForget)).status, 200);
  assert.equal(bridge.active(), false); assert.equal(trustStore.hasTrusted(), false);
});

test('canceling during listener startup settles every begin and leaves only the latest invitation', async t => {
  const bridge = createChromeTabBridge(); t.after(() => bridge.dispose());
  const first = bridge.begin(); const firstRejected = assert.rejects(first, /connection ended/);
  await Promise.resolve(); bridge.reset();
  const second = bridge.begin(); const secondRejected = assert.rejects(second, /connection ended/);
  await Promise.resolve();
  const third = bridge.begin();
  let timer;
  try {
    const values = await Promise.race([
      Promise.all([firstRejected, secondRejected, third]),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Canceled listener did not settle')), 1500); }),
    ]);
    assert.equal(bridge.status().state, 'pairing');
    const latest = values[2];
    assert.equal((await call(Number(latest.code.split('.')[0]), '/pair', { code: latest.code, name: 'Latest' })).status, 200);
  } finally { clearTimeout(timer); }
});

test('automatic proof is permitted once only inside a fresh automatic invitation', async t => {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const store = createChromeTabTrustStore({ filePath: join(temp.path, 'chrome-tab-trust.json') });
  const f = await connected(t, { trustStore: store });
  const token = f.joined.value.trustToken;
  const credentialId = credential(token).credentialId, challenge = randomBytes(32).toString('base64url');
  assert.equal(f.bridge.hasRemembered(), true);
  const manual = await f.bridge.begin(), manualPort = Number(manual.code.split('.')[0]);
  assert.equal((await call(manualPort, '/proof', { credentialId, challenge, purpose: 'automatic_connect' })).status, 403);
  const automatic = await f.bridge.begin({ automatic: true }), port = Number(automatic.code.split('.')[0]);
  const proof = await authenticate(port, token, 'automatic_connect');
  assert.equal((await call(port, '/proof', { credentialId, challenge, purpose: 'automatic_connect' })).status, 403, 'failed or unsupported tab cannot cause repeated auto-attach within one invitation');
  assert.equal((await call(port, '/reconnect', { ...proof, automatic: true, name: 'Selected fixture' })).status, 200);
  assert.equal(f.bridge.active(), true);
  await f.bridge.begin({ automatic: true });
  assert.equal((await call(port, '/reconnect', { ...proof, automatic: true, name: 'Old request' })).status, 403, 'old automatic request cannot attach to a later conversation');
});

test('recoverable capture and stale-observation errors preserve the connection but never replay input', async t => {
  const f = await connected(t);
  const reading = f.bridge.capture(); const rejected = assert.rejects(reading, { code: 'chrome_frame_changed' });
  const command = (await f.rpc('/poll')).value.command;
  await f.rpc('/result', { id: command.id, ok: false, error: 'frame_changed' }); await rejected;
  assert.equal(f.bridge.active(), true);
  const captured = await finish(f, f.bridge.capture(), 'capture', { data: image, snapshot });
  const executing = f.bridge.execute(captured.value.target, { action: 'click', x: 200, y: 300 });
  const executionRejected = assert.rejects(executing, { code: 'chrome_target_changed' });
  const action = (await f.rpc('/poll')).value.command;
  await f.rpc('/result', { id: action.id, ok: false, error: 'stale_target' }); await executionRejected;
  assert.equal(f.bridge.active(), true);
  assert.deepEqual((await f.rpc('/poll')).value, {}, 'failed input is not queued again');
});

test('navigation during input preserves viewing but invalidates observations and never replays the uncertain action', async t => {
  const stops = [];
  const f = await connected(t, { onStop: detail => stops.push(detail) });
  const source = f.bridge.target();
  const captured = await finish(f, f.bridge.capture(), 'capture', { data: image, snapshot });
  const executing = f.bridge.execute(captured.value.target, { action: 'click', x: 200, y: 300 });
  const rejected = assert.rejects(executing, { code: 'chrome_input_interrupted' });
  const command = (await f.rpc('/poll')).value.command;
  assert.equal((await f.rpc('/authorize', { id: command.id })).value.authorized, true);
  await f.rpc('/result', { id: command.id, ok: false, error: 'input_interrupted' }); await rejected;
  assert.deepEqual(f.bridge.target(), source);
  assert.deepEqual(stops, [], 'uncertain input does not destroy the selected tab view');
  assert.equal((await f.rpc('/authorize', { id: command.id })).status, 409, 'interrupted input is consumed');
  assert.deepEqual((await f.rpc('/poll')).value, {}, 'uncertain input is not queued again');
  await assert.rejects(f.bridge.execute(captured.value.target, { action: 'click', x: 200, y: 300 }), /connection ended/, 'an old observation cannot initiate input after navigation');
  const fresh = await finish(f, f.bridge.capture(), 'capture', { data: image, snapshot: { ...snapshot, document: 'document-B' } });
  assert.equal(fresh.value.target.sourceId, source.id);
  assert.notEqual(fresh.value.target.binding, captured.value.target.binding);
  const next = await finish(f, f.bridge.execute(fresh.value.target, { action: 'key', key: 'Tab' }), 'execute', { executed: true });
  assert.equal(next.value.executed, true, 'a separately authorized action can use a new observation');
});

test('input-interrupted receipts are not accepted for reads and disconnect diagnostics are fixed reason codes', async t => {
  const stops = [];
  const f = await connected(t, { onStop: detail => stops.push(detail) });
  const reading = f.bridge.capture(), rejected = assert.rejects(reading, /could not complete/);
  const command = (await f.rpc('/poll')).value.command;
  await f.rpc('/result', { id: command.id, ok: false, error: 'input_interrupted' }); await rejected;
  assert.equal(f.bridge.active(), false);
  assert.equal(stops[0].reason, 'operation_failed');
  for (const reason of ['debugger_detached', 'tab_closed', 'protected_target', 'browser_dialog', 'transport_error', 'operation_failed', 'client_stopped', 'https://private.invalid/?secret=raw-error']) {
    const records = [], fixture = await connected(t, { onStop: detail => records.push(detail) });
    await fixture.rpc('/disconnect', { reason });
    assert.deepEqual(records.map(({ sourceId, reason }) => ({ sourceId, reason })), [{ sourceId: fixture.joined.value.source.id, reason: reason.startsWith('https:') ? 'extension_disconnected' : reason }]);
    // Every end now says how long the session lived and which extension opened it - fixed values, never page data.
    assert.equal(records[0].extensionVersion, 'unreported', 'this fixture client does not report a version');
    assert.ok(Number.isFinite(records[0].ageMs) && records[0].ageMs >= 0);
  }
  // Extensions 0.3.0-0.3.2 disconnect with an empty body. That is named, so a stale extension still enabled in Chrome
  // shows up as itself - on 20 October an old one was the leading suspect and the log could not say so.
  const legacy = [], old = await connected(t, { onStop: detail => legacy.push(detail) });
  await old.rpc('/disconnect', {});
  assert.equal(legacy[0].reason, 'legacy_extension_disconnected');
});

test('a session from an older or silent extension is reported as outdated against the bundled version', async t => {
  // Chrome runs replaced extension files only after Reload. On 20 October every share still reported 0.3.5 while 0.3.6
  // was the fix under test, and nothing in Relay said so (audit, 2026-10-21).
  const cases = [['0.3.5', true], [undefined, true], ['0.3.7', false], ['0.3.10', false], ['0.4.0', false], ['0.2.9', true], ['1.0.0', false], ['not-a-version', true]];
  for (const [version, outdated] of cases) {
    const starts = [];
    const bridge = createChromeTabBridge({ expectedExtensionVersion: '0.3.7', onStart: detail => starts.push(detail) }); t.after(() => bridge.dispose());
    assert.equal(bridge.extension(), null, 'nothing is known before a session');
    const pairing = await bridge.begin(), port = Number(pairing.code.split('.')[0]);
    assert.equal((await call(port, '/pair', { code: pairing.code, name: 'Page', ...(version ? { version } : {}) })).status, 200);
    const running = version && /^\d+\.\d+\.\d+$/.test(version) ? version : 'unreported';
    assert.deepEqual(starts.map(({ extensionVersion, expectedExtensionVersion, extensionOutdated }) => ({ extensionVersion, expectedExtensionVersion, extensionOutdated })),
      [{ extensionVersion: running, expectedExtensionVersion: '0.3.7', extensionOutdated: outdated }], String(version));
    assert.deepEqual(bridge.extension(), { expected: '0.3.7', running, outdated }, String(version));
    bridge.reset();
    assert.deepEqual(bridge.extension(), { expected: '0.3.7', running, outdated }, 'the last result outlives its session, for Share screen');
  }
  // Without a readable bundled version nothing is compared or claimed.
  const starts = [], bridge = createChromeTabBridge({ onStart: detail => starts.push(detail) }); t.after(() => bridge.dispose());
  const pairing = await bridge.begin();
  await call(Number(pairing.code.split('.')[0]), '/pair', { code: pairing.code, name: 'Page', version: '0.3.5' });
  assert.equal(bridge.extension(), null); assert.equal('extensionOutdated' in starts[0], false);
});

test('a browser that still runs the extension release 3.2.0 shipped is named outdated by the one this build bundles', async t => {
  // 3.2.0 shipped Relay Tab 0.3.8. The redesign changed the popup and gave the worker a `disconnect` message under the
  // same number, so new files beside a worker that was not reloaded could not be named: Stop sharing in the popup
  // answered that the extension could not respond, and Relay had no notice to show. The bundled manifest's version is
  // what electron/main.js gives the bridge.
  const { bundledExtensionVersion } = await import('../electron/chrome-extension-package.js');
  const expected = bundledExtensionVersion(fileURLToPath(new URL('../extensions/relay-tab/', import.meta.url))), starts = [];
  const bridge = createChromeTabBridge({ expectedExtensionVersion: expected, onStart: detail => starts.push(detail) }); t.after(() => bridge.dispose());
  const pairing = await bridge.begin();
  assert.equal((await call(Number(pairing.code.split('.')[0]), '/pair', { code: pairing.code, name: 'Page', version: '0.3.8' })).status, 200);
  assert.deepEqual(bridge.extension(), { expected, running: '0.3.8', outdated: true });
  assert.equal(starts[0].extensionOutdated, true);
});

test('Relay takes the expected extension version from the manifest it bundles, logs an outdated one and tells the page', async () => {
  const { bundledExtensionVersion } = await import('../electron/chrome-extension-package.js');
  const manifest = JSON.parse(readFileSync(new URL('../extensions/relay-tab/manifest.json', import.meta.url), 'utf8'));
  assert.equal(bundledExtensionVersion(fileURLToPath(new URL('../extensions/relay-tab/', import.meta.url))), manifest.version);
  assert.equal(bundledExtensionVersion(fileURLToPath(new URL('./', import.meta.url))), undefined, 'no manifest: no claim');
  const main = readFileSync(new URL('../electron/main.js', import.meta.url), 'utf8');
  assert.match(main, /expectedExtensionVersion: bundledExtensionVersion\(join\(projectRoot, 'extensions', 'relay-tab'\)\)/);
  const onStart = main.slice(main.indexOf('onStart: ({ automatic, extensionVersion, expectedExtensionVersion, extensionOutdated }) => {'), main.indexOf('}, onStop:'));
  assert.ok(onStart.length > 0 && onStart.length < 1500, 'the start handler is where this test expects it');
  assert.match(onStart, /if \(extensionOutdated\) desktopLog\("warn", "chrome\.extension\.outdated", \{ expected: expectedExtensionVersion, running: extensionVersion \}\)/);
  assert.match(onStart, /'relay-chrome-extension'/);
  const { chromeExtensionOutdatedBanner } = await import('../lib/integrations/chromeReadEnd.ts');
  assert.match(chromeExtensionOutdatedBanner('0.3.7', '0.3.5'), /^Reload Relay Tab in chrome:\/\/extensions \(expected 0\.3\.7, running 0\.3\.5\)\./);
  assert.match(chromeExtensionOutdatedBanner('0.3.7', 'unreported'), /\(expected 0\.3\.7, running an older version\)/);
  // app/ScreenShare.tsx has no component harness; pin that it shows this banner from both the live event and Share screen.
  const page = readFileSync(new URL('../app/ScreenShare.tsx', import.meta.url), 'utf8');
  assert.match(page, /window\.addEventListener\("relay-chrome-extension", reported\)/);
  assert.match(page, /if \(capability\.chromeExtension\) setExtensionOutdated\(/);
  assert.match(page, /\{extensionOutdated && <span role="alert">\{chromeExtensionOutdatedBanner\(extensionOutdated\.expected, extensionOutdated\.running\)\}/);
  assert.match(readFileSync(new URL('../lib/integrations/screenRoute.ts', import.meta.url), 'utf8'), /chromeExtension: chromeTabBridge\(\)\?\.extension\?\.\(\) \?\? null/);
});

test('the bridge keeps what the extension did during the latest automatic invitation, and Relay can forget every browser', async t => {
  // A timed-out page request used to say "browser pairing is remembered" also after Forget in the extension, or with
  // that Chrome paired to Fixer instead (audit, 2026-10-21).
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const store = createChromeTabTrustStore({ filePath: join(temp.path, 'trust.json') });
  const bridge = createChromeTabBridge({ trustStore: store }); t.after(() => bridge.dispose());
  const first = await bridge.begin(), firstPort = Number(first.code.split('.')[0]);
  const token = (await call(firstPort, '/pair', { code: first.code, name: 'Page' })).value.trustToken;
  assert.equal(bridge.invitation(), null, 'a manual invitation has no automatic proof to report');
  const portOf = invitation => Number(invitation.code.split('.')[0]);
  let port = portOf(await bridge.begin({ automatic: true }));
  assert.deepEqual(bridge.invitation(), { proof: 'none' });
  const stranger = credential(randomBytes(32).toString('base64url'));
  assert.equal((await call(port, '/proof', { credentialId: stranger.credentialId, challenge: randomBytes(32).toString('base64url'), purpose: 'automatic_connect' })).status, 403);
  assert.deepEqual(bridge.invitation(), { proof: 'rejected' });
  bridge.reset();
  assert.deepEqual(bridge.invitation(), { proof: 'rejected' }, 'kept after its invitation ended, for the failure message');
  port = portOf(await bridge.begin({ automatic: true }));
  await authenticate(port, token, 'automatic_connect');
  assert.deepEqual(bridge.invitation(), { proof: 'accepted' });
  port = portOf(await bridge.begin({ automatic: true }));
  assert.equal(bridge.forgetBrowsers(), 1);
  assert.equal(store.hasTrusted(), false); assert.equal(bridge.hasRemembered(), false);
  assert.deepEqual(bridge.status(), { state: 'idle' }, 'the open invitation ended with it');
  port = portOf(await bridge.begin({ automatic: true }));
  assert.equal((await call(port, '/proof', { credentialId: credential(token).credentialId, challenge: randomBytes(32).toString('base64url'), purpose: 'automatic_connect' })).status, 403);
  assert.deepEqual(bridge.invitation(), { proof: 'rejected' }, 'the forgotten browser is now a stranger');
});

test('canceling an image read preserves the paired tab and discards its late result', async t => {
  const stops = [];
  const f = await connected(t, { onStop: detail => stops.push(detail) });
  const source = f.bridge.target(), abort = new AbortController();
  const reading = f.bridge.capture(abort.signal), rejected = assert.rejects(reading, { code: 'chrome_read_unavailable' });
  const old = (await f.rpc('/poll')).value.command;
  abort.abort(); await rejected;
  assert.deepEqual(f.bridge.target(), source, 'canceling a frame does not revoke the selected source');
  assert.deepEqual(stops, []);
  const replacement = f.bridge.capture();
  assert.equal((await f.rpc('/result', { id: old.id, ok: true, value: { data: image, snapshot } })).value.ignored, true);
  assert.equal((await f.rpc('/authorize', { id: old.id })).status, 409);
  assert.equal((await f.rpc('/result', { id: old.id, ok: true, value: {} })).status, 409, 'a retired result is consumed once');
  const frame = await finish(f, replacement, 'capture', { data: image, snapshot: { ...snapshot, document: 'fresh-after-cancel' } });
  assert.equal(frame.value.target.sourceId, source.id);
});

test('a queued read cancellation does not interrupt a separately authorized input', async t => {
  const f = await connected(t);
  const { value: binding } = await finish(f, f.bridge.inspect(f.bridge.target().id), 'inspect', snapshot);
  const executing = f.bridge.execute(binding, { action: 'click', x: 50, y: 50 });
  const action = (await f.rpc('/poll')).value.command;
  const abort = new AbortController(), reading = f.bridge.capture(abort.signal);
  const rejected = assert.rejects(reading, { code: 'chrome_read_unavailable' });
  abort.abort(); await rejected;
  assert.equal(f.bridge.active(), true);
  assert.equal((await f.rpc('/authorize', { id: action.id })).value.authorized, true);
  await f.rpc('/result', { id: action.id, ok: true, value: { executed: true } });
  assert.deepEqual(await executing, { executed: true });
  await finish(f, f.bridge.capture(), 'capture', { data: image, snapshot });
  assert.deepEqual((await f.rpc('/poll')).value, {}, 'the canceled queued read was never delivered');
});

test('capture and inspection timeout keep the session and consume only their own late read results', async t => {
  // Exercise real expiration, but leave successful follow-up reads enough time
  // for two HTTP round trips on a contended two-core Windows runner.
  const f = await connected(t, { commandTimeoutMs: 1000 });
  for (const op of ['capture', 'inspect']) {
    const reading = op === 'capture' ? f.bridge.capture() : f.bridge.inspect(f.bridge.target().id);
    const rejected = assert.rejects(reading, { code: 'chrome_read_unavailable', reason: 'read_timeout' });
    const command = (await f.rpc('/poll')).value.command;
    await rejected;
    assert.equal(f.bridge.active(), true);
    assert.equal((await f.rpc('/result', { id: command.id, ok: true, value: op === 'capture' ? { data: image, snapshot } : snapshot })).value.ignored, true);
    await finish(f, f.bridge.capture(), 'capture', { data: image, snapshot });
  }
});

test('only read operations accept transient read_unavailable; the same error on input disconnects with a fixed reason', async t => {
  const stops = [], f = await connected(t, { onStop: detail => stops.push(detail) });
  for (const op of ['capture', 'inspect']) {
    const reading = op === 'capture' ? f.bridge.capture() : f.bridge.inspect(f.bridge.target().id);
    const rejected = assert.rejects(reading, { code: 'chrome_read_unavailable' });
    const command = (await f.rpc('/poll')).value.command;
    await f.rpc('/result', { id: command.id, ok: false, error: 'read_unavailable' }); await rejected;
    assert.equal(f.bridge.active(), true);
  }
  const { value: binding } = await finish(f, f.bridge.inspect(f.bridge.target().id), 'inspect', snapshot);
  const executing = f.bridge.execute(binding, { action: 'key', key: 'Enter' });
  const rejected = assert.rejects(executing, /could not complete/), action = (await f.rpc('/poll')).value.command;
  await f.rpc('/result', { id: action.id, ok: false, error: 'read_unavailable' }); await rejected;
  assert.equal(f.bridge.active(), false);
  assert.deepEqual(stops.map(({ sourceId, reason, op }) => ({ sourceId, reason, op })), [{ sourceId: binding.sourceId, reason: 'operation_failed', op: 'execute' }],
    'the stop record names the operation that failed');
});

test('queued input cancellation revokes all queued input without interrupting the active read', async t => {
  const stops = [];
  const f = await connected(t, { onStop: detail => stops.push(detail) });
  const { value: binding } = await finish(f, f.bridge.inspect(f.bridge.target().id), 'inspect', snapshot);
  const capture = f.bridge.capture();
  const first = await f.rpc('/poll'); assert.equal(first.value.command.op, 'capture');
  const abort = new AbortController();
  const input = f.bridge.execute(binding, { action: 'click', x: 500, y: 500 }, abort.signal);
  const inputRejected = assert.rejects(input);
  const otherQueued = f.bridge.execute(binding, { action: 'key', key: 'Enter' });
  const otherRejected = assert.rejects(otherQueued, { code: 'chrome_input_revoked' });
  abort.abort();
  await inputRejected;
  await f.rpc('/result', { id: first.value.command.id, ok: true, value: { data: image, snapshot } });
  assert.equal((await capture).data, image); await otherRejected;
  assert.equal(f.bridge.active(), true); assert.deepEqual(stops, []);
  assert.deepEqual((await f.rpc('/poll')).value, {}, 'neither queued input may dispatch after revocation');
});

test('revoking active input preserves viewing, rejects further authorization and ignores its late receipt exactly once', async t => {
  const stops = [], f = await connected(t, { onStop: detail => stops.push(detail) });
  const { value: binding } = await finish(f, f.bridge.inspect(f.bridge.target().id), 'inspect', snapshot);
  const abort = new AbortController();
  const input = f.bridge.execute(binding, { action: 'click', x: 500, y: 500 }, abort.signal), rejected = assert.rejects(input, { code: 'chrome_input_revoked' });
  const action = (await f.rpc('/poll')).value.command;
  assert.equal((await f.rpc('/authorize', { id: action.id })).status, 200);
  const queued = f.bridge.execute(binding, { action: 'key', key: 'Enter' }), queuedRejected = assert.rejects(queued, { code: 'chrome_input_revoked' });
  abort.abort(); await rejected; await queuedRejected;
  assert.equal((await f.rpc('/authorize', { id: action.id })).status, 409);
  assert.equal(f.bridge.active(), true); assert.deepEqual(stops, []);
  const reading = f.bridge.capture();
  assert.deepEqual((await f.rpc('/result', { id: action.id, ok: false, error: 'action_revoked' })).value, { ignored: true });
  assert.equal((await f.rpc('/result', { id: action.id, ok: true, value: { executed: true } })).status, 409);
  assert.equal((await finish(f, reading, 'capture', { data: image, snapshot })).value.data, image);
  assert.deepEqual((await f.rpc('/poll')).value, {});
  await assert.rejects(f.bridge.execute(binding, { action: 'key', key: 'Enter' }), /connection ended/, 'old observations are revoked');
});

test('reset revokes delivered action authorization and new pairing cannot reuse old bindings', async t => {
  const f = await connected(t);
  const { value: binding } = await finish(f, f.bridge.inspect(f.bridge.target().id), 'inspect', snapshot);
  const input = f.bridge.execute(binding, { action: 'key', key: 'Enter' }); const rejected = assert.rejects(input, /connection ended/);
  const command = (await f.rpc('/poll')).value.command; assert.equal(command.op, 'execute');
  f.bridge.reset(); await rejected;
  const second = await f.bridge.begin();
  const port = Number(second.code.split('.')[0]); await call(port, '/pair', { code: second.code, name: 'Other' });
  await assert.rejects(f.bridge.execute(binding, { action: 'key', key: 'Enter' }), /connection ended/);
});

test('failed, oversized or timed-out input commands close the session without leaking errors or retrying', async t => {
  const f = await connected(t, { commandTimeoutMs: 60 });
  const reading = f.bridge.capture(); const rejected = assert.rejects(reading, /could not complete/);
  const command = (await f.rpc('/poll')).value.command;
  await f.rpc('/result', { id: command.id, ok: false, error: 'private-token-should-not-appear' });
  await rejected; assert.equal(f.bridge.active(), false);
  const g = await connected(t);
  const frame = g.bridge.capture(); const frameRejected = assert.rejects(frame, /invalid or oversized/);
  const frameCommand = (await g.rpc('/poll')).value.command;
  await g.rpc('/result', { id: frameCommand.id, ok: true, value: { data: 'data:image/jpeg;base64,' + 'A'.repeat(2_000_001) } });
  await frameRejected;
  const h = await connected(t, { commandTimeoutMs: 30 });
  const { value: binding } = await finish(h, h.bridge.inspect(h.bridge.target().id), 'inspect', snapshot);
  await assert.rejects(h.bridge.execute(binding, { action: 'key', key: 'Enter' }), /connection ended/); assert.equal(h.bridge.active(), false);
});
