import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import sharp from 'sharp';
import { addMessage, closeDb, createConversation, db, finishRun, getRun, listMessages, listRuns } from '../lib/storage/db.ts';
import { activeRun, beginRun, stopRun } from '../lib/agent/runs.ts';
import { claimLeftovers, queueMessage, queuedMessages, takeQueuedMessages } from '../lib/agent/steering.ts';
import { getUserCommand } from '../lib/agent/userCommands.ts';
import { POST as postChat, GET as lookupChat } from '../app/api/chat/route.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

const original = { ...process.env }, cleanups = [], entries = [];
afterEach(async () => {
  for (const entry of entries.splice(0)) { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); }
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider('http://127.0.0.1:1/v1', { SPARK_CHAT_DB: join(temp.path, 'commands.db'), SPARK_AGENT_HOME: join(temp.path, 'agent'), AGENT_WORKSPACE: temp.path });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, 'config.env');
  return temp;
}
function running(root, conversation = createConversation('Durable intent fixture')) {
  const entry = beginRun(conversation.id, root, 'test', 'fixture'); entries.push(entry);
  return { entry, conversation };
}
const request = body => new Request('http://localhost/api/chat', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost' }, body: JSON.stringify(body) });
function finish(entry) { finishRun(entry.run.id, 'stopped'); entry.dispose(); }

test('accepted steering survives abrupt death of a real native process and SQLite reopen', async () => {
  const temp = setup(), fixture = join(temp.path, 'queue-and-wait.mjs'), id = randomUUID();
  const module = path => pathToFileURL(resolve(path)).href;
  writeFileSync(fixture, `
    import {createConversation} from ${JSON.stringify(module('lib/storage/db.ts'))};
    import {beginRun} from ${JSON.stringify(module('lib/agent/runs.ts'))};
    import {queueMessage} from ${JSON.stringify(module('lib/agent/steering.ts'))};
    import {warmProcessOwner} from ${JSON.stringify(module('lib/platform/processOwner.ts'))};
    await warmProcessOwner();
    const conversation=createConversation('Crash recovery fixture');
    const entry=beginRun(conversation.id,${JSON.stringify(temp.path)},'test','unused');
    queueMessage(conversation.id,entry.run.id,'Keep this accepted instruction after restart.',${JSON.stringify(id)});
    process.stdout.write('READY '+JSON.stringify({conversationId:conversation.id,runId:entry.run.id})+'\\n');
    setInterval(()=>{},1000);
  `);
  const child = spawn(process.execPath, ['--experimental-strip-types', '--import', './tests/register.mjs', fixture], {
    cwd: process.cwd(), windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  cleanups.push(async () => { if (child.exitCode === null && child.signalCode === null) { const exited = new Promise(resolve => child.once('exit', resolve)); child.kill(); await exited; } });
  const ready = await new Promise((resolveReady, reject) => {
    let output = ''; const timer = setTimeout(() => reject(new Error('Child did not commit fixture queue')), 10000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.stdout.on('data', data => { output += data; const match = /READY (\{[^\n]+\})/.exec(output); if (match) { clearTimeout(timer); resolveReady(JSON.parse(match[1])); } });
  });
  const exited = new Promise(resolveExit => child.once('exit', resolveExit)); child.kill(); await exited;
  closeDb();
  const pending = queuedMessages(ready.conversationId);
  assert.equal(pending.length, 1); assert.equal(pending[0].id, id); assert.equal(pending[0].content, 'Keep this accepted instruction after restart.');
  assert.equal(getRun(ready.runId).status, 'interrupted');
  assert.deepEqual(takeQueuedMessages(ready.runId), [], 'Restart does not automatically execute accepted steering');
  const first = claimLeftovers(ready.conversationId), second = claimLeftovers(ready.conversationId);
  assert.equal(first.items[0].content, pending[0].content); assert.deepEqual(first, second);
  assert.equal(getUserCommand(id).state, 'retained');
});

test('queued delivery and transcript insertion roll back together if a later message cannot be persisted', () => {
  const temp = setup(), { entry, conversation } = running(temp.path);
  const first = queueMessage(conversation.id, entry.run.id, 'First accepted instruction', randomUUID());
  const second = queueMessage(conversation.id, entry.run.id, 'Second accepted instruction', randomUUID());
  db().exec("CREATE TRIGGER reject_second_message BEFORE INSERT ON messages WHEN NEW.content='Second accepted instruction' BEGIN SELECT RAISE(ABORT,'fixture transcript failure'); END;");
  assert.throws(() => takeQueuedMessages(entry.run.id), /fixture transcript failure/);
  assert.equal(listMessages(conversation.id).length, 0);
  assert.deepEqual(queuedMessages(conversation.id).map(item => item.id), [first.id, second.id]);
  assert.equal(getUserCommand(first.id).content, 'First accepted instruction');
  db().exec('DROP TRIGGER reject_second_message');
  const delivered = takeQueuedMessages(entry.run.id);
  assert.equal(delivered.length, 2); assert.ok(delivered.every(item => item.messageId));
  assert.equal(listMessages(conversation.id).length, 2); assert.deepEqual(takeQueuedMessages(entry.run.id), []);
  assert.equal(getUserCommand(first.id).state, 'consumed'); assert.equal(getUserCommand(first.id).content, '');
});

test('same command UUID is idempotent before and after consumption and a changed payload always conflicts', () => {
  const temp = setup(), { entry, conversation } = running(temp.path), id = randomUUID();
  const original = queueMessage(conversation.id, entry.run.id, 'Original instruction', id);
  assert.equal(queueMessage(conversation.id, entry.run.id, 'Original instruction', id).id, original.id);
  assert.equal(queuedMessages(conversation.id).length, 1);
  assert.throws(() => queueMessage(conversation.id, entry.run.id, 'Changed instruction', id), { code: 'command_conflict' });
  takeQueuedMessages(entry.run.id); finish(entry);
  assert.equal(queueMessage(conversation.id, entry.run.id, 'Original instruction', id).state, 'consumed');
  assert.throws(() => queueMessage(conversation.id, entry.run.id, 'Changed after consumption', id), { code: 'command_conflict' });
  assert.equal(listMessages(conversation.id).length, 1); assert.equal(queuedMessages(conversation.id).length, 0);
});

test('durable Stop prevents queued consumption and repeated claims retain the only copy across reopen', () => {
  const temp = setup(), { entry, conversation } = running(temp.path), id = randomUUID();
  queueMessage(conversation.id, entry.run.id, 'Retain until I explicitly send again.', id);
  stopRun(entry.run.id);
  assert.deepEqual(takeQueuedMessages(entry.run.id), []); assert.equal(listMessages(conversation.id).length, 0);
  finishRun(entry.run.id, 'completed'); entry.dispose(); closeDb();
  const claimed = claimLeftovers(conversation.id);
  assert.equal(claimed.cancelRequested, true); assert.equal(claimed.runStatus, 'stopped');
  assert.equal(claimed.items[0].content, 'Retain until I explicitly send again.');
  assert.deepEqual(claimLeftovers(conversation.id), claimed);
  assert.equal(getUserCommand(id).state, 'retained');
});

test('actual chat API atomically consumes retained IDs and deduplicates an ambiguous resend after completion', async () => {
  const temp = setup(), { entry, conversation } = running(temp.path), queuedId = randomUUID();
  addMessage(conversation.id, 'user', 'The earlier task.', { runId: entry.run.id });
  queueMessage(conversation.id, entry.run.id, 'Original queued draft', queuedId); stopRun(entry.run.id); finish(entry); claimLeftovers(conversation.id);
  const provider = await fakeProvider((_body, response) => reply(response, { content: 'A complete fixture answer.' })); cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const id = randomUUID(), body = { conversationId: conversation.id, commandId: id, queuedMessageIds: [queuedId], message: { content: 'My explicit edited request.' }, endpoint: 'test', model: 'fixture', keepCurrentBot: true };
  const accepted = await postChat(request(body)); assert.equal(accepted.status, 200); assert.match(accepted.headers.get('content-type'), /event-stream/); await accepted.text();
  const command = getUserCommand(id), consumed = getUserCommand(queuedId);
  assert.equal(consumed.state, 'consumed'); assert.equal(consumed.consumed_run_id, command.run_id); assert.equal(consumed.message_id, command.message_id);
  assert.equal(listMessages(conversation.id).filter(row => row.content === body.message.content).length, 1);
  assert.equal(provider.requests.length, 1);
  const duplicate = await postChat(request(body)); assert.equal(duplicate.status, 200);
  const again = await duplicate.json(); assert.equal(again.duplicate, true); assert.equal(again.runId, command.run_id);
  assert.equal(listRuns(conversation.id).length, 2); assert.equal(provider.requests.length, 1);
  const lookup = await lookupChat(new Request(`http://localhost/api/chat?conversationId=${conversation.id}&commandId=${id}`));
  assert.equal((await lookup.json()).runId, command.run_id);
  const changed = await postChat(request({ ...body, message: { content: 'A different request under the same ID' } }));
  assert.equal(changed.status, 409); assert.equal((await changed.json()).code, 'command_conflict');
});

test('invalid retained acknowledgement rolls back the newly reserved run, message and command without losing valid retained text', async () => {
  const temp = setup(), { entry, conversation } = running(temp.path), queuedId = randomUUID();
  queueMessage(conversation.id, entry.run.id, 'Still retained', queuedId); finish(entry); claimLeftovers(conversation.id);
  const beforeRuns = listRuns(conversation.id), beforeMessages = listMessages(conversation.id), id = randomUUID();
  const response = await postChat(request({ conversationId: conversation.id, commandId: id, queuedMessageIds: [queuedId, randomUUID()], message: { content: 'Explicit request' }, endpoint: 'test', model: 'fixture', keepCurrentBot: true }));
  assert.equal(response.status, 409); assert.equal((await response.json()).code, 'command_conflict');
  assert.deepEqual(listRuns(conversation.id), beforeRuns); assert.deepEqual(listMessages(conversation.id), beforeMessages);
  assert.equal(activeRun(conversation.id), undefined); assert.equal(getUserCommand(id), undefined);
  assert.equal(getUserCommand(queuedId).state, 'retained'); assert.equal(getUserCommand(queuedId).content, 'Still retained');
});

test('overlapping identical chat submissions acknowledge one command after real image normalization', async () => {
  setup(); const conversation = createConversation('Overlapping image send');
  const provider = await fakeProvider((_body, response) => reply(response, { content: 'The fixture image was received.' }));
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const png = await sharp({ create: { width: 128, height: 128, channels: 3, background: '#274d6d' } }).png().toBuffer();
  const body = { conversationId: conversation.id, commandId: randomUUID(), endpoint: 'test', model: 'fixture', keepCurrentBot: true,
    message: { content: 'Describe this fixture.', attachments: [{ id: 'fixture-image', name: 'fixture.png', kind: 'image', mime: 'image/png', data: `data:image/png;base64,${png.toString('base64')}` }] } };
  const responses = await Promise.all([postChat(request(body)), postChat(request(body))]);
  const received = await Promise.all(responses.map(async response => ({ status: response.status, type: response.headers.get('content-type'), body: await response.text() })));
  assert.deepEqual(received.map(result => result.status), [200, 200], 'An accepted identical command must never be called an unsent active_run refusal');
  const duplicate = received.find(result => result.type.includes('application/json'));
  assert.ok(duplicate); assert.equal(JSON.parse(duplicate.body).duplicate, true);
  assert.equal(JSON.parse(duplicate.body).runId, getUserCommand(body.commandId).run_id);
  assert.equal(listRuns(conversation.id).length, 1);
  assert.equal(listMessages(conversation.id).filter(row => row.role === 'user').length, 1);
});
