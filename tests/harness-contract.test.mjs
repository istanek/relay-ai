// The pure contract module: requirements fixed after work starts, checks as a visible ledger, status by check id.
// These cases come from real failures: the ABYSS incident and the 2026-11-09 baseline (docs/reports/BASELINE-2026-11-09.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ContractError, contractDigest, contractForModel, contractStatus, correctedKinds, defineContract, readContract, readContractStatus, reviseChecks,
  statusForModel } from '../lib/harness/contract.ts';
import { checkProblems, checkProves } from '../lib/harness/checks.ts';

const owner = { runId: 'run-1', policy: { allowCommands: true }, frozen: false };
const frozen = { ...owner, frozen: true };
const page = 'abyss-demo/index.html';

const define = (input, previous = null, ctx = owner) => defineContract(input, previous, ctx);
const base = () => define({
  objective: 'Build the ABYSS page',
  requirements: [
    { requirement: 'Three dive sites are offered', kind: 'artifact', checks: [
      { kind: 'browser', target: page, assertion: 'count', selector: '.site-card', expected: '3' },
    ] },
    { requirement: 'No runtime CDN dependencies', kind: 'artifact', checks: [
      { kind: 'file_not_contains', target: page, expected: 'cdn.' },
    ] },
  ],
}).contract;

test('requirements and checks get stable ids; descriptions are filled in', () => {
  const contract = base();
  assert.deepEqual(contract.requirements.map(r => r.id), ['r1', 'r2']);
  assert.deepEqual(contract.checks.map(c => [c.id, c.requirement, c.state]), [['c1', 'r1', 'active'], ['c2', 'r2', 'active']]);
  assert.match(contract.checks[0].description, /count \.site-card "3"/);
});

test('a negative requirement is written as a negative check, never inverted (baseline launch #1)', () => {
  const contract = define({ objective: 'Announcement', requirements: [
    { requirement: 'The phrase lab-grade must not appear', kind: 'artifact', checks: [{ kind: 'file_not_contains', target: 'announcement.md', expected: 'lab-grade' }] },
  ] }).contract;
  assert.equal(contract.checks[0].kind, 'file_not_contains');
});

test('"tests must not change" is expressible without command checks (baseline invoice #2)', () => {
  const ctx = { ...owner, policy: { allowCommands: false }, digest: target => `sha-of-${target}` };
  const { contract, rejected } = define({ objective: 'Fix invoice', requirements: [
    { requirement: 'invoice/test/ is not modified', kind: 'artifact', checks: [{ kind: 'file_unchanged', target: 'invoice/test' }] },
  ] }, null, ctx);
  assert.deepEqual(rejected, []);
  assert.equal(contract.checks[0].baseline, 'sha-of-invoice/test');
});

test('invalid checks are reported field by field while the valid ones are saved', () => {
  const { contract, rejected } = define({ objective: 'Page', requirements: [
    { requirement: 'Has a title', kind: 'artifact', checks: [
      { kind: 'browser', target: page, assertion: 'visible', selector: 'text=Begin descent' },
      { kind: 'browser', target: page, assertion: 'visible', selector: 'h1' },
    ] },
  ] });
  assert.equal(contract.checks.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].at, 'requirements[0].checks[0]');
  assert.match(rejected[0].problems.join(' '), /Playwright syntax; use plain CSS/);
});

test('after work starts the requirements are fixed; the same call only adds new checks', () => {
  const contract = base();
  assert.throws(() => define({ objective: 'Build the ABYSS page', requirements: [{ requirement: 'Something else', kind: 'artifact' }] }, contract, frozen),
    error => error instanceof ContractError && /revise_checks/.test(error.message));
  const again = define({
    objective: 'Build the ABYSS page',
    requirements: [
      { requirement: 'Three dive sites are offered', kind: 'artifact', checks: [
        { kind: 'browser', target: page, assertion: 'count', selector: '.site-card', expected: '3' },
        { kind: 'browser', target: page, assertion: 'no_console_errors' },
      ] },
      { requirement: 'No runtime CDN dependencies', kind: 'artifact' },
    ],
  }, contract, frozen);
  assert.deepEqual(again.contract.checks.map(c => c.id), ['c1', 'c2', 'c3']);
  assert.equal(again.contract.checks[2].assertion, 'no_console_errors');
});

test('a wrong check can be replaced with a reason; the old one stays visible as superseded (ABYSS #3 deadlock)', () => {
  const contract = base();
  const { contract: next, rejected } = reviseChecks({ checks: [
    { check: 'c1', reason: 'The page offers the sites in a <select>, not as cards.', kind: 'browser', target: page, assertion: 'count', selector: '#site-select option', expected: '3' },
  ] }, contract, frozen);
  assert.deepEqual(rejected, []);
  assert.deepEqual(next.checks.map(c => [c.id, c.state]), [['c1', 'superseded'], ['c2', 'active'], ['c3', 'active']]);
  assert.equal(next.checks[0].supersededBy, 'c3');
  assert.equal(next.checks[2].replaces, 'c1');
  const status = contractStatus(next, { checks: { c2: { passed: true, detail: 'ok' }, c3: { passed: true, detail: 'ok' } } });
  assert.equal(status.complete, true, 'the superseded check no longer blocks the requirement');
  assert.deepEqual(status.revisions, [{ check: 'c3', replaces: 'c1', reason: 'The page offers the sites in a <select>, not as cards.' }]);
});

test('a replacement needs a reason and must differ from the check it replaces', () => {
  const contract = base();
  const spec = { kind: 'browser', target: page, assertion: 'count', selector: '.site-card', expected: '3' };
  assert.match(reviseChecks({ checks: [{ check: 'c1', reason: '', ...spec, expected: '4' }] }, contract, frozen).rejected[0].problems[0], /reason/);
  assert.match(reviseChecks({ checks: [{ check: 'c1', reason: 'same thing again', ...spec }] }, contract, frozen).rejected[0].problems[0], /identical/);
  assert.match(reviseChecks({ checks: [{ check: 'c9', reason: 'does not exist at all', ...spec }] }, contract, frozen).rejected[0].problems[0], /active checks: c1, c2/);
});

test('one list of checks: an item names the requirement it adds to, or the check it replaces, which keeps its requirement', () => {
  // Owner's decision of 2026-11-14: revise_checks takes one list instead of add and replace, so the coordinator's tool
  // schemas carry the check's fields once fewer (about 400 tokens in every request).
  const contract = base(), spec = { kind: 'file_exists', target: 'out/report.txt' };
  const neither = reviseChecks({ checks: [spec] }, contract, frozen);
  assert.deepEqual(neither.rejected, [{ at: 'checks[0]', problems: ['name the requirement this check proves (requirement), or the check it replaces (check, with reason)'] }]);
  assert.equal(neither.changed, false);
  const fix = { check: 'c1', reason: 'The page offers the sites in a <select>, not as cards.', kind: 'browser', target: page, assertion: 'count', selector: '#site-select option', expected: '3' };
  assert.deepEqual(reviseChecks({ checks: [{ ...fix, requirement: 'r1' }] }, contract, frozen).rejected, [], 'naming its own requirement as well is fine');
  assert.deepEqual(reviseChecks({ checks: [{ ...fix, requirement: 'r2' }] }, contract, frozen).rejected,
    [{ at: 'checks[0]', problems: ['c1 proves r1, and its replacement stays there; to add a check to r2, leave out check and reason'] }]);
  // Each item stands alone: a refused one leaves the others saved, and the paths name the item.
  const mixed = reviseChecks({ checks: [{ requirement: 'r7', ...spec }, { requirement: 'r1', ...spec }] }, contract, frozen);
  assert.deepEqual(mixed.rejected.map(item => item.at), ['checks[0]']);
  assert.equal(mixed.contract.checks.at(-1).target, 'out/report.txt');
});

test('a check replaced earlier answers with the check in force and both ways on: correct that one, or add to its requirement', () => {
  // Live run of 2026-11-19: one wrong check was corrected into two, both sent as its replacement. The second, the one
  // that read the other slider, was told only "replace that one instead", which would have removed the first.
  const first = { check: 'c1', reason: 'The page offers the sites in a <select>, not as cards.', kind: 'browser', target: page, assertion: 'count', selector: '#site-select option', expected: '3' };
  const second = { kind: 'browser', target: page, assertion: 'visible', selector: '#site-select' };
  const both = reviseChecks({ checks: [first, { check: 'c1', ...second }] }, base(), frozen);
  assert.deepEqual(both.rejected, [{ at: 'checks[1]', problems: [
    'c1 was already replaced by c3: to correct that check, replace c3; to add another check to r1, name the requirement (requirement) and leave out check and reason'] }]);
  assert.deepEqual(both.contract.checks.map(c => [c.id, c.state]), [['c1', 'superseded'], ['c2', 'active'], ['c3', 'active']], 'the first replacement is saved');
  // Sent again the way the answer names, it stands beside the first.
  const again = reviseChecks({ checks: [{ requirement: 'r1', ...second }] }, both.contract, frozen);
  assert.deepEqual(again.rejected, []);
  assert.deepEqual(again.contract.checks.filter(c => c.state === 'active' && c.requirement === 'r1').map(c => c.id), ['c3', 'c4']);
  // A replacement replaced in turn: the answer names the check in force, not the one in between.
  const twice = reviseChecks({ checks: [{ ...first, check: 'c3', reason: 'The select has a placeholder option as well.', expected: '4' }] }, both.contract, frozen).contract;
  assert.match(reviseChecks({ checks: [first] }, twice, frozen).rejected[0].problems[0], /^c1 was already replaced by c4: to correct that check, replace c4; /);
});

test('adding a check that already exists is a no-op, so retries do not look like progress', () => {
  const contract = base();
  const result = reviseChecks({ checks: [{ requirement: 'r2', kind: 'file_not_contains', target: page, expected: 'cdn.' }] }, contract, frozen);
  assert.equal(result.changed, false);
  assert.equal(result.contract.checks.length, 2);
});

test('requirements may be referenced by id or exact text', () => {
  const contract = base();
  const byText = reviseChecks({ checks: [{ requirement: 'No runtime CDN dependencies', kind: 'browser', target: page, assertion: 'no_external_requests' }] }, contract, frozen);
  assert.equal(byText.contract.checks.at(-1).requirement, 'r2');
  assert.match(reviseChecks({ checks: [{ requirement: 'r7', kind: 'file_exists', target: page }] }, contract, frozen).rejected[0].problems[0], /use one of r1, r2/);
});

test('status: behavior needs a check that runs the thing; results are matched by check id', () => {
  const contract = define({ objective: 'Fix invoice', requirements: [
    { requirement: 'Totals are correct', kind: 'behavior', checks: [{ kind: 'file_exists', target: 'invoice/src/invoice.js' }] },
  ] }).contract;
  let status = contractStatus(contract, { checks: { c1: { passed: true, detail: 'exists' } } });
  assert.equal(status.requirements[0].state, 'unverified');
  // Reload alone no longer uses the page (live run of 2026-11-19); the steps are named from the verifier's list.
  assert.match(status.requirements[0].detail, /a browser check with a click, fill, select, focus or press step, a command or a project test/);
  const linked = reviseChecks({ projectChecks: [{ requirement: 'r1', names: ['Existing project test: invoice'] }] }, contract,
    { ...frozen, knownProjectChecks: ['Existing project test: invoice'] }).contract;
  status = contractStatus(linked, { checks: { c1: { passed: true, detail: 'exists' } }, projectChecks: { 'Existing project test: invoice': { passed: false, detail: '3 of 7 failed' } } });
  assert.equal(status.requirements[0].state, 'failed');
  assert.match(status.requirements[0].detail, /3 of 7 failed/);
});

test('unknown project check names are rejected with the available ones', () => {
  const ctx = { ...owner, knownProjectChecks: ['Existing project test: .'] };
  const { rejected } = define({ objective: 'x', requirements: [{ requirement: 'Tests pass', kind: 'behavior', projectChecks: ['npm test'] }] }, null, ctx);
  assert.match(rejected[0].problems[0], /available: Existing project test: \./);
});

test('reviews name existing workspace files; patterns and absolute paths are refused with a reason', () => {
  const { contract, rejected } = define({ objective: 'x', requirements: [{ requirement: 'Copy', kind: 'artifact', checks: [{ kind: 'file_exists', target: 'a.md' }] }],
    reviews: [{ reviewer: 'einstein', paths: ['a.md'] }, { reviewer: 'hemmingway', paths: ['*.md'] }, { reviewer: 'x', paths: ['C:/secret.txt'] }] });
  assert.deepEqual(contract.reviews, [{ reviewer: 'einstein', paths: ['a.md'] }]);
  assert.equal(rejected.length, 2);
});

test('the role policy decides whether command checks are allowed', () => {
  const spec = { kind: 'command', target: 'npm test' };
  assert.deepEqual(checkProblems(spec, { allowCommands: true }), []);
  assert.match(checkProblems(spec, { allowCommands: false })[0], /not available in this role/);
  assert.equal(checkProves('behavior', spec), true);
  assert.equal(checkProves('behavior', { kind: 'file_contains', target: 'a', expected: 'b' }), false);
});

test('browser vocabulary: waits, select, absent and page-level assertions validate; hidden is not absent', () => {
  const ok = spec => checkProblems({ kind: 'browser', target: page, ...spec }, owner.policy);
  assert.deepEqual(ok({ assertion: 'visible', selector: '.discovery-card', steps: [{ action: 'select', selector: '#site', value: 'Midnight Trench' }, { action: 'click', selector: '#begin' }, { action: 'wait_for', selector: '.discovery', ms: 8000 }] }), []);
  assert.deepEqual(ok({ assertion: 'absent', selector: 'script[src^="http"]' }), []);
  assert.deepEqual(ok({ assertion: 'no_console_errors' }), []);
  assert.match(ok({ assertion: 'visible', selector: 'button:has-text("Go")' }).join(' '), /non-CSS pseudo-class/);
  assert.match(ok({ assertion: 'visible', selector: 'h1', steps: [{ action: 'wait', ms: 60000 }] }).join(' '), /ms must be an integer from 1 to 10000/);
  assert.match(ok({ assertion: 'count', selector: 'li' }).join(' '), /exact number of matches/);
});

// Live ABYSS run, 2026-11-10: ten "the page says X" checks were refused for a missing selector, costing a round.
test('page text and overflow checks without a selector read the whole page, and are saved that way', () => {
  const { contract, rejected } = define({ objective: 'Page', requirements: [
    { requirement: 'A fictional disclaimer is shown', kind: 'behavior', checks: [{ kind: 'browser', target: page, assertion: 'text_contains', expected: 'fictional' }] },
    { requirement: 'Fits a phone', kind: 'behavior', checks: [{ kind: 'browser', target: page, assertion: 'no_horizontal_overflow' }] },
    { requirement: 'Cards appear', kind: 'behavior', checks: [{ kind: 'browser', target: page, assertion: 'visible' }] },
  ] });
  assert.deepEqual(contract.checks.map(check => check.selector), ['body', 'body']);
  assert.match(contract.checks[0].description, /text_contains body "fictional"/);
  assert.equal(rejected.length, 1, 'an element assertion still needs to say which element');
  assert.match(rejected[0].problems.join(' '), /CSS selector is required/);
});

// Live ABYSS run, 2026-11-10: a corrected check was added beside the old one; the old stayed active and failed a later round.
test('an added check that asserts the same as an active one after other steps is saved and reported as an overlap', () => {
  const contract = base();
  const result = reviseChecks({ checks: [{ requirement: 'r1', kind: 'browser', target: page, assertion: 'count', selector: '.site-card', expected: '3',
    steps: [{ action: 'wait', ms: 2000 }] }] }, contract, frozen);
  assert.equal(result.changed, true);
  assert.deepEqual(result.overlaps, [{ added: 'c3', existing: 'c1' }]);
  const other = reviseChecks({ checks: [{ requirement: 'r1', kind: 'browser', target: page, assertion: 'count', selector: '.site-card', expected: '4' }] }, contract, frozen);
  assert.equal(other.overlaps, undefined, 'a different expectation is a different check');
});

// Live ABYSS run, 2026-11-11: the corrected checks were added, then the wrong ones were replaced by the same text.
// Six scenarios ran twice on every verification after that.
test('replacing a check with one that is already there makes the existing check the replacement, not a second copy', () => {
  const corrected = { kind: 'browser', target: page, assertion: 'count', selector: '.site-card', expected: '3', steps: [{ action: 'click', selector: '#sites' }] };
  const added = reviseChecks({ checks: [{ requirement: 'r1', ...corrected }] }, base(), frozen).contract;
  assert.deepEqual(added.checks.map(c => [c.id, c.state]), [['c1', 'active'], ['c2', 'active'], ['c3', 'active']]);
  const result = reviseChecks({ checks: [{ check: 'c1', reason: 'The cards only exist after the site list is opened.', ...corrected }] }, added, frozen);
  assert.equal(result.changed, true); assert.deepEqual(result.rejected, []);
  assert.deepEqual(result.contract.checks.map(c => [c.id, c.state]), [['c1', 'superseded'], ['c2', 'active'], ['c3', 'active']], 'no c4');
  const [old, , kept] = result.contract.checks;
  assert.equal(old.supersededBy, 'c3'); assert.equal(kept.replaces, 'c1'); assert.equal(kept.revisedAfterFreeze, true);
  assert.match(kept.reason, /only exist after the site list is opened/);
  assert.deepEqual(contractStatus(result.contract, null).revisions, [{ check: 'c3', replaces: 'c1', reason: 'The cards only exist after the site list is opened.' }], 'the replacement is still shown with the result');
  // In one call, in either order: the added check becomes the replacement, or the replacement makes the add a no-op.
  const fix = { check: 'c1', reason: 'The cards only exist after the site list is opened.', ...corrected };
  for (const checks of [[{ requirement: 'r1', ...corrected }, fix], [fix, { requirement: 'r1', ...corrected }]]) {
    const together = reviseChecks({ checks }, base(), frozen);
    assert.deepEqual(together.contract.checks.map(c => [c.id, c.state, c.replaces]), [['c1', 'superseded', undefined], ['c2', 'active', undefined], ['c3', 'active', 'c1']]);
  }
  // A check that already replaces another keeps that link: a second wrong check replaced by the same text gets its own.
  const two = define({ objective: 'Cards', requirements: [{ requirement: 'Three dive sites are offered', kind: 'artifact', checks: [
    { kind: 'browser', target: page, assertion: 'count', selector: '.site-card', expected: '3' }, { kind: 'browser', target: page, assertion: 'count', selector: '.card', expected: '3' }] }] }).contract;
  const first = reviseChecks({ checks: [{ check: 'c1', reason: 'The cards only exist after the site list is opened.', ...corrected }] }, two, frozen).contract;
  const second = reviseChecks({ checks: [{ check: 'c2', reason: 'The class is site-card, and the list must be open.', ...corrected }] }, first, frozen).contract;
  assert.deepEqual(second.checks.map(c => [c.id, c.state, c.replaces]), [['c1', 'superseded', undefined], ['c2', 'superseded', undefined], ['c3', 'active', 'c1'], ['c4', 'active', 'c2']]);
});

// Live ABYSS run, 2026-11-10: "pause works" was proven by the button being visible and "survives a reload" by a heading.
test('a behavior is proven by a check that uses the page, not by what the page shows when it opens', () => {
  const browser = spec => ({ kind: 'browser', target: page, ...spec });
  const proves = spec => checkProves('behavior', browser(spec));
  assert.equal(proves({ assertion: 'visible', selector: "button[data-action='pause']" }), false, 'a visible button is not a working one');
  assert.equal(proves({ assertion: 'text_contains', expected: 'Journal', steps: [{ action: 'viewport', width: 1280, height: 800 }, { action: 'wait', ms: 800 }] }), false,
    'setting the scene is not using the page');
  assert.equal(proves({ assertion: 'text_contains', expected: 'Paused', steps: [{ action: 'click', selector: '#pause' }] }), true);
  assert.equal(proves({ assertion: 'count', selector: '.journal li', expected: '1', steps: [{ action: 'click', selector: '.discoverable' }, { action: 'reload' }] }), true);
  // Live run of 2026-11-19: "Total: 100", written in the HTML, covered "raising one slider lowers the others".
  assert.equal(proves({ assertion: 'text_contains', selector: 'body', expected: '100', steps: [{ action: 'reload' }] }), false,
    'loading the page again shows what it shows when it opens');
  assert.equal(proves({ assertion: 'no_console_errors' }), true, 'the page running without errors is behavior');
  assert.equal(proves({ assertion: 'no_horizontal_overflow', steps: [{ action: 'viewport', width: 390, height: 844 }] }), true, 'layout at a set width');
  assert.equal(proves({ assertion: 'no_horizontal_overflow' }), false, 'at the default width it says nothing about a narrow screen');
  assert.equal(proves({ assertion: 'webgl_rendered', selector: 'canvas', animated: true }), true);
  assert.equal(checkProves('artifact', browser({ assertion: 'text_contains', expected: 'fictional' })), true, 'what the page shows still proves an artifact');
  const contract = define({ objective: 'Page', requirements: [{ requirement: 'Pause works', kind: 'behavior', checks: [
    { kind: 'browser', target: page, assertion: 'visible', selector: "button[data-action='pause']" }] }] }).contract;
  const status = contractStatus(contract, { checks: { c1: { passed: true, detail: 'visible' } } });
  assert.equal(status.requirements[0].state, 'unverified');
  assert.match(status.requirements[0].detail, /needs a check that uses it/);
});

test('a review the user asked for is recorded before its files exist', () => {
  const { contract, rejected } = define({ objective: 'x', requirements: [{ requirement: 'Page', kind: 'artifact', checks: [{ kind: 'file_exists', target: page }] }],
    reviews: [{ reviewer: 'reviewer', paths: [page] }] });
  assert.deepEqual(rejected, []);
  assert.deepEqual(contract.reviews, [{ reviewer: 'reviewer', paths: [page] }]);
});

test('contracts saved before version 2 are read without migration', () => {
  const legacy = { objective: 'Old task', scope: [], constraints: [], decisions: [], risks: [], proposedBy: 'agent', runId: 'old',
    acceptance: ['Page exists', 'Menu works'],
    checks: [{ kind: 'file_exists', target: 'index.html', description: 'page' }, { kind: 'browser', target: 'index.html', description: 'menu', assertion: 'visible', selector: 'nav', steps: [{ action: 'click', selector: '#menu' }] }],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }, { acceptanceIndex: 1, kind: 'behavior', checkIndexes: [1] }],
    finalReviews: [{ botId: 'einstein', paths: ['index.html'] }] };
  const contract = readContract(legacy);
  assert.equal(contract.version, 2);
  assert.deepEqual(contract.requirements.map(r => [r.id, r.kind]), [['r1', 'artifact'], ['r2', 'behavior']]);
  assert.deepEqual(contract.checks.map(c => [c.id, c.requirement]), [['c1', 'r1'], ['c2', 'r2']]);
  assert.deepEqual(contract.reviews, [{ reviewer: 'einstein', paths: ['index.html'] }]);
  assert.equal(readContract(contract), contract);
});

// Audit 2026-11-11, all three confirmed by running.
test('reading a stored contract never throws: a check today\'s vocabulary refuses is kept as written', () => {
  const legacy = readContract({ objective: 'Old page', acceptance: ['Start works'], runId: 'old',
    checks: [{ kind: 'browser', target: 'index.html', assertion: 'visible', selector: 'h1', steps: [{ action: 'click', selector: 'text=Start' }] }, null],
    finalReviews: [{ botId: 'reviewer' }, null] });
  assert.equal(legacy.checks.length, 1);
  assert.deepEqual(legacy.checks[0].steps, [{ action: 'click', selector: 'text=Start' }], 'kept, to fail at verification and be replaced');
  assert.equal(legacy.checks[0].state, 'active');
  assert.deepEqual(legacy.reviews, [{ reviewer: 'reviewer', paths: [] }]);
  const bare = readContract({ version: 2, objective: 'x', requirements: [{ id: 'r1', text: 'x', kind: 'artifact' }], proposedBy: 'agent', runId: 'r' });
  assert.deepEqual([bare.checks, bare.reviews], [[], []]);
});

test('a project check proves behavior by being a test, not by a folder called test', () => {
  const contract = define({ objective: 'x', requirements: [{ requirement: 'Totals are right', kind: 'behavior', projectChecks: ['Existing project build: test'] }] }).contract;
  const status = contractStatus(contract, { checks: {}, projectChecks: { 'Existing project build: test': { passed: true, detail: 'built' } } });
  assert.equal(status.requirements[0].state, 'unverified');
  const tested = define({ objective: 'x', requirements: [{ requirement: 'Totals are right', kind: 'behavior', projectChecks: ['Existing project test: packages/app'] }] }).contract;
  assert.equal(contractStatus(tested, { checks: {}, projectChecks: { 'Existing project test: packages/app': { passed: true, detail: 'ok' } } }).requirements[0].state, 'covered');
});

test('the check limit counts checks in force, so a full contract can still be corrected', () => {
  const checks = Array.from({ length: 200 }, (_, index) => ({ kind: 'file_exists', target: `out/file-${index}.txt` }));
  const requirements = Array.from({ length: 10 }, (_, index) => ({ requirement: `Part ${index}`, kind: 'artifact', checks: checks.slice(index * 20, index * 20 + 20) }));
  const full = define({ objective: 'Many files', requirements }).contract;
  assert.equal(full.checks.length, 200);
  const replaced = reviseChecks({ checks: [{ check: 'c1', reason: 'The file is named differently.', kind: 'file_exists', target: 'out/renamed.txt' }] }, full, frozen);
  assert.equal(replaced.contract.checks.length, 201);
  assert.equal(replaced.contract.checks.filter(check => check.state === 'active').length, 200);
  assert.throws(() => reviseChecks({ checks: [{ requirement: 'r1', kind: 'file_exists', target: 'out/one-more.txt' }] }, full, frozen), /At most 200 active checks/);
});

test('"unchanged" is measured from the first baseline: replacing the check under another spelling of the path does not record the edited file', () => {
  let content = 'original';
  const ctx = { ...owner, digest: () => `sha-of-${content}` };
  const contract = define({ objective: 'Fix invoice', requirements: [
    { requirement: 'invoice/test/ is not modified', kind: 'artifact', checks: [{ kind: 'file_unchanged', target: 'invoice/test' }] },
  ] }, null, ctx).contract;
  content = 'edited';
  const replaced = reviseChecks({ checks: [{ check: 'c1', reason: 'Name the folder with a slash.', kind: 'file_unchanged', target: './invoice/Test/' }] },
    contract, { ...ctx, frozen: true }).contract;
  assert.deepEqual(replaced.checks.map(check => [check.id, check.state, check.baseline]), [['c1', 'superseded', 'sha-of-original'], ['c2', 'active', 'sha-of-original']]);
  const other = reviseChecks({ checks: [{ requirement: 'r1', kind: 'file_unchanged', target: 'invoice/fixtures' }] }, contract, { ...ctx, frozen: true }).contract;
  assert.equal(other.checks.at(-1).baseline, 'sha-of-edited', 'another path gets its own baseline');
});

test('a linked project check that did not run is named as gone, not as waiting for verify_task', () => {
  const name = 'Existing project test: invoice';
  const contract = define({ objective: 'Fix invoice', requirements: [
    { requirement: 'Totals are correct', kind: 'behavior', checks: [{ kind: 'command', target: 'node check.js' }], projectChecks: [name] },
  ] }, null, { ...owner, knownProjectChecks: [name] }).contract;
  assert.match(contractStatus(contract, null).requirements[0].detail, /not verified yet; run verify_task/);
  const ran = contractStatus(contract, { checks: { c1: { passed: true, detail: 'Exit 0' } }, projectChecks: {} }).requirements[0];
  assert.equal(ran.state, 'unverified');
  assert.match(ran.detail, /^Existing project test: invoice did not run in the last verification: .*Link a project check that runs, or add a command check, with revise_checks$/);
  const partial = contractStatus(contract, { checks: {}, projectChecks: { [name]: { passed: true, detail: 'ok' } } }).requirements[0];
  assert.match(partial.detail, /^no result yet for c1; run verify_task$/);
});

test('a target the verifier cannot open is refused when the check is written: a URL, or a path outside the workspace', () => {
  const policy = { allowCommands: true, insideWorkspace: target => !target.startsWith('..') };
  assert.match(checkProblems({ kind: 'browser', target: 'http://localhost:3000/index.html', assertion: 'visible', selector: 'h1' }, policy).join(' '), /reads a file in the workspace; http:\/\/localhost:3000\/index\.html is a URL/);
  assert.match(checkProblems({ kind: 'file_exists', target: 'https://example.com/a.txt' }, policy).join(' '), /is a URL/);
  assert.match(checkProblems({ kind: 'file_contains', target: '../secrets.txt', expected: 'x' }, policy).join(' '), /^\.\.\/secrets\.txt is outside the workspace; a check reads files inside it$/);
  assert.deepEqual(checkProblems({ kind: 'file_exists', target: 'out/a.txt' }, policy), []);
  assert.deepEqual(checkProblems({ kind: 'source_url', target: 'https://example.com/a' }, policy), []);
  assert.deepEqual(checkProblems({ kind: 'command', target: 'curl http://localhost:3000/' }, policy), []);
});

test('browser checks that could never mean anything are refused: empty text to look for, waits longer than the page gets', () => {
  const step = { action: 'wait', ms: 10000 };
  const problems = spec => checkProblems({ kind: 'browser', target: page, ...spec }, owner.policy).join(' ');
  assert.match(problems({ assertion: 'text_contains', expected: ' ' }), /needs the text to look for in "expected"; it is empty/);
  assert.match(problems({ assertion: 'text_not_contains', selector: 'main', expected: '' }), /needs the text to look for/);
  assert.equal(problems({ assertion: 'text_equals', selector: '#status', expected: '' }), '', 'an element may be required to be empty');
  assert.equal(problems({ assertion: 'text_contains', selector: '', expected: 'Depth' }), '', 'an empty selector means the whole page, like a missing one');
  assert.equal(problems({ assertion: 'visible', selector: 'h1', steps: Array.from({ length: 7 }, () => step) }), '');
  assert.match(problems({ assertion: 'visible', selector: 'h1', steps: Array.from({ length: 8 }, () => step) }), /The steps wait up to 80 s in total; one page check has 75 s of waiting\. Shorten the waits or split the check\./);
});

test('one check outside the workspace is rejected by itself; the rest of the call is saved', () => {
  const ctx = { ...owner, policy: { allowCommands: true, insideWorkspace: target => !target.startsWith('..') },
    digest: target => { if (target.startsWith('..')) throw new Error('outside the workspace'); return `sha-of-${target}`; } };
  const { contract, rejected } = define({ objective: 'Fix invoice', requirements: [
    { requirement: 'Tests are not modified', kind: 'artifact', checks: [{ kind: 'file_unchanged', target: '../shared/test' }, { kind: 'file_unchanged', target: 'invoice/test' }] },
  ] }, null, ctx);
  assert.deepEqual(contract.checks.map(check => [check.target, check.baseline]), [['invoice/test', 'sha-of-invoice/test']]);
  assert.equal(rejected.length, 1);
  assert.match(rejected[0].problems.join(' '), /\.\.\/shared\/test is outside the workspace/);
});

test('a requirement no check can prove says so in a field; a status saved without the field is read the same way', () => {
  const contract = define({ objective: 'Page', requirements: [
    { requirement: 'Pause works', kind: 'behavior', checks: [{ kind: 'file_exists', target: page }] },
    { requirement: 'The page exists', kind: 'artifact', checks: [{ kind: 'file_exists', target: page }] },
  ] }).contract;
  const status = contractStatus(contract, null);
  const flags = value => value.requirements.map(item => [item.id, item.needsCheck]);
  assert.deepEqual(flags(status), [['r1', true], ['r2', undefined]]);
  // What a verification saves today, and what one saved before the field existed: the sentence alone.
  const { needsCheck: _field, ...sentenceOnly } = status.requirements[0];
  for (const saved of [status, { ...status, requirements: [sentenceOnly, status.requirements[1]] }])
    assert.deepEqual(flags(readContractStatus(JSON.parse(JSON.stringify(saved)))), [['r1', true], ['r2', undefined]]);
  assert.deepEqual(statusForModel(status).requirements, [sentenceOnly, status.requirements[1]], 'a model reads the sentence, not the field');
});

// Live run of 2026-11-25: told "a command or a project test", a coding coordinator wrote a command check, which its
// contract does not take, and lost a round to the refusal. The tools' descriptions already left the command out for
// that role (audit 2026-11-11, A12); the sentence of a requirement did not.
test('what a requirement still needs is said in the checks its contract takes', () => {
  const name = 'Existing project test: invoice';
  const contract = define({ objective: 'Page', requirements: [
    { requirement: 'Pause works', kind: 'behavior', checks: [{ kind: 'file_exists', target: page }] },
    { requirement: 'Totals are correct', kind: 'behavior', projectChecks: [name],
      checks: [{ kind: 'browser', target: page, assertion: 'visible', selector: '#total', steps: [{ action: 'click', selector: '#add' }] }] },
  ] }, null, { ...owner, knownProjectChecks: [name] }).contract;
  const sentences = policy => contractStatus(contract, { checks: { c1: { passed: true, detail: 'exists' }, c2: { passed: true, detail: 'visible' } }, projectChecks: {} }, policy)
    .requirements.map(item => item.detail);
  const withCommands = [
    'needs a check that uses it (a browser check with a click, fill, select, focus or press step, a command or a project test); add one with revise_checks',
    `${name} did not run in the last verification: the project no longer has it, or it was left out. Link a project check that runs, or add a command check, with revise_checks`,
  ];
  assert.deepEqual(sentences({ allowCommands: true }), withCommands);
  assert.deepEqual(sentences(undefined), withCommands, 'without a policy the sentences name every kind of check');
  assert.deepEqual(sentences({ allowCommands: false }), [
    'needs a check that uses it (a browser check with a click, fill, select, focus or press step, or a project test); add one with revise_checks',
    `${name} did not run in the last verification: the project no longer has it, or it was left out. Link a project check that runs with revise_checks`,
  ]);
});

// Owner decision of 2026-11-25. "The total is computed, not a constant" recorded as a behavior could never be proven:
// the total is 100 in every state, so a browser check of it held before its steps, and a check of the source proves
// an artifact only. In three live runs the model got around it, the last time by having a worker add an attribute to
// the page. The kind says how a requirement is proven; its text never changes.
const invariant = () => define({ objective: 'Planner', requirements: [
  { requirement: 'A line "Total: N" is computed from the three values, not written as a constant', kind: 'behavior', checks: [
    { kind: 'browser', target: page, assertion: 'text_equals', selector: '#total', expected: 'Total: 100', steps: [{ action: 'fill', selector: '#design', value: '60' }] },
    { kind: 'file_contains', target: page, expected: '"Total: " + total' },
  ] },
  { requirement: 'The page exists', kind: 'artifact', checks: [{ kind: 'file_exists', target: page }] },
  { requirement: 'The method is cited', kind: 'source', checks: [{ kind: 'source_url', target: 'https://example.com/method' }] },
] }).contract;
const passed = { checks: { c1: { passed: true, detail: 'ok', heldBeforeSteps: true }, c2: { passed: true, detail: 'ok' }, c3: { passed: true, detail: 'ok' }, c4: { passed: true, detail: 'ok' } } };
const why = 'The three values always add up to 100, so no step can show a total other than 100; how the line is written is in the source.';

// Taken out in 3.7.0 and brought back by the owner's decision of 2026-12-27, with one more condition: a check that reads
// the file. Without it "the app is difficult to run" would turn a behavior nobody tried into a file that exists.
test('a requirement recorded as a behavior that is about a file is corrected to an artifact, with the reason; the kind it had stays visible', () => {
  const contract = invariant();
  const before = contractStatus(contract, passed).requirements[0];
  assert.equal(before.state, 'unverified');
  assert.ok(before.detail.startsWith('needs a check whose steps make it true: c1 was already true before the steps ran'), before.detail);
  const { contract: next, rejected, changed } = reviseChecks({ kinds: [{ requirement: 'r1', kind: 'artifact', reason: why }] }, contract, frozen);
  assert.deepEqual(rejected, []); assert.equal(changed, true);
  assert.notEqual(contractDigest(next), contractDigest(contract), 'a corrected kind is a new version of the contract');
  assert.deepEqual(next.requirements[0], { ...contract.requirements[0], kind: 'artifact', corrected: { from: 'behavior', reason: why } });
  assert.deepEqual(next.requirements.slice(1), contract.requirements.slice(1)); assert.deepEqual(next.checks, contract.checks);
  const status = contractStatus(next, passed);
  assert.equal(status.complete, true);
  assert.deepEqual(status.requirements[0], { id: 'r1', text: contract.requirements[0].text, kind: 'artifact', corrected: { from: 'behavior', reason: why },
    state: 'covered', detail: '2 checks passed' });
  // Shown with the result, like a replaced check: by the requirement's row, in a status that was saved and read again too.
  const shown = [{ requirement: 'r1', from: 'behavior', to: 'artifact', reason: why }];
  assert.deepEqual(correctedKinds(status.requirements), shown); assert.deepEqual(correctedKinds(next.requirements), shown);
  assert.deepEqual(correctedKinds(readContractStatus(JSON.parse(JSON.stringify(status))).requirements), shown);
  assert.deepEqual(correctedKinds(contractStatus(contract, passed).requirements), []);
  // The model gave the reason itself: a verification repeats neither it nor the field.
  assert.deepEqual(Object.keys(statusForModel(status).requirements[0]), ['id', 'text', 'kind', 'state', 'detail']);
  assert.ok(contractForModel(next).includes('r1 [artifact, was behavior] A line "Total: N"'), contractForModel(next));
});

test('one correction of a kind exists, from behavior to artifact, and it needs a reason', () => {
  const contract = invariant();
  const refused = item => { const { rejected, changed } = reviseChecks({ kinds: [item] }, contract, frozen); assert.equal(changed, false); return rejected[0]; };
  assert.deepEqual(refused({ requirement: 'r1', kind: 'artifact', reason: 'short' }),
    { at: 'kinds[0]', problems: ['say in reason why nothing done with the page or program could show r1 (at least a short sentence)'] });
  assert.deepEqual(refused({ requirement: 'r1', kind: 'artifact' }).problems, ['say in reason why nothing done with the page or program could show r1 (at least a short sentence)']);
  // The other direction and the other kinds change what is asked, not how it is proven.
  assert.deepEqual(refused({ requirement: 'r2', kind: 'behavior', reason: why }).problems, ["a requirement's kind is corrected only from behavior to artifact; r2 stays artifact"]);
  assert.deepEqual(refused({ requirement: 'r1', kind: 'source', reason: why }).problems, ["a requirement's kind is corrected only from behavior to artifact; r1 stays behavior"]);
  assert.deepEqual(refused({ requirement: 'r3', kind: 'artifact', reason: why }).problems, ['only a requirement recorded as behavior is corrected to artifact; r3 is source']);
  assert.deepEqual(refused({ requirement: 'r9', kind: 'artifact', reason: why }).problems, ['unknown requirement "r9"; use one of r1, r2, r3']);
  // An artifact stays one, and correcting what is already corrected is not a new version: retries do not look like progress.
  assert.deepEqual(reviseChecks({ kinds: [{ requirement: 'r2', kind: 'artifact', reason: why }] }, contract, frozen), { contract, rejected: [], changed: false });
  const once = reviseChecks({ kinds: [{ requirement: 'r1', kind: 'artifact', reason: why }] }, contract, frozen).contract;
  assert.deepEqual(reviseChecks({ kinds: [{ requirement: 'r1', kind: 'artifact', reason: 'Another reason given on a second call.' }] }, once, frozen),
    { contract: once, rejected: [], changed: false });
  // One refused item does not keep the rest of the call out.
  const part = reviseChecks({ kinds: [{ requirement: 'r3', kind: 'artifact', reason: why }, { requirement: 'r1', kind: 'artifact', reason: why }],
    checks: [{ requirement: 'r1', kind: 'file_not_contains', target: page, expected: '>Total: 100<' }] }, contract, frozen);
  assert.deepEqual(part.rejected.map(item => item.at), ['kinds[0]']);
  assert.equal(part.contract.requirements[0].kind, 'artifact'); assert.equal(part.contract.checks.at(-1).requirement, 'r1');
});

test('a repeated contract cannot reclassify the same behavior as an artifact, even while planning', () => {
  const previous = invariant();
  const input = { objective: previous.objective, requirements: previous.requirements.map(row => ({
    requirement: row.text, kind: row.kind === 'behavior' ? 'artifact' : row.kind,
  })) };
  const draft = define(input, previous, owner);
  assert.equal(draft.contract.requirements[0].kind, 'behavior');
  assert.deepEqual(draft.rejected.map(item => item.at), ['requirements[0].kind']);
  assert.throws(() => define(input, previous, frozen), ContractError);
});

test('a kind is corrected only with a check of what the file says, and only such a check proves it afterwards', () => {
  const app = checks => define({ objective: 'Notes', requirements: [{ requirement: 'Notes survive a restart', kind: 'behavior', checks }] }).contract;
  const exists = { kind: 'file_exists', target: 'app.js' }, reads = { kind: 'file_contains', target: 'app.js', expected: 'localStorage' };
  const kinds = [{ requirement: 'r1', kind: 'artifact', reason: 'Running this app is difficult in this environment.' }];
  for (const checks of [[], [exists], [{ kind: 'browser', target: page, assertion: 'visible', selector: '#notes' }]]) {
    const refused = reviseChecks({ kinds }, app(checks), frozen);
    assert.equal(refused.changed, false);
    assert.deepEqual(refused.rejected, [{ at: 'kinds[0]', problems: ['r1 is corrected to artifact only with a check of what the file says '
      + '(file_contains or file_not_contains); add it in checks, or keep the behavior and use the page or program'] }]);
  }
  // The check that reads the file can come in the same call.
  const { contract, rejected } = reviseChecks({ kinds, checks: [{ requirement: 'r1', ...reads }] }, app([exists]), frozen);
  assert.deepEqual(rejected, []); assert.equal(contract.requirements[0].kind, 'artifact');
  const ok = { passed: true, detail: 'ok' };
  assert.equal(contractStatus(contract, { checks: { c1: ok, c2: ok } }).complete, true);
  // Replaced by a weaker one afterwards, the file that exists proves nothing about what it says.
  const weaker = reviseChecks({ checks: [{ check: 'c2', reason: 'The text is written in another way.', kind: 'file_exists', target: 'notes.js' }] }, contract, frozen).contract;
  const status = contractStatus(weaker, { checks: { c1: ok, c3: ok }, projectChecks: {} }).requirements[0];
  assert.equal(status.state, 'unverified');
  assert.equal(status.detail, 'needs a check of what the file says (file_contains or file_not_contains); add one with revise_checks');
});

test('while planning, a contract sent again keeps the correction and its reason', () => {
  const corrected = reviseChecks({ kinds: [{ requirement: 'r1', kind: 'artifact', reason: why }] }, invariant(), owner).contract;
  const again = define({ objective: 'Planner', requirements: corrected.requirements.map(row => ({ requirement: row.text, kind: row.kind })) }, corrected, owner);
  assert.deepEqual(again.rejected, []);
  assert.deepEqual(again.contract.requirements[0].corrected, { from: 'behavior', reason: why });
});

test('source exposure proves only source coverage', () => {
  const check = { kind: 'source_read', target: 'app.js', expected: '1' };
  assert.equal(checkProves('source', check), true);
  assert.equal(checkProves('behavior', check), false);
  assert.equal(checkProves('artifact', check), false);
});

test('a requirement whose kind was corrected is still the same requirement: the same call only adds checks', () => {
  const corrected = reviseChecks({ kinds: [{ requirement: 'r1', kind: 'artifact', reason: why }] }, invariant(), frozen).contract;
  const again = kind => define({ objective: 'Planner', requirements: [
    { requirement: corrected.requirements[0].text, kind, checks: [{ kind: 'file_not_contains', target: page, expected: '>Total: 100<' }] },
    { requirement: 'The page exists', kind: 'artifact' }, { requirement: 'The method is cited', kind: 'source' },
  ] }, corrected, frozen);
  for (const kind of ['behavior', 'artifact']) {
    const { contract, rejected } = again(kind);
    assert.deepEqual(rejected, []); assert.deepEqual(contract.requirements, corrected.requirements, `${kind}: the correction stands`);
    assert.equal(contract.checks.at(-1).kind, 'file_not_contains');
  }
  assert.throws(() => again('source'), error => error instanceof ContractError && error.message.includes('requirements are fixed'));
});
