import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';
import { addMessage, closeDb, createConversation, db, getAgentState, getRun, listMessages, setSetting } from '../lib/db.ts';
import { beginRun, stopRun } from '../lib/runs.ts';
import { executeRun } from '../lib/execution.ts';
import { executeTool } from '../lib/tools.ts';
import { prepareVerificationPlan } from '../lib/verification.ts';
import { splitHandle } from '../lib/observations.ts';

const originalEnv = { ...process.env };
assert.ok(!process.versions.electron || process.env.SPARK_TEST_NODE, 'Electron tests require the actual Node distribution for native checkers and npm discovery');
const node = process.env.SPARK_TEST_NODE || process.execPath;
afterEach(() => {
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in originalEnv)) delete process.env[key];
  Object.assign(process.env, originalEnv);
});
const quote = value => `'${value.replaceAll("'", process.platform === 'win32' ? "''" : `'"'"'`)}'`;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(predicate, timeout = 15000) {
  const end = Date.now() + timeout;
  while (!predicate()) { if (Date.now() >= end) throw new Error('Native checker did not start'); await pause(20); }
}

for (const mode of ['acceptance', 'project']) test(`Stop during a real ${mode} command retains settlement and permits an explicit same-argument verification attempt`, { timeout: 60000 }, async () => {
  const temp = tempWorkspace(); let active, running, provider;
  try {
    const artifact = mode === 'project' ? 'report.js' : 'report.txt';
    writeFileSync(join(temp.path, artifact), '// verified result\n');
    writeFileSync(join(temp.path, 'checker.cjs'), `const fs=require('node:fs');
if(fs.existsSync('allow-check.txt')) { console.log('actual check passed'); }
else { fs.writeFileSync('checker-started.txt','started'); setInterval(()=>fs.appendFileSync('heartbeat.txt','x'),20); }
`);
    writeFileSync(join(temp.path, 'later.cjs'), "require('node:fs').writeFileSync('later-started.txt','started')");
    if (mode === 'project') writeFileSync(join(temp.path, 'package.json'), JSON.stringify({ scripts: { test: 'node checker.cjs', build: 'node later.cjs' } }));
    let phase = 'stop', requested = false;
    provider = await fakeProvider((_body, response) => {
      if (!requested) {
        requested = true;
        reply(response, { calls: [{ name: 'verify_task', args: { outputs: [artifact] } },
          ...(phase === 'stop' ? [{ name: 'write_file', args: { path: 'after-stop.txt', content: 'must not execute' } }] : [])] });
      } else reply(response, { content: 'The current output passed its checks.' });
    });
    useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_CHAT_DB: join(temp.path, 'profile.sqlite'), SPARK_AGENT_HOME: join(temp.path, 'agent'), AGENT_AUTO_APPROVE: 'true' });
    setSetting('development.node', node);
    const chat = createConversation('Native verification Stop and explicit Continue');
    const command = filename => `${process.platform === 'win32' ? '& ' : ''}${quote(node)} ${quote(join(temp.path, filename))}`;
    const check = { kind: 'file_contains', target: artifact, expected: 'verified result', description: 'Output is present' };
    active = beginRun(chat.id, temp.path, 'test', 'test-model');
    addMessage(chat.id, 'user', 'Check the existing report. Stop must finish all work; I will explicitly continue later.', { runId: active.run.id });
    await executeTool('set_task_contract', { objective: 'Verify the report', scope: [artifact], constraints: [], acceptance: ['Output is present'],
      checks: [check, ...(mode === 'acceptance' ? [{ kind: 'command', target: command('checker.cjs'), description: 'Cancellable native checker' },
        { kind: 'command', target: command('later.cjs'), description: 'Later check' }] : [])], decisions: [], risks: [],
      coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }] },
    { conversationId: chat.id, runId: active.run.id, workspace: temp.path });
    const contract = JSON.stringify(getAgentState(chat.id).contract);
    if (mode === 'project') assert.equal(prepareVerificationPlan(chat.id, temp.path, active.run.id).projectChecks.checks.filter(item => item.kind === 'project').length, 2, 'The real discovered npm test and build are selected');
    const firstId = active.run.id;
    running = executeRun(active);
    await until(() => existsSync(join(temp.path, 'heartbeat.txt')));
    stopRun(firstId);
    await running; running = undefined; active = undefined;
    const first = getRun(firstId);
    assert.equal(first.status, 'stopped', first.error);
    assert.equal(existsSync(join(temp.path, 'later-started.txt')), false, 'No next check starts after Stop');
    assert.equal(existsSync(join(temp.path, 'after-stop.txt')), false, 'No next tool in the same model batch starts');
    const heartbeat = readFileSync(join(temp.path, 'heartbeat.txt'), 'utf8'); await pause(120);
    assert.equal(readFileSync(join(temp.path, 'heartbeat.txt'), 'utf8'), heartbeat, 'The native job really stopped writing');
    const stopped = getAgentState(chat.id).verification;
    assert.equal(stopped?.cancelled, true, 'Settled cancellation is retained as verification evidence');
    assert.equal(stopped.passed, false); assert.equal(stopped.checksPassed, false); assert.deepEqual(stopped.artifacts, []);
    const cancelled = stopped.results.find(result => result.evidence?.cancelled);
    assert.ok(cancelled, 'Actual cancelled CommandResult survives');
    assert.equal(cancelled.passed, false); assert.equal(cancelled.evidence.terminationError, '');
    assert.equal(cancelled.evidence.terminationProof.empty, true);
    assert.equal(cancelled.evidence.terminationProof.kind, process.platform === 'win32' ? 'windows-job' : 'posix-process-group');
    const row = listMessages(chat.id).find(row => row.run_id === firstId && row.name === 'verify_task');
    const payload = JSON.parse(splitHandle(row.content).content);
    assert.equal(row.state, 'stopped'); assert.equal(payload.cancelled, true); assert.equal(payload.passed, false);
    assert.ok(payload.results.some(result => result.evidence?.cancelled), 'Dispatch retains returned cancellation instead of replacing it with a generic AbortError');
    const priorOperation = db().prepare("SELECT * FROM tool_operations WHERE run_id=? AND tool='verify_task'").get(firstId);
    assert.equal(priorOperation.state, 'completed', 'Operation returned a known unsuccessful outcome, not a successful task');
    assert.equal(priorOperation.local_settled, 1); assert.equal(priorOperation.dispatch_state, '', 'No external-dispatch evidence is invented');
    const priorReceipt = first.receipt;
    closeDb();
    assert.deepEqual(db().prepare('SELECT * FROM tool_operations WHERE id=?').get(priorOperation.id), priorOperation, 'Restart does not reinterpret the settled cancellation as an unknown external dispatch');
    writeFileSync(join(temp.path, 'allow-check.txt'), 'Explicit new attempt may finish the same checker');
    phase = 'continue'; requested = false;
    active = beginRun(chat.id, temp.path, 'test', 'test-model', undefined, undefined, { resume: true });
    const nextId = active.run.id;
    addMessage(chat.id, 'user', 'Continue and verify the same output now.', { runId: nextId });
    running = executeRun(active, () => {}, { resume: true });
    await running; running = undefined; active = undefined;
    assert.equal(getRun(nextId).status, 'completed', getRun(nextId).error);
    assert.equal(getAgentState(chat.id).verification.passed, true);
    const repeated = db().prepare("SELECT * FROM tool_operations WHERE run_id=? AND tool='verify_task' AND input_hash=?").all(nextId, priorOperation.input_hash);
    assert.equal(repeated.length, 1, 'The ordinary outputs call, not merely the resume {} variant, executed once');
    assert.equal(repeated[0].state, 'completed'); assert.equal(repeated[0].local_settled, 1);
    assert.equal(existsSync(join(temp.path, 'later-started.txt')), true);
    assert.equal(JSON.stringify(getAgentState(chat.id).contract), contract);
    assert.equal(getRun(firstId).status, 'stopped'); assert.equal(getRun(firstId).receipt, priorReceipt, 'The old failed receipt is immutable');
    assert.deepEqual(db().prepare('SELECT * FROM tool_operations WHERE id=?').get(priorOperation.id), priorOperation);
    writeFileSync(join('tests', '.tmp', `verification-${mode}-stop-resume-proof.json`), JSON.stringify({ mode, platform: process.platform, native: true, provider: 'scripted local routing; real process, Stop, lifecycle and verification',
      firstId, nextId, stopped, priorOperation, repeated, oldReceiptUnchanged: true, noPostStopWrite: true }, null, 2));
  } finally {
    if (active) stopRun(active.run.id);
    if (running) await running.catch(() => {});
    await provider?.close(); closeDb(); temp.cleanup();
  }
});
