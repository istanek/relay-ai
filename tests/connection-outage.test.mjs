import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages } from '../lib/storage/db.ts';
import { beginRun, stopRun } from '../lib/agent/runs.ts';
import { executeRun } from '../lib/agent/execution.ts';
import { taskContext } from '../lib/team/taskCoordinator.ts';
import { interruptStep, queueMessage } from '../lib/agent/steering.ts';
import { outageDetail, unreachable } from '../lib/models/modelOutage.ts';
import { statusOutage } from '../lib/models/providerRetry.ts';
import { failureNotice } from '../lib/review/reviewPresentation.ts';
import { reply, tempWorkspace, useProvider } from './helpers.mjs';

// A run with work in it, and a model server that goes away and comes back: real loopback HTTP, SQLite and the
// production loop. Every case here ended the run before 2026-12-25.
const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

/** A model server that can be switched off and on again on the same port. */
async function modelServer(handler, health) {
  const requests = [], looks = []; let server, port = 0;
  const on = () => new Promise(resolve => {
    server = createServer(async (request, response) => {
      let text = ''; for await (const chunk of request.setEncoding('utf8')) text += chunk;
      if (request.url === '/health' && health) { looks.push(Date.now()); response.writeHead(health(looks.length)); response.end(); return; }
      if (!text) { response.writeHead(404); response.end('Metadata unavailable'); return; }
      requests.push(JSON.parse(text)); await handler(JSON.parse(text), response, requests.length);
    });
    server.listen(port, '127.0.0.1', () => { port = server.address().port; resolve(); });
  });
  const off = () => new Promise(resolve => { if (!server) return resolve(); const closing = server; server = undefined; closing.close(resolve); closing.closeAllConnections(); });
  await on(); cleanup.push(off);
  return { url: `http://127.0.0.1:${port}/v1`, requests, looks, on, off };
}
async function owned(handler, env = {}, health, request = 'Create one.txt with the text Written once.') {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  const server = await modelServer(handler, health);
  useProvider(server.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), LLM_MAX_TOKENS: '4096', SPARK_MCP_SERVERS: '', ...env });
  const entry = beginRun(createConversation('Outage', 'spark').id, temp.path, 'test', 'fixture', 60);
  cleanup.push(() => { if (getRun(entry.run.id)?.status === 'running') { stopRun(entry.run.id); finishRun(entry.run.id, 'stopped'); } entry.dispose(); });
  addMessage(entry.run.conversation_id, 'user', request, { runId: entry.run.id });
  const events = [], file = () => existsSync(join(temp.path, 'one.txt')) ? readFileSync(join(temp.path, 'one.txt'), 'utf8') : null;
  const waits = () => events.filter(event => event.type === 'stage' && event.id.startsWith('connection_wait_'));
  const writes = () => listMessages(entry.run.conversation_id).filter(row => row.role === 'tool' && row.name === 'write_file').length;
  return { server, entry, events, file, waits, writes, run: on => executeRun(entry, event => { events.push(event); on?.(event); }) };
}
const entryId = f => f.entry.run.id, chatOf = f => f.entry.run.conversation_id;
const write = response => reply(response, { calls: [{ name: 'write_file', args: { path: 'one.txt', content: 'Written once.' } }] });
const answer = response => reply(response, { content: 'Created the requested text file.' });
const midStream = (response, end) => { response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('data: {"choices":[{"delta":{"content":"Half an ans"}}]}\n\n'); setTimeout(() => end(response), 20); };

test('a run with work in it waits for a server that went away, and goes on without repeating the work', async () => {
  let server;
  const f = await owned(async (_body, response, count) => {
    if (count > 1) return answer(response);
    write(response); setTimeout(() => void server.off(), 0); setTimeout(() => void server.on(), 2500);
  });
  server = f.server;
  const outcome = await f.run();
  assert.equal(outcome.run.status, 'completed', outcome.run.error);
  assert.equal(f.file(), 'Written once.'); assert.equal(f.writes(), 1); assert.equal(server.requests.length, 2, 'the server got each request once');
  assert.deepEqual(f.waits().map(event => event.state), ['active', 'done']);
  assert.match(f.waits()[0].detail, /“Test” did not answer \(ECONN(?:REFUSED|RESET)\)/);
  // What asks whether the server is back is no model request: a long outage must not use up the task's allowance.
  assert.ok(taskContext(entryId(f)).roundsUsed <= 5, `${taskContext(entryId(f)).roundsUsed} requests charged`);
});

test('the wait ends with the set time, and with Stop; the run says which connection did not answer', async () => {
  const gone = () => { let server; return { set: value => { server = value; }, handler: (_body, response) => { write(response); setTimeout(() => void server.off(), 0); } }; };
  const first = gone(), f = await owned(first.handler, { LLM_CONNECTION_WAIT_SECONDS: '2' }); first.set(f.server);
  const ended = await f.run();
  assert.equal(ended.run.status, 'failed'); assert.match(ended.run.error, /Could not reach the model connection "Test"/);
  assert.equal(f.file(), 'Written once.'); assert.deepEqual(f.waits().map(event => event.state), ['active', 'error']);

  const second = gone(), g = await owned(second.handler); second.set(g.server);
  const stopped = await g.run(event => { if (event.type === 'stage' && event.id.startsWith('connection_wait_') && event.state === 'active') setTimeout(() => stopRun(entryId(g)), 20); });
  assert.equal(stopped.run.status, 'stopped'); assert.deepEqual(g.waits().map(event => event.state), ['active', 'stopped']);
});

test('a server that is not there when a chat starts is said at once: nothing would be lost by asking again', async () => {
  const f = await owned((_body, response) => answer(response)); await f.server.off();
  const started = Date.now(), outcome = await f.run();
  assert.equal(outcome.run.status, 'failed'); assert.ok(Date.now() - started < 8000); assert.deepEqual(f.waits(), []);
});

test('a gateway that keeps failing in the middle of a run is asked again after a pause', async () => {
  const f = await owned((_body, response, count) => {
    if (count === 1) return write(response);
    if (count < 6) { response.writeHead(503, { 'content-type': 'application/json' }); return response.end('{"error":{"message":"Service unavailable"}}'); }
    answer(response);
  });
  const outcome = await f.run();
  assert.equal(outcome.run.status, 'completed', outcome.run.error); assert.equal(f.writes(), 1); assert.equal(f.server.requests.length, 6);
  assert.deepEqual(f.waits().map(event => event.state), ['active', 'done']); assert.match(f.waits()[0].detail, /“Test” answered HTTP 503/);
});

test('an internal error of the server in the middle of a run is asked again after a pause; before any work it is said at once', async () => {
  const broken = await owned((_body, response) => { response.writeHead(500); response.end('CUDA allocation failed'); });
  const failed = await broken.run();
  assert.equal(failed.run.status, 'failed'); assert.match(failed.run.error, /returned 500\. CUDA allocation failed/); assert.equal(broken.server.requests.length, 1);
  closeDb();
  const f = await owned((_body, response, count) => {
    if (count === 1) return write(response);
    if (count === 2) { response.writeHead(500, { 'content-type': 'application/json' }); return response.end('{"error":{"message":"Internal server error"}}'); }
    answer(response);
  });
  assert.equal((await f.run()).run.status, 'completed'); assert.equal(f.server.requests.length, 3); assert.equal(f.writes(), 1);
  assert.match(f.waits()[0].detail, /“Test” answered HTTP 500/);
});

test('a response that breaks off, or that the server ends with an error, is asked for again up to three times', async () => {
  const failure = response => response.end('data: {"error":{"message":"Upstream overloaded","code":503}}\n\n');
  for (const end of [response => response.socket.destroy(), failure]) {
    const f = await owned((_body, response, count) => { if (count === 1) write(response); else if (count < 4) midStream(response, end); else answer(response); });
    const outcome = await f.run();
    assert.equal(outcome.run.status, 'completed', outcome.run.error); assert.equal(f.writes(), 1); assert.equal(f.server.requests.length, 4);
    assert.equal(listMessages(chatOf(f)).filter(row => row.name === 'recover_stream').length, 2);
    await f.server.off();
  }
});

test('a closing answer that breaks off is asked for again, so the finished work gets its answer', async () => {
  let closings = 0;
  const f = await owned((body, response, count) => {
    if (count === 1) return write(response);
    if (body.tools?.length) return reply(response, { calls: [{ name: 'list_files', args: { path: '.' } }] });
    if (++closings === 1) return midStream(response, broken => broken.socket.destroy());
    answer(response);
  }, { LLM_MAX_ROUNDS: '2' });
  const outcome = await f.run();
  assert.notEqual(outcome.run.status, 'failed', outcome.run.error); assert.equal(closings, 2);
  assert.equal(listMessages(chatOf(f)).filter(row => row.role === 'assistant').at(-1).content, 'Created the requested text file.');
});

test('a model that is still loading is waited for by the first request too, by looking and not by asking', async () => {
  // A file request now requires a recorded write. This scenario needs one answer and no tool round.
  const f = await owned((_body, response, count) => {
    if (count < 4) { response.writeHead(503, { 'content-type': 'application/json' }); return response.end('{"error":{"code":503,"message":"Loading model","type":"unavailable_error"}}'); }
    reply(response, { content: 'Ready.' });
  }, {}, look => look < 2 ? 503 : 200, 'Say Ready.');
  const outcome = await f.run();
  assert.equal(outcome.run.status, 'completed', outcome.run.error);
  assert.equal(f.server.requests.length, 4, 'three at once, and one when the model was ready'); assert.equal(f.server.looks.length, 2);
  assert.match(f.waits()[0].detail, /“Test” is still loading its model/);
});

test('a first request waits a short time for the network itself: a computer that has just woken up looks no names up yet', async () => {
  const f = await owned((_body, response) => answer(response), { LLM_CONNECTION_WAIT_SECONDS: '1' });
  process.env.LLM_TEST_URL = 'http://no-such-host.invalid/v1';
  const outcome = await f.run();
  assert.equal(outcome.run.status, 'failed'); assert.match(outcome.run.error, /Could not reach the model connection "Test" \((?:ENOTFOUND|EAI_AGAIN|ENOENT)\)/);
  assert.deepEqual(f.waits().map(event => event.state), ['active', 'error']);
});

test('a message sent now ends the wait and goes with the next request', async () => {
  let f;
  f = await owned(async (_body, response, count) => { if (count > 1) return answer(response); write(response); setTimeout(() => void f.server.off(), 0); });
  let told = false;
  const outcome = await f.run(event => {
    if (told || event.type !== 'stage' || !event.id.startsWith('connection_wait_') || event.state !== 'active') return;
    told = true; setTimeout(async () => { await f.server.on(); queueMessage(chatOf(f), entryId(f), 'Say when it is done.'); interruptStep(chatOf(f), entryId(f)); }, 50);
  });
  assert.equal(outcome.run.status, 'completed', outcome.run.error); assert.equal(f.writes(), 1);
  assert.match(JSON.stringify(f.server.requests.at(-1).messages), /Say when it is done/);
});

test('what is waited for: a server that may answer later, never a refusal, a quota or a wrong certificate', () => {
  const failed = code => unreachable(Object.assign(new TypeError('fetch failed'), { cause: { code } }), { label: 'Spark' });
  assert.deepEqual(failed('ECONNREFUSED').outage, { kind: 'connection', code: 'ECONNREFUSED' });
  assert.equal(failed('ECONNREFUSED').message, 'Could not reach the model connection "Spark" (ECONNREFUSED).');
  assert.equal(failed('CERT_HAS_EXPIRED').outage, undefined);
  assert.deepEqual(statusOutage(503, 'busy'), { kind: 'status', status: 503 });
  for (const [status, body] of [[401, 'no'], [400, 'bad'], [403, '{"error":{"message":"Key not allowed"}}'], [429, '{"error":{"code":"insufficient_quota"}}'],
    [502, 'no available node advertises the requested model']]) assert.equal(statusOutage(status, body), undefined, String(status));
  const local = { id: 'local', label: 'Local', baseUrl: 'http://127.0.0.1:8080/v1', localServer: true };
  assert.match(outageDetail({ kind: 'connection', code: 'ECONNREFUSED' }, local, 600_000), /for up to 10 minutes .* load it in Settings → Local models\./);
  assert.doesNotMatch(outageDetail({ kind: 'status', status: 502 }, local, 90_000), /Local models/);
});

test('a web page with 403 is the network on the way, not a refused key: the run waits, and Continue stays', () => {
  const page = '<html>\n<head><title>403 Forbidden</title></head>\n<body></body>\n</html>';
  assert.deepEqual(statusOutage(403, page), { kind: 'status', status: 403 });
  const notice = failureNotice(`Model endpoint "Gateway" returned 403. ${page}`);
  assert.equal(notice.title, 'Model connection blocked'); assert.equal(notice.canContinue, true); assert.match(notice.message, /“Gateway”.*VPN/);
  assert.equal(failureNotice('Model endpoint "Gateway" returned 403. {"error":{"message":"Key not allowed"}}').title, 'Model connection refused');
});
