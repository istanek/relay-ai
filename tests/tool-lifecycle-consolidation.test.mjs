import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tempWorkspace } from './helpers.mjs';
import { closeDb, createConversation, db, finishRun, recoverInterruptedRuns, getRun } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { requestRunCancellation, finalRunOutcome } from '../lib/agent/runLifecycle.ts';
import { callMcpTool, disconnectMcp, saveMcpServer } from '../lib/integrations/mcpServers.ts';
import { savePictures } from '../lib/integrations/mcpImages.ts';
import { operationsForRun, runToolOperation, releaseWorkspaceWriter, recordExternalOperation, assertExternalOperationReplayAllowed, releaseReviewedOperations } from '../lib/tools/toolOperations.ts';
import { operationEffects } from '../lib/tools/operationEffects.ts';
import { writeWorkspaceFile, startWorkspaceCommand } from '../lib/tools/workspace.ts';
import { bindRunResources, quiesceRunResources, registerRunResource } from '../lib/agent/runResources.ts';
import { startBackgroundCommand, stopAllBackgroundCommands } from '../lib/tools/backgroundCommands.ts';
import { registerMcpFromAgent } from '../lib/integrations/mcpSetup.ts';
import { installSkill } from '../lib/tools/skillInstall.ts';

const initial = { ...process.env }, entries = [], cleanups = [];
// Harness children keep Electron's SQLite ABI; actual tool processes need Node.
// The production command environment correctly removes ELECTRON_RUN_AS_NODE.
assert.ok(!process.versions.electron || process.env.SPARK_TEST_NODE, 'Electron tests require the actual Node executable for native tool fixtures');
const node = process.env.SPARK_TEST_NODE || process.execPath;
afterEach(async () => {
  await stopAllBackgroundCommands(); await disconnectMcp();
  for (const { entry, unbind } of entries.splice(0)) { entry.controller.abort(); finishRun(entry.run.id, 'stopped'); unbind(); entry.dispose(); }
  closeDb(); for (const clean of cleanups.splice(0).reverse()) await clean();
  delete globalThis.relayRunResources;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, 'lifecycle.db'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_MCP_SERVERS: '', SPARK_MCP_HIDDEN: '*', AGENT_WRITER_WAIT_MS: '0' });
  return temp.path;
}
function start(root) {
  const chat = createConversation('Isolated tool lifecycle'), entry = beginRun(chat.id, root, 'fixture', 'unused', 60);
  const unbind = bindRunResources(entry.run.id, entry.controller.signal); entries.push({ entry, unbind }); return entry;
}
const write = (entry, root, path) => runToolOperation('write_file', { path, content: 'safe' }, entry.run.id, root, async () => ({ result: writeWorkspaceFile(path, 'safe', root) }), { signal: entry.controller.signal });
const waitFor = async predicate => { const deadline = Date.now() + 15000; while (!predicate()) { if (Date.now() > deadline) throw new Error('Actual fixture did not reach expected state'); await new Promise(resolve => setTimeout(resolve, 20)); } };

test('malformed MCP and setup preflight use typed not-dispatched settlement, leaving the next chat writable', async () => {
  const root = setup(), first = start(root), second = start(root);
  for (const [name, perform] of [
    ['mcp_call', () => callMcpTool('missing', 'emit', '{bad JSON', first.controller.signal, root)],
    ['install_mcp_server', () => registerMcpFromAgent({ id: 'bad id' }, root, first.controller.signal)],
    ['install_skill', () => installSkill('not a repository', 'demo', root, first.controller.signal)],
  ]) {
    await assert.rejects(runToolOperation(name, {}, first.run.id, root, async () => ({ result: await perform() }), { signal: first.controller.signal }), error => {
      assert.deepEqual(operationEffects(error), { dispatch: 'not_dispatched', localExecutionSettled: true, localWriteStarted: false }); return true;
    });
    assert.equal(operationsForRun(first.run.id).at(-1).state, 'failed');
    assert.equal(db().prepare('SELECT count(*) n FROM workspace_write_owners').get().n, 0);
  }
  await write(second, root, 'next.txt'); assert.equal(readFileSync(join(root, 'next.txt'), 'utf8'), 'safe');
});

test('real MCP process dispatch followed by lost response releases local writer but blocks exact replay in another chat', async () => {
  const root = setup(), first = start(root), second = start(root), marker = join(root, 'sent.txt');
  await saveMcpServer({ id: 'lost', name: 'Lost response fixture', enabled: true, transport: 'stdio', command: node,
    args: [resolve('tests/fixtures/mcp-lost-response.mjs'), marker], cwd: root }, true);
  const args = { server: 'lost', tool: 'send', arguments: '{}' };
  await assert.rejects(runToolOperation('mcp_call', args, first.run.id, root, async () => ({ result: await callMcpTool('lost', 'send', '{}', first.controller.signal, root) }), { signal: first.controller.signal }));
  assert.equal(readFileSync(marker, 'utf8'), '1');
  const operation = operationsForRun(first.run.id)[0]; assert.equal(operation.state, 'remote_outcome_unknown'); assert.equal(operation.local_settled, 1);
  await write(second, root, 'independent.txt');
  let replayed = false;
  await assert.rejects(runToolOperation('mcp_call', args, second.run.id, root, async () => { replayed = true; return { result: {} }; }), /unknown outcome/);
  assert.equal(replayed, false); assert.equal(readFileSync(marker, 'utf8'), '1');
});

test('stateful contained MCP sessions persist within each run; Stop kills its detached writer without killing the other run', { timeout: 40000 }, async () => {
  const root = setup(), first = start(root), second = start(root);
  await saveMcpServer({ id: 'stateful', name: 'Stateful containment fixture', enabled: true, transport: 'stdio', command: node,
    args: [resolve('tests/fixtures/mcp-stateful-run.mjs'), root], cwd: root }, true);
  const call = (entry, tool) => runToolOperation('mcp_call', { server: 'stateful', tool, arguments: '{}' }, entry.run.id, root,
    async () => ({ result: (await callMcpTool('stateful', tool, '{}', entry.controller.signal, root)).output }), { signal: entry.controller.signal });
  const facts = response => JSON.parse(response.result.content[0].text);
  const a = facts(await call(first, 'step')), b = facts(await call(second, 'step'));
  assert.equal(a.count, 1); assert.equal(b.count, 1); assert.notEqual(a.pid, b.pid);
  assert.deepEqual(facts(await call(first, 'step')), { count: 2, pid: a.pid }, 'In-process MCP state survives sequential calls');
  assert.equal(operationsForRun(first.run.id).at(-1).dispatch_state, 'succeeded', 'A received response settles dispatch, independently of semantic success');
  assert.equal((await call(first, 'large')).result.truncated, true, 'SDK-sized replies still reach the existing bounded result projection');
  const transport = globalThis.sparkMcpSessions.get(`stateful::${first.run.id}`).transport;
  const pending = call(first, 'hang'); const rejected = assert.rejects(pending, /Stopped by user/);
  await waitFor(() => existsSync(join(root, 'descendant.pid')) && existsSync(join(root, 'descendant-ticks.txt')));
  first.controller.abort(new DOMException('Stopped by user', 'AbortError'));
  await rejected;
  assert.equal(await transport.settled, true); assert.equal(transport.result.terminationProof.empty, true);
  const ticks = readFileSync(join(root, 'descendant-ticks.txt'), 'utf8'); await new Promise(done => setTimeout(done, 150));
  assert.equal(readFileSync(join(root, 'descendant-ticks.txt'), 'utf8'), ticks);
  assert.deepEqual(facts(await call(second, 'step')), { count: 2, pid: b.pid }, 'Other run retains its live server and state');
  assert.deepEqual(await quiesceRunResources(first.run.id), { settled: true, pending: [] });
  await write(second, root, 'after-mcp-stop.txt');
  writeFileSync(resolve('tests/.tmp/contained-mcp-proof.json'), JSON.stringify({ platform: process.platform, arch: process.arch, first: a, other: b,
    cancelledOperation: operationsForRun(first.run.id).at(-1), terminationProof: transport.result.terminationProof, lateWrites: false, otherStatePreserved: true }, null, 2));
});

test('durable cancellation after a real HTTP response prevents MCP image publication without needing signal delivery', async () => {
  const root = setup(), entry = start(root);
  const server = createServer((_request, response) => {
    requestRunCancellation(db(), entry.run.id);
    response.writeHead(200, { 'content-type': 'image/png' }).end(Buffer.from('89504e470d0a1a0a', 'hex'));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done)); cleanups.push(() => new Promise(done => server.close(done)));
  await assert.rejects(runToolOperation('mcp_call', {}, entry.run.id, root, async () => ({ result: await savePictures([{ type: 'text', text: `http://127.0.0.1:${server.address().port}/image` }], root) })), /Stopped/);
  assert.equal(entry.controller.signal.aborted, false, 'Tests the persisted commit fence independently of AbortSignal');
  assert.equal(existsSync(join(root, 'images')), false);
});

test('crashed MCP owner recovers from structured process identity without replaying its unknown external action', { timeout: 40000 }, async () => {
  const root = setup(), fixture = join(root, 'crash-owner.mjs'), repo = pathToFileURL(resolve('.')).href + '/';
  const module = path => JSON.stringify(repo + path);
  writeFileSync(fixture, `import {writeFileSync} from 'node:fs';
const {createConversation}=await import(${module('lib/storage/db.ts')});
const {beginRun}=await import(${module('lib/agent/runs.ts')});
const {saveMcpServer,callMcpTool}=await import(${module('lib/integrations/mcpServers.ts')});
const {runToolOperation}=await import(${module('lib/tools/toolOperations.ts')});
const root=${JSON.stringify(root)},entry=beginRun(createConversation('Crash fixture').id,root,'fixture','unused');
await saveMcpServer({id:'crash',name:'Crash fixture',enabled:true,transport:'stdio',command:${JSON.stringify(node)},args:[${JSON.stringify(resolve('tests/fixtures/mcp-stateful-run.mjs'))},root],cwd:root},true);
writeFileSync(${JSON.stringify(join(root, 'owner.json'))},JSON.stringify({runId:entry.run.id}));
await runToolOperation('mcp_call',{server:'crash',tool:'hang',arguments:'{}'},entry.run.id,root,async()=>({result:await callMcpTool('crash','hang','{}',entry.controller.signal,root)}),{signal:entry.controller.signal});`);
  const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './tests/register.mjs', fixture], { cwd: resolve('.'), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } });
  const closed = new Promise(resolve => child.once('close', resolve)); let stderr = '';
  child.stderr.on('data', data => { stderr += data; }); child.stdout.resume();
  cleanups.push(async () => { child.kill('SIGKILL'); await closed; });
  await waitFor(() => existsSync(join(root, 'descendant-ticks.txt'))).catch(error => { throw new Error(`${error.message}\n${stderr}`); });
  const { runId } = JSON.parse(readFileSync(join(root, 'owner.json'), 'utf8'));
  child.kill('SIGKILL'); await closed;
  const operation = () => db().prepare('SELECT * FROM tool_operations WHERE run_id=?').get(runId);
  assert.ok(operation().resource_pid); assert.ok(operation().resource_started);
  if (process.platform !== 'win32') {
    assert.equal(operation().state, 'executing', 'Owner death alone cannot release a surviving POSIX process group');
    process.kill(-operation().resource_pid, 'SIGKILL');
  }
  await waitFor(() => { recoverInterruptedRuns(); return operation().state === 'remote_outcome_unknown'; });
  assert.equal(operation().local_settled, 1); assert.equal(operation().dispatch_state, 'dispatched_unknown');
  const ticks = readFileSync(join(root, 'descendant-ticks.txt'), 'utf8'); await new Promise(done => setTimeout(done, 150));
  assert.equal(readFileSync(join(root, 'descendant-ticks.txt'), 'utf8'), ticks);
  const later = start(root); await write(later, root, 'after-crash.txt');
  await assert.rejects(runToolOperation('mcp_call', { server: 'crash', tool: 'hang', arguments: '{}' }, later.run.id, root, async () => { throw new Error('Must not dispatch'); }), /unknown outcome/);
  writeFileSync(resolve('tests/.tmp/contained-mcp-crash-proof.json'), JSON.stringify({ platform: process.platform, arch: process.arch, recovered: operation(), lateWrites: false, unrelatedWriterSucceeded: true, replayBlocked: true }, null, 2));
});

test('foreground command identity protects manual release and survives a real hard owner crash', { timeout: 40000 }, async () => {
  const root = setup(), fixture = join(root, 'foreground-owner.mjs'), repo = pathToFileURL(resolve('.')).href + '/';
  const program = join(root, 'foreground.cjs');
  writeFileSync(program, "require('node:fs').writeFileSync('foreground.pid',String(process.pid));setInterval(()=>require('node:fs').appendFileSync('foreground-ticks.txt','x'),30)");
  const quote = value => `'${value.replaceAll("'", process.platform === 'win32' ? "''" : `'"'"'`)}'`;
  const command = `${process.platform === 'win32' ? '& ' : ''}${quote(node)} ${quote(program)}`;
  const args = { command };
  writeFileSync(fixture, `import {writeFileSync} from 'node:fs';
const {createConversation}=await import(${JSON.stringify(repo + 'lib/storage/db.ts')});
const {beginRun}=await import(${JSON.stringify(repo + 'lib/agent/runs.ts')});
const {runToolOperation}=await import(${JSON.stringify(repo + 'lib/tools/toolOperations.ts')});
const {runWorkspaceCommand}=await import(${JSON.stringify(repo + 'lib/tools/workspace.ts')});
const root=${JSON.stringify(root)},entry=beginRun(createConversation('Foreground crash fixture').id,root,'fixture','unused');
writeFileSync(${JSON.stringify(join(root, 'foreground-owner.json'))},JSON.stringify({runId:entry.run.id}));
await runToolOperation('run_command',${JSON.stringify(args)},entry.run.id,root,async()=>({result:await runWorkspaceCommand(${JSON.stringify(command)},30000,root,entry.controller.signal)}),{signal:entry.controller.signal});`);
  const child = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', './tests/register.mjs', fixture], { cwd: resolve('.'), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env } });
  const closed = new Promise(resolve => child.once('close', resolve)); let stderr = '';
  child.stderr.on('data', data => { stderr += data; }); child.stdout.resume();
  cleanups.push(async () => { child.kill('SIGKILL'); await closed; });
  await waitFor(() => existsSync(join(root, 'foreground-ticks.txt'))).catch(error => { throw new Error(`${error.message}\n${stderr}`); });
  const { runId } = JSON.parse(readFileSync(join(root, 'foreground-owner.json'), 'utf8'));
  const operation = () => db().prepare('SELECT * FROM tool_operations WHERE run_id=?').get(runId);
  assert.equal(operation().resource_role, 'foreground'); assert.ok(operation().resource_pid); assert.equal(operation().lifecycle_version, 1);
  const owner = db().prepare('SELECT owner_pid,owner_started FROM runs WHERE id=?').get(runId);
  // The process genuinely stays alive while crash-like journal metadata proves
  // that review cannot use app-owner disappearance as local termination proof.
  db().prepare("UPDATE runs SET status='interrupted',owner_pid=2147483646 WHERE id=?").run(runId);
  assert.throws(() => releaseReviewedOperations(runId), /local process may still be writing/);
  db().prepare("UPDATE tool_operations SET state='outcome_unknown' WHERE run_id=?").run(runId);
  assert.throws(() => releaseReviewedOperations(runId), /local process may still be writing/);
  db().prepare("UPDATE tool_operations SET state='executing' WHERE run_id=?").run(runId);
  db().prepare("UPDATE runs SET status='running',owner_pid=?,owner_started=? WHERE id=?").run(owner.owner_pid, owner.owner_started, runId);
  child.kill('SIGKILL'); await closed;
  if (process.platform !== 'win32') {
    recoverInterruptedRuns(); assert.equal(operation().state, 'executing');
    assert.throws(() => releaseReviewedOperations(runId), /local process may still be writing/);
    process.kill(-operation().resource_pid, 'SIGKILL');
  }
  await waitFor(() => { recoverInterruptedRuns(); return operation().state === 'remote_outcome_unknown'; });
  assert.equal(operation().local_settled, 1);
  const ticks = readFileSync(join(root, 'foreground-ticks.txt'), 'utf8'); await new Promise(done => setTimeout(done, 150));
  assert.equal(readFileSync(join(root, 'foreground-ticks.txt'), 'utf8'), ticks);
  const later = start(root); await write(later, root, 'after-foreground-crash.txt');
  await assert.rejects(runToolOperation('run_command', args, later.run.id, root, async () => { throw new Error('Must not replay'); }), /unknown outcome/);
  writeFileSync(resolve('tests/.tmp/foreground-command-crash-proof.json'), JSON.stringify({ platform: process.platform, arch: process.arch, recovered: operation(), liveReleaseBlocked: true, lateWrites: false, unrelatedWriterSucceeded: true, replayBlocked: true }, null, 2));
});

test('a new unstructured unknown local operation cannot be released by an acknowledgement', async () => {
  const root = setup(), entry = start(root);
  await assert.rejects(runToolOperation('run_command', {}, entry.run.id, root, async () => { throw new Error('No adapter settlement evidence'); }), /No adapter/);
  finishRun(entry.run.id, 'failed');
  assert.throws(() => releaseReviewedOperations(entry.run.id), /no termination evidence/);
  assert.equal(operationsForRun(entry.run.id)[0].state, 'outcome_unknown');
  assert.equal(db().prepare('SELECT count(*) n FROM workspace_write_owners WHERE run_id=?').get(entry.run.id).n, 1);
});

test('durable completion waits for a real foreground process settlement, while Stop still wins', async () => {
  const root = setup(), entry = start(root), controller = new AbortController();
  const program = join(root, 'completion-writer.cjs');
  writeFileSync(program, "require('node:fs').writeFileSync('completion-writer-started.txt','yes');setInterval(()=>{},50)");
  const running = runToolOperation('run_command', { command: 'contained completion fixture' }, entry.run.id, root, async () => ({
    result: await startWorkspaceCommand('contained completion fixture', 15000, root, controller.signal, { program: { executable: node, args: [program] } }),
  }));
  try {
    await waitFor(() => existsSync(join(root, 'completion-writer-started.txt')));
    assert.equal(finalRunOutcome(db(), entry.run.id, 'completed').status, 'needs_review');
    assert.equal(globalThis.relayRunResources.get(entry.run.id).resources.size, 0);
    controller.abort(); const { result } = await running;
    assert.equal(result.terminationError, ''); assert.equal(operationsForRun(entry.run.id)[0].local_settled, 1);
    finishRun(entry.run.id, 'completed'); assert.equal(getRun(entry.run.id).status, 'completed');
    const stopped = start(root);
    await assert.rejects(runToolOperation('run_command', {}, stopped.run.id, root, async () => { throw new Error('Unconfirmed adapter'); }), /Unconfirmed/);
    requestRunCancellation(db(), stopped.run.id); finishRun(stopped.run.id, 'completed');
    assert.equal(getRun(stopped.run.id).status, 'stopped', 'Durable Stop takes precedence over unsettled completion');
  } finally { controller.abort(); await running; }
});

test('terminal settlement gate tolerates absent and legacy operation tables without clearing uncertainty', () => {
  const handle = new DatabaseSync(':memory:');
  try {
    handle.exec("CREATE TABLE runs(id TEXT,status TEXT,cancel_requested INTEGER,cancel_reason TEXT); INSERT INTO runs VALUES('run','running',NULL,'');");
    assert.equal(finalRunOutcome(handle, 'run', 'completed').status, 'completed');
    handle.exec("CREATE TABLE tool_operations(run_id TEXT,state TEXT); INSERT INTO tool_operations VALUES('run','outcome_unknown');");
    assert.equal(finalRunOutcome(handle, 'run', 'completed').status, 'needs_review');
    handle.exec("UPDATE tool_operations SET state='remote_outcome_unknown';");
    assert.equal(finalRunOutcome(handle, 'run', 'completed').status, 'completed', 'Remote uncertainty alone is not a local completion block');
    handle.exec("ALTER TABLE tool_operations ADD COLUMN local_settled INTEGER NOT NULL DEFAULT 0; UPDATE tool_operations SET state='outcome_unknown',local_settled=1;");
    assert.equal(finalRunOutcome(handle, 'run', 'completed').status, 'completed');
  } finally { handle.close(); }
});

test('aborted direct image saving and durable late file writes create no output', async () => {
  const root = setup(), entry = start(root), controller = new AbortController(); controller.abort();
  await assert.rejects(savePictures([{ type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' }], root, controller.signal), /abort/i);
  await assert.rejects(runToolOperation('write_file', {}, entry.run.id, root, async () => {
    requestRunCancellation(db(), entry.run.id); await Promise.resolve();
    return { result: writeWorkspaceFile('late.txt', 'must not happen', root) };
  }), /Stopped/);
  assert.equal(existsSync(join(root, 'late.txt')), false); assert.equal(existsSync(join(root, 'images')), false);
  assert.equal(operationsForRun(entry.run.id)[0].state, 'failed');
});

test('background server quiesces with actual process proof before another chat writes, and Stop cancels it during an idle model wait', async () => {
  const root = setup(), parent = start(root), worker = start(root);
  const fixture = join(root, 'server.cjs'); writeFileSync(fixture, `const fs=require('node:fs');const s=require('node:http').createServer((q,r)=>r.end('running'));s.listen(0,'127.0.0.1',()=>{fs.writeFileSync('address.txt',String(s.address().port));console.log('Listening '+s.address().port)});setInterval(()=>fs.appendFileSync('ticks.txt','x'),50);`);
  const quote = value => process.platform === 'win32' ? `'${value.replaceAll("'", "''")}'` : `'${value.replaceAll("'", `'"'"'`)}'`;
  const command = `${process.platform === 'win32' ? '& ' : ''}${quote(node)} ${quote(fixture)}`;
  const startServer = () => runToolOperation('run_command', { command, background: true }, parent.run.id, root, () => startBackgroundCommand(command, root, parent.run.id, parent.controller.signal), { signal: parent.controller.signal });
  await startServer(); await waitFor(() => existsSync(join(root, 'address.txt')));
  let port = Number(readFileSync(join(root, 'address.txt'), 'utf8')); assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), 'running');
  await write(parent, root, 'managed-process-neighbor.txt');
  await write(parent, root, 'next-completed-boundary.txt');
  assert.equal(readFileSync(join(root, 'next-completed-boundary.txt'), 'utf8'), 'safe', 'Managed executing process and completed same-run operations remain usable');
  assert.equal(releaseWorkspaceWriter(parent.run.id), false, 'Live process still excludes a writer');
  await assert.rejects(write(worker, root, 'while-running.txt'), /Workspace busy/);
  assert.deepEqual(await quiesceRunResources(parent.run.id), { settled: true, pending: [] });
  await assert.rejects(fetch(`http://127.0.0.1:${port}`));
  assert.equal(operationsForRun(parent.run.id)[0].local_settled, 1);
  await write(worker, root, 'after-handoff.txt');
  await startServer(); port = Number(readFileSync(join(root, 'address.txt'), 'utf8'));
  parent.controller.abort(new DOMException('Stopped by user', 'AbortError'));
  await waitFor(() => operationsForRun(parent.run.id).every(op => op.state !== 'executing'));
  await assert.rejects(fetch(`http://127.0.0.1:${port}`));
  const ticks = readFileSync(join(root, 'ticks.txt'), 'utf8'); await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(readFileSync(join(root, 'ticks.txt'), 'utf8'), ticks, 'No late child writes after termination proof');
});

test('missing resource settlement is not converted into release by a timeout', async () => {
  const root = setup(), entry = start(root); let cancelled = false;
  registerRunResource(entry.run.id, { id: 'unknown-owner', kind: 'fixture', cancel: () => { cancelled = true; }, settled: new Promise(() => {}) });
  assert.deepEqual(await quiesceRunResources(entry.run.id, undefined, 10), { settled: false, pending: ['fixture:unknown-owner'] }); assert.equal(cancelled, true);
});

test('explicit review cannot release a real surviving local writer when its journal owner is gone', { timeout: 30000 }, async () => {
  const root = setup(), entry = start(root), fixture = join(root, 'writer.cjs');
  writeFileSync(fixture, "console.log('Ready');setInterval(()=>require('node:fs').appendFileSync('live-writes.txt','x'),30)");
  const quote = value => `'${value.replaceAll("'", process.platform === 'win32' ? "''" : `'"'"'`)}'`;
  const command = `${process.platform === 'win32' ? '& ' : ''}${quote(node)} ${quote(fixture)}`;
  await runToolOperation('run_command', { command, background: true }, entry.run.id, root, () => startBackgroundCommand(command, root, entry.run.id, entry.controller.signal));
  await waitFor(() => existsSync(join(root, 'live-writes.txt')));
  // Recreate crash metadata only: the local writer is a real process and remains
  // live throughout both release attempts, independent of the app owner row.
  finishRun(entry.run.id, 'interrupted'); db().prepare('UPDATE runs SET owner_pid=2147483646 WHERE id=?').run(entry.run.id);
  for (const state of ['executing', 'outcome_unknown']) {
    db().prepare('UPDATE tool_operations SET state=? WHERE run_id=?').run(state, entry.run.id);
    assert.throws(() => releaseReviewedOperations(entry.run.id), /local process may still be writing/);
    assert.equal(operationsForRun(entry.run.id)[0].state, state);
    assert.equal(db().prepare('SELECT count(*) n FROM workspace_write_owners WHERE run_id=?').get(entry.run.id).n, 1);
  }
  db().prepare("UPDATE tool_operations SET state='executing' WHERE run_id=?").run(entry.run.id);
  assert.deepEqual(await quiesceRunResources(entry.run.id), { settled: true, pending: [] });
  assert.equal(releaseReviewedOperations(entry.run.id), 0, 'Confirmed cleanup already settled the operation');
});

test('durable browser receipt blocks replay after SQLite reopen; explicit review releases replay and preserves uncertain evidence', async () => {
  const root = setup(), entry = start(root), intent = { action: 'click', target: 'Submit', url: 'http://127.0.0.1/test' };
  recordExternalOperation(entry.run.id, root, 'browser', intent, 'POST http://127.0.0.1/send was sent; final outcome unknown.');
  finishRun(entry.run.id, 'stopped'); closeDb();
  assert.throws(() => assertExternalOperationReplayAllowed(root, 'browser', intent), /previously sent/);
  assert.equal(operationsForRun(entry.run.id)[0].state, 'remote_outcome_unknown');
  assert.equal(releaseReviewedOperations(entry.run.id), 1);
  assert.doesNotThrow(() => assertExternalOperationReplayAllowed(root, 'browser', intent));
  assert.match(operationsForRun(entry.run.id)[0].detail, /POST.*outcome unknown.*Released by the user/);
});
