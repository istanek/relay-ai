import assert from 'node:assert/strict';
import { register } from 'node:module';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
register('./verification-termination-loader.mjs', import.meta.url);
const { createConversation, db, finishRun, closeDb, saveContract, getAgentState, getRun } = await import('../../lib/storage/db.ts');
const { beginRun } = await import('../../lib/agent/runs.ts');
const { prepareVerificationPlan, verifyTask } = await import('../../lib/review/verification.ts');
const { runToolOperation, releaseReviewedOperations } = await import('../../lib/tools/toolOperations.ts');
const { writeWorkspaceFile } = await import('../../lib/tools/workspace.ts');
const [mode, root] = process.argv.slice(2);
assert.ok(!process.versions.electron || process.env.SPARK_TEST_NODE, 'Electron tests require the actual Node executable for native checker processes');
const node = process.env.SPARK_TEST_NODE || process.execPath;
const fault = globalThis.verificationTerminationFault = { launches: [] };
let browserStarts = 0;
globalThis.__sparkChatVerifyHtml = async () => { browserStarts++; throw new Error('No later browser checker may start'); };
const quote = value => `'${value.replaceAll("'", process.platform === 'win32' ? "''" : `'"'"'`)}'`;
const invoke = filename => `${process.platform === 'win32' ? '& ' : ''}${quote(node)} ${quote(join(root, filename))}`;
writeFileSync(join(root, 'unsettled-check.cjs'), "const fs=require('node:fs');fs.writeFileSync('unsettled-ticks.txt','x');setInterval(()=>fs.appendFileSync('unsettled-ticks.txt','x'),30)");
writeFileSync(join(root, 'later-check.cjs'), "require('node:fs').writeFileSync('later-check-started.txt','incorrect')");
writeFileSync(join(root, 'page.html'), '<!doctype html><title>Actual artifact</title><p>Evidence</p>');
const first = { kind: 'command', target: invoke('unsettled-check.cjs'), description: 'Unsettled checker' };
const later = { kind: 'command', target: invoke('later-check.cjs'), description: 'Later checker' };
const browser = { kind: 'browser', target: 'page.html', assertion: 'text_contains', selector: 'p', expected: 'Evidence', description: 'Later browser checker' };
const chat = createConversation('Verification settlement barrier'), entry = beginRun(chat.id, root, 'fixture', 'unused');
try {
  saveContract(chat.id, { objective: 'Verification settlement regression', scope: ['page.html'], constraints: [], acceptance: ['Checks settle'],
    checks: mode === 'acceptance' ? [first, later, browser] : [{ kind: 'file_exists', target: 'page.html', description: 'Artifact exists' }], decisions: [], risks: [], runId: entry.run.id });
  const plan = prepareVerificationPlan(chat.id, root, entry.run.id);
  plan.projectChecks = { inputs: [], notes: [], checks: (mode === 'acceptance' ? [later] : [first, later]).map(check => ({ check, cwd: '.', timeoutMs: 10000, kind: 'project' })) };
  const { result } = await runToolOperation('verify_task', {}, entry.run.id, root,
    async () => ({ result: await verifyTask(chat.id, root, entry.controller.signal, undefined, entry.run.id, plan) }), { signal: entry.controller.signal });
  assert.equal(result.passed, false);
  assert.equal(result.results.filter(check => check.evidence?.terminationError).length, 1, 'Original uncertainty survives verification result');
  assert.ok(result.results.filter(check => check.check.description === 'Later checker').every(check => check.evidence?.notRun === true));
  assert.ok(result.results.find(check => check.check.description === 'Independent artifact check: page.html').evidence.notRun);
  assert.ok(result.results.find(check => check.check.description === 'Stable artifact evidence').evidence.notRun);
  assert.deepEqual(result.artifacts, [], 'No freshness claim after unresolved checker');
  assert.equal(fault.launches.length, 1, 'No later acceptance or project command was dispatched');
  assert.equal(browserStarts, 0, 'Neither acceptance nor independent browser verifier starts');
  assert.equal(existsSync(join(root, 'later-check-started.txt')), false);
  const operation = db().prepare('SELECT * FROM tool_operations WHERE run_id=?').get(entry.run.id);
  assert.equal(operation.state, 'outcome_unknown'); assert.equal(operation.local_settled, 0);
  assert.equal(operation.resource_pid, fault.identity.pid); assert.equal(operation.resource_started, fault.identity.started);
  assert.equal(operation.resource_role, 'foreground');
  assert.equal(db().prepare('SELECT count(*) n FROM workspace_write_owners WHERE run_id=?').get(entry.run.id).n, 1);
  let differentWriteStarted = false;
  await assert.rejects(runToolOperation('write_file', { path: 'different-action.txt' }, entry.run.id, root, async () => {
    differentWriteStarted = true; return { result: writeWorkspaceFile('different-action.txt', 'must not write', root) };
  }), /unknown outcome.*local execution has not settled/);
  assert.equal(differentWriteStarted, false, 'A different mutation in the same running attempt must not dispatch');
  assert.equal(existsSync(join(root, 'different-action.txt')), false);
  assert.equal(db().prepare('SELECT count(*) n FROM tool_operations WHERE run_id=?').get(entry.run.id).n, 1, 'Rejected admission creates no misleading operation');
  const before = readFileSync(join(root, 'unsettled-ticks.txt'), 'utf8'); await new Promise(resolve => setTimeout(resolve, 150));
  assert.ok(readFileSync(join(root, 'unsettled-ticks.txt'), 'utf8').length > before.length, 'The real first checker still writes while reservation is retained');
  assert.equal(globalThis.relayRunResources?.get(entry.run.id)?.resources.size ?? 0, 0, 'Foreground uncertainty has no in-memory resource entry');
  finishRun(entry.run.id, 'completed');
  assert.equal(getRun(entry.run.id).status, 'needs_review', 'Terminal CAS must reject completed from durable unsettled evidence alone');
  assert.throws(() => releaseReviewedOperations(entry.run.id), /local process may still be writing/);
  assert.equal(getAgentState(chat.id).verification.passed, false);
  writeFileSync(join(root, 'proof.json'), JSON.stringify({ mode, platform: process.platform, arch: process.arch, faultInjection: 'adapter settlement only; real live contained writer',
    processIdentityPreserved: true, laterCheckerStarted: false, differentWriteStarted, browserStarts, operation, results: result.results }, null, 2));
} finally {
  fault.controller?.abort();
  if (fault.running) { const cleanup = await fault.running; assert.equal(cleanup.terminationError, '', 'Real native cleanup confirms process termination'); }
  finishRun(entry.run.id, 'stopped'); entry.dispose(); closeDb();
}
