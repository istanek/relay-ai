import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeletionCleanupWatcher } from '../lib/client/deletionCleanupClient.ts';

const cleanup = pending => ({ id: 'cleanup-a', pending });
const pass = (upTo, failed = []) => ({ checked: 1, removed: failed.length ? [] : ['fixture.db'], failed, upTo, finished: 1 });
const status = (done, running = null, passes = [], requested = 1) => ({ requested, done, running, passes });
const noWait = async () => {};

test('history-only cleanup completes only when the matching server acknowledgement is no longer pending', async () => {
  let reads = 0;
  const result = await createDeletionCleanupWatcher().watch({ cleanupId: 'cleanup-a', wait: noWait,
    read: async () => ({ cleanup: cleanup(++reads === 1) }), progress: () => {} });
  assert.equal(reads, 2); assert.equal(result.state, 'done'); assert.equal(result.phase, 'cleanup');
});

test('deletion notice waits for its real cleanup acknowledgement, then follows the requested backup job', async () => {
  const observed = [], responses = [
    { cleanup: cleanup(true), removal: status(0) },
    { cleanup: cleanup(false), removal: status(0, { checked: 0, total: 2 }) },
    { cleanup: cleanup(false), removal: status(0, { checked: 1, total: 2 }) },
    { cleanup: cleanup(false), removal: status(1, null, [pass(1)]) },
  ];
  let reads = 0;
  const result = await createDeletionCleanupWatcher().watch({ cleanupId: 'cleanup-a', backupJob: 1, wait: noWait,
    read: async () => responses[reads++], progress: state => observed.push(state) });
  assert.equal(reads, 4); assert.equal(result.state, 'done'); assert.equal(result.isCurrent(), true);
  assert.deepEqual(observed.map(item => item.phase), ['cleanup', 'backups', 'backups']);
  assert.equal(observed.at(-1).checked, 1);
});

test('failed backups remain a truthful pending notice after bounded polling, including errors after local cleanup succeeded', async () => {
  const observed = []; let reads = 0;
  const result = await createDeletionCleanupWatcher().watch({ cleanupId: 'cleanup-a', backupJob: 1, maxPolls: 3, wait: noWait,
    read: async () => { reads++; return { cleanup: cleanup(false), removal: status(0, null, [pass(1, [{ name: 'fixture.db', reason: 'locked' }])]) }; },
    progress: state => observed.push(state) });
  assert.equal(reads, 3); assert.equal(result.state, 'pending');
  // Recovery details moved out of the diagnostics report.
  assert.match(result.error, /may still hold this chat/); assert.match(result.error, /Settings › Backup & restore/);
  assert.ok(observed.every(item => item.error));
});

test('a hung status transport is bounded and never clears the pending cleanup notice', async () => {
  const result = await createDeletionCleanupWatcher().watch({ cleanupId: 'cleanup-a', maxPolls: 1, requestTimeoutMs: 5,
    read: async () => new Promise(() => {}), progress: () => {} });
  assert.equal(result.state, 'pending'); assert.match(result.error, /not yet confirmed/);
});

test('a newer deletion owns the notice even if the previous server response completes late', async () => {
  const watcher = createDeletionCleanupWatcher(), notices = []; let resolveOld;
  const old = watcher.watch({ cleanupId: 'cleanup-a', maxPolls: 1,
    read: () => new Promise(resolve => { resolveOld = resolve; }), progress: state => notices.push(['old', state]) });
  const current = await watcher.watch({ cleanupId: 'cleanup-b', maxPolls: 1,
    read: async () => ({ cleanup: { id: 'cleanup-b', pending: true, error: 'New deletion still needs cleanup.' } }),
    progress: state => notices.push(['new', state]) });
  resolveOld({ cleanup: cleanup(false) });
  const stale = await old;
  assert.equal(stale.isCurrent(), false); assert.equal(current.isCurrent(), true);
  assert.deepEqual(notices.map(([owner]) => owner), ['new']);
  watcher.cancel(); assert.equal(current.isCurrent(), false, 'Unmount also vetoes late completion timers');
});

test('an unrelated cleanup response or restarted backup counter cannot prove this deletion complete', async () => {
  for (const response of [
    { cleanup: { id: 'someone-else', pending: false }, removal: status(1, null, [pass(1)]) },
    { cleanup: cleanup(false), removal: status(0, null, [], 0) },
  ]) {
    const result = await createDeletionCleanupWatcher().watch({ cleanupId: 'cleanup-a', backupJob: 1, maxPolls: 1,
      read: async () => response, progress: () => {} });
    assert.equal(result.state, 'pending'); assert.match(result.error, /Settings › Backup & restore/);
  }
});

test('a later unrelated backup job failure does not undo the confirmed completion of this deletion', async () => {
  const result = await createDeletionCleanupWatcher().watch({ cleanupId: 'cleanup-a', backupJob: 1,
    read: async () => ({ cleanup: cleanup(false), removal: status(1, null, [pass(1), pass(2, [{ name: 'new.db', reason: 'locked' }])], 2) }), progress: () => {} });
  assert.equal(result.state, 'done');
});
