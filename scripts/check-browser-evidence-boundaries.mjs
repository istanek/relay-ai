// Actual isolated Electron: CSS-only interaction evidence and fresh-page verification boundaries.
// No model, provider mocks, user profile, external requests or native desktop input.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron } from 'playwright';
import { launchFolder } from '../tests/helpers.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url))), require = createRequire(import.meta.url);
const output = join(root, 'tests/.tmp', `browser-evidence-boundaries-${Date.now()}`);
const workspace = join(output, 'workspace'), profile = join(output, 'profile');
mkdirSync(workspace, { recursive: true });
const file = join(workspace, 'interaction.html');
writeFileSync(file, `<!doctype html><html><style>
body{background:rgb(20,20,20);color:white}body.light{background:rgb(240,240,240);color:black}
.drawer{display:none}.drawer.open{display:block}
</style><button id="theme">Toggle theme</button><button id="cart">Open cart</button>
<p id="fresh">Fresh storage</p><aside class="drawer">Cart is open</aside><script>
if(localStorage.getItem('theme')==='light'){document.body.classList.add('light');document.getElementById('fresh').hidden=true;}
document.getElementById('theme').onclick=()=>{document.body.classList.toggle('light');localStorage.setItem('theme',document.body.classList.contains('light')?'light':'dark');};
document.getElementById('cart').onclick=()=>document.querySelector('.drawer').classList.add('open');
</script></html>`);
const proof = { scope: 'Actual isolated Electron/Chromium with real browser actions and independent HTML verifier; no model calls', platform: process.platform, arch: process.arch, passed: false };
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP)$/i.test(key)));
env.SPARK_BROWSER_ACCEPTANCE_PROFILE = profile;
env.SPARK_BROWSER_ACCEPTANCE_RENDERER = 'native';
let app;
try {
  app = await _electron.launch({ executablePath: require('electron'), args: [join(root, 'scripts/browser-evidence-boundaries-shell.cjs')], cwd: launchFolder(profile), env, timeout: 30000 });
  await app.firstWindow();
  proof.runtime = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome }));
  const act = request => app.evaluate(async (_electron, input) => {
    const result = await globalThis.__sparkChatBrowser.act(input);
    if (result.png) result.png = Buffer.from(result.png).toString('base64');
    return result;
  }, { session: 'evidence-boundaries', ...request });
  const state = () => app.evaluate(({ BrowserWindow }, url) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL() === url).webContents.executeJavaScript(`JSON.stringify({background:getComputedStyle(document.body).backgroundColor,theme:localStorage.getItem('theme'),drawer:document.querySelector('.drawer').classList.contains('open')})`), pathToFileURL(file).href).then(JSON.parse);
  const first = await act({ action: 'open', root: workspace, url: pathToFileURL(file).href });
  assert.equal(first.error, undefined);
  const before = await state(), beforeShot = await act({ action: 'screenshot' });
  const themeRef = first.page.elements.find(element => element.name === 'Toggle theme')?.ref;
  assert.ok(themeRef, 'actual theme control has a browser ref');
  const clicked = await act({ action: 'click', ref: themeRef });
  assert.equal(clicked.error, undefined);
  const after = await state(), afterShot = await act({ action: 'screenshot' });
  assert.equal(first.page.text, clicked.page.text, 'CSS-only interaction keeps text unchanged');
  assert.deepEqual(first.page.elements, clicked.page.elements, 'CSS-only interaction keeps described controls unchanged');
  assert.notEqual(before.background, after.background, 'actual computed color changed');
  assert.equal(after.theme, 'light', 'actual click updated this browser session storage');
  assert.ok(beforeShot.png && afterShot.png, 'real screenshots returned');
  const digest = shot => createHash('sha256').update(Buffer.from(shot.png, 'base64')).digest('hex');
  assert.notEqual(digest(beforeShot), digest(afterShot), 'actual pixels changed despite unchanged text and controls');
  writeFileSync(join(output, 'before-theme.png'), Buffer.from(beforeShot.png, 'base64'));
  writeFileSync(join(output, 'after-theme.png'), Buffer.from(afterShot.png, 'base64'));
  proof.cssOnly = { before, after, textUnchanged: true, controlsUnchanged: true, pixelsChanged: true };
  const cartRef = clicked.page.elements.find(element => element.name === 'Open cart')?.ref;
  assert.ok(cartRef);
  assert.equal((await act({ action: 'click', ref: cartRef })).error, undefined);
  proof.interactiveBeforeVerification = await state();
  assert.equal(proof.interactiveBeforeVerification.drawer, true);
  const checked = await app.evaluate(async (_electron, input) => globalThis.__sparkChatVerifyHtml(input), { root: workspace, file: 'interaction.html', assertions: [
    { assertion: 'visible', selector: '#theme' },
    { assertion: 'visible', selector: '.drawer.open' },
    { assertion: 'visible', selector: 'body.light' },
    { assertion: 'visible', selector: '#fresh' },
  ] });
  proof.freshPage = checked;
  assert.equal(checked.passed, false, 'interaction-only assertions correctly fail on initial load');
  assert.deepEqual(checked.assertions.map(item => item.passed), [true, false, false, true], 'fresh verifier inherits neither earlier click nor browser storage');
  assert.deepEqual(await state(), proof.interactiveBeforeVerification, 'verification does not reset the active browser session');
  await act({ action: 'close' });
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, 'browser and verifier windows cleaned up');
  proof.passed = true;
} catch (error) { proof.error = error.stack || String(error); process.exitCode = 1; }
finally { writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2) + '\n'); await app?.close(); }
console.log(JSON.stringify({ passed: proof.passed, proof: join(output, 'proof.json'), error: proof.error }));
