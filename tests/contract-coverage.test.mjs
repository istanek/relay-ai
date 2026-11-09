import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeDb, createConversation, db, finishRun, getAgentState, getRun, saveContract, saveVerification, setSetting } from '../lib/db.ts';
import { beginRun, stopRun } from '../lib/runs.ts';
import { executeTool, tools, availableTools } from '../lib/tools.ts';
import { contractCoverage, assertContractStrengthening } from '../lib/contractCoverage.ts';
import { recordTaskContract, markTaskAction, taskContext, taskEvents, taskRecoveryInstruction } from '../lib/taskCoordinator.ts';
import { contractDigest, projectCoverageResults, verificationIsCurrent } from '../lib/artifactVerification.ts';
import { planProjectChecks } from '../lib/projectChecks.ts';
import { RunProgress } from '../lib/runProgress.ts';
import { contractInputDefinition } from '../lib/contractInput.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const cleanups = [], originalEnvironment = { ...process.env };
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in originalEnvironment)) delete process.env[key];
  Object.assign(process.env, originalEnvironment);
});
function start(conversation, root, options = {}) {
  const entry = beginRun(conversation.id, root, 'test', 'fixture', 30, options);
  cleanups.push(() => { if (getRun(entry.run.id)?.status === 'running') { stopRun(entry.run.id); finishRun(entry.run.id, 'stopped'); } entry.dispose(); });
  return entry;
}
function setup() {
  const temp = tempWorkspace();
  cleanups.push(() => { closeDb(); temp.cleanup(); });
  useProvider('http://127.0.0.1:1/v1');
  process.env.SPARK_CHAT_DB = join(temp.path, 'coverage.db');
  const conversation = createConversation('Acceptance coverage'), entry = start(conversation, temp.path);
  return { root: temp.path, conversation, entry, context: { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path } };
}
const original = runId => ({ objective: 'Produce the report', scope: ['report.txt'], constraints: ['Preserve the original'], acceptance: ['Report contains the required text'],
  checks: [{ kind: 'file_contains', target: 'report.txt', expected: 'required', description: 'Required text' }], decisions: [], risks: [], proposedBy: 'agent', runId });
const mapped = value => ({ ...value, coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }] });
const toolContract = ({ runId, proposedBy, ...value }) => value;

test('a direct owner can recover missing criteria after real writes and Continue, then cannot weaken them', async () => {
  const { root, conversation, context, entry } = setup();
  await executeTool('write_file', { path: 'report.txt', content: 'required' }, context);
  assert.equal(taskContext(entry.run.id).actionsStarted, true);
  assert.equal(taskContext(entry.run.id).contractVersion, 0);
  assert.match(taskRecoveryInstruction(entry.run.id), /"criteriaFrozen":false/);
  finishRun(entry.run.id, 'needs_review'); entry.dispose(); closeDb();
  const continued = start(conversation, root, { resume: true });
  const resumed = { ...context, runId: continued.run.id };
  const requirement = { requirement: 'Report contains the required text', kind: 'artifact', checks: original('').checks };
  const result = await executeTool('set_task_contract', { objective: 'Produce the report', finalReviews: [], requirements: [requirement] }, resumed);
  assert.equal(result.result.contractVersion, 1);
  assert.equal(taskContext(continued.run.id).actionsStarted, true);
  assert.match(taskRecoveryInstruction(continued.run.id), /"criteriaFrozen":true/);
  assert.equal(getAgentState(conversation.id).verification, null, 'Registration is not proof of correctness');
  assert.ok(taskEvents(continued.run.id).some(event => event.type === 'contract_recorded'));
  assert.equal(taskEvents(continued.run.id).some(event => event.type === 'contract_strengthened'), false);
  await assert.rejects(executeTool('set_task_contract', { objective: 'Only compilation', finalReviews: [], requirements: [requirement] }, resumed), /frozen/);
  assert.equal((await executeTool('verify_task', {}, resumed)).result.passed, true);
});

test('first-registration recovery cannot replace missing versioned criteria, a legacy contract, or the owner', () => {
  const { root, conversation, entry } = setup(), payload = mapped(original(entry.run.id));
  markTaskAction(entry.run.id);
  const child = start(createConversation('Worker'), root, { parentRunId: entry.run.id });
  assert.throws(() => recordTaskContract(child.run.id, { ...payload, runId: child.run.id }), /Only its active owner/);
  finishRun(child.run.id, 'needs_review'); child.dispose();
  saveContract(conversation.id, payload);
  assert.throws(() => recordTaskContract(entry.run.id, { ...payload, objective: 'Replacement' }), /original contract is unavailable/);
  db().prepare('UPDATE agent_tasks SET contract_version=1 WHERE id=?').run(taskContext(entry.run.id).taskId);
  assert.throws(() => recordTaskContract(entry.run.id, payload), /original contract is unavailable/);
  stopRun(entry.run.id);
  assert.throws(() => recordTaskContract(entry.run.id, payload), /stop|running|ended|cancel/i);
});

test('new declarations require an explicit review decision; frozen review additions preserve requirements and cannot clear reviewers', async () => {
  const { context, conversation } = setup();
  const row = { requirement: 'Report contains the required text', kind: 'artifact', checks: original('').checks };
  await assert.rejects(executeTool('set_task_contract', { objective: 'Report', requirements: [row] }, context), /finalReviews.*required/);
  assert.equal(getAgentState(conversation.id).contract, null);
  await executeTool('set_task_contract', { objective: 'Report', requirements: [row], finalReviews: [] }, context);
  await executeTool('write_file', { path: 'report.txt', content: 'required' }, context);
  const prior = getAgentState(conversation.id).contract;
  const addition = { operation: 'extend_verification', requirements: [], finalReviews: [{ botId: 'reviewer', paths: ['report.txt'] }] };
  await executeTool('set_task_contract', addition, context);
  const next = getAgentState(conversation.id).contract;
  assert.deepEqual(next.acceptance, prior.acceptance);
  assert.deepEqual(next.checks, prior.checks);
  assert.deepEqual(next.finalReviews, addition.finalReviews);
  const version = taskContext(context.runId).contractVersion;
  const repeat=await executeTool('set_task_contract', addition, context);
  assert.equal(repeat.result.criteriaChanged,false);
  assert.equal(taskContext(context.runId).contractVersion, version, 'Repeating a review obligation is idempotent');
  await executeTool('set_task_contract', { operation: 'extend_verification', requirements: [row], finalReviews: [] }, context);
  assert.deepEqual(getAgentState(conversation.id).contract.finalReviews, addition.finalReviews, 'Empty additions do not remove a reviewer');
  await assert.rejects(executeTool('set_task_contract', { ...addition, finalReviews: [{ botId: 'spark', paths: ['report.txt'] }] }, context), /independent teammate/);
  assert.deepEqual(getAgentState(conversation.id).contract.finalReviews, addition.finalReviews, 'Rejected additions never partially save');
});

test('advertised contract nests checks; normalization preserves actual verification and frozen requirements', async () => {
  const { root, context, conversation } = setup();
  const schema = availableTools().find(tool => tool.function.name === 'set_task_contract').function.parameters;
  assert.ok(schema.properties.requirements);
  assert.equal(schema.properties.coverage, undefined);
  assert.ok(schema.required.includes('objective'), 'The model must see that a goal is required, not discover it through repeated tool errors');
  const requirement = { requirement: 'Report contains the required text', kind: 'artifact', checks: original('').checks };
  await assert.rejects(executeTool('set_task_contract', { finalReviews: [], requirements: [requirement] }, context), /objective.*required/);
  assert.equal(getAgentState(conversation.id).contract, null);
  await executeTool('set_task_contract', { objective: 'Produce the report', finalReviews: [], requirements: [requirement] }, context);
  const saved = getAgentState(conversation.id).contract;
  assert.deepEqual(saved.acceptance, [requirement.requirement]);
  assert.deepEqual(saved.coverage, [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }]);
  await executeTool('write_file', { path: 'report.txt', content: 'required' }, context);
  await executeTool('set_task_contract', { operation: 'extend_verification', finalReviews: [], requirements: [{ ...requirement,
    checks: [{ kind: 'file_exists', target: 'report.txt', description: 'File present' }] }] }, context);
  await executeTool('set_task_contract', { operation: 'extend_verification', objective: saved.objective, finalReviews: [], requirements: [requirement] }, context);
  await assert.rejects(executeTool('set_task_contract', { operation: 'extend_verification', objective: 'Weaker goal', finalReviews: [], requirements: [requirement] }, context), /preserve the saved objective/);
  assert.equal(getAgentState(conversation.id).contract.objective, saved.objective);
  assert.deepEqual(availableTools().find(tool => tool.function.name === 'set_task_contract').function.parameters, schema, 'Schema stays stable after defining and extending a task');
  assert.deepEqual(getAgentState(conversation.id).contract.coverage[0].checkIndexes, [0, 1]);
  assert.equal((await executeTool('verify_task', {}, context)).result.passed, true);
  await assert.rejects(executeTool('set_task_contract', { operation: 'extend_verification', finalReviews: [], requirements: [{ ...requirement, requirement: 'Weaker replacement' }] }, context), /Unknown saved requirement.*Report contains/);
  await assert.rejects(executeTool('set_task_contract', { objective: 'Different', finalReviews: [], requirements: [requirement] }, context), /frozen/);
  writeFileSync(join(root, 'report.txt'), 'missing');
  assert.equal((await executeTool('verify_task', {}, context)).result.passed, false);
});

test('nested schema rejects mixed legacy inputs, excess checks and empty requirements without a partial save', async () => {
  const { context, conversation } = setup(), row = { requirement: 'Exists', kind: 'artifact', checks: original('').checks };
  for (const bad of [{ objective: 'Report', requirements: [row], acceptance: ['Ambiguous'] },
    { objective: 'Report', requirements: [] }, { objective: 'Report', requirements: [row, row] },
    { objective: 'Report', requirements: [{ ...row, checks: Array(64).fill(row.checks[0]) }, { ...row, requirement: 'Other' }] }]) {
    await assert.rejects(executeTool('set_task_contract', { finalReviews: [], ...bad }, context));
    assert.equal(getAgentState(conversation.id).contract, null);
  }
});

test('coding owner schema omits unavailable command checks without modifying worker or legacy schemas', () => {
  const legacy = tools.find(tool => tool.function.name === 'set_task_contract');
  const kinds = definition => definition.function.parameters.properties.requirements.items.properties.checks.items.properties.kind.enum;
  assert.equal(kinds(contractInputDefinition(legacy, false)).includes('command'), false);
  assert.equal(kinds(contractInputDefinition(legacy, true)).includes('command'), true);
  assert.equal(legacy.function.parameters.properties.checks.items.properties.kind.enum.includes('command'), true);
});

test('new contract schema expresses 18 separate requirements and actually verifies every mapped file check', async () => {
  const { root, context, conversation } = setup(), requirements = Array.from({ length: 18 }, (_, index) => `Required report marker ${index}`);
  const payload = { ...original(context.runId), acceptance: requirements,
    checks: requirements.map(expected => ({ kind: 'file_contains', target: 'report.txt', expected, description: expected })), coverageVersion: 1,
    coverage: requirements.map((_, acceptanceIndex) => ({ acceptanceIndex, kind: 'artifact', checkIndexes: [acceptanceIndex] })) };
  const schema = tools.find(tool => tool.function.name === 'set_task_contract').function.parameters;
  assert.equal(schema.properties.acceptance.maxItems, 64);
  assert.equal(schema.properties.checks.maxItems, 64);
  assert.ok(schema.required.includes('coverage') && schema.required.includes('coverageVersion'));
  await executeTool('set_task_contract', toolContract(payload), context);
  writeFileSync(join(root, 'report.txt'), requirements.join('\n'));
  const result = await executeTool('verify_task', {}, context);
  assert.equal(result.result.passed, true);
  assert.equal(result.result.acceptanceCoverage.requirements.length, 18);
  assert.ok(result.result.acceptanceCoverage.requirements.every(item => item.status === 'covered'));
  assert.match(result.detail, /18\/18 declared requirements covered/);
  assert.deepEqual(getAgentState(conversation.id).contract.acceptance, requirements);
});

test('missing links, empty references, duplicate entries and wrong evidence kinds cannot certify behavior', () => {
  const base = { ...mapped(original('fixture')), coverage: [{ acceptanceIndex: 0, kind: 'behavior', checkIndexes: [0] }] };
  const results = [{ check: base.checks[0], passed: true, detail: 'actual file text', evidence: { path: 'report.txt' } }];
  for (const candidate of [base, { ...base, coverage: [] }, { ...base, coverage: [{ ...base.coverage[0], checkIndexes: [] }] },
    { ...base, coverage: [{ ...base.coverage[0], kind: 'artifact' }, { ...base.coverage[0], kind: 'artifact' }] },
    { ...base, coverage: [{ ...base.coverage[0], kind: 'artifact', checkIndexes: [12] }] }]) {
    const actual = contractCoverage(candidate, results);
    assert.equal(actual.complete, false);
    assert.equal(actual.requirements[0].status, 'unverified');
  }
  const browser = { kind: 'browser', target: 'page.html', description: 'Page load' };
  assert.equal(contractCoverage({ ...base, checks: [browser] }, [{ check: browser, passed: true, detail: 'Loaded', evidence: {} }]).complete, false);
  const validBrowser = { ...browser, assertion: 'visible', selector: '#dialog', steps: [{ action: 'click', selector: '#open' }] };
  const valid = { ...base, checks: [validBrowser] };
  assert.equal(contractCoverage(valid, [{ check: validBrowser, passed: true, detail: 'Dialog visible', evidence: { execution: { mode: 'isolated_scenario' } } }]).complete, true);
  assert.equal(contractCoverage(valid, []).complete, false, 'A declaration is not executed evidence');
  assert.equal(contractCoverage(valid, [{ check: { ...validBrowser, selector: '#other' }, passed: true, detail: 'Other assertion', evidence: {} }]).complete, false);
});

test('a passing output count does not prove every individual read_file happened', () => {
  const check = { kind: 'command', target: 'count-output', description: 'Unique records = 6000' };
  const contract = { ...original('fixture'), acceptance: ['All 6000 records were individually read with read_file'], checks: [check],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'behavior', checkIndexes: [0] }] };
  const result = { check, passed: true, detail: 'Exit 0', evidence: { stdout: '6000' } };
  const coverage = contractCoverage(contract, [result]);
  assert.equal(coverage.complete, false);
  assert.equal(coverage.requirements[0].status, 'unverified');
  assert.match(coverage.requirements[0].detail, /output counts do not prove/i);
  const unrelated = { ...contract, acceptance: ['The output contains all 6000 records'] };
  assert.equal(contractCoverage(unrelated, [result]).complete, true, 'The narrow guard must not invent source-read obligations');
  assert.equal(contractCoverage(contract, [{ ...result, passed: false }]).requirements[0].status, 'failed');
});

test('missing browser assertions report the field to repair and never save or infer a successful check', async () => {
  const { root, context, conversation } = setup();
  writeFileSync(join(root, 'index.html'), '<button id="add">Add</button><div id="total">$18.00</div>');
  const check = { kind: 'browser', target: 'index.html', description: 'One item totals $18.00',
    selector: '#total', expected: '$18.00', steps: [{ action: 'click', selector: '#add' }] };
  const row = { requirement: 'One item totals $18.00 after adding it', kind: 'behavior', checks: [check] };
  const input = { objective: 'Repair cart totals', finalReviews: [], requirements: [row] };
  await assert.rejects(executeTool('set_task_contract', input, context), /missing the "assertion" field.*text_equals/);
  assert.equal(getAgentState(conversation.id).contract, null);
  assert.equal(input.requirements[0].checks[0].assertion, undefined, 'Rejected input is not rewritten');
  const incomplete = [
    { ...check, assertion: 'no_horizontal_overflow', selector: undefined, expected: undefined, description: 'Mobile layout' },
    { ...check, assertion: 'text_equals', expected: undefined },
  ].map(value => Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)));
  await assert.rejects(executeTool('set_task_contract', { ...input, requirements: [{ ...row, checks: incomplete }] }, context), error => {
    assert.match(error.message, /Check 0 \(Mobile layout, index.html\).*CSS selector/);
    assert.match(error.message, /Check 1 \(One item totals \$18.00, index.html\).*requires an explicit expected string/);
    return true;
  });
  assert.equal(getAgentState(conversation.id).contract, null, 'All declaration errors are returned together without partial saving');
  await executeTool('set_task_contract', { ...input, requirements: [{ ...row, checks: [{ ...check, assertion: 'text_equals' }] }] }, context);
  const saved = getAgentState(conversation.id).contract;
  assert.deepEqual(saved.acceptance, [row.requirement]);
  assert.deepEqual(saved.checks, [{ ...check, assertion: 'text_equals' }]);
  assert.equal(contractCoverage(saved).complete, false, 'Correct declaration still requires executed evidence');

  const noSteps = { ...saved, checks: [{ ...saved.checks[0], steps: [] }] };
  assert.match(contractCoverage(noSteps).errors.join(' '), /Include the interaction or viewport setup/);
  assert.equal(contractCoverage(noSteps).complete, false);
});

test('frozen owner strengthens verification without rewriting criteria; old proof is invalidated and versions survive SQLite reopen/Continue', async () => {
  const { root, context, conversation, entry } = setup(), legacy = original(entry.run.id);
  recordTaskContract(entry.run.id, legacy); markTaskAction(entry.run.id);
  const identity = taskContext(entry.run.id), before = db().prepare('SELECT payload FROM task_contracts WHERE task_id=? AND version=1').get(identity.taskId).payload;
  const oldHash = contractDigest(conversation.id);
  saveVerification(conversation.id, { passed: true, checkedAt: Date.now(), contractHash: oldHash, results: [{ check: legacy.checks[0], passed: true, detail: 'Historical', evidence: {} }] });
  const stronger = mapped({ ...legacy, checks: [...legacy.checks, { kind: 'file_exists', target: 'report.txt', description: 'Output exists' }] });
  stronger.coverage[0].checkIndexes.push(1);
  const result = await executeTool('set_task_contract', toolContract(stronger), context);
  assert.match(result.result.note, /Verification strengthened/);
  assert.equal(result.result.contractVersion, 2);
  assert.equal(getAgentState(conversation.id).verification, null);
  assert.notEqual(contractDigest(conversation.id), oldHash);
  assert.equal(db().prepare('SELECT payload FROM task_contracts WHERE task_id=? AND version=1').get(identity.taskId).payload, before);
  assert.ok(taskEvents(entry.run.id).some(event => event.type === 'contract_strengthened'));
  const saved = getAgentState(conversation.id).contract;
  const newCheck = { kind: 'file_contains', target: 'report.txt', expected: 'more', description: 'Additional marker' };
  for (const candidate of [{ ...saved, objective: 'Weaker goal' }, { ...saved, acceptance: ['Different requirement'] },
    { ...saved, checks: saved.checks.slice(1) }, { ...saved, checks: [{ ...saved.checks[0], expected: 'easier' }, saved.checks[1]] },
    { ...saved, coverage: [{ ...saved.coverage[0], kind: 'behavior' }], checks: [...saved.checks, { kind: 'command', target: 'node checker.cjs', description: 'Behavior' }] },
    { ...saved, coverage: [{ ...saved.coverage[0], checkIndexes: [1] }] }]) {
    assert.throws(() => recordTaskContract(entry.run.id, candidate), /frozen/);
  }
  const child = start(createConversation('Worker'), root, { parentRunId: entry.run.id });
  assert.throws(() => recordTaskContract(child.run.id, { ...saved, runId: child.run.id, checks: [...saved.checks, newCheck] }), /Only its active owner/);
  finishRun(child.run.id, 'needs_review'); child.dispose();
  assert.equal(taskContext(entry.run.id).contractVersion, 2);
  finishRun(entry.run.id, 'needs_review'); entry.dispose(); closeDb();
  assert.equal(db().prepare('SELECT payload FROM task_contracts WHERE task_id=? AND version=1').get(identity.taskId).payload, before);
  const continued = start(conversation, root, { resume: true });
  assert.equal(taskContext(continued.run.id).taskId, identity.taskId);
  assert.equal(taskContext(continued.run.id).contractVersion, 2);
  assert.deepEqual(getAgentState(conversation.id).contract, saved);
  recordTaskContract(continued.run.id, { ...saved, runId: continued.run.id, checks: [...saved.checks, newCheck] });
  assert.equal(taskContext(continued.run.id).contractVersion, 3);
});

test('repeated normalized contract saves preserve one immutable version, verification and measured progress', async () => {
  const { context, conversation, entry } = setup(), payload = mapped(original(entry.run.id)), tracker = new RunProgress();
  const first = await executeTool('set_task_contract', toolContract(payload), context);
  assert.equal(tracker.observe('set_task_contract', {}, first.result, 'done').fresh, true);
  const identity = taskContext(entry.run.id);
  const before = db().prepare('SELECT * FROM task_contracts WHERE task_id=?').all(identity.taskId);
  const eventsBefore = taskEvents(entry.run.id);
  const verification = { passed: true, checkedAt: 123, results: [] };
  saveVerification(conversation.id, verification);
  // Object key ordering is not a criterion; strings and array ordering remain
  // exact after the production tool's normal argument normalization.
  const repeated = Object.fromEntries(Object.entries(toolContract(payload)).reverse());
  repeated.checks = repeated.checks.map(check => Object.fromEntries(Object.entries(check).reverse()));
  let observed;
  for (let index = 0; index < 4; index++) {
    const result = await executeTool('set_task_contract', repeated, context);
    assert.equal(result.result.contractVersion, 1);
    observed = tracker.observe('set_task_contract', repeated, result.result, 'done');
    assert.equal(observed.fresh, false);
  }
  assert.equal(observed.warning, true, 'Identical saves cannot reset the no-progress correction');
  assert.equal(taskContext(entry.run.id).contractVersion, 1);
  assert.deepEqual(db().prepare('SELECT * FROM task_contracts WHERE task_id=?').all(identity.taskId), before);
  assert.deepEqual(taskEvents(entry.run.id), eventsBefore, 'No fictitious contract-recorded events');
  assert.deepEqual(getAgentState(conversation.id).verification, verification);
  const changed = { ...toolContract(payload), objective: 'Produce a different report before actions start' };
  const result = await executeTool('set_task_contract', changed, context);
  assert.equal(result.result.contractVersion, 2, 'A true pre-action goal change still creates a version');
  assert.equal(tracker.observe('set_task_contract', changed, result.result, 'done').fresh, true);
  assert.equal(getAgentState(conversation.id).verification, null);
});

test('identical frozen contracts are idempotent across Continue but never bypass ownership or Stop', () => {
  const { root, conversation, entry } = setup(), payload = mapped(original(entry.run.id));
  recordTaskContract(entry.run.id, payload);
  const child = start(createConversation('Cannot record parent contract'), root, { parentRunId: entry.run.id });
  assert.throws(() => recordTaskContract(child.run.id, { ...payload, runId: child.run.id }), /Only its active owner/);
  finishRun(child.run.id, 'completed'); child.dispose();
  markTaskAction(entry.run.id);
  assert.deepEqual(recordTaskContract(entry.run.id, payload), { version: 1, unchanged: true, strengthened: false });
  const identity = taskContext(entry.run.id), before = db().prepare('SELECT * FROM task_contracts WHERE task_id=?').all(identity.taskId);
  finishRun(entry.run.id, 'needs_review'); entry.dispose(); closeDb();
  const continued = start(conversation, root, { resume: true });
  assert.deepEqual(recordTaskContract(continued.run.id, { ...payload, runId: continued.run.id }), { version: 1, unchanged: true, strengthened: false });
  assert.deepEqual(getAgentState(conversation.id).contract, payload, 'No-op keeps original contract attribution');
  assert.deepEqual(db().prepare('SELECT * FROM task_contracts WHERE task_id=?').all(identity.taskId), before);
  stopRun(continued.run.id);
  assert.throws(() => recordTaskContract(continued.run.id, { ...payload, runId: continued.run.id }), /stop|running|ended|cancel/i);
  assert.deepEqual(db().prepare('SELECT * FROM task_contracts WHERE task_id=?').all(identity.taskId), before);
});

test('contract progress uses durable versions rather than acknowledgement prose or recall pointers', () => {
  const tracker = new RunProgress();
  assert.equal(tracker.observe('set_task_contract', {}, { saved: true, contractVersion: 1, note: 'Saved', recall: 'contract:first' }, 'done').fresh, true);
  for (let index = 0; index < 4; index++) {
    assert.equal(tracker.observe('set_task_contract', {}, { saved: true, unchanged: true, contractVersion: 1, note: `Already saved ${index}`, recall: `contract:other-${index}` }, 'done').fresh, false);
  }
  assert.equal(tracker.observe('set_task_contract', {}, { saved: true, contractVersion: 2, note: 'Strengthened' }, 'done').fresh, true);
  const legacy = new RunProgress(), payload = mapped(original('legacy-a'));
  assert.equal(legacy.observe('set_task_contract', {}, { contract: payload, note: 'Saved' }, 'done').fresh, true);
  assert.equal(legacy.observe('set_task_contract', {}, { contract: { ...payload, runId: 'legacy-b' }, note: 'Saved again' }, 'done').fresh, false);
});

test('new contracts cannot silently drop invalid checks and shift coverage indexes', async () => {
  const { context, conversation } = setup(), payload = mapped(original(context.runId));
  payload.checks.unshift({ kind: 'file_exists', target: '', description: 'Invalid target' });
  payload.coverage[0].checkIndexes = [1];
  await assert.rejects(executeTool('set_task_contract', toolContract(payload), context), /target/);
  assert.equal(getAgentState(conversation.id).contract, null);
  assert.equal(payload.checks.length, 2);
});

test('reordering coverage references alone is not a stronger immutable version', () => {
  const value = mapped(original('test'));
  value.checks.push({ kind: 'file_exists', target: 'report.txt', description: 'Output exists' });
  value.coverage[0].checkIndexes.push(1);
  assert.throws(() => assertContractStrengthening(value, { ...value, coverage: [{ ...value.coverage[0], checkIndexes: [1, 0] }] }), /No verification strengthening/);
});

test('greenfield behavior stays unverified until real project checks exist; unknown names never freeze and actual execution supplies coverage', async () => {
  const { root, context, conversation } = setup();
  assert.ok(!process.versions.electron || process.env.SPARK_TEST_NODE, 'Electron tests require the actual Node distribution for project npm checks');
  setSetting('development.node', process.env.SPARK_TEST_NODE || process.execPath);
  const planned = { ...original(context.runId), objective: 'Implement the answer function', scope: ['answer.cjs'], acceptance: ['The answer function returns 42'],
    checks: [{ kind: 'file_exists', target: 'answer.cjs', description: 'Implementation module exists' }],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'behavior', checkIndexes: [] }] };
  await executeTool('set_task_contract', toolContract(planned), context);
  writeFileSync(join(root, 'answer.cjs'), 'module.exports = () => 41;\n');
  markTaskAction(context.runId);
  const before = await executeTool('verify_task', {}, context);
  assert.equal(before.result.checksPassed, true);
  assert.equal(before.result.passed, false);
  assert.equal(before.result.acceptanceCoverage.requirements[0].status, 'unverified');
  const reference = 'Existing project test: .';
  const strengthened = { ...planned, coverage: [{ ...planned.coverage[0], projectChecks: [reference] }] };
  await assert.rejects(executeTool('set_task_contract', toolContract(strengthened), context), /unknown or unavailable project checks/);
  assert.equal(taskContext(context.runId).contractVersion, 1, 'An unavailable future reference is not frozen');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node check.cjs' } }));
  writeFileSync(join(root, 'check.cjs'), "require('node:assert/strict').equal(require('./answer.cjs')(), 42);\n");
  await executeTool('set_task_contract', toolContract(strengthened), context);
  const failed = await executeTool('verify_task', {}, context);
  assert.equal(failed.result.passed, false);
  assert.equal(failed.result.acceptanceCoverage.requirements[0].status, 'failed');
  const executed = failed.result.results.find(result => result.check.description === reference);
  assert.equal(executed.evidence.kind, 'project');
  assert.notEqual(executed.evidence.exitCode, 0, 'The real Node assertion failed, not a provider-authored claim');
  const forged = { check: { kind: 'file_exists', target: 'answer.cjs', description: reference }, passed: true, detail: 'Exists', evidence: {} };
  assert.equal(contractCoverage(strengthened, [forged]).complete, false, 'A matching arbitrary description is not trusted project evidence');
  writeFileSync(join(root, 'answer.cjs'), 'module.exports = () => 42;\n');
  const passed = await executeTool('verify_task', {}, context);
  assert.equal(passed.result.passed, true);
  assert.equal(passed.result.acceptanceCoverage.requirements[0].status, 'covered');
  assert.equal(passed.result.results.find(result => result.check.description === reference).evidence.exitCode, 0);
  assert.deepEqual(getAgentState(conversation.id).contract.acceptance, planned.acceptance);
});

test('a real passing build cannot certify runtime behavior or reuse an old green coverage badge', async () => {
  const { root, context, conversation } = setup();
  assert.ok(!process.versions.electron || process.env.SPARK_TEST_NODE, 'Electron tests require the actual Node distribution for project npm checks');
  setSetting('development.node', process.env.SPARK_TEST_NODE || process.execPath);
  writeFileSync(join(root, 'answer.cjs'), 'module.exports = () => 41;\n');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { build: 'node --check answer.cjs' } }));
  const build = 'Existing project build: .', testName = 'Existing project test: .';
  const contract = { ...original(context.runId), objective: 'Implement the answer function', scope: ['answer.cjs'],
    acceptance: ['The answer function returns 42'], checks: [{ kind: 'file_exists', target: 'answer.cjs', description: 'Module exists' }],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'behavior', checkIndexes: [], projectChecks: [build] }] };
  await executeTool('set_task_contract', toolContract(contract), context);
  const compiled = (await executeTool('verify_task', {}, context)).result;
  assert.equal(compiled.checksPassed, true, 'The real compiler passed');
  assert.equal(compiled.passed, false, 'Compilation did not exercise the function');
  assert.match(compiled.acceptanceCoverage.requirements[0].detail, /compilation, not runtime behavior/);
  const oldGreen = { ...getAgentState(conversation.id).verification, passed: true,
    acceptanceCoverage: { ...compiled.acceptanceCoverage, complete: true } };
  saveVerification(conversation.id, oldGreen);
  assert.equal(verificationIsCurrent(conversation.id, root), false, 'Pre-upgrade green badges are recomputed from the actual evidence');
  const plan = planProjectChecks(['answer.cjs'], root);
  const trusted = projectCoverageResults(compiled.results.map(result => ({ ...result,
    evidence: { ...result.evidence, projectCheckPurpose: 'test' } })), plan);
  assert.equal(contractCoverage(contract, compiled.results, trusted).complete, false, 'A receipt label cannot turn the trusted build into a test');
  assert.equal(contractCoverage({ ...contract, coverage: [{ ...contract.coverage[0], kind: 'artifact' }] }, compiled.results, trusted).complete, true,
    'Explicit artifact/compilation tasks may legitimately finish after a build');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { build: 'node --check answer.cjs', test: 'node check.cjs' } }));
  writeFileSync(join(root, 'check.cjs'), "require('node:assert/strict').equal(require('./answer.cjs')(), 42);\n");
  await executeTool('set_task_contract', { operation: 'extend_verification', objective: contract.objective, finalReviews: [],
    requirements: [{ requirement: contract.acceptance[0], kind: 'behavior', checks: [], projectChecks: [testName] }] }, context);
  assert.equal((await executeTool('verify_task', {}, context)).result.passed, false, 'The real behavioral assertion now catches the defect');
  writeFileSync(join(root, 'answer.cjs'), 'module.exports = () => 42;\n');
  assert.equal((await executeTool('verify_task', {}, context)).result.passed, true);
  assert.equal(verificationIsCurrent(conversation.id, root), true);
  assert.deepEqual(getAgentState(conversation.id).contract.coverage[0].projectChecks, [build, testName], 'Frozen checks are retained');
});

test('owner extends only missing evidence after real verification, preserves history, and retries idempotently across Continue', async () => {
  const { root, context, conversation, entry } = setup();
  const planned = { ...mapped(original(entry.run.id)), acceptance: ['Report contains the required text', 'Report contains the conclusion'],
    coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }, { acceptanceIndex: 1, kind: 'artifact', checkIndexes: [] }] };
  await executeTool('set_task_contract', toolContract(planned), context);
  await executeTool('write_file', { path: 'report.txt', content: 'required' }, context);
  const incomplete = await executeTool('verify_task', {}, context);
  assert.equal(incomplete.result.checksPassed, true);
  assert.equal(incomplete.result.passed, false);
  assert.match(incomplete.result.error, /extend_verification/);
  const identity = taskContext(entry.run.id);
  const history = db().prepare('SELECT payload FROM task_contracts WHERE task_id=? AND version=1').get(identity.taskId).payload;
  const extension = { operation: 'extend_verification', checks: [planned.checks[0], { kind: 'file_contains', target: 'report.txt', expected: 'conclusion', description: 'Conclusion exists' }],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 1, kind: 'artifact', checkIndexes: [0, 1], projectChecks: [] }] };
  const result = await executeTool('set_task_contract', extension, context);
  assert.equal(result.result.contractVersion, 2);
  assert.equal(getAgentState(conversation.id).verification, null);
  const saved = getAgentState(conversation.id).contract;
  for (const field of ['objective', 'scope', 'constraints', 'acceptance', 'decisions', 'risks', 'finalReviews']) assert.deepEqual(saved[field], planned[field]);
  assert.deepEqual(saved.checks.slice(0, planned.checks.length), planned.checks);
  assert.equal(saved.checks.length, 2, 'The repeated existing check is reused');
  assert.deepEqual(saved.coverage[1], { acceptanceIndex: 1, kind: 'artifact', checkIndexes: [0, 1] });
  assert.equal(db().prepare('SELECT payload FROM task_contracts WHERE task_id=? AND version=1').get(identity.taskId).payload, history);
  const failed = await executeTool('verify_task', {}, context);
  assert.equal(failed.result.passed, false, 'A new declaration cannot pass without its actual content');
  assert.equal(failed.result.acceptanceCoverage.requirements[1].status, 'failed');
  writeFileSync(join(root, 'report.txt'), 'required\nconclusion');
  const verified = await executeTool('verify_task', {}, context);
  assert.equal(verified.result.passed, true);
  const savedVerification = getAgentState(conversation.id).verification;
  const tracker = new RunProgress(); tracker.observe('set_task_contract', extension, result.result, 'done');
  const events = taskEvents(entry.run.id);
  for (let index = 0; index < 3; index++) {
    const retry = await executeTool('set_task_contract', extension, context);
    assert.equal(retry.result.contractVersion, 2);
    assert.equal(tracker.observe('set_task_contract', extension, retry.result, 'done').fresh, false);
    assert.deepEqual(getAgentState(conversation.id).verification, savedVerification);
  }
  assert.deepEqual(taskEvents(entry.run.id), events);
  finishRun(entry.run.id, 'needs_review'); entry.dispose(); closeDb();
  const continued = start(conversation, root, { resume: true });
  const continuedContext = { ...context, runId: continued.run.id };
  assert.equal(taskContext(continued.run.id).taskId, identity.taskId);
  const retry = await executeTool('set_task_contract', extension, continuedContext);
  assert.equal(retry.result.contractVersion, 2);
  assert.deepEqual(getAgentState(conversation.id).contract, saved);
  stopRun(continued.run.id);
  await assert.rejects(executeTool('set_task_contract', extension, continuedContext), /stop|running|ended|cancel/i);
  assert.equal(taskContext(continued.run.id).contractVersion, 2);
});

test('verification extension rejects owner impersonation, goal mutation and invalid evidence without changing durable contract', async () => {
  const { root, context, conversation, entry } = setup();
  const extension = { operation: 'extend_verification', checks: [{ kind: 'file_exists', target: 'report.txt', description: 'Exists' }],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }] };
  await assert.rejects(executeTool('set_task_contract', extension, context), /saved|existing|durable/i);
  await assert.rejects(executeTool('set_task_contract', { checks: [], coverageVersion: 1, coverage: [] }, context), /objective/);
  const planned = mapped(original(entry.run.id));
  await executeTool('set_task_contract', toolContract(planned), context); markTaskAction(entry.run.id);
  const before = getAgentState(conversation.id).contract;
  for (const candidate of [
    { ...extension, objective: 'Weaker task' },
    { ...extension, coverage: [{ ...extension.coverage[0], kind: 'behavior' }] },
    { ...extension, coverage: [{ ...extension.coverage[0], checkIndexes: [1] }] },
    { ...extension, coverage: [...extension.coverage, extension.coverage[0]] },
    { ...extension, coverage: [{ ...extension.coverage[0], projectChecks: ['Invented project check'] }] },
  ]) await assert.rejects(executeTool('set_task_contract', candidate, context));
  const foreign = createConversation('Foreign conversation');
  await assert.rejects(executeTool('set_task_contract', extension, { ...context, conversationId: foreign.id }), /saved|existing|durable|conversation/i);
  const childChat = createConversation('Child cannot strengthen'), child = start(childChat, root, { parentRunId: entry.run.id });
  await assert.rejects(executeTool('set_task_contract', extension, { ...context, runId: child.run.id, conversationId: childChat.id }), /owner|worker|saved|existing|durable/i);
  finishRun(child.run.id, 'needs_review'); child.dispose();
  assert.deepEqual(getAgentState(conversation.id).contract, before);
  assert.equal(taskContext(entry.run.id).contractVersion, 1);
});
