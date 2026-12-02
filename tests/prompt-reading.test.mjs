import test from 'node:test';
import assert from 'node:assert/strict';
import { InterruptedModelStreamError } from '../lib/models/interruptedStream.ts';
import { LONGEST_PROMPT_READING_MS, MODEL_SEMANTIC_IDLE_MS, promptChars, promptReadingMs, watchModelStream } from '../lib/models/modelStreamWatchdog.ts';
import { markDispatch, markHeaders, newTurnTelemetry } from '../lib/models/turnTelemetry.ts';

// The worker's request of 2026-12-01 18:28: 135,184 characters (39,510 tokens), cut off after 300 s without a token.
const LONG = 135_184, MINUTE = 60_000;

/** A watchdog under mocked timers. `headers`: the server answered with headers after that many ms (never: undefined). */
function watch(t, { chars = LONG, headers, options = {} } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const telemetry = newTurnTelemetry(), events = [];
  markDispatch(telemetry);
  const watchdog = watchModelStream({ onDelta() {}, onThinking() {}, telemetry, onPromptReading: reading => events.push(reading), ...options }, () => {}, chars);
  if (headers !== undefined) { t.mock.timers.tick(headers); markHeaders(telemetry); }
  const aborted = () => watchdog.callbacks.signal.aborted;
  return { watchdog, events, aborted, tick: ms => t.mock.timers.tick(ms), waited: headers ?? 0 };
}

test('a prompt of this size is waited for as long as its slowest reading takes, and the task says so', t => {
  assert.equal(promptReadingMs(LONG), 902_000, '135,184 characters at 150 a second');
  const { watchdog, events, aborted, tick } = watch(t, { headers: 30_000 });
  tick(MODEL_SEMANTIC_IDLE_MS - 30_000 - 1);
  assert.deepEqual([aborted(), events], [false, []]);
  tick(1);
  assert.deepEqual([aborted(), events], [false, [true]], 'at 300 s the request is not cut off: the server has taken it');
  tick(902_000 - MODEL_SEMANTIC_IDLE_MS - 1);
  assert.equal(aborted(), false);
  tick(1);
  assert.equal(aborted(), true, 'at 902 s it is');
  assert.throws(() => watchdog.check(new Error('aborted')), error => error instanceof InterruptedModelStreamError && error.causeKind === 'idle');
  watchdog.dispose();
  assert.deepEqual(events, [true, false]);
});

test('the first output ends that wait, and silence after it has the usual five minutes', t => {
  const { watchdog, events, aborted, tick } = watch(t, { headers: 30_000 });
  tick(MODEL_SEMANTIC_IDLE_MS - 30_000);
  tick(300_000);
  assert.deepEqual([aborted(), events], [false, [true]]);
  watchdog.callbacks.onThinking('Reading done.');
  assert.deepEqual(events, [true, false]);
  tick(MODEL_SEMANTIC_IDLE_MS - 1);
  assert.equal(aborted(), false);
  tick(1);
  assert.equal(aborted(), true, 'a stream that started and stopped is stuck, whatever its prompt');
  watchdog.dispose();
});

test('a server that sent no headers, a short prompt and an explicit override keep the limit they had', t => {
  // No headers: the request was not taken (a model still loading, a dead server). The limit is the first-byte one.
  const silent = watch(t);
  silent.tick(MODEL_SEMANTIC_IDLE_MS);
  assert.deepEqual([silent.aborted(), silent.events], [true, []]);
  t.mock.timers.reset();
  // 12,000 tokens at 150 characters a second are 280 s, less than the five minutes every request has.
  const short = watch(t, { chars: 42_000, headers: 1000 });
  short.tick(MODEL_SEMANTIC_IDLE_MS - 1000);
  assert.deepEqual([short.aborted(), short.events], [true, []]);
  t.mock.timers.reset();
  // The override of the transport probes is exact.
  const probe = watch(t, { headers: 10, options: { semanticIdleMs: 180 } });
  probe.tick(170);
  assert.deepEqual([probe.aborted(), probe.events], [true, []]);
  t.mock.timers.reset();
  // Without the request's telemetry there is no saying whether the server took it.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const blind = watchModelStream({ onDelta() {}, onThinking() {} }, () => {}, LONG);
  t.mock.timers.tick(MODEL_SEMANTIC_IDLE_MS);
  assert.equal(blind.callbacks.signal.aborted, true);
});

test('a wait for a slot or a retry does not count, and no prompt is waited for longer than half an hour', t => {
  const { watchdog, events, aborted, tick } = watch(t, { chars: 10_000_000, headers: 5000 });
  assert.equal(promptReadingMs(10_000_000), LONGEST_PROMPT_READING_MS);
  tick(MODEL_SEMANTIC_IDLE_MS - 5000);
  assert.deepEqual([aborted(), events], [false, [true]]);
  tick(LONGEST_PROMPT_READING_MS - MODEL_SEMANTIC_IDLE_MS - 1);
  assert.equal(aborted(), false);
  tick(1);
  assert.equal(aborted(), true);
  watchdog.dispose();
  t.mock.timers.reset();
  const queued = watch(t);
  queued.watchdog.callbacks.onQueueWait(true);
  queued.tick(LONGEST_PROMPT_READING_MS);
  assert.equal(queued.aborted(), false, 'waiting for the model\'s slot is not the model being silent');
  queued.watchdog.callbacks.onQueueWait(false);
  queued.tick(MODEL_SEMANTIC_IDLE_MS);
  assert.equal(queued.aborted(), true);
});

test('the size of a prompt is its text, its tool calls and the tool catalog; an image is not read as text', () => {
  const tools = [{ type: 'function', function: { name: 'read_file', description: 'Read a file.', parameters: { type: 'object', properties: {} } } }];
  const messages = [
    { role: 'system', content: 'Policy.' },
    { role: 'user', content: [{ type: 'text', text: 'Look at this.' }, { type: 'image_url', image_url: { url: `data:image/png;base64,${'A'.repeat(500_000)}` } }] },
    { role: 'assistant', content: null, reasoning_content: 'Thinking.', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'x'.repeat(1000) },
  ];
  assert.equal(promptChars(messages), 'Policy.'.length + 'Look at this.'.length + 'Thinking.'.length + 'read_file'.length + '{"path":"a.txt"}'.length + 1000);
  assert.equal(promptChars(messages, tools) - promptChars(messages), JSON.stringify(tools).length);
  assert.equal(promptChars([]), 0);
  assert.equal(promptReadingMs(0), 0);
  assert.equal(promptReadingMs(-5), 0);
});
