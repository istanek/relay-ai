import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';
import { addMessage, closeDb, createConversation, db, finishRun, getAgentState, getRun, setSetting } from '../lib/db.ts';
import { getBot } from '../lib/bots.ts';
import { beginRun, stopRun } from '../lib/runs.ts';
import { executeTool } from '../lib/tools.ts';
import { executeRun } from '../lib/execution.ts';
import { asCodingWorker } from '../lib/workerPolicy.ts';
import { handoffCodingBackgroundCommands, stopAdoptedBackgroundCommands, stopAllBackgroundCommands, stopBackgroundCommands } from '../lib/backgroundCommands.ts';
import { acquireWorkspaceWriter, operationsForRun, releaseWorkspaceWriter } from '../lib/toolOperations.ts';
import { codingChildren, codingStore, pinCodingConfig, prepareCodingConfig, saveCodingOrchestrationConfig } from '../lib/codingOrchestrationState.ts';
import { dispatchCodingWorker } from '../lib/codingOrchestration.ts';
import { recordTaskContract, taskContext } from '../lib/taskCoordinator.ts';

const initial = { ...process.env }, cleanups = [], entries = [];
afterEach(async () => {
  await stopAllBackgroundCommands();
  for (const entry of entries.splice(0).reverse()) {
    if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped');
    releaseWorkspaceWriter(entry.run.id); entry.dispose();
  }
  closeDb(); delete globalThis.__sparkChatVerifyHtml;
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const quote = text => `'${text.replaceAll("'", "'\\''")}'`;
const nodeCommand = path => {
  const node = process.versions.electron ? process.env.SPARK_TEST_NODE : process.execPath;
  assert.ok(node);
  return process.platform === 'win32' ? `& '${node.replaceAll("'", "''")}' '${path.replaceAll("'", "''")}'` : `${quote(node)} ${quote(path)}`;
};
async function freePort() {
  const socket = createServer(); await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve)); return port;
}
const readPage = url => fetch(url, { signal: AbortSignal.timeout(2000) }).then(response => response.text());
async function until(check) {
  const end = Date.now() + 15000;
  while (!check()) { if (Date.now() > end) throw new Error('Timed out waiting for owned process cleanup.'); await new Promise(resolve => setTimeout(resolve, 20)); }
}
async function fixture(handler) {
  const tmp = tempWorkspace(); cleanups.push(() => tmp.cleanup());
  const provider = handler ? await fakeProvider(handler) : null; if (provider) cleanups.push(() => provider.close());
  useProvider(provider?.url ?? 'http://127.0.0.1:1/v1', { AGENT_WORKSPACE: tmp.path, SPARK_AGENT_HOME: join(tmp.path, 'agent'), SPARK_TASK_MAX_ROUNDS: '80', LLM_MAX_ROUNDS: '16' });
  setSetting('development.node', process.versions.electron ? process.env.SPARK_TEST_NODE : process.execPath);
  const main = { ...getBot(), endpoint: 'test', model: 'main-model' }, worker = { ...getBot('coder'), endpoint: 'test', model: 'worker-model' };
  setSetting('bot_profiles', JSON.stringify([main, worker]));
  saveCodingOrchestrationConfig({ orchestratorBotId: main.id, workerBotId: worker.id, maxRepairs: 1 });
  const parent = beginRun(createConversation('Review a served application').id, tmp.path, 'test', main.model); entries.push(parent);
  pinCodingConfig(parent.run.id, prepareCodingConfig());
  const port = await freePort(), url = `http://127.0.0.1:${port}/`;
  const source = `const http=require('node:http');http.createServer((q,r)=>{r.setHeader('Content-Type','text/html');r.end('<main id="fixture">Owned coding server</main>');}).listen(${port},'127.0.0.1',()=>console.log('listening ${url}'));\n`;
  writeFileSync(join(tmp.path, 'server.cjs'), source);
  const command = nodeCommand(join(tmp.path, 'server.cjs'));
  const context = { conversationId: parent.run.conversation_id, runId: parent.run.id, workspace: tmp.path, signal: parent.controller.signal, bot: main, endpoint: 'test', model: main.model };
  const child = () => {
    const entry = beginRun(createConversation('Owned coding worker', worker.id).id, tmp.path, 'test', worker.model, 60, { parentRunId: parent.run.id }); entries.push(entry);
    const taskId = taskContext(parent.run.id).taskId;
    codingStore().prepare('INSERT INTO coding_workers VALUES (?,?,?,?)').run(entry.run.id, taskId, parent.run.id, codingChildren(parent.run.id).length + 1);
    return { entry, context: { ...context, conversationId: entry.run.conversation_id, runId: entry.run.id, signal: entry.controller.signal, bot: worker, model: worker.model } };
  };
  const contract = { objective: 'Verify the served application', scope: ['server.cjs'], constraints: [], decisions: [], risks: [], acceptance: ['The served application is available'], runId: parent.run.id,
    checks: [{ kind: 'file_exists', target: 'server.cjs', description: 'Source exists' }, { kind: 'browser', target: url, assertion: 'visible', selector: '#fixture', description: 'Served page is available' }] };
  return { tmp, provider, parent, child, context, contract, command, url };
}
async function start(f, child) {
  const result = await asCodingWorker(() => executeTool('run_command', { command: f.command, background: true, outputs: [] }, child.context));
  assert.equal(result.result.running, true); assert.match(await readPage(f.url), /Owned coding server/); return result.result;
}

for (const cleanup of ['end', 'cancel', 'shutdown', 'repair']) test(`owned coding background handoff preserves HTTP until parent ${cleanup} and retains operation provenance`, { timeout: 45000 }, async () => {
  const f = await fixture(), child = f.child(), result = await start(f, child);
  const original = operationsForRun(child.entry.run.id)[0]; assert.equal(original.state, 'executing');
  assert.equal(handoffCodingBackgroundCommands(child.entry.run.id, f.parent.run.id, f.parent.controller.signal), 1);
  finishRun(child.entry.run.id, 'completed'); child.entry.dispose();
  await stopBackgroundCommands(child.entry.run.id);
  assert.match(await readPage(f.url), /Owned coding server/, 'Child cleanup cannot stop the adopted process.');
  const source = operationsForRun(child.entry.run.id)[0], target = operationsForRun(f.parent.run.id)[0];
  assert.equal(source.state, 'transferred'); assert.equal(target.state, 'executing');
  const handoff = db().prepare('SELECT * FROM background_operation_handoffs').get();
  assert.equal(handoff.source_operation_id, source.id); assert.equal(handoff.target_operation_id, target.id);
  assert.equal(handoff.child_run_id, child.entry.run.id); assert.equal(handoff.parent_run_id, f.parent.run.id); assert.equal(handoff.pid, result.pid);
  acquireWorkspaceWriter(f.parent.run.id, f.tmp.path);
  assert.equal(releaseWorkspaceWriter(f.parent.run.id), false, 'The adopted process still holds the writer.');
  const outsider = beginRun(createConversation('Unrelated writer').id, f.tmp.path, 'test', 'main-model'); entries.push(outsider);
  assert.throws(() => acquireWorkspaceWriter(outsider.run.id, f.tmp.path), /Workspace busy/);
  if (cleanup === 'cancel') stopRun(f.parent.run.id);
  else if (cleanup === 'shutdown') await stopAllBackgroundCommands();
  else if (cleanup === 'repair') await stopAdoptedBackgroundCommands(f.parent.run.id);
  else await stopBackgroundCommands(f.parent.run.id);
  await until(() => operationsForRun(f.parent.run.id)[0]?.state === 'completed');
  await assert.rejects(readPage(f.url));
  assert.equal(releaseWorkspaceWriter(f.parent.run.id), true);
  assert.equal(operationsForRun(child.entry.run.id)[0].state, 'transferred', 'Cleanup does not rewrite the original handoff.');
});

test('handoff rejects unrelated parents, mismatched PIDs and unknown child outcomes without moving ownership', { timeout: 45000 }, async () => {
  const f = await fixture(), child = f.child(); await start(f, child);
  const original = operationsForRun(child.entry.run.id)[0];
  const stranger = beginRun(createConversation('Wrong parent').id, f.tmp.path, 'test', 'main-model'); entries.push(stranger);
  assert.throws(() => handoffCodingBackgroundCommands(child.entry.run.id, stranger.run.id, stranger.controller.signal), /active coding child and parent/);
  const differentWorkspace = join(f.tmp.path, 'different-parent'); mkdirSync(differentWorkspace);
  db().prepare('UPDATE runs SET workspace=? WHERE id=?').run(differentWorkspace, f.parent.run.id);
  assert.throws(() => handoffCodingBackgroundCommands(child.entry.run.id, f.parent.run.id, f.parent.controller.signal), /same workspace/);
  db().prepare('UPDATE runs SET workspace=? WHERE id=?').run(f.tmp.path, f.parent.run.id);
  const detail = original.detail;
  db().prepare('UPDATE tool_operations SET detail=? WHERE id=?').run('Background process running (pid 1); wrong fixture identity', original.id);
  assert.throws(() => handoffCodingBackgroundCommands(child.entry.run.id, f.parent.run.id, f.parent.controller.signal), /unowned or uncertain/);
  db().prepare('UPDATE tool_operations SET detail=?,state=? WHERE id=?').run(detail, 'outcome_unknown', original.id);
  assert.throws(() => handoffCodingBackgroundCommands(child.entry.run.id, f.parent.run.id, f.parent.controller.signal), /unowned or uncertain/);
  assert.equal(operationsForRun(f.parent.run.id).length, 0); assert.equal(db().prepare('SELECT count(*) n FROM background_operation_handoffs').get().n, 0);
  assert.equal(db().prepare('SELECT run_id FROM workspace_write_owners').get().run_id, child.entry.run.id);
  assert.equal(releaseWorkspaceWriter(child.entry.run.id), false);
  assert.match(await readPage(f.url), /Owned coding server/);
  // Restore the fixture's known executing state so normal owned-process cleanup can prove its termination.
  db().prepare("UPDATE tool_operations SET state='executing' WHERE id=?").run(original.id);
  f.parent.dispose();
  assert.throws(() => handoffCodingBackgroundCommands(child.entry.run.id, f.parent.run.id, f.parent.controller.signal), /active agent run/,
    'A running database row is insufficient when no live parent owns its cleanup.');
});

test('a durable cancelled parent cannot adopt a process even with a different non-aborted signal', { timeout: 45000 }, async () => {
  const f = await fixture(), child = f.child(); await start(f, child);
  db().prepare('UPDATE runs SET cancel_requested=?,cancel_reason=? WHERE id=?').run(Date.now(), 'Fixture cancellation', f.parent.run.id);
  assert.throws(() => handoffCodingBackgroundCommands(child.entry.run.id, f.parent.run.id, new AbortController().signal), /Fixture cancellation/);
  assert.equal(operationsForRun(f.parent.run.id).length, 0); assert.equal(operationsForRun(child.entry.run.id)[0].state, 'executing');
});

function installServedVerifier(visits) {
  // Boundary fixture: exercise real HTTP reachability through verify_task; renderer behavior has separate Electron checks.
  globalThis.__sparkChatVerifyHtml = async input => {
    assert.ok(input.url, 'This integration verifies the served route, never a file preview.');
    const text = await readPage(input.url); visits.push(input.url);
    assert.match(text, /<main id="fixture">Owned coding server<\/main>/);
    return { passed: true, pagePassed: true, errors: [], assertions: input.assertions.map(assertion => ({ assertion, passed: true, matched: 1, detail: 'Fixture HTTP content received', elements: [] })) };
  };
}
const assignment = { title: 'Serve the page', prompt: 'Start the supplied local server in the background, inspect it and return it for coordinator review.' };

test('real coding handback keeps the worker server available for parent verification and stops it at parent completion', { timeout: 60000 }, async () => {
  let f, mainRound = 0, workerRound = 0;
  f = await fixture(async (body, response) => {
    if (body.model === 'worker-model') return reply(response, workerRound++ === 0 ? { calls: [{ name: 'run_command', args: { command: f.command, background: true, outputs: [] } }] } : { content: 'The server is ready for parent review.' });
    const round = mainRound++;
    if (round === 0) return reply(response, { calls: [{ name: 'dispatch_coding_worker', args: assignment }] });
    if (round === 1) { assert.match(await readPage(f.url), /Owned coding server/); return reply(response, { calls: [{ name: 'read_file', args: { path: 'server.cjs' } }] }); }
    if (round === 2) return reply(response, { calls: [{ name: 'verify_task', args: {} }] });
    reply(response, { content: 'The source and served route were checked.' });
  });
  recordTaskContract(f.parent.run.id, f.contract);
  addMessage(f.parent.run.conversation_id, 'user', 'Implement and review the local served application.', { runId: f.parent.run.id });
  const visits = []; installServedVerifier(visits);
  const result = await executeRun(f.parent);
  assert.equal(result.run.status, 'completed', result.run.error); assert.equal(codingChildren(f.parent.run.id)[0].status, 'completed');
  assert.ok(visits.length >= 2, 'Both worker and coordinator reached the real HTTP server.');
  assert.equal(getAgentState(f.parent.run.conversation_id).verification.passed, true);
  assert.equal(db().prepare('SELECT count(*) n FROM background_operation_handoffs').get().n, 1);
  assert.ok(operationsForRun(f.parent.run.id).every(operation => !['executing', 'outcome_unknown'].includes(operation.state)));
  await assert.rejects(readPage(f.url));
});

test('dispatching a repair stops the adopted server before the next worker starts it on the same port', { timeout: 60000 }, async () => {
  let f, round = 0;
  f = await fixture(async (_body, response) => {
    const current = round++;
    if (current === 2) await assert.rejects(readPage(f.url), 'Prior server must be gone before the repair model receives its task.');
    return reply(response, current % 2 === 0 ? { calls: [{ name: 'run_command', args: { command: f.command, background: true, outputs: [] } }] } : { content: 'Server ready for review.' });
  });
  recordTaskContract(f.parent.run.id, f.contract); installServedVerifier([]);
  const first = await dispatchCodingWorker(assignment, f.context); assert.equal(first.result.status, 'completed', first.result.error);
  assert.match(await readPage(f.url), /Owned coding server/);
  const repaired = await dispatchCodingWorker({ ...assignment, title: 'Repair the page' }, f.context); assert.equal(repaired.result.status, 'completed', repaired.result.error);
  assert.match(await readPage(f.url), /Owned coding server/);
  assert.equal(codingChildren(f.parent.run.id).length, 2);
  const operations = operationsForRun(f.parent.run.id);
  assert.equal(operations.filter(operation => operation.state === 'completed').length, 1);
  assert.equal(operations.filter(operation => operation.state === 'executing').length, 1);
  assert.equal(db().prepare('SELECT count(*) n FROM background_operation_handoffs').get().n, 2);
});
