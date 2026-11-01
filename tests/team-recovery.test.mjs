import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { addMessage, closeDb, createConversation, db, finishRun, getRun, listMessages, recoverInterruptedRuns, saveReceipt, setSetting } from '../lib/db.ts';
import { beginRun } from '../lib/runs.ts';
import { enqueueAgentMessage, settleAgentMessage, deliverAgentMessages, agentMessage } from '../lib/agentCommunication.ts';
import { reserveTaskRound, taskContext } from '../lib/taskCoordinator.ts';
import { operationsForRun } from '../lib/toolOperations.ts';
import { teamRecoveryPacket, teamRecoveryInstruction, TEAM_RECOVERY_LABEL, TEAM_RECOVERY_MAX_CHARS } from '../lib/teamRecovery.ts';
import { runtimeNote, visibleTold } from '../lib/runContext.ts';
import { assertGoogleConversationAccess } from '../lib/googleWorkspacePolicy.ts';
import { GOOGLE_SERVICE_SCOPES } from '../lib/googleWorkspaceTypes.ts';
import { runChat } from '../lib/llm.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

const original = { ...process.env }, entries = [], cleanups = [];
afterEach(async () => {
  for (const entry of entries.splice(0).reverse()) { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); }
  closeDb(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup(disk = false, url = 'http://127.0.0.1:1/v1') {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider(url, { SPARK_CHAT_DB: disk ? join(temp.path, 'history.db') : ':memory:', AGENT_WORKSPACE: temp.path,
    SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_TASK_MAX_ROUNDS: '80', LLM_MAX_ROUNDS: '4' });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, 'config.env');
  const begin = (parent, conversationId = createConversation('Recovery fixture').id, resume = false) => {
    const entry = beginRun(conversationId, temp.path, 'test', 'test-model', 30, parent ? { parentRunId: parent.run.id } : { resume });
    entries.push(entry); addMessage(conversationId, 'user', 'Inspect the specification. Do not edit files.', { runId: entry.run.id });
    if (parent) db().prepare('INSERT INTO delegated_runs VALUES (?,?,?)').run(entry.run.id, parent.run.id, 'Review requirements');
    return entry;
  };
  return { begin, parent: begin(), root: temp.path };
}
function end(entry, status = 'completed') { finishRun(entry.run.id, status); entry.dispose(); }
const send = (worker, kind, message) => enqueueAgentMessage(worker.run.id, worker.run.conversation_id, { kind, message });

test('Continue restores prior workers and typed decisions, without interpreting a reply as received or a run as verified', () => {
  const { parent, begin } = setup(), worker = begin(parent);
  const question = send(worker, 'question', 'Does blocked count as done?');
  settleAgentMessage(question.id, 'answered', 'No; blocked contributes only to total.');
  send(worker, 'finding', 'The task includes a reload check.'); deliverAgentMessages(parent.run.id);
  saveReceipt(worker.run.id, { verification: { passed: false, checkedAt: 10, results: [{ passed: false, detail: 'Reload lost data' }] } });
  reserveTaskRound(parent.run.id); end(worker); end(parent, 'needs_review');
  const next = begin(null, parent.run.conversation_id, true), before = db().prepare('SELECT total_changes() AS n').get().n;
  const { packet } = teamRecoveryPacket(next.run.id, 'spark');
  assert.equal(packet.taskId, taskContext(parent.run.id).taskId);
  assert.equal(packet.attempts.find(row => row.runId === worker.run.id).verification.passed, false);
  assert.equal(packet.attempts.find(row => row.runId === parent.run.id).verification, null);
  const restored = packet.exchanges.find(row => row.id === question.id);
  assert.equal(restored.reply, 'No; blocked contributes only to total.');
  assert.equal(restored.pendingInCurrentAttempt, false); assert.equal(restored.replyCommittedToWorkerHistory, false);
  assert.equal(restored.recordedInCoordinatorContext, true);
  assert.equal(taskContext(next.run.id).roundsUsed, 1);
  assert.equal(db().prepare('SELECT total_changes() AS n').get().n, before, 'projection cannot mutate task/message/approval state');
});

test('process loss and database reopen retain uncertain operations and expire old questions without replay', () => {
  const { parent, begin } = setup(true), worker = begin(parent), question = send(worker, 'question', 'Which date applies?');
  operationsForRun(worker.run.id); // create the normal operation schema before recording a simulated dispatch
  db().prepare("INSERT INTO tool_operations (id,run_id,scope,tool,input_hash,state,started,detail) VALUES ('uncertain',?,'workspace','run_command','hash','outcome_unknown',1,'Lost connection after dispatch')").run(worker.run.id);
  db().prepare("INSERT INTO workspace_write_owners VALUES ('workspace',?,1)").run(worker.run.id);
  db().prepare('UPDATE runs SET owner_pid=-1 WHERE id IN (?,?)').run(parent.run.id, worker.run.id);
  recoverInterruptedRuns(); parent.dispose(); worker.dispose(); closeDb();
  const next = begin(null, parent.run.conversation_id, true);
  const before = db().prepare('SELECT total_changes() AS n').get().n, { packet } = teamRecoveryPacket(next.run.id, 'spark');
  assert.equal(packet.attempts.find(row => row.runId === worker.run.id).status, 'interrupted');
  assert.equal(packet.exchanges.find(row => row.id === question.id).pendingInCurrentAttempt, false);
  assert.equal(agentMessage(question.id).state, 'expired');
  assert.equal(packet.unsettledOperations[0].state, 'outcome_unknown');
  assert.equal(db().prepare('SELECT run_id FROM workspace_write_owners').get().run_id, worker.run.id);
  assert.equal(db().prepare('SELECT total_changes() AS n').get().n, before);
  assert.match(packet.rules, /forbid blind replay/);
});

test('different tasks in one conversation and workers cannot acquire peer recovery history', () => {
  const { parent, begin } = setup(), worker = begin(parent);
  send(worker, 'finding', 'PRIVATE_TO_OLD_TASK');
  assert.equal(teamRecoveryPacket(worker.run.id, 'mia'), null);
  end(worker); end(parent);
  const independent = begin(null, parent.run.conversation_id), other = begin(independent);
  send(other, 'finding', 'CURRENT_TASK_FACT');
  const text = teamRecoveryInstruction(independent.run.id, 'spark');
  assert.ok(text.includes('CURRENT_TASK_FACT')); assert.ok(!text.includes('PRIVATE_TO_OLD_TASK'));
  assert.equal(teamRecoveryPacket('unbound-or-missing', 'spark'), null);
});

function googleAccess(botId) {
  setSetting('google_workspace.v1', JSON.stringify({ clientId: 'fixture.apps.googleusercontent.com', accounts: [{ id: 'account',
    email: 'fixture@example.com', subject: 'fixture', status: 'connected', enabledServices: ['gmail'], grantedScopes: GOOGLE_SERVICE_SCOPES.gmail,
    grants: [{ botId, services: ['gmail'] }], calendarIds: ['primary'], connectedAt: 1, updatedAt: 1 }] }));
}
test('source ACLs are filtered before projection and inherited before copying; later revocation protects copied notes', () => {
  const { parent, begin } = setup(), worker = begin(parent);
  const finding = send(worker, 'finding', 'RESTRICTED_SOURCE');
  setSetting(`google.sources.${worker.run.conversation_id}`, JSON.stringify([{ accountId: 'account', service: 'gmail' }]));
  googleAccess('reviewer');
  assert.ok(!JSON.stringify(teamRecoveryPacket(parent.run.id, 'spark')).includes('RESTRICTED_SOURCE'));
  googleAccess('spark');
  assert.ok(teamRecoveryInstruction(parent.run.id, 'spark').includes(finding.id));
  googleAccess('reviewer');
  assert.throws(() => assertGoogleConversationAccess(parent.run.conversation_id, 'spark'), /no longer access/);
  assert.throws(() => teamRecoveryPacket(parent.run.id, 'spark'), /no longer access/);
});

test('bounded recovery prioritizes uncertain work, reports omissions and masks secrets', () => {
  const { parent, begin } = setup();
  for (let n = 0; n < 24; n++) {
    const worker = begin(parent);
    if (n < 8) send(worker, 'finding', `finding ${n} ${'long evidence '.repeat(100)}`);
    end(worker, n === 0 ? 'interrupted' : 'completed');
  }
  process.env.LLM_TEST_KEY = 'fixture-secret-never-include-9301';
  db().prepare('UPDATE runs SET error=? WHERE status=?').run(process.env.LLM_TEST_KEY, 'interrupted');
  const before = db().prepare('SELECT total_changes() AS n').get().n, result = teamRecoveryPacket(parent.run.id, 'spark');
  assert.ok(JSON.stringify(result.packet).length <= TEAM_RECOVERY_MAX_CHARS);
  assert.ok(result.packet.attempts.some(row => row.status === 'interrupted'));
  assert.ok(result.packet.omitted.attempts > 0);
  assert.ok(!JSON.stringify(result.packet).includes(process.env.LLM_TEST_KEY));
  assert.deepEqual(teamRecoveryPacket(parent.run.id, 'spark'), result, 'stable ledger yields stable prompt bytes');
  assert.equal(db().prepare('SELECT total_changes() AS n').get().n, before);
  const compact = teamRecoveryPacket(parent.run.id, 'spark', Date.now(), 2000);
  assert.ok(JSON.stringify(compact.packet).length <= 2000, 'small context gets a shorter valid projection');
  assert.ok(Object.values(compact.packet.omitted).some(count => count > 0));
});

test('compaction retells a missing team snapshot once, while stable history and prompt prefixes stay unchanged', () => {
  const { parent, begin } = setup(), worker = begin(parent);
  send(worker, 'blocker', 'Missing reload evidence'); end(worker);
  const teamRecovery = teamRecoveryInstruction(parent.run.id, 'spark');
  const base = { correction: '', handoffReference: '' }, now = { ...base, teamRecovery };
  const first = runtimeNote(base, now);
  assert.ok(first.text.includes('Missing reload evidence'));
  const statements = [{ told: base }, { row: 'compacted-team-note', told: first.facts }];
  assert.equal(runtimeNote(visibleTold(statements, new Set()), now).text, '');
  const retold = runtimeNote(visibleTold(statements, new Set(['compacted-team-note'])), now);
  assert.equal(retold.text, first.text);
  statements.push({ row: 'retained-note', told: retold.facts });
  assert.equal(runtimeNote(visibleTold(statements, new Set(['compacted-team-note'])), now).text, '');
  assert.ok(!agentMessage(db().prepare('SELECT id FROM agent_messages').get().id).reply_message_id);
});

test('the real Continue request includes prior team evidence with no extra model call', async () => {
  const provider = await fakeProvider((_body, response) => reply(response, { content: 'The earlier worker flagged missing reload evidence; verification is still needed.' }));
  cleanups.push(() => provider.close());
  const { parent, begin, root } = setup(true, provider.url), worker = begin(parent);
  send(worker, 'finding', 'TEAM_FACT_AFTER_RESTART'); end(worker); end(parent, 'needs_review'); closeDb();
  const next = begin(null, parent.run.conversation_id, true);
  await runChat(next.run.conversation_id, () => {}, { runId: next.run.id, resume: true, endpoint: 'test', model: 'test-model', workspace: root });
  assert.equal(provider.requests.length, 1);
  const messages = provider.requests[0].messages;
  assert.ok(messages.some(row => typeof row.content === 'string' && row.content.includes(TEAM_RECOVERY_LABEL) && row.content.includes('TEAM_FACT_AFTER_RESTART')));
  assert.ok(!listMessages(next.run.conversation_id).some(row => row.content.startsWith(TEAM_RECOVERY_LABEL)), 'no fabricated user message');
});

test('the live loop restores a delivered worker finding after actual context compaction', async () => {
  let fixture, round = 0;
  const provider = await fakeProvider((_body, response) => {
    round++;
    if (round === 1) {
      const worker = fixture.begin(fixture.parent);
      send(worker, 'finding', 'COMPACTION_TEAM_FACT: preserve the reload requirement.'); end(worker);
      return reply(response, { calls: [{ name: 'list_files', args: {} }] });
    }
    if (round <= 13) return reply(response, { calls: [{ name: 'read_file', args: { path: `part-${round - 2}.txt` } }] });
    reply(response, { content: 'The historical worker finding still requires a reload check. No current verification is claimed.' });
  });
  cleanups.push(() => provider.close()); fixture = setup(false, provider.url);
  Object.assign(process.env, { LLM_CONTEXT_TOKENS: '16384', LLM_MAX_ROUNDS: '20' });
  for (let n = 0; n < 12; n++) writeFileSync(join(fixture.root, `part-${n}.txt`), `Specification part ${n}.\n` + `Unique detail ${n}: preserve the original requirement.\n`.repeat(90));
  const outcome = await runChat(fixture.parent.run.conversation_id, () => {}, { runId: fixture.parent.run.id, endpoint: 'test', model: 'test-model', workspace: fixture.root });
  assert.equal(outcome.status, 'completed', outcome.reason);
  const compacted = provider.requests.filter(request => request.messages.some(row => typeof row.content === 'string' && row.content.startsWith('[Earlier conversation, compacted')));
  assert.ok(compacted.length > 0, 'fixture must actually compact the transcript');
  assert.ok(compacted.some(request => request.messages.some(row => typeof row.content === 'string' && row.content.includes(TEAM_RECOVERY_LABEL) && row.content.includes('COMPACTION_TEAM_FACT'))),
    'durable team evidence is explicitly restored, not left to a probabilistic summary');
  assert.equal(provider.requests.length, 14, 'projection adds no auxiliary model requests');
});
