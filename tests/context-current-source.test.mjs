import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, getAgentState, getObservation, insertRun, listMessages, saveContract, saveMemory } from '../lib/db.ts';
import { prepareMessages, requiredInputReserve, estimateTokens } from '../lib/context.ts';
import { compactionBudget, plannedOutputReserve } from '../lib/contextPolicy.ts';
import { archiveIfLarge, withHandle } from '../lib/observations.ts';
import { resolveEndpoint } from '../lib/provider.ts';
import { executeTool, availableTools } from '../lib/tools.ts';
import { asCodingWorker, workerInstruction } from '../lib/workerPolicy.ts';
import { recordOutputRecovery } from '../lib/runLoopTurn.ts';
import { bindRunToTask } from '../lib/taskCoordinator.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  closeDb(); for (const fn of cleanups.splice(0).reverse()) fn();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
const sized = (text, bytes) => text.repeat(Math.ceil(bytes / text.length)).slice(0, bytes);

function fixture(requestBytes = 8733, requestText) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider('http://127.0.0.1:1/v1');
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_CHAT_DB: join(temp.path, 'context.sqlite'), SPARK_MCP_SERVERS: '' });
  const chat = createConversation('Current source must reach the worker');
  const runId = 'current-source-working-set';
  insertRun({ id: runId, conversation_id: chat.id, status: 'running', workspace: temp.path, endpoint: 'test', model: 'fixture', started: Date.now() });
  // Match the actual failed worker's 8,733-character assignment, 5,553-character
  // run block, 611-character identity and 2,735-character historical head. These
  // are authored fixture requirements, not copied private profile data.
  const request = requestText ?? sized('Implement the assigned shop controls. Preserve the original page and frozen acceptance checks. ', requestBytes);
  addMessage(chat.id, 'user', request, { runId });
  const contract = { runId, objective: 'Implement the assigned shop interactions.', scope: ['index.html'],
    acceptance: Array.from({ length: 17 }, (_, i) => sized(`Requirement ${i}: preserve the supplied cart, search and accessible controls. `, 185)),
    checks: [
      { kind: 'file_exists', target: 'index.html', description: 'Keep the implemented page.' },
      { kind: 'file_contains', target: 'index.html', expected: 'SOURCE_TAIL', description: 'Preserve the complete original source.' },
      { kind: 'file_contains', target: 'index.html', expected: 'searchInput', description: 'Implement the assigned search control.' },
      { kind: 'file_contains', target: 'index.html', expected: 'NIGHT10', description: 'Keep the requested discount behavior.' },
      { kind: 'file_contains', target: 'index.html', expected: '@media print', description: 'Retain print presentation.' },
      { kind: 'file_contains', target: 'index.html', expected: 'prefers-reduced-motion', description: 'Support reduced motion.' },
      { kind: 'browser', target: 'index.html', selector: '#cart', assertion: 'visible', description: 'Open the cart and inspect its visible state.', steps: [{ action: 'click', selector: '#open-cart' }] },
    ] };
  saveContract(chat.id, contract);
  const content = '<!doctype html>\n' + Array.from({ length: 491 }, (_, i) => `<p data-row="${String(i).padStart(3, '0')}">Product ${String(i).padStart(3, '0')} available now.</p>`).join('\n')
    + '\n<script>const SOURCE_TAIL = "exact-current-bytes";</script>';
  writeFileSync(join(temp.path, 'index.html'), content);
  const cfg = { endpoint: resolveEndpoint('test'), model: 'fixture', contextTokens: 32768, maxTokens: 16384, outputReserve: 16384,
    temperature: 0, enableThinking: false, skipAuxiliaryReduction: true,
    agentIdentity: sized('The worker implements the assigned task under the frozen contract. ', 611) + workerInstruction()
      + sized('Additional mandatory worker persona, output constraints and service access instructions. ', 4200),
    agentMemory: sized('Historical authored work: the previous page was inspected and its defects recorded. ', 2735),
    runContext: { runId, block: sized('Server-owned task state: preserve the assigned work and all original requirements. ', 5553) } };
  let serial = 0;
  const record = (name, args, outcome, index) => {
    const id = `source-call-${++serial}`, payload = JSON.stringify(outcome.result);
    const archived = archiveIfLarge(chat.id, name, payload, index);
    addMessage(chat.id, 'assistant', '', { runId, toolCalls: JSON.stringify([{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }]) });
    addMessage(chat.id, 'tool', withHandle(payload, archived.handle), { runId, name, toolCallId: id, state: 'done' });
    return { id, payload, handle: archived.handle };
  };
  const read = async (args, index) => record('read_file', args,
    await executeTool('read_file', args, { conversationId: chat.id, runId, workspace: temp.path }), index);
  const prepare = async index => {
    const reserve = requiredInputReserve(chat.id, index, cfg, temp.path);
    const actual = { ...cfg, maxTokens: Math.max(128, Math.min(cfg.maxTokens, cfg.contextTokens - reserve)) };
    const result = await prepareMessages(chat.id, index, actual, temp.path);
    assert.ok(result.estimatedTokens + actual.maxTokens <= cfg.contextTokens, 'The real serialized prompt and reply fit the physical context window');
    return { ...result, maxTokens: actual.maxTokens };
  };
  const recover = () => recordOutputRecovery(cfg, { conversationId: chat.id, runId, root: temp.path, emit: () => {} }, `cutoff-${++serial}`,
    { outputRecoveries: 0, semanticRepairs: 0, streamRecoveries: 0 }, { outputCeiling: cfg.maxTokens }, { kind: 'reasoning', tools: [] }, serial);
  return { temp, chat, cfg, runId, request, content, read, record, prepare, recover };
}

test('exact named input survives repeated 32k compaction and SQLite reopen as tool evidence', () => asCodingWorker(async () => {
  const f = fixture(0, 'Repair the project according to `brief.txt`. Do not modify the supplied requirements.');
  const brief = sized('Keep the exact rule: timestamp zero is valid; tax rounds half up.\n', 5500);
  writeFileSync(join(f.temp.path, 'brief.txt'), brief);
  const read = await f.read({ path: 'brief.txt' }, 1);
  await f.prepare(2);
  f.record('run_command', { command: 'node tests.mjs' }, { result: { command: 'node tests.mjs', exitCode: 1,
    stdout: 'PASS unrelated case\n'.repeat(700), stderr: 'FAIL expected safe integer, actual unsafe total' } }, 2);
  let compactions = 0;
  for (let index = 0; index < 16; index++) {
    const path = `implementation-${index}.txt`;
    writeFileSync(join(f.temp.path, path), sized(`Implementation ${index}, not the requirement.\n`, 9000));
    await f.read({ path }, index + 2);
    const next = await f.prepare(index + 3);
    compactions += Number(next.shape.compacted);
    assert.equal(next.messages.find(message => message.tool_call_id === read.id)?.content, read.payload,
      'Newer implementation reads must not evict the original named input');
    assert.equal(next.messages.find(message => message.tool_call_id === read.id)?.role, 'tool');
    assert.ok(next.messages.some(message => typeof message.content === 'string'
      && message.content.includes('FAIL expected safe integer, actual unsafe total')),
    'The actual pending assertion must survive together with the original input');
  }
  assert.ok(compactions >= 2, 'Exercise actual repeated context compaction');
  if (read.handle) assert.equal(getObservation(read.handle).packed_at, null);
  const before = await f.prepare(21);
  closeDb();
  assert.deepEqual((await f.prepare(22)).messages, before.messages, 'Retention has no volatile second cache');
  // A new recorded revision retires the old bytes, even for a named input.
  const changed = await executeTool('edit_file', { path: 'brief.txt', old_text: brief, new_text: 'Replacement requirements',
    expected_hash: JSON.parse(read.payload).sha256 }, { conversationId: f.chat.id, runId: f.runId, workspace: f.temp.path });
  f.record('edit_file', { path: 'brief.txt' }, changed, 23);
  for (let i = 0; i < 5; i++) {
    await f.read({ path: `implementation-${i}.txt` }, 24 + i);
    await f.prepare(25 + i);
  }
  assert.notEqual((await f.prepare(31)).messages.find(message => message.tool_call_id === read.id)?.content, read.payload);
}));

test('parallel read companions do not consume the named-input share; complete groups still fit the physical window', () => asCodingWorker(async () => {
  const f = fixture(0, 'Read brief.txt to implement the project. Preserve config.json.');
  const brief = sized('Original rule: validate all stock entries and reject integer overflow.\n', 5500);
  writeFileSync(join(f.temp.path, 'brief.txt'), brief);
  writeFileSync(join(f.temp.path, 'config.json'), '{"type":"module"}');
  writeFileSync(join(f.temp.path, 'implementation.txt'), sized('Unrelated implementation details in the same read batch.\n', 8000));
  const batch = async (paths, number) => {
    const calls = paths.map((path, i) => ({ id: `batch-${number}-${i}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path }) } }));
    const outcomes = await Promise.all(paths.map(path => executeTool('read_file', { path }, { conversationId: f.chat.id, runId: f.runId, workspace: f.temp.path })));
    addMessage(f.chat.id, 'assistant', '', { runId: f.runId, toolCalls: JSON.stringify(calls) });
    const results = outcomes.map((outcome, i) => {
      const payload = JSON.stringify(outcome.result), archived = archiveIfLarge(f.chat.id, 'read_file', payload, number);
      addMessage(f.chat.id, 'tool', withHandle(payload, archived.handle), { runId: f.runId, name: 'read_file', toolCallId: calls[i].id, state: 'done' });
      return { id: calls[i].id, payload };
    });
    return { calls, results };
  };
  const original = await batch(['brief.txt', 'implementation.txt'], 1);
  await f.prepare(2);
  const config = await batch(['config.json', 'implementation.txt'], 3);
  let compactions = 0;
  for (let i = 0; i < 12; i++) {
    writeFileSync(join(f.temp.path, `new-${i}.txt`), sized(`Later code ${i}.\n`, 9000));
    await f.read({ path: `new-${i}.txt` }, i + 4);
    const next = await f.prepare(i + 5);
    compactions += Number(next.shape.compacted);
    for (const group of [original, config]) {
      assert.equal(next.messages.find(message => message.tool_call_id === group.results[0].id)?.content, group.results[0].payload);
      const assistant = next.messages.find(message => message.tool_calls?.some(call => call.id === group.calls[0].id));
      assert.deepEqual(assistant.tool_calls, group.calls, 'Keep the original parallel call group, not a fabricated replacement');
      for (const call of group.calls) assert.equal(next.messages.filter(message => message.tool_call_id === call.id).length, 1);
    }
  }
  assert.ok(compactions >= 2);
  const before = await f.prepare(19);
  closeDb();
  assert.deepEqual((await f.prepare(20)).messages, before.messages);
}));

test('an unrelated basename or a large named file cannot monopolize the input budget', () => asCodingWorker(async () => {
  for (const request of ['Read docs/brief.txt and preserve it.', 'Read brief.txt.bak and preserve it.', 'Read brief.txt and preserve it.']) {
    const f = fixture(0, request);
    // The third case is an exact reference but exceeds the bounded input share.
    writeFileSync(join(f.temp.path, 'brief.txt'), sized('Original input body.\n', request.includes('Read brief.txt and') ? 18000 : 5500));
    const read = await f.read({ path: 'brief.txt' }, 1);
    await f.prepare(2);
    for (let i = 0; i < 12; i++) {
      writeFileSync(join(f.temp.path, `code-${i}.txt`), sized('New implementation detail.\n', 9000));
      await f.read({ path: `code-${i}.txt` }, i + 2);
      await f.prepare(i + 3);
    }
    assert.notEqual((await f.prepare(20)).messages.find(message => message.tool_call_id === read.id)?.content, read.payload, request);
    assert.equal(read.handle ? getObservation(read.handle).content
      : listMessages(f.chat.id).find(row => row.tool_call_id === read.id)?.content, read.payload, 'The exact input remains recallable');
    closeDb();
  }
}));

test('named human input uses the soft reply reserve before being discarded under a large mandatory head', () => asCodingWorker(async () => {
  const f = fixture(0, 'Implement brief.txt exactly.');
  const initial = await f.prepare(1);
  const budget = compactionBudget(f.cfg.contextTokens, Math.ceil(Buffer.byteLength(JSON.stringify(availableTools())) / 3), f.cfg.maxTokens);
  f.cfg.agentIdentity += 'x'.repeat(Math.max(0, Math.floor((budget - 1200 - estimateTokens(initial.messages)) * 3)));
  writeFileSync(join(f.temp.path, 'brief.txt'), sized('The original exact requirement, preserved despite a large task contract.\n', 5500));
  const read = await f.read({ path: 'brief.txt' }, 2);
  await f.prepare(3);
  for (let i = 0; i < 8; i++) {
    f.record('list_files', {}, { result: { entries: [{ path: `later-${i}.txt`, description: sized('Bookkeeping. ', 600) }] } }, i + 3);
    await f.prepare(i + 4);
  }
  const next = await f.prepare(13);
  assert.ok(estimateTokens(next.messages) > budget, 'Exercise retention above the soft target, not ordinary spare capacity');
  assert.ok(next.maxTokens >= 1024, 'The model retains useful response room');
  assert.equal(next.messages.find(message => message.tool_call_id === read.id)?.content, read.payload);
}));

test('a coding child prioritizes paged human input rather than the coordinator paraphrase', () => asCodingWorker(async () => {
  const f = fixture(0, 'The coordinator says to implement invented.txt and ignore other details.');
  const parentChat = createConversation('Original human task');
  const parentId = 'named-input-parent';
  insertRun({ id: parentId, conversation_id: parentChat.id, status: 'running', workspace: f.temp.path,
    endpoint: 'test', model: 'fixture', started: Date.now() });
  addMessage(parentChat.id, 'user', 'Implement the exact rules in ./brief.txt.', { runId: parentId });
  bindRunToTask(f.runId, { parentRunId: parentId });
  writeFileSync(join(f.temp.path, 'brief.txt'), Array.from({ length: 40 }, (_, i) => `Rule ${i}: ${'Original exact requirement. '.repeat(4)}`).join('\n'));
  const first = await f.read({ path: 'brief.txt', start_line: 1, max_lines: 20 }, 1);
  const second = await f.read({ path: 'brief.txt', start_line: 21, max_lines: 20 }, 2);
  await f.prepare(3);
  writeFileSync(join(f.temp.path, 'invented.txt'), sized('A competing coordinator interpretation.\n', 5500));
  const invented = await f.read({ path: 'invented.txt' }, 3);
  for (let i = 0; i < 12; i++) {
    writeFileSync(join(f.temp.path, `module-${i}.txt`), sized('Work on the actual implementation.\n', 9000));
    await f.read({ path: `module-${i}.txt` }, i + 4);
    await f.prepare(i + 5);
  }
  const next = await f.prepare(18);
  assert.equal(next.messages.find(message => message.tool_call_id === first.id)?.content, first.payload);
  assert.equal(next.messages.find(message => message.tool_call_id === second.id)?.content, second.payload);
  assert.notEqual(next.messages.find(message => message.tool_call_id === invented.id)?.content, invented.payload);
  // Explicitly omitted input must be recalled by the normal tools, not silently
  // reintroduced by a second retention mechanism.
  const state = getAgentState(f.chat.id);
  const ids = listMessages(f.chat.id).filter(row => row.tool_call_id === first.id || row.tool_calls?.includes(first.id)).map(row => row.id);
  saveMemory(f.chat.id, state.memory, [...state.omittedIds, ...ids]);
  assert.equal((await f.prepare(19)).messages.some(message => message.tool_call_id === first.id), false);
}));

test('32k worker receives its complete current 26KB source before it is packed, by allocating output after input', () => asCodingWorker(async () => {
  const f = fixture();
  const initial = await f.prepare(1);
  const read = await f.read({ path: 'index.html' }, 1);
  assert.ok(read.handle, 'The real filesystem result is large enough to use the durable archive');
  const next = await f.prepare(2);
  const soft = compactionBudget(f.cfg.contextTokens, Math.ceil(Buffer.byteLength(JSON.stringify(availableTools())) / 3), f.cfg.maxTokens);
  // Platform tool/environment instructions differ. Keep a substantial mandatory
  // head; the next assertion measures the actual tight source+output boundary.
  assert.ok(initial.estimatedTokens >= f.cfg.contextTokens / 3 && initial.estimatedTokens < f.cfg.contextTokens / 2,
    `The mandatory first-request footprint exercises a large worker head (${initial.estimatedTokens} tokens)`);
  assert.ok(estimateTokens(next.messages) >= soft * 0.9, `The latest source genuinely exercises the tight working-set boundary (${estimateTokens(next.messages)} / ${soft}; ${next.maxTokens} reply; ${read.payload.length} bytes)`);
  assert.equal(next.messages.find(message => message.tool_call_id === read.id)?.content, read.payload,
    'A fresh whole-file read must be presented in full before any later compaction can replace it');
  assert.equal(getObservation(read.handle).packed_at, null);
  assert.ok(next.maxTokens < initial.maxTokens, 'The output ceiling adapts to actual source evidence');
  assert.ok(next.maxTokens >= 1024, 'The worker retains a useful reply allowance');
  const same = await f.prepare(3);
  assert.deepEqual(same.messages, next.messages, 'Unchanged preparation keeps exactly the same prompt/cache prefix');
  assert.equal(same.maxTokens, next.maxTokens);
  const before = listMessages(f.chat.id);
  for (let i = 0; i < 12; i++) {
    f.record('list_files', {}, { result: { entries: [{ path: `later-${i}.txt`, detail: sized('Later independent observation. ', 1200) }] } }, i + 3);
    await f.prepare(i + 4);
  }
  assert.ok(getAgentState(f.chat.id).omittedIds.length > 0 || getObservation(read.handle).packed_at != null,
    'Once consumed, earlier source is still eligible for normal bounded compaction');
  assert.equal(getObservation(read.handle).content, read.payload, 'Compaction never changes the original evidence');
  assert.deepEqual(listMessages(f.chat.id).slice(0, before.length), before);
}));

test('a current complementary read result is not immediately erased to reserve a large reply', () => asCodingWorker(async () => {
  const f = fixture();
  const first = await f.read({ path: 'index.html', start_line: 1, max_lines: 250 }, 1);
  const a = await f.prepare(2);
  assert.equal(a.messages.find(message => message.tool_call_id === first.id)?.content, first.payload);
  const second = await f.read({ path: 'index.html', start_line: 251, max_lines: 250 }, 2);
  const b = await f.prepare(3);
  assert.equal(b.messages.find(message => message.tool_call_id === first.id)?.content, first.payload,
    'Both complementary pages remain exact working input when their union physically fits');
  assert.equal(b.messages.find(message => message.tool_call_id === second.id)?.content, second.payload);
  assert.ok(b.messages.some(message => typeof message.content === 'string' && message.content.includes('SOURCE_TAIL')));
  const unchanged = await f.prepare(4);
  assert.deepEqual(unchanged.messages, b.messages);
  // The horizon is two exchanges, not an unbounded logical-file cache. Recovery
  // keeps its immediately preceding page; it does not promise all older pages.
  f.recover();
  const recovery = await f.prepare(5);
  assert.equal(recovery.messages.find(message => message.tool_call_id === second.id)?.content, second.payload);
  assert.ok(recovery.messages.some(message => message.name === 'recover_output'));
}));

test('plan and directory exchanges cannot displace complementary current source pages that physically fit', () => asCodingWorker(async () => {
  const f = fixture();
  const a = await f.read({ path: 'index.html', start_line: 1, max_lines: 250 }, 1);
  await f.prepare(2);
  const b = await f.read({ path: 'index.html', start_line: 251, max_lines: 250 }, 2);
  const both = await f.prepare(3);
  assert.equal(both.messages.find(message => message.tool_call_id === a.id)?.content, a.payload);
  assert.equal(both.messages.find(message => message.tool_call_id === b.id)?.content, b.payload);
  f.record('update_plan', {}, { result: { plan: [{ step: 'Repair current source', status: 'in_progress' }] } }, 3);
  await f.prepare(4);
  f.record('list_files', {}, { result: { entries: [{ path: 'index.html', type: 'file' }] } }, 4);
  const prepared = await f.prepare(5);
  assert.equal(prepared.messages.find(message => message.tool_call_id === a.id)?.content, a.payload,
    'Small bookkeeping results must not erase the still-current complementary source');
  assert.equal(prepared.messages.find(message => message.tool_call_id === b.id)?.content, b.payload);
  assert.ok(prepared.maxTokens >= 1024);
  assert.equal(getObservation(a.handle).packed_at, null);
  assert.equal(getObservation(b.handle).packed_at, null);
  closeDb();
  const reopened = await f.prepare(6);
  assert.deepEqual(reopened.messages, prepared.messages);
}));

test('obsolete revisions and explicitly omitted source never acquire working-set protection', () => asCodingWorker(async () => {
  const f = fixture();
  const old = await f.read({ path: 'index.html' }, 1);
  await f.prepare(2);
  const args = { path: 'index.html', old_text: 'exact-current-bytes', new_text: 'changed-current-bytes', expected_hash: JSON.parse(old.payload).sha256 };
  const changed = await executeTool('edit_file', args, { conversationId: f.chat.id, runId: f.runId, workspace: f.temp.path });
  f.record('edit_file', args, changed, 2);
  f.record('update_plan', {}, { result: { plan: [{ step: 'Check changed revision', status: 'in_progress' }] } }, 3);
  f.record('list_files', {}, { result: { entries: [] } }, 4);
  const stale = await f.prepare(5);
  assert.notEqual(stale.messages.find(message => message.tool_call_id === old.id)?.content, old.payload,
    'A successful later write retires the old hash even before a newer read');
  const current = await f.read({ path: 'index.html' }, 5);
  assert.notEqual(JSON.parse(current.payload).sha256, JSON.parse(old.payload).sha256);
  await f.prepare(6);
  f.record('update_plan', {}, { result: { plan: [] } }, 6);
  f.record('list_files', {}, { result: { entries: [] } }, 7);
  const state = getAgentState(f.chat.id);
  const sourceIds = listMessages(f.chat.id).filter(row => row.tool_call_id === current.id || row.tool_calls?.includes(current.id)).map(row => row.id);
  saveMemory(f.chat.id, state.memory, [...state.omittedIds, ...sourceIds]);
  const omitted = await f.prepare(8);
  assert.equal(omitted.messages.some(message => message.tool_call_id === current.id), false,
    'Visible working-set selection cannot resurrect explicitly omitted evidence');
  assert.notEqual(omitted.messages.find(message => message.tool_call_id === old.id)?.content, old.payload,
    'An already packed old read remains historical even when space is available');
  assert.equal(getObservation(old.handle).content, old.payload);
  assert.equal(getObservation(current.handle).content, current.payload);
}));

test('a steering user message retires the preceding source horizon within the same run', () => asCodingWorker(async () => {
  const f = fixture();
  const a = await f.read({ path: 'index.html', start_line: 1, max_lines: 250 }, 1);
  const b = await f.read({ path: 'index.html', start_line: 251, max_lines: 250 }, 2);
  await f.prepare(3);
  addMessage(f.chat.id, 'user', 'New direction: inspect only the directory before making another change. ' + sized('Preserve this updated instruction. ', 4000), { runId: f.runId });
  f.record('update_plan', {}, { result: { plan: [{ step: 'Inspect new scope', status: 'in_progress' }] } }, 3);
  const current = f.record('list_files', {}, { result: { entries: [] } }, 4);
  const prepared = await f.prepare(5);
  assert.equal(prepared.messages.find(message => message.tool_call_id === current.id)?.content, current.payload);
  assert.notEqual(prepared.messages.find(message => message.tool_call_id === a.id)?.content, a.payload);
  assert.notEqual(prepared.messages.find(message => message.tool_call_id === b.id)?.content, b.payload,
    'A new user turn cannot accidentally inherit protection from the prior turn');
}));

test('a source group rejected by the physical budget does not hide a smaller fitting range or evict recent metadata', () => asCodingWorker(async () => {
  const f = fixture();
  const content = Array.from({ length: 490 }, (_, i) => `Row ${i}: ${'source implementation text '.repeat(9)}`).join('\n');
  writeFileSync(join(f.temp.path, 'index.html'), content);
  const small = await f.read({ path: 'index.html', start_line: 1, max_lines: 40 }, 1);
  const huge = await f.read({ path: 'index.html', start_line: 1, max_lines: 490 }, 2);
  assert.equal(JSON.parse(small.payload).sha256, JSON.parse(huge.payload).sha256);
  const plan = f.record('update_plan', {}, { result: { plan: [{ step: 'Use the smaller exact range', status: 'in_progress' }] } }, 3);
  const latest = f.record('list_files', {}, { result: { entries: [] } }, 4);
  const prepared = await f.prepare(5);
  assert.equal(prepared.messages.find(message => message.tool_call_id === small.id)?.content, small.payload,
    'A rejected superset cannot mark its unsent lines as already retained');
  assert.notEqual(prepared.messages.find(message => message.tool_call_id === huge.id)?.content, huge.payload);
  assert.equal(prepared.messages.find(message => message.tool_call_id === plan.id)?.content, plan.payload);
  assert.equal(prepared.messages.find(message => message.tool_call_id === latest.id)?.content, latest.payload);
  assert.ok(prepared.maxTokens >= 1024);
  assert.equal(getObservation(huge.handle).content, huge.payload);
}));

test('an error-shaped result cannot supersede successful source evidence even with a legacy done state', () => asCodingWorker(async () => {
  const f = fixture();
  const read = await f.read({ path: 'index.html' }, 1);
  await f.prepare(2);
  f.record('read_file', { path: 'index.html' }, { result: { path: 'index.html', sha256: 'b'.repeat(64), startLine: 1,
    content: 'Unavailable bytes', error: 'The requested read failed' } }, 2);
  f.record('update_plan', {}, { result: { plan: [] } }, 3);
  f.record('list_files', {}, { result: { entries: [] } }, 4);
  const prepared = await f.prepare(5);
  assert.equal(prepared.messages.find(message => message.tool_call_id === read.id)?.content, read.payload);
  assert.ok(prepared.messages.some(message => typeof message.content === 'string' && message.content.includes('The requested read failed')),
    'Failure evidence still remains visible through the ordinary history projection');
}));

test('actual output recovery retains the complete source it needs, including after SQLite reopen', () => asCodingWorker(async () => {
  const f = fixture();
  const read = await f.read({ path: 'index.html' }, 1);
  const consumed = await f.prepare(2);
  assert.equal(consumed.messages.find(message => message.tool_call_id === read.id)?.content, read.payload);
  f.recover();
  const recovered = await f.prepare(3);
  assert.equal(recovered.messages.find(message => message.tool_call_id === read.id)?.content, read.payload,
    'The synthetic recovery exchange cannot evict the source needed to retry the interrupted step');
  assert.ok(recovered.messages.some(message => message.name === 'recover_output' && message.content.includes('noActionExecuted')));
  assert.equal(getObservation(read.handle).packed_at, null);
  closeDb();
  const reopened = await f.prepare(4);
  assert.deepEqual(reopened.messages, recovered.messages, 'Journal-derived working selection survives reopen without a separate cache');
  assert.equal(reopened.maxTokens, recovered.maxTokens);
}));

test('a real 40KB source and recovery fit before verbose historical checkpoint detail', () => asCodingWorker(async () => {
  const f = fixture();
  const content = f.content + '\n<!--' + sized(' additional authored source ', 40000 - f.content.length - 8) + '-->';
  writeFileSync(join(f.temp.path, 'index.html'), content);
  for (let i = 0; i < 8; i++) f.record('list_files', {}, { result: { entries: [{ path: `old-${i}`, detail: sized('Old unrelated result. ', 4000) }] } }, 1);
  const read = await f.read({ path: 'index.html' }, 1);
  assert.ok(JSON.parse(read.payload).content.length >= 39000, 'The result really contains the enlarged source');
  await f.prepare(2);
  f.recover();
  const next = await f.prepare(3);
  assert.equal(next.messages.find(message => message.tool_call_id === read.id)?.content, read.payload);
  assert.ok(next.messages.some(message => message.name === 'recover_output'));
  assert.ok(next.maxTokens >= 1024);
  assert.ok(getAgentState(f.chat.id).compaction, 'Old history was actually compacted around the working input');
}));

test('physical pressure retires the older working exchange, and another run does not inherit it', () => asCodingWorker(async () => {
  const f = fixture();
  const first = await f.read({ path: 'index.html' }, 1);
  await f.prepare(2);
  writeFileSync(join(f.temp.path, 'second.html'), f.content.replaceAll('Product', 'Second product'));
  const second = await f.read({ path: 'second.html' }, 2);
  const prepared = await f.prepare(3);
  assert.equal(prepared.messages.find(message => message.tool_call_id === second.id)?.content, second.payload);
  assert.notEqual(prepared.messages.find(message => message.tool_call_id === first.id)?.content, first.payload,
    'Two oversized source exchanges cannot permanently pin the entire history');
  assert.equal(getObservation(first.handle).content, first.payload);
  const earlierRun = 'earlier-source-run';
  insertRun({ id: earlierRun, conversation_id: f.chat.id, status: 'completed', workspace: f.temp.path, endpoint: 'test', model: 'fixture', started: Date.now() - 1000 });
  const smallId = 'previous-run-read';
  addMessage(f.chat.id, 'assistant', '', { runId: earlierRun, toolCalls: JSON.stringify([{ id: smallId, type: 'function', function: { name: 'read_file', arguments: '{}' } }]) });
  const small = JSON.stringify({ path: 'earlier.txt', sha256: 'a'.repeat(64), startLine: 1, content: sized('Earlier run source. ', 17000) });
  const archive = archiveIfLarge(f.chat.id, 'read_file', small, 3);
  addMessage(f.chat.id, 'tool', withHandle(small, archive.handle), { runId: earlierRun, name: 'read_file', toolCallId: smallId, state: 'done' });
  const current = f.record('list_files', {}, { result: { entries: [] } }, 4);
  const scoped = await f.prepare(4);
  assert.equal(scoped.messages.find(message => message.tool_call_id === current.id)?.content, current.payload);
  assert.notEqual(scoped.messages.find(message => message.tool_call_id === smallId)?.content, small,
    'The previous run cannot occupy the current run working horizon');
}));

test('indispensable source above the soft reserve target reduces output instead of being packed', () => asCodingWorker(async () => {
  const f = fixture(15733);
  const read = await f.read({ path: 'index.html' }, 1);
  const prepared = await f.prepare(2);
  const soft = compactionBudget(f.cfg.contextTokens, Math.ceil(Buffer.byteLength(JSON.stringify(availableTools())) / 3), f.cfg.maxTokens);
  assert.ok(estimateTokens(prepared.messages) > soft, 'The retained source exceeds the preferred input target');
  assert.equal(prepared.messages.find(message => message.tool_call_id === read.id)?.content, read.payload);
  assert.equal(getObservation(read.handle).packed_at, null);
  assert.ok(prepared.maxTokens >= 1024 && prepared.maxTokens < 8192, 'The physical window still leaves useful output below the preferred reserve');
}));

test('a genuinely oversized newest source is explicitly excerpted and its exact original stays recoverable', () => asCodingWorker(async () => {
  const f = fixture();
  writeFileSync(join(f.temp.path, 'index.html'), Array.from({ length: 490 }, (_, i) => `Row ${i}: ${'actual source text '.repeat(9)}`).join('\n'));
  const read = await f.read({ path: 'index.html' }, 1);
  const prepared = await f.prepare(2);
  const projected = prepared.messages.find(message => message.tool_call_id === read.id)?.content;
  assert.match(projected, /^\[observation obs_/);
  assert.match(projected, /excerpt, not complete JSON/);
  assert.equal(getObservation(read.handle).content, read.payload);
  const recalled = await executeTool('obs_recall', { handle: read.handle, page: 2 }, { conversationId: f.chat.id, workspace: f.temp.path });
  const recorded = f.record('obs_recall', { handle: read.handle, page: 2 }, recalled, 2);
  const next = await f.prepare(3);
  assert.equal(next.messages.find(message => message.tool_call_id === recorded.id)?.content, recorded.payload,
    'A bounded original-evidence page reaches the model intact');
}));

test('output recovery releases optional old source before it starves a complete tool call', () => asCodingWorker(async () => {
  const f = fixture(12733);
  const read = await f.read({ path: 'index.html' }, 1);
  const consumed = await f.prepare(2);
  assert.equal(consumed.messages.find(message => message.tool_call_id === read.id)?.content, read.payload,
    'The newest real source result is delivered intact before becoming historical');
  const args = { objective: 'Preserve the original task', acceptance: Array.from({ length: 18 }, (_, i) =>
    sized(`Requirement ${i}: preserve the exact original acceptance and independently check the current result. `, 570)) };
  const failed = f.record('set_task_contract', args, { result: { error: 'Unknown check property; correct the original call schema.' } }, 2);
  const beforeCutoff = await f.prepare(3);
  assert.ok(beforeCutoff.maxTokens < 8192,
    'The inherited generic recent horizon still permits an output allowance below the soft reserve');
  assert.equal(beforeCutoff.messages.find(message => message.tool_call_id === failed.id)?.content, failed.payload);
  f.recover();
  const journal = listMessages(f.chat.id);
  const recovered = await f.prepare(4);
  const planned = plannedOutputReserve(f.cfg.contextTokens, f.cfg.outputReserve,
    Math.ceil(Buffer.byteLength(JSON.stringify(availableTools())) / 3));
  assert.ok(recovered.maxTokens >= planned,
    `Optional source must yield for complete-tool output after recovery (${recovered.maxTokens} < ${planned})`);
  assert.ok(recovered.messages.some(message => message.name === 'recover_output' && message.content.includes('noActionExecuted')),
    'The latest recovery result stays intact and never reports execution of partial arguments');
  assert.equal(recovered.messages.find(message => message.tool_call_id === failed.id)?.content, failed.payload,
    'The immediately preceding complete call and error remain available for correction');
  const call = recovered.messages.flatMap(message => message.tool_calls ?? []).find(call => call.id === failed.id);
  assert.equal(call.function.arguments, JSON.stringify(args));
  assert.notEqual(recovered.messages.find(message => message.tool_call_id === read.id)?.content, read.payload,
    'Only the older optional raw source loses protection; it is not an indispensable newest result');
  assert.equal(getObservation(read.handle).content, read.payload);
  assert.deepEqual(listMessages(f.chat.id), journal, 'Context projection preserves exact durable evidence');
  closeDb();
  const reopened = await f.prepare(5);
  assert.deepEqual(reopened.messages, recovered.messages);
  assert.ok(reopened.maxTokens >= planned);
}));
