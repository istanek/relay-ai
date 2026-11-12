import test from 'node:test';
import assert from 'node:assert/strict';
import { RunProgress } from '../lib/agent/runProgress.ts';

const command = 'npm test';
const failures = [{ name: 'discount removal', error: 'Required control is absent' }, { name: 'print receipt', error: 'Receipt is not visible in print media' }];
const check = proof => ({ scope: 'Independent functional check', passed: false, failures, proof });
const output = (value, overrides = {}) => ({ command, exitCode: 1, timedOut: false, cancelled: false,
  stdout: `\n> test\n> node acceptance.cjs\n\n${JSON.stringify(value)}\n`, stderr: '', outputTruncated: false,
  terminationProof: { kind: 'windows-job', empty: true, started: true, primaryPid: 1234 }, ...overrides });
const observe = (tracker, result, args = { command }) => tracker.observe('run_command', args, result, result.exitCode ? 'error' : 'done');

test('recorded checker-shaped outcomes cannot renew progress by generating new proof paths', () => {
  // The live v21 worker reran one unchanged checker three times, with identical
  // failures and artifact bytes; only its timestamped proof directory changed.
  const tracker = new RunProgress();
  const first = output(check('C:\\checks\\run-1793722292997\\proof.json'));
  assert.equal(observe(tracker, first).fresh, true);
  const revision = tracker.revision();
  let last, warnings = 0;
  for (let i = 0; i < 7; i++) {
    const value = output(check(`C:\\checks\\run-${1793722292998 + i}\\proof.json`),
      { ms: i * 10, terminationProof: { ...first.terminationProof, primaryPid: 2000 + i } });
    const exact = structuredClone(value);
    last = observe(tracker, value); warnings += Number(last.warning);
    assert.equal(last.fresh, false);
    tracker.correctionDelivered();
    assert.deepEqual(value, exact, 'The raw report pointer, diagnostics and containment proof remain intact');
  }
  assert.equal(warnings, 1); assert.equal(last.stop, true); assert.equal(tracker.revision(), revision);
});

test('changed check facts, source hashes, command identity and exit status still advance progress', () => {
  const tracker = new RunProgress(), initial = check('/checks/old/proof.json');
  assert.equal(observe(tracker, output(initial)).fresh, true);
  assert.equal(observe(tracker, output({ ...initial, failures: [...failures, { name: 'new regression', error: 'Missing saved setting' }] })).fresh, true);
  assert.equal(observe(tracker, output({ ...initial, failures: [], passed: true })).fresh, true);
  assert.equal(observe(tracker, output({ ...initial, sha256: 'a'.repeat(64) })).fresh, true);
  assert.equal(observe(tracker, output({ ...initial, sha256: 'b'.repeat(64) })).fresh, true);
  assert.equal(observe(tracker, output(initial, { exitCode: 2 })).fresh, true);
  assert.equal(observe(tracker, output(initial), { command: 'npm run another-check' }).fresh, true);
  assert.equal(observe(tracker, output(initial, { stderr: 'A genuinely new runtime exception' })).fresh, true);
});

test('only explicit top-level diagnostic pointers in structured check outcomes are normalized', () => {
  const variants = [
    [proof => ({ proof }), '/checks/one.json', '/checks/two.json'],
    [proof => ({ passed: true, proof }), '/checks/one.json', '/checks/two.json'],
    [proof => ({ passed: 'true', failures: [], proof }), '/checks/one.json', '/checks/two.json'],
    [proof => ({ passed: true, failures: [], proof }), 'Proof by induction', 'Proof by contradiction'],
    [proof => ({ passed: true, failures: [], proof }), 'Claim.v1', 'Claim.v2'],
    [proof => ({ passed: true, failures: [], proof }), 'https://example.com/one', 'https://example.com/two'],
    [proof => ({ passed: false, failures: [{ proof }] }), '/source/one.json', '/source/two.json'],
    [proof => ({ passed: false, failures: [], report: { proof } }), '/checks/one.json', '/checks/two.json'],
    [proof => `Ordinary output: ${proof}`, '/checks/one.json', '/checks/two.json'],
  ];
  for (const [value, first, second] of variants) {
    const tracker = new RunProgress();
    assert.equal(observe(tracker, output(value(first))).fresh, true);
    assert.equal(observe(tracker, output(value(second))).fresh, true, JSON.stringify(value(second)));
  }
});

test('whole JSON and mixed JSON lines retain ordinary diagnostic text while report destinations stay metadata', () => {
  for (const field of ['proof', 'report', 'proofPath', 'reportPath']) {
    for (const layout of [value => JSON.stringify(value, null, 2), value => `Check results:\n${JSON.stringify(value)}\nend\n`]) {
      const tracker = new RunProgress();
      const result = path => output({}, { stdout: layout({ passed: true, results: [{ name: 'smoke', passed: true }], [field]: path }) });
      assert.equal(observe(tracker, result('./reports/old.json')).fresh, true);
      assert.equal(observe(tracker, result('./reports/new.json')).fresh, false);
      assert.equal(observe(tracker, { ...result('./reports/new.json'), stdout: result('./reports/new.json').stdout + '\nNew finding: resource request failed' }).fresh, true);
    }
  }
});

const verification = evidence => ({ passed: false, checksPassed: false,
  acceptanceCoverage: { complete: true, requirements: [{ acceptanceIndex: 0, status: 'covered' }] },
  results: [{ check: { kind: 'command', target: command, description: 'Existing project test: .' },
    passed: false, detail: 'Exit 1', evidence }] });

test('verify_task command evidence shares direct command report-pointer normalization without mutating either result', () => {
  for (const field of ['stdout', 'stderr']) {
    const direct = new RunProgress(), nested = new RunProgress();
    let last;
    for (let i = 0; i < 8; i++) {
      const evidence = output({}, { [field]: JSON.stringify(check(`/checks/run-${i}/proof.json`)) });
      const value = verification(evidence), exact = structuredClone(value);
      const standalone = observe(direct, evidence);
      last = nested.observe('verify_task', {}, value, 'error');
      assert.deepEqual(last, standalone, 'The same command outcome has the same progress semantics inside verification');
      assert.equal(last.fresh, i === 0);
      direct.correctionDelivered(); nested.correctionDelivered();
      assert.deepEqual(value, exact, 'Raw report paths, full evidence, criteria and coverage are retained');
    }
    assert.equal(last.stop, true, 'Report destinations alone cannot renew the correction allowance');
  }
});

test('verification normalization is limited to explicitly typed command-check stdout and stderr', () => {
  const variants = [
    value => ({ ...value, results: [{ ...value.results[0], check: { kind: 'browser', target: 'index.html' } }] }),
    value => ({ ...value, results: [{ ...value.results[0], check: undefined }] }),
    value => ({ ...value, results: [{ ...value.results[0], check: { kind: 'command' }, evidence: [value.results[0].evidence] }] }),
    value => ({ ...value, results: [{ ...value.results[0], evidence: { nested: value.results[0].evidence } }] }),
    value => ({ diagnostics: value }),
  ];
  for (const wrap of variants) {
    const tracker = new RunProgress();
    assert.equal(tracker.observe('verify_task', {}, wrap(verification(output(check('/checks/one.json')))), 'error').fresh, true);
    assert.equal(tracker.observe('verify_task', {}, wrap(verification(output(check('/checks/two.json')))), 'error').fresh, true);
  }
});

test('nested verification retains changed failures, criteria, coverage, source versions and literal browser observations', () => {
  const initial = verification(output(check('/checks/one.json')));
  initial.results.push({ check: { kind: 'browser', target: 'index.html', assertion: 'text_contains', expected: '$72.00' }, passed: true,
    evidence: { path: 'index.html', sha256: 'a'.repeat(64), assertion: { elements: [{ text: '20:04:50 - $72.00' }] } } });
  const changes = [
    value => { value.results[0].evidence.stdout = JSON.stringify({ ...check('/checks/two.json'), failures: [...failures, { name: 'new failure', error: 'Lost selection' }] }); },
    value => { value.results[0].evidence.exitCode = 2; },
    value => { value.results[0].evidence.stderr = 'A new runtime error'; },
    value => { value.results[0].passed = true; value.passed = true; value.checksPassed = true; },
    value => { value.results[0].check.target = 'npm run other-test'; },
    value => { value.results[0].check.expected = 'All fixed'; },
    value => { value.acceptanceCoverage.complete = false; value.acceptanceCoverage.requirements[0].status = 'missing'; },
    value => { value.results[1].evidence.sha256 = 'b'.repeat(64); },
    value => { value.results[1].evidence.assertion.elements[0].text = '20:06:48 - $72.00'; },
    value => { value.results[1].evidence.assertion.elements[0].sampledAt = 123; },
    value => { value.results[0].evidence.stdout = JSON.stringify({ ...check('/checks/two.json'), failures: [{ proof: '/source/changed.json' }] }); },
  ];
  for (const change of changes) {
    const tracker = new RunProgress(), next = structuredClone(initial);
    assert.equal(tracker.observe('verify_task', {}, initial, 'error').fresh, true);
    change(next); const exact = structuredClone(next);
    assert.equal(tracker.observe('verify_task', {}, next, 'error').fresh, true);
    assert.deepEqual(next, exact);
  }
});

// Audit 2026-11-11, measured: refusals whose text changes, and a failing suite whose only difference is its printed
// duration, each counted as new evidence, so neither loop was ever seen as a stall.
test('a refused check is not an outcome, and a duration is not a difference', () => {
  const tracker = new RunProgress();
  const refusal = lines => ({ error: `Coding review incomplete: The main bot must read the current resulting files after the worker with read_file: index.html (missing lines ${lines}).` });
  for (const lines of ['1-400', '120-400', '300-400']) {
    assert.equal(tracker.observe('verify_task', {}, refusal(lines), 'error').fresh, false, 'a refusal ran no check');
  }
  const failing = time => output({ note: 'plain output' }, { stdout: `FAIL sort.test.js\n  2 failed, 5 passed\nTime: ${time} s\nduration_ms ${time}`, exitCode: 1 });
  assert.equal(observe(tracker, failing('2.134')).fresh, true, 'the first failing run is an outcome');
  assert.equal(observe(tracker, failing('2.187')).fresh, false, 'the same failure with another duration is the same outcome');
  const other = output({ note: 'plain output' }, { stdout: 'FAIL sort.test.js\n  1 failed, 6 passed\nTime: 2.1 s', exitCode: 1 });
  assert.equal(observe(tracker, other).fresh, true, 'a different result is new');
});

test('a call the user cut short is neither new evidence nor a repeat without any', async () => {
  const { observeProgress } = await import('../lib/agent/runLoopDispatch.ts');
  const observed = [];
  const ctx = { conversationId: 'none', emit: () => {}, progress: { observe: (...call) => { observed.push(call); return { fresh: false, stalled: 1 }; } } };
  observeProgress(ctx, 'read_file', { path: 'a.txt' }, { error: 'Interrupted by the user', cancelled: true }, 'stopped', 'call-1');
  assert.deepEqual(observed, []);
  observeProgress(ctx, 'read_file', { path: 'a.txt' }, { error: 'missing' }, 'error', 'call-2');
  assert.equal(observed.length, 1);
});
