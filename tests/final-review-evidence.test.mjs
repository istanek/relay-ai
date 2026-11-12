import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { addAttachment, addMessage, closeDb, createConversation, db, finishRun, insertRun, listMessages, saveContract } from '../lib/storage/db.ts';
import { bindRunToTask, recordTaskContract } from '../lib/team/taskCoordinator.ts';
import { codingStore } from '../lib/team/codingOrchestrationState.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { finalReviewEvidence } from '../lib/review/finalReviewEvidence.ts';
import { recordExternalOperation } from '../lib/tools/toolOperations.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const initial = { ...process.env }, cleanups = [];
afterEach(() => { closeDb(); for (const cleanup of cleanups.splice(0)) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial); });
function setup(paths = ['report.txt']) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider('http://127.0.0.1:1/v1', { AGENT_WORKSPACE: temp.path, TYPESAFE_ENABLED: 'false' });
  const conversation = createConversation('Final review', 'spark');
  insertRun({ id: 'root', conversation_id: conversation.id, status: 'running', workspace: temp.path, endpoint: 'test', model: 'test', started: Date.now() });
  addMessage(conversation.id, 'user', 'Deliver the report with an independent final review.', { runId: 'root' });
  const binding = bindRunToTask('root');
  const contract = { objective: 'Report', scope: paths, constraints: [], acceptance: ['Deliver report'], checks: [], decisions: [], risks: [],
    proposedBy: 'agent', runId: 'root', ...(paths.length ? { finalReviews: [{ botId: 'reviewer', paths }] } : {}) };
  recordTaskContract('root', contract);
  const root = { id: 'root', conversation_id: conversation.id, workspace: temp.path };
  let sequence = 0;
  function child({ id = `review-${++sequence}`, botId = 'reviewer', parent = root, implementation = false, bound = true, workspace = temp.path } = {}) {
    const chat = createConversation('A title is not a review identity', botId);
    insertRun({ id, conversation_id: chat.id, status: 'running', workspace, endpoint: 'test', model: 'test', started: Date.now() });
    db().prepare('UPDATE runs SET bot_snapshot=? WHERE id=?').run(JSON.stringify({ id: botId, name: 'Einstein' }), id);
    bindRunToTask(id, bound ? { parentRunId: parent.id } : {});
    db().prepare('INSERT INTO delegated_runs VALUES (?,?,?)').run(id, parent.id, 'Einstein final review');
    if (implementation) {
      codingStore().prepare('INSERT OR IGNORE INTO coding_tasks VALUES (?,?,?)').run(binding.taskId, conversation.id, '{}');
      db().prepare('INSERT INTO coding_workers VALUES (?,?,?,?)').run(id, binding.taskId, parent.id, 1);
    }
    return { id, conversation_id: chat.id, workspace };
  }
  function record(run, name, args, value, state = 'done', matched = true) {
    const id = `call-${++sequence}`;
    if (matched) addMessage(run.conversation_id, 'assistant', '', { runId: run.id, toolCalls: JSON.stringify([{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }]) });
    return addMessage(run.conversation_id, 'tool', JSON.stringify(value), { runId: run.id, name, toolCallId: id, state });
  }
  async function call(run, name, args) {
    const outcome = await executeTool(name, args, { conversationId: run.conversation_id, runId: run.id, workspace: run.workspace, signal: new AbortController().signal });
    const row = record(run, name, args, outcome.result);
    for (const attachment of outcome.images ?? []) addAttachment(row.id, attachment);
    return outcome.result;
  }
  function findings(run, content = 'Inspected the current report. The stated output and structure are present; these findings do not certify untested behavior.', status = 'completed') {
    // Some coverage fixtures inspect an intermediate terminal snapshot, then
    // extend that fixture. finishRun intentionally never changes an ended run.
    db().prepare("UPDATE runs SET status='running',ended=NULL WHERE id=?").run(run.id);
    addMessage(run.conversation_id, 'assistant', content, { runId: run.id, state: 'done' });
    finishRun(run.id, status);
  }
  return { root, temp, conversation, binding, contract, child, record, call, findings };
}

test('legacy contracts do not invent a final reviewer from names, titles or owner prose', () => {
  const s = setup([]); s.findings(s.root, 'Einstein reviewed everything.');
  assert.deepEqual(finalReviewEvidence('root').reviews, []);
  assert.equal(finalReviewEvidence('root').complete, true);
});

// The rule: a requested review is current when the reviewer, as a read-only consultation of this task, answered after
// the last write/edit/generate_image of the reviewed files. What it read is its own judgment (no line forensics).
test('a reviewer answer after the last change of the reviewed files satisfies the declared obligation', async () => {
  const s = setup(['report.txt', 'notes.txt']);
  await s.call(s.root, 'write_file', { path: 'report.txt', content: 'alpha\r\nbeta\r\ngamma' });
  await s.call(s.root, 'write_file', { path: 'notes.txt', content: 'scope' });
  const review = s.child();
  await s.call(review, 'read_file', { path: 'report.txt', start_line: 1, max_lines: 2 });
  finishRun(review.id, 'completed');
  assert.equal(finalReviewEvidence('root').complete, false, 'Reads without a returned answer are not a finished review');
  assert.match(finalReviewEvidence('root').reviews[0].reason, /returned no answer; ask again/);
  s.findings(review);
  const before = listMessages(review.conversation_id), result = finalReviewEvidence('root');
  assert.equal(result.complete, true); assert.equal(result.reviews[0].runId, review.id);
  assert.equal(result.reviews[0].reviewer, 'reviewer'); assert.deepEqual(result.reviews[0].paths, ['report.txt', 'notes.txt']);
  assert.match(result.reviews[0].reason, /reviewed the current version and answered/);
  assert.deepEqual(listMessages(review.conversation_id), before, 'Projection must not alter canonical evidence');
});

test('a running reviewer is still reviewing; only its answer once the run ended counts', async () => {
  const s = setup(); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'one\ntwo\nthree' });
  const reviewer = s.child();
  await s.call(reviewer, 'read_file', { path: 'report.txt', max_lines: 1 });
  addMessage(reviewer.conversation_id, 'assistant', 'The first line is one; remaining source is unread.', { runId: reviewer.id, state: 'done' });
  const running = finalReviewEvidence('root');
  assert.equal(running.complete, false);
  assert.equal(running.reviews[0].status, 'incomplete'); assert.match(running.reviews[0].reason, /still reviewing/);
  finishRun(reviewer.id, 'completed');
  assert.equal(finalReviewEvidence('root').complete, true);
});

test("a streaming response, a response with tool calls or a runtime-only note is not the reviewer's answer", async () => {
  const s = setup(); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'current' });
  for (const mode of ['streaming', 'tool-call', 'runtime-note']) {
    const reviewer = s.child(); await s.call(reviewer, 'read_file', { path: 'report.txt' });
    const row = addMessage(reviewer.conversation_id, 'assistant', mode === 'runtime-note' ? '' : 'Current source findings.', { runId: reviewer.id,
      state: mode === 'streaming' ? 'streaming' : 'done', ...(mode === 'tool-call' ? { toolCalls: JSON.stringify([
        { id: 'pending', type: 'function', function: { name: 'read_file', arguments: '{"path":"report.txt"}' } }
      ]) } : {}) });
    if (mode === 'runtime-note') db().prepare('UPDATE messages SET runtime_note=? WHERE id=?').run('All done', row.id);
    finishRun(reviewer.id, 'completed');
    const result = finalReviewEvidence('root');
    assert.equal(result.complete, false, mode);
    assert.equal(result.reviews[0].runId, reviewer.id, mode); assert.match(result.reviews[0].reason, /returned no answer; ask again/, mode);
  }
});

test('a reviewer that failed or ran out of budget before answering is incomplete with what to do next', async () => {
  const s = setup(); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'current' });
  const exhausted = s.child(); await s.call(exhausted, 'read_file', { path: 'report.txt' }); finishRun(exhausted.id, 'budget_exhausted');
  let result = finalReviewEvidence('root');
  assert.equal(result.complete, false); assert.equal(result.reviews[0].status, 'incomplete'); assert.equal(result.reviews[0].runId, exhausted.id);
  assert.match(result.reviews[0].reason, /ran out of its output or request budget before finishing the review; ask again with fewer or smaller files/);
  const failed = s.child(); finishRun(failed.id, 'failed', 'Provider returned HTTP 500');
  result = finalReviewEvidence('root');
  assert.equal(result.reviews[0].status, 'incomplete'); assert.equal(result.reviews[0].runId, failed.id);
  assert.match(result.reviews[0].reason, /failed \(Provider returned HTTP 500\); ask again/);
  const answered = s.child(); s.findings(answered);
  assert.equal(finalReviewEvidence('root').complete, true, 'Asking again with an answer settles it');
});

// The rule also holds when the run recorded an answer before it ended: a limit closing writes a closing summary.
for (const status of ['budget_exhausted', 'failed']) test(`a ${status} reviewer run is incomplete even when it recorded an answer`, async () => {
  const s = setup(); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'current' });
  const reviewer = s.child(); await s.call(reviewer, 'read_file', { path: 'report.txt' });
  s.findings(reviewer, 'Closing summary: I read part of the report before the run ended.', status);
  const result = finalReviewEvidence('root');
  assert.equal(result.reviews[0].runId, reviewer.id);
  assert.equal(result.reviews[0].status, 'incomplete');
  assert.match(result.reviews[0].reason, /ask again/);
});

test('post-review writes invalidate even a restored identical hash; a real new review repairs the gap', async () => {
  const s = setup(); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'v1' });
  const first = s.child(); await s.call(first, 'read_file', { path: 'report.txt' }); s.findings(first);
  assert.equal(finalReviewEvidence('root').complete, true);
  await s.call(s.root, 'write_file', { path: 'report.txt', content: 'v2' });
  await s.call(s.root, 'write_file', { path: 'report.txt', content: 'v1' });
  assert.equal(finalReviewEvidence('root').complete, false);
  const second = s.child(); await s.call(second, 'read_file', { path: 'report.txt' }); s.findings(second);
  assert.equal(finalReviewEvidence('root').reviews[0].runId, second.id);
  assert.equal(finalReviewEvidence('root').complete, true);
});

test('same-task Continue retains current review; other tasks, wrong identity and coding workers cannot impersonate it', async () => {
  const s = setup(); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'current' });
  for (const options of [{ botId: 'other' }, { implementation: true }, { bound: false }]) {
    const child = s.child(options); await s.call(child, 'read_file', { path: 'report.txt' }); s.findings(child);
  }
  assert.equal(finalReviewEvidence('root').complete, false);
  const reviewer = s.child(); await s.call(reviewer, 'read_file', { path: 'report.txt' }); s.findings(reviewer);
  const before = finalReviewEvidence('root'); assert.equal(before.complete, true);
  finishRun('root', 'needs_review');
  insertRun({ id: 'continued', conversation_id: s.conversation.id, status: 'running', workspace: s.temp.path, endpoint: 'test', model: 'test', started: Date.now() + 1 });
  assert.equal(bindRunToTask('continued', { resume: true }).taskId, s.binding.taskId);
  assert.deepEqual(finalReviewEvidence('continued'), before);
  finishRun('continued', 'completed');
  insertRun({ id: 'different-task', conversation_id: s.conversation.id, status: 'running', workspace: s.temp.path, endpoint: 'test', model: 'test', started: Date.now() + 2 });
  bindRunToTask('different-task');
  recordTaskContract('different-task', { ...s.contract, runId: 'different-task' });
  assert.equal(finalReviewEvidence('different-task').complete, false, 'A new task in the same chat cannot inherit the previous task review');
});

test('a runtime-only note is not a final finding; the task contract stays the canonical obligation', async () => {
  const s = setup(); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'v1' });
  const reviewer = s.child();
  await s.call(reviewer, 'read_file', { path: 'report.txt' });
  const note = addMessage(reviewer.conversation_id, 'assistant', '', { runId: reviewer.id });
  db().prepare('UPDATE messages SET runtime_note=? WHERE id=?').run('All done', note.id);
  finishRun(reviewer.id, 'completed'); assert.equal(finalReviewEvidence('root').complete, false);
  s.findings(reviewer); assert.equal(finalReviewEvidence('root').complete, true);
  saveContract(s.conversation.id, { ...s.contract, finalReviews: [] });
  assert.deepEqual(finalReviewEvidence('root').reviews.map(review => review.reviewer), ['reviewer'],
    'An incidental agent_state replacement cannot erase the canonical task obligation');
});

test('unsuccessful consultations do not refresh the fingerprint, and verification does not invalidate the review it accepts', async () => {
  const s = setup(); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'current' });
  const reviewer = s.child(); await s.call(reviewer, 'read_file', { path: 'report.txt' }); s.findings(reviewer);
  assert.equal(finalReviewEvidence('root').complete, true);
  await new Promise(resolve => setTimeout(resolve, 5));
  await s.call(s.root, 'write_file', { path: 'report.txt', content: 'changed' });
  assert.equal(finalReviewEvidence('root').reviews[0].status, 'stale');
  const failed1 = s.child(); finishRun(failed1.id, 'failed'); const first = finalReviewEvidence('root');
  const failed2 = s.child(); finishRun(failed2.id, 'failed');
  assert.equal(finalReviewEvidence('root').fingerprint, first.fingerprint, 'Fresh IDs/timestamps of unsuccessful reviews are not fresh evidence');
  const fresh = s.child(); await s.call(fresh, 'read_file', { path: 'report.txt' }); s.findings(fresh);
  const before = finalReviewEvidence('root'); assert.equal(before.complete, true);
  s.record(s.root, 'verify_task', {}, { passed: true, results: [] });
  assert.deepEqual(finalReviewEvidence('root'), before, 'The completion verifier must not invalidate the review it is trying to accept');
});

test('a listed path that does not exist is reported as missing, not blocking', async () => {
  const s = setup(['report.txt', 'missing.txt']); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'current' });
  const unasked = finalReviewEvidence('root').reviews[0];
  assert.equal(unasked.status, 'missing');
  assert.deepEqual(unasked.missingPaths, ['missing.txt'], 'Reported before the review as well');
  const reviewer = s.child(); await s.call(reviewer, 'read_file', { path: 'report.txt' }); s.findings(reviewer);
  const result = finalReviewEvidence('root');
  assert.equal(result.complete, true);
  assert.deepEqual(result.reviews[0].missingPaths, ['missing.txt']);
  assert.match(result.reviews[0].reason, /Listed paths that do not exist: missing\.txt/);
});

test('a reviewer run that used tools outside a read-only consultation cannot satisfy the review', async () => {
  const s = setup(); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'v1' });
  const reviewer = s.child();
  await s.call(reviewer, 'write_file', { path: 'report.txt', content: 'v2' });
  await s.call(reviewer, 'read_file', { path: 'report.txt' }); s.findings(reviewer);
  const result = finalReviewEvidence('root');
  assert.equal(result.complete, false); assert.equal(result.reviews[0].status, 'incomplete');
  assert.match(result.reviews[0].reason, /used tools outside a read-only review; ask again for a read-only review/);
});

test('a recorded command or write call disqualifies the reviewer even when the call itself failed; trying the page does not', async () => {
  const s = setup(); writeFileSync(join(s.temp.path, 'report.txt'), 'current');
  // Owner decision 2026-11-10: a consultant may try pages in the browser; it changes no workspace file.
  const browsing = s.child(); await s.call(browsing, 'read_file', { path: 'report.txt' });
  s.record(browsing, 'browser', { action: 'open', url: 'report.html' }, { summary: 'opened' }, 'done'); s.findings(browsing);
  assert.equal(finalReviewEvidence('root').complete, true, 'a review that also tried the page is current');
  for (const name of ['run_command', 'write_file']) {
    const child = s.child(); await s.call(child, 'read_file', { path: 'report.txt' });
    s.record(child, name, {}, { error: 'refused' }, 'error');
    s.findings(child);
    assert.equal(finalReviewEvidence('root').complete, false, name);
    assert.match(finalReviewEvidence('root').reviews[0].reason, /outside a read-only review/, name);
  }
});

test('a forbidden operation recorded only in the durable operation journal still disqualifies the reviewer', async () => {
  const s = setup(); writeFileSync(join(s.temp.path, 'report.txt'), 'current');
  const child = s.child(); await s.call(child, 'read_file', { path: 'report.txt' });
  recordExternalOperation(child.id, child.workspace, 'run_command', { command: 'curl https://example.invalid' }, 'Persisted external-dispatch evidence');
  s.findings(child);
  const rows = listMessages(child.conversation_id);
  assert.ok(!rows.some(row => row.name === 'run_command'), 'The operation journal alone must be sufficient');
  assert.equal(finalReviewEvidence('root').complete, false);
  assert.match(finalReviewEvidence('root').reviews[0].reason, /outside a read-only review/);
  assert.deepEqual(listMessages(child.conversation_id), rows, 'Projection leaves the evidence unchanged');
});

test('a workspace renamed before terminal commit reports its paths as missing instead of throwing', async () => {
  const s = setup(), original = resolve(s.temp.path, 'active'), moved = resolve(s.temp.path, 'moved');
  for (const target of [original, moved]) {
    const local = relative(resolve(s.temp.path), target);
    assert.ok(local && !local.startsWith('..') && !isAbsolute(local), 'Both rename targets must stay inside the isolated test workspace');
  }
  mkdirSync(original); s.root.workspace = original;
  db().prepare('UPDATE runs SET workspace=? WHERE id=?').run(original, 'root');
  await s.call(s.root, 'write_file', { path: 'report.txt', content: 'current' });
  const reviewer = s.child({ workspace: original }); await s.call(reviewer, 'read_file', { path: 'report.txt' }); s.findings(reviewer);
  assert.equal(finalReviewEvidence('root').complete, true);
  renameSync(original, moved);
  try {
    const result = finalReviewEvidence('root');
    assert.deepEqual(result.reviews[0].missingPaths, ['report.txt']);
    assert.equal(finalReviewEvidence('root').fingerprint, result.fingerprint);
    assert.equal(existsSync(original), false, 'A read-only evidence projection must not recreate the missing workspace folder');
  } finally {
    if (existsSync(original) && !readdirSync(original).length) rmdirSync(original);
    renameSync(moved, original);
  }
});
