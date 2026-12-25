// The pure completion decision: one snapshot of evidence in, one outcome out, and a blocked state always says what to do.
import { listed } from '../lib/harness/wording.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCompletion } from '../lib/harness/completion.ts';

const snapshot = (overrides = {}) => ({
  role: 'owner', artifactDuty: true, verificationRequired: true,
  verification: { fresh: true, passed: true, failures: [], requirements: { requirements: [], complete: true, revisions: [] } },
  inputsUnchangedSinceVerification: false, codingReview: null, pendingReviews: [],
  unresolvedOperation: false, cleanupSettled: true, recordedOnly: false, ...overrides,
});
const failedVerification = (extra = {}) => ({ fresh: false, passed: false, failures: ['c2 No CDN: Forbidden text is present'],
  requirements: { requirements: [{ id: 'r2', text: 'No CDN', kind: 'artifact', state: 'failed', detail: 'c2: Forbidden text is present' }], complete: false, revisions: [] }, ...extra });

test('verified work with current reviews completes', () => {
  assert.deepEqual(evaluateCompletion(snapshot()), { outcome: 'completed', notes: [] });
});

test('work that needs verification and has none fresh asks the harness to verify', () => {
  assert.deepEqual(evaluateCompletion(snapshot({ verification: null })), { outcome: 'verify' });
  assert.deepEqual(evaluateCompletion(snapshot({ verification: { fresh: false, passed: true, failures: [] } })), { outcome: 'verify' });
});

test('a failed verification on unchanged inputs is blocked with concrete actions, not re-run', () => {
  const decision = evaluateCompletion(snapshot({ verification: failedVerification(), inputsUnchangedSinceVerification: true }));
  assert.equal(decision.outcome, 'blocked');
  assert.match(decision.reason, /c2 No CDN: Forbidden text is present/);
  assert.ok(decision.actions.some(action => /revise_checks/.test(action)), 'a wrong check can be replaced');
  assert.ok(decision.actions.length >= 2);
});

test('a failed verification after changes is verified again', () => {
  assert.deepEqual(evaluateCompletion(snapshot({ verification: failedVerification() })), { outcome: 'verify' });
});

test('an unproven requirement points at revise_checks', () => {
  const verification = { fresh: false, passed: false, failures: [], requirements: { complete: false, revisions: [],
    requirements: [{ id: 'r1', text: 'Totals', kind: 'behavior', state: 'unverified', detail: 'needs a check that runs it (browser, command or project test); add one with revise_checks' }] } };
  const decision = evaluateCompletion(snapshot({ verification, inputsUnchangedSinceVerification: true }));
  assert.equal(decision.outcome, 'blocked');
  assert.ok(decision.actions.some(action => /Add a check that can prove/.test(action)));
});

test('a pending requested review blocks the owner with the reviewer named', () => {
  const decision = evaluateCompletion(snapshot({ pendingReviews: [{ reviewer: 'Einstein', reason: 'Einstein ran out of its output budget before answering; ask again with fewer or smaller files.' }] }));
  assert.equal(decision.outcome, 'blocked');
  assert.match(decision.reason, /Einstein/);
  assert.ok(decision.actions.some(action => /Ask Einstein/.test(action)));
});

test('a coding worker hands back instead of being asked to repair', () => {
  const decision = evaluateCompletion(snapshot({ role: 'implementation', verification: failedVerification(), inputsUnchangedSinceVerification: true }));
  assert.equal(decision.outcome, 'stop');
  assert.match(decision.reason, /^Worker handback:/);
});

test('a run whose every write failed is not done: the missing files are named, and a repair is asked for', () => {
  const nothing = { verificationRequired: false, verification: null, outputs: [], neverWritten: ['one.txt', 'two.txt', 'three.txt', 'four.txt'] };
  const decision = evaluateCompletion(snapshot(nothing));
  assert.equal(decision.outcome, 'blocked');
  assert.match(decision.reason, /^No file was written: every write of this run failed, and one\.txt, two\.txt, three\.txt and 1 more do not exist\.$/);
  assert.equal(evaluateCompletion(snapshot({ ...nothing, neverWritten: ['one.txt'] })).reason, 'No file was written: every write of this run failed, and one.txt does not exist.');
  // A command that made the files, and a teammate whose files its coordinator looks after.
  assert.equal(evaluateCompletion(snapshot({ ...nothing, outputs: ['one.txt'] })).outcome, 'completed');
  assert.equal(evaluateCompletion(snapshot({ ...nothing, role: 'consultation' })).outcome, 'completed');
  assert.equal(evaluateCompletion(snapshot({ ...nothing, neverWritten: [] })).outcome, 'completed');
});

test('a closing summary is judged on recorded evidence only', () => {
  assert.equal(evaluateCompletion(snapshot({ recordedOnly: true })).outcome, 'completed');
  assert.equal(evaluateCompletion(snapshot({ recordedOnly: true, verification: null })).outcome, 'stop');
  assert.equal(evaluateCompletion(snapshot({ recordedOnly: true, verification: failedVerification(), inputsUnchangedSinceVerification: true })).outcome, 'stop');
});

test('unknown outcomes, unsettled processes and broken checkers stop with a reason', () => {
  assert.equal(evaluateCompletion(snapshot({ unresolvedOperation: true })).outcome, 'stop');
  assert.equal(evaluateCompletion(snapshot({ cleanupSettled: false })).outcome, 'stop');
  const decision = evaluateCompletion(snapshot({ verification: { fresh: false, passed: false, failures: [], checkerProblem: 'the browser verifier is not installed' } }));
  assert.deepEqual(decision, { outcome: 'stop', reason: 'The checks could not run: the browser verifier is not installed' });
});

test('work without a verification duty (research, advice) completes without checks', () => {
  assert.equal(evaluateCompletion(snapshot({ artifactDuty: false, verification: null })).outcome, 'completed');
  assert.equal(evaluateCompletion(snapshot({ verificationRequired: false, verification: null })).outcome, 'completed');
});

test('checks replaced along the way are reported with a completed result', () => {
  const verification = { fresh: true, passed: true, failures: [], requirements: { requirements: [], complete: true,
    revisions: [{ check: 'c7', replaces: 'c3', reason: 'The sites are a select, not cards.' }] } };
  const decision = evaluateCompletion(snapshot({ verification }));
  assert.equal(decision.outcome, 'completed');
  assert.match(decision.notes[0], /c7 replaced c3/);
});

// Audit 2026-11-11: before any worker had run, the coordinator was told to wait for one.
test('a coding coordinator is told the next step of its phase', () => {
  const told = phase => evaluateCompletion(snapshot({ codingReview: { reason: 'R.', phase } }));
  assert.match(told('worker').actions[0], /dispatch_coding_worker/);
  assert.equal(told('worker').reason, 'R.', 'nothing to review before a worker has run');
  assert.match(told('read').actions[0], /Read the files the worker changed/);
  assert.match(told('read').reason, /^The worker's result has not been reviewed yet: R./);
  assert.match(told('verification').actions[0], /^Run verify_task/);
  assert.match(told('implementation').actions[0], /next coding batch/);
});

test('every blocked decision offers at least one action', () => {
  const cases = [
    snapshot({ verification: failedVerification(), inputsUnchangedSinceVerification: true }),
    ...['worker', 'implementation', 'read', 'verification', 'blocked'].map(phase => snapshot({ codingReview: { reason: 'the state of the coding work', phase } })),
    snapshot({ pendingReviews: [{ reviewer: 'Einstein', reason: 'missing' }] }),
  ];
  for (const item of cases) {
    const decision = evaluateCompletion(item);
    assert.equal(decision.outcome, 'blocked');
    assert.ok(decision.actions.length > 0);
  }
});

// Live run 2026-11-12: the review was asked for and given after each of three repairs, and the third identical
// sentence ended the run as if nothing had happened in between.
test('a blocked state is what is unfinished, not its wording', () => {
  const stale = after => evaluateCompletion(snapshot({ pendingReviews: [{ reviewer: 'Einstein',
    reason: "The files changed after reviewer's last review; ask for a review of the current version.", ...(after ? { after } : {}) }] }));
  assert.equal(stale('review-1').reason, stale('review-2').reason, 'the agent reads the same sentence');
  assert.notEqual(stale('review-1').state, stale('review-2').state, 'stale again after a newer review is a new state');
  assert.equal(stale('review-1').state, stale('review-1').state, 'no new review: the same state');
  // A check that fails the same way is one state, however the files changed in between.
  const failed = () => evaluateCompletion(snapshot({ verification: failedVerification(), inputsUnchangedSinceVerification: true }));
  assert.equal(failed().state, failed().state);
  assert.equal(failed().state, failed().reason);
});

test('the field of a saved status, not its wording, says that a requirement needs a check', () => {
  const decide = requirement => evaluateCompletion(snapshot({ inputsUnchangedSinceVerification: true,
    verification: { fresh: false, passed: false, failures: [], requirements: { complete: false, revisions: [], requirements: [requirement] } } }));
  const requirement = { id: 'r1', text: 'Totals', kind: 'behavior', state: 'unverified' };
  const addsCheck = decision => decision.actions.some(action => /Add a check that can prove/.test(action));
  assert.ok(addsCheck(decide({ ...requirement, detail: 'any wording', needsCheck: true })));
  assert.ok(!addsCheck(decide({ ...requirement, detail: 'no result yet for c1; run verify_task' })));
});

// UI checks 2026-11-12: a check's detail or a claim that is a sentence left the sentence around it with two full stops.
test('a list inside a sentence is joined without the full stop of each item', () => {
  assert.equal(listed(['c1 failed. Do not repeat the action.', 'c2 lacks expected text'], ' | '), 'c1 failed. Do not repeat the action | c2 lacks expected text');
  assert.equal(`for: ${listed(['The launch date is 13 October 2026.'])}.`, 'for: The launch date is 13 October 2026.');
  assert.equal(listed(['one', 'two. ', 'three...']), 'one; two; three');
  assert.equal(listed([]), '');
});

// Owner decision of 2026-11-25: a corrected kind changes how a requirement is proven, so the user sees it with the result.
test('requirement kinds corrected along the way are reported with a completed result, after the replaced checks', () => {
  const reason = 'The total is 100 in every state; how the line is written is in the source.';
  const verification = { fresh: true, passed: true, failures: [], requirements: { complete: true,
    revisions: [{ check: 'c7', replaces: 'c3', reason: 'The sites are a select, not cards.' }],
    requirements: [{ id: 'r2', text: 'Three sites', kind: 'artifact', state: 'covered', detail: '1 check passed' },
      { id: 'r3', text: 'The total is computed', kind: 'artifact', state: 'covered', detail: '2 checks passed', corrected: { from: 'behavior', reason } }] } };
  assert.deepEqual(evaluateCompletion(snapshot({ verification })), { outcome: 'completed', notes: [
    'Checks replaced during the task: c7 replaced c3 (The sites are a select, not cards.).',
    `Requirement kinds corrected during the task: r3 from behavior to artifact (${reason}).`,
  ] });
  verification.requirements.revisions = [];
  assert.deepEqual(evaluateCompletion(snapshot({ verification })).notes, [`Requirement kinds corrected during the task: r3 from behavior to artifact (${reason}).`]);
});
