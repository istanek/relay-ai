import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';
import { addMessage, closeDb, createConversation, getAgentState, listMessages } from '../lib/db.ts';
import { beginRun } from '../lib/runs.ts';
import { executeRun } from '../lib/execution.ts';
import { registerRunResource } from '../lib/runResources.ts';
import { verificationIsCurrent } from '../lib/artifactVerification.ts';
import { asWorker, asCodingWorker, requiresArtifactVerification } from '../lib/workerPolicy.ts';

const cleanups = [], original = { ...process.env };
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

test('role completion obligations remain shared with terminal freshness checks', () => {
  assert.equal(requiresArtifactVerification({}), true);
  assert.equal(asCodingWorker(() => requiresArtifactVerification({})), true);
  assert.equal(asWorker(() => requiresArtifactVerification({})), false);
  assert.equal(requiresArtifactVerification({ computerAccess: {} }), false);
});

test('an owned real process settles before final verification and changed bytes enter the existing repair loop', { timeout: 30000 }, async () => {
  const temp = tempWorkspace(); cleanups.push(() => { closeDb(); temp.cleanup(); });
  let runId, round = 0, child, changedOnShutdown = false;
  const expected = '{"ok":true}', path = join(temp.path, 'report.json');
  const fixture = join(temp.path, 'shutdown-writer.cjs');
  writeFileSync(fixture, "process.stdin.once('data',()=>{require('node:fs').writeFileSync('report.json','{\"ok\":false}');process.exit(0)});console.log('ready');");
  const provider = await fakeProvider(async (_body, response) => {
    round++;
    if (round === 1) return reply(response, { calls: [{ name: 'set_task_contract', args: {
      objective: 'Save the verified report', scope: ['report.json'], constraints: [], acceptance: ['Report is true'],
      checks: [{ kind: 'file_contains', target: 'report.json', expected, description: 'The saved report is true' }], decisions: [], risks: [],
      coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }],
    } }] });
    if (round === 2) return reply(response, { calls: [{ name: 'write_file', args: { path: 'report.json', content: expected } }] });
    if (round === 3 || round === 7) return reply(response, { calls: [{ name: 'verify_task', args: {} }] });
    if (round === 4) {
      assert.equal(getAgentState(conversation.id).verification.passed, true);
      child = spawn(process.execPath, [fixture], { cwd: temp.path, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      cleanups.push(async () => { if (child.exitCode === null) { child.kill(); await once(child, 'close'); } });
      await once(child.stdout, 'data');
      const settled = once(child, 'close').then(([code]) => { changedOnShutdown = code === 0; return code === 0; });
      registerRunResource(runId, { id: `writer-${child.pid}`, kind: 'process', cancel: () => child.stdin.end('settle'), settled });
      return reply(response, { content: 'The report is complete and verified.' });
    }
    if (round === 5) {
      assert.equal(changedOnShutdown, true, 'The actual child completed its shutdown write');
      assert.equal(getAgentState(conversation.id).verification.passed, false, 'Normal automatic verification observed the changed bytes');
      return reply(response, { calls: [{ name: 'read_file', args: { path: 'report.json' } }] });
    }
    if (round === 6) return reply(response, { calls: [{ name: 'write_file', args: { path: 'report.json', content: expected,
      expected_hash: createHash('sha256').update(readFileSync(path)).digest('hex') } }] });
    return reply(response, { content: 'The repaired report is saved and verified.' });
  });
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
    AGENT_AUTO_LEARN: 'false', TYPESAFE_ENABLED: 'false', SPARK_MCP_SERVERS: '', IMAGE_GENERATOR_ENDPOINT: '' });
  const conversation = createConversation('Cleanup freshness', 'spark');
  const entry = beginRun(conversation.id, temp.path, 'test', 'fixture'); runId = entry.run.id;
  addMessage(conversation.id, 'user', 'Save report.json with ok true and verify it.', { runId });
  const { run } = await executeRun(entry);
  assert.equal(run.status, 'completed', run.error);
  assert.equal(round, 8, 'One ordinary repair cycle, not a second finalization retry engine');
  assert.equal(readFileSync(path, 'utf8'), expected);
  assert.equal(verificationIsCurrent(conversation.id, temp.path), true);
  const checks = listMessages(conversation.id).filter(row => row.name === 'verify_task').map(row => JSON.parse(row.content).passed);
  assert.deepEqual(checks, [true, false, true]);
  assert.equal(child.exitCode, 0);
});
