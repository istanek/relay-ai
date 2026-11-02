import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron } from 'playwright';
import { launchFolder } from '../tests/helpers.mjs';

// Actual Chromium, real page actions and storage. The optional recorded page is copied byte-for-byte and never edited.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), require = createRequire(import.meta.url);
const output = join(root, 'tests/.tmp', `browser-viewport-${Date.now()}`), workspace = join(output, 'workspace'), profile = join(output, 'profile');
mkdirSync(workspace, { recursive: true });
const recorded = process.argv.find(value => value.startsWith('--recorded-html='))?.slice('--recorded-html='.length);
const html = recorded ? readFileSync(resolve(recorded)) : Buffer.from(`<!doctype html><html lang="cs"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0}main{display:grid;grid-template-columns:repeat(3,1fr)}@media(max-width:640px){main{grid-template-columns:1fr}}article{height:400px}html[data-theme=light]{background:white}html[data-theme=dark]{background:#111;color:white}</style>
<h1>Káva pro ty, kteří tvoří dlouho do noci.</h1><button id="theme-toggle"></button><button id="cart-reset">Vyprázdnit košík</button><span>🛒</span><span id="cart-count"></span>
<main><article><button class="add-to-cart">Přidat do košíku</button></article><article>Two</article><article>Three</article></main>
<script>let n=Number(localStorage.getItem('c0ffee-cart')||0);let theme=localStorage.getItem('c0ffee-theme')||'dark';const count=document.getElementById('cart-count'),toggle=document.getElementById('theme-toggle');function render(){count.textContent=n;document.documentElement.dataset.theme=theme;toggle.textContent=theme==='dark'?'☀ Světlý režim':'🌙 Tmavý režim';}document.querySelector('.add-to-cart').onclick=()=>{localStorage.setItem('c0ffee-cart',String(++n));render();};document.getElementById('cart-reset').onclick=()=>{n=0;localStorage.setItem('c0ffee-cart','0');render();};toggle.onclick=()=>{theme=theme==='dark'?'light':'dark';localStorage.setItem('c0ffee-theme',theme);render();};render();</script></html>`);
writeFileSync(join(workspace, 'recorded.html'), html);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const proof = { scope: 'Actual private Electron browser, no model calls; CSS viewport resizing, not mobile-device emulation',
  platform: process.platform, arch: process.arch, recorded: recorded ? { path: resolve(recorded), sha256: hash(html), bytes: html.length } : null, checks: {}, passed: false };
let receiverHits = 0;
const receiver = createServer((_request, response) => { receiverHits++; response.end('received'); });
await new Promise(done => receiver.listen(0, '127.0.0.1', done));
writeFileSync(join(workspace, 'resize-effect.html'), `<!doctype html><p>Resize boundary</p><script>addEventListener('resize',()=>fetch('http://viewport-relay.example:${receiver.address().port}/effect',{method:'POST',body:'test'}).catch(()=>{}));</script>`);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP)$/i.test(key)));
env.RELAY_VIEWPORT_TEST_PROFILE = profile;
let app;
try {
  app = await _electron.launch({ executablePath: require('electron'), args: [join(root, 'scripts/browser-viewport-shell.cjs')], cwd: launchFolder(profile), env, timeout: 30000 });
  await app.firstWindow();
  proof.runtime = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome }));
  const act = request => app.evaluate(async (_electron, input) => {
    const result = await globalThis.__sparkChatBrowser.act(input);
    if (result.png) result.png = Buffer.from(result.png).toString('base64');
    return result;
  }, { session: 'viewport-recorded', ...request });
  const open = () => act({ action: 'open', root: workspace, url: pathToFileURL(join(workspace, 'recorded.html')).href });
  const state = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('recorded.html')).webContents.executeJavaScript(`JSON.stringify({width:innerWidth,height:innerHeight,overflow:document.documentElement.scrollWidth>innerWidth,count:document.getElementById('cart-count').textContent,theme:document.documentElement.dataset.theme,columns:getComputedStyle(document.querySelector('.grid')||document.querySelector('main')).gridTemplateColumns})`)).then(JSON.parse);
  const click = (page, name) => { const ref = page.elements.find(item => item.name.includes(name))?.ref; assert.ok(ref, name); return act({ action: 'click', ref }); };
  const untouched = await act({ action: 'viewport', width: 360, height: 800 });
  assert.match(untouched.error, /No page is open/);
  for (const size of [{ width: 239, height: 800 }, { width: 2561, height: 800 }, { width: 360, height: 1601 }, { width: 360 }, { width: 360.5, height: 800 }]) {
    await assert.rejects(act({ action: 'viewport', ...size }), /width|height/);
  }
  proof.checks.validation = true;
  const first = await open(); assert.equal(first.error, undefined);
  const instance = first.instance, stale = first.page.elements[0].ref;
  const mobile = await act({ action: 'viewport', width: 360, height: 800 });
  assert.equal(mobile.error, undefined); assert.deepEqual(mobile.page.viewport, { width: 360, height: 800 }); assert.equal(mobile.instance, instance);
  assert.ok(mobile.page.elements.every(item => !first.page.elements.some(old => old.ref === item.ref)));
  assert.match((await act({ action: 'click', ref: stale })).error, /not on the current page/);
  proof.checks.mobile = await state(); assert.equal(proof.checks.mobile.overflow, false); assert.equal(proof.checks.mobile.columns.trim().split(/\s+/).length, 1);
  let reply = await click(mobile.page, 'Přidat do košíku');
  reply = await click(reply.page, 'Přidat do košíku');
  await click(reply.page, 'Světlý režim');
  const before = await state(); assert.equal(before.count, '2'); assert.equal(before.theme, 'light');
  const reloaded = await open(); assert.equal(reloaded.instance, instance); assert.deepEqual(reloaded.page.viewport, { width: 360, height: 800 });
  proof.checks.reload = await state(); assert.equal(proof.checks.reload.count, '2'); assert.equal(proof.checks.reload.theme, 'light');
  const scrolled = await act({ action: 'scroll' }); assert.ok(scrolled.page.scroll.y > 0, 'wheel uses current mobile viewport coordinates');
  const mobileShot = await act({ action: 'screenshot' });
  assert.equal(mobileShot.error, undefined); assert.equal(mobileShot.blank, false);
  proof.checks.mobileCapture = { width: mobileShot.width, height: mobileShot.height };
  if (mobileShot.png) writeFileSync(join(output, 'mobile.png'), Buffer.from(mobileShot.png, 'base64'));
  const desktop = await act({ action: 'viewport', width: 1280, height: 800 });
  assert.equal(desktop.error, undefined); assert.equal(desktop.instance, instance); assert.deepEqual(desktop.page.viewport, { width: 1280, height: 800 });
  proof.checks.desktop = await state(); assert.equal(proof.checks.desktop.count, '2'); assert.equal(proof.checks.desktop.theme, 'light'); assert.equal(proof.checks.desktop.columns.trim().split(/\s+/).length, 3);
  await act({ action: 'scroll', amount: -20000 });
  const desktopShot = await act({ action: 'screenshot' });
  assert.equal(desktopShot.error, undefined); assert.equal(desktopShot.blank, false);
  proof.checks.desktopCapture = { width: desktopShot.width, height: desktopShot.height };
  if (desktopShot.png) writeFileSync(join(output, 'desktop.png'), Buffer.from(desktopShot.png, 'base64'));
  const other = await act({ action: 'open', session: 'separate-worker', root: workspace, url: pathToFileURL(join(workspace, 'recorded.html')).href });
  assert.notEqual(other.instance, instance); assert.match(other.page.text, /🛒\s*0/); assert.ok(other.page.elements.some(item => item.name.includes('Světlý režim')));
  await act({ action: 'close', session: 'separate-worker' });
  const guard = await act({ action: 'open', root: workspace, url: pathToFileURL(join(workspace, 'resize-effect.html')).href }); assert.equal(guard.error, undefined);
  const bounded = await act({ action: 'viewport', width: 390, height: 844 }); assert.equal(bounded.error, undefined);
  await act({ action: 'wait', ms: 300 }); assert.equal(receiverHits, 0, 'resize does not authorize a page to send writes');
  proof.checks.resizeWriteBoundary = { received: receiverHits, cancelled: bounded.cancelled };
  await act({ action: 'close' });
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
  if (recorded) assert.equal(hash(readFileSync(resolve(recorded))), proof.recorded.sha256);
  proof.passed = true;
} catch (error) { proof.error = error.stack || String(error); process.exitCode = 1; }
finally {
  await app?.close(); receiver.close();
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
}
console.log(JSON.stringify({ passed: proof.passed, output, checks: Object.keys(proof.checks), error: proof.error }));
