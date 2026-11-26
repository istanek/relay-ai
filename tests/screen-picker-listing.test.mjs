import test from 'node:test';
import assert from 'node:assert/strict';
import { createScreenPicker, usesSystemPicker } from '../electron/screen-sharing.js';

function fixture(getSources, options = {}) {
  const contents = { mainFrame: {}, getURL: () => 'http://localhost:3210/', isDestroyed: () => false };
  const picker = createScreenPicker({ contents, origin: 'http://localhost:3210', path: '/', getSources, ...options });
  const request = { frame: contents.mainFrame, securityOrigin: 'http://localhost:3210', userGesture: true, videoRequested: true, audioRequested: false };
  return { picker, contents, handle() { let result; picker.handle(request, value => { result = value; }); return result; } };
}

test('picker lists every genuine native source without thumbnails or invented capture IDs', async () => {
  const sources = [{ id: 'window:101:0', name: 'Document title without browser name', thumbnail: 'must not escape' }, { id: 'window:102:0', name: 'Untitled - Notepad' }, { id: 'screen:0:0', name: 'Entire screen' }];
  const { picker } = fixture(async options => {
    assert.deepEqual(options, { types: ['window', 'screen'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false }); return sources;
  });
  assert.deepEqual(await picker.sources(), sources.map(({ id, name }) => ({ id, name })));
  assert.throws(() => picker.select('window:minimized-or-protected'), /available window/);
});

test('Linux Wayland uses the portal picker: screen-only listing, human-time budget, chosen source grants capture', async () => {
  assert.equal(usesSystemPicker({ platform: 'linux', ozonePlatform: 'wayland' }), true);
  assert.equal(usesSystemPicker({ platform: 'linux', ozonePlatform: '', sessionType: 'wayland' }), true);
  assert.equal(usesSystemPicker({ platform: 'linux', ozonePlatform: 'x11', sessionType: 'wayland' }), false);
  assert.equal(usesSystemPicker({ platform: 'win32', ozonePlatform: '', sessionType: 'wayland' }), false);
  let now = 0;
  const { picker, contents, handle } = fixture(async options => {
    assert.deepEqual(options, { types: ['screen'], thumbnailSize: { width: 0, height: 0 }, fetchWindowIcons: false });
    now += 60_000; // the person takes a minute in the portal dialog
    return [{ id: 'screen:1:0:s', name: 'Entire screen' }];
  }, { systemPicker: true, now: () => now });
  assert.equal(picker.systemPicker, true);
  assert.deepEqual(await picker.sources(), [{ id: 'screen:1:0:s', name: 'Chosen in the system picker' }]);
  picker.select('screen:1:0:s'); assert.equal(picker.pendingFor(contents), true);
  assert.deepEqual(handle(), { video: { id: 'screen:1:0:s', name: 'Chosen in the system picker' } });
  const slow = fixture(() => new Promise(() => {}), { systemPicker: true, sourceTimeoutMs: 10 });
  await assert.rejects(slow.picker.sources(), /system screen picker was not answered in time/);
});

test('refresh disarms an old selection before enumeration resolves or fails', async () => {
  let rejectRefresh, attempt = 0;
  const { picker, contents, handle } = fixture(() => ++attempt === 1 ? Promise.resolve([{ id: 'window:101:0', name: 'Window' }]) : new Promise((_, reject) => { rejectRefresh = reject; }));
  await picker.sources(); picker.select('window:101:0'); assert.equal(picker.pendingFor(contents), true);
  const pending = picker.sources(); assert.equal(picker.pendingFor(contents), false); assert.deepEqual(handle(), {});
  rejectRefresh(new Error('Native listing failed')); await assert.rejects(pending, /Native listing failed/);
  assert.throws(() => picker.select('window:101:0'), /Open the screen picker|available window/);
});

test('a timed-out listing cannot arm sources later; a new retry can succeed', async () => {
  let complete, attempt = 0;
  const { picker } = fixture(() => ++attempt === 1 ? new Promise(resolve => { complete = resolve; }) : Promise.resolve([{ id: 'window:102:0', name: 'Recovered' }]), { sourceTimeoutMs: 10 });
  await assert.rejects(picker.sources(), /Listing windows took too long/);
  complete([{ id: 'window:101:0', name: 'Late' }]); await new Promise(resolve => setImmediate(resolve));
  assert.throws(() => picker.select('window:101:0'), /Open the screen picker|available window/);
  assert.deepEqual(await picker.sources(), [{ id: 'window:102:0', name: 'Recovered' }]);
});

test('cancel and overlapping refreshes cannot resurrect a selection', async () => {
  const completions = [];
  const { picker, handle } = fixture(() => new Promise(resolve => completions.push(resolve)));
  const first = picker.sources(), second = picker.sources();
  completions[1]([{ id: 'window:102:0', name: 'Current' }]); await second;
  completions[0]([{ id: 'window:101:0', name: 'Outdated' }]); await assert.rejects(first, /cancelled/);
  assert.throws(() => picker.select('window:101:0'), /available window/);
  picker.select('window:102:0');
  const third = picker.sources(); picker.reset(); completions[2]([{ id: 'window:103:0', name: 'After cancel' }]);
  await assert.rejects(third, /cancelled/); assert.deepEqual(handle(), {});
});

test('optional Windows metadata failures preserve genuine sources and restore never grants capture', async () => {
  let fail = true, restored, choices = [];
  const catalog = {
    reset() { choices = []; }, restorableWindows: () => choices,
    async describe(sources) { if (fail) throw new Error('helper unavailable'); choices = [{ token: 'opaque', name: 'Minimized' }]; return sources; },
    async restore(token) { restored = token; },
  };
  const source = { id: 'window:101:0', name: 'Window' };
  const { picker, contents, handle } = fixture(async () => [source], { windowCatalog: catalog });
  assert.deepEqual(await picker.sources(), [source]); assert.deepEqual(picker.restorableWindows(), []);
  fail = false; await picker.sources(); assert.equal(picker.restorableWindows().length, 1);
  await picker.restore('opaque'); assert.equal(restored, 'opaque'); assert.equal(picker.pendingFor(contents), false); assert.deepEqual(handle(), {});
  assert.throws(() => picker.select('window:101:0'), /Open the screen picker|available window/);
  assert.deepEqual(picker.restorableWindows(), []);
});

test('reset during restore cancels the picker and does not grant a source', async () => {
  let finish;
  const catalog = { reset() {}, describe: async sources => sources, restorableWindows: () => [{ token: 'opaque', name: 'Minimized' }], restore: () => new Promise(resolve => { finish = resolve; }) };
  const { picker, handle } = fixture(async () => [], { windowCatalog: catalog });
  await picker.sources(); const pending = picker.restore('opaque'); picker.reset(); finish();
  await assert.rejects(pending, /cancelled/); assert.deepEqual(handle(), {});
});
