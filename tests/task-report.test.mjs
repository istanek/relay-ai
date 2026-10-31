import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, db, finishRun, getRun, saveReceipt, saveVerification } from '../lib/db.ts';
import { beginRun } from '../lib/runs.ts';
import { taskContext } from '../lib/taskCoordinator.ts';
import { enqueueAgentMessage, settleAgentMessage, recordAgentReplyReceipt, deliverAgentMessages } from '../lib/agentCommunication.ts';
import { taskReportForRun } from '../lib/taskReport.ts';
import { GET } from '../app/api/runs/[id]/receipt/route.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const original = { ...process.env }, entries = [], cleanup = [];
afterEach(() => {
  for (const entry of entries.splice(0).reverse()) { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); }
  closeDb(); for (const fn of cleanup.splice(0).reverse()) fn();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  useProvider('http://127.0.0.1:1/v1', { SPARK_CHAT_DB: ':memory:', AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_MCP_SERVERS: '', AGENT_AUTO_LEARN: 'false' });
  const begin = (parent, conversation = createConversation('Task report fixture'), resume = false) => {
    const entry = beginRun(conversation.id, temp.path, 'test', parent ? 'worker-model' : 'coordinator-model', 30,
      parent ? { parentRunId: parent.run.id } : { resume });
    entries.push(entry);
    addMessage(conversation.id, 'user', 'Build the launch board.', { runId: entry.run.id });
    db().prepare('UPDATE runs SET bot_snapshot=? WHERE id=?').run(JSON.stringify({ id: parent ? 'mia' : 'spark', name: parent ? 'Mia' : 'Spark',
      avatar: 'do-not-export-avatar', instructions: 'do-not-export-instructions' }), entry.run.id);
    if (parent) db().prepare('INSERT INTO delegated_runs VALUES (?,?,?)').run(entry.run.id, parent.run.id, 'Implement counter');
    return entry;
  };
  return { begin, parent: begin() };
}
const storedReceipt = (passed = false) => ({ status: passed ? 'completed' : 'needs_review', objective: 'Original objective',
  contract: { runId: 'original-contract', checks: ['original check'] }, changes: [], codingWorkers: [],
  verification: { passed, checkedAt: 100, results: [{ passed, detail: 'Recorded check' }] } });
function end(entry, status = 'completed', receipt = storedReceipt(status === 'completed')) {
  finishRun(entry.run.id, status); entry.dispose(); saveReceipt(entry.run.id, receipt);
}
const enqueue = (worker, kind, message) => enqueueAgentMessage(worker.run.id, worker.run.conversation_id, { kind, message });
const download = id => GET(new Request('http://localhost'), { params: Promise.resolve({ id }) });

test('download includes all Continue attempts and their workers without replacing historical evidence', async () => {
  const { parent, begin } = setup(), worker = begin(parent);
  const finding = enqueue(worker, 'finding', 'Only Done contributes to completed.');
  deliverAgentMessages(parent.run.id);
  end(worker); end(parent, 'needs_review');
  const originalReceipt = getRun(parent.run.id).receipt;
  const next = begin(null, { id: parent.run.conversation_id }, true), laterWorker = begin(next);
  const question = enqueue(laterWorker, 'question', 'Should blocked tasks count?');
  settleAgentMessage(question.id, 'answered', 'Count them in total, not completed.');
  const tool = addMessage(laterWorker.run.conversation_id, 'tool', JSON.stringify({ messageId: question.id, reply: 'Count them in total, not completed.' }),
    { runId: laterWorker.run.id, name: 'team_message', state: 'done' });
  recordAgentReplyReceipt(laterWorker.run.id, tool.id, { messageId: question.id, reply: 'Count them in total, not completed.' });
  end(laterWorker); end(next);
  saveVerification(parent.run.conversation_id, { passed: true, checkedAt: 999, results: [] });
  const exported = await (await download(next.run.id)).json();
  const history = exported.receipt.taskHistory;
  assert.equal(history.coverage, 'recorded_task');
  assert.deepEqual(history.attempts.map(row => row.runId), [parent, worker, next, laterWorker].map(entry => entry.run.id));
  assert.deepEqual(history.attempts.map(row => row.attempt), [1, 1, 2, 1]);
  assert.equal(history.attempts[2].previousRunId, parent.run.id);
  assert.equal(history.attempts[3].parentRunId, next.run.id);
  assert.equal(history.attempts[1].bot.name, 'Mia'); assert.equal(history.attempts[1].model, 'worker-model');
  assert.equal(history.attempts[0].verification.passed, false); assert.equal(history.attempts[0].verification.checkedAt, 100);
  assert.deepEqual(history.messages.map(row => row.id), [finding.id, question.id]);
  assert.equal(history.messages[1].replyReceived, true); assert.equal(history.messages[1].workerReplyMessageId, tool.id);
  assert.deepEqual(exported.receipt.codingWorkers, [], 'earlier workers belong to taskHistory, not this attempt');
  const earlier = await (await download(parent.run.id)).json();
  assert.deepEqual(earlier.receipt.verification, JSON.parse(originalReceipt).verification);
  assert.equal(earlier.receipt.taskHistory.attempts.length, 4, 'old receipt downloads include later explicit continuations');
  assert.equal(getRun(parent.run.id).receipt, originalReceipt, 'download does not persist a rewritten historical receipt');
  assert.doesNotMatch(JSON.stringify(history), /do-not-export/);
});

test('reports preserve full messages, delivery evidence and unanswered states without mutating the ledger', () => {
  const { parent, begin } = setup(), child = begin(parent), other = begin(parent), now = Date.now();
  const text = 'Detailed finding. '.repeat(90), finding = enqueue(child, 'finding', text);
  const answered = enqueue(child, 'question', 'Question with an unconfirmed answer');
  settleAgentMessage(answered.id, 'answered', 'Generated answer');
  const unavailable = enqueue(child, 'question', 'Question with a provider failure');
  settleAgentMessage(unavailable.id, 'unavailable', '', 'Provider unavailable');
  const expired = enqueue(other, 'question', 'Question which expired');
  settleAgentMessage(expired.id, 'expired', '', 'The participating run ended.');
  const pending = enqueue(other, 'question', 'Still waiting');
  const blocker = enqueue(other, 'blocker', 'Missing input');
  deliverAgentMessages(parent.run.id);
  const before = db().prepare('SELECT total_changes() AS n').get().n;
  const history = taskReportForRun(parent.run.id, now + 1), byId = new Map(history.messages.map(row => [row.id, row]));
  assert.equal(byId.get(finding.id).body, text.trim()); assert.ok(byId.get(finding.id).coordinatorContextMessageId);
  assert.equal(byId.get(answered.id).status, 'Reply recorded; receipt unconfirmed'); assert.equal(byId.get(answered.id).replyReceived, false);
  assert.equal(byId.get(unavailable.id).reason, 'Provider unavailable'); assert.equal(byId.get(unavailable.id).state, 'unavailable');
  assert.equal(byId.get(expired.id).status, 'Question expired'); assert.equal(byId.get(pending.id).waiting, true);
  assert.equal(byId.get(blocker.id).kind, 'blocker');
  const later = taskReportForRun(parent.run.id, now + 600000);
  assert.equal(later.messages.find(row => row.id === pending.id).status, 'Question expired');
  assert.equal(later.messages.find(row => row.id === pending.id).state, 'queued', 'read projection does not settle a message');
  assert.equal(db().prepare('SELECT total_changes() AS n').get().n, before);
  assert.equal(history.attempts[0].verification, null, 'unrecorded verification is unknown');
});

test('history has no panel node limit and does not mix another task from the same conversation', () => {
  const { parent, begin } = setup();
  let last;
  for (let index = 0; index < 105; index++) {
    const child = begin(parent);
    if (index === 0 || index === 104) last = enqueue(child, 'finding', `Finding ${index}`);
    end(child);
  }
  end(parent);
  const separate = begin(null, { id: parent.run.conversation_id }), unrelatedWorker = begin(separate);
  enqueue(unrelatedWorker, 'finding', 'Unrelated task finding');
  const history = taskReportForRun(parent.run.id);
  assert.equal(history.attempts.length, 106); assert.equal(history.messages.length, 2);
  assert.equal(history.messages.at(-1).id, last.id);
  assert.ok(history.attempts.every(row => row.runId !== separate.run.id && row.runId !== unrelatedWorker.run.id));
  assert.equal(taskReportForRun(unrelatedWorker.run.id).attempts.length, 2, 'worker downloads use their own full task');
});

test('legacy or malformed records remain explicitly unknown; no binding is invented on download', async () => {
  const { parent, begin } = setup(); end(parent);
  db().prepare('DELETE FROM agent_tasks WHERE id=?').run(taskContext(parent.run.id).taskId);
  db().prepare("UPDATE runs SET bot_snapshot='broken',stats='broken' WHERE id=?").run(parent.run.id);
  // A later handoff changes the conversation's bot; it is not the legacy run's historical identity.
  db().prepare("UPDATE conversations SET bot_id='einstein' WHERE id=?").run(parent.run.conversation_id);
  const legacy = await (await download(parent.run.id)).json();
  assert.equal(legacy.receipt.taskHistory.coverage, 'selected_run_only'); assert.equal(legacy.receipt.taskHistory.taskId, null);
  assert.equal(legacy.receipt.taskHistory.attempts[0].attempt, null); assert.equal(legacy.receipt.taskHistory.attempts[0].bot.name, null);
  assert.equal(legacy.receipt.taskHistory.attempts[0].bot.id, null, 'the current conversation bot must not be substituted for missing historical identity');
  assert.equal(legacy.receipt.taskHistory.attempts[0].rounds, null); assert.deepEqual(legacy.receipt.taskHistory.messages, []);
  assert.equal(taskContext(parent.run.id), null);
  const next = begin(), child = begin(next);
  db().prepare("UPDATE runs SET receipt='broken' WHERE id=?").run(child.run.id);
  assert.equal(taskReportForRun(next.run.id).attempts[1].receiptAvailable, false);
  db().prepare('UPDATE runs SET receipt=? WHERE id=?').run(JSON.stringify({ verification: { passed: true, results: [null] } }), child.run.id);
  assert.equal(taskReportForRun(next.run.id).attempts[1].verification, null);
  assert.equal((await download('missing')).status, 404); assert.equal((await download(next.run.id)).status, 409);
});

test('the download masks secrets in historical errors, identities, assignments, messages and replies', async () => {
  const { parent, begin } = setup(), child = begin(parent), secret = 'task-report-fixture-secret-20489';
  const message = enqueue(child, 'question', 'A question');
  // Simulate an old stored record containing a value recognised as secret only later.
  db().prepare('UPDATE agent_messages SET body=?,reply=?,reason=? WHERE id=?').run(secret, secret, secret, message.id);
  db().prepare('UPDATE runs SET error=?,model=?,bot_snapshot=? WHERE id=?').run(secret, secret, JSON.stringify({ id: 'mia', name: secret }), child.run.id);
  db().prepare('UPDATE delegated_runs SET title=? WHERE run_id=?').run(secret, child.run.id);
  process.env.LLM_TEST_KEY = secret;
  saveReceipt(parent.run.id, storedReceipt());
  const response = await download(parent.run.id), text = await response.text();
  assert.equal(response.status, 200); assert.match(response.headers.get('content-disposition'), /attachment/);
  assert.ok(!text.includes(secret)); assert.ok(text.includes('[redacted]'));
  const history = JSON.parse(text).receipt.taskHistory;
  assert.equal(history.messages[0].body, '[redacted]'); assert.equal(history.messages[0].reply, '[redacted]');
  assert.equal(history.messages[0].reason, '[redacted]'); assert.equal(history.attempts[1].bot.name, '[redacted]');
  assert.equal(history.attempts[1].error, '[redacted]'); assert.equal(history.attempts[1].assignment, '[redacted]');
});
