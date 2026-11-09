// Actual packaged desktop smoke, deliberately without model/provider or OS-dialog mocks.
// Usage: node scripts/check-packaged-app.mjs --exe <packaged Relay AI.exe> [--upgrade-from <previous packaged executable>]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import JSZip from 'jszip';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const arg = name => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
assert.ok(arg('--exe'), 'Pass --exe with the exact unpacked release executable');
const executable = realpathSync(resolve(arg('--exe'))), sourceBundle = dirname(executable);
assert.ok((process.platform === 'win32' && process.arch === 'x64') || (process.platform === 'linux' && ['arm64', 'x64'].includes(process.arch)), 'This smoke supports Windows x64 and native Linux x64/ARM64');
assert.ok(existsSync(join(sourceBundle, 'resources/app/package.json')), 'Expected unpacked audited release bundle');
const buildIdPaths = ['.next/standalone/.next-release/BUILD_ID', '.next/standalone/.next/BUILD_ID', '.next/BUILD_ID'];
function packagedBuildId(appRoot) {
  const ids = [...new Set(buildIdPaths.filter(path => existsSync(join(appRoot, path))).map(path => readFileSync(join(appRoot, path), 'utf8').trim()))];
  assert.ok(ids.length === 1 && ids[0], `Expected one unambiguous packaged BUILD_ID in ${appRoot}`);
  return ids[0];
}
async function packagedRuntime(application) {
  return application.evaluate(({ app }, candidates) => {
    const { existsSync, readFileSync } = process.getBuiltinModule('node:fs'), { join } = process.getBuiltinModule('node:path');
    const ids = [...new Set(candidates.filter(path => existsSync(join(app.getAppPath(), path))).map(path => readFileSync(join(app.getAppPath(), path), 'utf8').trim()))];
    if (ids.length !== 1 || !ids[0]) throw Error('Running package has no unambiguous BUILD_ID');
    return { packaged: app.isPackaged, version: app.getVersion(), buildId: ids[0], arch: process.arch,
      electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node,
      profile: app.getPath('userData'), executable: process.execPath };
  }, buildIdPaths);
}
const expectedBuildId = packagedBuildId(join(sourceBundle, 'resources/app'));
const expectedVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
assert.equal(JSON.parse(readFileSync(join(sourceBundle, 'resources/app/package.json'), 'utf8')).version, expectedVersion);
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE || join(root, 'node_modules/playwright/index.mjs')).href);
const output = join(root, 'tests/.tmp', `packaged-actual-${Date.now()}`);
mkdirSync(output, { recursive: true });
const isolated = mkdtempSync(join(tmpdir(), 'relay-packaged-actual-'));
const copiedBundle = join(isolated, basename(sourceBundle));
const profile = join(isolated, 'profile'), workspace = join(isolated, 'workspace');
mkdirSync(profile); mkdirSync(workspace);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const sourceExeHash = sha256(readFileSync(executable));
const proof = {
  version: expectedVersion, buildId: expectedBuildId, startedAt: new Date().toISOString(), passed: false,
  scope: `Actual packaged ${process.platform} ${process.arch} Electron, real APIs/native modules/settings/Chrome archive/browser acceptance; no model inference, OS dialogs, capture or input control`,
  mockedProviders: false, mockedRoutes: false, mockedNativeDialogs: false, personalProfileUsed: false,
  sourceExecutable: executable, sourceExecutableSha256: sourceExeHash, output,
  checks: {}, browserAssertions: {},
};
let app, page, diagnostics = '';
const errors = [], sentChatRequests = [];
const writeProof = () => writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const shader = `const canvas=document.querySelector('canvas'),gl=canvas.getContext('webgl');if(!gl)throw Error('WebGL unavailable');
const compile=(t,s)=>{const o=gl.createShader(t);gl.shaderSource(o,s);gl.compileShader(o);if(!gl.getShaderParameter(o,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(o));return o;};
const p=gl.createProgram();gl.attachShader(p,compile(gl.VERTEX_SHADER,'attribute vec2 pos;void main(){gl_Position=vec4(pos,0.,1.);}'));
gl.attachShader(p,compile(gl.FRAGMENT_SHADER,'precision mediump float;uniform float tone;void main(){gl_FragColor=vec4(tone,.2,.4,1.);}'));gl.linkProgram(p);gl.useProgram(p);
const b=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
const pos=gl.getAttribLocation(p,'pos');gl.enableVertexAttribArray(pos);gl.vertexAttribPointer(pos,2,gl.FLOAT,false,0,0);const tone=gl.getUniformLocation(p,'tone');
function draw(t){gl.uniform1f(tone,t);gl.drawArrays(gl.TRIANGLES,0,3);}`;
const canvasPage = script => `<!doctype html><title>Owned release browser check</title><h1>Relay release check</h1><canvas id="scene" width="64" height="64" style="width:128px;height:128px"></canvas><script>${script}</script>`;
writeFileSync(join(workspace, 'images.html'), `<!doctype html><h1>Relay release check</h1><img width="40" height="40" src="data:image/png;base64,${png}">`);
writeFileSync(join(workspace, 'static.html'), canvasPage(shader + 'draw(.8);'));
writeFileSync(join(workspace, 'animated.html'), canvasPage(shader + 'function tick(t){draw((Math.sin(t/700)+1)/2);requestAnimationFrame(tick)}requestAnimationFrame(tick);'));

try {
  cpSync(sourceBundle, copiedBundle, { recursive: true, dereference: true });
  console.log(`Isolated packaged bundle copied: ${copiedBundle}`);
  assert.ok(!realpathSync(copiedBundle).toLowerCase().startsWith(realpathSync(root).toLowerCase() + sep));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|HOME|USER|LOGNAME|LANG|DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|XDG_SESSION_TYPE|DBUS_SESSION_BUS_ADDRESS)$/i.test(key)));
  Object.assign(env, {
    NODE_ENV: 'production', SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'spark-chat.db'),
    SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'),
    AGENT_WORKSPACE: workspace, OLLAMA_LAN_DISCOVERY: 'false', TYPESAFE_ENABLED: 'false',
    AGENT_AUTO_LEARN: 'false', SPARK_MCP_SERVERS: '', LLM_ENDPOINTS: '', LLM_MODEL: '',
    LLAMA_MODEL_DIRS: join(isolated, 'no-models'),
  });
  const probe = createServer();
  await new Promise(done => probe.listen(0, '127.0.0.1', done));
  env.LLAMA_PORT = String(probe.address().port);
  env.LLM_BASE_URL = `http://127.0.0.1:${env.LLAMA_PORT}/v1`;
  await new Promise(done => probe.close(done));
  app = await _electron.launch({ executablePath: join(copiedBundle, relative(sourceBundle, executable)), cwd: isolated, env, timeout: 60000 });
  app.process().stdout?.on('data', chunk => diagnostics = (diagnostics + chunk).slice(-30000));
  app.process().stderr?.on('data', chunk => diagnostics = (diagnostics + chunk).slice(-30000));
  // Keep the native Wayland surface mapped: capturePage on a hidden Wayland
  // window can wait indefinitely for a compositor frame. No native input is used.
  await app.evaluate(({ app, BrowserWindow }) => {
    if (process.platform === 'linux') {
      const show = window => { window.showInactive(); window.webContents.setBackgroundThrottling(false); };
      BrowserWindow.getAllWindows().forEach(show); app.on('browser-window-created', (_event, window) => show(window));
      return;
    }
    BrowserWindow.prototype.show = function () {};
    BrowserWindow.prototype.showInactive = function () {};
    const hide = window => { window.hide(); window.setSkipTaskbar(true); window.webContents.setBackgroundThrottling(false); };
    BrowserWindow.getAllWindows().forEach(hide);
    app.on('browser-window-created', (_event, window) => hide(window));
  });
  const deadline = Date.now() + 60000;
  while (!page && Date.now() < deadline) {
    page = app.windows().find(item => !item.isClosed() && item.url().startsWith('http'));
    if (!page) await new Promise(done => setTimeout(done, 100));
  }
  assert.ok(page, 'Actual main window became available');
  page.setDefaultTimeout(30000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('crash', () => errors.push('Renderer crashed'));
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/chat') sentChatRequests.push(request.url()); });
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Message', exact: true }).isVisible(), true);
  assert.equal(await page.getByRole('button', { name: 'Settings', exact: true }).isVisible(), true);
  proof.checks.mainWindowAndComposer = true;
  proof.runtime = await packagedRuntime(app);
  assert.equal(proof.runtime.packaged, true); assert.equal(proof.runtime.version, expectedVersion); assert.equal(proof.runtime.arch, process.arch);
  assert.equal(proof.runtime.buildId, expectedBuildId);
  assert.equal(realpathSync(proof.runtime.executable), realpathSync(join(copiedBundle, relative(sourceBundle, executable))));
  assert.equal(realpathSync(proof.runtime.profile), realpathSync(profile));
  const appGet = async path => page.evaluate(async path => { const response = await fetch(path, { redirect: 'error' }); return { status: response.status, data: await response.json() }; }, path);
  const fresh = await appGet('/api/conversations'); assert.equal(fresh.status, 200); assert.equal(fresh.data.conversations.length, 0);
  const tasks = await appGet('/api/tasks'); assert.equal(tasks.status, 200); assert.equal(tasks.data.tasks.length, 0);
  assert.equal((await fetch(new URL(page.url()).origin + '/api/conversations', { redirect: 'error' })).status, 401);
  proof.checks.freshProfileAndAuthenticatedApi = true;
  const capabilities = await appGet('/api/capabilities'); assert.equal(capabilities.status, 200);
  assert.equal(capabilities.data.capabilities.find(item => item.id === 'browser')?.ready, true);
  assert.equal(capabilities.data.capabilities.find(item => item.id === 'files')?.ready, true);
  proof.capabilities = capabilities.data.capabilities;
  const report = await appGet('/api/diagnostics'); assert.equal(report.status, 200);
  assert.equal(report.data.app.version, expectedVersion); assert.equal(report.data.app.arch, process.arch); assert.equal(report.data.app.development, false);
  proof.appDiagnostics = report.data.app;
  if (process.platform === 'linux') {
    proof.secureStorage = await app.evaluate(({ safeStorage }) => {
      const vault = globalThis.__sparkChatSecureStorage;
      const sample = 'Relay isolated secure-storage probe';
      const available = vault?.isAvailable() === true;
      return { available, backend: safeStorage.getSelectedStorageBackend(), roundTrip: available && vault.decrypt(vault.encrypt(sample)) === sample };
    });
    assert.equal(proof.secureStorage.available, true, 'Linux desktop must provide OS secure storage');
    assert.equal(proof.secureStorage.roundTrip, true);
    console.log(`OS secure storage passed: ${proof.secureStorage.backend}`);
  }
  proof.nativeImage = await app.evaluate(({ app }) => {
    const { createRequire } = process.getBuiltinModule('node:module'), { join } = process.getBuiltinModule('node:path');
    const require = createRequire(join(app.getAppPath(), '.next/standalone/package.json'));
    return require('sharp')({ create: { width: 8, height: 6, channels: 4, background: { r: 17, g: 91, b: 203, alpha: 1 } } })
      .resize(4, 3).png().toBuffer().then(async bytes => { const metadata = await require('sharp')(bytes).metadata(); return { width: metadata.width, height: metadata.height, format: metadata.format, bytes: bytes.length, module: require.resolve('sharp') }; });
  });
  assert.equal(proof.nativeImage.width, 4); assert.equal(proof.nativeImage.height, 3); assert.equal(proof.nativeImage.format, 'png');
  assert.ok(realpathSync(proof.nativeImage.module).toLowerCase().startsWith(realpathSync(copiedBundle).toLowerCase() + sep));
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Settings', exact: true });
  await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'About', exact: true }).click();
  const about = settings.getByRole('region', { name: 'About Relay AI', exact: true });
  await about.getByText('Software version', { exact: true }).waitFor();
  assert.equal(await about.getByText(expectedVersion, { exact: true }).isVisible(), true);
  assert.equal(await about.getByText('@Igor Stanek™', { exact: true }).isVisible(), true);
  proof.checks.aboutVersionAndCredit = true;
  const notes = about.locator('details').filter({ has: page.locator('summary', { hasText: `What is new in ${expectedVersion}` }) });
  await notes.locator('summary').click();
  await notes.getByRole('heading', { name: `Relay AI ${expectedVersion}`, exact: true }).waitFor();
  proof.checks.aboutReleaseNotesVersion = true;
  const screenshotOfApp = () => app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http'));
    let timer;
    try {
      const shot = await Promise.race([window.webContents.capturePage(), new Promise((_done, reject) => { timer = setTimeout(() => reject(new Error('Native screenshot did not produce a frame')), 15000); })]);
      return shot.toPNG().toString('base64');
    } finally { clearTimeout(timer); }
  });
  await screenshotOfApp();
  await page.waitForTimeout(200);
  const screenshot = await screenshotOfApp();
  writeFileSync(join(output, 'about.png'), Buffer.from(screenshot, 'base64'));
  const archiveResponse = await page.evaluate(async () => {
    const response = await fetch('/api/chrome-extension', { redirect: 'error' });
    const bytes = new Uint8Array(await response.arrayBuffer()); let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return { status: response.status, type: response.headers.get('content-type'), base64: btoa(binary) };
  });
  assert.equal(archiveResponse.status, 200); assert.equal(archiveResponse.type, 'application/zip');
  const archiveBytes = Buffer.from(archiveResponse.base64, 'base64'), zip = await JSZip.loadAsync(archiveBytes);
  const manifestNames = Object.keys(zip.files).filter(name => /(?:^|\/)manifest\.json$/.test(name));
  assert.equal(manifestNames.length, 1);
  const extension = JSON.parse(await zip.file(manifestNames[0]).async('string'));
  assert.equal(extension.version, JSON.parse(readFileSync(join(root, 'extensions/relay-tab/manifest.json'), 'utf8')).version);
  proof.extension = { version: extension.version, bytes: archiveBytes.length, sha256: sha256(archiveBytes), downloadedFromActualPackagedApi: true };
  writeFileSync(join(output, 'Relay-Chrome-Tab.zip'), archiveBytes);
  const baselineWindows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  for (const [name, file, assertions] of [
    ['visibleAndImage', 'images.html', [{ assertion: 'visible', selector: 'h1' }, { assertion: 'images_loaded', selector: 'img', minCount: 1 }]],
    ['staticWebGL', 'static.html', [{ assertion: 'webgl_rendered', selector: '#scene' }]],
    ['animatedWebGL', 'animated.html', [{ assertion: 'webgl_rendered', selector: '#scene', animated: true }]],
  ]) {
    const result = await app.evaluate(async (_electron, input) => {
      if (typeof globalThis.__sparkChatVerifyHtml !== 'function') throw new Error('Packaged verifier bridge missing');
      return globalThis.__sparkChatVerifyHtml(input);
    }, { root: workspace, file, assertions, timeoutMs: 10000 });
    proof.browserAssertions[name] = result;
    assert.equal(result.passed, true, `${name}: ${JSON.stringify(result)}`);
    assert.equal(result.externalRequests.length, 0); assert.equal(result.errors.length, 0);
  }
  assert.equal(proof.browserAssertions.visibleAndImage.assertions[0].resources.readPixels, 0);
  assert.ok(proof.browserAssertions.staticWebGL.assertions[0].resources.readPixels <= 36);
  assert.ok(proof.browserAssertions.animatedWebGL.assertions[0].resources.readPixels <= 72);
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), baselineWindows);
  proof.checks.verifierWindowsCleanedUp = true;
  assert.deepEqual(sentChatRequests, []); assert.deepEqual(errors, []);
  assert.equal(sha256(readFileSync(executable)), sourceExeHash);
  proof.checks.noChatRequests = true; proof.checks.originalExecutableUnchanged = true;
  if (arg('--upgrade-from')) {
    await app.close(); app = null; page = null;
    const previousExe = realpathSync(resolve(arg('--upgrade-from'))), previousBundle = dirname(previousExe);
    const previousVersion = JSON.parse(readFileSync(join(previousBundle, 'resources/app/package.json'), 'utf8')).version;
    const previousBuildId = packagedBuildId(join(previousBundle, 'resources/app'));
    // A maintained release can intentionally replace its installer without a
    // version bump. Its actual build must still differ; the same package copied
    // to another directory is not an upgrade/persistence test.
    assert.notEqual(previousBuildId, expectedBuildId, 'Upgrade must replace a different actual build, not relaunch the same package');
    const previousCopy = join(isolated, 'previous-package'), upgradeProfile = join(isolated, 'upgrade-profile');
    mkdirSync(upgradeProfile); cpSync(previousBundle, previousCopy, { recursive: true, dereference: true });
    const upgradeEnv = { ...env, SPARK_CHAT_PROFILE: upgradeProfile, SPARK_CHAT_DB: join(upgradeProfile, 'spark-chat.db'),
      SPARK_CHAT_CONFIG_FILE: join(upgradeProfile, 'config.env'), SPARK_AGENT_HOME: join(upgradeProfile, 'agent') };
    async function launchUpgrade(exe) {
      app = await _electron.launch({ executablePath: exe, cwd: isolated, env: upgradeEnv, timeout: 60000 });
      await app.evaluate(({ app, BrowserWindow }) => {
        BrowserWindow.prototype.show = function () {};
        BrowserWindow.prototype.showInactive = function () {};
        const hide = win => { win.hide(); win.setSkipTaskbar(true); win.webContents.setBackgroundThrottling(false); };
        BrowserWindow.getAllWindows().forEach(hide); app.on('browser-window-created', (_event, win) => hide(win));
      });
      const end = Date.now() + 60000; page = null;
      while (!page && Date.now() < end) {
        page = app.windows().find(item => !item.isClosed() && item.url().startsWith('http'));
        if (!page) await new Promise(done => setTimeout(done, 100));
      }
      assert.ok(page); await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
      return packagedRuntime(app);
    }
    const post = (path, body) => page.evaluate(async ({ path, body }) => {
      const response = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) throw Error(`Upgrade fixture API ${response.status}: ${await response.text()}`);
      return response.json();
    }, { path, body });
    const oldRuntime = await launchUpgrade(join(previousCopy, relative(previousBundle, previousExe)));
    assert.equal(oldRuntime.version, previousVersion); assert.equal(oldRuntime.packaged, true);
    assert.equal(oldRuntime.buildId, previousBuildId);
    assert.equal(realpathSync(oldRuntime.executable), realpathSync(join(previousCopy, relative(previousBundle, previousExe))));
    const created = await post('/api/conversations', { title: 'Release upgrade persistence', bot_id: 'spark' });
    const bot = (await appGet('/api/bots')).data.bots.find(item => item.id === 'spark');
    const saved = await post('/api/bots', { ...bot, name: 'Upgrade test coordinator', instructions: 'Retain this isolated test instruction across the upgrade.' });
    await app.close(); app = null;
    const newRuntime = await launchUpgrade(join(copiedBundle, relative(sourceBundle, executable)));
    assert.equal(newRuntime.version, expectedVersion); assert.equal(newRuntime.packaged, true);
    assert.equal(newRuntime.buildId, expectedBuildId);
    assert.equal(realpathSync(newRuntime.executable), realpathSync(join(copiedBundle, relative(sourceBundle, executable))));
    assert.equal(realpathSync(newRuntime.profile), realpathSync(oldRuntime.profile));
    const restored = (await appGet('/api/conversations')).data.conversations.find(item => item.id === created.conversation.id);
    assert.equal(restored?.title, created.conversation.title);
    const restoredBot = (await appGet('/api/bots')).data.bots.find(item => item.id === bot.id);
    assert.equal(restoredBot?.name, saved.bot.name); assert.equal(restoredBot?.instructions, saved.bot.instructions);
    assert.equal((await appGet('/api/diagnostics')).data.app.version, expectedVersion);
    proof.upgrade = { from: previousVersion, to: expectedVersion, fromBuildId: previousBuildId, toBuildId: expectedBuildId,
      sameVersionReplacement: previousVersion === expectedVersion, sameProfile: true, chatPreserved: true, botSettingsPreserved: true,
      personalProfileUsed: false, installedThroughOsWizard: false };
  }
  proof.passed = true;
} catch (error) {
  proof.error = error.stack || String(error); process.exitCode = 1;
} finally {
  proof.errors = errors; proof.finishedAt = new Date().toISOString();
  writeFileSync(join(output, 'runtime.log'), diagnostics);
  try { await app?.close(); } catch (error) { proof.cleanupError = String(error); proof.passed = false; process.exitCode = 1; }
  const base = realpathSync(tmpdir()), target = realpathSync(isolated);
  if (!target.startsWith(base + sep) || !basename(target).startsWith('relay-packaged-actual-')) throw new Error('Unsafe owned smoke cleanup target');
  try { rmSync(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); proof.ownedProfileAndCopyRemoved = true; }
  catch (error) { proof.cleanupError = String(error); proof.passed = false; process.exitCode = 1; }
  writeProof();
}
console.log(JSON.stringify({ passed: proof.passed, output, error: proof.error, checks: proof.checks, runtime: proof.runtime, extension: proof.extension }, null, 2));
