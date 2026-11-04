import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electron from 'electron';
import { _electron } from 'playwright';
import '../tests/register.mjs';
import { launchFolder } from '../tests/helpers.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(process.argv[2] || root);
const output = join(root, 'tests/.tmp', `native-responsive-verification-${Date.now()}`);
const workspace = join(output, 'workspace'), profile = join(output, 'profile');
mkdirSync(workspace, { recursive: true }); mkdirSync(profile);
const file = join(workspace, 'index.html');
writeFileSync(file, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>
*{box-sizing:border-box}body{margin:0}button{padding:12px}#dialog{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(500px,calc(100vw - 32px));height:240px;background:white;border:1px solid black;border-radius:24px}#close{position:absolute;right:16px;top:16px}#cover{position:fixed;inset:0;background:black;z-index:10}#clipped{position:fixed;left:340px;top:300px;width:100px;height:40px} [hidden]{display:none!important}
</style><button id="open">Open</button><button id="coverIt">Cover</button><section id="dialog" hidden><button id="close">Close</button><input id="keyboard" value="unpressed"></section><aside id="cover" hidden></aside><button id="clipped">Clipped</button><input id="size" readonly>
<script>document.getElementById('open').onclick=()=>dialog.hidden=false;document.getElementById('close').onclick=()=>dialog.hidden=true;coverIt.onclick=()=>{cover.hidden=false};document.addEventListener('keydown',e=>{if(e.key==='Escape'&&e.isTrusted){dialog.hidden=true;keyboard.value='trusted Escape'}});const size=()=>document.getElementById('size').value=innerWidth+'x'+innerHeight;addEventListener('resize',size);size();</script>`);
const launcher = join(output, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.setPath('userData',${JSON.stringify(profile)});app.on('window-all-closed',()=>{});app.whenReady().then(async()=>{globalThis.verify=(await import(${JSON.stringify(pathToFileURL(join(source, 'electron/html-verifier.js')).href)})).verifyHtml;});`);
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|AGENT_|TYPESAFE_)/i.test(key)) delete env[key];
const app = await _electron.launch({ executablePath: electron, args: [launcher], cwd: launchFolder(profile), env, timeout: 30000 });
const proof = { source, actualElectron: true, nativeInput: 'isolated CDP only', cases: [], passed: false,
  files: Object.fromEntries(['html-verifier.js','html-verifier-probe.js','browser-acceptance-contract.js'].map(name=>[name,createHash('sha256').update(readFileSync(join(source,'electron',name))).digest('hex')])) };
const run = async (name, steps, assertions, expected = true, targetFile = file, targetRoot = workspace) => {
  const result = await app.evaluate(async (_, input) => {
    while (!globalThis.verify) await new Promise(resolve=>setTimeout(resolve,10));
    return globalThis.verify(input);
  }, { file: targetFile, root: targetRoot, steps, assertions });
  proof.cases.push({ name, result });
  assert.equal(result.passed, expected, `${name}: ${result.errors.join('; ')}`);
  assert.equal(result.completedSteps, steps.length, name);
  return result;
};
try {
  for (const width of [1280,360]) {
    const viewport = { action:'viewport', width, height:800 }, open = { action:'click',selector:'#open' };
    const observed = await run(`dialog bounds and unobscured Close at ${width}`, [viewport,open], [{assertion:'in_view',selector:'#dialog, #close',minCount:2}]);
    assert.ok(observed.assertions[0].elements.every(e=>e.viewport.width===width && e.viewport.height===800 && e.sampledPoints===5));
    await run(`viewport survives reload at ${width}`, [viewport,{action:'reload'}], [{assertion:'value',selector:'#size',expected:`${width}x800`}]);
    await run(`trusted Escape closes at ${width}`, [viewport,open,{action:'press',key:'Escape'}], [{assertion:'hidden',selector:'#dialog'}]);
    await run(`native pointer Close at ${width}`, [viewport,open,{action:'click',selector:'#close'}], [{assertion:'hidden',selector:'#dialog'}]);
  }
  await run('clipped control must fail', [{action:'viewport',width:360,height:800}], [{assertion:'in_view',selector:'#clipped'}], false);
  await run('covered dialog must fail', [{action:'click',selector:'#open'},{action:'click',selector:'#coverIt'}], [{assertion:'in_view',selector:'#dialog, #close',minCount:2}], false);
  await run('prior open cannot leak into a fresh check', [], [{assertion:'hidden',selector:'#dialog'}]);
  const windows = await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length);
  assert.equal(windows,0); proof.allWindowsDestroyed = true;
  proof.passed = true;
} finally {
  await app.close(); writeFileSync(join(output,'proof.json'),JSON.stringify(proof,null,2));
  console.log(JSON.stringify({output,passed:proof.passed,cases:proof.cases.length}));
}
