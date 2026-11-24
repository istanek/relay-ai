import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electron from 'electron';
import { _electron } from 'playwright';
import '../tests/register.mjs';
import { launchFolder } from '../tests/helpers.mjs';

// Executes the production verifier in real isolated Chromium windows. No mocked
// bridge, model or recorded acceptance result; no OS pointer manipulation.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const output = join(root, 'tests/.tmp', `native-browser-scenarios-${Date.now()}`), workspace = join(output, 'workspace'), profile = join(output, 'profile');
mkdirSync(workspace, { recursive: true }); mkdirSync(profile);
const file = join(workspace, 'index.html');
writeFileSync(file, `<!doctype html><meta charset="utf-8"><style>body{font:18px sans-serif}button,input{padding:14px}#box{position:relative;display:inline-block}#overlay{position:absolute;inset:0;background:red}</style>
<button id="open">Open</button><section id="cart" hidden><button id="increment">Add</button><output id="count"></output><button id="close">Close</button></section>
<input id="name" value="old"><input id="depth" type="number" value="5"><button id="save">Save</button><p id="saved"></p>
<span id="box"><button id="covered">Covered</button><span id="overlay"></span></span><div inert><button id="inert">Inert</button></div><button id="hidden" hidden>Hidden</button>
<script>let n=Number(localStorage.getItem('count')||0);count.textContent=n;saved.textContent=localStorage.getItem('name')||'';
document.getElementById('open').onclick=()=>cart.hidden=false;document.getElementById('close').onclick=()=>cart.hidden=true;
increment.onclick=()=>{count.textContent=++n;localStorage.setItem('count',n)};
save.onclick=()=>{localStorage.setItem('name',document.getElementById('name').value);saved.textContent=document.getElementById('name').value};
covered.onclick=()=>{throw Error('Covered control was clicked')};inert.onclick=()=>{throw Error('Inert control was clicked')};</script>`);
const valuesFile = join(workspace, 'values.html');
writeFileSync(valuesFile, `<!doctype html><html id="themeRoot"><meta charset="utf-8"><style>body{font:18px sans-serif}button,input,textarea,select{padding:12px}</style>
<button id="themeToggle">Toggle theme</button><input id="actual" value="real native"><textarea id="notes">real notes</textarea><select id="choice"><option value="real selection">Real selection</option></select>
<script>
document.documentElement.dataset.theme=localStorage.getItem('theme')||'dark';
themeToggle.onclick=()=>{const theme=document.documentElement.dataset.theme==='dark'?'light':'dark';document.documentElement.dataset.theme=theme;localStorage.setItem('theme',theme)};
document.documentElement.setAttribute('value','light');document.documentElement.value='light';
Object.defineProperty(document.getElementById('actual'),'value',{get:()=> 'fabricated own value'});
for(const type of [HTMLInputElement,HTMLTextAreaElement,HTMLSelectElement]) Object.defineProperty(type.prototype,'value',{get:()=> 'fabricated prototype value'});
</script></html>`);
// Fields with no typed form. The slider counts the events it receives, so one fill is seen to be one move.
const fillFile = join(workspace, 'fill.html');
writeFileSync(fillFile, `<!doctype html><meta charset="utf-8"><style>body{font:18px sans-serif}input,button{padding:12px}</style>
<input id="level" type="range" min="0" max="100" value="50"><output id="shown">50</output><output id="events">0/0</output>
<input id="day" type="date"><input id="tint" type="color" value="#000000"><input id="agree" type="checkbox"><button id="reset">Reset</button>
<script>let inputs=0,changes=0;const level=document.getElementById('level');
level.addEventListener('input',()=>{inputs++;shown.textContent=level.value;events.textContent=inputs+'/'+changes});
level.addEventListener('change',()=>{changes++;events.textContent=inputs+'/'+changes});
reset.onclick=()=>{level.value=50;shown.textContent='50'};</script>`);
const motionFile = join(workspace, 'motion.html');
writeFileSync(motionFile, `<!doctype html><meta charset="utf-8"><style>
button{padding:12px}#drawer{position:fixed;top:100px;left:400px;transform:translateX(280px);transition:transform .32s ease}
#drawer.open{transform:none}#increment{width:30px;padding:0;height:30px}
</style><button id="open">Open</button><section id="drawer"><button id="increment">+</button></section><input id="result" readonly>
<script>
let clicks=Number(localStorage.getItem('clicks')||0), moving=Number(localStorage.getItem('moving')||0);
const update=()=>{result.value=clicks+'/'+moving;localStorage.setItem('clicks',clicks);localStorage.setItem('moving',moving)};update();
document.getElementById('open').onclick=()=>drawer.classList.add('open');
increment.onpointerdown=()=>{if(drawer.getAnimations().some(a=>a.playState==='running'))moving++;update()};
increment.onclick=()=>{clicks++;update()};
</script>`);
const unstableFile = join(workspace, 'unstable.html');
writeFileSync(unstableFile, `<!doctype html><meta charset="utf-8"><style>
@keyframes move{from{transform:translateX(0)}to{transform:translateX(400px)}}
#moving{position:absolute;top:100px;left:100px;animation:move 2s linear infinite alternate}
</style><button id="moving">Moving</button><script>moving.onpointerdown=()=>console.error('Unexpected input on unstable target');</script>`);
const replacingFile = join(workspace, 'replacing.html');
writeFileSync(replacingFile, `<!doctype html><meta charset="utf-8"><div id="host"><button id="moving">Replacing</button></div>
<script>document.addEventListener('pointerdown',()=>console.error('Unexpected input on unstable target'));setInterval(()=>{host.firstChild.replaceWith(host.firstChild.cloneNode(true))},10);</script>`);
const launcher = join(output, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.setPath('userData',${JSON.stringify(profile)});app.on('window-all-closed',()=>{});app.whenReady().then(async()=>{globalThis.verify=(await import(${JSON.stringify(pathToFileURL(join(root, 'electron/html-verifier.js')).href)})).verifyHtml;});`);
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|AGENT_|TYPESAFE_)/i.test(key)) delete env[key];
const app = await _electron.launch({ executablePath: electron, args: [launcher], cwd: launchFolder(profile), env, timeout: 30000 });
const proof = { actualElectron: true, windowsHidden: true, nativeInput: 'CDP only', cases: [], passed: false };
const run = async (name, steps, assertion, expectedPass, page = file) => {
  const result = await app.evaluate(async (_, input) => {
    while (!globalThis.verify) await new Promise(resolve => setTimeout(resolve, 10));
    return globalThis.verify(input);
  }, { file: page, root: workspace, steps, assertions: [assertion] });
  proof.cases.push({ name, result });
  assert.equal(result.passed, expectedPass, `${name}: ${result.errors.join('; ')}`);
  return result;
};
try {
  const actions = [{ action: 'click', selector: '#open' }, ...Array.from({ length: 4 }, () => ({ action: 'click', selector: '#increment' })), { action: 'reload' }, { action: 'click', selector: '#open' }];
  const counted = await run('four actual increments survive reload', actions, { assertion: 'text_contains', selector: '#count', expected: '4' }, true);
  assert.equal(counted.completedSteps, 7);
  assert.equal(counted.assertions[0].heldBeforeSteps, undefined, 'the count was not 4 before the steps');
  // A check that is true on the fresh page too passes, and says that it proves nothing about its steps.
  const weak = await run('a passing check that was already true before its steps says so', [{ action: 'click', selector: '#open' }, { action: 'click', selector: '#increment' }],
    { assertion: 'text_contains', selector: 'body', expected: 'Save' }, true);
  assert.equal(weak.assertions[0].heldBeforeSteps, true);
  const strong = await run('the same steps with an assertion only they make true', [{ action: 'click', selector: '#open' }, { action: 'click', selector: '#increment' }],
    { assertion: 'text_contains', selector: '#count', expected: '1' }, true);
  assert.equal(strong.assertions[0].heldBeforeSteps, undefined);
  // A round trip ends where the fresh page started, and a control made it so: the cart was open before Close was
  // clicked. "End, Reset, read the default" was refused as proof of a Reset button (live run of 2026-11-20, finding 1).
  const roundTrip = await run('a round trip back to the starting state is made true by its last step', [{ action: 'click', selector: '#open' }, { action: 'click', selector: '#close' }],
    { assertion: 'hidden', selector: '#cart' }, true);
  assert.equal(roundTrip.assertions[0].heldBeforeSteps, undefined, 'the cart was not hidden before Close was clicked');
  // The same starting state brought back by the verifier's own reload is not the page answering a control.
  const reloaded = await run('a reload that brings the starting state back says nothing about the controls', [{ action: 'click', selector: '#open' }, { action: 'reload' }],
    { assertion: 'hidden', selector: '#cart' }, true);
  assert.equal(reloaded.assertions[0].heldBeforeSteps, true);
  // True at every look, the one between the two clicks included.
  const unmoved = await run('an assertion no step ever made false says so', [{ action: 'click', selector: '#open' }, { action: 'click', selector: '#close' }],
    { assertion: 'text_contains', selector: 'body', expected: 'Save' }, true);
  assert.equal(unmoved.assertions[0].heldBeforeSteps, true);
  // Steps the verifier carries out itself, and what the session records, are not compared with the fresh page.
  const resized = await run('a viewport step is the verifier\'s own', [{ action: 'viewport', width: 400, height: 700 }], { assertion: 'visible', selector: '#open' }, true);
  assert.equal(resized.assertions[0].heldBeforeSteps, undefined);
  const quiet = await run('no console errors during the steps is the point of that check', [{ action: 'click', selector: '#open' }], { assertion: 'no_console_errors' }, true);
  assert.equal(quiet.assertions[0].heldBeforeSteps, undefined);
  await run('separate check gets empty storage', [{ action: 'click', selector: '#open' }], { assertion: 'text_contains', selector: '#count', expected: '0' }, true);
  await run('typed value survives save and reload', [{ action: 'fill', selector: '#name', value: 'Night shift' }, { action: 'click', selector: '#save' }, { action: 'reload' }], { assertion: 'text_contains', selector: '#saved', expected: 'Night shift' }, true);
  await run('actual input value', [{ action: 'fill', selector: '#name', value: 'Relay' }], { assertion: 'value', selector: '#name', expected: 'Relay' }, true);
  await run('a number input is filled like a text one', [{ action: 'fill', selector: '#depth', value: '120' }], { assertion: 'value', selector: '#depth', expected: '120' }, true);
  // fill means in a check what it means in the browser tool: a slider, a date and a colour take a value at once.
  // A check that filled a slider was refused, and its rewrite into three ArrowUps kept the values of one move of 3:
  // the worker then changed a correct page to pass it (live run of 2026-11-24).
  const moved = await run('a slider is filled in one move and the page reacts', [{ action: 'fill', selector: '#level', value: '53' }],
    { assertion: 'text_equals', selector: '#shown', expected: '53' }, true, fillFile);
  assert.equal(moved.assertions[0].heldBeforeSteps, undefined, 'the page showed 50 before the slider was filled');
  await run('one fill of a slider is one input and one change event', [{ action: 'fill', selector: '#level', value: '53' }],
    { assertion: 'text_equals', selector: '#events', expected: '1/1' }, true, fillFile);
  const back = await run('a filled slider and Reset are a round trip', [{ action: 'fill', selector: '#level', value: '80' }, { action: 'click', selector: '#reset' }],
    { assertion: 'value', selector: '#level', expected: '50' }, true, fillFile);
  assert.equal(back.assertions[0].heldBeforeSteps, undefined, 'the slider was at 80 before Reset was clicked');
  await run('a date takes its value in the form the field expects', [{ action: 'fill', selector: '#day', value: '2026-09-30' }],
    { assertion: 'value', selector: '#day', expected: '2026-09-30' }, true, fillFile);
  await run('a colour takes its value', [{ action: 'fill', selector: '#tint', value: '#3366ff' }],
    { assertion: 'value', selector: '#tint', expected: '#3366ff' }, true, fillFile);
  const misformed = await run('a date in another form is refused with its cause', [{ action: 'fill', selector: '#day', value: '30.9.2026' }],
    { assertion: 'value', selector: '#day', expected: '30.9.2026' }, false, fillFile);
  assert.equal(misformed.completedSteps, 0); assert.match(misformed.errors.join('; '), /the date input did not take "30\.9\.2026"/);
  const unfillable = await run('a checkbox takes no value', [{ action: 'fill', selector: '#agree', value: 'yes' }],
    { assertion: 'value', selector: '#agree', expected: 'yes' }, false, fillFile);
  assert.equal(unfillable.completedSteps, 0); assert.match(unfillable.errors.join('; '), /fill requires an editable text, number, date, colour or range input, or a textarea/);
  await run('close hides previously open drawer', [{ action: 'click', selector: '#open' }, { action: 'click', selector: '#close' }], { assertion: 'hidden', selector: '#cart' }, true);
  for (let attempt = 0; attempt < 8; attempt++) {
    const motion = await run(`animated drawer receives exactly two settled clicks ${attempt + 1}`,
      [{ action: 'click', selector: '#open' }, { action: 'click', selector: '#increment' }, { action: 'click', selector: '#increment' }, { action: 'reload' }],
      { assertion: 'value', selector: '#result', expected: '2/0' }, true, motionFile);
    assert.equal(motion.completedSteps, 4);
  }
  for (const [name, page] of [['moving', unstableFile], ['replaced', replacingFile]]) {
    const unstable = await run(`never dispatch input to a continuously ${name} target`, [{ action: 'click', selector: '#moving' }],
      { assertion: 'visible', selector: 'body' }, false, page);
    assert.equal(unstable.completedSteps, 0);
    assert.ok(unstable.errors.some(error => error.includes('still moving or changing')));
    assert.ok(unstable.errors.every(error => !error.includes('Unexpected input')));
  }
  await run('incorrect predicate fails', [], { assertion: 'value', selector: '#name', expected: 'fabricated' }, false);
  const fakeRoot = await run('html value expando and attribute cannot pass through an ID selector', [], { assertion: 'value', selector: '#themeRoot', expected: 'light' }, false, valuesFile);
  assert.equal(fakeRoot.assertions[0].elements[0].nativeFormValue, false);
  assert.equal(fakeRoot.assertions[0].elements[0].value, null);
  assert.match(fakeRoot.assertions[0].detail, /not a native input/);
  await run('input own value cannot fake native evidence', [], { assertion: 'value', selector: '#actual', expected: 'fabricated own value' }, false, valuesFile);
  await run('input native value survives own and prototype shadows', [], { assertion: 'value', selector: '#actual', expected: 'real native' }, true, valuesFile);
  await run('textarea native value survives prototype replacement', [], { assertion: 'value', selector: '#notes', expected: 'real notes' }, true, valuesFile);
  await run('select native value survives prototype replacement', [], { assertion: 'value', selector: '#choice', expected: 'real selection' }, true, valuesFile);
  await run('visible attribute selector proves actual theme after toggle and reload', [{ action: 'click', selector: '#themeToggle' }, { action: 'reload' }], { assertion: 'visible', selector: 'html[data-theme="light"]' }, true, valuesFile);
  for (const selector of ['#covered', '#inert', '#hidden']) {
    const blocked = await run(`refuse ${selector}`, [{ action: 'click', selector }], { assertion: 'visible', selector: 'body' }, false);
    assert.equal(blocked.completedSteps, 0);
  }
  const cleanup = await app.evaluate(async ({ BrowserWindow }, input) => {
    const controller = new AbortController();
    const pending = globalThis.verify(input, controller.signal);
    setTimeout(() => controller.abort(new Error('Native scenario Stop')), 50);
    const result = await pending;
    return { cancelled: result.cancelled, passed: result.passed, settled: result.terminationProof?.viewDestroyed, windows: BrowserWindow.getAllWindows().length };
  }, { file, root: workspace, steps: Array.from({ length: 20 }, () => ({ action: 'reload' })), assertions: [{ assertion: 'visible', selector: 'body' }] });
  assert.deepEqual(cleanup, { cancelled: true, passed: false, settled: true, windows: 0 }); proof.cases.push({ name: 'Stop closes actual verifier window', cleanup });
  const actionCleanup = await app.evaluate(async ({ BrowserWindow }, input) => {
    const controller = new AbortController();
    const pending = globalThis.verify(input, controller.signal);
    setTimeout(() => controller.abort(new Error('Stop while waiting for stable target')), 500);
    const result = await pending;
    return { cancelled: result.cancelled, passed: result.passed, settled: result.terminationProof?.viewDestroyed, windows: BrowserWindow.getAllWindows().length };
  }, { file: unstableFile, root: workspace, steps: [{ action: 'click', selector: '#moving' }], assertions: [] });
  assert.deepEqual(actionCleanup, { cancelled: true, passed: false, settled: true, windows: 0 }); proof.cases.push({ name: 'Stop interrupts target stability wait', cleanup: actionCleanup });
  // Whole-page text: what a visitor can read, on a page whose <body> has no height of its own (audit 2026-11-11).
  const sceneFile = join(workspace, 'scene.html');
  writeFileSync(sceneFile, `<!doctype html><meta charset="utf-8"><style>html,body{margin:0}canvas{position:fixed;inset:0;width:100%;height:100%}#hud{position:fixed;top:8px;left:8px}</style>
<canvas id="ocean"></canvas><div id="hud">Depth 0 m</div><p style="display:none">Secret hidden words</p><span style="visibility:hidden">Invisible words</span>
<script>const label = "OnlyInScript"; const bad = Number("x"); /* NaN undefined */</script>`);
  const body = (assertion, expected) => ({ assertion, selector: 'body', expected });
  await run('whole-page text is found although body has no height', [], body('text_contains', 'Depth 0 m'), true, sceneFile);
  await run('a word that only stands in a script is not on the page', [], body('text_contains', 'OnlyInScript'), false, sceneFile);
  await run('text hidden with display:none is not on the page', [], body('text_contains', 'Secret hidden words'), false, sceneFile);
  await run('text hidden with visibility:hidden is not on the page', [], body('text_contains', 'Invisible words'), false, sceneFile);
  await run('script source does not make a forbidden word appear', [], body('text_not_contains', 'NaN'), true, sceneFile);
  // The text of an element is the text the page shows (live run 2026-11-12: a heading in capitals through CSS failed
  // a check for the word in capitals, and the page's source was rewritten to satisfy the verifier).
  const shownFile = join(workspace, 'shown.html');
  writeFileSync(shownFile, `<!doctype html><meta charset="utf-8"><style>h2,button{text-transform:uppercase}.row{display:flex;gap:8px}.off{display:none}</style>
<h2>Active Mission Profile</h2><button id="storm">Simulate solar storm</button>
<div class="row"><span>Unallocated Reserve</span><span>6%</span></div>
<p id="objective">Hold the dome
      through the night</p>
<div class="off"><em id="folded">Folded away</em></div>
<svg width="160" height="30"><text id="gauge" x="0" y="20">42 percent</text></svg>`);
  await run('a heading shown in capitals by CSS says what the visitor reads', [], body('text_contains', 'ACTIVE MISSION PROFILE'), true, shownFile);
  await run('a button shown in capitals has exactly the shown text', [],
    { assertion: 'text_equals', selector: '#storm', expected: 'SIMULATE SOLAR STORM' }, true, shownFile);
  const asWritten = await run('the words in the letter case of the source are not what the page shows', [],
    body('text_contains', 'Active Mission Profile'), false, shownFile);
  assert.match(asWritten.assertions[0].detail, /the page shows it as "ACTIVE MISSION PROFILE"/);
  await run('capitals the page does not show are not on the page', [], body('text_not_contains', 'Active Mission'), true, shownFile);
  await run('words in neighbouring boxes read as one line', [], body('text_contains', 'Unallocated Reserve 6%'), true, shownFile);
  await run('a line break in the source is a space on the page', [],
    { assertion: 'text_contains', selector: '#objective', expected: 'Hold the dome through the night' }, true, shownFile);
  await run('an element inside a folded part has no text to read', [],
    { assertion: 'text_not_contains', selector: '#folded', expected: 'Folded' }, true, shownFile);
  await run('the text of an SVG element is read', [], { assertion: 'text_contains', selector: '#gauge', expected: '42 percent' }, true, shownFile);
  // press: every key a step may name reaches the page as that key, trusted, and Tab moves the focus as a visitor's would.
  const keysFile = join(workspace, 'keys.html');
  writeFileSync(keysFile, `<!doctype html><meta charset="utf-8"><input id="field"><button id="after">After</button><output id="keys"></output><output id="trusted"></output>
<script>const seen=[];document.addEventListener('keydown',e=>{seen.push((e.shiftKey?'Shift+':'')+(e.key===' '?'Space':e.key)+':'+e.code);keys.textContent=seen.join(' ');trusted.textContent=String(e.isTrusted)},true);</script>`);
  const pressed = ['Escape', 'Enter', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Tab', 'Shift+Tab'];
  const pressing = [{ action: 'focus', selector: '#field' }, ...pressed.map(key => ({ action: 'press', key }))];
  await run('each key of a press step arrives as that key', pressing,
    { assertion: 'text_equals', selector: '#keys', expected: 'Escape:Escape Enter:Enter Space:Space ArrowUp:ArrowUp ArrowDown:ArrowDown ArrowLeft:ArrowLeft ArrowRight:ArrowRight Home:Home End:End PageUp:PageUp PageDown:PageDown Tab:Tab Shift+Tab:Tab' }, true, keysFile);
  await run('pressed keys are trusted input', pressing, { assertion: 'text_equals', selector: '#trusted', expected: 'true' }, true, keysFile);
  await run('Tab and Shift+Tab move the focus there and back', pressing, { assertion: 'focused', selector: '#field' }, true, keysFile);
  // A slider moves as it does under a keyboard user's keys (live test 2026-11-13: without arrows the coordinator had
  // numeric inputs added to the page only to be able to check it).
  const sliderFile = join(workspace, 'slider.html');
  writeFileSync(sliderFile, `<!doctype html><meta charset="utf-8"><label>Habitat <input id="power" type="range" min="0" max="50" value="40"></label><output id="shown">40</output>
<script>power.oninput=()=>shown.textContent=power.value;</script>`);
  const slide = keys => [{ action: 'focus', selector: '#power' }, ...keys.map(key => ({ action: 'press', key }))];
  await run('arrow keys move a slider by its step', slide(['ArrowUp', 'ArrowUp', 'ArrowRight', 'ArrowDown']), { assertion: 'value', selector: '#power', expected: '42' }, true, sliderFile);
  await run('the page sees the slider move', slide(['ArrowUp', 'ArrowLeft', 'ArrowLeft']), { assertion: 'text_equals', selector: '#shown', expected: '39' }, true, sliderFile);
  await run('End and Home take a slider to its ends', slide(['End', 'Home', 'ArrowRight']), { assertion: 'value', selector: '#power', expected: '1' }, true, sliderFile);
  await run('a slider at its top does not pass its maximum', slide(['End', 'ArrowUp', 'PageUp']), { assertion: 'value', selector: '#power', expected: '50' }, true, sliderFile);
  // The same native observations also pass through the actual saved contract,
  // verifyTask, per-scenario cache and artifact-version evidence path.
  Object.assign(process.env, { SPARK_CHAT_DB: join(profile, 'acceptance.db'), AGENT_WORKSPACE: workspace,
    SPARK_AGENT_HOME: join(profile, 'agent'), SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'),
    SPARK_DEFAULT_TEAM: 'presets', SPARK_MCP_HIDDEN: '*', LLM_TEST_URL: 'http://127.0.0.1:1/v1' });
  const db = await import('../lib/storage/db.ts'), { beginRun } = await import('../lib/agent/runs.ts');
  const { executeTool } = await import('../lib/tools/tools.ts'), { verifyTask } = await import('../lib/review/verification.ts');
  const conversation = db.createConversation('Native acceptance integration'), entry = beginRun(conversation.id, workspace, 'test', 'unused');
  let verifierCalls = 0;
  globalThis.__sparkChatVerifyHtml = async input => { verifierCalls++; return app.evaluate(async (_, input) => globalThis.verify(input), input); };
  try {
    const checks = [
      { kind: 'browser', target: 'index.html', assertion: 'text_contains', selector: '#count', expected: '4', steps: actions, description: 'Cart count persists' },
      { kind: 'browser', target: 'index.html', assertion: 'visible', selector: '#cart', steps: actions, description: 'Reopened cart visible' },
      { kind: 'browser', target: 'index.html', assertion: 'hidden', selector: '#cart', description: 'Fresh page starts closed' },
    ];
    await executeTool('set_task_contract', { objective: 'Verify actual cart persistence',
      requirements: [{ requirement: 'Four increments survive reload and reopening', kind: 'behavior', checks }] },
      { conversationId: conversation.id, runId: entry.run.id, workspace, signal: entry.controller.signal });
    const result = await verifyTask(conversation.id, workspace, entry.controller.signal, undefined, entry.run.id);
    assert.equal(result.passed, true, JSON.stringify(result.results.filter(item => !item.passed)));
    assert.equal(verifierCalls, 2, 'same steps share a page; fresh-load check uses a separate page');
    assert.equal(result.results[0].evidence.execution.setupActions, 7);
    assert.equal(result.results[2].evidence.execution.setupActions, 0);
    proof.cases.push({ name: 'saved contract/native verifier/versioned evidence', verifierCalls, result });
    db.closeDb();
    assert.deepEqual(db.getAgentState(conversation.id).contract.checks.map(check => check.steps ?? []), checks.map(check => check.steps ?? []), 'scenario survives real SQLite reopen');
    proof.cases.push({ name: 'contract survives SQLite reopen', passed: true });
  } finally { db.finishRun(entry.run.id, 'stopped'); entry.dispose(); db.closeDb(); delete globalThis.__sparkChatVerifyHtml; }
  proof.passed = true;
} finally {
  await app.close(); writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2)); console.log(JSON.stringify({ output, passed: proof.passed, cases: proof.cases.length }));
}
