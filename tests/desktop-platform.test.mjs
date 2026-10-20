import test from 'node:test';
import assert from 'node:assert/strict';
import { desktopMenu, screenSources } from '../electron/desktop-platform.js';

test('Mac has native text editing and quit roles; Windows keeps no menu', () => {
  const menu = desktopMenu('darwin', 'Relay AI');
  assert.equal(menu[0].label, 'Relay AI');
  assert.ok(menu.some(item => item.role === 'editMenu'));
  assert.ok(menu[0].submenu.some(item => item.role === 'quit'));
  assert.equal(desktopMenu('win32', 'Relay AI'), null);
});
test('denied Mac permission never enumerates sources and explains recovery', async () => {
  for (const status of ['denied', 'restricted']) {
    let calls = 0;
    await assert.rejects(screenSources({ platform: 'darwin', getStatus: () => status, getSources: async () => { calls++; } }, {}), /System Settings.*quit and reopen/);
    assert.equal(calls, 0);
  }
});
test('a newly denied screen prompt is reported even with an empty result', async () => {
  let status = 'not-determined';
  await assert.rejects(screenSources({ platform: 'darwin', getStatus: () => status, getSources: async () => { status = 'denied'; return []; } }, {}), /macOS has blocked/);
});
test('granted capture preserves options; Windows never asks for Mac permission', async () => {
  const options = { types: ['window'] }, sources = [{ id: 'window:123:0' }];
  for (const platform of ['darwin', 'win32']) {
    const result = await screenSources({ platform, getStatus: () => { assert.equal(platform, 'darwin'); return 'granted'; }, getSources: async value => { assert.equal(value, options); return sources; } }, options);
    assert.equal(result, sources);
  }
  await assert.rejects(screenSources({ platform: 'darwin', getStatus: () => 'granted', getSources: async () => { throw new Error('capture failed'); } }, options), /capture failed/);
});
