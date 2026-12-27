import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, db, finishRun, getRun, saveMemory } from '../lib/storage/db.ts';
import { archiveIfLarge, withHandle } from '../lib/prompt/observations.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { readWorkspaceFile } from '../lib/tools/workspace.ts';
import { ActionNotStarted, classifyFailure, NO_ACCEPTANCE_CHECKS } from '../lib/tools/failures.ts';
import { imageGenerationFailure } from '../lib/tools/imageGenerationError.ts';
import { acquireWorkspaceWriter, operationsForRun, releaseReviewedOperations, releaseWorkspaceWriter, runToolOperation, workspaceBlockers } from '../lib/tools/toolOperations.ts';
import { GET as blockersRoute } from '../app/api/runs/[id]/workspace-blockers/route.ts';
import { fakeProvider, tempWorkspace, useProvider } from './helpers.mjs';

const initial = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  useProvider('http://127.0.0.1:1/v1', { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_DB: join(temp.path, 'fixture.db'), AGENT_WRITER_WAIT_MS: '0' });
  return temp.path;
}
function run(root, title = 'Isolated writer') {
  const conversation = createConversation(title), entry = beginRun(conversation.id, root, 'test', 'unused');
  cleanup.push(() => { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); releaseWorkspaceWriter(entry.run.id); entry.dispose(); });
  return { entry, ctx: { runId: entry.run.id, conversationId: conversation.id, workspace: root, signal: entry.controller.signal } };
}
function finish(entry, state = 'completed') { finishRun(entry.run.id, state); entry.dispose(); }

async function recordedRead(owner, path, archived = false) {
  const outcome = await executeTool('read_file', { path }, owner.ctx);
  const content = JSON.stringify(outcome.result);
  const handle = archived ? archiveIfLarge(owner.ctx.conversationId, 'read_file', content, 1).handle : undefined;
  const row = addMessage(owner.ctx.conversationId, 'tool', handle ? withHandle(content, handle) : content,
    { name: 'read_file', runId: owner.ctx.runId, state: 'done' });
  return { row, hash: outcome.result.sha256 };
}

for (const kind of ['write', 'text', 'lines']) test(`last_read resolves a real recorded version for ${kind} without changing caller arguments`, async () => {
  const root = setup(), owner = run(root);
  writeFileSync(join(root, 'file.txt'), 'original\nsecond');
  await recordedRead(owner, 'file.txt');
  // An unrelated later read must not become the version of file.txt.
  writeFileSync(join(root, 'spec.txt'), 'instructions');
  await recordedRead(owner, 'spec.txt');
  const args = { path: './file.txt', expected_hash: 'last_read', ...(kind === 'write' ? { content: 'changed\nsecond' }
    : kind === 'text' ? { old_text: 'original', new_text: 'changed' } : { start_line: 1, end_line: 1, new_text: 'changed' }) };
  const before = structuredClone(args);
  await executeTool(kind === 'write' ? 'write_file' : 'edit_file', args, owner.ctx);
  assert.equal(readFileSync(join(root, 'file.txt'), 'utf8'), 'changed\nsecond');
  assert.deepEqual(args, before);
  await recordedRead(owner, 'file.txt');
  await executeTool('write_file', { path: 'file.txt', content: 'latest', expected_hash: 'last_read' }, owner.ctx);
  assert.equal(readFileSync(join(root, 'file.txt'), 'utf8'), 'latest');
});

// Live run 2026-11-12: a worker's second edit in a row was refused eight times as "changed after reading", and for
// its HTML page it was told to write index-v2.html beside the original. The run itself had made the change.
for (const name of ['file.txt', 'index.html']) test(`last_read follows the run's own write and edits of ${name}: no read is needed between them`, async () => {
  const root = setup(), owner = run(root), file = join(root, name);
  // A file the run created: it knows what it wrote.
  await executeTool('write_file', { path: name, content: 'one\ntwo\nthree', expected_hash: '' }, owner.ctx);
  await executeTool('edit_file', { path: name, old_text: 'one', new_text: 'ONE', expected_hash: 'last_read' }, owner.ctx);
  await executeTool('edit_file', { path: name, start_line: 2, end_line: 2, new_text: 'TWO', expected_hash: 'last_read' }, owner.ctx);
  assert.equal(readFileSync(file, 'utf8'), 'ONE\nTWO\nthree');
  // A read between two edits changes nothing about that, and an older read does not win over a newer edit.
  await recordedRead(owner, name);
  await executeTool('edit_file', { path: name, old_text: 'three', new_text: 'THREE', expected_hash: 'last_read' }, owner.ctx);
  const whole = await executeTool('write_file', { path: name, content: 'rewritten', expected_hash: 'last_read' }, owner.ctx);
  assert.equal(whole.result.versionCreated, undefined);
  assert.equal(readFileSync(file, 'utf8'), 'rewritten');
  assert.deepEqual(readdirSync(root).filter(path => path.startsWith(name.split('.')[0])), [name], 'no second version beside the file');
  // Someone else's change after the run's own edit is still refused: the run has not seen it.
  writeFileSync(file, 'external edit');
  const refused = executeTool('edit_file', { path: name, old_text: 'external', new_text: 'mine', expected_hash: 'last_read' }, owner.ctx);
  if (name.endsWith('.html')) assert.equal((await refused).result.code, 'html_version_required');
  else await assert.rejects(refused, /changed since it was read/);
  assert.equal(readFileSync(file, 'utf8'), 'external edit');
  // A refused edit is not a version the run saw; reading the file is.
  await recordedRead(owner, name);
  await executeTool('edit_file', { path: name, old_text: 'external', new_text: 'seen', expected_hash: 'last_read' }, owner.ctx);
  assert.equal(readFileSync(file, 'utf8'), 'seen edit');
  assert.equal(workspaceBlockers(root).length, 0);
});

test('last_read survives archived/omitted history and SQLite reopen', async () => {
  const root = setup(), owner = run(root);
  writeFileSync(join(root, 'file.txt'), 'original');
  const { row } = await recordedRead(owner, 'file.txt', true);
  saveMemory(owner.ctx.conversationId, 'Earlier source omitted', [row.id]);
  closeDb();
  await executeTool('write_file', { path: 'file.txt', content: 'updated', expected_hash: 'last_read' }, owner.ctx);
  assert.equal(readFileSync(join(root, 'file.txt'), 'utf8'), 'updated');
});

for (const tool of ['write_file', 'edit_file']) test(`${tool} last_read refuses a stale disk version and releases the writer`, async () => {
  const root = setup(), owner = run(root);
  writeFileSync(join(root, 'file.txt'), 'original');
  await recordedRead(owner, 'file.txt');
  writeFileSync(join(root, 'file.txt'), 'external edit');
  const args = tool === 'write_file' ? { content: 'replacement' } : { old_text: 'original', new_text: 'replacement' };
  await assert.rejects(executeTool(tool, { ...args, path: 'file.txt', expected_hash: 'last_read' }, owner.ctx), /changed since it was read/);
  assert.equal(readFileSync(join(root, 'file.txt'), 'utf8'), 'external edit');
  assert.equal(workspaceBlockers(root).length, 0);
});

test('last_read never borrows another file, chat, run or workspace version', async () => {
  const root = setup(), owner = run(root);
  writeFileSync(join(root, 'file.txt'), 'original');
  await recordedRead(owner, 'file.txt');
  const args = { path: 'file.txt', content: 'replacement', expected_hash: 'last_read' };
  await assert.rejects(executeTool('write_file', { ...args, path: 'new.txt' }, owner.ctx), /No successful read_file/);
  // A file that is not there cannot be read first: the refusal says how it is made, and that works.
  await assert.rejects(executeTool('write_file', { ...args, path: 'new.txt' }, owner.ctx), /new\.txt does not exist yet\. To create it, send the call again with expected_hash ""/);
  assert.equal((await executeTool('write_file', { ...args, path: 'made.txt', expected_hash: '' }, owner.ctx)).result.path, 'made.txt');
  assert.equal(existsSync(join(root, 'new.txt')), false);
  const other = run(root);
  await assert.rejects(executeTool('write_file', args, other.ctx), /No successful read_file/);
  await assert.rejects(executeTool('write_file', args, { ...owner.ctx, conversationId: other.ctx.conversationId }), /this run/);
  finish(owner.entry);
  const next = beginRun(owner.ctx.conversationId, root, 'test', 'unused');
  cleanup.push(() => { finishRun(next.run.id, 'stopped'); releaseWorkspaceWriter(next.run.id); next.dispose(); });
  const nextCtx = { ...owner.ctx, runId: next.run.id, signal: next.controller.signal };
  await assert.rejects(executeTool('write_file', args, nextCtx), /No successful read_file/);
  const elsewhere = tempWorkspace(); cleanup.push(() => elsewhere.cleanup());
  await assert.rejects(executeTool('write_file', args, { ...nextCtx, workspace: elsewhere.path }), /working folder/);
  assert.equal(readFileSync(join(root, 'file.txt'), 'utf8'), 'original');
  assert.equal(existsSync(join(elsewhere.path, 'file.txt')), false);
  await executeTool('write_file', { ...args, path: 'new.txt', expected_hash: '' }, nextCtx);
  assert.equal(readFileSync(join(root, 'new.txt'), 'utf8'), 'replacement');
});

test('last_read preserves HTML conflict versioning and does not repair an explicit wrong hash', async () => {
  const root = setup(), owner = run(root);
  writeFileSync(join(root, 'index.html'), '<p>original</p>');
  await recordedRead(owner, 'index.html');
  writeFileSync(join(root, 'index.html'), '<p>external</p>');
  const outcome = await executeTool('write_file', { path: 'index.html', content: '<p>replacement</p>', expected_hash: 'last_read' }, owner.ctx);
  assert.equal(outcome.result.versionCreated, true);
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), '<p>external</p>');
  assert.equal(readFileSync(join(root, outcome.result.path), 'utf8'), '<p>replacement</p>');
  writeFileSync(join(root, 'file.txt'), 'original');
  await recordedRead(owner, 'file.txt');
  await assert.rejects(executeTool('write_file', { path: 'file.txt', content: 'replacement', expected_hash: '0'.repeat(64) }, owner.ctx), /changed since it was read/);
  await assert.rejects(executeTool('write_file', { path: 'file.txt', content: 'replacement', expected_hash: '' }, owner.ctx), error => {
    const advice = classifyFailure(error.message);
    assert.equal(advice.class, 'environment_changed');
    assert.match(advice.recovery, /Read the current file.*last_read/);
    return true;
  });
  assert.equal(readFileSync(join(root, 'file.txt'), 'utf8'), 'original');
});

for (const tool of ['write_file', 'edit_file']) test(`${tool} rejects a malformed hash without inventing an HTML conflict or retaining a writer`, async () => {
  const root = setup(), owner = run(root), initial = '<p>Original</p>';
  writeFileSync(join(root, 'index.html'), initial);
  const expected = readWorkspaceFile('index.html', root).sha256;
  const before = readdirSync(root).filter(path => path.endsWith('.html'));
  const args = tool === 'write_file' ? { content: '<p>Changed</p>' } : { old_text: 'Original', new_text: 'Changed' };
  await assert.rejects(executeTool(tool, { ...args, path: 'index.html', expected_hash: expected.slice(0, -1) }, owner.ctx), /Invalid expected_hash.*64-character.*63 characters/);
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), initial);
  assert.deepEqual(readdirSync(root).filter(path => path.endsWith('.html')), before, 'No sibling version was created for invalid input');
  assert.equal(workspaceBlockers(root).length, 0);
  await executeTool(tool, { ...args, path: 'index.html', expected_hash: expected }, owner.ctx);
  assert.equal(readFileSync(join(root, 'index.html'), 'utf8'), '<p>Changed</p>');
});
async function legacyRefusal(root, { running = false, ambiguous = false, errorText = NO_ACCEPTANCE_CHECKS } = {}) {
  const owner = run(root, 'Earlier verification');
  await assert.rejects(executeTool('verify_task', {}, owner.ctx), error => error instanceof ActionNotStarted && error.message === NO_ACCEPTANCE_CHECKS);
  const operation = operationsForRun(owner.entry.run.id)[0];
  // Reproduce only the persisted state the old application wrote for this real
  // refusal. No remote operation, model or process execution is fabricated.
  db().prepare("UPDATE tool_operations SET state='outcome_unknown',local_settled=0,lifecycle_version=0,detail=? WHERE id=?").run('Action interrupted or failed after intent was recorded. Its outcome needs review.', operation.id);
  // Legacy versions kept the run-wide writer after this refusal. Current code
  // releases settled operations immediately, so reproduce that old owner too.
  db().prepare("INSERT OR REPLACE INTO workspace_write_owners(scope,run_id,acquired) SELECT scope,run_id,started FROM tool_operations WHERE id=?").run(operation.id);
  addMessage(owner.ctx.conversationId, 'tool', JSON.stringify({ error: errorText, cancelled: false }), { runId: owner.entry.run.id, name: 'verify_task', state: 'error', detail: errorText });
  if (ambiguous) addMessage(owner.ctx.conversationId, 'tool', JSON.stringify({ error: 'Different verification result' }), { runId: owner.entry.run.id, name: 'verify_task', state: 'error', detail: 'Different verification result' });
  if (!running) finish(owner.entry);
  return owner;
}

test('real verification refusal without checks cannot retain an uncertain workspace lease across chats', async () => {
  const root = setup(), owner = run(root);
  await assert.rejects(executeTool('verify_task', {}, owner.ctx), error => error instanceof ActionNotStarted && error.message === NO_ACCEPTANCE_CHECKS);
  assert.equal(operationsForRun(owner.entry.run.id)[0].state, 'failed');
  finish(owner.entry);
  const next = run(root);
  await executeTool('write_file', { path: 'recovered.txt', content: 'The second chat can write.' }, next.ctx);
  assert.equal(readFileSync(join(root, 'recovered.txt'), 'utf8'), 'The second chat can write.');
});

test('real hash-mismatch edit preserves changed bytes and never poisons another session', async () => {
  const root = setup(), owner = run(root), path = join(root, 'index.html');
  writeFileSync(path, '<p>Original</p>');
  const hash = readWorkspaceFile('index.html', root).sha256;
  writeFileSync(path, '<p>External change</p>');
  const refusal = await executeTool('edit_file', { path: 'index.html', start_line: 1, end_line: 1, new_text: '<p>Replacement</p>', expected_hash: hash }, owner.ctx);
  assert.equal(refusal.result.code, 'html_version_required');
  assert.equal(refusal.result.versionCreated, false);
  assert.equal(readFileSync(path, 'utf8'), '<p>External change</p>');
  assert.equal(operationsForRun(owner.entry.run.id)[0].state, 'completed');
  finish(owner.entry);
  const next = run(root);
  await executeTool('write_file', { path: 'other.txt', content: 'New task' }, next.ctx);
  assert.equal(readFileSync(join(root, 'other.txt'), 'utf8'), 'New task');
});

test('an image configuration refusal keeps its diagnostic and releases the terminal writer without dispatch', async () => {
  const root = setup(), provider = await fakeProvider((_body, response) => { response.writeHead(500); response.end(); });
  cleanup.push(() => provider.close());
  Object.assign(process.env, { LLM_TEST_URL: provider.url, IMAGE_GENERATOR_ENDPOINT: 'missing-image-endpoint',
    SPARK_CHAT_CONFIG_FILE: join(root, 'config.env'), SPARK_LOG_DIR: join(root, 'logs') });
  const owner = run(root);
  await assert.rejects(executeTool('generate_image', { prompt: 'A small fixture image' }, owner.ctx), error => {
    const failure = imageGenerationFailure(error);
    assert.equal(failure?.code, 'configuration'); assert.equal(failure?.stage, 'configuration');
    return true;
  });
  assert.equal(provider.requests.length, 0, 'A configuration refusal cannot contact the configured provider.');
  assert.equal(operationsForRun(owner.entry.run.id)[0].state, 'failed');
  assert.equal(operationsForRun(owner.entry.run.id)[0].dispatch_state, 'not_dispatched');
  assert.equal(operationsForRun(owner.entry.run.id)[0].local_settled, 1);
  assert.equal(existsSync(join(root, 'images')), false);
  finish(owner.entry, 'failed'); closeDb();
  const next = run(root);
  await executeTool('write_file', { path: 'after-image-refusal.txt', content: 'The next chat can work.' }, next.ctx);
  assert.equal(readFileSync(join(root, 'after-image-refusal.txt'), 'utf8'), 'The next chat can work.');
  assert.equal(operationsForRun(owner.entry.run.id)[0].state, 'failed');
});

test('a real HTTP image failure after dispatch retains remote uncertainty but releases settled local work without replay', async () => {
  const root = setup(), provider = await fakeProvider((_body, response, _count, request) => {
    assert.equal(request.method, 'POST'); assert.equal(request.url, '/v1/images/generations');
    response.writeHead(503); response.end('Fixture provider failed after receiving the request');
  });
  cleanup.push(() => provider.close());
  Object.assign(process.env, { LLM_TEST_URL: provider.url, IMAGE_GENERATOR_ENDPOINT: 'test', IMAGE_GENERATOR_PATH: '/images/generations',
    SPARK_CHAT_CONFIG_FILE: join(root, 'config.env'), SPARK_LOG_DIR: join(root, 'logs') });
  const owner = run(root);
  await assert.rejects(executeTool('generate_image', { prompt: 'A small fixture image' }, owner.ctx), error => {
    const failure = imageGenerationFailure(error);
    assert.equal(failure?.code, 'service_unavailable'); assert.equal(failure?.stage, 'dispatch');
    assert.equal(failure?.httpStatus, 503); return true;
  });
  assert.equal(provider.requests.length, 1);
  assert.equal(operationsForRun(owner.entry.run.id)[0].state, 'remote_outcome_unknown');
  finish(owner.entry, 'failed'); closeDb();
  const next = run(root);
  await executeTool('write_file', { path: 'independent.txt', content: 'Local work is settled' }, next.ctx);
  assert.equal(readFileSync(join(root, 'independent.txt'), 'utf8'), 'Local work is settled');
  await assert.rejects(executeTool('generate_image', { prompt: 'A small fixture image' }, next.ctx), /unknown outcome/);
  assert.equal(operationsForRun(owner.entry.run.id)[0].state, 'remote_outcome_unknown');
  assert.equal(provider.requests.length, 1, 'The failure must not trigger a second image request.');
});

test('reopening real SQLite repairs only the exact legacy no-checks refusal and preserves its evidence', async () => {
  const root = setup(), owner = await legacyRefusal(root);
  const before = db().prepare("SELECT content,detail FROM messages WHERE run_id=? AND role='tool'").get(owner.entry.run.id);
  closeDb();
  const next = run(root);
  assert.doesNotThrow(() => acquireWorkspaceWriter(next.entry.run.id, root));
  assert.equal(operationsForRun(owner.entry.run.id)[0].state, 'failed');
  assert.match(operationsForRun(owner.entry.run.id)[0].detail, /no check or command was started/);
  assert.deepEqual(db().prepare("SELECT content,detail FROM messages WHERE run_id=? AND role='tool'").get(owner.entry.run.id), before);
  await executeTool('write_file', { path: 'after-reopen.txt', content: 'Saved after recovery' }, next.ctx);
  assert.equal(readFileSync(join(root, 'after-reopen.txt'), 'utf8'), 'Saved after recovery');
});

for (const variant of ['running', 'ambiguous', 'different error']) test(`legacy repair does not unlock ${variant} evidence`, async () => {
  const root = setup(), owner = await legacyRefusal(root, { running: variant === 'running', ambiguous: variant === 'ambiguous', errorText: variant === 'different error' ? 'Command termination was not confirmed' : NO_ACCEPTANCE_CHECKS });
  const next = run(root);
  assert.throws(() => acquireWorkspaceWriter(next.entry.run.id, root), /Workspace busy/);
  assert.equal(operationsForRun(owner.entry.run.id)[0].state, 'outcome_unknown');
});

test('legacy prose migration cannot override a new unsettled operation record', async () => {
  const root = setup(), owner = await legacyRefusal(root);
  db().prepare('UPDATE tool_operations SET lifecycle_version=1 WHERE run_id=?').run(owner.entry.run.id);
  const next = run(root);
  assert.throws(() => acquireWorkspaceWriter(next.entry.run.id, root), /Workspace busy/);
  assert.equal(operationsForRun(owner.entry.run.id)[0].state, 'outcome_unknown');
  assert.equal(operationsForRun(owner.entry.run.id)[0].local_settled, 0);
});

test('blocked chat can inspect the holding chat without changing a real unknown outcome', async () => {
  const root = setup(), owner = run(root, 'Earlier task requiring review');
  await assert.rejects(runToolOperation('mcp_call', { tool: 'uncertain' }, owner.entry.run.id, root, async () => { throw new Error('Connection ended after dispatch'); }), /Connection ended/);
  db().prepare('UPDATE tool_operations SET lifecycle_version=0 WHERE run_id=?').run(owner.entry.run.id); // Legacy acknowledgement fixture.
  finish(owner.entry, 'failed');
  const next = run(root, 'Blocked task');
  assert.equal(operationsForRun(next.entry.run.id).length, 0);
  const response = await blockersRoute(new Request('http://localhost'), { params: Promise.resolve({ id: next.entry.run.id }) });
  assert.equal(response.status, 200);
  const { blockers } = await response.json();
  assert.equal(blockers.length, 1); assert.equal(blockers[0].conversationId, owner.ctx.conversationId);
  assert.equal(blockers[0].title, 'Earlier task requiring review'); assert.equal(blockers[0].operations[0].state, 'outcome_unknown');
  assert.throws(() => acquireWorkspaceWriter(next.entry.run.id, root), error => !error.message.includes('Earlier task requiring review'));
  assert.equal(releaseReviewedOperations(owner.entry.run.id), 1);
  assert.equal(operationsForRun(owner.entry.run.id)[0].state, 'reviewed');
  assert.deepEqual(workspaceBlockers(next.entry.run.id), []);
  assert.doesNotThrow(() => acquireWorkspaceWriter(next.entry.run.id, root));
});

test('review cannot release an active run or a still-executing operation owned by a live app', async () => {
  const root = setup(), owner = run(root);
  acquireWorkspaceWriter(owner.entry.run.id, root);
  assert.throws(() => releaseReviewedOperations(owner.entry.run.id), /Stop the running agent/);
  db().prepare("INSERT INTO tool_operations(id,run_id,scope,tool,input_hash,state,started) VALUES('live-operation',?,?, 'run_command','fixture','executing',?)").run(owner.entry.run.id, root.toLowerCase(), Date.now());
  finish(owner.entry, 'interrupted');
  assert.throws(() => releaseReviewedOperations(owner.entry.run.id), /still executing in its owning app/);
  assert.equal(operationsForRun(owner.entry.run.id)[0].state, 'executing');
});
