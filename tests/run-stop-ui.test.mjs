import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRunStopIntents, requestRunStop, stopOffered } from '../lib/client/runStop.ts';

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

test('a delegated session offers no Stop: its task is stopped in the parent chat', () => {
  // A delegated session is read-only, and stop() in app/page.tsx returns at once in one. The redesign gave the Team and
  // Session panels a Stop of their own for a window too narrow to show the chat beside them, and drew it in a delegated
  // session too, where pressing it did nothing (review before 3.3.0). Before the redesign such a session had no Stop
  // at all; its banner says "Continue or stop this task in the parent chat".
  assert.equal(stopOffered(true, false), true, 'an ordinary chat whose task works');
  assert.equal(stopOffered(true, true), false, 'a delegated session whose task works');
  assert.equal(stopOffered(false, false), false, 'nothing to stop');
  assert.equal(stopOffered(false, true), false);
  // app/page.tsx has no component harness here, so its wiring is pinned at the source: the panels' one Stop button is
  // drawn under the rule, both panels are handed that button and no other, and the message box, which holds the chat's
  // own Stop, is not drawn in a delegated session. scripts/ui-delegated-routing.mjs looks for the message box's Stop
  // in the window; no desktop check opens a panel in a delegated session.
  const page = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /const panelStop = stopOffered\(showStop, !!delegation\) && <button type="button" className="rs-panel-stop"/);
  assert.equal(page.split('rs-panel-stop').length - 1, 1, 'the panels have one Stop button');
  assert.deepEqual(page.match(/stopTask=\{[^}]*\}/g), ['stopTask={panelStop}', 'stopTask={panelStop}']);
  assert.match(page, /\{!delegation && [^\n]*<div className="sp-composer-wrap">/);
});
