import test from 'node:test';
import assert from 'node:assert/strict';
import { teamActivityPresentation } from '../lib/teamActivityPresentation.ts';

function worker(id, botId, started, status = 'Responding', ended = null) {
  return { id, runId: id, conversationId: `chat:${id}`, bot: { id: botId, name: botId, avatar: 'X', color: '#999999' },
    role: 'Consultation', task: `Task ${id}`, state: ended === null ? 'working' : 'attention', status,
    started, ended, lastSignal: started, lastEvidence: null, detail: 'Recorded work' };
}
function graph(workers, extraEdges = []) {
  const root = { ...worker('root', 'spark', 0), role: 'Orchestrator' };
  return { runId: 'root', nodes: [root, ...workers], edges: [
    ...workers.filter(node => node.state !== 'source').map(node => ({ id: `assign:${node.id}`, from: 'root', to: node.id, kind: 'assignment', label: 'Assigned task' })), ...extraEdges],
    title: 'Task', running: true, checkedAt: 100, started: 0, ended: null, phase: 'work', limited: false };
}

test('sequential limit recovery replaces the original card, preserving its identity and previous chat', () => {
  const before = graph([worker('old', 'picaso', 1, 'Limit reached', 2)]);
  const snapshot = graph([...before.nodes.slice(1), worker('retry', 'picaso', 3)]);
  const original = structuredClone(snapshot), result = teamActivityPresentation(snapshot);
  assert.deepEqual(snapshot, original, 'presentation never changes the recorded graph');
  assert.equal(result.nodes.length, 2);
  const card = result.nodes[1];
  assert.equal(card.id, before.nodes[1].id, 'selection and map position stay stable');
  assert.equal(card.runId, 'retry'); assert.equal(card.conversationId, 'chat:retry'); assert.equal(card.status, 'Responding');
  assert.deepEqual(card.previousAttempts, [{ runId: 'old', conversationId: 'chat:old', task: 'Task old', status: 'Limit reached' }]);
  assert.equal(result.edges.length, 1); assert.equal(result.edges[0].to, 'old');
});

test('repeated limit recovery keeps the complete history and maps context edges without duplicates or self loops', () => {
  const snapshot = graph([worker('a', 'picaso', 1, 'Limit reached', 2), worker('b', 'picaso', 3, 'Limit reached', 4), worker('c', 'picaso', 5), worker('other', 'einstein', 1)], [
    { id: 'context:a', from: 'other', to: 'a', kind: 'context', label: 'Context retrieved' },
    { id: 'context:b', from: 'other', to: 'b', kind: 'context', label: 'Context retrieved' },
    { id: 'context:c', from: 'a', to: 'c', kind: 'context', label: 'Context retrieved' },
  ]);
  const result = teamActivityPresentation(snapshot);
  assert.equal(result.nodes.length, 3); assert.equal(result.nodes[1].runId, 'c');
  assert.deepEqual(result.nodes[1].previousAttempts.map(attempt => attempt.runId), ['a', 'b']);
  assert.equal(result.edges.filter(edge => edge.kind === 'context').length, 1);
  assert.ok(result.edges.every(edge => edge.from !== edge.to && result.nodes.some(node => node.id === edge.from) && result.nodes.some(node => node.id === edge.to)));
});

test('concurrent work, completed work, other owners and source chats remain separate', () => {
  const cases = [
    [worker('a', 'picaso', 1), worker('b', 'picaso', 3)],
    [worker('a', 'picaso', 1, 'Limit reached', 4), worker('b', 'picaso', 3)],
    [{ ...worker('a', 'picaso', 1, 'Run completed', 2), state: 'completed' }, worker('b', 'picaso', 3)],
    [worker('a', 'picaso', 1, 'Limit reached', 2), worker('b', 'einstein', 3)],
    [{ ...worker('a', 'picaso', 1, 'Limit reached', 2), state: 'source' }, worker('b', 'picaso', 3)],
  ];
  for (const nodes of cases) assert.equal(teamActivityPresentation(graph(nodes)).nodes.length, 3);
  const separateOwners = graph([worker('a', 'picaso', 1, 'Limit reached', 2), worker('b', 'picaso', 3)]);
  separateOwners.edges[1].from = 'a';
  assert.equal(teamActivityPresentation(separateOwners).nodes.length, 3);
});

test('ambiguous predecessors and different roles are not inferred to be retries', () => {
  const nodes = [worker('a', 'picaso', 1, 'Limit reached', 4), worker('b', 'picaso', 2, 'Limit reached', 5), worker('c', 'picaso', 6)];
  assert.equal(teamActivityPresentation(graph(nodes)).nodes.length, 4);
  const differentRole = graph([nodes[0], { ...nodes[2], role: 'Implementation' }]);
  assert.equal(teamActivityPresentation(differentRole).nodes.length, 3);
});
