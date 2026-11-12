import test from 'node:test';
import assert from 'node:assert/strict';
import { createRunStopIntents, requestRunStop } from '../lib/client/runStop.ts';

test('agent Stop is dispatched before screen cleanup and finishes while cleanup is still pending', async () => {
  const events = [];
  let finishCleanup;
  const cleanup = new Promise(resolve => { finishCleanup = resolve; });
  await requestRunStop('run /1', () => { events.push('screen cleanup'); return cleanup; }, async (url, options) => {
    events.push('agent Stop');
    assert.equal(url, '/api/runs/run%20%2F1/stop'); assert.equal(options.method, 'POST');
    return Response.json({ run: { id: 'run /1', status: 'running', cancel_requested: Date.now() } });
  });
  assert.deepEqual(events, ['agent Stop', 'screen cleanup']);
  finishCleanup();
});

test('sharing failure cannot suppress Stop or replace a genuine server refusal', async () => {
  for (const cleanup of [() => { throw new Error('Sharing unavailable'); }, () => Promise.reject(new Error('Sharing unavailable'))]) {
    let requests = 0;
    await assert.rejects(requestRunStop('held', cleanup, async () => {
      requests++; return Response.json({ error: 'Stop the task in its owning window.' }, { status: 409 });
    }), /owning window/);
    assert.equal(requests, 1);
  }
});

test('offline known-run Stop survives renderer reload and is acknowledged only after server confirmation', async () => {
  const saved = new Map(), storage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) };
  const first = createRunStopIntents(storage);
  first.stop('chat', 'stopped-run');
  await assert.rejects(requestRunStop('stopped-run', () => undefined, async () => { throw new Error('Offline'); }), /Offline/);
  const restored = createRunStopIntents(storage), requests = [];
  assert.equal(restored.pending('chat').length, 1);
  for (const intent of restored.pending('chat')) {
    await requestRunStop(intent.runId, () => undefined, async (url, init) => {
      requests.push(url); assert.equal(init.method, 'POST');
      return Response.json({ run: { id: intent.runId, status: 'completed' } });
    });
    restored.acknowledge(intent.conversationId, intent.runId);
  }
  assert.deepEqual(requests, ['/api/runs/stopped-run/stop']);
  const acknowledged = createRunStopIntents(storage);
  assert.equal(acknowledged.pending('chat').length, 0);
  acknowledged.userSend('chat');
});

test('mismatched or non-cancelled running acknowledgements cannot clear a saved Stop', async () => {
  const intents = createRunStopIntents(); intents.stop('chat', 'target');
  for (const run of [{ id: 'other', status: 'stopped' }, { id: 'target', status: 'running', cancel_requested: null }]) {
    await assert.rejects(requestRunStop('target', () => undefined, async () => Response.json({ run })), /confirm Stop/);
    assert.equal(intents.pending('chat').length, 1);
  }
});
