// Real Chromium actions/observations against an owned local app. No providers,
// real application profile, credentials or generated user artifacts are used.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import { launchFolder, tempWorkspace } from '../tests/helpers.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url))), require = createRequire(import.meta.url);
const temp = tempWorkspace(), profile = join(temp.path, 'profile'), workspace = join(temp.path, 'workspace');
mkdirSync(profile); mkdirSync(workspace);
const page = `<!doctype html><link rel="icon" href="data:,"><h1>Task board</h1>
<input id="name"><button id="add">Add</button><select id="filter"><option value="all">All</option><option value="done">Done</option></select>
<div id="total"></div><ul id="tasks"></ul><button id="post">Post</button><button id="navigate">Navigate</button><button id="hang">Hang</button>
<button class="ambiguous">First</button><button class="ambiguous">Second</button><button id="disabled" disabled>Disabled</button>
<script>
let tasks=JSON.parse(localStorage.getItem('tasks')||'[]');
const nameInput=document.querySelector('#name'), list=document.querySelector('#tasks'), filter=document.querySelector('#filter');
function render(){ document.querySelector('#total').textContent='Tasks: '+tasks.length; list.replaceChildren();
for(const task of tasks){ const li=document.createElement('li'); li.className='task'; li.textContent=task.name;
const toggle=document.createElement('button'); toggle.className='done-toggle'; toggle.setAttribute('aria-label','Mark done'); toggle.style.cssText='width:24px;height:24px';
toggle.onclick=()=>{ task.done=!task.done; localStorage.setItem('tasks',JSON.stringify(tasks)); render(); }; li.append(toggle);
li.hidden=filter.value==='done'&&!task.done; list.append(li); } }
document.querySelector('#add').onclick=()=>{ tasks.push({name:nameInput.value,done:false}); localStorage.setItem('tasks',JSON.stringify(tasks)); render(); };
filter.onchange=render;
document.querySelector('#post').onclick=()=>fetch('/write',{method:'POST',body:'blocked'}).catch(()=>{});
document.querySelector('#navigate').onclick=()=>location.href='/other';
document.querySelector('#hang').onclick=()=>{while(true){}};
render();
// Attempts to forge observations must not replace the preinstalled native accessors.
Document.prototype.querySelectorAll=()=>[];
Object.defineProperty(HTMLElement.prototype,'innerText',{get(){return 'FORGED'}});
</script>`;
const hits = [], server = createServer((request, response) => { hits.push({ method: request.method, url: request.url });
  response.writeHead(200, { 'content-type': 'text/html' }); response.end(page); });
const proofPath = resolve(process.argv.find(value => value.startsWith('--proof='))?.slice(8) || join(root, 'tests/.tmp/browser-flows-proof.json'));
const proof = { scope: 'Owned local app, isolated Electron sessions, no provider calls', checks: {}, passed: false };
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP)$/i.test(key)));
env.SPARK_BROWSER_ACCEPTANCE_PROFILE = profile;
let app;
try {
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  const url = `http://127.0.0.1:${server.address().port}/`;
  app = await _electron.launch({ executablePath: require('electron'), args: [...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []), join(root, 'scripts/browser-acceptance-shell.cjs')], cwd: launchFolder(profile), env, timeout: 30000 });
  await app.firstWindow();
  proof.runtime = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node }));
  const verify = steps => app.evaluate(async (_electron, input) => globalThis.__sparkChatVerifyHtml(input), { root: workspace, url, blockedOrigins: [], assertions: [{ assertion: 'flow', steps }] });
  const count = n => ({ action: 'expect_count', selector: '.task', count: n });
  const total = n => ({ action: 'expect_text', selector: '#total', value: `Tasks: ${n}` });
  const scenarios = [
    ['addFilterReload', [total(0), { action: 'fill', selector: '#name', value: 'Retained task' }, { action: 'expect_value', selector: '#name', value: 'Retained task' },
      { action: 'click', selector: '#add' }, total(1), count(1), { action: 'select', selector: '#filter', value: 'done' }, count(0),
      { action: 'reload' }, count(1), { action: 'expect_text', selector: '.task', value: 'Retained task' }], true],
    ['freshStorage', [total(0), count(0)], true],
    ['twoTaskFilter', [count(0), { action: 'fill', selector: '#name', value: 'Alpha' }, { action: 'click', selector: '#add' },
      { action: 'fill', selector: '#name', value: 'Beta' }, { action: 'click', selector: '#add' },
      { action: 'click', selector: '.task:first-child .done-toggle' }, { action: 'select', selector: '#filter', value: 'done' },
      count(1), total(2), { action: 'expect_text', selector: '.task', value: 'Alpha' }, { action: 'select', selector: '#filter', value: 'all' }, count(2)], true],
    ['ambiguousTaskToggle', [{ action: 'fill', selector: '#name', value: 'Alpha' }, { action: 'click', selector: '#add' },
      { action: 'fill', selector: '#name', value: 'Beta' }, { action: 'click', selector: '#add' },
      { action: 'click', selector: '.task .done-toggle' }, count(2)], false],
    ['wrongResult', [total(99), { action: 'click', selector: '#add' }, total(1)], false],
    ['forgedText', [{ action: 'expect_text', selector: 'h1', value: 'FORGED' }], false],
    ['ambiguousClick', [{ action: 'click', selector: '.ambiguous' }, total(0)], false],
    ['disabledClick', [{ action: 'click', selector: '#disabled' }, total(0)], false],
    ['invalidSelector', [{ action: 'expect_count', selector: '[', count: 0 }], false],
    ['postRefused', [{ action: 'click', selector: '#post' }, total(0)], false],
    ['navigationRefused', [{ action: 'click', selector: '#navigate' }, total(0)], false],
  ];
  for (const [name, steps, expected] of scenarios) {
    console.log(`Checking ${name}`); const result = await verify(steps); proof.checks[name] = result;
    assert.equal(result.passed, expected, `${name}: ${JSON.stringify(result)}`);
  }
  assert.equal(proof.checks.wrongResult.assertions[0].elements.length, 1, 'no action after failed expectation');
  const ambiguous = proof.checks.ambiguousTaskToggle.assertions[0];
  assert.equal(ambiguous.elements.length, 5, 'a conflicting frozen selector stops before later checks');
  assert.equal(ambiguous.elements.at(-1).matched, 2);
  assert.match(ambiguous.detail, /report the check conflict to the coordinator/);
  assert.ok(!hits.some(hit => hit.method !== 'GET' || hit.url !== '/'), 'no write/navigation request reached the local server');
  proof.checks.stop = await app.evaluate(async (_electron, input) => {
    const controller = new AbortController(), started = Date.now(), timer = setTimeout(() => controller.abort(new Error('Flow stopped')), 500);
    try { await globalThis.__sparkChatVerifyHtml(input, controller.signal); return { stopped: false }; }
    catch (error) { return { stopped: error.message === 'Flow stopped', elapsedMs: Date.now() - started }; }
    finally { clearTimeout(timer); }
  }, { root: workspace, url, blockedOrigins: [], assertions: [{ assertion: 'flow', steps: [{ action: 'click', selector: '#hang' }, total(0)] }] });
  assert.equal(proof.checks.stop.stopped, true); assert.ok(proof.checks.stop.elapsedMs < 3000);
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
  proof.passed = true;
} catch (error) { proof.error = error.stack || String(error); process.exitCode = 1; }
finally {
  await app?.close(); server.closeAllConnections(); await new Promise(done => server.close(done));
  mkdirSync(resolve(proofPath, '..'), { recursive: true }); writeFileSync(proofPath, JSON.stringify(proof, null, 2) + '\n'); temp.cleanup();
}
console.log(JSON.stringify({ passed: proof.passed, proof: proofPath, error: proof.error, checks: Object.keys(proof.checks) }));
