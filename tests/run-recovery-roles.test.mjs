import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { addAttachment, addMessage, closeDb, createConversation, db, finishRun, getAgentState, getRun, insertRun, listMessages, saveContract, setSetting } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { runChat } from '../lib/agent/llm.ts';
import { recoveryInstruction, recoveryPacket } from '../lib/agent/runRecovery.ts';
import { PROGRESS_CORRECTION } from '../lib/agent/runProgress.ts';
import { bindRunToTask, recordTaskContract, taskContext } from '../lib/team/taskCoordinator.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { readContract } from '../lib/harness/contract.ts';
import { asCodingWorker, asWorker } from '../lib/team/workerPolicy.ts';
import { getBot } from '../lib/team/bots.ts';
import { codingChildren, pinCodingConfig, prepareCodingConfig, saveCodingOrchestrationConfig } from '../lib/team/codingOrchestrationState.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

const cleanup = [], initial = { ...process.env };
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const hash = text => createHash('sha256').update(text).digest('hex');
const entryFor = (conversation, root, options = {}) => {
  const entry = beginRun(conversation.id, root, 'test', 'main-model', undefined, options);
  cleanup.push(() => { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); });
  return entry;
};
function fixture() {
  const tmp = tempWorkspace(); cleanup.push(() => { closeDb(); tmp.cleanup(); });
  useProvider('http://127.0.0.1:1/v1', { SPARK_CHAT_DB: join(tmp.path, 'profile.sqlite'), LLM_MAX_ROUNDS: '24', LLM_CONTEXT_TOKENS: '65536', SPARK_TASK_MAX_ROUNDS: '80' });
  process.env.SPARK_AGENT_HOME = join(tmp.path, 'agent');
  process.env.SPARK_CHAT_CONFIG_FILE = join(tmp.path, 'config.env');
  process.env.SPARK_MCP_SERVERS = '';
  const conversation = createConversation('Continue repair'), first = entryFor(conversation, tmp.path);
  const original = addMessage(conversation.id, 'user', 'Repair only page.txt. Preserve every other file.', { runId: first.run.id });
  writeFileSync(join(tmp.path, 'page.txt'), 'broken sample data');
  const contract = { runId: first.run.id, objective: 'Repair page.txt', scope: ['page.txt'], constraints: [], decisions: [], risks: [],
    acceptance: ['Repaired sample data'], checks: [{ kind: 'file_contains', target: 'page.txt', expected: 'repaired sample data', description: 'Original data check' }],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }] };
  recordTaskContract(first.run.id, contract);
  return { root: tmp.path, conversation, first, original, contract };
}
const finish = entry => { finishRun(entry.run.id, 'needs_review', 'Unfinished original check'); entry.dispose(); };
const resume = f => {
  finish(f.first);
  const current = entryFor(f.conversation, f.root, { resume: true });
  addMessage(f.conversation.id, 'user', 'Continue', { runId: current.run.id });
  return current;
};
const recallAll = async (query, context) => {
  let text = '', pages = 1;
  for (let page = 1; page <= pages; page++) {
    const result = await executeTool('history_recall', { query, page }, context);
    pages = result.result.pages; text += result.result.text;
  }
  return text;
};

test('durable Continue packet stays bounded, follows explicit ancestry and recalls exact large original criteria after SQLite reopen', async () => {
  const f = fixture();
  const longOriginal = 'Exact original request including Unicode: žluťoučký 🦉\n' + 'Preserve this requirement exactly. '.repeat(400);
  db().prepare('UPDATE messages SET content=? WHERE id=?').run(longOriginal, f.original.id);
  const contract = { ...f.contract, constraints: ['EXACT_LONG_CONSTRAINT_' + 'retain-original-'.repeat(800)] };
  recordTaskContract(f.first.run.id, contract);
  addMessage(f.conversation.id, 'assistant', '', { runId: f.first.run.id, toolCalls: JSON.stringify([{ id: 'check-original', type: 'function', function: { name: 'verify_task', arguments: '{}' } }]) });
  const failed = addMessage(f.conversation.id, 'tool', JSON.stringify({ passed: false, results: [{ passed: false, check: contract.checks[0], detail: 'Missing requested data', evidence: { stdout: 'Huge canonical failure '.repeat(4000) } }] }),
    { runId: f.first.run.id, name: 'verify_task', toolCallId: 'check-original', state: 'error' });
  const current = resume(f), canonical = JSON.stringify(listMessages(f.conversation.id));
  // A newer same-chat task is not the selected Continue predecessor.
  insertRun({ id: 'later-unrelated', conversation_id: f.conversation.id, status: 'completed', workspace: f.root, endpoint: 'test', model: 'test', started: Date.now() + 100 });
  addMessage(f.conversation.id, 'user', 'UNRELATED_LATER_REQUEST', { runId: 'later-unrelated' });
  saveContract(f.conversation.id, { ...f.contract, runId: 'later-unrelated', acceptance: ['WRONG_MUTABLE_PROJECTION'] });
  const packet = recoveryPacket(f.conversation.id, current.run.id), before = JSON.stringify(packet);
  assert.equal(packet.source.previousRunId, f.first.run.id);
  assert.equal(packet.source.originalRequestMessageId, f.original.id);
  assert.deepEqual(packet.originalRequest, { text: null, complete: false, hasAttachments: false });
  assert.match(recoveryInstruction(f.conversation.id, current.run.id), /Before modifying files or claiming completion, retrieve the entire original request/);
  assert.equal(packet.previous.latestVerification.recordedPassed, false);
  assert.equal(packet.previous.latestVerification.failedChecks[0].detail, 'Missing requested data');
  assert.ok(before.length < 3200, `Recovery packet was ${before.length} characters`);
  assert.doesNotMatch(before, /Huge canonical|EXACT_LONG_CONSTRAINT|WRONG_MUTABLE|UNRELATED_LATER/);
  for (let n = 0; n < 12; n++) addMessage(f.conversation.id, 'tool', before.repeat(5), { runId: current.run.id, name: 'history_recall', state: 'done' });
  closeDb();
  assert.deepEqual(recoveryPacket(f.conversation.id, current.run.id), packet, 'Recalled packets never recursively enter the summary');
  const context = { conversationId: f.conversation.id, runId: current.run.id, workspace: f.root };
  assert.ok((await recallAll(packet.recall.originalRequest, context)).endsWith(longOriginal));
  const exact = await recallAll(packet.recall.contract, context);
  // Old-shape stored contracts are read in the current shape; the recalled record is the same contract.
  assert.deepEqual(readContract(JSON.parse(exact.split('\n')[1]).contract), readContract(contract));
  const rawFailure = await recallAll(failed.id, context);
  assert.ok(rawFailure.includes('Huge canonical failure '.repeat(4000)));
  for (const row of JSON.parse(canonical)) assert.deepEqual({ ...listMessages(f.conversation.id).find(candidate => candidate.id === row.id) }, row);
  assert.equal(recoveryPacket(f.conversation.id, 'later-unrelated'), null, 'Unbound legacy run does not guess unrelated ancestry');
  bindRunToTask('later-unrelated');
  assert.notEqual(taskContext('later-unrelated').taskId, taskContext(current.run.id).taskId);
  assert.equal(recoveryPacket(f.conversation.id, 'later-unrelated'), null, 'A different bound task cannot inherit this recovery');
  const foreign = createConversation('Foreign private chat');
  assert.equal(recoveryPacket(foreign.id, current.run.id), null);
  for (const query of [packet.recall.contract, packet.recall.previousWork]) await assert.rejects(
    executeTool('history_recall', { query }, { ...context, conversationId: foreign.id }), /does not belong/);
  const inaccessible = await executeTool('history_recall', { query: packet.recall.originalRequest }, { ...context, conversationId: foreign.id });
  assert.equal(inaccessible.result.matches, 0);
  setSetting(`google.sources.${f.conversation.id}`, JSON.stringify([{ accountId: 'missing', service: 'gmail' }]));
  assert.throws(() => recoveryPacket(f.conversation.id, current.run.id), /Google|access|account/i);
});

test('Continue recalls document attachments and does not pretend recalled images were inspected', async () => {
  const f = fixture();
  addAttachment(f.original.id, { name: 'requirements.txt', mime: 'text/plain', kind: 'document', text: 'Do not overwrite the original.', data: '' });
  addAttachment(f.original.id, { name: 'design.png', mime: 'image/png', kind: 'image', text: '', data: 'data:image/png;base64,AA==' });
  const current = resume(f), packet = recoveryPacket(f.conversation.id, current.run.id);
  assert.deepEqual(packet.originalRequest, { text: f.original.content, complete: false, hasAttachments: true });
  const instruction = recoveryInstruction(f.conversation.id, current.run.id);
  assert.match(instruction, /Images are only referenced in recalled history/);
  const recalled = await recallAll(packet.recall.originalRequest, { conversationId: f.conversation.id, runId: current.run.id, workspace: f.root });
  assert.match(recalled, /Do not overwrite the original/);
  assert.match(recalled, /\[attachment design.png\] \[image\]/);
});

test('resumed coding coordinator receives role-safe recovery and progress correction, dispatches repair and independently verifies current output', async () => {
  const f = fixture(), main = { ...getBot(), endpoint: 'test', model: 'main-model' }, worker = { ...getBot('coder'), endpoint: 'test', model: 'worker-model' };
  setSetting('bot_profiles', JSON.stringify([main, worker]));
  saveCodingOrchestrationConfig({ orchestratorBotId: 'spark', workerBotId: 'coder', maxRepairs: 1 });
  pinCodingConfig(f.first.run.id, prepareCodingConfig());
  const current = resume(f); let dispatched = false, workerRequests = 0, sourceRead = false, verified = false, corrected = false;
  const provider = await fakeProvider((body, response) => {
    if (body.model === 'worker-model') return reply(response, ++workerRequests === 1
      ? { calls: [{ name: 'write_file', args: { path: 'page.txt', content: 'repaired sample data' } }] }
      : { content: 'Assigned file repaired; parent must review the current source and checks.' });
    const block = body.messages.find(message => typeof message.content === 'string' && message.content.startsWith('[Run context from the app, not a user request]') && message.content.includes('Continue recovery packet'))?.content;
    assert.ok(block, 'Prepared production Continue request retains its recovery context');
    const guidance = block.slice(block.indexOf('Continue recovery packet'));
    assert.match(guidance, /coding coordinator: use dispatch_coding_worker/);
    assert.doesNotMatch(guidance, /use edit_file|make one small|make a bounded repair/);
    const tools = body.tools.map(tool => tool.function.name);
    assert.ok(tools.includes('dispatch_coding_worker')); assert.ok(!tools.includes('edit_file'));
    const correcting = body.messages.some(message => typeof message.content === 'string' && message.content.includes(PROGRESS_CORRECTION));
    if (!dispatched && correcting) {
      corrected = true; dispatched = true;
      return reply(response, { calls: [{ name: 'dispatch_coding_worker', args: { title: 'Repair original data', prompt: 'Repair only page.txt from broken sample data to repaired sample data. Keep the original contract fixed.' } }] });
    }
    if (!dispatched) return reply(response, { calls: [{ name: 'read_file', args: { path: 'page.txt' } }] });
    if (!sourceRead) { sourceRead = true; return reply(response, { calls: [{ name: 'read_file', args: { path: 'page.txt' } }] }); }
    if (!verified) { verified = true; return reply(response, { calls: [{ name: 'verify_task', args: {} }] }); }
    reply(response, { content: 'The original data check passes on the repaired source.' });
  });
  cleanup.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  // Pin the actual test transport before dispatch, just as the app pins its chosen connection.
  db().prepare('UPDATE coding_tasks SET config=? WHERE task_id=?').run(JSON.stringify(prepareCodingConfig()), taskContext(current.run.id).taskId);
  const result = await runChat(f.conversation.id, () => {}, { resume: true, runId: current.run.id, workspace: f.root, endpoint: 'test', model: 'main-model', bot: main });
  assert.equal(result.status, 'completed', result.reason);
  assert.ok(corrected); assert.equal(codingChildren(current.run.id).length, 1);
  assert.equal(readFileSync(join(f.root, 'page.txt'), 'utf8'), 'repaired sample data');
  assert.equal(getAgentState(f.conversation.id).verification?.passed, true);
  assert.deepEqual(getAgentState(f.conversation.id).contract, readContract(f.contract));
  const own = listMessages(f.conversation.id).filter(row => row.run_id === current.run.id && row.role === 'tool');
  assert.ok(own.some(row => row.name === 'dispatch_coding_worker' && row.state === 'done'));
  assert.ok(!own.some(row => ['edit_file', 'write_file', 'run_command'].includes(row.name)));
});

for (const role of ['implementation', 'consultation']) test(`Continue ${role} keeps actual prepared capabilities, scoped original evidence and honest completion`, async () => {
  const f = fixture(), parent = f.first;
  const childChat = createConversation(`${role} child`), first = entryFor(childChat, f.root, { parentRunId: parent.run.id });
  if (role === 'implementation') saveContract(childChat.id, f.contract);
  const request = addMessage(childChat.id, 'user', role === 'implementation' ? 'Repair page.txt only and return results.' : 'Read page.txt and report its defect. Do not modify it.', { runId: first.run.id });
  finish(first);
  const current = entryFor(childChat, f.root, { resume: true, parentRunId: parent.run.id });
  addMessage(childChat.id, 'user', 'Continue', { runId: current.run.id });
  let captured = false;
  const provider = await fakeProvider((body, response, count) => {
    const block = body.messages.find(message => typeof message.content === 'string' && message.content.includes('Continue recovery packet'))?.content;
    assert.ok(block); captured = true;
    const guidance = block.slice(block.indexOf('Continue recovery packet'));
    assert.ok(guidance.includes(request.id)); assert.ok(!guidance.includes(f.original.id), 'Never expose parent/private-chat request as worker history');
    assert.doesNotMatch(guidance, /use dispatch_coding_worker|use edit_file|make one small/);
    const tools = body.tools.map(tool => tool.function.name);
    assert.ok(!tools.includes('dispatch_coding_worker'));
    if (role === 'consultation') {
      assert.match(guidance, /read-only consultant/); assert.ok(!tools.includes('edit_file')); assert.ok(!tools.includes('verify_task'));
      return reply(response, count === 1 ? { calls: [{ name: 'read_file', args: { path: 'page.txt' } }] } : { content: 'page.txt still contains broken sample data. Parent must request a repair; no checks were run.' });
    }
    assert.match(guidance, /implementation worker/); assert.ok(tools.includes('edit_file')); assert.ok(tools.includes('verify_task'));
    reply(response, count === 1 ? { calls: [{ name: 'edit_file', args: { path: 'page.txt', old_text: 'broken', new_text: 'repaired', expected_hash: hash('broken sample data') } }] }
      : { content: 'Assigned data repaired. Parent must review before claiming whole-task completion.' });
  });
  cleanup.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const run = () => runChat(childChat.id, () => {}, { resume: true, runId: current.run.id, workspace: f.root, endpoint: 'test', model: 'main-model' });
  const result = await (role === 'implementation' ? asCodingWorker(run) : asWorker(run));
  assert.ok(captured); assert.equal(result.status, 'completed', result.reason);
  assert.equal(readFileSync(join(f.root, 'page.txt'), 'utf8'), role === 'implementation' ? 'repaired sample data' : 'broken sample data');
  assert.equal(getAgentState(f.conversation.id).verification, null, 'Worker completion does not certify the parent task');
  assert.deepEqual(getAgentState(f.conversation.id).contract, readContract(f.contract));
  const own = listMessages(childChat.id).filter(row => row.run_id === current.run.id && row.role === 'tool');
  if (role === 'consultation') assert.ok(!own.some(row => ['verify_task', 'edit_file', 'write_file'].includes(row.name)));
  else assert.ok(own.some(row => row.name === 'verify_task' && row.state === 'done'));
});
