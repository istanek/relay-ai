import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, insertRun, finishRun, listMessages, saveMemory } from '../lib/db.ts';
import { prepareMessages, requiredInputReserve, sourceReadBudget, estimateTokens } from '../lib/context.ts';
import { plannedOutputReserve } from '../lib/contextPolicy.ts';
import { executeTool, availableTools } from '../lib/tools.ts';
import { resolveEndpoint } from '../lib/provider.ts';
import { RunProgress } from '../lib/runProgress.ts';
import { pageSource, sourcePageWireBytes } from '../lib/sourcePaging.ts';
import { sourceReadCoverage } from '../lib/sourceReadCoverage.ts';
import { asCodingWorker, workerInstruction } from '../lib/workerPolicy.ts';
import { beginRun } from '../lib/runs.ts';
import { runChat } from '../lib/llm.ts';
import { getBot } from '../lib/bots.ts';
import { splitHandle } from '../lib/observations.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  closeDb(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
const sized = (text, length) => text.repeat(Math.ceil(length / text.length)).slice(0, length);
const digest = text => createHash('sha256').update(text).digest('hex');

function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider('http://127.0.0.1:1/v1');
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_CHAT_DB: join(temp.path, 'paging.sqlite'), SPARK_MCP_SERVERS: '' });
  const chat = createConversation('Bounded real source pages'), runId = 'source-paging';
  insertRun({ id: runId, conversation_id: chat.id, status: 'running', workspace: temp.path, endpoint: 'test', model: 'fixture', started: Date.now() });
  addMessage(chat.id, 'user', sized('Repair only the fictional coffee page; preserve all original acceptance requirements. ', 2854), { runId });
  const cfg = { endpoint: resolveEndpoint('test'), model: 'fixture', contextTokens: 32768, maxTokens: 16384, outputReserve: 16384,
    temperature: 0, enableThinking: false, skipAuxiliaryReduction: true,
    agentIdentity: sized('Implement the assigned repair and preserve its frozen checks. ', 611) + workerInstruction(),
    agentMemory: sized('Previous isolated fixture outcomes are retained as historical evidence. ', 2735),
    runContext: { runId, block: sized('Current task requirements and ownership remain binding. ', 5297) } };
  let serial = 0;
  const recordBatch = (calls, results) => {
    const toolCalls = calls.map(call => ({ id: `page-${++serial}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }));
    addMessage(chat.id, 'assistant', '', { runId, toolCalls: JSON.stringify(toolCalls) });
    results.forEach((outcome, index) => addMessage(chat.id, 'tool', JSON.stringify(outcome.result), { runId, name: calls[index].name, toolCallId: toolCalls[index].id, state: 'done' }));
    return toolCalls.map(call => call.id);
  };
  const context = { conversationId: chat.id, runId, workspace: temp.path };
  const budget = () => sourceReadBudget(chat.id, cfg, temp.path);
  const read = async args => {
    const allowance = budget() - 400;
    const outcome = await executeTool('read_file', args, { ...context, sourcePageBytes: allowance });
    const [id] = recordBatch([{ name: 'read_file', args }], [outcome]);
    assert.ok(sourcePageWireBytes(outcome.result) <= allowance, 'The fully escaped result including recovery metadata fits its allowance');
    return { ...outcome.result, id };
  };
  const prepare = async () => {
    const reserve = requiredInputReserve(chat.id, serial + 1, cfg, temp.path);
    const actual = { ...cfg, maxTokens: Math.max(128, Math.min(cfg.maxTokens, cfg.contextTokens - reserve)) };
    const prepared = await prepareMessages(chat.id, serial + 1, actual, temp.path);
    assert.ok(prepared.estimatedTokens + actual.maxTokens <= cfg.contextTokens);
    return { ...prepared, maxTokens: actual.maxTokens };
  };
  return { temp, chat, cfg, runId, context, budget, read, prepare, recordBatch };
}

test('the 32k worker pages oversized halves and retains two exact complementary pages after bookkeeping', () => asCodingWorker(async () => {
  const f = setup();
  const lines = Array.from({ length: 1262 }, (_, index) => `${String(index + 1).padStart(4, '0')} ${sized(index < 700 ? 'const value = "coffee\\night"; ' : 'render(\"control\"); ', index < 700 ? 49 : 38)}`);
  const source = lines.join('\n'); writeFileSync(join(f.temp.path, 'index.html'), source);
  await f.prepare();
  const first = await f.read({ path: 'index.html', start_line: 1, max_lines: 700 });
  assert.equal(first.sha256, digest(source));
  assert.equal(first.pageLimited, true); assert.ok(first.endLine < 700);
  assert.deepEqual(first.content.split('\n'), lines.slice(0, first.endLine));
  assert.equal(first.next.start_line, first.endLine + 1);
  await f.prepare();
  const second = await f.read(first.next);
  assert.equal(second.startLine, first.endLine + 1);
  for (const name of ['update_plan', 'list_files']) {
    f.recordBatch([{ name, args: {} }], [{ result: name === 'update_plan' ? { plan: [{ step: 'Repair a current function', status: 'in_progress' }] } : { entries: [{ path: 'index.html' }] } }]);
    await f.prepare();
  }
  const prepared = await f.prepare();
  for (const page of [first, second]) {
    const shown = JSON.parse(prepared.messages.find(message => message.tool_call_id === page.id)?.content ?? '{}');
    assert.equal(shown.content, page.content, 'Each current complementary page remains literal source, not a summary');
  }
  const tools = Math.ceil(Buffer.byteLength(JSON.stringify(availableTools())) / 3);
  assert.ok(prepared.maxTokens >= plannedOutputReserve(32768, 16384, tools) - 200, 'Paging preserves the normal reply reserve');
  assert.equal(f.budget(), f.budget(), 'Budget calculation does not mutate or revive historical evidence');
}));

test('a multi-read batch shares its actual allowance and cannot silently inject two oversized halves', () => asCodingWorker(async () => {
  const f = setup(), source = Array.from({ length: 1262 }, (_, i) => `${i}: const text = "\\escaped\\ \\"long content\\"";`).join('\n');
  writeFileSync(join(f.temp.path, 'index.html'), source); await f.prepare();
  const calls = [{ name: 'read_file', args: { path: 'index.html', start_line: 1, max_lines: 700 } }, { name: 'read_file', args: { path: 'index.html', start_line: 701, max_lines: 562 } }];
  const callBytes = estimateTokens([{ role: 'assistant', content: '', tool_calls: calls.map((call, index) => ({ id: `batch-${index}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } })) }]) * 3;
  const allowance = Math.floor((f.budget() - callBytes) / calls.length);
  const results = await Promise.all(calls.map(call => executeTool(call.name, call.args, { ...f.context, sourcePageBytes: allowance })));
  const ids = f.recordBatch(calls, results), prepared = await f.prepare();
  results.forEach((result, index) => {
    assert.equal(result.result.pageLimited, true); assert.ok(sourcePageWireBytes(result.result) <= allowance);
    assert.equal(JSON.parse(prepared.messages.find(message => message.tool_call_id === ids[index]).content).content, result.result.content);
    assert.equal(result.result.sha256, digest(source));
  });
}));

test('every requested source line remains exactly recoverable through next pages', async () => {
  const f = setup(), lines = Array.from({ length: 150 }, (_, i) => `${i}: ${'quotes "\\" café 😃 '.repeat(12)}`), source = lines.join('\n');
  writeFileSync(join(f.temp.path, 'index.html'), source);
  let args = { path: 'index.html', start_line: 1, max_lines: lines.length }, pages = [];
  while (args) {
    const outcome = await executeTool('read_file', args, { ...f.context, sourcePageBytes: 4096 });
    assert.ok(sourcePageWireBytes(outcome.result) <= 4096);
    pages.push(outcome.result); args = outcome.result.next;
    assert.ok(pages.length < 100);
  }
  assert.equal(pages.map(page => page.content).join('\n'), source);
  assert.ok(pages.length > 5);
  assert.deepEqual(sourceReadCoverage(pages, source).ranges, [{ first: 1, last: lines.length }]);
  assert.ok(pages.every(page => page.sha256 === digest(source)));
});

test('oversized Unicode lines return explicit exact fragments without false complete-line coverage', async () => {
  const f = setup(), source = `head\n${'😃"\\ café 🐈 '.repeat(800)}\ntail`;
  writeFileSync(join(f.temp.path, 'index.html'), source);
  let args = { path: 'index.html' }, pages = [];
  while (args) {
    const outcome = await executeTool('read_file', args, { ...f.context, sourcePageBytes: 3000 });
    const page = outcome.result; pages.push(page); args = page.next;
    assert.ok(sourcePageWireBytes(page) <= 3000); assert.equal(page.sha256, digest(source));
    if (page.fragment) {
      assert.equal(page.content, undefined);
      assert.equal(Array.from(page.fragment.text).length, page.fragment.endColumn - page.fragment.startColumn + 1);
      assert.equal(page.fragment.text.includes('\ufffd'), false);
    }
    assert.ok(pages.length < 100);
  }
  const fragments = pages.filter(page => page.fragment);
  assert.ok(fragments.length > 2);
  assert.equal(fragments.map(page => page.fragment.text).join(''), source.split('\n')[1]);
  assert.deepEqual(sourceReadCoverage([fragments[0]], source).ranges, []);
  assert.deepEqual(sourceReadCoverage(pages.filter(page => page !== fragments[1]), source).ranges, [{ first: 1, last: 1 }, { first: 3, last: 3 }]);
  assert.deepEqual(sourceReadCoverage(pages, source).ranges, [{ first: 1, last: 3 }]);
});

test('resegmented source fragments and changed cursor metadata cannot manufacture progress', () => {
  const progress = new RunProgress(), sha256 = 'a'.repeat(64), text = 'abcdef'.repeat(100);
  const result = (first, last) => ({ path: 'index.html', sha256, startLine: 1, totalLines: 1,
    fragment: { line: 1, startColumn: first, endColumn: last, totalColumns: text.length, text: text.slice(first - 1, last) } });
  progress.observe('read_file', {}, result(1, 300), 'done'); const a = progress.revision();
  progress.observe('read_file', {}, result(301, 600), 'done'); assert.ok(progress.revision() > a);
  const final = progress.revision();
  for (const [first, last] of [[1, 300], [1, 600], [150, 450], [220, 221]]) progress.observe('read_file', {}, { ...result(first, last), next: { start_column: last + 1 } }, 'done');
  assert.equal(progress.revision(), final);
  const full = new RunProgress(); full.observe('read_file', {}, { path: 'index.html', sha256, startLine: 1, content: text }, 'done');
  const known = full.revision(); full.observe('read_file', {}, result(20, 40), 'done'); assert.equal(full.revision(), known);
});

test('an unchanged page preserves its exact next cursor and new file bytes change the full hash', async () => {
  const f = setup(), source = Array.from({ length: 150 }, (_, i) => `row${i}: ${'value '.repeat(15)}`).join('\n');
  writeFileSync(join(f.temp.path, 'index.html'), source);
  const args = { path: 'index.html' }, context = { ...f.context, sourcePageBytes: 4096 };
  const first = await executeTool('read_file', args, context); f.recordBatch([{ name: 'read_file', args }], [first]);
  const again = await executeTool('read_file', args, context);
  assert.equal(again.result.unchanged, true); assert.equal(again.result.content, undefined);
  assert.deepEqual(again.result.next, first.result.next);
  writeFileSync(join(f.temp.path, 'index.html'), `${source}\nchanged`);
  const changed = await executeTool('read_file', args, context);
  assert.notEqual(changed.result.sha256, first.result.sha256); assert.ok(changed.result.content);
});

test('source inspection survives omitted pages, points to actual gaps, and finishes without repeating old ranges', async () => {
  const f = setup(), source = Array.from({ length: 150 }, (_, i) => `row${i}: ${'value '.repeat(15)}`).join('\n');
  writeFileSync(join(f.temp.path, 'index.html'), source);
  const context = { ...f.context, sourcePageBytes: 3000 };
  const read = async args => {
    const outcome = await executeTool('read_file', args, context);
    assert.ok(sourcePageWireBytes(outcome.result) <= context.sourcePageBytes, 'The accumulated cursor is inside the same wire allowance');
    f.recordBatch([{ name: 'read_file', args }], [outcome]);
    // Persisted source rows remain authoritative when compaction removes their text.
    saveMemory(f.chat.id, '', listMessages(f.chat.id).map(row => row.id));
    return outcome.result;
  };
  let page = await read({ path: 'index.html', start_line: 100, max_lines: 10 });
  assert.equal(page.next, undefined, 'This requested range fits, but is not the whole file');
  assert.equal(page.sourceInspection.next.start_line, 1);
  let previous = page.sourceInspection.readLines, calls = 1;
  while (!page.sourceInspection.complete) {
    page = await read(page.sourceInspection.next);
    assert.ok(page.sourceInspection.readLines > previous, 'Every suggested gap exposes actual new source');
    previous = page.sourceInspection.readLines;
    assert.ok(++calls < 30);
  }
  assert.equal(previous, 150); assert.equal(page.sourceInspection.next, undefined);
  const repeated = await read({ path: 'index.html', start_line: 1, max_lines: 1 });
  assert.equal(repeated.sourceInspection.complete, true, 'A late repeated read clearly says inspection has finished');
  writeFileSync(join(f.temp.path, 'index.html'), source.replace('row149:', 'changed149:'));
  const changed = await read({ path: 'index.html', start_line: 1, max_lines: 1 });
  assert.equal(changed.sourceInspection.complete, false);
  assert.equal(changed.sourceInspection.readLines, 1, 'A new full-file version cannot reuse old inspection');
  assert.equal(changed.sourceInspection.next.start_line, 2);
});

test('allowance follows actual model capacity and context pressure, and impossible pages fail explicitly', () => asCodingWorker(() => {
  const f = setup(), normal = f.budget();
  assert.ok(normal > 2000);
  assert.ok(sourceReadBudget(f.chat.id, { ...f.cfg, contextTokens: 65536 }, f.temp.path) > normal);
  assert.ok(sourceReadBudget(f.chat.id, f.cfg, f.temp.path, 0.65) < normal);
  assert.throws(() => pageSource({ path: 'x', bytes: 10000, sha256: 'a'.repeat(64), startLine: 1, totalLines: 1, truncated: false, content: 'x'.repeat(10000) }, 200), /No source fragment fits/);
}));

test('the production run loop delivers bounded literal pages from a provider multi-read batch', async () => {
  const f = setup(), source = Array.from({ length: 1262 }, (_, i) => `${i}: ${'const note = "coffee\\night"; '.repeat(3)}`).join('\n');
  writeFileSync(join(f.temp.path, 'index.html'), source);
  const requests = [];
  const provider = await fakeProvider((body, response) => {
    assert.equal(body.stream, true);
    requests.push(body);
    if (requests.length === 1) return reply(response, { calls: [
      { name: 'read_file', args: { path: 'index.html', start_line: 1, max_lines: 700 } },
      { name: 'read_file', args: { path: 'index.html', start_line: 701, max_lines: 562 } },
    ] });
    const results = body.messages.filter(message => message.role === 'tool' && message.name === 'read_file').map(message => JSON.parse(splitHandle(message.content).content));
    assert.equal(results.length, 2);
    for (const result of results) {
      assert.equal(result.pageLimited, true); assert.equal(result.sha256, digest(source));
      assert.ok(result.content.length > 100); assert.ok(result.next);
    }
    assert.equal(results[1].startLine, 701);
    reply(response, { content: 'Both requested starting ranges are visible. They are explicitly paginated; this is not a claim that the whole source was inspected.' });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { LLM_CONTEXT_TOKENS: '32768', LLM_MAX_TOKENS: '16384', LLM_MAX_ROUNDS: '6', SPARK_TASK_MAX_ROUNDS: '0' });
  const chat = createConversation('Read-only source pages'), entry = beginRun(chat.id, f.temp.path, 'test', 'fixture');
  cleanups.push(() => { finishRun(entry.run.id, 'stopped'); entry.dispose(); });
  addMessage(chat.id, 'user', 'Read the starting ranges of the two halves of index.html and report only whether source was visible. No edits, tests or whole-file review are requested.', { runId: entry.run.id });
  await asCodingWorker(() => runChat(chat.id, () => {}, { endpoint: 'test', model: 'fixture', workspace: f.temp.path, runId: entry.run.id,
    bot: { ...getBot('coder'), handoffs: false }, signal: entry.controller.signal, remainingMs: entry.remainingMs }));
  assert.equal(requests.length, 2);
  assert.ok(requests[1].max_tokens >= 8192, 'The actual dispatched batch preserves useful implementation output capacity');
  assert.ok(estimateTokens(requests[1].messages) + Math.ceil(Buffer.byteLength(JSON.stringify(requests[1].tools)) / 3) + requests[1].max_tokens <= 32768);
});
