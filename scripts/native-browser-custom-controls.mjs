import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electron from 'electron';
import { _electron } from 'playwright';
import { launchFolder } from '../tests/helpers.mjs';

// Actual isolated-world snapshots and trusted Chromium input, including an
// optional unchanged copy of the user's reported project. No OS pointer input.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const output = join(root, 'tests/.tmp', `native-browser-custom-${Date.now()}`);
const workspace = join(output, 'workspace'), profile = join(output, 'profile');
mkdirSync(workspace, { recursive: true }); mkdirSync(profile);
const original = process.argv[2];
if (original) copyFileSync(resolve(original), join(workspace, 'stavspis.html'));
writeFileSync(join(workspace, 'custom.html'), `<!doctype html><meta charset="utf-8"><title>Custom controls</title>
<style>body{font:20px sans-serif}a,.pointer{cursor:pointer;display:block;padding:12px}.hidden{display:none}</style>
<a id="property">Open project</a><a id="listener">Open checklist</a>
<div class="pointer" id="delegated"><strong>Delegated control</strong></div>
<a id="hidden" class="hidden">Hidden control</a><div inert><a>Inert control</a></div>
<button id="replace">Replace project</button><pre id="result">Ready</pre>
<script>
property.onclick=()=>result.textContent='Project opened';
listener.addEventListener('click',()=>result.textContent='Checklist opened');
document.body.addEventListener('click',e=>{if(e.target.closest('#delegated'))result.textContent='Delegated opened'});
replace.onclick=()=>{property.outerHTML='<a id="property">Replacement project</a>';document.getElementById('property').onclick=()=>result.textContent='Replacement opened'};
</script>`);
const launcher = join(output, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.setPath('userData',${JSON.stringify(profile)});app.on('window-all-closed',()=>{});app.whenReady().then(async()=>{globalThis.browser=(await import(${JSON.stringify(pathToFileURL(join(root, 'electron/browser-sessions.js')).href)})).installAgentBrowser();});`);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|AGENT_|TYPESAFE_)/i.test(key)) delete env[key];
const app = await _electron.launch({ executablePath: electron, args: [launcher], cwd: launchFolder(profile), env, timeout: 30000 });
const proof = { actualElectron: true, passed: false, calls: [] };
const act = async (action, args = {}) => {
  const result = await app.evaluate(async (_, request) => {
    const until = Date.now() + 10000;
    while (!globalThis.browser && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20));
    return globalThis.browser.act(request);
  }, { session: 'custom', action, ...args });
  proof.calls.push({ action, ...args, result }); return result;
};
const ref = (result, name) => {
  const found = result.page?.elements.filter(element => element.name === name);
  assert.equal(found?.length, 1, `Exactly one discoverable control: ${name}`);
  return found[0].ref;
};
try {
  let result = await act('open', { url: pathToFileURL(join(workspace, 'custom.html')).href, root: workspace });
  assert.equal(result.error, undefined);
  const old = ref(result, 'Open project');
  assert.equal(result.page.elements.some(el => /Hidden control|Inert control/.test(el.name)), false);
  for (const [name, outcome] of [['Open project', 'Project opened'], ['Open checklist', 'Checklist opened'], ['Delegated control', 'Delegated opened']]) {
    result = await act('click', { ref: ref(result, name) }); assert.equal(result.error, undefined); assert.ok(result.page.text.includes(outcome));
  }
  result = await act('click', { ref: ref(result, 'Replace project') });
  const replacement = ref(result, 'Replacement project'); assert.notEqual(replacement, old);
  result = await act('click', { ref: old }); assert.match(result.error, /not on the current page/);
  result = await act('click', { ref: replacement }); assert.equal(result.error, undefined); assert.match(result.page.text, /Replacement opened/);
  if (original) {
    result = await act('open', { url: pathToFileURL(join(workspace, 'stavspis.html')).href, root: workspace });
    const nameInput = result.page.elements.find(el => el.role === 'textbox' && /Název/.test(el.name)); assert.ok(nameInput);
    result = await act('type', { ref: nameInput.ref, text: 'Regression project' }); assert.equal(result.error, undefined);
    result = await act('click', { ref: ref(result, 'Založit projekt') }); assert.equal(result.error, undefined);
    result = await act('click', { ref: ref(result, 'Regression project') }); assert.equal(result.error, undefined);
    assert.ok(result.page.elements.some(el => /checklist|položk/i.test(el.name)), 'Project details offer checklist controls');
    proof.originalProjectOpened = true;
  }
  proof.passed = true;
} finally {
  await app.evaluate(async () => globalThis.browser?.closeAll()); await app.close();
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify({ output, passed: proof.passed, originalProjectOpened: proof.originalProjectOpened }));
}
