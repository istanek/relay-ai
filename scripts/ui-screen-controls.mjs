import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { appWindow, fixerRuntime, launchFolder } from '../tests/helpers.mjs';

// Focused actual toolbar check. No model, Chrome pairing, global input, native
// source selection or desktop capture. Screenshots contain only our app page.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const stage = resolve(process.argv[2] || root), build = process.env.SPARK_BUILD_DIR || '.next-check';
assert.ok(!existsSync(join(stage, '.env.local')), 'Use an isolated release stage');
const output = join(root, 'tests/.tmp', `screen-controls-${Date.now()}`);
mkdirSync(output, { recursive: true });
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|^(?:LLM_|LLAMA_|SPARK_|TYPESAFE_|SEARCH_|X_SEARCH_|AGENT_|OLLAMA_|IMAGE_GENERATOR_|MCP_|GOOGLE_|REDUCER_|OBSIDIAN_|NEXT_|__NEXT_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i.test(key)) delete env[key];
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_DEFAULT_TEAM: 'presets', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', TYPESAFE_ENABLED: 'false', OLLAMA_LAN_DISCOVERY: 'false', AGENT_AUTO_LEARN: 'false', OBSIDIAN_VAULT: '', LLAMA_MODEL_DIRS: join(output, 'no-models'),
  LLM_ENDPOINTS: 'unconfigured', LLM_UNCONFIGURED_URL: 'http://127.0.0.1:9/v1', LLM_UNCONFIGURED_TYPE: 'openai', LLM_UNCONFIGURED_MODEL: 'ui-no-inference', IMAGE_GENERATOR_ENDPOINT: '' });
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const proof = { stage, buildId: readFileSync(join(stage, build, 'BUILD_ID'), 'utf8').trim(), actualMain: true, routeMocks: false, providerMocks: false, modelInference: false, copiedUserData: false, desktopCaptured: false, nativeSourceSelected: false, checks: {}, pageErrors: [] };
const persist = () => writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
let app;
async function close() {
  if (!app) return;
  const owned = app; app = null; let timer;
  const closed = await Promise.race([owned.close().then(() => true), new Promise(done => { timer = setTimeout(() => done(false), 10000); })]); clearTimeout(timer);
  if (!closed) { proof.forcedOwnedAppExit = true; owned.process().kill(); }
}
try {
  for (const mode of ['main', 'fixer']) {
    console.log(`[screen-controls] ${mode}`); proof.phase = mode; persist();
    const profile = join(output, mode, 'profile'), workspace = join(output, mode, 'workspace');
    mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
    let folder = stage;
    const appEnv = { ...env, SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'spark-chat.db'), SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'), AGENT_WORKSPACE: workspace };
    if (mode === 'fixer') {
      folder = fixerRuntime(stage, build, join(output, 'fixer-runtime'));
      appEnv.SPARK_PORTABLE_FIXER = '1'; appEnv.SPARK_PORTABLE_ROOT = join(output, mode);
      writeFileSync(join(profile, 'portable.json'), JSON.stringify({ version: 1, connection: { baseUrl: 'http://127.0.0.1:9/v1', type: 'openai', model: 'ui-no-inference', label: 'No inference test endpoint' } }));
    }
    const launcher = join(output, `launch-${mode}.cjs`);
    writeFileSync(launcher, `const{app}=require('electron');app.on('browser-window-created',(_event,window)=>window.webContents.setBackgroundThrottling(false));import(${JSON.stringify(pathToFileURL(join(folder, 'electron/main.js')).href)});`);
    app = await _electron.launch({ executablePath: join(stage, 'node_modules/electron/dist/electron.exe'), args: [launcher], cwd: launchFolder(profile), env: appEnv, timeout: 30000 });
    const page = await appWindow(app); page.setDefaultTimeout(20000); await page.emulateMedia({ reducedMotion: 'reduce' });
    page.on('pageerror', error => proof.pageErrors.push({ mode, error: error.message }));
    const actions = [];
    page.on('request', request => { if (new URL(request.url()).pathname === '/api/screen') { const action = request.postDataJSON()?.action; if (action) actions.push(action); } });
    await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
    // The redesigned composer groups every idle source under one keyboard-accessible Add source control.
    const add = page.getByRole('button', { name: 'Add source', exact: true });
    const attach = page.getByRole('button', { name: mode === 'fixer' ? 'Attach image' : 'Attach files', exact: true });
    const chrome = page.getByRole('button', { name: 'Chrome', exact: true });
    const screenshot = page.getByRole('button', { name: 'Screenshot', exact: true });
    const share = page.getByRole('button', { name: 'Share screen', exact: true });
    await add.waitFor();
    assert.equal(await share.isVisible(), false);
    await add.press('Enter'); await share.waitFor();
    assert.equal(await page.locator('summary').filter({ hasText: /^More options$/ }).count(), 0);
    assert.equal((await share.innerText()).trim(), 'Share screen', 'Share screen has a text label with its icon');
    assert.equal(await share.getAttribute('aria-label'), 'Share screen'); assert.equal(await share.getAttribute('title'), null); assert.equal(await share.locator('svg').count(), 1);
    const geometry = [];
    for (const [label, width, height] of [['normal', 1280, 850], ['narrow', 460, 760]]) {
      await app.evaluate(({ BrowserWindow }, size) => { const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http')); window.setMinimumSize(0, 0); window.setContentSize(size.width, size.height); }, { width, height });
      // 2026-11-13: a wait that ends without the width says what the window was instead (one run in twelve on the stage
      // of 1678cb0 stopped here, with nothing in the app's log).
      await page.waitForFunction(expected => innerWidth === expected, width).catch(async error => {
        const state = await app.evaluate(({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http'));
          return { bounds: window.getBounds(), content: window.getContentBounds(), visible: window.isVisible(), minimized: window.isMinimized(),
            maximized: window.isMaximized(), fullScreen: window.isFullScreen(), zoom: window.webContents.getZoomFactor() };
        }).catch(() => null);
        const inner = await page.evaluate(() => innerWidth).catch(() => '?');
        throw new Error(`${mode} ${label}: innerWidth ${inner} of ${width}; window ${JSON.stringify(state)}`, { cause: error });
      });
      await page.keyboard.press('Escape');
      await share.waitFor({ state: 'hidden' });
      await add.press('Enter'); await share.waitFor();
      await page.waitForFunction(() => document.activeElement?.closest('.rs-source-list'));
      const boxes = await Promise.all([attach, chrome, screenshot, share].map(control => control.boundingBox()));
      assert.ok(boxes.every(box => box && box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1),
        `${mode} ${label}: all sources fit`);
      assert.ok(boxes.every(box => Math.abs(box.x - boxes[0].x) <= 2 && box.height >= 36), 'Aligned source list with full-height targets');
      assert.ok(boxes.slice(1).every((box, index) => box.y >= boxes[index].y + boxes[index].height - 1), 'Attach, Chrome, Screenshot, Share screen order');
      assert.ok((await share.locator('svg').boundingBox()).width < boxes[3].width, 'Share icon fits beside its text');
      await page.screenshot({ path: join(output, `${mode}-${label}.png`), timeout: 8000 });
      geometry.push({ label, width, singleColumn: true, sourceMenu: true });
    }
    const sources = page.waitForResponse(response => new URL(response.url()).pathname === '/api/screen' && response.request().postDataJSON()?.action === 'sources');
    await page.keyboard.press('End');
    assert.equal(await share.evaluate(node => node === document.activeElement), true);
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Share a window or monitor', exact: true }); await dialog.waitFor();
    const response = await sources; assert.equal(response.status(), 200);
    const metadata = await response.json(); assert.ok(Array.isArray(metadata.sources));
    await dialog.getByRole('button', { name: 'Cancel screen selection', exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
    assert.ok(actions.includes('capabilities')); assert.equal(actions.filter(action => action === 'sources').length, 1);
    assert.equal(actions.some(action => ['select', 'start', 'frame', 'chromePair', 'chromeCapture'].includes(action)), false);
    proof.checks[mode] = { geometry, accessibleIcon: true, actualNativePicker: true, nativeSourceCount: metadata.sources.length, sourceNamesRecorded: false, sourceSelected: false, cancelled: true, actions };
    persist(); await close();
  }
  assert.deepEqual(proof.pageErrors, []); proof.passed = true; console.log(`PASS source menu and screen controls: ${output}`);
} catch (error) { proof.passed = false; proof.error = String(error); throw error; }
finally { await close().catch(error => { proof.cleanupError = String(error); }); persist(); }
