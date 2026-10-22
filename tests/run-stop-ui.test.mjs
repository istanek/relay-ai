import test from 'node:test';
import assert from 'node:assert/strict';
import { createRunStopIntents, mayAutoSendFollowUp, requestRunStop } from '../lib/runStop.ts';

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

test('Stop vetoes an in-flight queued claim even when its late terminal result says completed', async () => {
  const intents = createRunStopIntents(), claim = intents.capture('chat', 'old-run');
  assert.equal(mayAutoSendFollowUp(claim, true, 'completed'), true);
  intents.stop('chat', 'old-run');
  assert.equal(mayAutoSendFollowUp(claim, true, 'completed'), false);
  assert.equal(mayAutoSendFollowUp(claim, true, 'needs_review'), false);
  assert.equal(mayAutoSendFollowUp(intents.capture('chat', 'old-run'), true, 'completed'), false);
});

test('an explicit new send cannot revive a captured stopped attempt or stop another chat', async () => {
  const intents = createRunStopIntents();
  intents.stop('chat', 'old-run');
  const oldClaim = intents.capture('chat', 'old-run');
  intents.userSend('chat');
  const currentClaim = intents.capture('chat', 'new-run');
  assert.equal(mayAutoSendFollowUp(oldClaim, true, 'completed'), false, 'Late response keeps the original Stop intent');
  assert.equal(mayAutoSendFollowUp(currentClaim, true, 'completed'), true);
  assert.equal(mayAutoSendFollowUp(intents.capture('other-chat', 'other-run'), true, 'completed'), true);
  intents.stop('chat', 'old-run');
  assert.equal(mayAutoSendFollowUp(currentClaim, true, 'completed'), true, 'A stale old Stop cannot veto the new run');
});

test('interrupted, stopped, failed or merely reopened runs never auto-start their queued leftovers', () => {
  const intents = createRunStopIntents(), claim = intents.capture('chat', 'run');
  for (const status of ['stopped', 'interrupted', 'failed', 'running', 'budget_exhausted', null]) {
    assert.equal(mayAutoSendFollowUp(claim, true, status), false);
  }
  assert.equal(mayAutoSendFollowUp(claim, false, 'completed'), false);
  assert.equal(mayAutoSendFollowUp(intents.capture('chat', null), true, 'completed'), false);
});

test('a new user send supersedes a pending completed claim before a later Stop of the new run', () => {
  const intents = createRunStopIntents(), previous = intents.capture('chat', 'completed-run');
  const other = intents.capture('other-chat', 'other-run');
  assert.equal(mayAutoSendFollowUp(previous, true, 'completed'), true);
  intents.userSend('chat');
  const current = intents.capture('chat', 'new-run');
  intents.stop('chat', 'new-run');
  assert.equal(mayAutoSendFollowUp(previous, true, 'completed'), false, 'Old claimed messages return to the composer instead of resuming across a new request');
  assert.equal(mayAutoSendFollowUp(current, true, 'completed'), false);
  assert.equal(mayAutoSendFollowUp(other, true, 'completed'), true);
});


test('server cancellation vetoes queued automatic continuation after renderer reload', () => {
  const intent = createRunStopIntents().capture('reopened-chat', 'run');
  assert.equal(mayAutoSendFollowUp(intent, true, 'completed', 12345), false);
  assert.equal(mayAutoSendFollowUp(intent, true, 'needs_review', true), false);
});

test('offline known-run Stop survives renderer reload and its acknowledgement retains the follow-up veto', async () => {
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
  assert.equal(mayAutoSendFollowUp(acknowledged.capture('chat', 'stopped-run'), true, 'completed'), false, 'A terminal race still honors the user Stop across reload');
  acknowledged.userSend('chat');
  assert.equal(mayAutoSendFollowUp(acknowledged.capture('chat', 'explicit-new-run'), true, 'completed'), true);
});

test('mismatched or non-cancelled running acknowledgements cannot clear a saved Stop', async () => {
  const intents = createRunStopIntents(); intents.stop('chat', 'target');
  for (const run of [{ id: 'other', status: 'stopped' }, { id: 'target', status: 'running', cancel_requested: null }]) {
    await assert.rejects(requestRunStop('target', () => undefined, async () => Response.json({ run })), /confirm Stop/);
    assert.equal(intents.pending('chat').length, 1);
  }
});
