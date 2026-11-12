import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, finishRun, getAgentState, getRun, saveReceipt } from '../lib/storage/db.ts';
import { buildReceipt } from '../lib/storage/receipts.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { recordTaskContract, taskContext } from '../lib/team/taskCoordinator.ts';
import { operationsForRun, releaseWorkspaceWriter } from '../lib/tools/toolOperations.ts';
import { readWorkspaceFile } from '../lib/tools/workspace.ts';
import { prepareVerificationPlan, verifyTask } from '../lib/review/verification.ts';
import { codingStore, pinCodingConfig } from '../lib/team/codingOrchestrationState.ts';
import { getBot } from '../lib/team/bots.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const initial = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace(); cleanup.push(() => { closeDb(); temp.cleanup(); });
  useProvider('http://127.0.0.1:1/v1', { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_DB: join(temp.path, 'test.db'), AGENT_WRITER_WAIT_MS: '0' });
  return temp.path;
}
function run(root, parentRunId) {
  const conversation = createConversation('HTML verification fixture');
  const entry = beginRun(conversation.id, root, 'test', 'unused', undefined, { parentRunId });
  cleanup.push(() => { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); releaseWorkspaceWriter(entry.run.id); entry.dispose(); });
  addMessage(conversation.id, 'user', 'Create the requested new version and preserve the original.', { runId: entry.run.id });
  return { entry, conversation, root, context: { runId: entry.run.id, conversationId: conversation.id, workspace: root, signal: entry.controller.signal } };
}
function contract(owner, checks = []) {
  recordTaskContract(owner.entry.run.id, { objective: 'Create a checked HTML deliverable', scope: ['index.html'], constraints: [], acceptance: ['The deliverable includes required-marker'], decisions: [], risks: [],
    checks: [{ kind: 'file_exists', target: 'index.html', description: 'Deliverable exists' }, { kind: 'file_contains', target: 'index.html', expected: 'required-marker', description: 'Required content is retained' }, ...checks], runId: owner.entry.run.id, proposedBy: 'agent' });
  return JSON.stringify(getAgentState(owner.conversation.id).contract);
}
async function version(owner, content = '<html>required-marker in new version</html>', path = 'index.html') {
  if (!existsSync(join(owner.root, path))) writeFileSync(join(owner.root, path), '<html>Read snapshot</html>');
  const expected_hash = readWorkspaceFile(path, owner.root).sha256;
  owner.externalChanges = (owner.externalChanges ?? 0) + 1;
  writeFileSync(join(owner.root, path), `<html>Externally changed ${owner.externalChanges} required-marker, preserve original</html>`);
  const outcome = await executeTool('write_file', { path, content, expected_hash }, owner.context);
  assert.equal(outcome.result.versionCreated, true);
  addMessage(owner.conversation.id, 'tool', JSON.stringify(outcome.result), { runId: owner.entry.run.id, name: 'write_file', state: 'done' });
  return outcome.result;
}
const verify = owner => verifyTask(owner.conversation.id, owner.root, owner.entry.controller.signal, undefined, owner.entry.run.id);

test('real-disk counterexample: a passing original cannot mask missing content in its new sibling', async () => {
  const owner = run(setup()), frozen = contract(owner);
  const file = await version(owner, '<html>Valid HTML but missing the requested content</html>');
  assert.match(readFileSync(join(owner.root, 'index.html'), 'utf8'), /required-marker/);
  const result = await verify(owner);
  assert.equal(result.passed, false);
  const check = result.results.find(row => row.check.kind === 'file_contains');
  assert.equal(check.passed, false); assert.equal(check.evidence.declaredTarget, 'index.html'); assert.equal(check.evidence.path, file.path);
  assert.equal(check.check.target, 'index.html'); assert.equal(check.check.expected, 'required-marker');
  assert.equal(JSON.stringify(getAgentState(owner.conversation.id).contract), frozen);
  assert.deepEqual(result.artifacts.map(row => row.path), ['index-v2.html']);
});

test('structured original criteria pass on the actual sibling, including subsequent legitimate edits', async () => {
  const owner = run(setup()), frozen = contract(owner), file = await version(owner, '<html>Incomplete first version</html>');
  const hash = readWorkspaceFile(file.path, owner.root).sha256;
  await executeTool('edit_file', { path: file.path, old_text: 'Incomplete first version', new_text: 'required-marker in repaired version', expected_hash: hash }, owner.context);
  const result = await verify(owner);
  assert.equal(result.passed, true); assert.equal(JSON.stringify(getAgentState(owner.conversation.id).contract), frozen);
  assert.ok(result.results.filter(row => ['file_exists', 'file_contains'].includes(row.check.kind)).every(row => row.evidence.path === file.path));
  assert.notEqual(result.artifacts[0].sha256, file.sha256, 'Provenance does not require the initial creation bytes forever.');
});

test('latest proven chained version is checked and a missing sibling fails instead of reverting to the original', async () => {
  const owner = run(setup()); contract(owner);
  const v2 = await version(owner), v3 = await version(owner, '<html>required-marker in newest version</html>', v2.path);
  assert.equal(v3.path, 'index-v3.html');
  assert.deepEqual(prepareVerificationPlan(owner.conversation.id, owner.root, owner.entry.run.id).paths, ['index-v3.html']);
  assert.equal((await verify(owner)).passed, true);
  unlinkSync(join(owner.root, v3.path));
  assert.equal((await verify(owner)).passed, false);
});

test('saved commands cannot claim verification of a sibling or execute an old-target side effect', async () => {
  const owner = run(setup());
  const target = `node -e "require('node:fs').writeFileSync('must-not-run.txt','old-path check');require('node:assert/strict').match(require('node:fs').readFileSync('index.html','utf8'),/required-marker/)"`;
  const frozen = contract(owner, [{ kind: 'command', target, description: 'Original file behavior' }]);
  await version(owner);
  const result = await executeTool('verify_task', {}, owner.context);
  assert.equal(result.result.passed, false);
  const blocked = result.result.results.find(row => row.check.kind === 'command');
  assert.equal(blocked.check.target, target); assert.equal(blocked.evidence.htmlVersionReviewRequired, true);
  assert.match(blocked.detail, /not run or counted/); assert.equal(existsSync(join(owner.root, 'must-not-run.txt')), false);
  assert.equal(JSON.stringify(getAgentState(owner.conversation.id).contract), frozen);
  assert.ok(operationsForRun(owner.entry.run.id).every(row => row.state === 'completed'), 'A verification blocker is definitive, not an uncertain writer.');
});

test('the parent verifies a real coding child version against its immutable criteria', async () => {
  const owner = run(setup()), frozen = contract(owner);
  pinCodingConfig(owner.entry.run.id, { orchestratorBotId: 'spark', workerBotId: 'coder', maxRepairs: 1, autoRouting: false, worker: getBot('coder'), endpoint: 'test', model: 'unused', connectionHash: 'fixture' });
  const child = run(owner.root, owner.entry.run.id);
  codingStore().prepare('INSERT INTO coding_workers VALUES (?,?,?,?)').run(child.entry.run.id, taskContext(owner.entry.run.id).taskId, owner.entry.run.id, 1);
  const file = await version(child, '<html>Child forgot the required content</html>');
  finishRun(child.entry.run.id, 'completed'); releaseWorkspaceWriter(child.entry.run.id); child.entry.dispose();
  saveReceipt(child.entry.run.id, buildReceipt(child.entry.run.id));
  const result = await verify(owner);
  assert.equal(result.passed, false);
  assert.equal(result.results.find(row => row.check.kind === 'file_contains').evidence.path, file.path);
  assert.equal(JSON.stringify(getAgentState(owner.conversation.id).contract), frozen);
});

test('another task or unproven model claim cannot redirect a passing file check', async () => {
  const root = setup(), foreign = run(root); await version(foreign, '<html>Foreign sibling missing content</html>');
  releaseWorkspaceWriter(foreign.entry.run.id);
  const owner = run(root); contract(owner);
  assert.equal((await verify(owner)).passed, true, 'Other tasks do not change this task target.');
  addMessage(owner.conversation.id, 'assistant', 'I saved index-v2.html as the new version.', { runId: owner.entry.run.id });
  assert.equal((await verify(owner)).passed, true, 'Assistant prose is not creation evidence.');
  addMessage(owner.conversation.id, 'tool', JSON.stringify({ versionCreated: true, originalPreserved: true, verified: true, originalPath: 'index.html', path: 'index-v2.html', changeId: 'nonexistent', sha256: 'fake' }), { runId: owner.entry.run.id, name: 'write_file', state: 'done' });
  const result = await verify(owner); assert.equal(result.passed, false); assert.ok(result.results.some(row => row.evidence.htmlVersionReviewRequired));
});

test('a prepared plan cannot switch to another sibling while awaiting approval', async () => {
  const owner = run(setup()); contract(owner); await version(owner);
  const plan = prepareVerificationPlan(owner.conversation.id, owner.root, owner.entry.run.id);
  await version(owner, '<html>required-marker v3</html>');
  await assert.rejects(verifyTask(owner.conversation.id, owner.root, undefined, undefined, owner.entry.run.id, plan), /HTML version changed/);
});
