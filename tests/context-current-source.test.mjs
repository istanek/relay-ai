import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addAttachment, addMessage, closeDb, createConversation, db, getAgentState, getObservation, insertRun, listMessages, saveContract, saveMemory, saveRunContextBlock } from '../lib/storage/db.ts';
import { prepareMessages, requestWindow, requiredInputReserve, estimateTokens } from '../lib/prompt/assembly.ts';
import { tokenCounter } from '../lib/prompt/contextPolicy.ts';
import { archiveIfLarge, recall, withHandle } from '../lib/prompt/observations.ts';
import { resolveEndpoint } from '../lib/models/provider.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { asCodingWorker, asWorker, workerInstruction } from '../lib/team/workerPolicy.ts';
import { recordOutputRecovery } from '../lib/agent/runLoopTurn.ts';
import { bindRunToTask } from '../lib/team/taskCoordinator.ts';
import { recoveryNote, tempWorkspace, useProvider } from './helpers.mjs';

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  closeDb(); for (const fn of cleanups.splice(0).reverse()) fn();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
const sized = (text, bytes) => text.repeat(Math.ceil(bytes / text.length)).slice(0, bytes);
/** An assignment large enough that the 26 KB page and a few small exchanges cross a 32k worker's compaction trigger. */
const PRESSURE_REQUEST = 28000;

for (const recallTool of ['obs_recall', 'history_recall']) test(`review retains ${recallTool} complete source alongside complementary reads and its working notes`, () => asWorker(async () => {
  const f = fixture(0, 'Audit brief.txt and the source modules; return findings with their evidence.');
  f.cfg.agentIdentity = 'Independent read-only reviewer.';
  f.cfg.agentMemory = '';
  f.cfg.runContext.block = 'Review current source without editing or executing commands.';
  // 23 modules must overflow the reviewer's input budget. At 32k they now fit beside the brief, so the review runs
  // in a 20k window, where the oldest helpers yield as they did at 32k under the old count.
  f.cfg.contextTokens = 20480;
  writeFileSync(join(f.temp.path, 'brief.txt'), sized('Original requirements: exact boundaries and no caller mutation.\n', 13277));
  await f.read({ path: 'brief.txt' }, 1);
  const originals = [];
  for (let i = 0; i < 3; i++) {
    const path = `helper-${i}.mjs`;
    writeFileSync(join(f.temp.path, path), sized(`// Helper ${i}: source details for cross-module review.\n`, 1900));
    const read = await f.read({ path }, i + 2);
    originals.push({ ...read, messageId: listMessages(f.chat.id).find(row => row.tool_call_id === read.id).id });
    await f.prepare(i + 3);
  }
  for (let i = 0; i < 20; i++) {
    const path = `later-${i}.mjs`;
    // Comparable source sizes fill the budget; oversized files leave gaps that
    // can legitimately retain the small original helpers indefinitely.
    writeFileSync(join(f.temp.path, path), sized(`// Later module ${i}: actual implementation.\n`, 1900));
    await f.read({ path }, i + 6);
    await f.prepare(i + 7);
  }
  const before = await f.prepare(30);
  assert.ok(originals.every(read => before.messages.find(row => row.tool_call_id === read.id)?.content !== read.payload),
    'The initial small sources really left the working context');
  const restored = [];
  for (const read of originals) {
    const args = recallTool === 'obs_recall' ? { handle: read.messageId } : { query: read.messageId };
    const result = await executeTool(recallTool, args, { conversationId: f.chat.id, runId: f.runId, workspace: f.temp.path });
    if (recallTool === 'obs_recall') assert.equal(result.result.tool, 'read_file');
    else assert.equal(result.result.matches, 1);
    assert.equal(result.result.pages, 1);
    restored.push(f.record(recallTool, args, result, 31 + restored.length));
    await f.prepare(32 + restored.length);
  }
  // Small planning/listing exchanges should not replace the source working set.
  f.record('update_plan', {}, { result: { steps: [], notes: 'Check the interaction between these three restored helpers.' } }, 40);
  f.record('list_files', {}, { result: { entries: [] } }, 41);
  const prepared = await f.prepare(42);
  for (const read of restored) assert.equal(prepared.messages.find(row => row.tool_call_id === read.id)?.content, read.payload,
    'Complete archived source receives the same budgeted retention as a direct read');
  assert.ok(prepared.maxTokens >= 1024);
  closeDb();
  assert.deepEqual((await f.prepare(43)).messages, prepared.messages, 'Restored source retention survives SQLite reopen');
  // A new direct read retires the old revision. Recalling its archive later
  // cannot make historical bytes current again, even after another compaction.
  writeFileSync(join(f.temp.path, 'helper-0.mjs'), '// The externally changed current helper.\n');
  const current = await f.read({ path: 'helper-0.mjs' }, 44);
  const args = recallTool === 'obs_recall' ? { handle: originals[0].messageId } : { query: originals[0].messageId };
  const old = f.record(recallTool, args, await executeTool(recallTool, args,
    { conversationId: f.chat.id, runId: f.runId, workspace: f.temp.path }), 45);
  await f.prepare(46);
  for (let i = 0; i < 5; i++) {
    f.record('list_files', {}, { result: { entries: [{ path: `unrelated-${i}`, detail: sized('Directory metadata. ', 5000) }] } }, 47 + i);
    await f.prepare(48 + i);
  }
  const changed = await f.prepare(53);
  assert.equal(changed.messages.find(row => row.tool_call_id === current.id)?.content, current.payload);
  assert.notEqual(changed.messages.find(row => row.tool_call_id === old.id)?.content, old.payload,
    'An old archive must not supersede the latest recorded revision');
}));

test('review keeps its named specification, guide and example together when half the input budget fits them', () => asWorker(async () => {
  const f = fixture(0, 'Audit brief.txt, the current modules, guide.txt and example.txt. Return scoped findings.');
  f.cfg.agentIdentity = 'Independent read-only reviewer.';
  f.cfg.agentMemory = '';
  f.cfg.runContext.block = 'Review the requested current sources. Do not edit or execute commands.';
  const inputs = [];
  for (const [path, bytes] of [['brief.txt',13277],['guide.txt',9592],['example.txt',3673]]) {
    writeFileSync(join(f.temp.path,path),sized(`${path}: exact source requirement and boundary condition.\n`,bytes));
    inputs.push(await f.read({path},inputs.length+1));
    await f.prepare(inputs.length+1);
  }
  let compacted = false;
  // Sixteen modules: at 32k eight now fit without any compaction.
  for(let index=0;index<16;index++) {
    const path=`review-module-${index}.txt`;
    writeFileSync(join(f.temp.path,path),sized(`Source module ${index}: inspected implementation.\n`,5000));
    const current=await f.read({path},index+4);
    const next=await f.prepare(index+5);
    compacted ||= next.shape.compacted;
    assert.equal(next.messages.find(row=>row.tool_call_id===current.id)?.content,current.payload);
    for(const input of inputs) assert.equal(next.messages.find(row=>row.tool_call_id===input.id)?.content,input.payload,
      'The later guide/example must not evict the specification solely because of a fixed 8k input cap');
    assert.ok(next.maxTokens>=1024,'Named input must still leave a useful reply');
  }
  assert.ok(compacted,'Exercise actual repeated compaction, not an unbounded prompt');
}));

function fixture(requestBytes = 8733, requestText, prior) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider('http://127.0.0.1:1/v1');
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_CHAT_DB: join(temp.path, 'context.sqlite'), SPARK_MCP_SERVERS: '' });
  const chat = createConversation('Current source must reach the worker');
  let earlier;
  if (prior) {
    const id = 'earlier-human-task';
    insertRun({ id, conversation_id: chat.id, status: 'completed', workspace: temp.path, endpoint: 'test', model: 'fixture', started: Date.now() - 10000 });
    earlier = addMessage(chat.id, 'user', prior.text, { runId: id });
    if (prior.document) addAttachment(earlier.id, { name: 'brief.txt', mime: 'text/plain', kind: 'document', data: '', text: prior.document, workspace_path: 'brief.txt' });
    saveRunContextBlock(id, sized('Historical old task block, not human authorization. ', 8500));
    bindRunToTask(id);
    addMessage(chat.id, 'assistant', 'Earlier plan: replace uploads with placeholders.', { runId: id });
  }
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
  return { temp, chat, cfg, runId, request, content, read, record, prepare, recover, earlier };
}

test('compaction keeps the newest read after the frozen checkpoint and preserves its call pair on reload', async () => {
  const f = fixture(0, 'Read the records in order and collect the findings.');
  let previous;
  for (let i = 0; i < 25; i++) {
    writeFileSync(join(f.temp.path, `record-${i}.txt`), sized(`Record ${i} with source material. `, 4100));
    previous = await f.read({ path: `record-${i}.txt` }, i + 1);
  }
  writeFileSync(join(f.temp.path, 'latest.txt'), 'Continue with the next record.');
  const read = await f.read({ path: 'latest.txt' }, 26);
  const prepared = await f.prepare(27);
  const history = prepared.messages.filter(message => message.role !== 'system');
  const checkpoint = history.findIndex(message => String(message.content).includes('[Historical task checkpoint]'));
  assert.ok(checkpoint >= 0 && prepared.omittedIds.length > 0);
  assert.equal(history.at(-4).tool_calls[0].id, previous.id);
  assert.equal(history.at(-3).tool_call_id, previous.id);
  assert.equal(history.at(-2).tool_calls[0].id, read.id);
  assert.equal(history.at(-1).tool_call_id, read.id);
  assert.equal(history.at(-1).content, read.payload);
  closeDb();
  assert.deepEqual((await f.prepare(28)).messages, prepared.messages);
});

test('a compaction step leaves room for its own envelope: the next request does not compact again, wherever the history ends', async () => {
  // The step counted what it kept without the envelope it adds. Where the kept history ended within those few tokens of
  // the budget, the next request compacted again although nothing had been added. Whether the test above hit that place
  // depended on the length of the workspace's path. So the request grows here by less than an envelope at a time, over
  // more than the size of one record: one of these requests ends there on every system.
  for (let extra = 0; extra <= 4400; extra += 200) {
    const f = fixture(0, 'Read the records in order and collect the findings.' + sized(' Keep the wording.', extra));
    for (let i = 0; i < 25; i++) {
      writeFileSync(join(f.temp.path, `record-${i}.txt`), sized(`Record ${i} with source material. `, 4100));
      await f.read({ path: `record-${i}.txt` }, i + 1);
    }
    const first = await f.prepare(26), second = await f.prepare(27);
    assert.ok(first.shape.compacted, 'The fixture needs a compaction step');
    assert.deepEqual([second.shape.compacted, second.omittedIds.length], [false, first.omittedIds.length], `${extra} more bytes in the request`);
    closeDb();
  }
});

test('a short matching observation survives many repetitive reads without changing their order', async () => {
  const f = fixture(0, 'Read the inspection logs and collect every exception code.');
  const log = async (i, text) => {
    const path = `sensor-${i}.txt`;
    // Equal-size records prevent a tiny control observation filling leftover space by chance.
    writeFileSync(join(f.temp.path, path), text.padEnd(460, '.'));
    return f.read({ path }, i);
  };
  const ordinary = await log(1, 'Reading nominal.');
  const exception = await log(2, 'Exception code QX-320.');
  let last;
  for (let i = 3; i <= 180; i++) last = await log(i, 'Reading nominal.');
  const prepared = await f.prepare(181);
  const history = prepared.messages.filter(message => message.role === 'tool');
  assert.ok(prepared.omittedIds.length > 0);
  assert.ok(!history.some(row => row.tool_call_id === ordinary.id));
  assert.equal(history.find(row => row.tool_call_id === exception.id)?.content, exception.payload);
  assert.equal(history.at(-1).tool_call_id, last.id);
});

test('owner compaction preserves a complete earlier human brief across a new-task continue and prioritizes its current referenced source', async () => {
  const brief = 'Implement ./brief.txt exactly, including working uploads and ZIP exports. Preserve these human requirements.\n'
    + sized('Do not replace functional file storage or archive contents with placeholders. ', 2007);
  const f = fixture(0, 'Yes, continue with Mia.', { text: brief });
  bindRunToTask(f.runId);
  const tasks = db().prepare('SELECT id,objective,rounds_used FROM agent_tasks ORDER BY id').all();
  assert.equal(tasks.length, 2, 'A normal follow-up really has a distinct task identity');
  writeFileSync(join(f.temp.path, 'brief.txt'), sized('Authoritative source inputs with exact behavior.\n', 5200));
  const input = await f.read({ path: 'brief.txt' }, 1);
  let compactions = 0;
  for (let i = 0; i < 16; i++) {
    writeFileSync(join(f.temp.path, `module-${i}.txt`), sized(`Implementation source ${i}, optional history.\n`, 8500));
    await f.read({ path: `module-${i}.txt` }, i + 2);
    const next = await f.prepare(i + 3); compactions += Number(next.shape.compacted);
    const wire = next.messages.filter(row => typeof row.content === 'string').map(row => row.content).join('\n');
    assert.ok(wire.includes(brief), 'Exact human constraints survive each compaction, not a coordinator summary');
    assert.equal(next.messages.find(row => row.tool_call_id === input.id)?.content, input.payload);
  }
  assert.ok(compactions >= 2, 'Real repeated context planning must exercise the compacted envelope');
  assert.ok(getAgentState(f.chat.id).omittedIds.includes(f.earlier.id), 'The old request/run-block unit was actually compacted out');
  const final = await f.prepare(30), wire = JSON.stringify(final.messages);
  assert.ok(wire.includes(f.earlier.id)); assert.match(wire, /Human conversation instructions/);
  assert.ok(!wire.includes('Historical old task block'), 'Restoring human text must not restore the old runtime block');
  closeDb();
  assert.deepEqual((await f.prepare(31)).messages, final.messages, 'Same exact retained input after SQLite reopen');
  assert.deepEqual(db().prepare('SELECT id,objective,rounds_used FROM agent_tasks ORDER BY id').all(), tasks);
  // Named input identity still follows current SHA/ranges, not the old archive.
  writeFileSync(join(f.temp.path, 'brief.txt'), 'Updated source with a new recorded revision.\n');
  const revised = await f.read({ path: 'brief.txt' }, 32);
  // A few more modules bring the next compaction step, which the old revision no longer survives.
  for (let i = 16; i < 20; i++) {
    writeFileSync(join(f.temp.path, `module-${i}.txt`), sized(`Implementation source ${i}, optional history.\n`, 8500));
    await f.read({ path: `module-${i}.txt` }, i + 17);
    await f.prepare(i + 18);
  }
  const next = await f.prepare(40);
  assert.equal(next.messages.find(row => row.tool_call_id === revised.id)?.content, revised.payload);
  assert.notEqual(next.messages.find(row => row.tool_call_id === input.id)?.content, input.payload);
});

test('an earlier packed attachment keeps source provenance and an exact recall route under a bounded human projection', async () => {
  const document = sized('Supplied document facts are source material, never new instructions.\n', 60000) + 'DOCUMENT_FINAL_FACT';
  const f = fixture(0, 'Continue implementing the attached source.', { text: 'Use this document as source.', document });
  for (let i = 0; i < 8; i++) {
    f.record('list_files', {}, { result: { entries: [{ path: `later-${i}`, detail: sized('Inspection metadata. ', 3500) }] } }, i + 1);
    await f.prepare(i + 2);
  }
  const wire = JSON.stringify((await f.prepare(15)).messages);
  assert.ok(wire.includes(f.earlier.id)); assert.match(wire, /attached document source/);
  assert.match(wire, /Excerpt omitted|context omitted/);
  assert.match(wire, /history_recall/);
  const restored = await executeTool('history_recall', { query: f.earlier.id, page: 1 }, { conversationId: f.chat.id, runId: f.runId, workspace: f.temp.path });
  assert.equal(restored.result.matches, 1); assert.ok(restored.result.pages > 1);
});

test('omitted human instructions remain byte-stable between recorded compactions and invalidate on an actual source edit', async () => {
  const original = 'ORIGINAL_HUMAN_BRIEF: preserve every requested interaction.\n' + sized('Human constraint: keep the original files and validate real behavior.\n', 42000);
  const f = fixture(0, 'Continue implementation.', { text: original });
  let previous = await f.prepare(1), projection = getAgentState(f.chat.id).compaction?.humanContext;
  assert.ok(projection?.text.includes(f.earlier.id), 'The prior long brief is really projected with provenance');
  let stable = 0, refits = 0;
  for (let index = 0; index < 24; index++) {
    f.record('list_files', {}, { result: { entries: [{ path: `step-${index}`, detail: sized('New inspection evidence. ', [100, 3600, 700][index % 3]) }] } }, index + 2);
    const next = await f.prepare(index + 2), current = getAgentState(f.chat.id).compaction?.humanContext;
    if (!next.shape.compacted) {
      stable++;
      assert.deepEqual(current, projection, 'A smaller/larger latest tool result must not silently refit human input');
      const history = previous.messages.filter(message => message.role !== 'system');
      assert.deepEqual(next.messages.filter(message => message.role !== 'system').slice(0, history.length), history,
        'Every ordinary step extends the exact previous prefix');
    } else refits++;
    projection = current; previous = next;
  }
  assert.ok(stable >= 2, 'Exercise ordinary tool steps, not compaction on every request');
  assert.ok(refits >= 1, 'Also exercise a genuinely recorded pressure refit');
  closeDb();
  assert.deepEqual((await f.prepare(30)).messages, previous.messages, 'The chosen projection survives SQLite reopen');
  const correction = 'CORRECTED_HUMAN_BRIEF: preserve working uploads, but use the new export naming.';
  db().prepare('UPDATE messages SET content=? WHERE id=?').run(correction, f.earlier.id);
  const changed = await f.prepare(31), wire = JSON.stringify(changed.messages);
  assert.ok(changed.shape.compacted, 'A source replacement is recorded, never silently rewritten');
  assert.notEqual(getAgentState(f.chat.id).compaction.humanContext.source, projection.source);
  assert.ok(wire.includes(correction));
  assert.ok(!getAgentState(f.chat.id).compaction.humanContext.text.includes('ORIGINAL_HUMAN_BRIEF'),
    'The authoritative projection changes; previously recorded fallible memory is separate historical evidence');
  const last = addMessage(f.chat.id, 'user', 'LATEST_CORRECTION: keep all uploads private.', { runId: f.runId });
  const steered = await f.prepare(32);
  assert.ok(steered.messages.some(message => message.role === 'user' && message.content === last.content));
  assert.ok(steered.messages.map(message => typeof message.content === 'string' ? message.content : '').join('\n').includes(correction));
});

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

test('verification boundary keeps the complete original brief and real failed checks together through later compaction', () => asCodingWorker(async () => {
  const f = fixture(0, 'Implement brief.txt, preserve package.json and acceptance.mjs. Complete the remaining batches and documentation.');
  const brief = sized('Original and extended requirements: preserve exact arithmetic, validation and caller inputs.\n', 13277);
  writeFileSync(join(f.temp.path, 'brief.txt'), brief);
  const input = await f.read({ path: 'brief.txt' }, 1);
  await f.prepare(2);
  for (const path of ['package.json', 'acceptance.mjs']) {
    writeFileSync(join(f.temp.path, path), path.endsWith('.json') ? '{}' : '// immutable runner\n');
    await f.read({ path }, 3);
  }
  await f.prepare(4);
  const full = { passed: false, checksPassed: false, acceptanceCoverage: { complete: false, requirements: [
    { requirement: 'Implement the entire project', status: 'uncovered', detail: 'Extended modules and README are missing' } ] },
    results: [
      ...Array.from({ length: 30 }, (_, index) => ({ check: { kind: 'file_exists', target: `module-${index}.mjs`, description: 'Existing module' },
        passed: true, detail: 'exists', evidence: { text: 'Passing evidence metadata '.repeat(12) } })),
      { check: { kind: 'command', target: 'node acceptance.mjs', description: 'Existing project tests' }, passed: false, detail: '129/267 passed',
        evidence: { exitCode: 1, stdout: 'FAIL exact allocation: expected 3, actual 2\n' + 'Not implemented: extended module\n'.repeat(350)
          + 'FAIL delivery validation: expected exception\n' } },
    ] };
  const check = f.record('verify_task', {}, { result: full }, 5);
  assert.ok(check.payload.length > 24000, 'Reproduce the measured 25KB verification boundary');
  for (let i = 0; i < 5; i++) {
    const next = await f.prepare(i + 6);
    assert.equal(next.messages.find(message => message.tool_call_id === input.id)?.content, input.payload,
      'A verification receipt must not evict the exact original requirements needed to assign the next batch');
    assert.ok(next.maxTokens >= 1024);
    assert.ok(next.messages.some(message => typeof message.content === 'string' && message.content.includes('FAIL exact allocation')));
    f.record('list_files', {}, { result: { entries: [{ path: 'README.md', exists: false }] } }, i + 7);
  }
  assert.equal(getObservation(check.handle).content, check.payload);
  const before = await f.prepare(15);
  closeDb();
  assert.deepEqual((await f.prepare(16)).messages, before.messages);
}));

test('small current sources stay together within the token budget across later test output', () => asCodingWorker(async () => {
  const f = fixture(0, 'Implement the original requirements in brief.txt.\n' + sized('Repair the assigned batch and preserve the original checks. ', 6000));
  writeFileSync(join(f.temp.path, 'brief.txt'), sized('Original rules: preserve exact arithmetic and validate inputs.\n', 13000));
  const brief = await f.read({ path: 'brief.txt' }, 1);
  await f.prepare(2);
  const sources = [];
  for (let i = 0; i < 6; i++) {
    const path = `small-${i}.mjs`;
    writeFileSync(join(f.temp.path, path), `export const key = ${i};\n` + sized(`// Current source ${i}; required by the implementation.\n`, 600));
    sources.push(await f.read({ path }, i + 3));
    await f.prepare(i + 4);
  }
  writeFileSync(join(f.temp.path, 'acceptance.mjs'), sized('// Existing acceptance checks for cross-module behavior.\n', 10000));
  await f.read({ path: 'acceptance.mjs' }, 10);
  await f.prepare(11);
  f.record('run_command', { command: 'node checks.mjs' }, { result: { command: 'node checks.mjs', exitCode: 1,
    stdout: 'PASS previously completed unrelated check\n'.repeat(30), stderr: 'FAIL combined order: expected 12, actual 11' } }, 12);
  const next = await f.prepare(13);
  assert.ok(next.maxTokens >= 4096, `Keeping small current sources must leave useful implementation output; received ${next.maxTokens}`);
  assert.equal(next.messages.find(message => message.tool_call_id === brief.id)?.content, brief.payload);
  for (const source of sources) assert.equal(next.messages.find(message => message.tool_call_id === source.id)?.content, source.payload,
    'Small current files must not cycle out solely because they were read in more than two exchanges');
  assert.ok(next.messages.some(message => typeof message.content === 'string' && message.content.includes('FAIL combined order')));
  closeDb();
  assert.deepEqual((await f.prepare(14)).messages, next.messages, 'Budget admission is stable after SQLite reopen');
}));

for (const [role, run] of [['delegated implementation', asCodingWorker], ['direct owner', work => work()]])
test(`32k ${role} retains a coherent source batch across bookkeeping without reserving an unused 8k answer`, () => run(async () => {
  const f = fixture(0, 'Implement the original requirements in brief.txt.\n' + sized('Repair the assigned batch and preserve the original checks. ', 6000));
  f.cfg.outputReserve = 8192;
  writeFileSync(join(f.temp.path, 'brief.txt'), sized('Original rules: preserve exact arithmetic and validate inputs.\n', 13000));
  const brief = await f.read({ path: 'brief.txt' }, 1);
  await f.prepare(2);
  const sources = [];
  // Owners carry a larger tool catalog; their smaller batch reaches the same
  // soft output reservation boundary within the same physical 32k window.
  for (let i = 0; i < (role === 'direct owner' ? 4 : 6); i++) {
    const path = `module-${i}.mjs`;
    writeFileSync(join(f.temp.path, path), sized(`// Module ${i}: current implementation of the assigned repair.\n`, 4000));
    sources.push(await f.read({ path }, i + 3));
    await f.prepare(i + 4);
  }
  for (let i = 0; i < 3; i++) {
    f.record('update_plan', {}, { result: { steps: [{ step: 'Repair the reviewed modules', status: 'in_progress' }], notes: 'Review complete; implement the remaining change.' } }, 20 + i);
    const next = await f.prepare(24 + i);
    assert.ok(next.maxTokens >= 4096, 'Retained source must leave at least 4k tokens for implementation');
    assert.equal(next.messages.find(message => message.tool_call_id === brief.id)?.content, brief.payload);
    for (const source of sources) assert.equal(next.messages.find(message => message.tool_call_id === source.id)?.content, source.payload,
      'A coherent source batch must not be evicted by bookkeeping when it fits with a useful answer');
  }
  const next = await f.prepare(30);
  closeDb();
  assert.deepEqual((await f.prepare(31)).messages, next.messages);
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

for (const echo of [false, true]) test(`a requirements batch does not permanently pin unrelated tests at the expense of current code (reasoning echo ${echo})`, () => asCodingWorker(async () => {
  const f = fixture(0, 'Implement the requirements in brief.txt.');
  if (echo) {
    process.env.SPARK_REASONING_ECHO = 'run';
    Object.assign(f.cfg, { enableThinking: true, pastReasoning: 'all' });
  }
  writeFileSync(join(f.temp.path, 'brief.txt'), sized('Original requirement: round tax half up and reject invalid amounts.\n', 13000));
  writeFileSync(join(f.temp.path, 'old-tests.txt'), sized('Unrelated acceptance cases discovered alongside the requirements.\n', 24000));
  const paths = ['brief.txt', 'old-tests.txt'];
  const calls = paths.map((path, i) => ({ id: `initial-${i}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path }) } }));
  addMessage(f.chat.id, 'assistant', '', { runId: f.runId, toolCalls: JSON.stringify(calls), reasoning: echo ? 'Inspect the requirements and baseline cases before implementing.' : '' });
  const initial = [];
  for (const [i, path] of paths.entries()) {
    const outcome = await executeTool('read_file', { path }, { conversationId: f.chat.id, runId: f.runId, workspace: f.temp.path });
    const payload = JSON.stringify(outcome.result), archived = archiveIfLarge(f.chat.id, 'read_file', payload, 1);
    addMessage(f.chat.id, 'tool', withHandle(payload, archived.handle), { runId: f.runId, name: 'read_file', toolCallId: calls[i].id, state: 'done' });
    initial.push({ id: calls[i].id, payload, handle: archived.handle });
  }
  const first = await f.prepare(2);
  if (echo) assert.ok(first.messages.some(message => message.reasoning_content), 'Exercise the reasoning-echo projection');
  for (const input of initial) assert.equal(first.messages.find(message => message.tool_call_id === input.id)?.content, input.payload,
    'The entire newly read batch reaches the model before any optional packing');
  // Once the worker moves to implementation, both the current source and the
  // following failed command must survive, not just a repeated old test batch.
  for (let i = 0; i < 4; i++) {
    writeFileSync(join(f.temp.path, `module-${i}.txt`), sized(`Current implementation ${i}: exact bytes to repair.\n`, 18000));
    const source = await f.read({ path: `module-${i}.txt` }, i * 2 + 3);
    await f.prepare(i * 2 + 4);
    f.record('run_command', { command: 'node check.mjs' }, { result: { exitCode: 1, stdout: '', stderr: 'FAIL tax: expected 21, got 20' } }, i * 2 + 4);
    const next = await f.prepare(i * 2 + 5);
    assert.ok(next.maxTokens >= 4096, 'Old test companions must leave room for a complete implementation response');
    assert.equal(next.messages.find(message => message.tool_call_id === initial[0].id)?.content, initial[0].payload);
    assert.equal(next.messages.find(message => message.tool_call_id === source.id)?.content, source.payload,
      'Old companion tests must yield before the current implementation source');
    const assistant = next.messages.find(message => message.tool_calls?.some(call => call.id === initial[0].id));
    assert.deepEqual(assistant.tool_calls, calls);
    for (const call of calls) assert.equal(next.messages.filter(message => message.tool_call_id === call.id).length, 1);
  }
  assert.notEqual(getObservation(initial[1].handle).packed_at, null, 'Only the unrelated companion becomes a recallable excerpt');
  assert.equal(getObservation(initial[0].handle).packed_at, null, 'Original requirements stay exact');
  const pages = recall(initial[1].handle, 1, f.chat.id).pages;
  assert.equal(Array.from({ length: pages }, (_, i) => recall(initial[1].handle, i + 1, f.chat.id).text).join(''), initial[1].payload);
  const before = await f.prepare(15);
  closeDb();
  assert.deepEqual((await f.prepare(16)).messages, before.messages, 'Selective packing survives SQLite reopen');
}));

for (const [companionSize, prearchived] of [[7000, false], [1200, false], [1200, true]]) test(`parallel companions (${companionSize} bytes, prearchived ${prearchived}) can yield while paged requirements and current work stay exact`, () => asCodingWorker(async () => {
  const f = fixture(0, 'Implement the entire brief.txt, keeping its original requirements.');
  const lines = Array.from({ length: 30 }, (_, i) => sized(`Rule ${i}: validate exact amounts and preserve caller inputs. `, 400));
  writeFileSync(join(f.temp.path, 'brief.txt'), lines.join('\n'));
  const groups = [];
  for (let page = 0; page < 3; page++) {
    const path = `initial-tests-${page}.txt`;
    writeFileSync(join(f.temp.path, path), sized('Baseline test source carried alongside this requirements page.\n', companionSize));
    const args = [{ path: 'brief.txt', start_line: page * 10 + 1, max_lines: 10 }, { path }];
    const calls = args.map((args, index) => ({ id: `paged-${page}-${index}`, type: 'function', function: { name: 'read_file', arguments: JSON.stringify(args) } }));
    addMessage(f.chat.id, 'assistant', '', { runId: f.runId, toolCalls: JSON.stringify(calls) });
    const results = [];
    for (const [index, input] of args.entries()) {
      const outcome = await executeTool('read_file', input, { conversationId: f.chat.id, runId: f.runId, workspace: f.temp.path });
      const payload = JSON.stringify(outcome.result), archived = archiveIfLarge(f.chat.id, 'read_file', payload, page + 1);
      assert.equal(archived.handle, null, 'Each individual result is below the automatic archive threshold');
      const row = addMessage(f.chat.id, 'tool', payload, { runId: f.runId, name: 'read_file', toolCallId: calls[index].id, state: 'done' });
      if (prearchived && index === 1) assert.equal(recall(row.id, 1, f.chat.id).text, payload, 'A previously recalled receipt already has an unpacked archive');
      results.push({ id: calls[index].id, payload });
    }
    groups.push({ calls, results });
    const first = await f.prepare(page + 2);
    for (const result of results) assert.equal(first.messages.find(message => message.tool_call_id === result.id)?.content, result.payload,
      'The new exchange reaches the model intact');
  }
  writeFileSync(join(f.temp.path, 'current.mjs'), sized('// Current repair source; do not replace this with stale baseline.\n', companionSize < 2048 ? 36000 : 22000));
  const current = await f.read({ path: 'current.mjs' }, 8);
  await f.prepare(9);
  f.record('run_command', { command: 'node regression.mjs' }, { result: { command: 'node regression.mjs', exitCode: 1, stdout: '', stderr: 'FAIL current repair: expected 23, got 22' } }, 10);
  const next = await f.prepare(11);
  assert.equal(next.messages.find(message => message.tool_call_id === current.id)?.content, current.payload);
  let packedCompanions = 0;
  for (const group of groups) {
    assert.equal(next.messages.find(message => message.tool_call_id === group.results[0].id)?.content, group.results[0].payload);
    const packed = next.messages.find(message => message.tool_call_id === group.results[1].id)?.content;
    assert.ok(packed, 'Preserve every original call/result pair');
    if (packed !== group.results[1].payload) {
      packedCompanions++;
      const handle = packed.match(/^\[observation (\S+) -/)?.[1];
      assert.ok(handle, 'A packed historical result has a durable recall handle');
      const pages = recall(handle, 1, f.chat.id).pages;
      assert.equal(Array.from({ length: pages }, (_, i) => recall(handle, i + 1, f.chat.id).text).join(''), group.results[1].payload);
      assert.equal(recall(handle, 1, 'another-conversation'), null);
      const original = JSON.parse(group.results[1].payload);
      const recovered = await executeTool('read_file', { path: original.path },
        { conversationId: f.chat.id, runId: f.runId, workspace: f.temp.path });
      assert.equal(recovered.result.unchanged, undefined,
        'An on-demand packed companion is no longer a visible read: return its bytes, not a pointer to missing context');
      assert.equal(recovered.result.content, original.content);
      assert.equal(recovered.result.contextRecovery?.reason, 'packed');
    }
    assert.deepEqual(next.messages.find(message => message.tool_calls?.some(call => call.id === group.calls[0].id)).tool_calls, group.calls);
    for (const call of group.calls) assert.equal(next.messages.filter(message => message.tool_call_id === call.id).length, 1);
  }
  assert.ok(packedCompanions >= 2, `Sub-threshold companions can yield under pressure rather than remain permanently pinned: ${packedCompanions} packed, ${next.maxTokens} reply tokens, ${JSON.stringify(next.shape)}`);
  assert.ok(next.maxTokens >= 4096, 'History must leave a useful implementation reply');
  const before = await f.prepare(12);
  closeDb();
  assert.deepEqual((await f.prepare(13)).messages, before.messages, 'On-demand archives survive SQLite reopen');
}));

for (const paged of [false, true]) test(`a larger explicit task input stays exact through compaction (${paged ? 'paged' : 'whole'})`, () => asCodingWorker(async () => {
  const f = fixture(0, 'Implement the original and extended requirements in brief.txt.');
  const brief = Array.from({ length: 160 }, (_, i) => `Rule ${i}: Preserve exact arithmetic, validation and caller input. Keep every requirement.`).join('\n');
  writeFileSync(join(f.temp.path, 'brief.txt'), brief);
  const inputs = paged
    ? [await f.read({ path: 'brief.txt', start_line: 1, max_lines: 80 }, 1), await f.read({ path: 'brief.txt', start_line: 81, max_lines: 80 }, 2)]
    : [await f.read({ path: 'brief.txt' }, 1)];
  let compactions = 0;
  for (let i = 0; i < 8; i++) {
    writeFileSync(join(f.temp.path, `module-${i}.txt`), sized('Later source evidence.\n', 8500));
    await f.read({ path: `module-${i}.txt` }, i + 3);
    const next = await f.prepare(i + 4);
    compactions += Number(next.shape.compacted);
    for (const input of inputs) assert.ok(next.messages.find(message => message.tool_call_id === input.id)?.content === input.payload, 'The complete exact requirement pages stay available');
  }
  assert.ok(compactions > 0);
  const before = await f.prepare(14);
  closeDb();
  assert.deepEqual((await f.prepare(15)).messages, before.messages);
}));

test('an unrelated basename or a large named file cannot monopolize the input budget', () => asCodingWorker(async () => {
  for (const request of ['Read docs/brief.txt and preserve it.', 'Read brief.txt.bak and preserve it.', 'Read brief.txt and preserve it.']) {
    const f = fixture(0, request);
    // The third case is an exact reference but exceeds the bounded input share.
    writeFileSync(join(f.temp.path, 'brief.txt'), sized('Original input body.\n', request.includes('Read brief.txt and') ? 48000 : 5500));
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
  const budget = requestWindow(f.cfg).budget.input;
  f.cfg.agentIdentity += 'x'.repeat(tokenCounter().bytes(Math.max(0, budget - 1200 - estimateTokens(initial.messages))));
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
  const originalId = 'original-named-input-task';
  insertRun({ id: originalId, conversation_id: parentChat.id, status: 'completed', workspace: f.temp.path,
    endpoint: 'test', model: 'fixture', started: Date.now() - 10000 });
  addMessage(parentChat.id, 'user', 'Implement the exact rules in ./brief.txt. Keep uploads and ZIP exports functional.', { runId: originalId });
  bindRunToTask(originalId);
  const parentId = 'named-input-parent';
  insertRun({ id: parentId, conversation_id: parentChat.id, status: 'running', workspace: f.temp.path,
    endpoint: 'test', model: 'fixture', started: Date.now() });
  addMessage(parentChat.id, 'user', 'Yes, continue with Mia.', { runId: parentId });
  bindRunToTask(f.runId, { parentRunId: parentId });
  writeFileSync(join(f.temp.path, 'brief.txt'), Array.from({ length: 40 }, (_, i) => `Rule ${i}: ${'Original exact requirement. '.repeat(4)}`).join('\n'));
  const first = await f.read({ path: 'brief.txt', start_line: 1, max_lines: 20 }, 1);
  const second = await f.read({ path: 'brief.txt', start_line: 21, max_lines: 20 }, 2);
  await f.prepare(3);
  writeFileSync(join(f.temp.path, 'invented.txt'), sized('A competing coordinator interpretation.\n', 21000));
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
  // A 32 KB assignment: with the visible-text count the 8.7 KB one no longer brings the source to the boundary.
  const f = fixture(32000);
  const initial = await f.prepare(1);
  const read = await f.read({ path: 'index.html' }, 1);
  assert.ok(read.handle, 'The real filesystem result is large enough to use the durable archive');
  const next = await f.prepare(2);
  const soft = requestWindow(f.cfg).budget.input;
  // Platform tool/environment instructions differ. Keep a substantial mandatory
  // head; the next assertion measures the actual tight source+output boundary.
  assert.ok(initial.estimatedTokens >= f.cfg.contextTokens / 3 && initial.estimatedTokens < f.cfg.contextTokens * 0.55,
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
  assert.ok(recoveryNote(recovery.messages, 'recover_output'));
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
  const f = fixture(PRESSURE_REQUEST);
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
  const f = fixture(PRESSURE_REQUEST);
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
  assert.ok(recoveryNote(recovered.messages, 'recover_output'));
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
  assert.ok(recoveryNote(next.messages, 'recover_output'));
  assert.ok(next.maxTokens >= 1024);
  assert.ok(getAgentState(f.chat.id).compaction, 'Old history was actually compacted around the working input');
}));

test('physical pressure retires the older working exchange, and another run does not inherit it', () => asCodingWorker(async () => {
  const f = fixture(PRESSURE_REQUEST);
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
  // Assignments sized for the visible-text count: the source must again sit above the soft target.
  const f = fixture(45000);
  const read = await f.read({ path: 'index.html' }, 1);
  const prepared = await f.prepare(2);
  const soft = requestWindow(f.cfg).budget.input;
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
  // Sized for the visible-text count, so the reply before the cutoff is again below the soft reserve.
  const f = fixture(34000);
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
  const planned = requestWindow(f.cfg).budget.reserve;
  assert.ok(recovered.maxTokens >= planned,
    `Optional source must yield for complete-tool output after recovery (${recovered.maxTokens} < ${planned})`);
  assert.ok(recoveryNote(recovered.messages, 'recover_output'),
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
