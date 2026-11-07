import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import sharp from 'sharp';
import { addAttachment, addMessage, closeDb, createConversation, db, finishRun, insertRun, listMessages, saveContract } from '../lib/db.ts';
import { bindRunToTask, recordTaskContract } from '../lib/taskCoordinator.ts';
import { codingStore } from '../lib/codingOrchestrationState.ts';
import { executeTool } from '../lib/tools.ts';
import { readImageEvidence } from '../lib/imageEvidence.ts';
import { finalReviewEvidence } from '../lib/finalReviewEvidence.ts';
import { recordExternalOperation } from '../lib/toolOperations.ts';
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

test('actual complete current source ranges and subsequent reviewer findings satisfy the declared evidence obligation', async () => {
  const s = setup(['report.txt', 'notes.txt']);
  await s.call(s.root, 'write_file', { path: 'report.txt', content: 'alpha\r\nbeta\r\ngamma' });
  await s.call(s.root, 'write_file', { path: 'notes.txt', content: 'scope' });
  const review = s.child();
  await s.call(review, 'read_file', { path: 'report.txt', start_line: 1, max_lines: 2 });
  await s.call(review, 'read_file', { path: 'report.txt', start_line: 3, max_lines: 1 });
  await s.call(review, 'read_file', { path: 'notes.txt' });
  finishRun(review.id, 'completed');
  assert.equal(finalReviewEvidence('root').complete, false, 'Reads without a returned finding are not a finished review');
  s.findings(review);
  const before = listMessages(review.conversation_id), result = finalReviewEvidence('root');
  assert.equal(result.complete, true); assert.equal(result.reviews[0].runId, review.id);
  assert.match(result.reviews[0].reason, /not approval/);
  assert.deepEqual(listMessages(review.conversation_id), before, 'Projection must not alter canonical evidence');
});

test('a running designated candidate shares exact source evidence without substituting for durable completed handback', async () => {
  const s = setup(); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'one\ntwo\nthree' });
  const reviewer = s.child();
  await s.call(reviewer, 'read_file', { path: 'report.txt', max_lines: 1 });
  const partial = addMessage(reviewer.conversation_id, 'assistant', 'The first line is one; remaining source is unread.', { runId: reviewer.id, state: 'done' });
  const first = finalReviewEvidence(reviewer.id, { candidateMessageId: partial.id });
  assert.equal(first.complete, false);
  assert.deepEqual(first.reviews[0].sourceGaps[0].next, { tool: 'read_file', args: { path: 'report.txt', start_line: 2, max_lines: 2 } });
  assert.equal(first.reviews[0].sourceGaps[0].readLines, 1);
  assert.equal(first.reviews[0].sourceGaps[0].totalLines, 3);
  await s.call(reviewer, 'read_file', { path: 'report.txt', start_line: 2, max_lines: 2 });
  assert.equal(finalReviewEvidence(reviewer.id, { candidateMessageId: partial.id }).complete, false,
    'A pre-read candidate cannot borrow later evidence');
  const final = addMessage(reviewer.conversation_id, 'assistant', 'All three current lines inspected; these are source findings, not behavior verification.', { runId: reviewer.id, state: 'done' });
  const before = listMessages(reviewer.conversation_id);
  assert.equal(finalReviewEvidence(reviewer.id, { candidateMessageId: final.id }).complete, true);
  assert.equal(finalReviewEvidence('root').complete, false, 'The owner still requires the child to settle completed');
  assert.deepEqual(listMessages(reviewer.conversation_id), before);
  finishRun(reviewer.id, 'completed');
  assert.equal(finalReviewEvidence('root').complete, true);
});

test('candidate mode rejects another run, cancelled worker, unfinished response and forbidden durable operation', async () => {
  const s = setup(); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'current' });
  const sibling = s.child();
  const other = addMessage(sibling.conversation_id, 'assistant', 'A different reviewer response', { runId: sibling.id, state: 'done' });
  for (const mode of ['foreign', 'cancelled', 'partial', 'tool-call', 'forbidden-operation']) {
    const reviewer = s.child(); await s.call(reviewer, 'read_file', { path: 'report.txt' });
    const final = addMessage(reviewer.conversation_id, 'assistant', 'Current source findings.', { runId: reviewer.id,
      state: mode === 'partial' ? 'streaming' : 'done', ...(mode === 'tool-call' ? { toolCalls: JSON.stringify([
        { id: 'pending', type: 'function', function: { name: 'read_file', arguments: '{"path":"report.txt"}' } }
      ]) } : {}) });
    if (mode === 'cancelled') db().prepare('UPDATE runs SET cancel_requested=1 WHERE id=?').run(reviewer.id);
    if (mode === 'forbidden-operation') recordExternalOperation(reviewer.id, reviewer.workspace, 'browser', {}, 'Forbidden operation evidence');
    const before = listMessages(reviewer.conversation_id);
    const result = finalReviewEvidence(reviewer.id, { candidateMessageId: mode === 'foreign' ? other.id : final.id });
    assert.equal(result.complete, false, mode);
    assert.deepEqual(listMessages(reviewer.conversation_id), before);
  }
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

test('errored, forged, metadata-only or unmatched read records cannot establish current review', async () => {
  const s = setup(); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'one\ntwo\nthree' });
  const probe = s.child(); const real = await s.call(probe, 'read_file', { path: 'report.txt' }); s.findings(probe, '', 'failed');
  const variants = [
    { value: { ...real, content: 'invented\ntext\nbytes' } },
    { value: { ...real, content: undefined, unchanged: true } },
    { value: real, state: 'error' },
    { value: { ...real, error: 'failed while reading' } },
    { value: real, matched: false },
    { value: real, args: { path: '../report.txt' } },
    { value: { ...real, content: 'one', totalLines: 1 } },
  ];
  for (const variant of variants) {
    const child = s.child();
    s.record(child, 'read_file', variant.args ?? { path: 'report.txt' }, variant.value, variant.state ?? 'done', variant.matched ?? true);
    s.findings(child);
    assert.equal(finalReviewEvidence('root').complete, false, JSON.stringify(variant));
  }
});

test('a runtime-only note or a pre-read answer is not a final finding; direct external changes invalidate current reads', async () => {
  const s = setup(); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'v1' });
  const reviewer = s.child();
  addMessage(reviewer.conversation_id, 'assistant', 'I will inspect the report.', { runId: reviewer.id });
  await s.call(reviewer, 'read_file', { path: 'report.txt' });
  const note = addMessage(reviewer.conversation_id, 'assistant', '', { runId: reviewer.id });
  db().prepare('UPDATE messages SET runtime_note=? WHERE id=?').run('All done', note.id);
  finishRun(reviewer.id, 'completed'); assert.equal(finalReviewEvidence('root').complete, false);
  s.findings(reviewer); assert.equal(finalReviewEvidence('root').complete, true);
  writeFileSync(join(s.temp.path, 'report.txt'), 'external-change');
  assert.equal(finalReviewEvidence('root').complete, false);
  saveContract(s.conversation.id, { ...s.contract, finalReviews: [] });
  assert.equal(finalReviewEvidence('root').complete, false, 'An incidental agent_state replacement cannot erase the canonical task obligation');
});

test('image review requires actual retained decoded pixels, not view_image metadata', async () => {
  const s = setup(['art.png']);
  await sharp({ create: { width: 8, height: 8, channels: 3, background: '#70b090' } }).png().toFile(join(s.temp.path, 'art.png'));
  const reviewer = s.child(), evidence = await readImageEvidence('art.png', s.temp.path);
  const row = s.record(reviewer, 'view_image', { path: 'art.png' }, evidence.metadata);
  s.findings(reviewer); assert.equal(finalReviewEvidence('root').complete, false);
  addAttachment(row.id, evidence.attachment);
  assert.equal(finalReviewEvidence('root').complete, true);
});

test('a settled real command invalidates a review; repeated unsuccessful consultations and verification-only operations do not refresh the correction fingerprint', async () => {
  const s = setup(); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'current' });
  const reviewer = s.child(); await s.call(reviewer, 'read_file', { path: 'report.txt' }); s.findings(reviewer);
  assert.equal(finalReviewEvidence('root').complete, true);
  const command = await s.call(s.root, 'run_command', { command: 'node -e "process.stdout.write(\'actual review probe\')"', timeout_seconds: 10 });
  assert.equal(command.exitCode, 0); assert.match(command.stdout, /actual review probe/);
  assert.equal(finalReviewEvidence('root').complete, false, 'Even a same-byte command is a new potential mutation boundary');
  const failed1 = s.child(); s.findings(failed1, '', 'failed'); const first = finalReviewEvidence('root');
  const failed2 = s.child(); s.findings(failed2, '', 'failed');
  assert.equal(finalReviewEvidence('root').fingerprint, first.fingerprint, 'Fresh IDs/timestamps of unsuccessful reviews are not fresh evidence');
  const fresh = s.child(); await s.call(fresh, 'read_file', { path: 'report.txt' }); s.findings(fresh);
  const before = finalReviewEvidence('root'); assert.equal(before.complete, true);
  s.record(s.root, 'verify_task', {}, { passed: true, results: [] });
  assert.deepEqual(finalReviewEvidence('root'), before, 'The completion verifier must not invalidate the review it is trying to accept');
});

test('unreadable obligations and a same-name file in another workspace cannot pass', async () => {
  const s = setup(); const elsewhere = tempWorkspace(); cleanups.push(() => elsewhere.cleanup());
  writeFileSync(join(s.temp.path, 'report.txt'), 'current'); writeFileSync(join(elsewhere.path, 'report.txt'), 'current');
  const reviewer = s.child({ workspace: elsewhere.path }); await s.call(reviewer, 'read_file', { path: 'report.txt' }); s.findings(reviewer);
  assert.equal(finalReviewEvidence('root').complete, false);
  recordTaskContract('root', { ...s.contract, finalReviews: [{ botId: 'reviewer', paths: ['missing.txt'] }] });
  assert.equal(finalReviewEvidence('root').reviews[0].status, 'incomplete');
  assert.match(finalReviewEvidence('root').reviews[0].reason, /missing\.txt/, 'The owner receives the exact missing path rather than an unspecified reread instruction');
});

test('a completed run that changed the product cannot also satisfy the independent read-only review', async () => {
  const s = setup(); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'v1' });
  const reviewer = s.child();
  await s.call(reviewer, 'write_file', { path: 'report.txt', content: 'v2' });
  await s.call(reviewer, 'read_file', { path: 'report.txt' }); s.findings(reviewer);
  const result = finalReviewEvidence('root');
  assert.equal(result.complete, false); assert.match(result.reviews[0].reason, /read-only consultation policy/);
});

test('reserved names, fake recovery prefixes and malformed internal pairs do not exempt worker tool rows', async () => {
  const s = setup(); writeFileSync(join(s.temp.path, 'report.txt'), 'current');
  for (const name of ['review_answer', 'recover_output', 'recover_stream', 'learn_run', 'browser', 'run_command']) {
    const child = s.child(); await s.call(child, 'read_file', { path: 'report.txt' });
    s.record(child, name, {}, { noActionExecuted: true, interrupted: true, incompleteCallsExecuted: false });
    s.findings(child);
    assert.equal(finalReviewEvidence('root').complete, false, `The name ${name} alone is not internal provenance`);
  }
  for (const variant of ['missing-original', 'nonempty-args', 'nonempty-assistant', 'mixed-call', 'duplicate-call', 'missing-learning-record']) {
    const child = s.child(); await s.call(child, 'read_file', { path: 'report.txt' });
    const original = addMessage(child.conversation_id, 'assistant', 'Recorded candidate', { runId: child.id });
    const name = variant === 'missing-learning-record' ? 'learn_run' : 'review_answer';
    const id = name === 'learn_run' ? `learn_${child.id}_reviewer` : `jev_${variant === 'missing-original' ? 'no-such-row' : original.id}`;
    const call = { id, type: 'function', function: { name, arguments: variant === 'nonempty-args' ? '{"command":"blocked"}' : '{}' } };
    const options = { runId: child.id, botSnapshot: JSON.stringify({ id: 'reviewer' }),
      toolCalls: JSON.stringify(variant === 'mixed-call' ? [call, { ...call, id: 'other' }] : [call]) };
    addMessage(child.conversation_id, 'assistant', variant === 'nonempty-assistant' ? 'A model-generated call' : '', options);
    if (variant === 'duplicate-call') addMessage(child.conversation_id, 'assistant', '', options);
    addMessage(child.conversation_id, 'tool', '{}', { runId: child.id, name, toolCallId: id, botSnapshot: options.botSnapshot });
    s.findings(child);
    assert.equal(finalReviewEvidence('root').complete, false, variant);
  }
});

test('an actual durable forbidden operation remains disqualifying even when its name resembles harness bookkeeping', async () => {
  const s = setup(); writeFileSync(join(s.temp.path, 'report.txt'), 'current');
  for (const name of ['review_answer', 'recover_output', 'recover_stream', 'learn_run', 'browser']) {
    const child = s.child(); await s.call(child, 'read_file', { path: 'report.txt' });
    recordExternalOperation(child.id, child.workspace, name, { url: 'https://example.invalid' }, 'Persisted external-dispatch evidence');
    s.findings(child);
    const rows = listMessages(child.conversation_id);
    assert.ok(!rows.some(row => row.name === name), 'The operation journal alone must be sufficient');
    assert.equal(finalReviewEvidence('root').complete, false, name);
    assert.match(finalReviewEvidence('root').reviews[0].reason, /outside the read-only consultation policy/);
    assert.deepEqual(listMessages(child.conversation_id), rows, 'Projection leaves the evidence unchanged');
  }
});

test('giant-line fragment coverage requires every exact Unicode column before final review can be current', async () => {
  const s = setup(), text = 'a😀b🧪c';
  await s.call(s.root, 'write_file', { path: 'report.txt', content: text });
  const probe = s.child(), full = await s.call(probe, 'read_file', { path: 'report.txt' }); s.findings(probe, '', 'failed');
  const reviewer = s.child();
  const fragment = (first, last, value) => s.record(reviewer, 'read_file', { path: 'report.txt', start_column: first },
    { ...full, content: undefined, fragment: { line: 1, startColumn: first, endColumn: last, totalColumns: 5, text: value } });
  fragment(1, 2, 'a😀'); s.findings(reviewer); assert.equal(finalReviewEvidence('root').complete, false);
  fragment(4, 5, '🧪c'); s.findings(reviewer); assert.equal(finalReviewEvidence('root').complete, false, 'A one-column gap must remain unreviewed');
  fragment(3, 3, 'forged'); s.findings(reviewer); assert.equal(finalReviewEvidence('root').complete, false);
  fragment(3, 3, 'b'); s.findings(reviewer); assert.equal(finalReviewEvidence('root').complete, true);
});

test('durable settled command evidence fences review even when no command tool message was retained', async () => {
  const s = setup(); await s.call(s.root, 'write_file', { path: 'report.txt', content: 'current' });
  const reviewer = s.child(); await s.call(reviewer, 'read_file', { path: 'report.txt' }); s.findings(reviewer);
  assert.equal(finalReviewEvidence('root').complete, true);
  const context = { conversationId: s.root.conversation_id, runId: s.root.id, workspace: s.temp.path, signal: new AbortController().signal };
  const args = { command: 'node -e "process.stdout.write(\'durable probe\')"', timeout_seconds: 10 };
  const result = await executeTool('run_command', args, context);
  assert.equal(result.result.exitCode, 0); assert.match(result.result.stdout, /durable probe/);
  assert.ok(db().prepare("SELECT 1 FROM tool_operations WHERE run_id='root' AND tool='run_command' AND local_settled=1 AND ended IS NOT NULL").get());
  assert.equal(listMessages(s.root.conversation_id).filter(row => row.name === 'run_command').length, 0);
  assert.equal(finalReviewEvidence('root').complete, false);
  const next = s.child(); await s.call(next, 'read_file', { path: 'report.txt' }); s.findings(next);
  assert.equal(finalReviewEvidence('root').complete, true);
});

test('a workspace renamed before terminal commit yields an explicit incomplete review instead of throwing', async () => {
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
    assert.equal(result.complete, false); assert.equal(result.reviews[0].status, 'incomplete');
    assert.match(result.reviews[0].reason, /workspace is no longer available/);
    assert.equal(finalReviewEvidence('root').fingerprint, result.fingerprint);
  } finally { renameSync(moved, original); }
});


test('a corrected self-test invalidates old reviewer evidence even when file bytes stay identical',async()=>{
  const s=setup();await s.call(s.root,'write_file',{path:'report.txt',content:'current'});
  const first=s.child();await s.call(first,'read_file',{path:'report.txt'});s.findings(first);
  assert.equal(finalReviewEvidence('root').complete,true);
  const eventTime=Date.now()+1;
  db().prepare('INSERT INTO task_events (task_id,sequence,run_id,type,payload,created) VALUES (?,10000,?,?,?,?)').run(s.binding.taskId,'root','contract_check_corrected','{}',eventTime);
  assert.equal(finalReviewEvidence('root').complete,false,'A pre-correction review cannot certify new criteria');
  await new Promise(resolve=>setTimeout(resolve,5));
  const second=s.child();await s.call(second,'read_file',{path:'report.txt'});s.findings(second,'Reviewed the current file and corrected criterion; no findings.');
  assert.equal(finalReviewEvidence('root').complete,true);assert.equal(finalReviewEvidence('root').reviews[0].runId,second.id);
});
