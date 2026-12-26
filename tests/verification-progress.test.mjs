import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RunProgress, PROGRESS_CORRECTION } from '../lib/agent/runProgress.ts';
import { verificationForModel } from '../lib/review/verification.ts';
import { observeProgress } from '../lib/agent/runLoopDispatch.ts';
import { addMessage, closeDb, createConversation, finishRun, getAgentState, getRun, listMessages, saveContract } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { runChat } from '../lib/agent/llm.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

const cleanup = [], original = { ...process.env }, sha = text => createHash('sha256').update(text).digest('hex');
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
test('an unsaved check loop survives cosmetic changes and resets on evidence or user steering', () => {
  const progress = new RunProgress();
  const refuse = () => progress.observe('revise_checks', {}, { saved: false, notSaved: [{ at: 'checks[0]' }] }, 'done');
  const verify = () => progress.observe('verify_task', {}, { passed: false, results: [] }, 'error');
  assert.ok(verify().fresh);
  for (const reset of [
    () => progress.observe('revise_checks', {}, { saved: true, version: 2 }, 'done'),
    () => progress.observe('edit_file', { path: 'notes.md' }, { sha256: sha('edited') }, 'done'),
    () => progress.resetForUserMessage(),
  ]) {
    assert.equal(refuse().warning, false);
    assert.equal(verify().fresh, false);
    assert.equal(progress.observe('set_task_contract', {}, { saved: false }, 'done').warning, true);
    assert.match(progress.instruction(), /one corrected revise_checks item/);
    for (let i = 0; i < 4; i++) assert.equal(refuse().stop, false, 'delivery is required');
    progress.correctionDelivered();
    assert.equal(refuse().stop, false);
    progress.correctionDelivered();
    assert.ok(progress.observe('revise_checks', {}, { error: 'Invalid arguments' }, 'error').stop);
    assert.match(progress.reason(), /revise checks/);
    reset();
    assert.equal(progress.shouldStop(), false);
    assert.equal(progress.instruction(), '');
  }
});

for (const repair of [false, true]) test(`repeated refused checks in the run loop: ${repair ? 'a valid repair resumes verification' : 'stop before exhaustion'}`, async () => {
  const temp = tempWorkspace();
  cleanup.push(() => { closeDb(); temp.cleanup(); });
  useProvider('http://127.0.0.1:1/v1', { SPARK_CHAT_DB: join(temp.path, 'profile.sqlite'), LLM_MAX_ROUNDS: '30', LLM_CONTEXT_TOKENS: '32768' });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, 'config.env');
  process.env.SPARK_AGENT_HOME = join(temp.path, 'agent');
  writeFileSync(join(temp.path, 'sample.txt'), 'verified sample');
  const chat = createConversation('Refused revisions'), entry = beginRun(chat.id, temp.path, 'test', 'test-model');
  cleanup.push(() => { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); });
  addMessage(chat.id, 'user', 'Check that sample.txt contains verified sample.', { runId: entry.run.id });
  let rounds = 0, warned = false, fixed = false;
  const provider = await fakeProvider((body, response) => {
    if (!body.tools?.length) return reply(response, { content: 'The file check is missing and verification is incomplete.' });
    rounds++;
    if (rounds === 1) return reply(response, { calls: [{ name: 'set_task_contract', args: { objective: 'Check sample',
      requirements: [{ kind: 'artifact', requirement: 'sample.txt contains verified sample', checks: [] }] } }] });
    if (fixed) return reply(response, { content: 'The sample.txt content check passed.' });
    warned ||= JSON.stringify(body.messages).includes('one corrected revise_checks item');
    fixed = warned && repair;
    const check = { kind: 'file_contains', target: 'sample.txt', expected: 'verified sample', description: 'Check ' + rounds };
    reply(response, { calls: [{ name: 'revise_checks', args: { checks: [fixed ? { ...check, requirement: 'r1' } : check] } },
      ...(fixed ? [{ name: 'verify_task', args: { outputs: ['sample.txt'] } }] : [])] });
  });
  cleanup.push(() => provider.close());
  process.env.LLM_TEST_URL = provider.url;
  const result = await runChat(chat.id, () => {}, { runId: entry.run.id, workspace: temp.path, endpoint: 'test', model: 'test-model', signal: entry.controller.signal });
  assert.ok(warned);
  assert.ok(rounds <= 5);
  assert.equal(result.status, repair ? 'completed' : 'needs_review');
  assert.equal(getAgentState(chat.id).verification?.passed === true, repair);
  assert.equal(provider.requests.filter(body => !body.tools?.length).length, repair ? 0 : 1);
});

function receipt(clock = '12:31:05', source = sha('current HTML')) {
  return { passed: true, checksPassed: true, acceptanceCoverage: { complete: true, requirements: [{ requirement: 'Purchased product appears in history', status: 'covered' }], errors: [] },
    contractHash: sha('same criteria'), artifacts: [{ path: 'index.html', sha256: source, bytes: 123 }], checkedAt: Date.now(),
    projectChecks: { notes: [], configFiles: [{ path: 'package.json', sha256: sha('pinned checks'), bytes: 20 }] },
    results: [
      { check: { kind: 'browser', target: 'index.html', description: 'Visible purchased product', assertion: 'text_contains', selector: '#history', expected: 'Midnight Assembly' }, passed: true, detail: '1 element(s) passed text_contains',
        evidence: { path: 'index.html', assertion: { passed: true, matched: 1, assertion: { assertion: 'text_contains', selector: '#history', expected: 'Midnight Assembly' },
          elements: [{ tag: 'div', visible: true, text: `${clock} — 3× Midnight Assembly` }], resources: { readPixels: 0 } }, execution: { mode: 'isolated_scenario', setupActions: 6, interactiveSessionReused: false }, runtimeErrors: [], blockedRequests: 0, externalRequests: [] } },
      { check: { kind: 'file_exists', target: 'index.html', description: 'Independent artifact check' }, passed: true, detail: 'HTML parsed and loaded', evidence: { path: 'index.html', sha256: source } },
    ] };
}
function measured(result) { return verificationForModel(result); }

test('passing typed assertions do not renew progress through diagnostic DOM samples, while raw evidence remains exact', () => {
  const tracker = new RunProgress(), first = measured(receipt()), second = measured(receipt('12:34:07')), saved = structuredClone(second);
  assert.equal(tracker.observe('verify_task', {}, first, 'done').fresh, true);
  assert.equal(tracker.observe('verify_task', {}, second, 'done').fresh, false);
  assert.deepEqual(second, saved);
  assert.match(second.results[0].evidence.assertion.elements[0].text, /12:34:07/);
});

test('receipt version covers canonical criteria, artifact bytes and project configuration without execution time', () => {
  const value = receipt(), projected = measured(value);
  assert.match(projected.evidenceVersion, /^[a-f0-9]{64}$/);
  assert.equal(measured({ ...value, checkedAt: value.checkedAt + 500 }).evidenceVersion, projected.evidenceVersion);
  for (const change of [v => v.contractHash = sha('new criteria'), v => v.artifacts[0].sha256 = sha('new HTML'), v => v.projectChecks.configFiles[0].sha256 = sha('new checks')]) {
    const changed = structuredClone(value); change(changed);
    assert.notEqual(measured(changed).evidenceVersion, projected.evidenceVersion);
    const tracker = new RunProgress(); tracker.observe('verify_task', {}, projected, 'done');
    assert.equal(tracker.observe('verify_task', {}, measured(changed), 'done').fresh, true);
  }
  const many = receipt();
  many.artifacts.push({ path: 'assets/other.txt', sha256: sha('other artifact'), bytes: 19 });
  many.projectChecks.configFiles.push({ path: 'test/config.json', sha256: sha('configuration'), bytes: 40 });
  const reordered = structuredClone(many);
  reordered.artifacts.reverse(); reordered.projectChecks.configFiles.reverse();
  for (const file of [...reordered.artifacts, ...reordered.projectChecks.configFiles]) file.path = './' + (process.platform === 'win32' ? file.path.toUpperCase().replaceAll('/', '\\') : file.path);
  assert.equal(measured(reordered).evidenceVersion, measured(many).evidenceVersion, 'Equivalent order and platform path aliases preserve input identity');
});

test('changed criteria, coverage, errors and failing evidence remain progress; partial and unversioned sources stay literal', () => {
  for (const change of [
    v => v.results[0].check.expected = 'Other product',
    v => v.acceptanceCoverage.requirements[0].status = 'missing',
    v => v.results[0].evidence.runtimeErrors.push('Unexpected error'),
    v => { v.results[0].passed = false; v.results[0].evidence.assertion.passed = false; v.passed = false; },
  ]) {
    const tracker = new RunProgress(), value = measured(receipt()); tracker.observe('verify_task', {}, value, 'done');
    const changed = structuredClone(value); change(changed);
    assert.equal(tracker.observe('verify_task', {}, changed, 'done').fresh, true);
  }
  for (const makeLiteral of [v => { v.passed = false; v.checksPassed = false; }, v => v.cancelled = true,
    v => { v.results[1].passed = false; }, v => { delete v.results[1].passed; },
    v => { delete v.evidenceVersion; delete v.results[1].evidence.sha256; },
    v => { v.results[0].check.kind = 'file_contains'; },
  ]) {
    const tracker = new RunProgress(), first = measured(receipt()), next = measured(receipt('12:34:07'));
    makeLiteral(first); makeLiteral(next); tracker.observe('verify_task', {}, first, 'done');
    assert.equal(tracker.observe('verify_task', {}, next, 'done').fresh, true);
  }
  const legacy = new RunProgress(), a = measured(receipt()), b = measured(receipt('12:34:07'));
  delete a.evidenceVersion; delete b.evidenceVersion;
  legacy.observe('verify_task', {}, a, 'done');
  assert.equal(legacy.observe('verify_task', {}, b, 'done').fresh, false, 'An exact matching artifact SHA supports historical receipts');
  const browser = new RunProgress(); browser.observe('browser', { action: 'open' }, { page: 'Order 12:31:05' }, 'done');
  assert.equal(browser.observe('browser', { action: 'open' }, { page: 'Order 12:34:07' }, 'done').fresh, true, 'Ordinary browser content is not normalized');
});

test('exact verification receipt aliases share page progress through production history lookup; older findings and missing pages stay available', async () => {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  useProvider('http://127.0.0.1:1/v1', { SPARK_CHAT_DB: join(temp.path, 'profile.sqlite') });
  const chat = createConversation('Receipt pages'), other = createConversation('Foreign receipt');
  const tracker = new RunProgress(), ctx = { conversationId: chat.id, progress: tracker, emit() {} };
  const value = measured(receipt()); value.results[0].evidence.assertion.elements[0].text += ' long diagnostic'.repeat(900);
  const first = addMessage(chat.id, 'tool', JSON.stringify(value), { name: 'verify_task', state: 'done' });
  const second = addMessage(chat.id, 'tool', JSON.stringify({ ...value, checkedAt: Date.now() + 1 }), { name: 'verify_task', state: 'done' });
  async function recall(id, page = 1) {
    const args = { query: id, page }, output = await executeTool('history_recall', args, { conversationId: chat.id, workspace: temp.path });
    const before = tracker.revision(); observeProgress(ctx, 'history_recall', args, output.result, 'done', 'test-call');
    return { fresh: tracker.revision() !== before, output: output.result };
  }
  assert.equal((await recall(first.id)).fresh, true);
  assert.equal((await recall(second.id)).fresh, false, 'Renaming the equivalent recorded receipt cannot reset progress');
  assert.equal((await recall(second.id, 2)).fresh, true, 'A genuinely unseen diagnostic page remains available');
  const note = addMessage(chat.id, 'assistant', 'A qualified independent finding that was not delivered in this attempt.');
  assert.equal((await recall(note.id)).fresh, true);
  const foreign = addMessage(other.id, 'tool', JSON.stringify(value), { name: 'verify_task', state: 'done' });
  assert.equal((await recall(foreign.id)).output.matches, 0);
  const stored = listMessages(chat.id).find(row => row.id === first.id);
  assert.equal(stored.content, JSON.stringify(value));
});

for (const followCorrection of [false, true]) test(`real tool loop receives closure correction before ${followCorrection ? 'delivering the verified answer' : 'recorded-evidence closing assessment'}`, async () => {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  useProvider('http://127.0.0.1:1/v1', { SPARK_CHAT_DB: join(temp.path, 'profile.sqlite'), LLM_MAX_ROUNDS: '20', LLM_CONTEXT_TOKENS: '65536' });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, 'config.env'); process.env.SPARK_AGENT_HOME = join(temp.path, 'agent');
  writeFileSync(join(temp.path, 'sample.txt'), 'verified sample');
  const chat = createConversation('Verification receipt loop'), entry = beginRun(chat.id, temp.path, 'test', 'test-model');
  cleanup.push(() => { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); });
  addMessage(chat.id, 'user', 'Verify sample.txt and return the supported result.', { runId: entry.run.id });
  saveContract(chat.id, { objective: 'Verify sample', scope: ['sample.txt'], constraints: [], acceptance: ['Sample is correct'], checks: [{ kind: 'file_contains', target: 'sample.txt', expected: 'verified sample', description: 'Exact sample' }], decisions: [], risks: [], runId: entry.run.id });
  const provider = await fakeProvider((body, response) => {
    const capable = body.tools?.some(tool => tool.function.name === 'verify_task');
    const corrected = body.messages.some(message => typeof message.content === 'string' && message.content.includes(PROGRESS_CORRECTION));
    if (!capable || corrected && followCorrection) return reply(response, { content: 'The exact sample check passed on the current file. There are no unresolved findings.' });
    const last = listMessages(chat.id).filter(row => row.name === 'verify_task').at(-1);
    reply(response, { calls: [...(last ? [{ name: 'history_recall', args: { query: last.id, page: 1 } }] : []), { name: 'verify_task', args: { outputs: ['sample.txt'] } }] });
  }); cleanup.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const outcome = await runChat(chat.id, () => {}, { runId: entry.run.id, workspace: temp.path, endpoint: 'test', model: 'test-model', signal: entry.controller.signal });
  assert.ok(provider.requests.length < 10, 'Fresh receipt IDs cannot prolong repeated unchanged verification');
  const corrective = provider.requests.find(body => body.tools?.some(tool => tool.function.name === 'verify_task') && body.messages.some(message => typeof message.content === 'string' && message.content.includes(PROGRESS_CORRECTION)));
  assert.ok(corrective, 'The model gets the correction in a real action-capable request');
  assert.match(PROGRESS_CORRECTION, /final|deliver/i);
  assert.equal(outcome.status, 'completed');
  assert.equal(provider.requests.filter(body => !body.tools?.length).length, followCorrection ? 0 : 1,
    'Ignoring the correction ends action execution; a complete closing answer still needs current evidence gates');
  assert.equal(outcome.reason, '');
  assert.equal(getAgentState(chat.id).verification.passed, true, 'The progress outcome does not rewrite actual successful checks');
  assert.equal(readFileSync(join(temp.path, 'sample.txt'), 'utf8'), 'verified sample');
});
