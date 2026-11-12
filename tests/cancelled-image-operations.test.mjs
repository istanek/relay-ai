import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, db, finishRun, getConversation, getRun, listMessages } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { ImageGenerationError, imageGenerationFailure } from '../lib/tools/imageGenerationError.ts';
import { operationsForRun, recoverWorkspaceWriters, releaseWorkspaceWriter, runToolOperation } from '../lib/tools/toolOperations.ts';
import { withOperationEffects } from '../lib/tools/operationEffects.ts';
import { recordAgentJournal, putAgentMemory } from '../lib/memory/agentMemory.ts';
import { deletionCleanupStatus, resumeDeletionCleanup } from '../lib/storage/deletionOutbox.ts';
import { DELETE } from '../app/api/conversations/[id]/route.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const original = { ...process.env }, cleanup = [], entries = [];
const args = { prompt: 'A small blue fixture illustration' };
const cancellation = new ImageGenerationError('cancelled', 'dispatch').message;
let temp;
afterEach(async () => {
  for (const entry of entries.splice(0)) { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); }
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb(); temp?.cleanup(); temp = null;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  temp = tempWorkspace();
  useProvider('http://127.0.0.1:1/v1', { SPARK_CHAT_DB: join(temp.path, 'fixture.db'), AGENT_WORKSPACE: temp.path,
    SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
    SPARK_LOG_DIR: join(temp.path, 'logs'), AGENT_WRITER_WAIT_MS: '0' });
}
function entry(title = 'Image cancellation fixture', options = {}, conversation) {
  conversation ??= createConversation(title);
  const result = beginRun(conversation.id, temp.path, 'test', 'unused-model', undefined, options); entries.push(result);
  return result;
}
function stop(run) { finishRun(run.run.id, 'stopped'); run.dispose(); }
const context = run => ({ conversationId: run.run.conversation_id, runId: run.run.id, workspace: temp.path, signal: run.controller.signal });
const remove = id => DELETE(new Request(`http://localhost/api/conversations/${id}`, { method: 'DELETE' }), { params: Promise.resolve({ id }) });
function resultRow(run, content = cancellation) {
  return addMessage(run.run.conversation_id, 'tool', JSON.stringify({ error: content, cancelled: true, class: 'cancelled' }),
    { runId: run.run.id, name: 'generate_image', state: 'stopped', detail: content });
}
async function cancelled({ legacy = false, running = false } = {}) {
  const run = entry();
  await assert.rejects(runToolOperation('generate_image', args, run.run.id, temp.path, async () => { throw withOperationEffects(new ImageGenerationError('cancelled', 'dispatch'), { dispatch: 'dispatched_unknown', localExecutionSettled: true, localWriteStarted: false }); }), { name: 'ImageGenerationError' });
  const operation = operationsForRun(run.run.id)[0], message = resultRow(run);
  if (legacy) {
    db().prepare("UPDATE tool_operations SET state='outcome_unknown',dispatch_state='',local_settled=0,lifecycle_version=0,detail='Historical interruption' WHERE id=?").run(operation.id);
    // Reconstruct the historical whole-run lease; new admission must refuse
    // an unsettled same-run operation, even in a test recreating old data.
    db().prepare("INSERT OR REPLACE INTO workspace_write_owners(scope,run_id,acquired) SELECT scope,run_id,started FROM tool_operations WHERE id=?").run(operation.id);
  }
  if (!running) stop(run);
  return { run, operation, message };
}

test('actual HTTP image cancellation settles locally, permits another writer and ordinary deletion without retry', async () => {
  setup(); let received, requests = 0;
  const incoming = new Promise(resolve => { received = resolve; });
  // A real local HTTP receiver holds the dispatched request. It fabricates no
  // image or model reply; this checks abort/settlement, not provider generation.
  const server = createServer(request => { requests++; request.resume(); received(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  process.env.LLM_TEST_URL = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.IMAGE_GENERATOR_ENDPOINT = 'test'; process.env.IMAGE_GENERATOR_PATH = '/images/generations';
  writeFileSync(join(temp.path, 'keep.html'), '<p>Existing user artifact</p>');
  const run = entry(), kept = createConversation('Keep other chat'); addMessage(kept.id, 'user', 'Keep unrelated history.');
  const call = executeTool('generate_image', args, context(run));
  await incoming; run.controller.abort(new DOMException('Stopped by the user.', 'AbortError'));
  await assert.rejects(call, error => imageGenerationFailure(error)?.code === 'cancelled');
  resultRow(run); stop(run);
  assert.equal(operationsForRun(run.run.id)[0].state, 'remote_outcome_unknown');
  assert.equal(releaseWorkspaceWriter(run.run.id), true);
  const next = entry('Independent local task');
  await executeTool('write_file', { path: 'next.txt', content: 'New work can proceed.' }, context(next)); stop(next);
  assert.equal(readFileSync(join(temp.path, 'next.txt'), 'utf8'), 'New work can proceed.');
  assert.equal((await remove(run.run.conversation_id)).status, 200);
  assert.equal(getConversation(run.run.conversation_id), null);
  assert.equal(readFileSync(join(temp.path, 'keep.html'), 'utf8'), '<p>Existing user artifact</p>');
  assert.equal(existsSync(join(temp.path, 'images')), false);
  assert.equal(listMessages(kept.id)[0].content, 'Keep unrelated history.');
  assert.equal(requests, 1, 'Stop, release, another write and Delete must not submit another image.');
});

test('legacy exact cancellation recovers after SQLite reopen without changing its recorded error or confirming remote success', async () => {
  setup(); const { run, operation } = await cancelled({ legacy: true });
  const before = listMessages(run.run.conversation_id); closeDb();
  recoverWorkspaceWriters();
  const after = operationsForRun(run.run.id)[0];
  assert.equal(after.state, 'remote_outcome_unknown'); assert.match(after.detail, /provider may still finish or charge/i);
  assert.deepEqual(listMessages(run.run.conversation_id), before);
  assert.equal(db().prepare('SELECT 1 FROM workspace_write_owners WHERE run_id=?').get(run.run.id), undefined);
  assert.equal((await remove(run.run.conversation_id)).status, 200);
  assert.equal(db().prepare('SELECT 1 FROM tool_operations WHERE id=?').get(operation.id), undefined);
});

for (const variant of ['running', 'missing end', 'generic abort', 'ambiguous result', 'ambiguous operation', 'wrong timing', 'different conversation', 'new lifecycle record']) {
  test(`legacy recovery keeps ${variant} evidence blocked`, async () => {
    setup(); const { run, operation, message } = await cancelled({ legacy: true, running: variant === 'running' });
    if (variant === 'missing end') db().prepare('UPDATE tool_operations SET ended=NULL WHERE id=?').run(operation.id);
    if (variant === 'generic abort') db().prepare('UPDATE messages SET content=?,detail=? WHERE id=?').run(JSON.stringify({ error: 'AbortError', cancelled: true }), 'AbortError', message.id);
    if (variant === 'ambiguous result') resultRow(run);
    if (variant === 'ambiguous operation') db().prepare("INSERT INTO tool_operations(id,run_id,scope,tool,input_hash,state,started,ended,detail) SELECT 'second-operation',run_id,scope,tool,input_hash,state,started,ended,detail FROM tool_operations WHERE id=?").run(operation.id);
    if (variant === 'wrong timing') db().prepare('UPDATE messages SET created=? WHERE id=?').run(operation.started - 1, message.id);
    if (variant === 'different conversation') db().prepare('UPDATE messages SET conversation_id=? WHERE id=?').run(createConversation('Other').id, message.id);
    if (variant === 'new lifecycle record') db().prepare('UPDATE tool_operations SET lifecycle_version=1 WHERE id=?').run(operation.id);
    recoverWorkspaceWriters();
    assert.equal(operationsForRun(run.run.id)[0].state, 'outcome_unknown');
    assert.equal((await remove(run.run.conversation_id)).status, 409);
    assert.ok(getConversation(run.run.conversation_id));
  });
}

test('same-run replay stays blocked, but a later explicit user request can request the same image', async () => {
  setup(); const { run } = await cancelled({ running: true }); let dispatched = 0;
  const perform = async () => { dispatched++; return { result: { fixture: true } }; };
  await assert.rejects(runToolOperation('generate_image', args, run.run.id, temp.path, perform), /unknown outcome/);
  stop(run);
  const next = entry('Explicit retry', {}, getConversation(run.run.conversation_id));
  addMessage(next.run.conversation_id, 'user', 'Please try generating that image again.', { runId: next.run.id });
  await runToolOperation('generate_image', args, next.run.id, temp.path, perform);
  assert.equal(dispatched, 1); assert.equal(operationsForRun(run.run.id)[0].state, 'remote_outcome_unknown');
});

test('a specialist may retry for a new explicit user root, but another worker of the old root may not', async () => {
  setup(); const originalRoot = entry('Original parent');
  addMessage(originalRoot.run.conversation_id, 'user', 'Generate the requested picture.', { runId: originalRoot.run.id });
  const first = entry('Original specialist', { parentRunId: originalRoot.run.id });
  db().prepare('INSERT INTO delegated_runs VALUES (?,?,?)').run(first.run.id, originalRoot.run.id, 'First specialist');
  await assert.rejects(runToolOperation('generate_image', args, first.run.id, temp.path, async () => { throw withOperationEffects(new ImageGenerationError('cancelled', 'dispatch'),
    { dispatch: 'dispatched_unknown', localExecutionSettled: true, localWriteStarted: false }); }));
  resultRow(first); stop(first);
  const automatic = entry('Automatic replacement specialist', { parentRunId: originalRoot.run.id });
  db().prepare('INSERT INTO delegated_runs VALUES (?,?,?)').run(automatic.run.id, originalRoot.run.id, 'Automatic replacement');
  addMessage(automatic.run.conversation_id, 'user', 'Worker task copied from the parent.', { runId: automatic.run.id });
  let dispatched = 0;
  const perform = async () => { dispatched++; return { result: {} }; };
  await assert.rejects(runToolOperation('generate_image', args, automatic.run.id, temp.path, perform), /unknown outcome/);
  stop(automatic); releaseWorkspaceWriter(automatic.run.id); stop(originalRoot);
  const newRoot = entry('User explicitly requests another attempt');
  addMessage(newRoot.run.conversation_id, 'user', 'Please ask the specialist to try the image again.', { runId: newRoot.run.id });
  const authorized = entry('New specialist', { parentRunId: newRoot.run.id });
  db().prepare('INSERT INTO delegated_runs VALUES (?,?,?)').run(authorized.run.id, newRoot.run.id, 'Requested specialist');
  addMessage(authorized.run.conversation_id, 'user', 'Generate the requested picture.', { runId: authorized.run.id });
  await runToolOperation('generate_image', args, authorized.run.id, temp.path, perform);
  assert.equal(dispatched, 1);
  assert.equal(operationsForRun(first.run.id)[0].state, 'remote_outcome_unknown');
});

for (const origin of ['no user message', 'delegated', 'scheduled']) test(`${origin} does not authorize replay of a remotely uncertain image`, async () => {
  setup(); const { run } = await cancelled();
  const parent = origin === 'delegated' ? entry('Current parent') : null;
  const next = entry('Automatic attempt', parent ? { parentRunId: parent.run.id } : {});
  if (origin !== 'no user message') addMessage(next.run.conversation_id, 'user', 'Automatically supplied task text', { runId: next.run.id });
  if (origin === 'delegated') db().prepare('INSERT INTO delegated_runs VALUES (?,?,?)').run(next.run.id, parent.run.id, 'Automatic worker');
  if (origin === 'scheduled') {
    db().prepare('INSERT INTO scheduled_tasks(id,name,prompt,workspace,endpoint,model,next_run,created) VALUES(?,?,?,?,?,?,?,?)').run('fixture-task', 'Fixture', 'Automatic retry', temp.path, 'test', 'unused', Date.now(), Date.now());
    db().prepare('INSERT INTO scheduled_task_runs VALUES (?,?)').run('fixture-task', next.run.id);
  }
  let dispatched = false;
  await assert.rejects(runToolOperation('generate_image', args, next.run.id, temp.path, async () => { dispatched = true; return { result: {} }; }), /unknown outcome/);
  assert.equal(dispatched, false); assert.equal(operationsForRun(run.run.id)[0].state, 'remote_outcome_unknown');
});

test('a failed delete transaction keeps the cancelled record, owner, journal and learned notes intact', async () => {
  setup(); const { run } = await cancelled();
  addMessage(run.run.conversation_id, 'user', 'Original learning evidence.', { runId: run.run.id });
  putAgentMemory({ scope: 'global', key: 'fixture-note', value: 'Preserve this note on failed deletion.' }, temp.path, { conversationId: run.run.conversation_id, runId: run.run.id });
  recordAgentJournal(run.run.id);
  const journal = join(temp.path, 'agent', 'history', `${run.run.id}.md`), before = readFileSync(journal, 'utf8');
  // Failure after DELETE statements have run proves rollback, rather than just
  // checking a preflight refusal. The fixture's trigger affects only its DB.
  db().exec("CREATE TRIGGER refuse_fixture_delete BEFORE DELETE ON conversations BEGIN SELECT RAISE(ABORT,'fixture deletion failure'); END;");
  const request = new Request(`http://localhost/api/conversations/${run.run.conversation_id}?forget=1`, { method: 'DELETE' });
  await assert.rejects(DELETE(request, { params: Promise.resolve({ id: run.run.conversation_id }) }), /fixture deletion failure/);
  assert.ok(getRun(run.run.id)); assert.equal(operationsForRun(run.run.id)[0].state, 'remote_outcome_unknown');
  assert.equal(readFileSync(journal, 'utf8'), before);
  assert.equal(db().prepare('SELECT count(*) n FROM agent_memories WHERE source_conversation_id=?').get(run.run.conversation_id).n, 1);
  db().exec('DROP TRIGGER refuse_fixture_delete');
  const success = await DELETE(new Request(request.url, { method: 'DELETE' }), { params: Promise.resolve({ id: run.run.conversation_id }) });
  assert.equal(success.status, 200);
  const deleted = await success.json(); assert.equal(deleted.forgotten, 1); assert.equal(deleted.cleanup.pending, true);
  await resumeDeletionCleanup();
  assert.equal(deletionCleanupStatus(deleted.cleanup.id).pending, false); assert.equal(existsSync(journal), false);
  assert.equal(db().prepare('SELECT count(*) n FROM agent_memories').get().n, 0);
});
