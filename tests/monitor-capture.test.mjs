import test from 'node:test';
import assert from 'node:assert/strict';
import { createMonitorCaptureGuard } from '../electron/monitor-capture.js';

function fixture(initial = false, overrides = {}) {
  let protected_ = initial;
  const changes = [];
  const window = { isDestroyed: () => false, isContentProtected: () => protected_, setContentProtection: value => { protected_ = value; changes.push(value); } };
  const guard = createMonitorCaptureGuard(window, { platform: 'win32', osRelease: '10.0.26100', settle: async () => {}, ...overrides });
  return { guard, changes, window };
}
test('monitor selection excludes our UI until sharing ends and restores the original setting', async () => {
  for (const initial of [false, true]) {
    const { guard, window } = fixture(initial);
    assert.equal(guard.supported, true);
    await guard.prepare('window:123:0'); assert.equal(window.isContentProtected(), initial);
    await guard.prepare('screen:0:0'); assert.equal(window.isContentProtected(), true);
    guard.started(); guard.reset(); assert.equal(window.isContentProtected(), initial);
  }
});
test('cancelled preparation cannot re-enable exclusion; old Windows and Mac do not claim exclusion', async () => {
  let finish;
  const { guard, window } = fixture(false, { settle: () => new Promise(resolve => { finish = resolve; }) });
  const pending = guard.prepare('screen:0:0'); guard.reset(); finish();
  await assert.rejects(pending, /cancelled/); assert.equal(window.isContentProtected(), false);
  for (const overrides of [{ platform: 'darwin' }, { osRelease: '10.0.18363' }]) {
    const other = fixture(false, overrides);
    assert.equal(other.guard.supported, false);
    await other.guard.prepare('screen:0:0'); assert.deepEqual(other.changes, []);
  }
});
