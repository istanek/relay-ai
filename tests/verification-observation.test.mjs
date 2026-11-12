import test from 'node:test';
import assert from 'node:assert/strict';
import { closeDb, createConversation, getObservation } from '../lib/storage/db.ts';
import { archiveIfLarge, project, recall } from '../lib/prompt/observations.ts';
import { projectVerificationObservation } from '../lib/review/verificationObservation.ts';
import { join } from 'node:path';
import { tempWorkspace } from './helpers.mjs';

const receipt = (passed = false) => ({ passed, checksPassed: true,
  acceptanceCoverage: { complete: false, errors: ['Requested behavior is still untested'], requirements: [
    { requirement: 'Implement all modules', status: 'uncovered', detail: 'Existing files are not behavioral evidence' } ] },
  results: [
    ...Array.from({ length: 35 }, (_, index) => ({ check: { kind: 'file_exists', target: `module-${index}.mjs`, description: `Module ${index}` },
      passed: true, detail: 'exists', evidence: { diagnostic: 'Historical source metadata '.repeat(90) } })),
    ...(!passed ? [{ check: { kind: 'command', target: 'node tests.mjs', description: 'Original project tests' }, passed: false,
      detail: 'Tests failed, exit 1', evidence: { exitCode: 1, stdout: 'FAIL allocation: expected 3, actual 2\n' + 'passed unrelated check\n'.repeat(300)
        + 'EXACT_MIDDLE_DIAGNOSTIC\n' + 'more output\n'.repeat(300) + 'FAIL input validation: expected exception\n',
        stderr: 'Process could not be confirmed terminated', terminationError: 'Termination unconfirmed', valid: false, timedOut: true } }] : [])
  ] });

test('large verifier observations retain real failures and coverage without displacing inputs; exact receipt remains recallable', () => {
  const temp = tempWorkspace(), before = process.env.SPARK_CHAT_DB;
  closeDb(); process.env.SPARK_CHAT_DB = join(temp.path, 'observations.sqlite');
  try {
    const chat = createConversation('Verifier view'), raw = JSON.stringify(receipt());
    const archived = archiveIfLarge(chat.id, 'verify_task', raw, 1);
    assert.ok(archived.handle);
    const view = project(raw, archived.handle), value = JSON.parse(view);
    assert.ok(Buffer.byteLength(view) <= 8192);
    assert.equal(value.passed, false);
    assert.equal(value.checksPassed, true);
    assert.equal(value.acceptanceCoverage.complete, false);
    assert.equal(value.checkCounts.failed, 1);
    assert.equal(value.checkCounts.passed, 35);
    assert.match(value.results[0].evidence.stdout, /FAIL allocation/);
    assert.match(value.results[0].evidence.stdout, /FAIL input validation/);
    assert.equal(value.results[0].evidence.terminationError, 'Termination unconfirmed');
    assert.equal(value.results[0].evidence.valid, false);
    assert.equal(value.results[0].evidence.timedOut, true);
    assert.match(view, /excerpted/);
    assert.equal(getObservation(archived.handle).content, raw);
    assert.equal(Array.from({ length: value.fullReceipt.pages }, (_, index) => recall(archived.handle, index + 1, chat.id).text).join(''), raw);
    assert.equal(project(raw, archived.handle, 'full'), raw);
    closeDb();
    assert.equal(project(raw, archived.handle), view, 'Projection is durable and deterministic, not another model call');
  } finally { closeDb(); if (before === undefined) delete process.env.SPARK_CHAT_DB; else process.env.SPARK_CHAT_DB = before; temp.cleanup(); }
});

test('many failed checks remain failed and explicitly paged, while a passing subset cannot imply covered requirements', () => {
  for (const passed of [false, true]) {
    const value = receipt(passed);
    if (!passed) value.results = Array.from({ length: 100 }, (_, index) => ({ check: { kind: 'command', target: `test-${index}`, description: 'Original acceptance' },
      passed: false, detail: 'Failure '.repeat(90), evidence: { stdout: 'žluťoučký '.repeat(800), stderr: 'real failed assertion '.repeat(100) } }));
    const raw = JSON.stringify(value), view = projectVerificationObservation('verify_task', raw, 'obs_original', Buffer.byteLength(raw), 4096);
    const compact = JSON.parse(view);
    assert.ok(Buffer.byteLength(view) <= 8192);
    assert.equal(compact.passed, passed);
    assert.equal(compact.acceptanceCoverage.complete, false);
    if (!passed) {
      assert.equal(compact.checkCounts.failed, 100);
      assert.ok(compact.omittedFailedChecks > 0);
      assert.equal(compact.results.length + compact.omittedFailedChecks, 100);
    }
  }
  assert.equal(projectVerificationObservation('read_file', 'x'.repeat(12000), 'obs_other', 12000, 4096), null);
  assert.equal(projectVerificationObservation('verify_task', '{bad', 'obs_bad', 12000, 4096), null);
});

test('large project notes and repeated file errors leave room for the actual failed command', () => {
  const value = receipt();
  const detail = 'ENOENT: no such file or directory, stat ' + 'original-workspace/'.repeat(8) + 'README.md';
  value.results.splice(35, 0, ...Array.from({ length: 7 }, (_, index) => ({
    check: { kind: 'file_exists', target: `output-${index}.md`, description: 'Required output' },
    passed: false, detail, evidence: { error: detail },
  })));
  value.projectChecks = { notes: Array.from({ length: 30 }, (_, index) => `Module ${index}: syntax check not run because the automatic check count limit was reached.`) };
  const raw = JSON.stringify(value);
  const view = projectVerificationObservation('verify_task', raw, 'obs_original', Buffer.byteLength(raw), 4096);
  const projected = JSON.parse(view);
  assert.ok(Buffer.byteLength(view) <= 8192);
  assert.equal(projected.results.length, 8);
  assert.equal(projected.omittedFailedChecks, undefined);
  assert.equal(projected.results.at(-1).kind, 'command');
  assert.equal(projected.results.at(-1).evidence.exitCode, 1);
  assert.equal(projected.acceptanceCoverage.complete, false);
});
