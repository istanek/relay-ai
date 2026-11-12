import test from 'node:test';
import assert from 'node:assert/strict';
import { verificationScope } from '../lib/review/verificationScope.ts';
import { verificationForModel } from '../lib/review/verification.ts';
import { runNotice } from '../lib/review/reviewPresentation.ts';

const result = (kind, extra = {}) => ({ check: { kind, target: 'result.csv', description: 'Recorded check', ...extra }, passed: true, detail: 'Passed', evidence: {} });
const basic = { passed: true, checkedAt: 1, artifacts: [{ path: 'result.csv', sha256: 'recorded', bytes: 10 }],
  results: [result('source_read'), result('file_exists')] };
const run = (verification, status = 'completed') => ({ status, receipt: JSON.stringify({ verification, changes: [] }) });

test('a source-read plus existence pass never claims output validation, including old receipts', () => {
  const scope = verificationScope(basic);
  assert.equal(scope.allPassed, true); assert.equal(scope.basicOnly, true);
  assert.equal(scope.sourceReads, 1); assert.equal(scope.fileChecks, 1);
  assert.deepEqual(verificationForModel(basic).scope, scope);
  const notice = runNotice(run(basic));
  assert.equal(notice.title, 'Finished · output not verified');
  assert.equal(notice.canContinue, false, 'A limited check is not a failed action to repeat');
  assert.match(notice.message, /Output values.*were not tested/);
});

test('format and page-load checks remain basic; concrete assertions describe their actual scope', () => {
  const decoded = { ...basic, results: [{ ...result('file_exists'), detail: 'Image decoded successfully', evidence: { width: 1024, height: 1024 } }] };
  assert.equal(verificationScope(decoded).basicOnly, true);
  assert.equal(verificationScope({ ...basic, results: [{ ...result('command'), evidence: { kind: 'syntax' } }] }).basicOnly, true);
  for (const check of [result('file_contains'), result('command'), result('browser', { assertion: 'text_equals' })]) {
    const verification = { ...basic, results: [...basic.results, check] };
    assert.equal(verificationScope(verification).basicOnly, false);
    assert.match(verificationScope(verification).detail, /do not establish correctness beyond those checks/);
    assert.equal(runNotice(run(verification)), null);
  }
});

test('missing results and non-successful runs do not acquire a success notice', () => {
  assert.equal(verificationScope(null), null);
  assert.equal(verificationScope({ passed: true, results: [] }), null);
  assert.equal(runNotice(run({ passed: true })), null);
  assert.equal(runNotice({ status: 'completed', receipt: JSON.stringify({ changes: [{ path: 'output.csv' }] }) }).title, 'Finished · output not verified');
  assert.match(runNotice(run({ passed: true, artifacts: basic.artifacts, results: [] })).message, /No acceptance check results/);
  assert.equal(runNotice(run(basic, 'stopped')).title, 'Stopped');
  assert.equal(runNotice(run(basic, 'failed')).title, 'Task failed');
  assert.equal(runNotice(run({ ...basic, passed: false })).title, 'Checks failed');
  assert.equal(verificationScope({ ...basic, results: [{ ...result('file_exists'), passed: false }] }).allPassed, false);
  assert.equal(runNotice(run({ ...basic, artifacts: [] })), null, 'Read-only tasks need no output warning');
});
