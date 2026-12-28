import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, finishRun, getAgentState, getRun, listMessages, saveContract, saveVerification, setSetting } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { verifyTask, verificationForModel } from '../lib/review/verification.ts';
import { pathDigest } from '../lib/review/pathDigest.ts';
import { artifactManifest, contractDigest, verificationIsCurrent } from '../lib/review/artifactVerification.ts';
import { codingStore, pinCodingConfig, prepareCodingConfig } from '../lib/team/codingOrchestrationState.ts';
import { coordinatorProjectChecks, pinWorkerProjectChecks } from '../lib/review/codingVerification.ts';
import { recordTaskContract, markTaskAction, taskContext, taskEvents } from '../lib/team/taskCoordinator.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { runChat } from '../lib/agent/llm.ts';
import { defineContract } from '../lib/harness/contract.ts';
import { tempWorkspace, useProvider, fakeProvider, reply } from './helpers.mjs';

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup({ coding = false, persistent = false, request = 'Create report.txt containing the requested verified result.' } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider('http://127.0.0.1:1/v1');
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
    SPARK_CHAT_DB: persistent ? join(temp.path, 'profile.sqlite') : ':memory:', SPARK_MCP_SERVERS: '' });
  const chat = createConversation('Acceptance coverage'), entry = beginRun(chat.id, temp.path, 'test', 'fixture');
  cleanups.push(() => { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); });
  addMessage(chat.id, 'user', request, { runId: entry.run.id });
  if (coding) pinCodingConfig(entry.run.id, prepareCodingConfig(undefined, { endpoint: 'test', model: 'fixture' }));
  writeFileSync(join(temp.path, 'report.txt'), 'verified result');
  const contract = { objective: 'Create the requested report', scope: ['report.txt'], constraints: [], acceptance: ['The report contains verified result'], decisions: [], risks: [],
    checks: [{ kind: 'file_contains', target: 'report.txt', expected: 'verified result', description: 'Requested report content' }], proposedBy: 'agent', runId: entry.run.id };
  return { temp, chat, entry, contract, context: { conversationId: chat.id, runId: entry.run.id, workspace: temp.path } };
}
const mapped = contract => ({ ...contract, coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }] });
/** A contract in the current format, as set_task_contract saves it before work starts. */
const v2 = (input, runId) => defineContract(input, null, { runId, policy: { allowCommands: true }, frozen: false }).contract;

test('a missing final newline matters only outside a complete positive text match', async () => {
  const f = setup();
  const file = join(f.temp.path, 'report.txt');
  const body = 'Morning\nEvening';
  for (const [actual, expected, passed, kind = 'file_contains'] of [
    [body, body + '\n', true],
    [body, body + '\r\n', true],
    [body + '\r\n', body + '\n', true],
    [body + '\n', body + '\r\n', true],
    [body, 'Evening\n', false],
    [body + ' shift', body + '\n', false],
    [body, body + '\n\n', false],
    [body, body + ' \n', false],
    [body, 'Morning\r\nEvening\n', false],
    [body, 'morning\nEvening\n', false],
    [body, body + '\\n', false],
    ['', '\n', false],
    [body, body + '\n', true, 'file_not_contains'],
    [body + '\n', body + '\n', false, 'file_not_contains'],
    [body, 'Morning\n', true],
  ]) {
    writeFileSync(file, actual);
    const contract = v2({ objective: 'Check the report', requirements: [
      { kind: 'artifact', requirement: 'Check the report text', checks: [{ kind, target: 'report.txt', expected }] },
    ] }, f.entry.run.id);
    saveContract(f.chat.id, contract);
    const result = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
    const measured = result.results.find(item => item.checkId === 'c1');
    assert.equal(measured.passed, passed, JSON.stringify({ actual, expected, kind }));
    assert.equal(measured.check.expected, expected);
    assert.equal(measured.evidence.sha256, pathDigest('report.txt', f.temp.path));
    if (passed && kind === 'file_contains' && !actual.includes(expected)) {
      assert.equal(measured.evidence.finalNewlineDifference, true);
      assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), true);
      writeFileSync(file, expected);
      assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), false, 'even an equivalent edit needs fresh evidence');
    }
  }
});

test('a protected input changed after verification invalidates the saved pass', async () => {
  const f = setup({ request: 'Keep source.txt unchanged.' });
  const source = join(f.temp.path, 'source.txt');
  writeFileSync(source, 'original');
  const { contract } = defineContract({ objective: 'Protect the original source', requirements: [
    { requirement: 'Keep source.txt unchanged', kind: 'artifact', checks: [{ kind: 'file_unchanged', target: 'source.txt' }] },
  ] }, null, { runId: f.entry.run.id, policy: { allowCommands: true }, frozen: false, digest: target => pathDigest(target, f.temp.path) });
  saveContract(f.chat.id, contract);
  const result = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
  assert.equal(result.passed, true);
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), true);
  writeFileSync(source, 'replaced');
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), false);
});

test('a command check passes on its exit code and expected output; its description is never parsed', async () => {
  const f = setup();
  const script = join(f.temp.path, 'count.cjs'); writeFileSync(script, "process.stdout.write('52\\n');");
  saveContract(f.chat.id, v2({ objective: 'Count lines', requirements: [{ requirement: 'The total is 6001 lines', kind: 'behavior',
    checks: [{ kind: 'command', target: 'node count.cjs', expected: '6001', description: 'total lines = 6001' }] }] }, f.entry.run.id));
  let result = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
  let measured = result.results.find(item => item.checkId === 'c1');
  assert.equal(measured.evidence.exitCode, 0); assert.equal(measured.passed, false);
  assert.match(measured.detail, /expected output not found/); assert.equal(result.passed, false);
  writeFileSync(script, "process.stdout.write('6001\\n');");
  result = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
  measured = result.results.find(item => item.checkId === 'c1');
  assert.equal(measured.passed, true); assert.equal(result.passed, true);
  assert.equal(result.acceptanceCoverage.requirements[0].state, 'covered');
});

test('a requirement without a check that can prove it cannot complete; the same unfinished state ends as needs_review', async () => {
  const f = setup();
  await executeTool('set_task_contract', { objective: 'Implement the requested behavior',
    requirements: [{ requirement: 'Return the correct numeric ordering', kind: 'behavior' }] }, f.context);
  const provider = await fakeProvider((_body, response) => reply(response, { content: 'The task is complete.' }));
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const events = [], outcome = await runChat(f.chat.id, event => events.push(event), { endpoint: 'test', model: 'fixture', workspace: f.temp.path, runId: f.entry.run.id });
  assert.equal(outcome.status, 'needs_review');
  assert.match(outcome.reason, /Not yet proven: r1 \(needs a check that uses it/);
  assert.equal(provider.requests.length, 3, 'The same unfinished state is reported twice, then the run ends; no unbounded retry');
  const verification = getAgentState(f.chat.id).verification;
  assert.equal(verification.checksPassed, true); assert.equal(verification.results.length, 0);
  assert.equal(verification.passed, false); assert.equal(verification.acceptanceCoverage.complete, false);
  assert.ok(events.some(event => event.type === 'correction'));
});

test('legacy checks can all pass without certifying requirements they do not cover, including after reopen', async () => {
  const f = setup({ persistent: true });
  const legacy = { ...f.contract, acceptance: [...f.contract.acceptance, 'Legal approved the wording'] };
  saveContract(f.chat.id, legacy);
  const result = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
  assert.deepEqual(result.results.filter(item => item.checkId).map(item => [item.checkId, item.passed]), [['c1', true]]);
  assert.equal(result.checksPassed, true);
  assert.equal(result.passed, false);
  assert.deepEqual(result.acceptanceCoverage.requirements.map(item => [item.id, item.state]), [['r1', 'covered'], ['r2', 'unverified']]);
  assert.equal(verificationForModel(result).checksPassed, true);
  assert.equal(verificationForModel(result).acceptanceCoverage.complete, false);
  closeDb();
  assert.equal(getAgentState(f.chat.id).verification.passed, false);
  const reopened = getAgentState(f.chat.id).contract;
  assert.equal(reopened.version, 2, 'A stored legacy contract is read through the version 2 adapter');
  assert.deepEqual(reopened.requirements.map(item => item.text), legacy.acceptance, 'Reading a legacy contract never changes the requested outcomes');
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), false);
});

test('a receipt recorded before check ids cannot certify the current contract; a new verification can', async () => {
  for (const coding of [true, false]) {
    const f = setup({ coding });
    saveContract(f.chat.id, f.contract);
    const legacyPass = { passed: true, checkedAt: Date.now(), contractHash: contractDigest(f.chat.id), artifacts: artifactManifest(['report.txt'], f.temp.path),
      results: [{ check: f.contract.checks[0], passed: true, detail: 'Expected text found', evidence: {} }] };
    saveVerification(f.chat.id, legacyPass);
    assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), false, `coding=${coding}: results without check ids prove no requirement`);
    assert.equal(getAgentState(f.chat.id).verification.passed, true, 'Historical receipt is retained exactly; its completion authority is reevaluated');
    const result = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
    assert.equal(result.passed, true);
    assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), true);
  }
});

test('declared coverage needs actual matching successful checks and becomes stale with source bytes', async () => {
  const f = setup();
  saveContract(f.chat.id, mapped(f.contract));
  const result = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
  assert.equal(result.passed, true); assert.equal(result.checksPassed, true);
  assert.equal(result.acceptanceCoverage.requirements[0].state, 'covered');
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), true);
  saveVerification(f.chat.id, { ...result, results: [] });
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), false, 'A stored coverage badge cannot substitute for matching recorded results');
  saveVerification(f.chat.id, result);
  writeFileSync(join(f.temp.path, 'report.txt'), 'unfinished');
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), false);
  const failed = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
  assert.equal(failed.passed, false); assert.equal(failed.checksPassed, false);
  assert.equal(failed.acceptanceCoverage.requirements[0].state, 'failed');
});

test('a parent can cover behavior with an actually executed pinned project test, never a syntax pass or fabricated description', async () => {
  const f = setup({ coding: true });
  assert.ok(!process.versions.electron || process.env.SPARK_TEST_NODE, 'Electron tests require the actual Node distribution for project npm checks');
  setSetting('development.node', process.env.SPARK_TEST_NODE || process.execPath);
  writeFileSync(join(f.temp.path, 'sort.cjs'), 'module.exports = values => [...values].sort((a,b) => a-b);');
  writeFileSync(join(f.temp.path, 'check.cjs'), "require('node:assert/strict').deepEqual(require('./sort.cjs')([10,2,1]),[1,2,10]);");
  writeFileSync(join(f.temp.path, 'package.json'), JSON.stringify({ scripts: { test: 'node check.cjs' } }));
  const childChat = createConversation('Implementation handback'), child = beginRun(childChat.id, f.temp.path, 'test', 'fixture', undefined, { parentRunId: f.entry.run.id });
  codingStore().prepare('INSERT INTO coding_workers (run_id,task_id,parent_run_id,ordinal) VALUES (?,?,?,?)')
    .run(child.run.id, taskContext(f.entry.run.id).taskId, f.entry.run.id, 1);
  finishRun(child.run.id, 'completed'); child.dispose();
  pinWorkerProjectChecks(child.run.id, ['sort.cjs']);
  const plan = coordinatorProjectChecks(f.entry.run.id), selected = plan.checks.find(item => item.kind === 'project');
  assert.ok(selected, 'A real existing project test was selected and pinned at worker handoff');
  const original = { ...f.contract, scope: ['sort.cjs'], acceptance: ['Sort numbers in numeric ascending order'],
    checks: [{ kind: 'file_exists', target: 'sort.cjs', description: 'Output module exists' }], coverageVersion: 1,
    coverage: [{ acceptanceIndex: 0, kind: 'behavior', checkIndexes: [], projectChecks: [selected.check.description] }] };
  recordTaskContract(f.entry.run.id, original);
  const result = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
  assert.equal(result.passed, true);
  assert.ok(result.results.some(item => item.check.description === selected.check.description && item.passed && item.evidence.exitCode === 0));
  assert.equal(result.acceptanceCoverage.requirements[0].state, 'covered');
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), true);
  const withoutProject = { ...result, results: result.results.filter(item => item.check.description !== selected.check.description) };
  saveVerification(f.chat.id, withoutProject);
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), false, 'A saved covered badge plus syntax cannot replace the pinned project test result');
  const syntax = plan.checks.find(item => item.kind === 'syntax'); assert.ok(syntax);
  saveContract(f.chat.id, { ...original, coverage: [{ ...original.coverage[0], projectChecks: [syntax.check.description] }] });
  const onlySyntax = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
  assert.equal(onlySyntax.checksPassed, true); assert.equal(onlySyntax.passed, false);
  assert.equal(onlySyntax.acceptanceCoverage.requirements[0].state, 'unverified');
  saveContract(f.chat.id, original); saveVerification(f.chat.id, result);
  writeFileSync(join(f.temp.path, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }));
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), false, 'Changed project configuration cannot borrow the old pinned pass');
});

test('completion points at revise_checks for an unproven requirement; adding a check completes without changing the requirements', async () => {
  const f = setup();
  const contract = v2({ objective: 'Create the requested report', requirements: [{ requirement: 'The report contains verified result', kind: 'artifact' }] }, f.entry.run.id);
  recordTaskContract(f.entry.run.id, contract); markTaskAction(f.entry.run.id);
  const add = { checks: [{ requirement: 'r1', kind: 'file_contains', target: 'report.txt', expected: 'verified result' }] };
  const provider = await fakeProvider((_body, response, count) => reply(response, count === 1 ? { content: 'The task is complete.' }
    : count === 2 ? { calls: [{ name: 'revise_checks', args: add }] } : { content: 'The requested report is checked against its preserved requirements.' }));
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const events = [], outcome = await runChat(f.chat.id, event => events.push(event), { endpoint: 'test', model: 'fixture', workspace: f.temp.path, runId: f.entry.run.id });
  assert.equal(outcome.status, 'completed', JSON.stringify({ reason: outcome.reason, errors: listMessages(f.chat.id).filter(row => row.state === 'error').map(row => row.content) }));
  assert.ok(events.some(event => event.type === 'correction' && /Not yet proven: r1/.test(event.reason)));
  const current = getAgentState(f.chat.id);
  assert.equal(current.verification.passed, true);
  assert.equal(current.verification.acceptanceCoverage.complete, true);
  assert.deepEqual(current.contract.requirements, contract.requirements);
  assert.deepEqual(current.contract.checks.map(check => [check.id, check.requirement, check.kind, check.state]), [['c1', 'r1', 'file_contains', 'active']]);
  assert.equal(taskContext(f.entry.run.id).contractVersion, 2);
  await assert.rejects(executeTool('set_task_contract', { objective: contract.objective, requirements: [{ requirement: 'Only the file exists', kind: 'artifact' }] }, f.context),
    /requirements are fixed.*revise_checks/);
});

test('greenfield implementation creates real tests before linking them as behavior evidence in the same loop', async () => {
  // The original request is checked independently. This task has no report deliverable.
  const f = setup({ request: 'Implement numeric sorting without changing the input.' });
  assert.ok(!process.versions.electron || process.env.SPARK_TEST_NODE, 'Electron tests require the actual Node distribution for project npm checks');
  setSetting('development.node', process.env.SPARK_TEST_NODE || process.execPath);
  const initial = { objective: 'Implement numeric sorting', requirements: [{ requirement: 'Sort [10,2,1] numerically as [1,2,10] without changing the input', kind: 'behavior',
    checks: [{ kind: 'file_exists', target: 'sort.cjs', description: 'Sorting module exists' }] }] };
  await executeTool('set_task_contract', initial, f.context);
  const before = getAgentState(f.chat.id).contract;
  const link = { projectChecks: [{ requirement: 'r1', names: ['Existing project test: .'] }] };
  const provider = await fakeProvider((_body, response, count) => reply(response, count === 1 ? { calls: [
    { name: 'write_file', args: { path: 'sort.cjs', content: 'module.exports = values => [...values].sort((a,b) => a-b);' } },
    { name: 'write_file', args: { path: 'check.cjs', content: "const assert=require('node:assert/strict');const input=[10,2,1];assert.deepEqual(require('./sort.cjs')(input),[1,2,10]);assert.deepEqual(input,[10,2,1]);" } },
    { name: 'write_file', args: { path: 'package.json', content: JSON.stringify({ scripts: { test: 'node check.cjs' } }) } },
  ] } : count === 2 ? { content: 'The sorter is complete.' }
    : count === 3 ? { calls: [{ name: 'revise_checks', args: link }] } : { content: 'Numeric sorting and input preservation passed the executed project test.' }));
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const events = [], outcome = await runChat(f.chat.id, event => events.push(event), { endpoint: 'test', model: 'fixture', workspace: f.temp.path, runId: f.entry.run.id });
  assert.equal(outcome.status, 'completed', JSON.stringify({ reason: outcome.reason, errors: listMessages(f.chat.id).filter(row => row.state === 'error').map(row => row.content) }));
  assert.ok(events.some(event => event.type === 'correction' && /Not yet proven: r1 \(needs a check that uses it/.test(event.reason)));
  const state = getAgentState(f.chat.id);
  assert.equal(state.verification.passed, true); assert.equal(state.verification.acceptanceCoverage.complete, true);
  assert.ok(state.verification.results.some(result => result.check.description === 'Existing project test: .' && result.passed && result.evidence.exitCode === 0));
  assert.deepEqual(state.contract.requirements.map(item => [item.text, item.kind]), before.requirements.map(item => [item.text, item.kind]));
  assert.deepEqual(state.contract.requirements[0].projectChecks, ['Existing project test: .']);
  assert.deepEqual(state.contract.checks, before.checks);
  assert.equal(taskContext(f.entry.run.id).contractVersion, 2);
});

// Owner decision of 2026-11-25. A requirement about how a file is written, recorded as a behavior, could not be proven
// by anything: no step changes what it says, and a check of the file proves an artifact only. In the live run of that
// day it cost four minutes of ten, two extra batches and an attribute added to the page for the verifier's sake.
// Taken out in 3.7.0 and brought back by the owner's decision of 2026-12-27, with one more condition: a check that reads
// the file. Without it "the app is difficult to run" would turn a behavior nobody tried into a file that exists.
test('a requirement recorded as a behavior that is about a file is corrected with revise_checks, proven by its file check, and the correction stays on record', async () => {
  const f = setup();
  writeFileSync(join(f.temp.path, 'report.txt'), 'total = design + build + test');
  const text = 'The total is computed from the three values, not written as a constant';
  await executeTool('set_task_contract', { objective: 'Write the report', requirements: [
    { requirement: text, kind: 'behavior', checks: [{ kind: 'file_contains', target: 'report.txt', expected: 'design + build + test', description: 'The total is a sum' }] }] }, f.context);
  markTaskAction(f.entry.run.id);
  const before = (await executeTool('verify_task', {}, f.context)).result;
  assert.equal(before.passed, false); assert.equal(before.checksPassed, true);
  assert.ok(before.acceptanceCoverage.requirements[0].detail.startsWith('needs a check that uses it'), before.acceptanceCoverage.requirements[0].detail);

  const reason = 'The total is the same in every state, so nothing done with the report could show how the line is written.';
  const corrected = await executeTool('revise_checks', { kinds: [{ requirement: 'r1', kind: 'artifact', reason }] }, f.context);
  assert.equal(corrected.result.saved, true); assert.equal(corrected.result.notSaved, undefined);
  assert.equal(corrected.result.note, 'Saved. Run verify_task once the work is ready; it runs every active check.');
  assert.equal(corrected.detail, '1 requirements, 1 checks; 1 kind corrected');
  assert.ok(corrected.result.contract.includes(`r1 [artifact, was behavior] ${text}`), corrected.result.contract);
  assert.equal(taskContext(f.entry.run.id).contractVersion, 2);

  const after = (await executeTool('verify_task', {}, f.context)).result;
  assert.equal(after.passed, true);
  // The model gave the reason itself; a verification does not send it back.
  assert.deepEqual(after.acceptanceCoverage.requirements, [{ id: 'r1', text, kind: 'artifact', state: 'covered', detail: '1 check passed' }]);
  // The record keeps it: in the contract, in the saved verification the receipt shows, and in the task's events.
  const state = getAgentState(f.chat.id);
  assert.deepEqual(state.contract.requirements, [{ id: 'r1', text, kind: 'artifact', corrected: { from: 'behavior', reason } }]);
  assert.deepEqual(state.verification.acceptanceCoverage.requirements[0].corrected, { from: 'behavior', reason });
  const event = taskEvents(f.entry.run.id).find(row => row.type === 'kinds_corrected');
  assert.deepEqual(JSON.parse(event.payload).kinds, [{ requirement: 'r1', from: 'behavior', to: 'artifact', reason }]);

  // What is asked stays fixed: the text cannot change, and no other correction of a kind exists.
  await assert.rejects(executeTool('set_task_contract', { objective: 'Write the report', requirements: [{ requirement: 'The total is shown', kind: 'artifact' }] }, f.context),
    error => error.message.includes('requirements are fixed'));
  await assert.rejects(executeTool('revise_checks', { kinds: [{ requirement: 'r1', kind: 'behavior', reason }] }, f.context),
    error => error.message.includes('revise_checks.kinds[].kind must be one of artifact; received "behavior".'));
  assert.equal(taskContext(f.entry.run.id).contractVersion, 2);
});
