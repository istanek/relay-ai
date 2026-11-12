import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { addMessage, closeDb, createConversation, getObservation, insertRun, listMessages, runContextBlocks, saveRunContextBlock } from '../lib/storage/db.ts';
import { bindRunToTask, taskContext } from '../lib/team/taskCoordinator.ts';
import { runEvidenceContract } from '../lib/prompt/runEvidenceContext.ts';
import { runContextBlock } from '../lib/prompt/runContext.ts';
import { prepareMessages, requiredInputReserve } from '../lib/prompt/assembly.ts';
import { archiveIfLarge, withHandle } from '../lib/prompt/observations.ts';
import { resolveEndpoint } from '../lib/models/provider.ts';
import { asCodingWorker, workerInstruction } from '../lib/team/workerPolicy.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { contractInput, tempWorkspace, useProvider } from './helpers.mjs';
import { contractForModel } from '../lib/harness/contract.ts';

const original = { ...process.env }, cleanups = [];
afterEach(() => {
  closeDb(); for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
const sized = (text, size) => text.repeat(Math.ceil(size / text.length)).slice(0, size);
const parts = contract => ({ runStart: new Date('2026-11-03T12:00:00Z'), taskState: '', memoryChanges: '',
  contract, plan: [], startJudgment: '', scheduled: '', recovery: '', handoffReference: '', outputRecovery: '', firstRoundNote: '' });
const contractFrom = block => JSON.parse(block.split('\n\n').find(section => section.startsWith('Task contract')).split('\n')[1]);
const largeContract = () => ({ objective: sized('Repair the assigned page without changing its original requirements. ', 125), scope: ['index.html'],
  constraints: [sized('Keep the source local and retain all accessibility behavior. ', 220), sized('Preserve the existing data and every requested interaction. ', 220), sized('Keep every original criterion and report evidence of remaining defects. ', 220)],
  acceptance: Array.from({ length: 18 }, (_, i) => sized(`Requirement ${i}: preserve exact behavior, state and accessible feedback. `, 160)),
  decisions: [sized('Use the existing implementation and repair the recorded behavior. ', 140)], risks: [sized('A passed file check alone is not evidence of working interactions. ', 119)],
  checks: Array.from({ length: 18 }, (_, i) => ({ kind: 'file_contains', target: 'index.html',
    description: sized(`Check ${i}: retain the original feature marker and all required source. `, 160), expected: sized(`feature-${i}-`, 80) })),
  coverageVersion: 1, coverage: Array.from({ length: 18 }, (_, i) => ({ acceptanceIndex: i, kind: 'artifact', checkIndexes: [i] })) });

async function fixture() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider('http://127.0.0.1:1/v1');
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_CHAT_DB: join(temp.path, 'context.sqlite'), SPARK_MCP_SERVERS: '' });
  const parent = createConversation('Contract owner'), child = createConversation('Implementation worker');
  const insert = (id, chat) => insertRun({ id, conversation_id: chat.id, status: 'running', workspace: temp.path, endpoint: 'test', model: 'fixture', started: Date.now() });
  insert('parent', parent); bindRunToTask('parent');
  await executeTool('set_task_contract', contractInput(largeContract()), { conversationId: parent.id, runId: 'parent', workspace: temp.path });
  insert('worker', child); bindRunToTask('worker', { parentRunId: 'parent' });
  const context = { conversationId: child.id, runId: 'worker', workspace: temp.path };
  const contract = runEvidenceContract(child.id, 'worker').contract;
  return { temp, parent, child, context, contract, fields: { ...parts(contract), runId: 'worker', contractVersion: taskContext('worker').contractVersion } };
}

test('run contract projection preserves every semantic field and leaves legacy/stored blocks untouched', async () => {
  const f = await fixture(), before = JSON.stringify(f.contract);
  assert.ok(before.length > 8000, `The contract matches the live worker footprint: ${before.length}`);
  const legacy = runContextBlock(parts(f.contract)); saveRunContextBlock('parent', legacy);
  const current = runContextBlock(f.fields), projected = contractFrom(current);
  assert.deepEqual(projected, { contract: contractForModel(f.contract), contractVersion: 1, recall: 'contract:worker' });
  assert.ok(projected.contract.includes(f.contract.objective));
  for (const requirement of f.contract.requirements) assert.ok(projected.contract.includes(requirement.text), `${requirement.id} is not shortened`);
  assert.ok(legacy.length - current.length > 3000, `Exact check specs no longer occupy the permanent working context: ${legacy.length} -> ${current.length}`);
  assert.deepEqual(contractFrom(legacy), f.contract, 'No-run-ID callers retain their complete existing contract');
  for (const contractVersion of [undefined, 0]) {
    const unbound = runContextBlock({ ...parts(f.contract), runId: 'legacy-run', contractVersion });
    assert.equal(unbound, legacy, 'A run ID without a canonical version cannot replace checks with an unresolvable reference');
  }
  assert.equal(runContextBlocks(f.parent.id).get('parent'), legacy, 'Previously stored blocks are never migrated or rewritten');
  assert.equal(runContextBlock(f.fields), current, 'Unchanged state keeps the exact prefix');
  assert.equal(JSON.stringify(f.contract), before);
  assert.deepEqual(runEvidenceContract(f.child.id, 'worker').contract, f.contract);
});

test('worker projection recalls the exact inherited contract through its own conversation and rejects foreign IDs', async () => {
  const f = await fixture(), query = contractFrom(runContextBlock(f.fields)).recall;
  let text = '';
  for (let page = 1, pages = 1; page <= pages; page++) {
    const result = await executeTool('history_recall', { query, page }, f.context);
    pages = result.result.pages; text += result.result.text;
  }
  const saved = JSON.parse(text.slice(text.indexOf('\n') + 1).trim());
  assert.deepEqual(saved.contract, f.contract);
  assert.equal(saved.contract.requirements.length, 18);
  assert.equal(saved.contract.runId, 'parent', 'Canonical provenance is not rewritten to enable child lookup');
  await assert.rejects(executeTool('history_recall', { query: 'contract:parent' }, f.context), /does not belong/);
  await assert.rejects(executeTool('history_recall', { query }, { ...f.context, conversationId: f.parent.id }), /does not belong/);
});

test('32k coding worker keeps current source with less mandatory verifier overhead and stable repeated preparation', async () => {
  const f = await fixture();
  return asCodingWorker(async () => {
    const request = sized('Implement the assigned shop defects. Preserve all original requirements and inspect the source before editing. ', 3753);
    addMessage(f.child.id, 'user', request, { runId: 'worker' });
    const block = runContextBlock(f.fields);
    const cfg = { endpoint: resolveEndpoint('test'), model: 'fixture', contextTokens: 32768, maxTokens: 16384, outputReserve: 16384,
      temperature: 0, enableThinking: false, skipAuxiliaryReduction: true,
      agentIdentity: sized('Mia implements the assigned changes and preserves every inherited requirement. ', 4811) + workerInstruction(),
      agentMemory: sized('Earlier work identified defects that still require source changes and actual checks. ', 2735),
      runContext: { runId: 'worker', block } };
    const oldReserve = requiredInputReserve(f.child.id, 1, { ...cfg, runContext: { runId: 'worker', block: runContextBlock(parts(f.contract)) } }, f.temp.path);
    const newReserve = requiredInputReserve(f.child.id, 1, cfg, f.temp.path);
    // The projection keeps requirement and check labels and drops exact check specs: about 1.1k tokens for this contract.
    assert.ok(oldReserve - newReserve > 1000,`Permanent input reserve is smaller: ${oldReserve} -> ${newReserve}`);
    const prepare = async index => {
      const reserve = requiredInputReserve(f.child.id, index, cfg, f.temp.path);
      const actual = { ...cfg, maxTokens: Math.max(128, Math.min(cfg.maxTokens, cfg.contextTokens - reserve)) };
      const output = await prepareMessages(f.child.id, index, actual, f.temp.path);
      assert.ok(output.estimatedTokens + actual.maxTokens <= cfg.contextTokens);
      return { ...output, maxTokens: actual.maxTokens };
    };
    const record = async (path, chars, index) => {
      writeFileSync(join(f.temp.path, path), sized(`const source_${index} = "preserve exact current source";\n`, chars));
      const args = { path }, result = await executeTool('read_file', args, f.context), payload = JSON.stringify(result.result);
      const archived = archiveIfLarge(f.child.id, 'read_file', payload, index), id = `read-${index}`;
      addMessage(f.child.id, 'assistant', '', { runId: 'worker', toolCalls: JSON.stringify([{ id, type: 'function', function: { name: 'read_file', arguments: JSON.stringify(args) } }]) });
      addMessage(f.child.id, 'tool', withHandle(payload, archived.handle), { runId: 'worker', name: 'read_file', toolCallId: id, state: 'done' });
      return { id, payload, handle: archived.handle };
    };
    await prepare(1);
    const first = await record('part-a.js', 19292, 1);
    await prepare(2);
    const second = await record('part-b.js', 7174, 2);
    const prepared = await prepare(3);
    for (const read of [first, second]) {
      assert.equal(prepared.messages.find(message => message.tool_call_id === read.id)?.content, read.payload);
      if (read.handle) assert.equal(getObservation(read.handle).packed_at, null);
    }
    assert.ok(prepared.maxTokens >= 1024, 'A useful reply remains beside both exact source pages');
    const rows = listMessages(f.child.id), same = await prepare(4);
    assert.deepEqual(same.messages, prepared.messages);
    assert.equal(same.maxTokens, prepared.maxTokens);
    assert.deepEqual(listMessages(f.child.id), rows);
    assert.deepEqual(runEvidenceContract(f.child.id, 'worker').contract, f.contract, 'Working projection never weakens verifier input');
  });
});
