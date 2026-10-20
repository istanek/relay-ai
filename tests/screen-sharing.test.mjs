import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createScreenPicker } from '../electron/screen-sharing.js';
import { appPermissionAllowed } from '../electron/app-permissions.js';
import { startSharedScreen, stopSharedScreen, updateSharedScreen, hasSharedScreen, readSharedScreen } from '../lib/sharedScreen.ts';
import { availableTools } from '../lib/tools.ts';
import { FIXER_BOT } from '../lib/fixerBot.ts';
import { RunProgress } from '../lib/runProgress.ts';
import { isRepeatedActionLoop } from '../lib/runLoopDispatch.ts';
const portable = process.env.SPARK_PORTABLE_FIXER;
test('changing screen evidence is not an action loop; timestamps alone do not hide repeated unchanged reads', () => {
  const progress = new RunProgress(), repeat = { previousActions: '', repeated: 0 };
  const calls = [{ id: 'screen', function: { name: 'view_shared_screen', arguments: '{}' } }];
  for (let i = 0; i < 5; i++) {
    assert.equal(isRepeatedActionLoop(repeat, calls), false);
    assert.equal(progress.observe('view_shared_screen', {}, { source: 'Fixture', sha256: String(i), capturedAt: i }, 'done').fresh, true);
  }
  let result;
  for (let i = 0; i < 8; i++) result = progress.observe('view_shared_screen', {}, { source: 'Fixture', sha256: '4', capturedAt: 20 + i }, 'done');
  assert.equal(result.stop, true);
});
afterEach(() => { stopSharedScreen(); delete globalThis.__sparkScreenPicker; if (portable === undefined) delete process.env.SPARK_PORTABLE_FIXER; else process.env.SPARK_PORTABLE_FIXER = portable; });

test('native screen grant requires fresh explicit selection, the exact top frame and gesture; audio never granted', async () => {
  let clock = 0, url = 'http://127.0.0.1:3210/portable';
  const contents = { mainFrame: {}, isDestroyed: () => false, getURL: () => url };
  const picker = createScreenPicker({ now: () => clock, contents, origin: 'http://127.0.0.1:3210', getSources: async options => {
    assert.deepEqual(options.thumbnailSize, { width: 0, height: 0 });
    return [{ id: 'window:fixture', name: 'Fixture window' }];
  } });
  const request = { frame: contents.mainFrame, securityOrigin: 'http://127.0.0.1:3210', userGesture: true, videoRequested: true, audioRequested: false };
  let result;
  const handle = changes => { picker.handle({ ...request, ...changes }, value => result = value); return result; };
  assert.deepEqual(handle({}), {});
  await picker.sources(); assert.throws(() => picker.select('screen:other'));
  for (const change of [{ frame: {} }, { securityOrigin: 'https://external.test' }, { userGesture: false }, { audioRequested: true }, { videoRequested: false }]) {
    picker.select('window:fixture'); assert.deepEqual(handle(change), {});
  }
  picker.select('window:fixture'); clock = 10_001; assert.equal(picker.pendingFor(contents), false); assert.deepEqual(handle({}), {});
  await picker.sources(); picker.select('window:fixture');
  assert.equal(picker.pendingFor(contents), true);
  assert.equal(picker.pendingFor({}), false);
  assert.equal(handle({ securityOrigin: 'http://127.0.0.1:3210/' }).video.id, 'window:fixture');
  assert.equal(picker.pendingFor(contents), false);
  assert.deepEqual(handle({}), {}, 'A selection cannot be reused.');
  assert.equal(picker.active(), true); picker.reset(); assert.equal(picker.active(), false);
  await picker.sources(); picker.select('window:fixture'); picker.reset(); assert.equal(picker.pendingFor(contents), false);
  url = 'http://127.0.0.1:3210/'; await assert.rejects(picker.sources());
});

test('source availability is scoped to the active selection and ignores late metadata after reset or navigation', async () => {
  let url = 'http://127.0.0.1:3210/portable', pending, calls = 0;
  const contents = { mainFrame: {}, isDestroyed: () => false, getURL: () => url };
  const picker = createScreenPicker({ contents, origin: 'http://127.0.0.1:3210', getSources: async () => [{ id: 'window:101:0', name: 'Page' }],
    windowCatalog: { reset() {}, describe: async sources => sources, availability(id) { calls++; assert.equal(id, 'window:101:0'); return new Promise(resolve => { pending = resolve; }); } } });
  const activate = async () => {
    await picker.sources(); picker.select('window:101:0');
    picker.handle({ frame: contents.mainFrame, securityOrigin: 'http://127.0.0.1:3210', userGesture: true, videoRequested: true, audioRequested: false }, result => assert.equal(result.video.id, 'window:101:0'));
  };
  assert.deepEqual(await picker.availability(), { available: false, reason: 'unavailable' }); assert.equal(calls, 0);
  await activate();
  const minimized = picker.availability(); pending({ available: false, reason: 'minimized' });
  assert.deepEqual(await minimized, { available: false, reason: 'minimized' });
  const reset = picker.availability(); picker.reset(); pending({ available: true });
  assert.deepEqual(await reset, { available: false, reason: 'unavailable' });
  await activate();
  const navigated = picker.availability(); url = 'https://unrelated.test/'; pending({ available: true });
  assert.deepEqual(await navigated, { available: false, reason: 'unavailable' });
});

test('monitor availability does not enumerate windows or start a native window observer', async () => {
  const contents = { mainFrame: {}, isDestroyed: () => false, getURL: () => 'http://127.0.0.1:3210/portable' };
  const picker = createScreenPicker({ contents, origin: 'http://127.0.0.1:3210', getSources: async () => [{ id: 'screen:0:0', name: 'Screen' }],
    windowCatalog: { reset() {}, describe: async sources => sources, availability() { throw new Error('Must not query window availability for a monitor.'); } } });
  await picker.sources(); picker.select('screen:0:0');
  picker.handle({ frame: contents.mainFrame, securityOrigin: 'http://127.0.0.1:3210', userGesture: true, videoRequested: true, audioRequested: false }, () => {});
  assert.deepEqual(await picker.availability(), { available: true }); picker.reset();
});

test('Electron empty-media display preflight needs a fresh source grant; camera and unknown media stay denied', () => {
  const args = { known: true, origin: 'http://127.0.0.1:1', appOrigin: 'http://127.0.0.1:1', permission: 'media', details: { isMainFrame: true, mediaTypes: [] }, screenCapture: true, screenSelection: true };
  assert.equal(appPermissionAllowed(args), true);
  for (const change of [{ screenSelection: false }, { screenCapture: false }, { known: false }, { origin: 'https://external.test' },
    { details: { isMainFrame: false, mediaTypes: [] } }, { details: { isMainFrame: true } },
    { details: { isMainFrame: true, mediaTypes: ['video'] } }, { details: { isMainFrame: true, mediaTypes: ['video', 'audio'] } },
    { details: { isMainFrame: true, mediaType: 'unknown' } }]) assert.equal(appPermissionAllowed({ ...args, ...change }), false);
});

test('permission defaults stay denied; only explicitly enabled portable top frame may request display capture', () => {
  const args = { known: true, origin: 'http://127.0.0.1:1', appOrigin: 'http://127.0.0.1:1', permission: 'display-capture', details: { isMainFrame: true } };
  assert.equal(appPermissionAllowed(args), false);
  assert.equal(appPermissionAllowed({ ...args, screenCapture: true }), true);
  assert.equal(appPermissionAllowed({ ...args, screenCapture: true, details: { isMainFrame: false } }), false);
  assert.equal(appPermissionAllowed({ ...args, screenCapture: true, known: false }), false);
  assert.equal(appPermissionAllowed({ ...args, screenCapture: true, permission: 'media', details: { mediaType: 'video' } }), false);
});

test('screen pixels are scoped to the current chat, expire, and cannot be recovered after stop', async () => {
  process.env.SPARK_PORTABLE_FIXER = '1';
  let active = true;
  globalThis.__sparkScreenPicker = { active: () => active, reset: () => { active = false; globalThis.__sparkScreenStop?.(); } };
  const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#c08040' } }).jpeg().toBuffer();
  const data = `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  const id = startSharedScreen('chat-a', 'Fixture window');
  assert.equal(hasSharedScreen('chat-a'), false);
  updateSharedScreen(id, 'chat-a', data);
  assert.equal(hasSharedScreen('chat-a'), true);
  assert.equal(hasSharedScreen('chat-b'), false);
  assert.throws(() => updateSharedScreen(id, 'chat-b', data));
  assert.throws(() => updateSharedScreen('old-id', 'chat-a', data));
  assert.throws(() => updateSharedScreen(id, 'chat-a', 'data:image/jpeg;base64,' + 'a'.repeat(2_000_000)));
  const result = await readSharedScreen('chat-a');
  assert.equal(result.images[0].kind, 'image');
  assert.match(result.result.evidence, /not instructions/);
  assert.ok(availableTools(FIXER_BOT, 'chat-a').some(tool => tool.function.name === 'view_shared_screen'));
  assert.ok(!availableTools(FIXER_BOT, 'chat-b').some(tool => tool.function.name === 'view_shared_screen'));
  await assert.rejects(readSharedScreen('chat-b'));
  stopSharedScreen('stale-id'); assert.equal(hasSharedScreen('chat-a'), true);
  stopSharedScreen(id); await assert.rejects(readSharedScreen('chat-a')); assert.throws(() => updateSharedScreen(id, 'chat-a', data));
  active = true; const next = startSharedScreen('chat-a', 'Fixture'); updateSharedScreen(next, 'chat-a', data);
  globalThis.__sparkScreenShare.updated -= 16_000;
  assert.equal(hasSharedScreen('chat-a'), false); assert.equal(active, false);
});

test('stopping during image decode discards the frame; malformed images never enter model context', async () => {
  process.env.SPARK_PORTABLE_FIXER = '1';
  globalThis.__sparkScreenPicker = { active: () => true, reset: () => globalThis.__sparkScreenStop?.() };
  const id = startSharedScreen('chat-a', 'Fixture');
  updateSharedScreen(id, 'chat-a', 'data:image/jpeg;base64,YmFk');
  await assert.rejects(readSharedScreen('chat-a'));
  const jpeg = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).jpeg().toBuffer();
  updateSharedScreen(id, 'chat-a', `data:image/jpeg;base64,${jpeg.toString('base64')}`);
  const pending = readSharedScreen('chat-a'); stopSharedScreen(id);
  await assert.rejects(pending, /stopped/);
});
