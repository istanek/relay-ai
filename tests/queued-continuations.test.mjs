import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { closeDb, createConversation, finishRun, getRun, listRuns, listMessages } from '../lib/storage/db.ts';
import { beginRun, stopRun } from '../lib/agent/runs.ts';
import { queueMessage, claimLeftovers } from '../lib/agent/steering.ts';
import { getUserCommand } from '../lib/agent/userCommands.ts';
import { taskContext } from '../lib/team/taskCoordinator.ts';
import { drainQueuedContinuations, assertQueuedContinuation } from '../lib/agent/queuedContinuations.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';
const original = { ...process.env }, cleanups = [], entries = [];
afterEach(async () => {
  for (const entry of entries.splice(0)) { if (getRun(entry.run.id)?.status === 'running') { stopRun(entry.run.id); finishRun(entry.run.id, 'stopped'); } entry.dispose(); }
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); closeDb();
  delete globalThis.relayQueueStopped;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
});
async function setup(handler = (_body, response) => reply(response, { content: 'The queued instruction was received.' })) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close());
  useProvider(provider.url, { SPARK_CHAT_DB: join(temp.path, 'commands.db'), SPARK_AGENT_HOME: join(temp.path, 'agent'), AGENT_WORKSPACE: temp.path });
  const conversation = createConversation('Queued continuation'), entry = beginRun(conversation.id, temp.path, 'test', 'test-model'); entries.push(entry);
  const queued = queueMessage(conversation.id, entry.run.id, 'Please also explain the result.');
  return { temp, provider, conversation, entry, queued };
}
const settle = async id => { const until = Date.now() + 10000; while (getRun(id)?.status === 'running') { if (Date.now() > until) throw new Error('Continuation did not settle'); await new Promise(resolve => setTimeout(resolve, 20)); } };
test('successful queued steering survives SQLite reopen and executes once without a renderer, bound to its original task', async () => {
  const f = await setup(), taskId = taskContext(f.entry.run.id).taskId;
  finishRun(f.entry.run.id, 'completed'); f.entry.dispose(); closeDb();
  assert.deepEqual(claimLeftovers(f.conversation.id).items, [], 'An open/reloaded renderer must not steal eligible continuation as a draft.');
  await Promise.all([drainQueuedContinuations(), drainQueuedContinuations(f.conversation.id)]);
  const next = listRuns(f.conversation.id).at(-1); assert.notEqual(next.id, f.entry.run.id); await settle(next.id);
  await drainQueuedContinuations();
  assert.equal(listRuns(f.conversation.id).length, 2); assert.equal(taskContext(next.id).taskId, taskId);
  assert.equal(getUserCommand(f.queued.id).consumed_run_id, next.id);
  assert.equal(listMessages(f.conversation.id).filter(row => row.role === 'user' && row.content === f.queued.content).length, 1);
  assert.ok(f.provider.requests.some(body => body.messages?.some(message => message.content === f.queued.content)));
});
test('Stop after source completion retains steering; stale queued requests cannot attach to a newer task', async () => {
  const f = await setup(); finishRun(f.entry.run.id, 'completed'); f.entry.dispose(); stopRun(f.entry.run.id);
  assert.equal(getUserCommand(f.queued.id).state, 'retained'); await drainQueuedContinuations();
  assert.equal(listRuns(f.conversation.id).length, 1); assert.equal(f.provider.requests.length, 0);
  assert.throws(() => assertQueuedContinuation(f.conversation.id, f.entry.run.id, [f.queued.id], f.queued.content), /stopped, changed, or superseded/);
  assert.equal(claimLeftovers(f.conversation.id).items[0].content, f.queued.content);
});
test('new user task supersedes an unconsumed queue instead of receiving old steering', async () => {
  const f = await setup(); finishRun(f.entry.run.id, 'completed'); f.entry.dispose();
  const next = beginRun(f.conversation.id, f.temp.path, 'test', 'test-model'); entries.push(next);
  await drainQueuedContinuations(); assert.equal(getUserCommand(f.queued.id).state, 'retained');
  assert.equal(listRuns(f.conversation.id).length, 2); assert.equal(f.provider.requests.length, 0);
});
test('a late Stop follows a consumed steering edge and cancels the newly admitted continuation', async () => {
  const f = await setup(() => {}); finishRun(f.entry.run.id, 'completed'); f.entry.dispose();
  await drainQueuedContinuations(); const next = listRuns(f.conversation.id).at(-1);
  assert.notEqual(next.id, f.entry.run.id); assert.equal(getRun(next.id).status, 'running');
  stopRun(f.entry.run.id); assert.ok(getRun(next.id).cancel_requested); await settle(next.id);
  assert.equal(getRun(next.id).status, 'stopped'); await drainQueuedContinuations();
  assert.equal(listRuns(f.conversation.id).length, 2);
});
