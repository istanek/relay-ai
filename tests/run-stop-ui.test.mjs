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
  assert.equal(stopOffered(true, false, false), true, 'an ordinary chat whose task works');
  assert.equal(stopOffered(true, true, false), false, 'a delegated session whose task works');
  assert.equal(stopOffered(false, false, false), false, 'nothing to stop');
  assert.equal(stopOffered(false, true, false), false);
  // app/page.tsx has no component harness here, so its wiring is pinned at the source: the panels' one Stop button is
  // drawn under the rule, both panels are handed that button and no other, and the message box, which holds the chat's
  // own Stop, is not drawn in a delegated session. scripts/ui-delegated-routing.mjs looks for the message box's Stop
  // in the window; no desktop check opens a panel in a delegated session.
  // 2026-12-19: the rule got a third input, whether the view is a handoff's history (the test below), so the line
  // pinned here names it too. What it says of a delegated session is as it was.
  const page = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8');
  assert.match(page, /const panelStop = stopOffered\(showStop, !!delegation, historicalBotView\) && <button type="button" className="rs-panel-stop"/);
  assert.equal(page.split('rs-panel-stop').length - 1, 1, 'the panels have one Stop button');
  assert.deepEqual(page.match(/stopTask=\{[^}]*\}/g), ['stopTask={panelStop}', 'stopTask={panelStop}']);
  assert.match(page, /\{!delegation && [^\n]*<div className="sp-composer-wrap">/);
});

test("a handoff's history offers no Stop: the task is stopped in the recipient's chat", () => {
  // A handoff's history is the part of a bot that gave its task to another one: the same chat, shown as that bot had
  // it, with "Task transferred to <recipient>" and "Open current task" where the message box would be. Before the
  // redesign it had no Stop, because the only Stop was the message box's. The redesign's Stop in the Team and Session
  // panels was drawn there too while the recipient's task worked: in the page at every width, on screen in a window too
  // narrow to show the chat beside a panel. Pressing it did stop the task. The owner's decision of 2026-12-19 is the
  // state before the redesign ("funguje, ale main ho tam neměl - klidně to vrať"): none there, at any window width.
  assert.equal(stopOffered(true, false, true), false, "a handoff's history while the recipient's task works");
  assert.equal(stopOffered(false, false, true), false, "a handoff's history with nothing to stop");
  assert.equal(stopOffered(true, true, true), false);
  assert.equal(stopOffered(true, false, false), true, "the recipient's own view of the same task keeps its Stop");
  // The wiring, pinned at the source as above. The view is a handoff's history when the chat belongs to another bot than
  // the one whose part is shown, and the panels' button exists under the rule: the rule decides whether it is in the
  // page, not a stylesheet, so no width shows it. scripts/ui-handoff-views.mjs looks at both panels of a handoff's
  // history in a narrow window while the recipient's task works, and stops the task in the recipient's own view.
  const lines = readFileSync(new URL('../app/page.tsx', import.meta.url), 'utf8').split(/\r?\n/), page = lines.join('\n');
  assert.match(page, /const historicalBotView = Boolean\(activeId && conversationOwner !== activeBotId\);/);
  assert.match(page, /const panelStop = stopOffered\(showStop, !!delegation, historicalBotView\) && <button type="button" className="rs-panel-stop"/);
  // The panels' button is the only Stop such a view could draw. Every other place that stops the task, the message
  // box's own Stop and the approval card's "Stop task" today, is inside the message box's wrapper, and that wrapper
  // is not drawn in a handoff's history. A Stop added outside the wrapper fails here: say what it does in such a view.
  const from = lines.findIndex(line => /^\s*\{!delegation && !historicalBotView && [^\n]*<div className="sp-composer-wrap">$/.test(line));
  assert.ok(from > 0, "the message box's wrapper is not drawn in a handoff's history");
  const to = lines.findIndex((line, index) => index > from && line === `${lines[from].match(/^\s*/)[0]}</div>}`);
  assert.ok(to > from, "the wrapper's closing line");
  const button = lines.findIndex(line => line.includes('const panelStop = stopOffered('));
  const stops = lines.flatMap((line, index) => line.includes('void stop()') ? [index] : []);
  const outside = stops.filter(index => index < from || index > to);
  assert.equal(outside.length, 1, "outside the message box only the panels' button stops the task");
  assert.ok(outside[0] === button || outside[0] === button + 1, "and that one is the button the rule withholds");
  assert.ok(stops.some(index => index > from && index < to), "the message box holds the chat's own Stop");
});
