// Actual Electron verification of a delivered cart and isolated defective copies.
// No model responses, DOM observations, input events or verifier results are mocked.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electron from 'electron';
import { _electron } from 'playwright';
import { launchFolder } from '../tests/helpers.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(process.argv[2] || root);
assert.ok(process.argv[3], 'Pass the delivered AFTER HOURS index.html; it is read, never edited');
const original = resolve(process.argv[3]), html = readFileSync(original, 'utf8');
const hash = value => createHash('sha256').update(value).digest('hex');
const originalHash = hash(readFileSync(original));
const output = join(root, 'tests/.tmp', `native-cart-acceptance-${Date.now()}`);
const workspace = join(output, 'workspace'), profile = join(output, 'profile');
mkdirSync(workspace, { recursive: true }); mkdirSync(profile);
const save = (name, content) => { const path = join(workspace, name + '.html'); writeFileSync(path, content); return path; };
const good = save('delivered', html);
function broken(name, before, after) {
  assert.equal(html.split(before).length, 2, `Fault location is unambiguous: ${name}`);
  return save(name, html.replace(before, after));
}
const badTotal = broken('wrong-total', 'return t;', 'return t + 100;');
const badStorage = broken('lost-storage', 'localStorage.setItem(STORAGE_KEY, JSON.stringify(cart));', '/* save was accidentally removed */');
const badFocus = broken('lost-focus', 'restoreFocus(focus);', '/* focus restoration was accidentally removed */');
const badMobile = broken('mobile-overflow', '</style>', '@media(max-width:400px){body{min-width:900px}}</style>');
const keyboard = save('native-keyboard', `<!doctype html><meta charset="utf-8"><button id="a">First</button><button id="b">Second</button><output id="clicks">0</output><output id="trusted">none</output><div id="amount">  $36.00 <span hidden>obsolete $18.00</span></div><script>let n=0; a.onclick=b.onclick=e=>{clicks.textContent=++n; trusted.textContent=String(e.isTrusted)};</script>`);
const launcher = join(output, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.setPath('userData',${JSON.stringify(profile)});app.on('window-all-closed',()=>{});app.whenReady().then(async()=>{globalThis.verify=(await import(${JSON.stringify(pathToFileURL(join(source,'electron/html-verifier.js')).href)})).verifyHtml;});`);
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|AGENT_|TYPESAFE_)/i.test(key)) delete env[key];
const app = await _electron.launch({ executablePath:electron, args:[launcher], cwd:launchFolder(profile), env, timeout:30000 });
const proof = { actualElectron:true, nativeInput:'isolated CDP only; no OS pointer', source, original, originalHash,
  runtimeHashes:Object.fromEntries(['html-verifier.js','html-verifier-probe.js','browser-acceptance-contract.js'].map(name=>[name,hash(readFileSync(join(source,'electron',name)))])), cases:[], passed:false };
const click = selector => ({action:'click',selector}), focus = selector => ({action:'focus',selector});
const press = key => ({action:'press',key}), reload = {action:'reload'};
const eq = (selector,expected) => ({assertion:'text_equals',selector,expected});
const focused = selector => ({assertion:'focused',selector});
const add = id => click(`.product-card[data-id="${id}"] button`);
const increase = '.qty-increase[data-id="midnight"]', decrease = '.qty-decrease[data-id="midnight"]';
const total = expected => eq('#cart-total',expected), count = expected => eq('#cart-count',expected);
const run = async (name, steps, assertions, file=good, expected=true) => {
  const result = await app.evaluate(async (_,input)=>{
    while(!globalThis.verify) await new Promise(done=>setTimeout(done,10));
    return globalThis.verify(input);
  }, { file,root:workspace,steps,assertions });
  proof.cases.push({ name,file,expected,result });
  console.log(JSON.stringify({name,passed:result.passed,expected,steps:result.completedSteps}));
  assert.equal(result.completedSteps,steps.length,`${name}: all actions must execute: ${result.errors.join('; ')}`);
  assert.equal(result.pagePassed,true,`${name}: failure must be an assertion, not a broken page`);
  assert.equal(result.passed,expected,`${name}: ${result.errors.join('; ')}`);
};
try {
  await run('empty cart badge',[],[eq('#cart-badge','0'),count('0 items')]);
  await run('add exact amount',[add('midnight')],[total('$18.00'),count('1 item')]);
  await run('increase exact amount',[add('midnight'),click(increase)],[total('$36.00'),count('2 items')]);
  await run('decrease exact amount',[add('midnight'),click(increase),click(decrease)],[total('$18.00'),count('1 item')]);
  await run('mixed cart sum 18+20+19',[add('midnight'),add('studio'),add('lastlight')],[total('$57.00'),count('3 items')]);
  await run('remove one product retains other amounts',[add('midnight'),add('studio'),click('.remove-item[data-id="midnight"]')],[total('$20.00'),count('1 item'),{assertion:'hidden',selector:'.cart-line[data-id="midnight"]'}]);
  const populated = [add('midnight'),click(increase),add('studio'),reload];
  await run('populated reload preserves amount and count',populated,[total('$56.00'),count('3 items')]);
  const typing = [add('midnight'),focus(increase),press('Enter'),press('Space')];
  await run('keyboard repeat preserves focus across rerender',typing,[total('$54.00'),count('3 items'),focused(increase)]);
  await run('clear by keyboard restores focus',[add('midnight'),focus('#clear-cart'),press('Enter')],[eq('#cart-badge','0'),count('0 items'),focused('#cart-heading'),{assertion:'hidden',selector:'.cart-line'}]);
  for(const width of [360,390,1280]) {
    const viewport = {action:'viewport',width,height:800};
    await run(`mobile/desktop document overflow ${width}`,[viewport],[{assertion:'no_horizontal_overflow',selector:'html'}]);
    await run(`cart controls fit viewport ${width}`,[viewport,add('midnight'),focus(increase)],[{assertion:'in_view',selector:'.qty-increase, .qty-decrease, .remove-item',minCount:3}]);
    await run(`clear control fits viewport ${width}`,[viewport,add('midnight'),focus('#clear-cart')],[{assertion:'in_view',selector:'#clear-cart'}]);
  }
  await run('focus does not click',[focus('#a')],[eq('#clicks','0'),focused('#a')],keyboard);
  await run('trusted Enter and Space activation',[focus('#a'),press('Enter'),press('Space')],[eq('#clicks','2'),eq('#trusted','true')],keyboard);
  await run('trusted Tab navigation',[focus('#a'),press('Tab')],[focused('#b')],keyboard);
  await run('trusted Shift+Tab navigation',[focus('#b'),press('Shift+Tab')],[focused('#a')],keyboard);
  await run('exact text excludes hidden descendants',[],[eq('#amount','$36.00')],keyboard);
  await run('old currency-only check misses wrong total',[add('midnight')],[{assertion:'text_contains',selector:'#cart-total',expected:'$'}],badTotal);
  await run('exact amount rejects wrong total',[add('midnight')],[total('$18.00')],badTotal,false);
  await run('populated reload rejects lost storage',populated,[count('3 items')],badStorage,false);
  await run('focus assertion rejects lost focus',[add('midnight'),focus(increase),press('Enter')],[focused(increase)],badFocus,false);
  await run('visible title misses mobile overflow',[{action:'viewport',width:360,height:800}],[{assertion:'visible',selector:'h1'}],badMobile);
  await run('overflow assertion rejects broken mobile width',[{action:'viewport',width:360,height:800}],[{assertion:'no_horizontal_overflow',selector:'html'}],badMobile,false);
  await run('wide body cannot conceal page overflow',[{action:'viewport',width:360,height:800}],[{assertion:'no_horizontal_overflow',selector:'body'}],badMobile,false);
  assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().length),0);
  proof.allWindowsDestroyed=true; proof.passed=true;
} finally {
  await app.close(); proof.originalUnchanged=hash(readFileSync(original))===originalHash;
  writeFileSync(join(output,'proof.json'),JSON.stringify(proof,null,2));
  console.log(JSON.stringify({output,passed:proof.passed,cases:proof.cases.length,originalUnchanged:proof.originalUnchanged}));
}
