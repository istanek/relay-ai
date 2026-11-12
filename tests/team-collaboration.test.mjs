import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, db, finishRun, getRun } from '../lib/storage/db.ts';
import { beginRun, stopRun } from '../lib/agent/runs.ts';
import { taskContext } from '../lib/team/taskCoordinator.ts';
import { teamActivitySnapshot } from '../lib/team/teamActivitySnapshot.ts';
import { recordRunContext } from '../lib/agent/runContextEvents.ts';
import { startRunActivity } from '../lib/agent/runActivity.ts';
import { GET } from '../app/api/runs/[id]/activity/route.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';
const original = { ...process.env }, cleanup = [];
afterEach(async () => { for (const fn of cleanup.splice(0).reverse()) await fn(); closeDb(); for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original); });
function setup() { const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); }); useProvider('http://127.0.0.1:1/v1', { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_TASK_MAX_ROUNDS: '50', AGENT_AUTO_LEARN: 'false' }); return temp.path; }
function begin(root, options = {}, conversation = createConversation('Team fixture')) { const entry = beginRun(conversation.id, root, 'test', 'fixture', 30, options); cleanup.push(() => { if (getRun(entry.run.id)?.status === 'running') { stopRun(entry.run.id); finishRun(entry.run.id, 'stopped'); } entry.dispose(); }); return entry; }
function message(entry, name, payload, state = 'done') { return addMessage(entry.run.conversation_id, 'tool', JSON.stringify(payload), { runId: entry.run.id, name, state }); }
function activity(entry) { const handle = startRunActivity(entry.run.id); cleanup.push(handle.close); return handle.recorder; }
function stage(recorder, id, taskPhase) { recorder.event({ type: 'stage', id, label: id, icon: 'chart', state: 'active', taskPhase }); }

test('recorded review is visible for consultations and single agents, and repairs return to Work', () => {
  const root = setup(), parent = begin(root), recorder = activity(parent);
  stage(recorder, 'dispatch', 'assign');
  assert.equal(teamActivitySnapshot(parent.run.id).phase, 'assign');
  const child = begin(root, { parentRunId: parent.run.id }), worker = activity(child);
  stage(worker, 'research', 'work');
  assert.equal(teamActivitySnapshot(parent.run.id).phase, 'work');
  finishRun(child.run.id, 'completed');
  assert.notEqual(teamActivitySnapshot(parent.run.id).phase, 'review', 'worker completion alone is not evidence of review');
  stage(recorder, 'returned-results', 'review');
  let graph = teamActivitySnapshot(parent.run.id);
  assert.equal(graph.phase, 'review'); assert.equal(graph.nodes[0].status, 'Reviewing results');
  stage(recorder, 'repair', 'work');
  graph = teamActivitySnapshot(parent.run.id);
  assert.equal(graph.phase, 'work'); assert.notEqual(graph.nodes[0].status, 'Reviewing results');
  stage(recorder, 'verification', 'review');
  assert.equal(teamActivitySnapshot(parent.run.id).phase, 'review');
  finishRun(parent.run.id, 'completed');
  graph = teamActivitySnapshot(parent.run.id);
  assert.equal(graph.phase, 'done'); assert.equal(graph.phaseStatus, 'Run completed'); assert.equal(graph.running, false);
  const single = begin(root), singleRecorder = activity(single);
  stage(singleRecorder, 'verify-without-a-worker', 'review');
  assert.equal(teamActivitySnapshot(single.run.id).phase, 'review');
});

test('one reviewer does not hide another active worker in the overall stage', () => {
  const root = setup(), parent = begin(root), recorder = activity(parent);
  stage(recorder, 'delegating', 'assign');
  const review = begin(root, { parentRunId: parent.run.id }), work = begin(root, { parentRunId: parent.run.id });
  stage(activity(review), 'checking', 'review'); stage(activity(work), 'implementing', 'work');
  assert.equal(teamActivitySnapshot(parent.run.id).phase, 'work');
  finishRun(work.run.id, 'completed');
  assert.equal(teamActivitySnapshot(parent.run.id).phase, 'review');
  stage(recorder, 'parent-repair', 'work');
  assert.equal(teamActivitySnapshot(parent.run.id).phase, 'work');
});

test('Stop and every unsuccessful outcome clear the active stage without claiming Done', () => {
  const root = setup();
  for (const outcome of ['stopped', 'failed', 'interrupted', 'budget_exhausted', 'needs_review']) {
    const entry = begin(root), recorder = activity(entry);
    stage(recorder, 'review', 'review');
    db().prepare('UPDATE runs SET cancel_requested=? WHERE id=?').run(Date.now(), entry.run.id);
    let graph = teamActivitySnapshot(entry.run.id);
    assert.equal(graph.phase, null); assert.equal(graph.phaseStatus, 'Stop accepted · finishing cleanup');
    finishRun(entry.run.id, outcome);
    graph = teamActivitySnapshot(entry.run.id);
    assert.equal(graph.phase, null); assert.equal(graph.running, false);
    assert.equal(graph.phaseStatus, graph.nodes[0].status);
  }
});

test('legacy activity has a conservative fallback and a completed root cannot conceal a running child', () => {
  const root = setup(), parent = begin(root), child = begin(root, { parentRunId: parent.run.id });
  db().prepare('INSERT INTO run_activity(run_id,phase,phase_since,last_signal,step_label) VALUES (?,?,?,?,?)')
    .run(parent.run.id, 'model_output', Date.now(), Date.now(), '');
  finishRun(child.run.id, 'completed');
  assert.equal(teamActivitySnapshot(parent.run.id).phase, 'work');
  const orphan = begin(root, { parentRunId: parent.run.id });
  finishRun(parent.run.id, 'completed');
  const graph = teamActivitySnapshot(parent.run.id);
  assert.equal(graph.phase, 'work'); assert.equal(graph.running, true);
  assert.match(graph.phaseStatus, /Assigned work still running/);
  assert.equal(graph.nodes.find(node => node.id === orphan.run.id).state, 'working');
});

test('a single agent has no invented team; the graph is read-only and returns compact identity', async () => {
  const entry = begin(setup());
  const before = db().prepare('SELECT total_changes() AS n').get().n;
  const graph = teamActivitySnapshot(entry.run.id);
  assert.equal(graph.nodes.length, 1); assert.equal(graph.edges.length, 0); assert.equal(graph.nodes[0].role, 'Task owner');
  assert.equal(graph.nodes[0].bot.instructions, undefined); assert.equal(graph.phase, 'intake');
  assert.equal(db().prepare('SELECT total_changes() AS n').get().n, before);
  assert.equal((await GET(new Request('http://localhost'), { params: Promise.resolve({ id: entry.run.id }) })).status, 200);
  assert.equal((await GET(new Request('http://localhost'), { params: Promise.resolve({ id: 'missing' }) })).status, 404);
});

test('actual workers, approval and Stop are shown without converting child completion into parent completion', () => {
  const root = setup(), parent = begin(root), child = begin(root, { parentRunId: parent.run.id });
  let graph = teamActivitySnapshot(parent.run.id);
  assert.equal(graph.nodes.length, 2); assert.equal(graph.nodes[0].status, 'Coordinating');
  assert.equal(graph.edges[0].from, parent.run.id); assert.equal(graph.edges[0].to, child.run.id);
  db().prepare("INSERT INTO task_approvals VALUES (?,?,?,?,?,?,'pending',?,?,NULL,NULL,'')").run('approval', child.run.id, taskContext(child.run.id).taskId, '{}', 'digest', 'binding', Date.now(), Date.now() + 60000);
  graph = teamActivitySnapshot(parent.run.id); assert.equal(graph.nodes[1].status, 'Waiting for your approval');
  db().prepare('UPDATE runs SET cancel_requested=? WHERE id=?').run(Date.now(), child.run.id);
  assert.equal(teamActivitySnapshot(parent.run.id).nodes[1].status, 'Stop accepted · finishing cleanup');
  db().prepare('UPDATE runs SET cancel_requested=NULL WHERE id=?').run(child.run.id);
  finishRun(child.run.id, 'completed');
  graph = teamActivitySnapshot(parent.run.id); assert.equal(graph.nodes[1].state, 'completed'); assert.equal(graph.running, true); assert.notEqual(graph.phase, 'done');
  assert.equal(graph.edges.filter(edge => edge.kind === 'context').length, 0, 'completion alone is not delivery');
  const payload = { workers: [{ runId: child.run.id }] }, delivery = message(parent, 'delegate_tasks', payload);
  recordRunContext(parent.run.id, delivery.id, 'delegate_tasks', payload);
  recordRunContext(parent.run.id, delivery.id, 'delegate_tasks', payload);
  graph = teamActivitySnapshot(parent.run.id); assert.equal(graph.edges.filter(edge => edge.label === 'Result delivered').length, 1);
  finishRun(parent.run.id, 'stopped'); graph = teamActivitySnapshot(parent.run.id); assert.equal(graph.running, false); assert.notEqual(graph.phase, 'done');
});

test('retrieved context points to its recorded author, stores no content, deduplicates and follows deletion', () => {
  const root = setup(), receiver = begin(root), sourceChat = createConversation('Other chat');
  const author = { id: 'einstein', name: 'Einstein', avatar: 'E', color: '#aabbcc', instructions: 'PRIVATE PROFILE' };
  const source = addMessage(sourceChat.id, 'assistant', 'PRIVATE CONTEXT', { botSnapshot: JSON.stringify(author) });
  const payload = { matches: [{ id: source.id }, { id: source.id }, { id: 'nonexistent' }] };
  const delivery = message(receiver, 'session_search', payload);
  recordRunContext(receiver.run.id, delivery.id, 'session_search', payload);
  recordRunContext(receiver.run.id, delivery.id, 'session_search', payload);
  const graph = teamActivitySnapshot(receiver.run.id);
  assert.equal(graph.nodes.length, 2); assert.equal(graph.nodes[1].bot.name, 'Einstein'); assert.equal(graph.nodes[1].state, 'source'); assert.equal(graph.nodes[1].conversationId, sourceChat.id);
  assert.equal(graph.edges.length, 1); assert.equal(graph.edges[0].label, 'Context retrieved');
  assert.ok(!JSON.stringify(graph).includes('PRIVATE')); assert.ok(!JSON.stringify(db().prepare('SELECT * FROM run_context_events').all()).includes('PRIVATE'));
  db().prepare('DELETE FROM messages WHERE id=?').run(source.id);
  assert.equal(teamActivitySnapshot(receiver.run.id).nodes.length, 1);
});

test('failed tools, unrelated child ids and another run’s delivery cannot create collaboration edges', () => {
  const root = setup(), parent = begin(root), unrelated = begin(root);
  const payload = { runId: unrelated.run.id };
  const delivery = message(parent, 'dispatch_coding_worker', payload);
  recordRunContext(parent.run.id, delivery.id, 'dispatch_coding_worker', payload);
  recordRunContext(unrelated.run.id, delivery.id, 'dispatch_coding_worker', { runId: parent.run.id });
  const source = addMessage(unrelated.run.conversation_id, 'assistant', 'Evidence', { runId: unrelated.run.id });
  const failed = message(parent, 'session_search', { matches: [{ id: source.id }] }, 'error');
  recordRunContext(parent.run.id, failed.id, 'session_search', { matches: [{ id: source.id }] });
  assert.equal(db().prepare('SELECT count(*) AS n FROM run_context_events').get().n, 0);
});

test('Continue excludes previous workers and a recorded speaker transfer updates the current owner', () => {
  const root = setup(), first = begin(root), child = begin(root, { parentRunId: first.run.id });
  finishRun(child.run.id, 'failed'); finishRun(first.run.id, 'stopped'); first.dispose();
  const next = begin(root, { resume: true }, { id: first.run.conversation_id });
  addMessage(next.run.conversation_id, 'assistant', '', { runId: next.run.id, botSnapshot: JSON.stringify({ id: 'mia', name: 'Mia', avatar: 'M', color: '#aa88ff' }) });
  const graph = teamActivitySnapshot(next.run.id);
  assert.equal(graph.nodes.length, 1); assert.equal(graph.nodes[0].bot.name, 'Mia'); assert.match(graph.nodes[0].detail, /Task transferred/);
});
