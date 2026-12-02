import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { PATIENT_MS, patientDispatcher, resetNetwork } from '../lib/platform/networkReset.ts';
import { LONGEST_PROMPT_READING_MS } from '../lib/models/modelStreamWatchdog.ts';
import { taskModelFetch } from '../lib/team/taskUsageContext.ts';
import { inferenceAdmissionSnapshot } from '../lib/models/inferenceAdmission.ts';

const cleanup = [], original = globalThis.fetch;
afterEach(async () => {
  globalThis.fetch = original;
  for (const close of cleanup.splice(0).reverse()) await close();
  assert.deepEqual(inferenceAdmissionSnapshot(), []);
});
/** A server that answers with headers at once and its body after `bodyAfter` ms of silence. */
async function slow(bodyAfter) {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.write(': taken\n\n');
    setTimeout(() => response.end('data: done\n\n'), bodyAfter);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
}

test('model requests go out on a dispatcher whose limits are above everything the app waits for', async () => {
  const url = await slow(0);
  await (await fetch(url)).text(); // a process has its dispatcher from its first fetch on
  const agent = patientDispatcher();
  assert.ok(agent, 'built from the dispatcher fetch uses');
  assert.equal(patientDispatcher(), agent, 'one for the process, not one a request');
  assert.ok(PATIENT_MS > LONGEST_PROMPT_READING_MS, 'the transport gives up after the watchdog, never before it');
  const seen = [];
  globalThis.fetch = (input, init) => { seen.push(init); return original(input, init); };
  const response = await taskModelFetch({ purpose: 'chat', endpoint: 'patient', model: 'test' }, url, { method: 'POST', body: '{}' });
  assert.equal(await response.text(), ': taken\n\ndata: done\n\n');
  assert.equal(seen[0].dispatcher, agent);
  assert.equal(seen[0].method, 'POST', 'the request is otherwise the caller\'s');
});

test('the limits are the dispatcher\'s to set: the same class with a short one cuts a silent body, the patient one does not', async () => {
  // undici checks its timers about once a second, so the silence is well above that.
  const url = await slow(2500);
  await (await fetch(await slow(0))).text();
  const agent = patientDispatcher();
  const Agent = agent.constructor, brief = new Agent({ headersTimeout: 5000, bodyTimeout: 300 });
  cleanup.push(() => brief.close());
  await assert.rejects(async () => (await fetch(url, { dispatcher: brief })).text(), error => (error.cause?.code ?? error.code) === 'UND_ERR_BODY_TIMEOUT');
  assert.equal(await (await fetch(url, { dispatcher: agent })).text(), ': taken\n\ndata: done\n\n');
});

test('after the network was reset the patient dispatcher is a new one, so no socket from before a sleep is reused', async () => {
  await (await fetch(await slow(0))).text();
  const before = patientDispatcher();
  assert.equal(resetNetwork('test', Date.now() + 60_000), true);
  const after = patientDispatcher();
  assert.ok(after && after !== before);
  assert.equal(await (await fetch(await slow(0), { dispatcher: after })).text(), ': taken\n\ndata: done\n\n');
});
