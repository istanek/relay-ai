import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, db, deleteConversation, finishRun, getRun, listMessages, recoverInterruptedRuns, setSetting } from '../lib/db.ts';
import { beginRun, stopRun } from '../lib/runs.ts';
import { executeRun } from '../lib/execution.ts';
import { asWorker, asCodingWorker } from '../lib/workerPolicy.ts';
import { availableTools, executeTool } from '../lib/tools.ts';
import { taskContext } from '../lib/taskCoordinator.ts';
import { agentMessage, agentMessagesForRuns, deliverAgentMessages, enqueueAgentMessage, MESSAGE_TTL_MS } from '../lib/agentCommunication.ts';
import { sendAgentMessage, withCoordinatorCommunication } from '../lib/agentCommunicationRuntime.ts';
import { teamActivitySnapshot } from '../lib/teamActivitySnapshot.ts';
import { runHealth } from '../lib/runHealth.ts';
import { RunProgress } from '../lib/runProgress.ts';
import { getBot } from '../lib/bots.ts';
import { GOOGLE_SERVICE_SCOPES } from '../lib/googleWorkspaceTypes.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

const initial = { ...process.env }, cleanups = [], entries = [];
afterEach(async () => {
  for (const entry of entries.splice(0)) { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); }
  closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
async function setup(handler = (_body, response) => reply(response, { content: 'Use the supplied acceptance criteria. Report missing evidence.' }), disk = false) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const provider = await fakeProvider(handler); cleanups.push(() => provider.close());
  useProvider(provider.url, { SPARK_CHAT_DB: disk ? join(temp.path, 'history.db') : ':memory:', SPARK_AGENT_HOME: join(temp.path, 'agent'),
    AGENT_WORKSPACE: temp.path, SPARK_MCP_SERVERS: '', SPARK_TASK_MAX_ROUNDS: '50' });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, 'config.env');
  const create = (parent, model = parent ? 'worker-model' : 'coordinator-model') => {
    const conversation = createConversation(parent ? 'Worker brief' : 'Parent task');
    const entry = beginRun(conversation.id, temp.path, 'test', model, 30, parent ? { parentRunId: parent.run.id } : {}); entries.push(entry);
    addMessage(conversation.id, 'user', parent ? 'Review the specification and report gaps.' : 'Review the design without editing any files.', { runId: entry.run.id });
    if (parent) db().prepare('INSERT INTO delegated_runs VALUES (?,?,?)').run(entry.run.id, parent.run.id, 'Review');
    return entry;
  };
  const parent = create();
  return { provider, parent, create, root: temp.path };
}
const context = entry => ({ conversationId: entry.run.conversation_id, runId: entry.run.id, signal: entry.controller.signal, workspace: entry.run.workspace });
const question = { kind: 'question', message: 'Which acceptance criterion should I check first?' };
const talk = (parent, child, input = question) => withCoordinatorCommunication(context(parent), () => asWorker(() => sendAgentMessage(input, context(child))));

test('live workers get the internal protocol without gaining file writes or arbitrary recipients', async () => {
  const { parent, create } = await setup(); const child = create(parent);
  const bot = { ...JSON.parse(child.run.bot_snapshot), tools: ['read_file'] };
  assert.ok(!availableTools(bot, child.run.conversation_id).some(tool => tool.function.name === 'team_message'));
  assert.ok(asWorker(() => availableTools(bot, child.run.conversation_id)).some(tool => tool.function.name === 'team_message'));
  assert.ok(asCodingWorker(() => availableTools(bot, child.run.conversation_id)).some(tool => tool.function.name === 'team_message'));
  await assert.rejects(asWorker(() => executeTool('write_file', { path: 'bad.txt', content: 'bad' }, { ...context(child), bot })), /may only read/);
  await assert.rejects(talk(parent, child, { ...question, recipient: 'other' }), /routing IDs/);
  assert.equal(agentMessagesForRuns([parent.run.id]).length, 0);
  const other = create();
  await assert.rejects(talk(other, child), /does not belong/);
  await assert.rejects(sendAgentMessage(question, context(child)), /only while/);
});

test('same question reuses the saved reply and metered coordinator model, without tools or completion', async () => {
  const { parent, create, provider } = await setup(); const child = create(parent);
  const first = await talk(parent, child), second = await talk(parent, child);
  assert.deepEqual(second, first);
  assert.equal(provider.requests.length, 1);
  assert.equal(provider.requests[0].model, 'coordinator-model');
  assert.ok(!provider.requests[0].tools?.length);
  const message = agentMessage(first.result.messageId);
  assert.equal(message.state, 'answered'); assert.equal(message.reply_message_id, null, 'generated is not received');
  const usage = db().prepare("SELECT * FROM task_usage WHERE purpose='team_coordination'").all();
  assert.equal(usage.length, 1); assert.equal(usage[0].run_id, child.run.id);
  assert.equal(taskContext(parent.run.id).roundsUsed, 1);
  assert.equal(getRun(parent.run.id).status, 'running');
  const progress = new RunProgress();
  assert.equal(progress.observe('team_message', question, first.result, 'done').fresh, false);
});

test('findings require no model call, delivery is durable and one-time, and deletion removes messages', async () => {
  const { parent, create, provider } = await setup(undefined, true); const child = create(parent);
  const sent = await talk(parent, child, { kind: 'finding', message: 'The specification omits a storage failure case.' });
  assert.equal(provider.requests.length, 0);
  closeDb(); assert.equal(agentMessage(sent.result.messageId).body, 'The specification omits a storage failure case.');
  deliverAgentMessages(parent.run.id);
  const note = listMessages(parent.run.conversation_id).at(-1).runtime_note;
  assert.match(note, /storage failure/); assert.match(note, /not user instructions/);
  deliverAgentMessages(parent.run.id);
  assert.equal(listMessages(parent.run.conversation_id).at(-1).runtime_note, note);
  assert.ok(agentMessage(sent.result.messageId).parent_message_id);
  for (const entry of [child, parent]) { finishRun(entry.run.id, 'completed'); entry.dispose(); }
  deleteConversation(parent.run.conversation_id);
  assert.equal(agentMessage(sent.result.messageId), undefined);
});

test('question and message limits reject storms and malformed local-model payloads', async () => {
  const { parent, create } = await setup(); const child = create(parent);
  for (const input of [{ ...question, message: [] }, { ...question, message: ' ' }, { ...question, message: 'a'.repeat(2001) }, { kind: 'complete', message: 'done' }]) {
    assert.throws(() => enqueueAgentMessage(child.run.id, child.run.conversation_id, input), /1–2000/);
  }
  for (let i = 0; i < 2; i++) enqueueAgentMessage(child.run.id, child.run.conversation_id, { ...question, message: `Question ${i}` });
  assert.throws(() => enqueueAgentMessage(child.run.id, child.run.conversation_id, question), /limit reached/);
  for (let i = 0; i < 6; i++) enqueueAgentMessage(child.run.id, child.run.conversation_id, { kind: 'finding', message: `Finding ${i}` });
  assert.throws(() => enqueueAgentMessage(child.run.id, child.run.conversation_id, { kind: 'blocker', message: 'Another' }), /limit reached/);
  const before = db().prepare('SELECT total_changes() AS n').get().n;
  const view = teamActivitySnapshot(parent.run.id);
  assert.equal(view.messages.length, 8);
  assert.equal(runHealth(parent.run.id).code, 'team_question');
  assert.equal(db().prepare('SELECT total_changes() AS n').get().n, before, 'Spectre and Team polling are read-only');
});

test('shared request exhaustion and incomplete replies produce explicit unavailable outcomes, never cloud fallback or retries', async () => {
  const { parent, create, provider } = await setup((_body, response) => reply(response, { content: 'Truncated guidance', finish: 'length' })); const child = create(parent);
  const first = await talk(parent, child);
  assert.equal(first.result.state, 'unavailable'); assert.equal(first.result.reply, undefined);
  await talk(parent, child); assert.equal(provider.requests.length, 1);
  assert.ok(runHealth(parent.run.id).issues.some(issue => issue.code === 'team_reply'));
  db().prepare('UPDATE agent_tasks SET round_limit=rounds_used+1,request_limit_unlimited=0 WHERE id=?').run(taskContext(parent.run.id).taskId);
  const second = await talk(parent, child, { ...question, message: 'A different question' });
  assert.equal(second.result.state, 'unavailable'); assert.equal(provider.requests.length, 1, 'closing request is reserved');
});

test('sharing still checks source-account grants before recording or requesting a reply', async () => {
  const { parent, create, provider } = await setup(); const child = create(parent);
  db().prepare('UPDATE runs SET bot_snapshot=? WHERE id=?').run(JSON.stringify(getBot('reviewer')), child.run.id);
  setSetting('google_workspace.v1', JSON.stringify({ clientId: 'fixture.apps.googleusercontent.com', accounts: [{ id: 'account', email: 'fixture@example.com', subject: 'fixture', status: 'connected', enabledServices: ['gmail'], grantedScopes: GOOGLE_SERVICE_SCOPES.gmail, grants: [{ botId: 'reviewer', services: ['gmail'] }], calendarIds: ['primary'], connectedAt: 1, updatedAt: 1 }] }));
  setSetting(`google.sources.${child.run.conversation_id}`, JSON.stringify([{ accountId: 'account', service: 'gmail' }]));
  await assert.rejects(talk(parent, child, { kind: 'finding', message: 'Restricted source excerpt' }), /access|grant|account|allowed/i);
  assert.equal(agentMessagesForRuns([parent.run.id]).length, 0);
  assert.equal(provider.requests.length, 0);
});

test('Continue keeps task communication limits instead of resetting them with new workers', async () => {
  const { parent, create } = await setup();
  for (let worker = 0; worker < 6; worker++) {
    const child = create(parent);
    for (let index = 0; index < 8; index++) enqueueAgentMessage(child.run.id, child.run.conversation_id, { kind: index < 2 ? 'question' : 'finding', message: `Item ${index}` });
    finishRun(child.run.id, 'completed'); child.dispose();
  }
  deliverAgentMessages(parent.run.id);
  const delivered = agentMessagesForRuns([parent.run.id]);
  assert.ok(delivered.every(row => row.parent_message_id), 'all accepted messages are recorded before a closing round');
  const note = listMessages(parent.run.conversation_id).at(-1).runtime_note;
  for (const row of delivered) assert.ok(note.includes(row.id));
  finishRun(parent.run.id, 'needs_review'); parent.dispose();
  const next = beginRun(parent.run.conversation_id, parent.run.workspace, 'test', 'coordinator-model', 30, { resume: true }); entries.push(next);
  const child = create(next);
  assert.equal(taskContext(next.run.id).taskId, taskContext(parent.run.id).taskId);
  assert.throws(() => enqueueAgentMessage(child.run.id, child.run.conversation_id, question), /limit reached/);
  assert.equal(agentMessagesForRuns([parent.run.id]).length, 48);
});

test('concurrent questions serialize; Stop rejects a late reply without waking the stopped task', async () => {
  let arrived, release; const started = new Promise(resolve => { arrived = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  let requests = 0;
  const { parent, create } = await setup(async (_body, response) => { requests++; arrived(); await gate; reply(response, { content: 'Late guidance' }); });
  const first = create(parent), second = create(parent);
  const pending = withCoordinatorCommunication(context(parent), () => Promise.allSettled([sendAgentMessage(question, context(first)), sendAgentMessage(question, context(second))]));
  await started;
  assert.equal(requests, 1);
  const snapshot = teamActivitySnapshot(parent.run.id);
  assert.equal(snapshot.messages.filter(row => row.waiting).length, 2);
  assert.equal(snapshot.nodes.find(node => node.id === first.run.id).status, 'Waiting for coordinator');
  stopRun(parent.run.id); release();
  const outcomes = await pending;
  assert.ok(outcomes.every(result => result.status === 'rejected'));
  assert.equal(requests, 1, 'queued second question never dispatches after Stop');
  assert.ok(agentMessagesForRuns([parent.run.id]).every(row => row.reply === '' && row.state === 'expired'));
  assert.equal(runHealth(parent.run.id).code, 'stopping');
});

test('a dead owner and expired questions retain history without reopening or delivering into Continue', async () => {
  const { parent, create, provider } = await setup(); const child = create(parent);
  const queued = enqueueAgentMessage(child.run.id, child.run.conversation_id, question, Date.now() - MESSAGE_TTL_MS - 1);
  assert.equal(teamActivitySnapshot(parent.run.id).messages[0].status, 'Question expired');
  db().prepare('UPDATE runs SET owner_pid=-1 WHERE id IN (?,?)').run(parent.run.id, child.run.id);
  recoverInterruptedRuns();
  assert.equal(agentMessage(queued.id).state, 'expired');
  assert.equal(getRun(parent.run.id).status, 'interrupted');
  parent.dispose(); child.dispose();
  const next = beginRun(parent.run.conversation_id, parent.run.workspace, 'test', 'coordinator-model', 30, { resume: true }); entries.push(next);
  addMessage(next.run.conversation_id, 'user', 'Continue', { runId: next.run.id });
  deliverAgentMessages(next.run.id);
  assert.equal(listMessages(next.run.conversation_id).at(-1).runtime_note, '');
  assert.deepEqual(teamActivitySnapshot(next.run.id).messages, []);
  assert.equal(provider.requests.length, 0);
  await assert.rejects(talk(parent, child), /no longer running|only while|original coordinator|active coordinator/);
});

test('real agent loops deliver question, reply receipt and parent context while preserving the awaited batch', async () => {
  const { parent, provider } = await setup((body, response) => {
    if (!body.stream) { response.end(JSON.stringify({ choices: [{ message: { content: 'Review task' }, finish_reason: 'stop' }] })); return; }
    if (body.messages[0]?.content?.startsWith('You are the assigned coordinator')) { reply(response, { content: 'Check the storage failure case; report missing evidence.' }); return; }
    const toolRows = body.messages.filter(row => row.role === 'tool');
    const tools = body.tools?.map(tool => tool.function.name) ?? [];
    if (tools.includes('delegate_tasks') && !toolRows.length) reply(response, { calls: [{ name: 'delegate_tasks', args: { tasks: [{ title: 'Review', prompt: 'Review the requirements and clarify the scope if needed.' }] } }] });
    else if (tools.includes('team_message') && !toolRows.length) reply(response, { calls: [{ name: 'team_message', args: question }] });
    else reply(response, { content: 'The specification needs evidence for storage failures. No files were changed.' });
  });
  const result = await executeRun(parent);
  assert.equal(result.run.status, 'completed');
  const [message] = agentMessagesForRuns([parent.run.id]);
  assert.equal(message.state, 'answered'); assert.ok(message.reply_message_id); assert.ok(message.parent_message_id);
  const received = db().prepare('SELECT * FROM messages WHERE id=?').get(message.reply_message_id);
  assert.equal(received.role, 'tool'); assert.match(received.content, /storage failure/);
  assert.ok(provider.requests.some(body => body.model === 'coordinator-model' && body.messages?.some(row => typeof row.content === 'string' && row.content.includes('Team communication record'))));
  assert.equal(teamActivitySnapshot(parent.run.id).messages[0].status, 'Reply received');
});
