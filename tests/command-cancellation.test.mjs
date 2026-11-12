import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tempWorkspace, useProvider } from './helpers.mjs';
import { addMessage, closeDb, createConversation, db, finishRun, getRun, listRuns } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { commandDigest, commandStore, getUserCommand, recordChatCommand } from '../lib/agent/userCommands.ts';
import { taskTransaction } from '../lib/storage/taskSchema.ts';
import { POST as cancel } from '../app/api/chat/cancel/route.ts';
import { GET as lookup, POST as send } from '../app/api/chat/route.ts';

const original = { ...process.env }, entries = [];
let temp;
afterEach(() => {
  for (const entry of entries.splice(0)) { finishRun(entry.run.id, 'stopped'); entry.dispose(); }
  closeDb(); temp?.cleanup(); temp = null;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  closeDb(); temp = tempWorkspace(); useProvider('http://127.0.0.1:1/v1');
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, 'cancel.db'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
    SPARK_AGENT_HOME: join(temp.path, 'agent'), AGENT_WORKSPACE: temp.path });
  return createConversation('Pending send');
}
const request = (path, body) => new Request(`http://localhost/api/chat${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('Stop before acceptance leaves a durable tombstone and every late original or retry starts zero runs', async () => {
  const chat = setup(), commandId = randomUUID(), body = { conversationId: chat.id, commandId, message: { content: 'Late message', attachments: [] } };
  const stopped = await cancel(request('/cancel', body));
  assert.equal(stopped.status, 200); assert.equal((await stopped.json()).accepted, false);
  closeDb();
  assert.equal(getUserCommand(commandId).state, 'cancelled');
  const known = await lookup(new Request(`http://localhost/api/chat?conversationId=${chat.id}&commandId=${commandId}`));
  assert.equal((await known.json()).cancelled, true);
  for (let attempt = 0; attempt < 2; attempt++) {
    const late = await send(request('', body));
    assert.equal(late.status, 409); assert.equal((await late.json()).code, 'command_cancelled');
  }
  assert.deepEqual(listRuns(chat.id), []);
  assert.equal((await cancel(request('/cancel', body))).status, 200);
});

test('Stop by command ID after acceptance cancels the actual owned run and survives a terminal completion race', async () => {
  const chat = setup(), commandId = randomUUID(); commandStore();
  const entry = beginRun(chat.id, temp.path, 'test', 'test-model'); entries.push(entry);
  taskTransaction(db(), () => {
    const message = addMessage(chat.id, 'user', 'Accepted request', { runId: entry.run.id });
    recordChatCommand(commandId, chat.id, commandDigest('fixture'), entry.run.id, message.id);
  });
  const response = await cancel(request('/cancel', { conversationId: chat.id, commandId }));
  assert.equal(response.status, 200); assert.equal((await response.json()).runId, entry.run.id);
  assert.equal(entry.controller.signal.aborted, true); assert.ok(getRun(entry.run.id).cancel_requested);
  finishRun(entry.run.id, 'completed');
  assert.equal(getRun(entry.run.id).status, 'stopped');
});

test('cancellation cannot target another conversation through an existing command ID', async () => {
  const first = setup(), second = createConversation('Keep this chat'), commandId = randomUUID();
  assert.equal((await cancel(request('/cancel', { conversationId: first.id, commandId }))).status, 200);
  const denied = await cancel(request('/cancel', { conversationId: second.id, commandId }));
  assert.equal(denied.status, 409); assert.equal(getUserCommand(commandId).conversation_id, first.id);
});
