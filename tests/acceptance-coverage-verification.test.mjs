import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, finishRun, getAgentState, getRun, listMessages, saveContract, saveVerification, setSetting } from '../lib/db.ts';
import { beginRun } from '../lib/runs.ts';
import { verifyTask, verificationForModel } from '../lib/verification.ts';
import { artifactManifest, contractDigest, verificationIsCurrent } from '../lib/artifactVerification.ts';
import { codingStore, pinCodingConfig, prepareCodingConfig } from '../lib/codingOrchestrationState.ts';
import { coordinatorProjectChecks, pinWorkerProjectChecks } from '../lib/codingVerification.ts';
import { recordTaskContract, markTaskAction, taskContext } from '../lib/taskCoordinator.ts';
import { executeTool } from '../lib/tools.ts';
import { runChat } from '../lib/llm.ts';
import { tempWorkspace, useProvider, fakeProvider, reply } from './helpers.mjs';

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup({ coding = false, persistent = false } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider('http://127.0.0.1:1/v1');
  Object.assign(process.env, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
    SPARK_CHAT_DB: persistent ? join(temp.path, 'profile.sqlite') : ':memory:', SPARK_MCP_SERVERS: '' });
  const chat = createConversation('Acceptance coverage'), entry = beginRun(chat.id, temp.path, 'test', 'fixture');
  cleanups.push(() => { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); });
  addMessage(chat.id, 'user', 'Create report.txt containing the requested verified result.', { runId: entry.run.id });
  if (coding) pinCodingConfig(entry.run.id, prepareCodingConfig(undefined, { endpoint: 'test', model: 'fixture' }));
  writeFileSync(join(temp.path, 'report.txt'), 'verified result');
  const contract = { objective: 'Create the requested report', scope: ['report.txt'], constraints: [], acceptance: ['The report contains verified result'], decisions: [], risks: [],
    checks: [{ kind: 'file_contains', target: 'report.txt', expected: 'verified result', description: 'Requested report content' }], proposedBy: 'agent', runId: entry.run.id };
  return { temp, chat, entry, contract, context: { conversationId: chat.id, runId: entry.run.id, workspace: temp.path } };
}
const mapped = contract => ({ ...contract, coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }] });

test('a successful count command cannot cover a stated different exact count', async () => {
  const f = setup();
  const script = join(f.temp.path, 'count.cjs'); writeFileSync(script, "process.stdout.write('52\\n');");
  const check = { kind: 'command', target: 'node count.cjs', description: 'total lines = 6001' };
  saveContract(f.chat.id, { ...f.contract, scope: [], acceptance: [], checks: [check] });
  let result = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
  let measured = result.results.find(item => item.check.description === check.description);
  assert.equal(measured.evidence.exitCode, 0); assert.equal(measured.passed, false);
  assert.match(measured.detail, /measured 52.*6001/); assert.equal(result.passed, false);
  writeFileSync(script, "process.stdout.write('16001\\n');");
  result = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
  measured = result.results.find(item => item.check.description === check.description);
  assert.equal(measured.passed, false, 'A numeric substring is not equality');
  writeFileSync(script, "process.stdout.write('6001\\n');");
  result = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
  measured = result.results.find(item => item.check.description === check.description);
  assert.equal(measured.passed, true); assert.equal(result.passed, true);
});

test('a declared but unverified requirement cannot complete before any check or artifact exists', async () => {
  const f = setup();
  const contract = { objective: 'Implement the requested behavior', scope: [], constraints: [], acceptance: ['Return the correct numeric ordering'],
    checks: [], decisions: [], risks: [], coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'behavior', checkIndexes: [] }] };
  await executeTool('set_task_contract', contract, f.context);
  const provider = await fakeProvider((_body, response) => reply(response, { content: 'The task is complete.' }));
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const events = [], outcome = await runChat(f.chat.id, event => events.push(event), { endpoint: 'test', model: 'fixture', workspace: f.temp.path, runId: f.entry.run.id });
  assert.equal(outcome.status, 'needs_review');
  assert.match(outcome.reason, /full task acceptance is unverified/);
  assert.equal(provider.requests.length, 2, 'One ordinary coverage recovery opportunity, not an unbounded retry');
  const verification = getAgentState(f.chat.id).verification;
  assert.equal(verification.checksPassed, true); assert.equal(verification.results.length, 0);
  assert.equal(verification.passed, false); assert.equal(verification.acceptanceCoverage.complete, false);
  assert.ok(events.some(event => event.type === 'correction'));
});

test('legacy coding checks can all pass without certifying unmapped requirements, including after reopen', async () => {
  const f = setup({ coding: true, persistent: true });
  recordTaskContract(f.entry.run.id, f.contract);
  const result = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
  assert.equal(result.results.every(item => item.passed), true);
  assert.equal(result.checksPassed, true);
  assert.equal(result.passed, false);
  assert.equal(result.acceptanceCoverage.version, null);
  assert.equal(result.acceptanceCoverage.requirements[0].status, 'unverified');
  assert.equal(verificationForModel(result).checksPassed, true);
  assert.equal(verificationForModel(result).acceptanceCoverage.complete, false);
  closeDb();
  assert.equal(getAgentState(f.chat.id).verification.passed, false);
  assert.deepEqual(getAgentState(f.chat.id).contract, f.contract, 'Reading legacy coverage never rewrites the original task');
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), false);
});

test('a persisted pre-upgrade coding pass cannot bypass current coverage while ordinary legacy noncoding remains compatible', async () => {
  const f = setup({ coding: true });
  recordTaskContract(f.entry.run.id, f.contract);
  const legacyPass = { passed: true, checkedAt: Date.now(), contractHash: contractDigest(f.chat.id), artifacts: artifactManifest(['report.txt'], f.temp.path),
    results: [{ check: f.contract.checks[0], passed: true, detail: 'Expected text found', evidence: {} }] };
  saveVerification(f.chat.id, legacyPass);
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), false);
  assert.equal(getAgentState(f.chat.id).verification.passed, true, 'Historical receipt is retained exactly; its completion authority is reevaluated');
  const other = createConversation('Ordinary legacy noncoding');
  saveContract(other.id, f.contract);
  saveVerification(other.id, { ...legacyPass, contractHash: contractDigest(other.id) });
  assert.equal(verificationIsCurrent(other.id, f.temp.path), true);
});

test('declared coverage needs actual matching successful checks and becomes stale with source bytes', async () => {
  const f = setup();
  saveContract(f.chat.id, mapped(f.contract));
  const result = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
  assert.equal(result.passed, true); assert.equal(result.checksPassed, true);
  assert.equal(result.acceptanceCoverage.requirements[0].status, 'covered');
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), true);
  saveVerification(f.chat.id, { ...result, results: [] });
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), false, 'A stored coverage badge cannot substitute for matching recorded results');
  saveVerification(f.chat.id, result);
  writeFileSync(join(f.temp.path, 'report.txt'), 'unfinished');
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), false);
  const failed = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
  assert.equal(failed.passed, false); assert.equal(failed.checksPassed, false);
  assert.equal(failed.acceptanceCoverage.requirements[0].status, 'failed');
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
  assert.equal(result.acceptanceCoverage.requirements[0].status, 'covered');
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), true);
  const withoutProject = { ...result, results: result.results.filter(item => item.check.description !== selected.check.description) };
  saveVerification(f.chat.id, withoutProject);
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), false, 'A saved covered badge plus syntax cannot replace the pinned project test result');
  const syntax = plan.checks.find(item => item.kind === 'syntax'); assert.ok(syntax);
  saveContract(f.chat.id, { ...original, coverage: [{ ...original.coverage[0], projectChecks: [syntax.check.description] }] });
  const onlySyntax = await verifyTask(f.chat.id, f.temp.path, undefined, undefined, f.entry.run.id);
  assert.equal(onlySyntax.checksPassed, true); assert.equal(onlySyntax.passed, false);
  assert.equal(onlySyntax.acceptanceCoverage.requirements[0].status, 'unverified');
  saveContract(f.chat.id, original); saveVerification(f.chat.id, result);
  writeFileSync(join(f.temp.path, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }));
  assert.equal(verificationIsCurrent(f.chat.id, f.temp.path), false, 'Changed project configuration cannot borrow the old pinned pass');
});

test('completion repairs missing coverage through the existing contract tool without dropping frozen requirements or checks', async () => {
  const f = setup();
  const old = { ...f.contract, coverageVersion: 1, checks: [{ kind: 'file_exists', target: 'report.txt', description: 'Report exists' }] };
  // An existing record with incomplete coverage is the migration/recovery case;
  // new contracts are validated before saving by set_task_contract.
  recordTaskContract(f.entry.run.id, old); markTaskAction(f.entry.run.id);
  const strengthened = { ...old, checks: [...old.checks, f.contract.checks[0]], coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0, 1] }] };
  const { proposedBy: _proposedBy, runId: _runId, ...strengtheningArgs } = strengthened;
  const provider = await fakeProvider((_body, response, count) => reply(response, count === 1 ? { content: 'The task is complete.' }
    : count === 2 ? { calls: [{ name: 'set_task_contract', args: strengtheningArgs }] } : { content: 'The requested report is checked against its preserved requirements.' }));
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const events = [], outcome = await runChat(f.chat.id, event => events.push(event), { endpoint: 'test', model: 'fixture', workspace: f.temp.path, runId: f.entry.run.id });
  assert.equal(outcome.status, 'completed', JSON.stringify({ reason: outcome.reason, errors: listMessages(f.chat.id).filter(row => row.state === 'error').map(row => row.content) }));
  assert.ok(events.some(event => event.type === 'correction' && /full task acceptance is unverified/.test(event.reason)));
  const current = getAgentState(f.chat.id);
  assert.equal(current.verification.passed, true);
  assert.equal(current.verification.acceptanceCoverage.complete, true);
  assert.deepEqual(current.contract.acceptance, old.acceptance);
  assert.deepEqual(current.contract.checks.slice(0, old.checks.length), old.checks);
  assert.equal(taskContext(f.entry.run.id).contractVersion, 2);
  await assert.rejects(executeTool('set_task_contract', { ...strengtheningArgs, acceptance: ['Only the file exists'] }, f.context), /preserve|frozen/);
});

test('greenfield implementation creates real tests before strengthening planned behavior coverage in the same loop', async () => {
  const f = setup();
  assert.ok(!process.versions.electron || process.env.SPARK_TEST_NODE, 'Electron tests require the actual Node distribution for project npm checks');
  setSetting('development.node', process.env.SPARK_TEST_NODE || process.execPath);
  const initial = { objective: 'Implement numeric sorting', scope: ['sort.cjs', 'check.cjs', 'package.json'], constraints: [],
    acceptance: ['Sort [10,2,1] numerically as [1,2,10] without changing the input'], decisions: [], risks: [],
    checks: [{ kind: 'file_exists', target: 'sort.cjs', description: 'Sorting module exists' }],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'behavior', checkIndexes: [] }] };
  await executeTool('set_task_contract', initial, f.context);
  const strengthened = { operation: 'extend_verification', checks: [], coverageVersion: 1,
    coverage: [{ ...initial.coverage[0], projectChecks: ['Existing project test: .'] }] };
  const provider = await fakeProvider((_body, response, count) => reply(response, count === 1 ? { calls: [
    { name: 'write_file', args: { path: 'sort.cjs', content: 'module.exports = values => [...values].sort((a,b) => a-b);' } },
    { name: 'write_file', args: { path: 'check.cjs', content: "const assert=require('node:assert/strict');const input=[10,2,1];assert.deepEqual(require('./sort.cjs')(input),[1,2,10]);assert.deepEqual(input,[10,2,1]);" } },
    { name: 'write_file', args: { path: 'package.json', content: JSON.stringify({ scripts: { test: 'node check.cjs' } }) } },
  ] } : count === 2 ? { content: 'The sorter is complete.' }
    : count === 3 ? { calls: [{ name: 'set_task_contract', args: strengthened }] } : { content: 'Numeric sorting and input preservation passed the executed project test.' }));
  cleanups.push(() => provider.close()); process.env.LLM_TEST_URL = provider.url;
  const events = [], outcome = await runChat(f.chat.id, event => events.push(event), { endpoint: 'test', model: 'fixture', workspace: f.temp.path, runId: f.entry.run.id });
  assert.equal(outcome.status, 'completed', JSON.stringify({ reason: outcome.reason, errors: listMessages(f.chat.id).filter(row => row.state === 'error').map(row => row.content) }));
  assert.ok(events.some(event => event.type === 'correction' && /full task acceptance is unverified/.test(event.reason)));
  const state = getAgentState(f.chat.id);
  assert.equal(state.verification.passed, true); assert.equal(state.verification.acceptanceCoverage.complete, true);
  assert.ok(state.verification.results.some(result => result.check.description === 'Existing project test: .' && result.passed && result.evidence.exitCode === 0));
  assert.deepEqual(state.contract.acceptance, initial.acceptance);
  assert.deepEqual(state.contract.checks, initial.checks);
  assert.equal(taskContext(f.entry.run.id).contractVersion, 2);
});
