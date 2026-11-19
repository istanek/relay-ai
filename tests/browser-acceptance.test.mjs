import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, finishRun, getAgentState } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { artifactManifest, artifactPaths, independentArtifactChecks, verificationIsCurrent } from '../lib/review/artifactVerification.ts';
import { prepareVerificationPlan, verificationForModel, verifyTask } from '../lib/review/verification.ts';
import { releaseWorkspaceWriter } from '../lib/tools/toolOperations.ts';
import { browserAssertion, HELD_BEFORE_STEPS } from '../lib/review/browserAcceptance.ts';
import { comparableBeforeSteps } from '../electron/browser-acceptance-contract.js';
import { readWorkspaceFile } from '../lib/tools/workspace.ts';
import { assessBrowserAssertions } from '../electron/html-verifier-probe.js';
import { checkProblems } from '../lib/harness/checks.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const cleanups = [];
afterEach(() => { delete globalThis.__sparkChatVerifyHtml; for (const cleanup of cleanups.splice(0).reverse()) cleanup(); closeDb(); });
function setup() {
  const temp = tempWorkspace(); cleanups.push(temp.cleanup);
  useProvider('http://127.0.0.1:1/v1');
  const conversation = createConversation('Browser acceptance fixture');
  const entry = beginRun(conversation.id, temp.path, 'test', 'unused');
  cleanups.push(() => { finishRun(entry.run.id, 'stopped'); releaseWorkspaceWriter(entry.run.id); entry.dispose(); });
  writeFileSync(join(temp.path, 'index.html'), '<!doctype html><canvas id="scene"></canvas><p>ink bg-canvas</p>');
  return { root: temp.path, entry, context: { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal } };
}
const check = extra => ({ kind: 'browser', target: 'index.html', assertion: 'webgl_rendered', selector: '#scene', animated: true, description: 'WebGL actually animates', ...extra });
const contract = (checks, kind = 'behavior') => ({ objective: 'Build a working page',
  requirements: checks.map(check => ({ requirement: check.description, kind, checks: [check] })) });
/** The saved checks as written, without the ids and states the harness adds. */
const savedChecks = conversationId => getAgentState(conversationId).contract.checks.map(({ id: _id, requirement: _requirement, state: _state, ...check }) => check);
const problems = spec => checkProblems(spec, { allowCommands: true });

test('browser check schema is explicit, bounded and cannot accept executable expressions', async () => {
  const { context } = setup();
  await executeTool('set_task_contract', contract([check()]), context);
  assert.deepEqual(savedChecks(context.conversationId), [check()]);
  for (const invalid of [check({ selector: '' }), check({ minCount: 0 }), check({ target: 'https://example.com/' }), check({ expected: 'true' }), check({ assertion: 'images_loaded', animated: true })]) {
    assert.ok(problems(invalid).length, JSON.stringify(invalid));
  }
  await assert.rejects(executeTool('set_task_contract', contract([check({ script: 'return true' })]), context), /script|unknown|unexpected|unsupported/i);
  const { result } = await executeTool('set_task_contract', contract([check({ kind: 'file_exists' })], 'artifact'), context);
  assert.match(JSON.stringify(result.notSaved), /belong to browser checks only/);
  assert.deepEqual(savedChecks(context.conversationId), [], 'a file check carrying browser fields is not saved');
});
test('text is compared as it is read: line breaks count as a space, and a difference in letter case is named', () => {
  // What the probe hands over is the text as the page shows it (innerText): blocks are separated by line breaks.
  const shown = text => [{ matched: 1, elements: [{ visible: true, text }] }];
  const assess = (assertion, expected, text) => assessBrowserAssertions([{ assertion, selector: 'body', expected }], [], shown(text))[0];
  assert.equal(assess('text_contains', 'Unallocated Reserve 6%', 'Bus Power\nUnallocated Reserve\n6%\n').passed, true);
  assert.equal(assess('text_contains', 'Reserve 7%', 'Unallocated Reserve\n6%').passed, false);
  assert.equal(assess('text_not_contains', 'Error: timeout', 'Status\nError:\n  timeout').passed, false, 'the forbidden words are on the page');
  assert.equal(assess('text_not_contains', 'NaN', 'Depth 0 m').passed, true);
  // The page shows the heading in capitals (CSS text-transform); the check was written from the source.
  const cased = assess('text_contains', 'Active Mission Profile', 'ACTIVE MISSION PROFILE\nMARE NIGHT');
  assert.equal(cased.passed, false);
  assert.match(cased.detail, /lacks expected text: the page shows it as "ACTIVE MISSION PROFILE", and a check compares the text as shown, letter case included/);
  assert.match(assess('text_equals', 'Add to cart', '  ADD TO CART\n').detail, /exact expected rendered text: the page shows it as "ADD TO CART"/);
  assert.equal(assess('text_contains', 'Checkout', 'ADD TO CART').detail, 'Element 1 lacks expected text', 'no note when the words are not there at all');
  assert.equal(assess('text_equals', 'Add', 'ADD TO CART').detail, 'Element 1 does not have the exact expected rendered text');
});
test('exact rendered outcomes, focus and overflow keep negative evidence and accept only isolated keyboard keys', () => {
  const exact = { assertion: 'text_equals', selector: '#total', expected: '$36.00' };
  const observation = text => [{ matched: 1, elements: [{ visible: true, text }] }];
  assert.equal(assessBrowserAssertions([exact], [], observation('  $36.00\n'))[0].passed, true);
  for (const wrong of ['$360.00', '$18.00', 'Price: $36.00', '$'])
    assert.equal(assessBrowserAssertions([exact], [], observation(wrong))[0].passed, false, wrong);
  assert.equal(assessBrowserAssertions([exact], [], [{ matched: 1, elements: [{ visible: true, text: '$36.00', textTruncated: true }] }])[0].passed, false);
  for (const [assertion, good, bad] of [
    ['focused', { focused: true }, { focused: false }],
    ['no_horizontal_overflow', { clientWidth: 390, scrollWidth: 390, pageClientWidth: 390, pageScrollWidth: 390 }, { clientWidth: 390, scrollWidth: 390, pageClientWidth: 390, pageScrollWidth: 900 }],
  ]) {
    const check = { assertion, selector: '#target' };
    for (const [details, passed] of [[good, true], [bad, false], [{}, false]])
      assert.equal(assessBrowserAssertions([check], [], [{ matched: 1, elements: [{ visible: true, ...details }] }])[0].passed, passed);
  }
  // The arrows, Home, End, PageUp and PageDown since the owner's decision of 2026-11-14: a slider or a game is tested
  // with the keys a keyboard user moves it with. Characters, editing keys and shortcuts stay refused.
  for (const key of ['Escape', 'Enter', 'Tab', 'Shift+Tab', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'])
    assert.deepEqual(problems({ kind: 'browser', target: 'index.html', ...exact, steps: [{ action: 'focus', selector: '#add' }, { action: 'press', key }] }), []);
  for (const key of ['Control+W', 'Alt+F4', 'Meta+A', 'F12', 'a', 'Backspace', 'Shift+ArrowUp', 'Control+End'])
    assert.match(problems({ kind: 'browser', target: 'index.html', ...exact, steps: [{ action: 'press', key }] }).join(' '), /press accepts/, key);
});

test('HTML words cannot satisfy browser acceptance when desktop runtime is unavailable', async () => {
  const { context, root } = setup();
  await executeTool('set_task_contract', contract([check()]), context);
  const verified = await verifyTask(context.conversationId, root, context.signal, undefined, context.runId);
  assert.equal(verified.passed, false);
  assert.match(verified.results.find(result => result.check.kind === 'browser').detail, /require the desktop browser verifier/);
  assert.equal(verified.artifacts.length, 1);
});

test('non-form value predicates are refused before freezing and native control selectors remain valid', async () => {
  const { context } = setup();
  const valueCheck = selector => ({ kind: 'browser', target: 'index.html', assertion: 'value', selector, expected: 'light', description: 'Theme control has the expected current value' });
  for (const selector of ['html', 'body', 'HTML[data-theme="light"]', 'div#theme.current:not(.hidden)', 'output#theme']) {
    const { result } = await executeTool('set_task_contract', contract([valueCheck(selector)], 'artifact'), context);
    assert.match(result.notSaved[0].problems.join(' '), /native input, textarea or select.*visible.*html\[data-theme=/);
    assert.deepEqual(savedChecks(context.conversationId), [], 'an invalid predicate is never saved');
  }
  for (const selector of ['#name', 'input#name', 'textarea[name="notes"]', 'select.theme', 'body input', 'html > input', ':is(input, textarea)']) {
    assert.equal(browserAssertion(valueCheck(selector)).selector, selector);
  }
  const actualTheme = { ...valueCheck('html[data-theme="light"]'), assertion: 'visible', description: 'Current document carries the visible light-theme attribute' }; delete actualTheme.expected;
  await executeTool('set_task_contract', contract([actualTheme], 'artifact'), context);
  assert.deepEqual(savedChecks(context.conversationId), [actualTheme]);
});
test('grouped browser checks reuse one page and retain individual pass/fail evidence', async () => {
  const { context, root } = setup(); let calls = 0;
  const imageCheck = check({ assertion: 'images_loaded', selector: 'img', minCount: 3, description: 'Product images decode visibly' }); delete imageCheck.animated;
  const checks = [imageCheck, check()];
  globalThis.__sparkChatVerifyHtml = async input => {
    calls++; assert.equal(input.assertions.length, 2);
    return { passed: false, pagePassed: true, errors: ['WebGL framebuffer did not change'], assertions: input.assertions.map((assertion, i) => ({ assertion, passed: i === 0, matched: i === 0 ? 3 : 1, detail: i === 0 ? 'Images decoded and visible' : 'No WebGL framebuffer change', elements: [] })) };
  };
  await executeTool('set_task_contract', contract(checks), context);
  const verified = await verifyTask(context.conversationId, root, context.signal, undefined, context.runId);
  assert.equal(verified.passed, false); assert.equal(calls, 1, 'independent HTML check reuses the same browser evidence');
  const browser = verified.results.filter(result => result.check.kind === 'browser');
  assert.equal(browser[0].passed, true); assert.equal(browser[1].passed, false);
  assert.deepEqual(browser[1].evidence.execution, { mode: 'fresh_page', setupActions: 0, interactiveSessionReused: false });
  assert.equal(browser[1].detail, 'No WebGL framebuffer change', 'each assertion keeps its own evidence; page errors are not appended to every result');
  assert.equal(verificationIsCurrent(context.conversationId, root), false);
});

test('a passing check that was already true before its steps stays a pass and says what it does not prove', async () => {
  const { context, root } = setup();
  const steps = [{ action: 'click', selector: '#descend' }];
  const weak = { kind: 'browser', target: 'index.html', assertion: 'text_contains', selector: 'body', expected: 'm', description: 'Descending changes the depth', steps };
  const strong = { ...weak, selector: '#depth', expected: '10 m', description: 'One descent reaches 10 m' };
  globalThis.__sparkChatVerifyHtml = async input => ({ passed: true, pagePassed: true, errors: [], completedSteps: input.steps.length,
    assertions: input.assertions.map(assertion => ({ assertion, passed: true, matched: 1, detail: 'Expected text found', elements: [], ...(assertion.expected === 'm' ? { heldBeforeSteps: true } : {}) })) });
  await executeTool('set_task_contract', contract([weak, strong]), context);
  const verified = await verifyTask(context.conversationId, root, context.signal, undefined, context.runId);
  const [first, second] = verified.results.filter(result => result.check.kind === 'browser');
  assert.equal(first.passed, true, 'a warning, never a failure');
  assert.equal(first.detail, `Expected text found; ${HELD_BEFORE_STEPS}`);
  assert.match(first.detail, /already true before the steps ran, so a page whose controls do nothing would pass too\. The task owner can replace the check with revise_checks/);
  assert.equal(second.detail, 'Expected text found');
  // Which assertions are compared at all: the steps use the page's controls, and the assertion reads the page.
  assert.equal(comparableBeforeSteps({ assertion: 'text_contains' }, steps), true);
  assert.equal(comparableBeforeSteps({ assertion: 'text_contains' }, []), false, 'no steps, nothing to compare with');
  assert.equal(comparableBeforeSteps({ assertion: 'visible' }, [{ action: 'viewport', width: 400, height: 700 }, { action: 'reload' }, { action: 'wait', ms: 100 }]), false, 'the verifier\'s own steps');
  assert.equal(comparableBeforeSteps({ assertion: 'no_console_errors' }, steps), false, 'nothing went wrong during the steps is the point');
  assert.equal(comparableBeforeSteps({ assertion: 'webgl_rendered', animated: true }, steps), false, 'motion over time');
});

test('a check already true before its steps does not prove a behavior, and stays enough for what is there', async () => {
  // Owner's decision after the live run of 2026-11-12 (finding 1): five text checks of words the page showed before any
  // click covered five behaviors, and the run completed. The checks stay passes; the behaviors are not proven.
  const { context, root } = setup();
  const steps = [{ action: 'click', selector: '#descend' }];
  const weak = { kind: 'browser', target: 'index.html', assertion: 'text_contains', selector: 'body', expected: 'm', description: 'Descending changes the depth', steps };
  const strong = { ...weak, selector: '#depth', expected: '10 m', description: 'One descent reaches 10 m' };
  // The page itself is checked too (an independent artifact check, without steps).
  globalThis.__sparkChatVerifyHtml = async input => ({ passed: true, pagePassed: true, errors: [], completedSteps: input.steps?.length ?? 0,
    assertions: (input.assertions ?? []).map(assertion => ({ assertion, passed: true, matched: 1, detail: 'Expected text found', elements: [], ...(assertion.expected === 'm' ? { heldBeforeSteps: true } : {}) })) });
  await executeTool('set_task_contract', { objective: 'Build a working page', requirements: [
    { requirement: 'Descending changes the depth', kind: 'behavior', checks: [weak] },
    { requirement: 'One descent reaches 10 m', kind: 'behavior', checks: [{ ...weak, description: 'Depth shows metres' }, strong] },
    { requirement: 'The page shows the depth in metres', kind: 'artifact', checks: [{ ...weak, description: 'Metres are shown' }] },
  ] }, context);
  const verified = await verifyTask(context.conversationId, root, context.signal, undefined, context.runId);
  assert.deepEqual(verified.results.filter(result => !result.passed).map(result => [result.check.kind, result.check.description, result.detail]), [], 'every check passed');
  const [only, both, artifact] = verified.acceptanceCoverage.requirements;
  assert.equal(only.state, 'unverified', 'its only check was true before the click');
  assert.equal(only.needsCheck, true, 'another verification cannot help; another check can');
  assert.equal(only.detail, 'needs a check whose steps make it true: c1 was already true before the steps ran; '
    + 'replace it with revise_checks so that it asserts what only the steps make true');
  assert.equal(both.state, 'covered', 'a second check that the click makes true proves it');
  assert.equal(artifact.state, 'covered', 'what a page shows is proven by what it shows');
  assert.equal(verified.acceptanceCoverage.complete, false);
  assert.equal(verified.passed, false);
});

test('a check whose only step is a reload does not prove a behavior', async () => {
  // Live run of 2026-11-19: "the total reads 100" after a reload, written in the HTML, and the same text after key presses,
  // which the verifier found true before them, covered "raising one slider lowers the others". The run completed.
  const { context, root } = setup();
  const total = { kind: 'browser', target: 'index.html', assertion: 'text_contains', selector: 'body', expected: 'Total: 100' };
  const pressed = [{ action: 'focus', selector: '#shields' }, { action: 'press', key: 'ArrowRight' }];
  // As the verifier measures it: only steps that use the page's controls are compared with the fresh page.
  globalThis.__sparkChatVerifyHtml = async input => ({ passed: true, pagePassed: true, errors: [], completedSteps: input.steps?.length ?? 0,
    assertions: (input.assertions ?? []).map(assertion => ({ assertion, passed: true, matched: 1, detail: 'Expected text found', elements: [],
      ...(comparableBeforeSteps(assertion, input.steps) ? { heldBeforeSteps: true } : {}) })) });
  await executeTool('set_task_contract', { objective: 'Build a power panel', requirements: [
    { requirement: 'Raising one slider lowers the others', kind: 'behavior', checks: [
      { ...total, description: 'Total reads 100', steps: [{ action: 'reload' }] },
      { ...total, description: 'Total still 100 after a key press', steps: pressed },
    ] },
  ] }, context);
  const verified = await verifyTask(context.conversationId, root, context.signal, undefined, context.runId);
  const [requirement] = verified.acceptanceCoverage.requirements;
  assert.equal(requirement.state, 'unverified', 'neither check shows a slider lowering another');
  assert.equal(requirement.detail, 'needs a check whose steps make it true: c2 was already true before the steps ran; '
    + 'replace it with revise_checks so that it asserts what only the steps make true');
  assert.equal(verified.passed, false);
});

test('missing assertion evidence fails closed even if a runtime returns passed', async () => {
  const { context, root } = setup();
  globalThis.__sparkChatVerifyHtml = async () => ({ passed: true, pagePassed: true, errors: [] });
  await executeTool('set_task_contract', contract([check()]), context);
  const result = await verifyTask(context.conversationId, root, context.signal, undefined, context.runId);
  assert.equal(result.passed, false); assert.match(result.results[0].detail, /did not return evidence/);
});

test('a check the page never answered says why, and a failed assertion is told to the model once', async () => {
  // Audit 2026-11-11, A14: a timeout left only "did not return evidence", and the failing detail came twice.
  const { context, root } = setup();
  await executeTool('set_task_contract', contract([check()]), context);
  globalThis.__sparkChatVerifyHtml = async () => ({ passed: false, pagePassed: false, errors: ['HTML verification timed out (browser observations).'] });
  const timedOut = await verifyTask(context.conversationId, root, context.signal, undefined, context.runId);
  assert.equal(timedOut.results[0].detail, 'The browser did not return evidence for this assertion: HTML verification timed out (browser observations).');
  globalThis.__sparkChatVerifyHtml = async input => ({ passed: false, pagePassed: true, errors: [],
    assertions: input.assertions.map(assertion => ({ assertion, passed: false, matched: 1, detail: 'No WebGL framebuffer change', elements: [{ tag: 'canvas' }] })) });
  const failed = await verifyTask(context.conversationId, root, context.signal, undefined, context.runId);
  const browser = failed.results.find(result => result.check.kind === 'browser'), told = verificationForModel(failed).results.find(result => result.check.kind === 'browser');
  assert.equal(browser.evidence.assertion.detail, 'No WebGL framebuffer change', 'the stored receipt keeps the observation whole');
  assert.equal(told.detail, 'No WebGL framebuffer change');
  assert.equal(told.evidence.assertion.detail, undefined, 'said once');
  assert.deepEqual(told.evidence.assertion.elements, [{ tag: 'canvas' }], 'what was seen stays'); assert.equal(told.evidence.assertion.passed, false);
});

test('browser checks bind the proven new HTML sibling and cannot reuse stale bytes', async () => {
  const { context, root } = setup();
  const criterion = { kind: 'browser', target: 'index.html', assertion: 'visible', selector: 'canvas', description: 'Canvas is visible' };
  await executeTool('set_task_contract', contract([criterion], 'artifact'), context);
  const expected_hash = readWorkspaceFile('index.html', root).sha256;
  writeFileSync(join(root, 'index.html'), '<!doctype html><p>External version, preserve</p>');
  const outcome = await executeTool('write_file', { path: 'index.html', content: '<!doctype html><canvas></canvas>', expected_hash }, context);
  assert.equal(outcome.result.versionCreated, true);
  addMessage(context.conversationId, 'tool', JSON.stringify(outcome.result), { runId: context.runId, name: 'write_file', state: 'done' });
  globalThis.__sparkChatVerifyHtml = async input => {
    assert.equal(input.file, join(root, 'index-v2.html'));
    return { passed: true, pagePassed: true, errors: [], assertions: input.assertions.map(assertion => ({ assertion, passed: true, matched: 1, detail: 'Visible', elements: [] })) };
  };
  const result = await verifyTask(context.conversationId, root, context.signal, undefined, context.runId);
  assert.equal(result.passed, true); assert.equal(result.results[0].evidence.path, 'index-v2.html');
  assert.equal(getAgentState(context.conversationId).contract.checks[0].target, 'index.html', 'immutable contract remains unchanged');
  assert.equal(verificationIsCurrent(context.conversationId, root), true);
  writeFileSync(join(root, 'index-v2.html'), '<!doctype html><p>Changed after proof</p>');
  assert.equal(verificationIsCurrent(context.conversationId, root), false);
});

test('actual Windows slash/case aliases become one artifact and one independent check', { skip: process.platform !== 'win32' }, async () => {
  const { context, root } = setup(); mkdirSync(join(root, 'images')); writeFileSync(join(root, 'images', 'data.json'), '{"ok":true}');
  await executeTool('set_task_contract', contract([{ kind: 'file_exists', target: 'images/data.json', description: 'File exists' }], 'artifact'), context);
  for (const path of ['images\\data.json', 'IMAGES/DATA.JSON']) addMessage(context.conversationId, 'tool', JSON.stringify({ path }), { name: 'write_file', state: 'done', runId: context.runId });
  assert.equal(artifactPaths(context.conversationId, context.runId).length, 1);
  const paths = prepareVerificationPlan(context.conversationId, root, context.runId).paths;
  assert.equal(paths.length, 1);
  assert.equal(artifactManifest(['images/data.json', 'images\\data.json', 'IMAGES/DATA.JSON'], root).length, 1);
  assert.equal((await independentArtifactChecks(['images/data.json', 'images\\data.json'], root)).length, 1);
  const verified = await verifyTask(context.conversationId, root, context.signal, undefined, context.runId);
  assert.equal(verified.passed, true); assert.equal(verified.artifacts.length, 1);
});

test('animation requires new draws and changed framebuffer, not CSS changes or a replaced canvas', () => {
  const assertion = { assertion: 'webgl_rendered', selector: '#scene', animated: true };
  const frame = (extra = {}) => ({ matched: 1, observedAt: 500, elements: [{ visible: true, context: 'webgl', contextId: 1, draws: 5, drewPixels: true, sampledAt: 450, sample: { digest: 'a', nonzero: true }, ...extra }] });
  const before = [frame()];
  assert.equal(assessBrowserAssertions([assertion], before, [frame({ draws: 10, sampledAt: 900 })])[0].passed, false, 'more draws with the same framebuffer is not animation');
  assert.equal(assessBrowserAssertions([assertion], before, [frame({ contextId: 2, draws: 10, sampledAt: 900, sample: { digest: 'b', nonzero: true } })])[0].passed, false);
  assert.equal(assessBrowserAssertions([{ ...assertion, animated: false }], before, [frame({ drewPixels: false })])[0].passed, false, 'clearColor plus a clipped draw is not rendered geometry');
  assert.equal(assessBrowserAssertions([assertion], before, [frame({ draws: 10, sampledAt: 900, sample: { digest: 'b', nonzero: true } })])[0].passed, true);
});


test('saved responsive scenarios validate dimensions and isolated Escape before admission', async () => {
  const { context, root } = setup();
  const scenario = width => ({kind:'browser',target:'index.html',description:`Dialog contained at ${width}`,assertion:'in_view',selector:'#dialog',
    steps:[{action:'viewport',width,height:800},{action:'click',selector:'#open'}]});
  const invalid = [
    {action:'viewport',width:239,height:800}, {action:'viewport',width:360}, {action:'viewport',width:360,height:800,key:'Escape'},
    {action:'viewport',width:360.5,height:800}, {action:'press',key:'Control+W'}, {action:'press',key:'Escape',selector:'body'},
    {action:'click',selector:'#open',width:360}, {action:'reload',key:'Escape'}, {action:'press',key:'Escape',script:'return true'},
  ];
  for (const step of invalid) {
    // A schema violation throws; a vocabulary problem comes back in notSaved. Either way the scenario is not saved.
    const refusal = await executeTool('set_task_contract',contract([{...scenario(360),steps:[step]}]),context).then(({ result }) => result.notSaved ?? [], error => [error.message]);
    assert.ok(refusal.length, JSON.stringify(step));
    assert.equal(getAgentState(context.conversationId).contract?.checks.length ?? 0, 0);
  }
  const checks=[scenario(360),scenario(1280),{...scenario(360),description:'Escape closes dialog',assertion:'hidden',steps:[...scenario(360).steps,{action:'press',key:'Escape'}]}];
  await executeTool('set_task_contract',contract(checks),context);
  assert.deepEqual(savedChecks(context.conversationId),checks);
  // Controlled bridge only checks dispatch/cache separation. Real Chromium
  // geometry, pointer/Escape and negative cases are exercised by native runs.
  const calls=[];
  globalThis.__sparkChatVerifyHtml=async input=>{
    calls.push(input.steps ?? []);
    return {passed:true,pagePassed:true,errors:[],completedSteps:input.steps?.length ?? 0,
      assertions:(input.assertions ?? []).map(assertion=>({assertion,passed:true,matched:1,detail:'Recorded bridge response',elements:[]}))};
  };
  const result=await verifyTask(context.conversationId,root,context.signal,undefined,context.runId);
  assert.equal(result.passed,true,JSON.stringify(result.results));
  assert.equal(calls.length,4,'Three independent scenarios plus the fresh-page artifact check');
  assert.deepEqual(calls,[...checks.map(check=>check.steps),[]]);
  assert.ok(result.results.filter(check=>check.check.kind==='browser').every(check=>check.evidence.execution.interactiveSessionReused===false));
});


test('browser validation distinguishes a missing required expectation from an inapplicable one',async()=>{
  const {normalizeBrowserAssertion}=await import('../electron/browser-acceptance-contract.js');
  assert.throws(()=>normalizeBrowserAssertion({assertion:'text_equals',selector:'#total'}),/text_equals.*#total.*needs the expected text in "expected"/);
  assert.throws(()=>normalizeBrowserAssertion({assertion:'focused',selector:'#button',expected:'true'}),/focused.*#button.*does not use "expected"; remove it/);
  assert.deepEqual(normalizeBrowserAssertion({assertion:'text_equals',selector:'#total',expected:'$18'}),{assertion:'text_equals',selector:'#total',expected:'$18'});
});
