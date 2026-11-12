import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { closeDb, createConversation, db, finishRun, getRun } from '../lib/storage/db.ts';
import { beginRun, stopRun } from '../lib/agent/runs.ts';
import { startRunActivity } from '../lib/agent/runActivity.ts';
import { attemptActivities } from '../lib/agent/attemptActivity.ts';
import { teamActivitySnapshot } from '../lib/team/teamActivitySnapshot.ts';
import { GET } from '../app/api/conversations/route.ts';
import { taskContext } from '../lib/team/taskCoordinator.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';
const original = { ...process.env }, entries = [], cleanups = [];
afterEach(() => {
  for (const entry of entries.splice(0).reverse()) { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); }
  closeDb(); for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
});
function fixture() {
  const temp = tempWorkspace(); cleanups.push(temp.cleanup); useProvider('http://127.0.0.1:1/v1', { AGENT_WORKSPACE: temp.path });
  const add = parent => { const chat = createConversation('Activity family'); const entry = beginRun(chat.id, temp.path, 'test', 'unused', undefined, parent ? { parentRunId: parent.run.id } : undefined); entries.push(entry); return entry; };
  return { add, root: add() };
}
function phase(entry, value) {
  const recording = startRunActivity(entry.run.id);
  recording.recorder.event({ type: 'stage', id: 'phase', state: 'active', label: value, taskPhase: value }); recording.close();
}
test('whole current-attempt family determines truth beyond the 64-card cap; active and latest cards remain visible', async () => {
  const { add, root } = fixture(), oldest = add(root); phase(oldest, 'work');
  for (let index = 0; index < 70; index++) { const ended = add(root); finishRun(ended.run.id, 'completed'); ended.dispose(); }
  const latest = add(root); phase(latest, 'review'); phase(root, 'review');
  db().prepare("INSERT INTO task_approvals(id,run_id,task_id,request,action_digest,actor_binding,state,created,expires) VALUES (?,?,?,?,?,?,'pending',?,?)")
    .run('activity-approval', oldest.run.id, taskContext(oldest.run.id).taskId, '{}', 'fixture', 'fixture', Date.now(), Date.now() + 60000);
  const snapshot = teamActivitySnapshot(root.run.id), aggregate = attemptActivities([root.run.id]).get(root.run.id);
  assert.equal(aggregate.totalRuns, 73); assert.equal(aggregate.activeRuns, 3); assert.equal(aggregate.phase, 'work');
  assert.equal(aggregate.pendingApprovals, 1); assert.equal(snapshot.nodes.length, 64); assert.equal(snapshot.limited, true);
  assert.ok(snapshot.nodes.some(node => node.id === oldest.run.id)); assert.ok(snapshot.nodes.some(node => node.id === latest.run.id));
  assert.deepEqual(snapshot.activity, aggregate);
  const overview = (await (await GET()).json()).conversations.find(chat => chat.id === root.run.conversation_id);
  assert.deepEqual(overview.activity, aggregate); assert.equal(overview.awaitingApproval, true);
  stopRun(root.run.id);
  const stopping = teamActivitySnapshot(root.run.id);
  assert.equal(stopping.phase, null); assert.equal(stopping.activity.pendingApprovals, 0); assert.match(stopping.phaseStatus, /Stop accepted.*cleanup/);
  assert.equal(getRun(root.run.id).status, 'running', 'Pending cleanup is a projection, not a premature terminal write.');
  assert.ok(stopping.nodes.filter(node => node.ended === null).every(node => node.state === 'stopped'));
});
test('an active descendant cannot disappear behind a terminal parent or leak into a later attempt', () => {
  const { add, root } = fixture(), child = add(root); phase(child, 'work');
  finishRun(root.run.id, 'completed'); root.dispose();
  const pending = teamActivitySnapshot(root.run.id);
  assert.equal(pending.running, true); assert.notEqual(pending.phase, 'done'); assert.match(pending.phaseStatus, /still running/);
  finishRun(child.run.id, 'completed'); child.dispose();
  const next = beginRun(root.run.conversation_id, root.run.workspace, 'test', 'unused', undefined, { resume: true }); entries.push(next);
  const current = attemptActivities([next.run.id]).get(next.run.id);
  assert.equal(current.totalRuns, 1); assert.equal(current.phase, 'intake');
  assert.equal(teamActivitySnapshot(root.run.id).phase, 'done');
});

test('stopping one assignment does not claim that its working coordinator has stopped', () => {
  const { add, root } = fixture(), child = add(root); phase(root, 'review'); phase(child, 'work');
  stopRun(child.run.id);
  const activity = attemptActivities([root.run.id]).get(root.run.id);
  assert.equal(activity.running, true); assert.equal(activity.stopping, false); assert.equal(activity.stoppingRuns, 1);
  assert.equal(activity.phase, 'review'); assert.equal(activity.phaseStatus, 'Reviewing results');
});
