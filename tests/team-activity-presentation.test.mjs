import test from 'node:test';
import assert from 'node:assert/strict';
import { teamActivityPresentation } from '../lib/client/teamActivityPresentation.ts';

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

test('sequential assignments share one stable card without losing previous outcomes', () => {
  const before = graph([worker('old', 'picaso', 1, 'Limit reached', 2)]);
  const snapshot = graph([...before.nodes.slice(1), worker('retry', 'picaso', 3)]);
  const original = structuredClone(snapshot), result = teamActivityPresentation(snapshot);
  assert.deepEqual(snapshot, original, 'presentation never changes the recorded graph');
  assert.equal(result.nodes.length, 2);
  const card = result.nodes[1];
  assert.equal(card.id, teamActivityPresentation(before).nodes[1].id, 'selection and map position stay stable');
  assert.equal(card.runId, 'retry'); assert.equal(card.conversationId, 'chat:retry'); assert.equal(card.status, 'Responding');
  assert.deepEqual(card.assignments.map(item => [item.runId, item.conversationId, item.status]), [['old', 'chat:old', 'Limit reached'], ['retry', 'chat:retry', 'Responding']]);
  assert.equal(card.assignmentSummary, '1 active · 1 needs attention');
  assert.equal(result.edges.length, 1); assert.equal(result.edges[0].to, 'agent:picaso');
});

test('one visible arrow preserves each distinct delivery and assignment when repeated runs share a card', () => {
  const children = [worker('new', 'mia', 30), worker('old', 'mia', 10)];
  const old = graph(children);
  assert.equal(teamActivityPresentation(old).edges[0].signals, undefined, 'legacy snapshots do not invent events');
  const result = (from, signals) => ({ id: 'result:' + from, from, to: 'root', kind: 'context', label: 'Result delivered', signals });
  const batch = { id: 'delivery', at: 40 };
  const earlier = { id: 'previous', at: 20 };
  const snapshot = graph(children, [
    result('new', [batch]), result('old', [earlier, batch]),
    { id: 'board', from: 'old', to: 'root', kind: 'context', label: 'Notes read', signals: [{ id: 'read', at: 22 }] },
  ]);
  children.forEach((child, i) => { snapshot.edges[i].signals = [{ id: child.id, at: child.started }]; });
  const original = structuredClone(snapshot);
  const view = teamActivityPresentation(snapshot);
  assert.deepEqual(view.edges.map(edge => [edge.from, edge.to, edge.label, edge.signals]), [
    ['root', 'agent:mia', 'Assigned task', [{ id: 'old', at: 10 }, { id: 'new', at: 30 }]],
    ['agent:mia', 'root', 'Result delivered', [earlier, batch]],
    ['agent:mia', 'root', 'Notes read', [{ id: 'read', at: 22 }]],
  ]);
  assert.deepEqual(snapshot, original, 'grouping links leaves the original signals untouched');
  snapshot.edges.reverse();
  assert.deepEqual(teamActivityPresentation(snapshot).edges.find(edge => edge.label === 'Result delivered').signals, [earlier, batch]);
});

test('all assignment history survives remapped context edges, including same-bot context', () => {
  const snapshot = graph([worker('a', 'picaso', 1, 'Limit reached', 2), worker('b', 'picaso', 3, 'Limit reached', 4), worker('c', 'picaso', 5), worker('other', 'einstein', 1)], [
    { id: 'context:a', from: 'other', to: 'a', kind: 'context', label: 'Context retrieved' },
    { id: 'context:b', from: 'other', to: 'b', kind: 'context', label: 'Context retrieved' },
    { id: 'context:c', from: 'a', to: 'c', kind: 'context', label: 'Context retrieved' },
  ]);
  const result = teamActivityPresentation(snapshot);
  assert.equal(result.nodes.length, 3); assert.equal(result.nodes[1].runId, 'c');
  assert.deepEqual(result.nodes[1].assignments.map(attempt => attempt.runId), ['a', 'b', 'c']);
  assert.deepEqual(result.nodes[1].assignments[2].contextSources, [{ id: 'a', name: 'picaso', label: 'Context retrieved' }]);
  assert.equal(result.edges.filter(edge => edge.kind === 'context').length, 1);
  assert.ok(result.edges.every(edge => edge.from !== edge.to && result.nodes.some(node => node.id === edge.from) && result.nodes.some(node => node.id === edge.to)));
});

test('concurrent assignments and different assigning bots are grouped without hiding provenance', () => {
  const concurrent = teamActivityPresentation(graph([worker('a', 'picaso', 1), worker('b', 'picaso', 3)]));
  assert.equal(concurrent.nodes.length, 2); assert.equal(concurrent.nodes[1].status, '2 assignments active');
  assert.equal(concurrent.nodes[1].ended, null);
  const separateOwners = graph([worker('a', 'picaso', 1, 'Limit reached', 2), worker('b', 'picaso', 3)]);
  separateOwners.edges[1].from = 'a';
  const card = teamActivityPresentation(separateOwners).nodes[1];
  assert.equal(card.assignments.length, 2);
  assert.deepEqual(card.assignments.map(item => item.assignedBy), [[{ id: 'root', name: 'spark' }], [{ id: 'a', name: 'picaso' }]]);
});

test('the recorded Einstein consultation pair shows attention and preserves the completed first review', () => {
  const first = { ...worker('mvzultxuk11nbt', 'reviewer', 1, 'Run completed', 2), state: 'completed', task: 'Usability review of nocturne-demo' };
  const second = { ...worker('mvzupnjoa2b77y', 'reviewer', 3, 'Needs attention', 4), task: 'Usability review of relay-test coffee demo', error: 'Delegated workers may only read and search.' };
  const result = teamActivityPresentation({ ...graph([first, second]), running: false, phase: null, phaseStatus: 'Needs attention' });
  const card = result.nodes[1];
  assert.equal(card.state, 'attention'); assert.equal(card.status, 'Needs attention');
  assert.equal(card.assignmentSummary, '1 completed · 1 needs attention');
  assert.equal(card.assignments[0].status, 'Run completed'); assert.equal(card.assignments[1].error, second.error);
  assert.equal(card.runId, second.id); assert.equal(result.phase, null); assert.equal(result.phaseStatus, 'Needs attention');
});

test('a later completed assignment does not erase an earlier failed one; mixed stopped work is not all-complete', () => {
  const completed = { ...worker('done', 'reviewer', 4, 'Run completed', 5), state: 'completed' };
  const failed = worker('failed', 'reviewer', 1, 'Run failed', 2);
  const attention = teamActivityPresentation(graph([failed, completed])).nodes[1];
  assert.equal(attention.state, 'attention'); assert.equal(attention.runId, 'failed');
  const stopped = { ...failed, state: 'stopped', status: 'Stopped' };
  const mixed = teamActivityPresentation(graph([stopped, completed])).nodes[1];
  assert.equal(mixed.state, 'stopped'); assert.equal(mixed.assignmentSummary, '1 completed · 1 stopped');
  const complete = teamActivityPresentation(graph([{ ...completed, id: 'done-before', started: 1 }, completed])).nodes[1];
  assert.equal(complete.state, 'completed'); assert.equal(complete.status, 'Assignments completed');
});

test('pending human approval remains visible beside active work and previous failed assignments', () => {
  const pending = { ...worker('approval', 'reviewer', 3), state: 'attention', status: 'Waiting for your approval' };
  const card = teamActivityPresentation(graph([worker('failed', 'reviewer', 1, 'Run failed', 2), worker('active', 'reviewer', 4), pending])).nodes[1];
  assert.equal(card.state, 'attention'); assert.equal(card.status, 'Waiting for your approval');
  assert.equal(card.runId, 'approval'); assert.equal(card.assignmentSummary, '2 active · 1 needs attention');
});

test('grouping retains accepted Stop and unfinished cleanup instead of claiming all assignments ended', () => {
  const completed = { ...worker('done', 'reviewer', 1, 'Run completed', 2), state: 'completed' };
  const stopping = { ...worker('cleanup', 'reviewer', 3, 'Stop accepted · finishing cleanup'), state: 'stopped' };
  const card = teamActivityPresentation(graph([completed, stopping])).nodes[1];
  assert.equal(card.state, 'stopped'); assert.equal(card.status, 'Stop accepted · finishing cleanup');
  assert.equal(card.ended, null); assert.equal(card.runId, 'cleanup');
  const stillWorking = teamActivityPresentation(graph([completed, stopping, worker('active', 'reviewer', 4)])).nodes[1];
  assert.equal(stillWorking.state, 'working'); assert.equal(stillWorking.status, 'Responding');
});

test('distinct bot IDs do not merge merely because their display names match; retrieved sources stay context', () => {
  const a = worker('a', 'one', 1), b = worker('b', 'two', 2);
  a.bot.name = b.bot.name = 'Einstein';
  assert.equal(teamActivityPresentation(graph([a, b])).nodes.length, 3);
  const source = { ...worker('history', 'one', 0), state: 'source', role: 'From another chat', started: null, ended: null };
  const result = teamActivityPresentation(graph([a, source]));
  assert.equal(result.nodes.length, 3); assert.equal(result.nodes[2].state, 'source');
});

test('the orchestrator retains root identity when the same bot also receives worker assignments', () => {
  const result = teamActivityPresentation(graph([{ ...worker('self-worker', 'spark', 2), role: 'Implementation' }, worker('consult', 'einstein', 3)]));
  assert.equal(result.nodes.length, 2);
  const root = result.nodes[0];
  assert.equal(root.id, 'root'); assert.equal(root.runId, 'root'); assert.equal(root.role, 'Orchestrator');
  assert.deepEqual(root.assignments.map(item => item.role), ['Orchestrator', 'Implementation']);
  assert.equal(result.edges.length, 1); assert.equal(result.edges[0].from, 'root');
});

test('different roles remain distinct assignments under one bot, without inventing a retry relationship', () => {
  const result = teamActivityPresentation(graph([worker('review', 'same', 1), { ...worker('code', 'same', 2), role: 'Implementation' }]));
  assert.equal(result.nodes.length, 2); assert.equal(result.nodes[1].role, 'Multiple roles');
  assert.deepEqual(result.nodes[1].assignments.map(item => item.role), ['Consultation', 'Implementation']);
  assert.equal(result.nodes[1].previousAttempts, undefined);
});

// The card of each bot lists the delegated runs it received, and the card of a bot whose runs started others counts
// them: whether an agent has subagents, how many, and what they are doing.
test('a card lists the delegated runs of its bot, the ones that need the user or are working first', () => {
  const done = { ...worker('done', 'elon', 1, 'Run completed', 2), state: 'completed', work: 'read' };
  const working = { ...worker('tests', 'elon', 3, 'Running a command'), work: 'commands' };
  const approval = { ...worker('build', 'elon', 2, 'Waiting for your approval'), state: 'attention', work: 'commands' };
  const single = { ...worker('notes', 'mia', 4, 'Waiting for its turn'), work: 'files' };
  const result = teamActivityPresentation(graph([done, working, approval, single]));
  const [root, elon, mia] = result.nodes;
  assert.deepEqual(elon.tasks.map(task => [task.id, task.work, task.status]),
    [['build', 'commands', 'Waiting for your approval'], ['tests', 'commands', 'Running a command'], ['done', 'read', 'Run completed']]);
  assert.deepEqual(mia.tasks.map(task => [task.id, task.work]), [['notes', 'files']], 'a bot with one delegated run lists it too');
  assert.equal(root.tasks, undefined, "the task's own run is not a row of its card");
  assert.equal(root.subagents, '4 subagents · 2 working · 1 waiting for approval · 1 done');
  assert.equal(elon.subagents, undefined, 'a bot whose runs started nothing has no count');
  assert.equal(elon.assignmentSummary, '2 active · 1 completed', 'the counts of its own assignments are as before');
});

test('the count covers a copy of the owner and every way a run can have ended, and a source card has neither', () => {
  const copy = worker('copy', 'spark', 2);
  const failed = worker('failed', 'elon', 1, 'Run failed', 2), stopped = { ...worker('stopped', 'elon', 3, 'Stopped', 4), state: 'stopped' };
  const source = { ...worker('history', 'elon', 0), state: 'source', role: 'From another chat', started: null, ended: null };
  const result = teamActivityPresentation(graph([copy, failed, stopped, source]));
  const root = result.nodes[0];
  assert.equal(root.subagents, '3 subagents · 1 working · 1 needs attention · 1 stopped');
  assert.deepEqual(root.tasks.map(task => task.id), ['copy'], 'a copy of the owner is a row of the owner\'s card, the root run is not');
  const card = result.nodes.find(node => node.state === 'source');
  assert.deepEqual([card.tasks, card.subagents], [undefined, undefined]);
  assert.equal(teamActivityPresentation(graph([])).nodes[0].subagents, undefined, 'an agent working alone has no subagents');
  assert.equal(teamActivityPresentation(graph([worker('one', 'elon', 1)])).nodes[0].subagents, '1 subagent · 1 working');
});

test('a worker that delegates is counted on its own card, not on the owner\'s', () => {
  const snapshot = graph([worker('lead', 'elon', 1), worker('helper', 'mia', 2)]);
  snapshot.edges[1].from = 'lead';
  const [root, lead] = teamActivityPresentation(snapshot).nodes;
  assert.equal(root.subagents, '1 subagent · 1 working');
  assert.equal(lead.subagents, '1 subagent · 1 working');
});

test('a card names the model of the run it shows, and the label has only what is known', async () => {
  const { teamModelLabel } = await import('../lib/client/teamActivityPresentation.ts');
  assert.equal(teamModelLabel({ model: 'glm-5.3-flash', connection: 'GB300' }), 'glm-5.3-flash · GB300');
  assert.equal(teamModelLabel({ model: 'glm-5.3-flash' }), 'glm-5.3-flash');
  assert.equal(teamModelLabel({}), '', 'a retrieved source has no run and no model');
  const earlier = { ...worker('old', 'elon', 1, 'Run completed', 2), state: 'completed', model: 'small-model', connection: 'Local' };
  const current = { ...worker('new', 'elon', 3), model: 'glm-5.3-flash', connection: 'GB300' };
  const result = teamActivityPresentation(graph([earlier, current]));
  const card = result.nodes[1];
  assert.equal(teamModelLabel(card), 'glm-5.3-flash · GB300', 'the card shows the model of the run that is working');
  assert.deepEqual(card.assignments.map(teamModelLabel), ['small-model · Local', 'glm-5.3-flash · GB300'], 'each assignment keeps its own');
  assert.equal(teamModelLabel(result.nodes[0]), '', 'a run recorded without a model shows none');
});

test('the readers of a teammate that delegates have cards of their own, a level below its card', () => {
  // The run of 2026-12-15: Spark gave Einstein a task it may split and Mia a task of her own; Einstein gave two parts to
  // Mia and one to itself. One card per bot put Mia's three runs on one card and hid the second level of the tree.
  const lead = { ...worker('lead', 'einstein', 1, 'Coordinating'), work: 'read' }, own = { ...worker('own', 'mia', 1), work: 'files' };
  const readers = [{ ...worker('r1', 'mia', 2), work: 'read' }, { ...worker('r2', 'mia', 2), work: 'read' }, { ...worker('r3', 'einstein', 2), work: 'read' }];
  const snapshot = graph([lead, own, ...readers]);
  for (const edge of snapshot.edges) if (edge.to.startsWith('r')) edge.from = 'lead';
  const original = structuredClone(snapshot), result = teamActivityPresentation(snapshot);
  assert.deepEqual(snapshot, original, 'presentation never changes the recorded graph');
  assert.deepEqual(result.nodes.map(node => node.id), ['root', 'agent:einstein', 'agent:mia', 'agent:einstein>mia', 'agent:einstein>einstein']);
  const card = id => result.nodes.find(node => node.id === id);
  assert.equal(card('agent:einstein').runId, 'lead'); assert.equal(card('agent:einstein').assignments, undefined, 'the lead card is its one run');
  assert.equal(card('agent:einstein').subagents, '3 subagents · 3 working');
  assert.equal(card('agent:mia').runId, 'own'); assert.equal(card('agent:mia').assignments, undefined, 'her own task is not mixed with what she reads for Einstein');
  assert.deepEqual(card('agent:einstein>mia').assignments.map(item => item.runId), ['r1', 'r2']);
  assert.deepEqual(card('agent:einstein>mia').assignments[0].assignedBy, [{ id: 'lead', name: 'einstein' }]);
  assert.equal(card('agent:einstein>einstein').runId, 'r3');
  // The same bot stands on both levels, so a card of the lower one says whom it reads for in place of its role.
  assert.deepEqual(['agent:einstein', 'agent:mia', 'agent:einstein>mia', 'agent:einstein>einstein'].map(id => card(id).role),
    ['Consultation', 'Consultation', 'Reads for einstein', 'Reads a part for itself']);
  assert.equal(card('agent:einstein>mia').assignments[0].role, 'Consultation', 'the recorded role of each run is untouched');
  assert.deepEqual(result.edges.map(edge => `${edge.from}->${edge.to}`).sort(), ['agent:einstein->agent:einstein>einstein', 'agent:einstein->agent:einstein>mia',
    'root->agent:einstein', 'root->agent:mia']);
  // In the delegating teammate's own chat it is the task's run: its readers are one level, as an owner's teammates are.
  const inside = teamActivityPresentation({ ...snapshot, runId: 'lead', nodes: [lead, ...readers], edges: snapshot.edges.filter(edge => edge.from === 'lead') });
  assert.deepEqual(inside.nodes.map(node => node.id), ['lead', 'agent:mia']);
  assert.deepEqual(inside.nodes[0].tasks.map(task => task.runId), ['r3']);
  assert.ok(inside.nodes.every(node => node.role === 'Consultation'), 'there they are its teammates, as an owner\'s are: no card reads for another');
});

test('agent mode merges the same reader across leads and retains every delegated task, distinct signal and source', () => {
  const lead = { ...worker('lead', 'einstein', 1, 'Coordinating'), work: 'read' };
  const own = { ...worker('own', 'mia', 1), work: 'files' };
  const reader = { ...worker('reader', 'mia', 2, 'Done', 3), work: 'read', state: 'completed' };
  const again = { ...worker('again', 'mia', 5), work: 'read', state: 'attention', status: 'Waiting for your approval' };
  const self = { ...worker('self', 'einstein', 2), work: 'read' };
  const result = (from, at) => ({ id: 'result:' + from, from, to: 'lead', kind: 'context', label: 'Result delivered',
    signals: [{ id: 'delivery:' + from, at }] });
  const snapshot = graph([lead, own, reader, again, self]);
  for (const edge of snapshot.edges) {
    if (['reader', 'again', 'self'].includes(edge.to)) edge.from = 'lead';
    edge.signals = [{ id: edge.to, at: snapshot.nodes.find(node => node.id === edge.to).started }];
  }
  snapshot.edges.push(result('again', 8), result('reader', 4), result('self', 6));
  const before = structuredClone(snapshot);
  const tree = teamActivityPresentation(snapshot);
  assert.deepEqual(tree, teamActivityPresentation(snapshot, 'tasks'));
  assert.equal(tree.nodes.length, 5);
  const view = teamActivityPresentation(snapshot, 'agents');
  assert.deepEqual(view.nodes.map(node => node.id), ['root', 'agent:einstein', 'agent:mia']);
  const [spark, einstein, mia] = view.nodes;
  assert.equal(spark.subagents, '2 delegated tasks · 2 working');
  assert.equal(einstein.subagents, '3 delegated tasks · 1 working · 1 waiting for approval · 1 done');
  assert.deepEqual(einstein.tasks.map(node => node.id), ['self', 'lead']);
  assert.deepEqual(einstein.assignments[0].contextSources.map(source => source.id), ['again', 'reader', 'self']);
  assert.deepEqual(mia.tasks.map(node => node.id), ['again', 'own', 'reader']);
  assert.equal(mia.status, 'Waiting for your approval');
  assert.equal(mia.assignmentSummary, '2 active · 1 completed');
  assert.deepEqual(mia.assignments.map(task => task.assignedBy[0].id), ['root', 'lead', 'lead']);
  assert.deepEqual(view.edges.map(edge => [edge.from, edge.to, edge.label, edge.signals.map(signal => signal.id)]), [
    ['root', 'agent:einstein', 'Assigned task', ['lead']],
    ['root', 'agent:mia', 'Assigned task', ['own']],
    ['agent:einstein', 'agent:mia', 'Assigned task', ['reader', 'again']],
    ['agent:mia', 'agent:einstein', 'Result delivered', ['delivery:reader', 'delivery:again']],
  ]);
  assert.deepEqual(snapshot, before);
  assert.deepEqual(teamActivityPresentation(snapshot), tree, 'switching back restores the original map');
});

test('agent mode separates work from retrieved chats even if an earlier source precedes the working bot', () => {
  const history = (id, bot) => ({ ...worker(id, bot, 0), state: 'source', role: 'From another chat', status: 'Context retrieved',
    runId: null, started: null, lastSignal: null });
  const sources = [history('past1', 'mia'), history('past2', 'mia'), history('past3', 'archive'), history('past4', 'archive'),
    history('past5', 'spark'), history('past6', 'other')];
  const deliveries = sources.map((node, at) => ({ id: 'context:' + node.id, from: node.id, to: 'root', kind: 'context',
    label: 'Context retrieved', signals: [{ id: node.id, at }] }));
  const snapshot = graph([...sources, worker('now', 'mia', 8)], deliveries);
  const { nodes, edges } = teamActivityPresentation(snapshot, 'agents');
  assert.deepEqual(nodes.map(node => node.bot.id), ['spark', 'mia', 'archive', 'other']);
  const [owner, mia, archive, other] = nodes;
  assert.deepEqual(owner.sources.map(node => node.id), ['past5']);
  assert.equal(owner.runId, 'root');
  assert.equal(owner.subagents, '1 delegated task · 1 working');
  assert.deepEqual(mia.tasks.map(node => node.id), ['now']);
  assert.deepEqual(mia.sources.map(node => node.id), ['past1', 'past2']);
  assert.deepEqual([mia.runId, mia.state, mia.role, mia.started, mia.assignments], ['now', 'working', 'Consultation', 8, undefined]);
  assert.equal(archive.state, 'source');
  assert.deepEqual(archive.sources.map(node => node.conversationId), ['chat:past3', 'chat:past4']);
  assert.deepEqual([archive.runId, archive.started, archive.assignments, archive.tasks, archive.subagents], [null, null, undefined, undefined, undefined]);
  assert.equal(other.state, 'source');
  assert.equal(other.conversationId, 'chat:past6');
  assert.equal(other.sources, undefined);
  assert.equal(edges.length, 4);
  assert.ok(edges.every(edge => edge.from !== edge.to));
  assert.deepEqual(edges.find(edge => edge.from === mia.id).signals, [{ id: 'past1', at: 0 }, { id: 'past2', at: 1 }]);
  assert.equal(teamActivityPresentation(snapshot).nodes.length, 8);
});

test('agent mode reuses existing and previous owner points across handoffs, preserving distinct identities', () => {
  const sender = worker('sender', 'same-name-a', 1), other = worker('other', 'same-name-b', 2);
  sender.bot.name = other.bot.name = 'Reviewer';
  const previous = { id: 'prior', name: 'Owner', avatar: 'P', color: '#888888' };
  const snapshot = graph([{ ...sender, transferredFrom: previous }, { ...other, transferredFrom: previous }]);
  snapshot.nodes[0].transferredFrom = other.bot;
  const [owner, a, b] = teamActivityPresentation(snapshot, 'agents').nodes;
  assert.notEqual(a.id, b.id);
  assert.equal(owner.transferredFromId, b.id);
  assert.equal(a.transferredFromId, undefined);
  assert.equal(b.transferredFromId, 'previous:' + a.id);
  assert.ok(snapshot.nodes.every(node => node.transferredFromId === undefined));
  assert.ok(teamActivityPresentation(snapshot).nodes.every(node => node.transferredFromId === undefined));
});
