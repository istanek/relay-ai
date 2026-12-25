import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import childProcess from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages } from '../lib/storage/db.ts';
import { beginRun, stopRun } from '../lib/agent/runs.ts';
import { executeRun } from '../lib/agent/execution.ts';
import * as local from '../lib/models/localModels.ts';
import { POST as loadModel } from '../app/api/local-models/route.ts';
import { reply, tempWorkspace, useProvider } from './helpers.mjs';
import { ggufModel } from './ggufFixture.mjs';
import { llamaOnly } from './llamaRuntime.mjs';

// A run on the app's own local server whose process ends by itself: the production loop, the production loader and real
// loopback HTTP. Only the process is simulated: it is a server in this one, with a process id nobody else has.
const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  mock.restoreAll(); syncBuiltinESMExports(); closeDb();
  for (const key of ['sparkChatLlama', 'sparkLocalModelChanging', 'sparkNativeRuntime', 'sparkLlamaHelp', 'sparkHardwareProbe']) delete globalThis[key];
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

/** `serve` answers the model requests; `start(n)` says what the n-th process does: how long it loads, or that it ends at once. */
async function setup(serve, start = () => ({})) {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  const free = createServer(); await new Promise(resolve => free.listen(0, '127.0.0.1', resolve));
  const port = free.address().port; await new Promise(resolve => free.close(resolve));
  const home = join(temp.path, 'agent'), file = join(home, 'models', 'crashing.gguf');
  mkdirSync(join(home, 'models'), { recursive: true }); writeFileSync(file, ggufModel());
  useProvider(`http://127.0.0.1:${port}/v1`, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: home, SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
    LLM_MAX_TOKENS: '4096', SPARK_MCP_SERVERS: '', LLAMA_PORT: String(port), LLAMA_SERVER_EXE: process.execPath, LLAMA_MODEL_DIRS: '', LLAMA_STOP_TIMEOUT_MS: '200' });
  const h = { file, port, children: [], requests: [] };
  const kill = process.kill.bind(process), spawn = childProcess.spawn, execFile = childProcess.execFile;
  mock.method(process, 'kill', (pid, signal) => {
    const child = h.children.find(item => item.pid === pid);
    if (!child) return kill(pid, signal);
    if (!child.alive) throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
    if (signal !== 0 && !child.stubborn) child.end(null, 'SIGTERM');
    return true;
  });
  mock.method(childProcess, 'execFile', (...args) => {
    if (args[0] === process.execPath && args[1]?.[0] === '--help') return void args.at(-1)(null, '', '');
    return execFile(...args);
  });
  mock.method(childProcess, 'spawn', (exe, args, options) => {
    if (!args?.includes('--alias')) return spawn(exe, args, options);
    const child = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), pid: 900_000_000 + h.children.length, alive: true });
    const plan = start(h.children.push(child)), ready = Date.now() + (plan.loadMs ?? 0);
    const server = createServer(async (request, response) => {
      let text = ''; for await (const chunk of request.setEncoding('utf8')) text += chunk;
      const json = (status, body) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
      if (Date.now() < ready) return json(503, { error: { message: 'Loading model', type: 'unavailable_error', code: 503 } });
      if (request.url === '/health') return json(200, { status: 'ok' });
      if (request.url === '/v1/models') return json(200, { data: [{ id: args[args.indexOf('--alias') + 1] }] });
      if (!text) return json(404, {});
      h.requests.push(JSON.parse(text)); await serve(response, h.requests.length, child);
    });
    // The process ends: its connections break at once, and its end is heard of a moment later, as on Windows.
    child.end = (code, signal = null) => {
      if (!child.alive) return;
      child.alive = false; server.close(); server.closeAllConnections();
      setTimeout(() => { child.emit('exit', code, signal); child.emit('close', code, signal); }, 40);
    };
    cleanup.push(() => child.end(0));
    server.listen(port, '127.0.0.1');
    if (plan.dies) setTimeout(() => { child.stderr.emit('data', Buffer.from('CUDA error: out of memory\n')); child.end(1); }, 20);
    return child;
  });
  syncBuiltinESMExports();
  h.begin = () => {
    const entry = beginRun(createConversation('Crash', 'spark').id, temp.path, 'test', 'crashing', 60), events = [];
    cleanup.push(() => { if (getRun(entry.run.id)?.status === 'running') { stopRun(entry.run.id); finishRun(entry.run.id, 'stopped'); } entry.dispose(); });
    addMessage(entry.run.conversation_id, 'user', 'Create one.txt with the text Written once.', { runId: entry.run.id });
    return { entry, events, waits: () => events.filter(event => event.type === 'stage' && event.id.startsWith('connection_wait_')),
      writes: () => listMessages(entry.run.conversation_id).filter(row => row.role === 'tool' && row.name === 'write_file').length,
      run: () => executeRun(entry, event => events.push(event)) };
  };
  h.written = () => existsSync(join(temp.path, 'one.txt')) ? readFileSync(join(temp.path, 'one.txt'), 'utf8') : null;
  assert.equal((await local.loadLocalModel(file)).running, true);
  return h;
}
const write = response => reply(response, { calls: [{ name: 'write_file', args: { path: 'one.txt', content: 'Written once.' } }] });
const answer = response => reply(response, { content: 'Created the requested text file.' });
const load = file => loadModel(new Request('http://localhost/api/local-models', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost' }, body: JSON.stringify({ file }) }));

test('a local model that ends in the middle of a run is loaded again, and the run goes on without repeating its work', llamaOnly, async () => {
  const h = await setup((response, count, child) => { if (count > 1) return answer(response); write(response); setTimeout(() => child.end(1), 0); }, count => ({ loadMs: count > 1 ? 1500 : 0 }));
  const f = h.begin(), outcome = await f.run();
  assert.equal(outcome.run.status, 'completed', outcome.run.error); assert.equal(h.written(), 'Written once.'); assert.equal(f.writes(), 1);
  assert.equal(h.children.length, 2); assert.equal(h.requests.length, 2, 'the loaded model got the request once');
  assert.deepEqual(f.waits().map(event => event.state), ['active', 'done']);
  assert.match(f.waits()[0].detail, /The model of “Test” stopped unexpectedly\. Relay AI is loading it again, and the run then goes on/);
  const state = await local.localServerState(); assert.equal(state.running, true); assert.equal(state.error, null);
});

test('a model that ends during the first answer of a run is loaded again as well', llamaOnly, async () => {
  const h = await setup((response, count, child) => {
    if (count > 1) return answer(response);
    response.writeHead(200, { 'content-type': 'text/event-stream' }); response.write('data: {"choices":[{"delta":{"content":"Half an ans"}}]}\n\n'); setTimeout(() => child.end(1), 20);
  });
  const f = h.begin(), outcome = await f.run();
  assert.equal(h.children.length, 2, outcome.run.error); assert.equal(h.requests.length >= 2, true); assert.notEqual(outcome.run.status, 'failed', outcome.run.error);
});

test('a model that cannot be loaded again is named with the reason; a run without work in it ends then', llamaOnly, async () => {
  // The second process ends while it loads the model, and in the other case right after it has loaded it.
  for (const [loadMs, reason] of [[60_000, /could not be loaded again: .*out of memory/], [0, /could not be loaded again: It stopped again after it was loaded\./]]) {
    const h = await setup(() => {}, count => ({ dies: count > 1, loadMs: count > 1 ? loadMs : 0 }));
    h.children[0].end(1);
    const f = h.begin(), started = Date.now(), outcome = await f.run();
    assert.equal(outcome.run.status, 'failed'); assert.match(outcome.run.error, /Could not reach the model connection "Test"/); assert.ok(Date.now() - started < 30_000);
    assert.equal(h.children.length, 2, 'one more load, not one after another');
    assert.equal(f.waits().at(-1).state, 'error'); assert.match(f.waits().at(-1).detail, reason);
    closeDb(); mock.restoreAll(); syncBuiltinESMExports(); delete globalThis.sparkChatLlama;
  }
});

test('one load serves every run that waits, and a model that keeps ending is loaded again once in half an hour', llamaOnly, async () => {
  const h = await setup(() => {}); h.children[0].end(1);
  const [one, two] = await Promise.all([local.reloadCrashedModel(), local.reloadCrashedModel()]);
  assert.deepEqual(await Promise.all([one.loaded, two.loaded]), [undefined, undefined]); assert.equal(h.children.length, 2);
  h.children[1].end(1);
  assert.equal(await local.reloadCrashedModel(), undefined); assert.equal(h.children.length, 2);
  const later = await local.reloadCrashedModel(Date.now() + local.RELOAD_PAUSE_MS); assert.equal(await later.loaded, undefined); assert.equal(h.children.length, 3);
});

test('a model the user stopped, one that runs and one that was never loaded are not loaded by a run', llamaOnly, async () => {
  const h = await setup(() => {});
  assert.equal(await local.reloadCrashedModel(), undefined, 'it runs');
  h.children[0].end(1); await new Promise(resolve => setTimeout(resolve, 80));
  await local.stopLocalServer(); assert.equal(await local.reloadCrashedModel(), undefined, 'stopped after it had ended');
  await local.loadLocalModel(h.file); await local.stopLocalServer(); assert.equal(await local.reloadCrashedModel(), undefined, 'stopped while it ran');
  // A process that did not follow a Stop in time and ends later was told to end, too.
  await local.loadLocalModel(h.file); h.children[2].stubborn = true; await assert.rejects(local.stopLocalServer(), /has not stopped/);
  h.children[2].end(1); await local.localServerState(); assert.equal(await local.reloadCrashedModel(), undefined, 'stopped, and ended later');
  delete globalThis.sparkChatLlama; assert.equal(await local.reloadCrashedModel(), undefined, 'never loaded'); assert.equal(h.children.length, 3);
});

test('while an agent works, a model can be loaded when none runs, and not in place of the one that runs', llamaOnly, async () => {
  const h = await setup(() => {}); h.begin();
  const refused = await load(h.file); assert.equal(refused.status, 409); assert.match((await refused.json()).error, /Wait for background agents/); assert.equal(h.children.length, 1);
  h.children[0].end(1); await new Promise(resolve => setTimeout(resolve, 80));
  const loaded = await load(h.file); assert.equal(loaded.status, 200); assert.equal((await loaded.json()).server.running, true); assert.equal(h.children.length, 2);
});
