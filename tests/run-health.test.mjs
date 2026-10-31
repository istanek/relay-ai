import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { addMessage, closeDb, createConversation, db, finishRun, getRun, insertRun } from '../lib/db.ts';
import { beginRun, stopRun } from '../lib/runs.ts';
import { executeRun } from '../lib/execution.ts';
import { taskContext } from '../lib/taskCoordinator.ts';
import { withTaskUsageContext } from '../lib/taskUsageContext.ts';
import { resolveEndpoint, streamTurn } from '../lib/provider.ts';
import { RunActivityRecorder, runActivity, startRunActivity } from '../lib/runActivity.ts';
import { runHealth, QUIET_RUN_MS, LONG_MODEL_RESPONSE_MS } from '../lib/runHealth.ts';
import { operationsForRun } from '../lib/toolOperations.ts';
import { GET as taskRoute } from '../app/api/runs/[id]/task/route.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider('http://127.0.0.1:1/v1', { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
    SPARK_MCP_SERVERS: '', SPARK_TASK_MAX_ROUNDS: '50', AGENT_AUTO_LEARN: 'false' });
  return temp.path;
}
function begin(root, options = {}, conversation = createConversation('Health fixture')) {
  const entry = beginRun(conversation.id, root, 'test', 'fixture', 30, options);
  cleanups.push(() => { if (getRun(entry.run.id)?.status === 'running') { stopRun(entry.run.id); finishRun(entry.run.id, 'stopped'); } entry.dispose(); });
  return entry;
}
function activity(entry, fields = {}) {
  const now = entry.run.started;
  const row = { phase: 'model_wait', phase_since: now, last_signal: now, last_evidence: null, stalled_steps: 0, step_label: '', ...fields };
  db().prepare('INSERT OR REPLACE INTO run_activity VALUES (?,?,?,?,?,?,?)').run(entry.run.id, row.phase, row.phase_since, row.last_signal, row.last_evidence, row.stalled_steps, row.step_label);
  return row;
}
function approval(entry, expires = entry.run.started + 3600000) {
  db().prepare("INSERT INTO task_approvals(id,run_id,task_id,request,action_digest,actor_binding,state,created,expires) VALUES (?,?,?,?,?,?,'pending',?,?)")
    .run('approval-' + entry.run.id, entry.run.id, taskContext(entry.run.id).taskId, '{}', 'digest', 'binding', entry.run.started, expires);
}
const saved = entry => ({ ...db().prepare('SELECT * FROM run_activity WHERE run_id=?').get(entry.run.id) });

test('output activity is throttled, does not become evidence, and late callbacks cannot reopen a closed record', () => {
  let now = 1000; const writes = [];
  const recorder = new RunActivityRecorder(row => writes.push(row), () => now);
  const model = recorder.model();
  for (let index = 0; index < 2000; index++) { now++; model.output(); }
  assert.equal(writes.length, 3, 'initial state, request start and first output only');
  assert.equal(writes.at(-1).phase, 'model_output');
  assert.equal(writes.at(-1).last_evidence, null);
  now += 5000; model.output(); assert.equal(writes.at(-1).last_signal, now);
  recorder.evidence(true, 0); assert.equal(writes.at(-1).last_evidence, now);
  recorder.evidence(false, 4); assert.equal(writes.at(-1).stalled_steps, 4);
  recorder.event({ type: 'user_message', messageId: 'm', queueId: 'q', content: 'private instruction' });
  assert.equal(writes.at(-1).stalled_steps, 0);
  recorder.finish(); recorder.close(); const count = writes.length;
  model.output(); model.end(); recorder.evidence(true, 0); recorder.event({ type: 'delta', text: 'late' });
  assert.equal(writes.length, count); assert.equal(writes.at(-1).phase, 'finishing');
  assert.ok(!JSON.stringify(writes).includes('private instruction'));
});

test('stage changes and concurrent requests keep their actual phase and phase start', () => {
  let now = 1000; const writes = [];
  const recorder = new RunActivityRecorder(row => writes.push(row), () => now);
  const first = recorder.model(); now = 2000; const second = recorder.model();
  first.end(); assert.equal(writes.at(-1).phase, 'model_wait'); assert.equal(writes.at(-1).phase_since, 2000);
  now = 3000; second.output(); second.end();
  recorder.event({ type: 'stage', id: 'read', label: 'Reading a file', state: 'active', detail: 'private path' });
  const count = writes.length;
  recorder.event({ type: 'stage', id: 'read', label: 'Reading a file', state: 'active', detail: 'private path' });
  assert.equal(writes.length, count);
  now = 4000; recorder.event({ type: 'stage', id: 'read', label: 'Reading a file', state: 'active', detail: 'more output' });
  assert.equal(writes.length, count, 'frequent step updates are throttled too');
  now = 5000; recorder.event({ type: 'stage', id: 'read', label: 'Reading a file', state: 'done' });
  assert.equal(writes.at(-1).phase, 'between_steps');
  assert.ok(!JSON.stringify(writes).includes('private path'));
  let failures = 0;
  const broken = new RunActivityRecorder(() => { failures++; throw new Error('Disk full'); }, () => now);
  assert.doesNotThrow(() => {
    const pending = broken.model();
    for (let index = 0; index < 2000; index++) pending.output();
    assert.equal(failures, 3, 'failed writes are throttled too');
    broken.finish(); broken.close();
  });
});

test('five minutes of silence is a qualified finding, never a failed run or an automatic action', () => {
  const entry = begin(setup()); activity(entry);
  const at = entry.run.started;
  assert.equal(runHealth(entry.run.id, at + QUIET_RUN_MS - 1).issues.length, 0);
  const before = db().prepare('SELECT total_changes() AS n').get().n;
  const report = runHealth(entry.run.id, at + QUIET_RUN_MS);
  assert.equal(report.code, 'model_wait'); assert.equal(report.issues[0].code, 'quiet');
  assert.match(report.issues[0].detail, /Loading or processing a large prompt/);
  assert.equal(getRun(entry.run.id).status, 'running');
  assert.equal(db().prepare('SELECT total_changes() AS n').get().n, before, 'diagnosis is read-only');
  assert.deepEqual(runHealth(entry.run.id, at + QUIET_RUN_MS + 1).issues.map(row => row.id), report.issues.map(row => row.id));
  activity(entry, { phase: 'model_output', phase_since: at + QUIET_RUN_MS, last_signal: at + QUIET_RUN_MS });
  assert.equal(runHealth(entry.run.id, at + QUIET_RUN_MS).issues.length, 0, 'new output clears silence, without inventing evidence');
  assert.equal(runHealth(entry.run.id).lastEvidenceAt, null);
});

test('a live reasoning stream cannot conceal a long unfinished response, and diagnosis never cancels it', () => {
  const entry = begin(setup()), at = entry.run.started, now = at + LONG_MODEL_RESPONSE_MS;
  activity(entry, { phase: 'model_output', last_signal: now, last_evidence: at - 1000 });
  assert.deepEqual(runHealth(entry.run.id, now - 1).issues, []);
  const before = db().prepare('SELECT total_changes() AS n').get().n;
  const report = runHealth(entry.run.id, now);
  assert.equal(report.code, 'model_output');
  assert.deepEqual(report.issues.map(row => row.code), ['long_response']);
  assert.equal(report.issues[0].since, at);
  assert.match(report.issues[0].detail, /still sending output/);
  assert.equal(report.lastSignalAt, now); assert.equal(report.lastEvidenceAt, at - 1000);
  assert.equal(db().prepare('SELECT total_changes() AS n').get().n, before);
  assert.equal(getRun(entry.run.id).status, 'running');
  assert.equal(getRun(entry.run.id).cancel_requested, null);
  activity(entry, { phase: 'model_output', last_signal: now + 10000, last_evidence: at - 1000 });
  assert.deepEqual(runHealth(entry.run.id, now + 10000).issues.map(row => row.id), report.issues.map(row => row.id));
  assert.deepEqual(runHealth(entry.run.id, now + 10000 + QUIET_RUN_MS).issues.map(row => row.code), ['quiet'], 'silence replaces the live-stream finding');
  activity(entry, { phase: 'model_output', last_signal: now, last_evidence: now });
  assert.deepEqual(runHealth(entry.run.id, now).issues, [], 'new evidence starts a fresh interval');
  activity(entry, { phase: 'model_output', phase_since: now, last_signal: now, last_evidence: at });
  assert.deepEqual(runHealth(entry.run.id, now).issues, [], 'a new response is not blamed for an old one');
  activity(entry, { phase: 'step', phase_since: at, last_signal: now });
  assert.deepEqual(runHealth(entry.run.id, now).issues, [], 'a long running command is not a model response');
});

test('long worker responses remain visible from the coordinator, respecting approval, Stop and Continue', () => {
  const root = setup(), parent = begin(root), child = begin(root, { parentRunId: parent.run.id });
  const at = child.run.started, now = at + LONG_MODEL_RESPONSE_MS;
  activity(parent, { phase: 'step' }); activity(child, { phase: 'model_output', last_signal: now });
  let report = runHealth(parent.run.id, now);
  assert.equal(report.code, 'workers'); assert.equal(report.activeWorkers, 1);
  assert.deepEqual(report.issues.map(row => [row.runId, row.code]), [[child.run.id, 'long_response']]);
  approval(child);
  report = runHealth(parent.run.id, now);
  assert.equal(report.code, 'approval'); assert.deepEqual(report.issues, []);
  db().prepare("UPDATE task_approvals SET state='consumed',decided=?,consumed=? WHERE run_id=?").run(now, now, child.run.id);
  assert.deepEqual(runHealth(parent.run.id, now + 1000).issues, [], 'approval wait does not count as response time');
  activity(child, { phase: 'model_output', last_signal: now + LONG_MODEL_RESPONSE_MS });
  assert.equal(runHealth(parent.run.id, now + LONG_MODEL_RESPONSE_MS).issues[0].code, 'long_response');
  stopRun(parent.run.id);
  assert.deepEqual(runHealth(parent.run.id, now + LONG_MODEL_RESPONSE_MS).issues, []);
  finishRun(child.run.id, 'stopped'); finishRun(parent.run.id, 'stopped'); parent.dispose();
  const next = begin(root, { resume: true }, { id: parent.run.conversation_id }); activity(next);
  assert.equal(taskContext(next.run.id).taskId, taskContext(parent.run.id).taskId);
  assert.deepEqual(runHealth(next.run.id).issues, [], 'old workers cannot taint the resumed attempt');
});

test('approval and Stop have priority; late evidence cannot change the terminal result', () => {
  const entry = begin(setup()); activity(entry, { stalled_steps: 5 }); approval(entry);
  const now = entry.run.started + QUIET_RUN_MS;
  assert.equal(runHealth(entry.run.id, now).code, 'approval'); assert.deepEqual(runHealth(entry.run.id, now).issues, []);
  stopRun(entry.run.id);
  assert.equal(runHealth(entry.run.id, now).code, 'stopping'); assert.deepEqual(runHealth(entry.run.id, now).issues, []);
  finishRun(entry.run.id, 'stopped');
  const observer = startRunActivity(entry.run.id); observer.recorder.model().output(); observer.close();
  assert.equal(runActivity(entry.run.id), undefined);
  assert.equal(saved(entry).stalled_steps, 5, 'a terminal row is not overwritten');
  assert.equal(runHealth(entry.run.id, now).code, 'stopped'); assert.deepEqual(runHealth(entry.run.id, now).issues, []);
});

test('expired approvals do not hide a quiet run; repetition clears on measured new evidence', () => {
  const entry = begin(setup()); activity(entry, { stalled_steps: 4 }); approval(entry, entry.run.started + 1000);
  assert.deepEqual(runHealth(entry.run.id, entry.run.started + QUIET_RUN_MS).issues.map(row => row.code), ['repetition', 'quiet']);
  activity(entry, { last_evidence: entry.run.started + 2000, last_signal: entry.run.started + 2000 });
  assert.deepEqual(runHealth(entry.run.id, entry.run.started + 2000).issues, []);
});

test('a long approval wait does not turn into a silence warning immediately after the decision', () => {
  const entry = begin(setup()); activity(entry, { phase: 'step', step_label: 'Running a command' }); approval(entry);
  const decided = entry.run.started + 20 * 60000;
  db().prepare("UPDATE task_approvals SET state='consumed',decided=?,consumed=? WHERE run_id=?").run(decided, decided, entry.run.id);
  const report = runHealth(entry.run.id, decided + 1000);
  assert.equal(report.code, 'step'); assert.equal(report.lastSignalAt, decided); assert.deepEqual(report.issues, []);
  assert.equal(runHealth(entry.run.id, decided + QUIET_RUN_MS).issues[0].code, 'quiet');
});

test('active descendants explain a quiet parent, include approvals and do not mask a different quiet worker', () => {
  const root = setup(), parent = begin(root), child = begin(root, { parentRunId: parent.run.id });
  const now = parent.run.started + QUIET_RUN_MS;
  activity(parent); activity(child, { phase: 'step', step_label: 'Running a command', last_signal: now });
  assert.equal(runHealth(parent.run.id, now).code, 'workers');
  assert.equal(runHealth(parent.run.id, now).lastSignalAt, now);
  assert.deepEqual(runHealth(parent.run.id, now).issues, []);
  const other = begin(root, { parentRunId: parent.run.id }); activity(other, { last_signal: parent.run.started });
  approval(child);
  const report = runHealth(parent.run.id, now);
  assert.equal(report.code, 'approval'); assert.equal(report.activeWorkers, 2);
  assert.equal(report.issues.length, 1); assert.equal(report.issues[0].runId, other.run.id);
  finishRun(child.run.id, 'completed'); finishRun(other.run.id, 'failed'); finishRun(parent.run.id, 'needs_review'); parent.dispose();
  const continued = begin(root, { resume: true }, { id: parent.run.conversation_id }); activity(continued);
  assert.equal(taskContext(parent.run.id).taskId, taskContext(continued.run.id).taskId);
  assert.equal(runHealth(continued.run.id).activeWorkers, 0); assert.deepEqual(runHealth(continued.run.id).issues, []);
});

test('unknown operations remain visible after completion and diagnosis does not release their reservation', () => {
  const entry = begin(setup()); operationsForRun(entry.run.id);
  db().prepare("INSERT INTO tool_operations(id,run_id,scope,tool,input_hash,state,started) VALUES (?,?,?,'run_command','hash','outcome_unknown',?)")
    .run('uncertain', entry.run.id, entry.run.workspace, entry.run.started);
  db().prepare('INSERT INTO workspace_write_owners VALUES (?,?,?)').run(entry.run.workspace, entry.run.id, entry.run.started);
  finishRun(entry.run.id, 'interrupted');
  const before = db().prepare('SELECT total_changes() AS n').get().n;
  const report = runHealth(entry.run.id);
  assert.equal(report.code, 'interrupted'); assert.deepEqual(report.issues.map(row => row.code), ['unknown_action']);
  assert.equal(db().prepare('SELECT count(*) AS n FROM workspace_write_owners').get().n, 1);
  assert.equal(db().prepare('SELECT total_changes() AS n').get().n, before);
});

test('Continue retains an earlier worker uncertainty without inheriting ordinary old failures or another task', () => {
  const root = setup(), parent = begin(root), child = begin(root, { parentRunId: parent.run.id }), ordinary = begin(root, { parentRunId: parent.run.id });
  operationsForRun(child.run.id);
  db().prepare("INSERT INTO tool_operations(id,run_id,scope,tool,input_hash,state,started) VALUES ('old-unknown',?,?,'run_command','hash','outcome_unknown',?)")
    .run(child.run.id, root, child.run.started);
  db().prepare('INSERT INTO workspace_write_owners VALUES (?,?,?)').run(root, child.run.id, child.run.started);
  finishRun(child.run.id, 'interrupted'); finishRun(ordinary.run.id, 'failed'); finishRun(parent.run.id, 'needs_review'); parent.dispose();
  const next = begin(root, { resume: true }, { id: parent.run.conversation_id }); activity(next);
  const before = db().prepare('SELECT total_changes() AS n').get().n, report = runHealth(next.run.id);
  assert.equal(report.activeWorkers, 0); assert.deepEqual(report.issues.map(row => row.runId), [child.run.id]);
  assert.match(report.issues[0].title, /earlier attempt/); assert.equal(report.issues[0].code, 'unknown_action');
  assert.equal(db().prepare('SELECT total_changes() AS n').get().n, before);
  assert.equal(db().prepare('SELECT run_id FROM workspace_write_owners').get().run_id, child.run.id);
  db().prepare("UPDATE tool_operations SET state='failed' WHERE id='old-unknown'").run();
  assert.deepEqual(runHealth(next.run.id).issues, [], 'a confirmed failure no longer has an unknown outcome');
  db().prepare("UPDATE tool_operations SET state='outcome_unknown' WHERE id='old-unknown'").run();
  finishRun(next.run.id, 'stopped'); next.dispose();
  const separate = begin(root, {}, { id: parent.run.conversation_id });
  assert.deepEqual(runHealth(separate.run.id).issues, [], 'same chat/workspace is not a task binding');
});

test('older runs have no invented live timestamps; the task API exposes current health without caching', async () => {
  const entry = begin(setup());
  const report = runHealth(entry.run.id, entry.run.started + QUIET_RUN_MS);
  assert.equal(report.code, 'unavailable'); assert.equal(report.lastSignalAt, null); assert.deepEqual(report.issues, []);
  const response = await taskRoute(new Request('http://localhost/api/runs/test/task'), { params: Promise.resolve({ id: entry.run.id }) });
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.json()).health.code, 'unavailable');
  assert.equal(runHealth('missing'), null);
});

test('saved observations survive reopening the database and disappear with the run', () => {
  const root = setup(); process.env.SPARK_CHAT_DB = join(root, 'health.db');
  const entry = begin(root); activity(entry, { last_evidence: entry.run.started });
  finishRun(entry.run.id, 'interrupted'); entry.dispose(); closeDb();
  const report = runHealth(entry.run.id);
  assert.equal(report.code, 'interrupted'); assert.equal(report.lastEvidenceAt, entry.run.started);
  assert.deepEqual(report.issues, []);
  db().prepare('DELETE FROM runs WHERE id=?').run(entry.run.id);
  assert.equal(db().prepare('SELECT count(*) AS n FROM run_activity').get().n, 0);
});

test('large worker families are bounded and explicitly report incomplete coverage', () => {
  const root = setup(), entry = begin(root), task = taskContext(entry.run.id);
  for (let index = 0; index < 105; index++) {
    const id = `child-${index}`, conversation = createConversation('Worker');
    insertRun({ ...entry.run, id, conversation_id: conversation.id, started: entry.run.started + index + 1 });
    db().prepare("INSERT INTO task_attempts(run_id,task_id,work_key,attempt_no,parent_run_id,state,started) VALUES (?,?,?,1,?,'running',?)")
      .run(id, task.taskId, id, entry.run.id, entry.run.started + index + 1);
  }
  const report = runHealth(entry.run.id);
  assert.equal(report.limited, true); assert.equal(report.activeWorkers, 99);
  assert.ok(report.issues.length <= 198);
});

test('real execution records new tool evidence, response activity and cleanup, then stops observing', async () => {
  const root = setup(); writeFileSync(join(root, 'notes.txt'), 'fixture evidence');
  let count = 0, entry;
  const phases = [];
  const provider = await fakeProvider((_body, response) => {
    phases.push(runHealth(entry.run.id).code);
    if (++count === 1) reply(response, { calls: [{ name: 'read_file', args: { path: 'notes.txt' } }] });
    else reply(response, { content: 'The file says fixture evidence.' });
  }); cleanups.push(() => provider.close()); useProvider(provider.url);
  entry = begin(root); addMessage(entry.run.conversation_id, 'user', 'Read notes.txt and tell me what it says.', { runId: entry.run.id });
  await executeRun(entry, event => { if (event.type === 'thinking' || event.type === 'delta') phases.push(runHealth(entry.run.id).code); });
  assert.ok(phases.includes('model_wait')); assert.ok(phases.includes('model_output'));
  assert.ok(saved(entry).last_evidence >= entry.run.started); assert.equal(saved(entry).phase, 'finishing');
  assert.equal(runActivity(entry.run.id), undefined); assert.notEqual(runHealth(entry.run.id).code, 'model_wait');
});

for (const protocol of ['openai', 'ollama', 'anthropic']) test(`${protocol} tool-only output is observed without storing tool arguments`, async () => {
  const root = setup(), entry = begin(root), observer = startRunActivity(entry.run.id);
  cleanups.push(() => observer.close());
  const provider = await fakeProvider((_body, response) => {
    if (protocol === 'ollama') { response.writeHead(200); response.end(JSON.stringify({ message: { tool_calls: [{ function: { name: 'read_file', arguments: { path: 'private.txt' } } }] }, done: true, done_reason: 'stop' }) + '\n'); }
    else if (protocol === 'anthropic') {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of [
        { type: 'message_start', message: { model: 'fixture' } },
        { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 't', name: 'read_file', input: { path: 'private.txt' } } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: 'tool_use' } }, { type: 'message_stop' },
      ]) response.write('data: ' + JSON.stringify(event) + '\n\n');
      response.end();
    } else reply(response, { calls: [{ name: 'read_file', args: { path: 'private.txt' } }] });
  }); cleanups.push(() => provider.close()); useProvider(provider.url);
  const observed = [];
  await withTaskUsageContext(entry.run.id, () => streamTurn([{ role: 'user', content: 'Read private.txt' }], {
    endpoint: { ...resolveEndpoint('test'), type: protocol }, model: 'fixture', maxTokens: 512, temperature: 0, enableThinking: false, ...(protocol === 'ollama' ? { ollamaContext: 32768 } : {}),
  }, { onDelta() {}, onThinking() {}, onToolArguments() { observed.push(runHealth(entry.run.id).code); } }));
  assert.ok(observed.includes('model_output')); assert.ok(!JSON.stringify(saved(entry)).includes('private.txt'));
});
