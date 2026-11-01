import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';
import { closeDb, createConversation, db, finishRun, getRun, listMessages, listRuns, setSetting } from '../lib/db.ts';
import { getBot } from '../lib/bots.ts';
import { beginRun } from '../lib/runs.ts';
import { taskContext, recordTaskContract } from '../lib/taskCoordinator.ts';
import { delegatedRuns, delegateTasks } from '../lib/delegation.ts';
import { dispatchCodingWorker } from '../lib/codingOrchestration.ts';
import { codingChildren, pinCodingConfig, prepareCodingConfig, saveCodingOrchestrationConfig } from '../lib/codingOrchestrationState.ts';
import { assertLocalModelReady, LocalModelNotReadyError } from '../lib/localModelReadiness.ts';
import { resolveEndpoint } from '../lib/provider.ts';
import { releaseWorkspaceWriter } from '../lib/toolOperations.ts';
import { getUserCommand } from '../lib/userCommands.ts';
import { POST as chat } from '../app/api/chat/route.ts';
import { POST as cancelChat } from '../app/api/chat/cancel/route.ts';

const original = { ...process.env }, cleanup = [], entries = [];
afterEach(async () => {
  for (const entry of entries.splice(0)) {
    if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped');
    releaseWorkspaceWriter(entry.run.id); entry.dispose();
  }
  closeDb(); delete globalThis.sparkChatLlama; delete globalThis.sparkLocalModelChanging;
  for (const fn of cleanup.splice(0).reverse()) await fn();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

async function fixture() {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  const state = { mode: 'ready', probes: 0, generations: 0, probeArrived: null, hold: null };
  const cloud = await fakeProvider((_body, response) => reply(response, { content: 'Cloud fixture reply.' })); cleanup.push(() => cloud.close());
  const local = await fakeProvider(async (_body, response, _index, request) => {
    if (request.url === '/v1/models') {
      state.probes++; state.probeArrived?.();
      if (state.hold) await state.hold;
      if (state.mode === 'hang') return;
      if (state.mode === 'offline') { response.writeHead(503); response.end(); return; }
      if (state.mode === 'redirect') { response.writeHead(302, { location: cloud.url + '/models' }); response.end(); return; }
      if (state.mode === 'large') { response.end(' '.repeat(70 * 1024)); return; }
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ data: [{ id: state.mode === 'wrong' ? 'other-model' : 'local-fixture' }] })); return;
    }
    if (/\/(?:props|api\/show|api\/ps)$/.test(request.url)) { response.writeHead(404); response.end(); return; }
    state.generations++; reply(response, { content: 'Local fixture finding.' });
  }, { metadata: true }); cleanup.push(() => local.close());
  useProvider(cloud.url, { LLM_ENDPOINTS: 'test,local', LLM_LOCAL_URL: local.url, LLM_LOCAL_TYPE: 'openai', LLM_LOCAL_LABEL: 'Local fixture',
    LLAMA_PORT: new URL(local.url).port, AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_TASK_MAX_ROUNDS: '80' });
  const main = { ...getBot(), endpoint: 'test', model: 'cloud-fixture', teammates: ['coder', 'analyst'] };
  const worker = { ...getBot('coder'), endpoint: 'local', model: 'local-fixture' };
  const other = { ...worker, id: 'analyst', name: 'Other fixture', model: 'missing-fixture' };
  setSetting('bot_profiles', JSON.stringify([main, worker, other]));
  saveCodingOrchestrationConfig({ orchestratorBotId: main.id, workerBotId: worker.id, maxRepairs: 1 });
  const parent = () => {
    const conversation = createConversation('Readiness parent', main.id), entry = beginRun(conversation.id, temp.path, 'test', main.model); entries.push(entry);
    const context = { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal, bot: main, endpoint: 'test', model: main.model };
    return { entry, conversation, context };
  };
  return { temp, state, cloud, local, main, worker, other, parent, endpoint: resolveEndpoint('local') };
}

test('only the exact managed local endpoint is probed, including a ready foreign-owned server', async () => {
  const f = await fixture();
  for (const endpoint of [{ ...f.endpoint, type: 'ollama' }, { ...f.endpoint, baseUrl: f.cloud.url }, { ...f.endpoint, baseUrl: 'https://cloud.example/v1' }, { ...f.endpoint, baseUrl: `http://192.168.1.2:${process.env.LLAMA_PORT}/v1` }]) {
    await assertLocalModelReady(endpoint, 'missing-fixture');
  }
  assert.equal(f.state.probes, 0); assert.equal(f.cloud.requests.length, 0);
  await assertLocalModelReady(f.endpoint, 'local-fixture');
  assert.equal(f.state.probes, 1); assert.equal(f.state.generations, 0);
  assert.equal(globalThis.sparkChatLlama.pid, null, 'Readiness does not adopt or spawn a local server.');
});

for (const mode of ['offline', 'wrong', 'redirect', 'large']) test(`managed readiness refuses ${mode} without generation or retries`, async () => {
  const f = await fixture(); f.state.mode = mode;
  await assert.rejects(assertLocalModelReady(f.endpoint, 'local-fixture', undefined, 'Mia'), error => error instanceof LocalModelNotReadyError && /Mia.*Settings > Local models/.test(error.message));
  assert.equal(f.state.probes, 1); assert.equal(f.state.generations, 0); assert.equal(f.cloud.requests.length, 0);
});

test('loading is refused before probing and cancellation interrupts a pending probe', async () => {
  const f = await fixture(); globalThis.sparkLocalModelChanging = true;
  await assert.rejects(assertLocalModelReady(f.endpoint, 'local-fixture'), /loading or stopping/);
  assert.equal(f.state.probes, 0); globalThis.sparkLocalModelChanging = false;
  f.state.mode = 'hang'; const controller = new AbortController();
  const arrived = new Promise(resolve => { f.state.probeArrived = resolve; });
  const pending = assertLocalModelReady(f.endpoint, 'local-fixture', controller.signal);
  await arrived; controller.abort(new DOMException('Fixture cancelled', 'AbortError'));
  await assert.rejects(pending, /Fixture cancelled/); assert.equal(f.state.probes, 1); assert.equal(f.state.generations, 0);
});

test('a silent server has a bounded readiness timeout without retries', { timeout: 7000 }, async () => {
  const f = await fixture(); f.state.mode = 'hang';
  const start = Date.now(); await assert.rejects(assertLocalModelReady(f.endpoint, 'local-fixture'), /did not respond in time/);
  assert.ok(Date.now() - start < 5000); assert.equal(f.state.probes, 1); assert.equal(f.state.generations, 0);
});

test('a stopped local server is refused before a worker is created', async () => {
  const f = await fixture(), p = f.parent(); await f.local.close();
  const before = taskContext(p.entry.run.id);
  await assert.rejects(delegateTasks([{ title: 'Offline', prompt: 'Read only', bot_id: f.worker.id }], p.context), /server is stopped, unreachable/);
  assert.deepEqual(delegatedRuns(p.entry.run.id), []); assert.deepEqual(taskContext(p.entry.run.id), before);
  assert.equal(f.state.probes, 0); assert.equal(f.state.generations, 0);
});

test('an unavailable teammate rejects the whole batch before children, conversations or allowance are consumed', async () => {
  const f = await fixture(), p = f.parent();
  const before = taskContext(p.entry.run.id), conversations = db().prepare('SELECT count(*) n FROM conversations').get().n;
  await assert.rejects(delegateTasks([{ title: 'Ready', prompt: 'Read only', bot_id: f.worker.id }, { title: 'Missing', prompt: 'Read only', bot_id: f.other.id }], p.context), /does not list the selected model/);
  assert.deepEqual(delegatedRuns(p.entry.run.id), []); assert.deepEqual(taskContext(p.entry.run.id), before);
  assert.equal(db().prepare('SELECT count(*) n FROM conversations').get().n, conversations);
  assert.equal(f.state.generations, 0); assert.equal(f.cloud.requests.length, 0);
});

test('a ready local teammate runs normally after the preflight', async () => {
  const f = await fixture(), p = f.parent();
  const result = await delegateTasks([{ title: 'Ready', prompt: 'Read only and return a brief finding.', bot_id: f.worker.id }], p.context);
  assert.equal(result[0].status, 'completed'); assert.equal(delegatedRuns(p.entry.run.id).length, 1);
  assert.ok(f.state.generations > 0); assert.ok(f.state.probes >= 1);
});

for (const mode of ['offline', 'wrong', 'loading', 'cancel']) test(`coding ${mode} refusal preserves repair attempts, contract and request budget`, async () => {
  const f = await fixture(), p = f.parent();
  pinCodingConfig(p.entry.run.id, prepareCodingConfig());
  recordTaskContract(p.entry.run.id, { objective: 'Create output', scope: ['result.txt'], constraints: [], decisions: [], risks: [], acceptance: ['Output exists'],
    checks: [{ kind: 'file_exists', target: 'result.txt', description: 'Output exists' }], runId: p.entry.run.id });
  const before = taskContext(p.entry.run.id), conversations = db().prepare('SELECT count(*) n FROM conversations').get().n;
  f.state.mode = mode;
  if (mode === 'loading') globalThis.sparkLocalModelChanging = true;
  if (mode === 'cancel') { f.state.mode = 'hang'; f.state.probeArrived = () => p.entry.controller.abort(new DOMException('Fixture cancelled', 'AbortError')); }
  await assert.rejects(dispatchCodingWorker({ title: 'Implement', prompt: 'Create result.txt.' }, p.context), /not ready|loading|Fixture cancelled/);
  assert.deepEqual(codingChildren(p.entry.run.id), []); assert.deepEqual(taskContext(p.entry.run.id), before);
  assert.equal(db().prepare('SELECT count(*) n FROM conversations').get().n, conversations); assert.equal(f.state.generations, 0);
});

for (const coding of [false, true]) test(`${coding ? 'a cloud coordinator with an unavailable local worker' : 'a direct unavailable local chat'} is refused before accepting the prompt`, async () => {
  const f = await fixture(); f.state.mode = 'offline';
  const conversation = createConversation('New chat', coding ? f.main.id : f.worker.id), commandId = randomUUID();
  const request = new Request('http://localhost/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ conversationId: conversation.id, commandId, codingTask: coding, message: { content: 'Keep this unsent until the model is ready.' } }) });
  const response = await chat(request), body = await response.json();
  assert.equal(response.status, 409, JSON.stringify(body)); assert.equal(body.code, 'local_model_not_ready');
  assert.deepEqual(listRuns(conversation.id), []); assert.deepEqual(listMessages(conversation.id), []); assert.equal(getUserCommand(commandId), undefined);
  assert.equal(f.state.generations, 0); assert.equal(f.cloud.requests.length, 0);
});

for (const changed of ['owner connection', 'worker connection', 'worker profile', 'coding roles']) test(`chat revalidates ${changed} after waiting for readiness`, async () => {
  const f = await fixture(), conversation = createConversation('Pending readiness', f.main.id), commandId = randomUUID();
  f.state.probeArrived = () => {
    if (changed === 'owner connection') process.env.LLM_TEST_URL = 'https://replacement.example/v1';
    else if (changed === 'worker connection') process.env.LLM_LOCAL_URL = f.cloud.url;
    else if (changed === 'worker profile') setSetting('bot_profiles', JSON.stringify([f.main, { ...f.worker, model: 'changed' }, f.other]));
    else saveCodingOrchestrationConfig({ orchestratorBotId: f.main.id, workerBotId: f.other.id, maxRepairs: 1 });
  };
  const response = await chat(new Request('http://localhost/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ conversationId: conversation.id, commandId, codingTask: true, message: { content: 'Keep the checked team.' } }) }));
  assert.equal(response.status, 400); assert.match((await response.json()).error, /changed during readiness/);
  assert.deepEqual(listRuns(conversation.id), []); assert.deepEqual(listMessages(conversation.id), []); assert.equal(getUserCommand(commandId), undefined);
  assert.equal(f.state.generations, 0); assert.equal(f.cloud.requests.length, 0);
});

test('a ready direct local chat can be accepted and completed normally', async () => {
  const f = await fixture(), conversation = createConversation('Ready fixture', f.worker.id), commandId = randomUUID();
  const response = await chat(new Request('http://localhost/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ conversationId: conversation.id, commandId, message: { content: 'Return a brief fixture finding.' } }) }));
  assert.equal(response.status, 200); await response.text();
  assert.equal(listRuns(conversation.id).length, 1); assert.equal(listRuns(conversation.id)[0].status, 'completed');
  assert.ok(getUserCommand(commandId)); assert.ok(f.state.generations > 0);
});

test('overlapping identical sends held at local readiness still accept only one task', async () => {
  const f = await fixture(), conversation = createConversation('Overlapping local readiness', f.worker.id), commandId = randomUUID();
  let release;
  f.state.hold = new Promise(resolve => { release = resolve; });
  const arrived = new Promise(resolve => { f.state.probeArrived = () => { if (f.state.probes === 2) resolve(); }; });
  const body = { conversationId: conversation.id, commandId, message: { content: 'Only one accepted request.' } };
  const request = () => new Request('http://localhost/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const submissions = [chat(request()), chat(request())];
  await arrived; release();
  const responses = await Promise.all(submissions);
  const received = await Promise.all(responses.map(async response => ({ status: response.status, type: response.headers.get('content-type'), body: await response.text() })));
  assert.deepEqual(received.map(value => value.status), [200, 200]);
  const duplicate = received.find(value => value.type.includes('application/json'));
  assert.equal(JSON.parse(duplicate.body).duplicate, true);
  assert.equal(JSON.parse(duplicate.body).runId, getUserCommand(commandId).run_id);
  assert.equal(listRuns(conversation.id).length, 1); assert.equal(listMessages(conversation.id).filter(row => row.role === 'user').length, 1);
  assert.equal(f.state.generations, 1);
});

test('Stop recorded while local readiness waits prevents subsequent acceptance', async () => {
  const f = await fixture(), conversation = createConversation('Cancelled local readiness', f.worker.id), commandId = randomUUID();
  let release;
  f.state.hold = new Promise(resolve => { release = resolve; });
  const arrived = new Promise(resolve => { f.state.probeArrived = resolve; });
  const pending = chat(new Request('http://localhost/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ conversationId: conversation.id, commandId, message: { content: 'This must not start after Stop.' } }) }));
  await arrived;
  const stop = await cancelChat(new Request('http://localhost/api/chat/cancel', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ conversationId: conversation.id, commandId }) }));
  assert.equal(stop.status, 200); assert.equal((await stop.json()).cancelled, true);
  release(); const response = await pending;
  assert.equal(response.status, 409); assert.equal((await response.json()).code, 'command_cancelled');
  assert.deepEqual(listRuns(conversation.id), []); assert.deepEqual(listMessages(conversation.id), []);
  assert.equal(getUserCommand(commandId).state, 'cancelled'); assert.equal(f.state.generations, 0);
});
