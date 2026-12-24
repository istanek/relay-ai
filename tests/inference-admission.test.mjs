import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { acquireInference, inferenceAdmissionSnapshot, inferencePolicy, modelDeadline } from '../lib/models/inferenceAdmission.ts';
import { taskModelFetch, withTaskUsageContext } from '../lib/team/taskUsageContext.ts';
import { completeText, streamTurn } from '../lib/models/provider.ts';
import { newTurnTelemetry } from '../lib/models/turnTelemetry.ts';
import { closeDb, createConversation, db, insertRun } from '../lib/storage/db.ts';
import { bindRunToTask, runsUnattended } from '../lib/team/taskCoordinator.ts';
import { beginRun, stopRun } from '../lib/agent/runs.ts';
import { fakeProvider, reply, tempWorkspace } from './helpers.mjs';

const cleanup = [], env = { ...process.env };
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
  assert.deepEqual(inferenceAdmissionSnapshot(), [], 'Every request releases its permit');
});
async function server(handler) { const p = await fakeProvider(handler); cleanup.push(() => p.close()); return p; }
const cfg = url => ({ endpoint: { id: 'admission', label: 'Admission test', baseUrl: url, apiKey: 'not-needed', type: 'openai' },
  model: 'test', maxTokens: 128, temperature: 0, enableThinking: false });
const options = { useTools: false, onDelta() {}, onThinking() {} };
const message = [{ role: 'user', content: 'Test admission.' }];
const until = async fn => { for (let i = 0; i < 200; i++) { if (fn()) return; await delay(5); } assert.fail('Condition timed out'); };

test('all API paths/models/connection aliases on loopback share one default lane; remote policy is explicit', () => {
  const a = inferencePolicy('http://localhost:8080/v1/chat/completions', 'first');
  assert.deepEqual(a, inferencePolicy('http://127.0.0.1:8080/api/chat', 'second'));
  assert.deepEqual(a, inferencePolicy('http://[::1]:8080/messages', 'third'));
  assert.equal(a.limit, 1);
  assert.equal(inferencePolicy('https://example.org/v1/messages', 'remote'), null);
  process.env.LLM_REMOTE_MAX_CONCURRENT_REQUESTS = '2';
  assert.equal(inferencePolicy('https://example.org/v1/messages', 'remote').limit, 2);
  process.env.LLM_REMOTE_MAX_CONCURRENT_REQUESTS = '0';
  assert.equal(inferencePolicy('https://example.org/v1/messages', 'remote'), null);
});

test('actual HTTP headers do not release capacity; complete body consumption does', async () => {
  let endFirst;
  const p = await server((_body, res, count) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.write('first');
    if (count === 1) endFirst = () => res.end(' last'); else res.end(); });
  const request = { purpose: 'auxiliary', endpoint: 'admission', model: 'test' };
  const a = await taskModelFetch(request, p.url, { method: 'POST', body: '{}' });
  let dispatched = false;
  const b = taskModelFetch(request, p.url, { method: 'POST', body: '{}' }, () => { dispatched = true; });
  await delay(40); assert.equal(dispatched, false); assert.equal(p.requests.length, 1);
  const text = a.text(); endFirst(); assert.equal(await text, 'first last');
  assert.equal(await (await b).text(), 'first'); assert.equal(p.requests.length, 2);
});

test('queued Stop does not consume a task request or dispatch to the server', async () => {
  const p = await server((_body, res) => reply(res, { content: 'unexpected' }));
  const release = await acquireInference(p.url, 'admission'); cleanup.push(release);
  const workspace = tempWorkspace(); cleanup.push(() => workspace.cleanup());
  const c = createConversation('Queued Stop'), entry = beginRun(c.id, workspace.path, 'admission', 'test'); cleanup.push(entry.dispose);
  const result = withTaskUsageContext(entry.run.id, () => streamTurn(message, cfg(p.url), { ...options, signal: entry.controller.signal }));
  const rejected = assert.rejects(result, error => error.name === 'AbortError');
  await until(() => inferenceAdmissionSnapshot()[0]?.queued === 1);
  stopRun(entry.run.id); await rejected;
  assert.equal(p.requests.length, 0); assert.equal(db().prepare('SELECT COUNT(*) n FROM task_usage').get().n, 0);
  release();
});

test('queue waiting suspends only semantic idle; dispatch timing excludes wait and resumes on admission', async () => {
  const p = await server((_body, res) => reply(res, { content: 'Ready' }));
  const release = await acquireInference(p.url, 'admission'); cleanup.push(release);
  const telemetry = newTurnTelemetry(), waits = [];
  const result = streamTurn(message, cfg(p.url), { ...options, telemetry, semanticIdleMs: 90, onQueueWait: value => waits.push(value) });
  // Timed from the moment it waits: a busy machine needs more than the 20 ms of margin to get the request into the queue.
  await until(() => inferenceAdmissionSnapshot()[0]?.queued === 1);
  await delay(200); assert.equal(p.requests.length, 0); release();
  assert.equal((await result).content, 'Ready'); assert.deepEqual(waits, [true, false]);
  assert.ok(telemetry.queueMs >= 180); assert.equal(telemetry.queueRequests, 1);
  assert.ok(telemetry.waitMs >= 180); assert.ok(telemetry.streamMs < telemetry.waitMs);
});

test('Stop after response headers cancels the actual upstream body and releases capacity', async () => {
  let socketClosed = false;
  const p = await server((_body, res, count) => { if (count > 1) return reply(res, { content: 'Next' });
    res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(': keepalive\n\n'); res.on('close', () => { socketClosed = true; }); });
  const controller = new AbortController();
  const a = await taskModelFetch({ purpose: 'chat', endpoint: 'admission', model: 'test' }, p.url,
    { method: 'POST', body: '{}', signal: controller.signal });
  const b = streamTurn(message, cfg(p.url), options);
  await until(() => inferenceAdmissionSnapshot()[0]?.queued === 1);
  controller.abort(new DOMException('Stopped', 'AbortError'));
  assert.equal((await b).content, 'Next'); await until(() => socketClosed);
  await assert.rejects(a.text(), error => error.name === 'AbortError');
});

test('explicit capacity is enforced and connection aliases cannot enlarge an active reservation', async () => {
  process.env.LLM_FAST_MAX_CONCURRENT_REQUESTS = '2';
  const url = 'http://127.0.0.1:1/v1';
  const a = await acquireInference(url, 'fast'), b = await acquireInference(url, 'fast'); cleanup.push(a, b);
  const controller = new AbortController();
  const serial = acquireInference(url, 'normal', controller.signal);
  assert.equal(inferenceAdmissionSnapshot()[0].queued, 1);
  a(); assert.equal(inferenceAdmissionSnapshot()[0].active, 1);
  b(); const c = await serial; cleanup.push(c);
  assert.equal(inferenceAdmissionSnapshot()[0].active, 1); c();
});

test('permit is released before tools/children run and after an HTTP error', async () => {
  const p = await server((_body, res, count) => { if (count === 1) { res.writeHead(400); res.end('invalid'); }
    else reply(res, { content: 'Child can use the server' }); });
  await assert.rejects(streamTurn(message, cfg(p.url), options), /400/);
  assert.deepEqual(inferenceAdmissionSnapshot(), []);
  assert.equal((await streamTurn(message, cfg(p.url), options)).content, 'Child can use the server');
});

test('a caller deadline still expires while queued, without dispatch or a leaked permit', async () => {
  const p = await server((_body, res) => reply(res, { content: 'not dispatched' }));
  const release = await acquireInference(p.url, 'admission'); cleanup.push(release);
  const result = streamTurn(message, cfg(p.url), { ...options, semanticIdleMs: 20, signal: AbortSignal.timeout(80) });
  await assert.rejects(result, error => error.name === 'TimeoutError');
  assert.equal(p.requests.length, 0); assert.equal(inferenceAdmissionSnapshot()[0].queued, 0);
  release();
});

test('an allowance of the model\'s time does not count the wait for a local slot, and the model\'s own time does', async () => {
  // Owner's decision of 2026-11-13: task routing on one local server gave up while another chat's answer held the slot.
  const p = await server((_body, res) => reply(res, { content: 'Ready' }));
  const release = await acquireInference(p.url, 'admission'); cleanup.push(release);
  const waited = modelDeadline(80);
  const result = waited.run(() => streamTurn(message, cfg(p.url), { ...options, signal: waited.signal }));
  await until(() => inferenceAdmissionSnapshot()[0]?.queued === 1); // timed from the moment it waits, as above
  await delay(200); assert.equal(p.requests.length, 0); assert.equal(waited.signal.aborted, false, 'the wait did not count');
  release();
  assert.equal((await result).content, 'Ready'); assert.ok(waited.queuedMs() >= 180); waited.dispose();
  const slow = await server(async (_body, res) => { await delay(300); reply(res, { content: 'late' }); });
  const working = modelDeadline(80);
  await assert.rejects(working.run(() => streamTurn(message, cfg(slow.url), { ...options, signal: working.signal })), error => error.name === 'TimeoutError');
  assert.equal(working.queuedMs(), 0); working.dispose();
});

test('a completion inside an allowance pauses that allowance too, as routing\'s current-model call does', async () => {
  const p = await server((body, res) => body.stream ? reply(res, { content: 'Ready' })
    : res.end(JSON.stringify({ choices: [{ message: { content: 'Ready' }, finish_reason: 'stop' }] })));
  const release = await acquireInference(p.url, 'admission'); cleanup.push(release);
  const outer = modelDeadline(80);
  const result = outer.run(() => completeText(cfg(p.url).endpoint, 'test', 'System.', 'Input.', outer.signal));
  await delay(200); assert.equal(outer.signal.aborted, false, 'the completion\'s own allowance does not hide the wait from the one around it');
  release();
  assert.equal(await result, 'Ready'); outer.dispose();
});

test('FIFO survives cancellation of a middle waiter and never blocks an independent server', async () => {
  const url = 'http://127.0.0.1:1/v1', first = await acquireInference(url, 'admission'); cleanup.push(first);
  const order = [], controller = new AbortController();
  const a = acquireInference(url, 'admission').then(release => { cleanup.push(release); order.push('a'); return release; });
  const cancelled = assert.rejects(acquireInference(url, 'admission', controller.signal), error => error.name === 'AbortError');
  const b = acquireInference(url, 'admission').then(release => { cleanup.push(release); order.push('b'); return release; });
  const independent = await acquireInference('http://127.0.0.1:2/v1', 'admission'); cleanup.push(independent); independent();
  controller.abort(); await cancelled; first(); const endA = await a;
  assert.deepEqual(order, ['a']); endA(); const endB = await b; assert.deepEqual(order, ['a','b']); endB();
});

// Work that runs without the user lets a request someone is waiting for go first (owner's plan, step 4: on one local
// model a scheduled task otherwise held up the chat the user was in for the whole of its answer).
test('a request of work without the user waits behind one someone is waiting for, and each kind keeps its order of arrival', async () => {
  const url = 'http://127.0.0.1:1/v1', answering = await acquireInference(url, 'admission', undefined, undefined, true); cleanup.push(answering);
  const order = [];
  // Each gives its place up as soon as it has it, so the order of admission is what is recorded, whatever it is.
  const wait = (name, background) => acquireInference(url, 'admission', undefined, undefined, background).then(release => { order.push(name); release(); });
  const waiting = [wait('background 1', true), wait('background 2', true), wait('chat 1', false), wait('chat 2', false)];
  await delay(20);
  assert.deepEqual(order, [], 'a request that is being answered is never interrupted, whoever waits');
  assert.equal(inferenceAdmissionSnapshot()[0].queued, 4);
  answering(); await Promise.all(waiting);
  assert.deepEqual(order, ['chat 1', 'chat 2', 'background 1', 'background 2']);
});

test('the requests of a scheduled run and of the teammate below it are the ones that wait; a chat and its teammate are not', async () => {
  const p = await server((_body, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); });
  const workspace = tempWorkspace(); cleanup.push(() => workspace.cleanup());
  const start = name => { const entry = beginRun(createConversation(name).id, workspace.path, 'admission', 'test'); cleanup.push(entry.dispose); return entry.run.id; };
  const teammate = (id, parent) => {
    insertRun({ id, conversation_id: createConversation(`Teammate ${id}`).id, status: 'running', workspace: workspace.path, endpoint: 'admission', model: 'test', started: Date.now() });
    bindRunToTask(id, { parentRunId: parent });
    return id;
  };
  const scheduled = start('Task: digest'), chat = start('Chat');
  db().prepare('INSERT INTO scheduled_tasks(id,name,prompt,workspace,endpoint,model,next_run,created) VALUES(?,?,?,?,?,?,?,?)')
    .run('schedule', 'Fixture', 'Digest', workspace.path, 'admission', 'test', Date.now(), Date.now());
  db().prepare('INSERT INTO scheduled_task_runs VALUES (?,?)').run('schedule', scheduled);
  assert.deepEqual([scheduled, teammate('below-scheduled', scheduled), chat, teammate('below-chat', chat)].map(runsUnattended), [true, true, false, false]);

  const held = await acquireInference(p.url, 'admission'), order = [], request = { purpose: 'model', endpoint: 'admission', model: 'test' };
  const send = (runId, name) => withTaskUsageContext(runId, () => taskModelFetch(request, p.url, { method: 'POST', body: '{}' }, () => order.push(name)))
    .then(response => response.text());
  const answers = [send(scheduled, 'scheduled'), send('below-scheduled', 'its teammate'), send(chat, 'chat')];
  await until(() => inferenceAdmissionSnapshot()[0]?.queued === 3);
  held();
  assert.deepEqual(await Promise.all(answers), ['ok', 'ok', 'ok']);
  assert.deepEqual(order, ['chat', 'scheduled', 'its teammate'], 'the chat came last and is answered first');
});
