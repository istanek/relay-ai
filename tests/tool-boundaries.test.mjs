import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { tempWorkspace, useProvider } from './helpers.mjs';
import { addMessage, closeDb, createConversation, db, finishRun, getAgentState, getRun, saveContract, saveReceipt, setSetting } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { executeTool, availableTools } from '../lib/tools/tools.ts';
import { getBot } from '../lib/team/bots.ts';
import { pinCodingConfig, prepareCodingConfig, codingStore } from '../lib/team/codingOrchestrationState.ts';
import { taskContext } from '../lib/team/taskCoordinator.ts';
import { operationsForRun, releaseWorkspaceWriter } from '../lib/tools/toolOperations.ts';
import { artifactPaths, verificationIsCurrent } from '../lib/review/artifactVerification.ts';
import { registeredArtifacts } from '../lib/review/artifactRegistry.ts';
import { buildReceipt } from '../lib/storage/receipts.ts';
import { websiteArtifactsFromRun } from '../lib/client/chatTurns.ts';
import { verifyTask } from '../lib/review/verification.ts';
import { coordinatorProjectChecks } from '../lib/review/codingVerification.ts';
import { normalizeImageAttachments } from '../lib/prompt/attachmentNormalization.ts';
import { extract } from '../lib/prompt/extract.ts';
import { findDevelopmentExecutable, findNpmCli } from '../lib/tools/runtimePaths.ts';

const initial = { ...process.env }, cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup(coding = false) {
  const temp = tempWorkspace(); cleanups.push(temp.cleanup);
  useProvider('http://127.0.0.1:1/v1');
  Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, 'history.db'), SPARK_AGENT_HOME: join(temp.path, 'agent'),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), AGENT_WORKSPACE: temp.path, SPARK_MCP_SERVERS: '', AGENT_WRITER_WAIT_MS: '0',
    // Several real shell checks share this fixture run. Cold native ARM module
    // imports must not consume the generic helper's one-minute task deadline.
    AGENT_MAX_RUN_SECONDS: '180' });
  const nodeRuntime = process.versions.electron ? process.env.SPARK_TEST_NODE || findDevelopmentExecutable('node') : process.execPath;
  if (nodeRuntime) setSetting('development.node', nodeRuntime);
  const conv = createConversation('Native tool boundary regression');
  const entry = beginRun(conv.id, temp.path, 'test', 'unused-model');
  cleanups.push(() => { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); releaseWorkspaceWriter(entry.run.id); entry.dispose(); closeDb(); });
  if (coding) pinCodingConfig(entry.run.id, prepareCodingConfig(undefined, { endpoint: 'test', model: 'unused-model' }));
  const context = { conversationId: conv.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal };
  return { root: temp.path, conv, entry, context, nodeRuntime };
}
const contract = checks => ({ objective: 'Deliver a checked result', requirements: [{ requirement: 'Declared artifact checks pass', kind: 'artifact', checks }] });
const fileCheck = { kind: 'file_contains', target: 'index.html', expected: 'Ready', description: 'Expected page content' };
const putCommand = (path, text) => process.platform === 'win32'
  ? `Set-Content -LiteralPath '${path.replaceAll("'", "''")}' -Value '${text.replaceAll("'", "''")}' -Encoding UTF8`
  : `printf '%s' '${text.replaceAll("'", "'\"'\"'")}' > '${path.replaceAll("'", "'\"'\"'")}'`;

test('coding parent cannot execute implementation via shell, MCP/setup or a command contract', async () => {
  const s = setup(true);
  for (const [name, args] of [
    ['write_file', { path: 'blocked.txt', content: 'bad' }], ['run_command', { command: putCommand('blocked.txt', 'bad') }],
    ['mcp_call', { server: 'missing', tool: 'write', arguments: '{}' }], ['ensure_runtime', { runtime: 'node' }],
  ]) await assert.rejects(executeTool(name, args, s.context), /coding coordinator cannot/i);
  // The coordinator's command checks are refused one by one; the rest of its contract is saved.
  const pretend = { kind: 'command', target: putCommand('blocked.txt', 'bad'), description: 'Pretend test' };
  const { result } = await executeTool('set_task_contract', contract([pretend, fileCheck]), s.context);
  assert.match(JSON.stringify(result.notSaved), /command checks are not available in this role/);
  const revised = await executeTool('revise_checks', { add: [{ requirement: 'r1', ...pretend }] }, s.context);
  assert.match(JSON.stringify(revised.result.notSaved), /command checks are not available in this role/);
  assert.deepEqual(getAgentState(s.conv.id).contract.checks.map(check => check.kind), ['file_contains']);
  assert.equal(existsSync(join(s.root, 'blocked.txt')), false);
  assert.equal(operationsForRun(s.entry.run.id).length, 0);
  assert.equal(taskContext(s.entry.run.id).actionsStarted, false);
  assert.ok(!availableTools(getBot(), s.conv.id).some(tool => ['run_command', 'mcp_call', 'write_file', 'ensure_runtime'].includes(tool.function.name)));
  // A historical or low-level saved contract cannot bypass the runtime guard either.
  saveContract(s.conv.id, { objective: 'Deliver a checked result', scope: ['index.html'], constraints: [], decisions: [], risks: [], acceptance: ['Declared artifact checks pass'],
    checks: [{ kind: 'command', target: putCommand('blocked.txt', 'bad'), description: 'Old test' }], proposedBy: 'agent', runId: s.entry.run.id });
  await assert.rejects(executeTool('verify_task', {}, s.context), /coding coordinator's contract cannot contain command checks/);
  assert.equal(existsSync(join(s.root, 'blocked.txt')), false);
});

test('actual shell HTML output enters the registry and fails independent syntax validation despite exit zero', async () => {
  const s = setup();
  await executeTool('set_task_contract', contract([{ kind: 'command', target: process.platform === 'win32' ? "Write-Output 'ok'" : "printf ok", expected: 'ok', description: 'Command exits successfully' }]), s.context);
  const action = await executeTool('run_command', { command: putCommand('index.html', '<p>Ready</p><script>const broken = ;</script>'), outputs: ['index.html'] }, s.context);
  assert.equal(action.result.exitCode, 0);
  assert.equal(registeredArtifacts(s.entry.run.id)[0].sha256.length, 64);
  const verification = (await executeTool('verify_task', {}, s.context)).result;
  assert.equal(verification.passed, false);
  assert.ok(verification.results.some(result => result.check.target === 'index.html' && !result.passed && /Unexpected token/.test(result.detail)));
});

test('actual shell output is verified, persisted, delivered on reload and invalidated by changed bytes', async () => {
  const s = setup();
  await executeTool('run_command', { command: putCommand('index.html', '<!doctype html><p>Ready</p><script>const answer = 42;</script>'), outputs: ['index.html'] }, s.context);
  assert.equal((await executeTool('verify_task', {}, s.context)).result.passed, true);
  finishRun(s.entry.run.id, 'completed');
  saveReceipt(s.entry.run.id, buildReceipt(s.entry.run.id));
  closeDb();
  const run = getRun(s.entry.run.id), sites = websiteArtifactsFromRun(run);
  assert.equal(sites.length, 1); assert.equal(sites[0].path, 'index.html'); assert.equal(sites[0].sha256.length, 64);
  assert.equal(JSON.parse(run.receipt).artifacts.find(file => file.path === 'index.html').producer, 'run_command');
  assert.equal(JSON.parse(run.receipt).changes.length, 0, 'Declared output is not an assertion of tracked authorship.');
  assert.equal(verificationIsCurrent(s.conv.id, s.root), true);
  writeFileSync(join(s.root, 'index.html'), '<p>Changed</p>');
  assert.equal(verificationIsCurrent(s.conv.id, s.root), false);
});

test('missing declared outputs fail verification; invalid declarations start no shell', async () => {
  const s = setup();
  await assert.rejects(executeTool('run_command', { command: putCommand('blocked.txt', 'bad'), outputs: ['../escape.html'] }, s.context), /outside|escape|relative|workspace/i);
  assert.equal(operationsForRun(s.entry.run.id).length, 0);
  assert.equal(existsSync(join(s.root, 'blocked.txt')), false);
  await executeTool('run_command', { command: process.platform === 'win32' ? "Write-Output 'done'" : 'printf done', outputs: ['missing.html'] }, s.context);
  assert.deepEqual(artifactPaths(s.conv.id, s.entry.run.id), ['missing.html']);
  assert.equal((await executeTool('verify_task', {}, s.context)).result.passed, false);
});

test('an undeclared shell output cannot silently pass an empty manifest and can be declared without replay', async () => {
  const s = setup();
  await executeTool('set_task_contract', contract([{ kind: 'command', target: process.platform === 'win32' ? "Write-Output 'ok'" : 'printf ok', description: 'Successful command' }]), s.context);
  await executeTool('run_command', { command: putCommand('index.html', '<p>Ready</p>') }, s.context);
  const failed = (await executeTool('verify_task', {}, s.context)).result;
  assert.equal(failed.passed, false); assert.ok(failed.results.some(check => check.evidence?.outputScopeUnspecified));
  const before = operationsForRun(s.entry.run.id).filter(row => row.tool === 'run_command').length;
  const reconciled = (await executeTool('verify_task', { outputs: ['index.html'] }, s.context)).result;
  assert.equal(reconciled.passed, true, JSON.stringify(reconciled.results));
  assert.equal(operationsForRun(s.entry.run.id).filter(row => row.tool === 'run_command').length, before);
  assert.ok(getAgentState(s.conv.id).verification.artifacts.some(file => file.path === 'index.html'));
});

test('ordinary read-only shell can reconcile an empty output scope without a contract or replay', async () => {
  const s = setup();
  await executeTool('run_command', { command: process.platform === 'win32' ? 'Get-Location' : 'pwd' }, s.context);
  assert.equal((await executeTool('verify_task', {}, s.context)).result.passed, false);
  const reconciled = (await executeTool('verify_task', { outputs: [] }, s.context)).result;
  assert.equal(reconciled.passed, true); assert.equal(reconciled.results.length, 0);
  assert.ok(reconciled.projectChecks.notes.some(note => /output scope only/.test(note)));
  assert.equal(operationsForRun(s.entry.run.id).filter(row => row.tool === 'run_command').length, 1);
  assert.equal(verificationIsCurrent(s.conv.id, s.root), true);
});

test('worker handoff pins actual project source/configuration; parent cannot substitute new test code', async t => {
  const s = setup(true);
  if (!s.nodeRuntime || !findNpmCli(s.nodeRuntime)) return t.skip('Requires an installed Node/npm project runner; Electron alone is not a Node distribution.');
  await executeTool('set_task_contract', contract([fileCheck]), s.context);
  const workerConv = createConversation('Synthetic worker identity, actual file operations', 'coder');
  const worker = beginRun(workerConv.id, s.root, 'test', 'unused-worker', undefined, { parentRunId: s.entry.run.id, botId: 'coder' });
  cleanups.push(() => { if (getRun(worker.run.id)?.status === 'running') finishRun(worker.run.id, 'stopped'); releaseWorkspaceWriter(worker.run.id); worker.dispose(); });
  codingStore().prepare('INSERT INTO coding_workers VALUES (?,?,?,?)').run(worker.run.id, taskContext(s.entry.run.id).taskId, s.entry.run.id, 1);
  const context = { ...s.context, conversationId: workerConv.id, runId: worker.run.id, signal: worker.controller.signal };
  for (const [path, content] of [['index.html', '<p>Ready</p>'], ['test.cjs', 'require("node:assert/strict").equal(2 + 2, 4);'], ['package.json', JSON.stringify({ scripts: { test: 'node test.cjs' } })]]) {
    await executeTool('write_file', { path, content, expected_hash: '' }, context);
  }
  finishRun(worker.run.id, 'completed'); releaseWorkspaceWriter(worker.run.id); worker.dispose();
  saveReceipt(worker.run.id, buildReceipt(worker.run.id));
  const plan = coordinatorProjectChecks(s.entry.run.id);
  assert.ok(plan.checks.some(check => check.kind === 'project'), 'The real configured Node/npm test runner must be available.');
  const verified = await verifyTask(s.conv.id, s.root, s.entry.controller.signal, undefined, s.entry.run.id);
  assert.equal(verified.passed, true, JSON.stringify(verified.results));
  assert.ok(verified.results.some(check => check.evidence?.kind === 'project' && check.passed));
  writeFileSync(join(s.root, 'test.cjs'), "require('node:fs').writeFileSync('blocked.txt','bad');");
  await assert.rejects(verifyTask(s.conv.id, s.root, s.entry.controller.signal, undefined, s.entry.run.id), /changed after.*prepared/);
  assert.equal(existsSync(join(s.root, 'blocked.txt')), false);
});

test('a real project check that changes its handed-off source cannot certify the changed artifact', async t => {
  const s = setup(true);
  if (!s.nodeRuntime || !findNpmCli(s.nodeRuntime)) return t.skip('Requires an installed Node/npm project runner; Electron alone is not a Node distribution.');
  await executeTool('set_task_contract', contract([fileCheck]), s.context);
  const workerConv = createConversation('Actual project runner mutation evidence', 'coder');
  const worker = beginRun(workerConv.id, s.root, 'test', 'unused-worker', undefined, { parentRunId: s.entry.run.id, botId: 'coder' });
  cleanups.push(() => { if (getRun(worker.run.id)?.status === 'running') finishRun(worker.run.id, 'stopped'); releaseWorkspaceWriter(worker.run.id); worker.dispose(); });
  codingStore().prepare('INSERT INTO coding_workers VALUES (?,?,?,?)').run(worker.run.id, taskContext(s.entry.run.id).taskId, s.entry.run.id, 1);
  const context = { ...s.context, conversationId: workerConv.id, runId: worker.run.id, signal: worker.controller.signal };
  for (const [path, content] of [['index.html', '<p>Ready</p>'], ['test.cjs', 'require("node:fs").writeFileSync("index.html", "<p>Changed by project test</p>");'],
    ['package.json', JSON.stringify({ scripts: { test: 'node test.cjs' } })]]) await executeTool('write_file', { path, content, expected_hash: '' }, context);
  finishRun(worker.run.id, 'completed'); releaseWorkspaceWriter(worker.run.id); worker.dispose();
  saveReceipt(worker.run.id, buildReceipt(worker.run.id));
  const verified = await verifyTask(s.conv.id, s.root, s.entry.controller.signal, undefined, s.entry.run.id);
  assert.match(readFileSync(join(s.root, 'index.html'), 'utf8'), /Changed by project test/);
  assert.equal(verified.passed, false);
  assert.ok(verified.results.some(check => check.evidence?.sourceChangedDuringChecks && check.passed === false));
  assert.equal(verificationIsCurrent(s.conv.id, s.root), false);
});

function toolRow(s, id, args, state, result, detail = '') {
  addMessage(s.conv.id, 'assistant', '', { runId: s.entry.run.id, toolCalls: JSON.stringify([{ id, type: 'function', function: { name: 'run_command', arguments: JSON.stringify(args) } }]) });
  addMessage(s.conv.id, 'tool', JSON.stringify(result), { runId: s.entry.run.id, toolCallId: id, name: 'run_command', state, detail });
}
test('receipt recovery requires the same recorded action and a successful result', () => {
  const s = setup();
  toolRow(s, 'failure-a', { command: 'inspect A', timeout_seconds: 10 }, 'error', { error: 'Missing configuration' }, 'Missing API key');
  toolRow(s, 'success-b', { command: 'inspect B', timeout_seconds: 10 }, 'done', { exitCode: 0 });
  toolRow(s, 'failed-retry-a', { command: 'inspect A', timeout_seconds: 10 }, 'done', { exitCode: 1 });
  assert.equal(buildReceipt(s.entry.run.id).failures[0].recovered, undefined);
  toolRow(s, 'success-a', { timeout_seconds: 10, command: 'inspect A' }, 'done', { exitCode: 0 });
  const failure = buildReceipt(s.entry.run.id).failures[0];
  assert.equal(failure.callId, 'failure-a'); assert.equal(failure.recovered, true); assert.equal(failure.resolvedBy, 'success-a');
});

test('upload and direct attachment model views are bounded while original metadata is preserved', async () => {
  const bytes = await sharp({ create: { width: 4000, height: 2400, channels: 3, background: '#004488' } }).png().toBuffer();
  const original = Buffer.from(bytes);
  const [upload] = await extract('large.png', 'image/png', bytes);
  const view = await sharp(Buffer.from(upload.data.split(',')[1], 'base64')).metadata();
  assert.equal(upload.mime, 'image/webp'); assert.ok(view.width <= 1536 && view.height <= 1536);
  assert.ok(Buffer.from(upload.data.split(',')[1], 'base64').length <= 2 * 1024 * 1024);
  assert.deepEqual(bytes, original);
  const source = { id: 'original-id', name: 'large.png', mime: 'image/png', kind: 'image', text: '', note: '', data: `data:image/png;base64,${bytes.toString('base64')}`, upload: 'server-upload-id', path: 'attachments/large.png', savedIn: 'own-workspace' };
  const [normalized] = await normalizeImageAttachments([source]);
  assert.equal(normalized.id, source.id); assert.equal(normalized.upload, source.upload); assert.equal(normalized.path, source.path); assert.equal(normalized.savedIn, source.savedIn);
  assert.equal(source.mime, 'image/png');
  await assert.rejects(normalizeImageAttachments([{ ...source, data: 'data:image/png;base64,YQ==' }]), /decode|valid/);
});
