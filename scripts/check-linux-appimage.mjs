// Real AppImage launch and restart persistence on the logged-in Linux desktop.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';

assert.equal(process.platform, 'linux', 'Run on the actual Linux desktop');
const root = dirname(dirname(fileURLToPath(import.meta.url)));
assert.ok(process.argv[2], 'Pass the actual AppImage path');
const executable = realpathSync(resolve(process.argv[2]));
const profile = mkdtempSync(join(tmpdir(), 'relay-appimage-check-'));
const output = join(root, 'tests/.tmp', `linux-appimage-${Date.now()}`);
mkdirSync(output, { recursive: true });
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|HOME|USER|LOGNAME|LANG|DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|XDG_SESSION_TYPE|DBUS_SESSION_BUS_ADDRESS)$/.test(key)));
Object.assign(env, { NODE_ENV: 'production', SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'chat.db'),
  SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'), AGENT_WORKSPACE: join(profile, 'workspace'),
  OLLAMA_LAN_DISCOVERY: 'false', TYPESAFE_ENABLED: 'false', AGENT_AUTO_LEARN: 'false', SPARK_MCP_HIDDEN: '*', LLM_ENDPOINTS: '',
  LLAMA_MODEL_DIRS: join(profile, 'no-models'), LLM_BASE_URL: 'http://127.0.0.1:1/v1', LLAMA_PORT: '1' });
mkdirSync(env.AGENT_WORKSPACE);
const proof = { passed: false, realAppImage: true, mockedServices: false, personalProfileUsed: false, executable,
  sha256: createHash('sha256').update(readFileSync(executable)).digest('hex'), startedAt: new Date().toISOString(), output };
let app, page;
const errors = [];
async function launch() {
  app = await _electron.launch({ executablePath: executable, cwd: profile, env, timeout: 60000 });
  await app.evaluate(({ app, BrowserWindow }) => {
    const show = win => { win.showInactive(); win.webContents.setBackgroundThrottling(false); };
    BrowserWindow.getAllWindows().forEach(show);
    app.on('browser-window-created', (_event, win) => show(win));
  });
  page = null;
  const deadline = Date.now() + 60000;
  while (!page && Date.now() < deadline) {
    page = app.windows().find(win => !win.isClosed() && win.url().startsWith('http'));
    if (!page) await new Promise(done => setTimeout(done, 100));
  }
  assert.ok(page, 'AppImage main window must open');
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
}
const api = (path, body) => page.evaluate(async ({ path, body }) => {
  const response = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  if (!response.ok) throw new Error(`${path}: ${response.status}`);
  return response.json();
}, { path, body });
try {
  await launch();
  proof.runtime = await app.evaluate(({ app, safeStorage }) => ({ version: app.getVersion(), packaged: app.isPackaged, arch: process.arch,
    appPath: app.getAppPath(), profile: app.getPath('userData'), backend: safeStorage.getSelectedStorageBackend() }));
  assert.equal(proof.runtime.packaged, true); assert.equal(proof.runtime.arch, process.arch);
  assert.equal(realpathSync(proof.runtime.profile), realpathSync(profile));
  assert.equal(proof.runtime.version, JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version);
  assert.ok(!['basic_text', 'unknown'].includes(proof.runtime.backend));
  const sample = randomUUID();
  const encrypted = await app.evaluate((_electron, sample) => globalThis.__sparkChatSecureStorage.encrypt(sample), sample);
  const created = (await api('/api/conversations', { title: 'Linux AppImage persistence check', bot_id: 'spark' })).conversation;
  const bot = (await api('/api/bots')).bots.find(bot => bot.id === 'spark');
  assert.ok(bot);
  await api('/api/bots', { ...bot, name: 'Linux persistence probe' });
  await app.close(); app = null;
  await launch();
  assert.equal(await app.evaluate((_electron, input) => globalThis.__sparkChatSecureStorage.decrypt(input.encrypted) === input.sample, { encrypted, sample }), true);
  assert.equal((await api('/api/bots')).bots.find(bot => bot.id === 'spark')?.name, 'Linux persistence probe');
  assert.ok((await api('/api/conversations')).conversations.some(chat => chat.id === created.id && chat.title === created.title));
  proof.credentialDecryptAfterRestart = true; proof.botAndConversationPersisted = true;
  writeFileSync(join(output, 'reopened.png'), await page.screenshot());
  assert.deepEqual(errors, []); proof.passed = true;
} catch (error) { proof.error = String(error.stack || error); process.exitCode = 1; }
finally {
  try { await app?.close(); } catch (error) { proof.cleanupError = String(error); proof.passed = false; process.exitCode = 1; }
  const target = realpathSync(profile);
  assert.ok(target.startsWith(realpathSync(tmpdir()) + sep) && basename(target).startsWith('relay-appimage-check-'));
  if (!proof.cleanupError) { rmSync(target, { recursive: true, force: true }); proof.ownedProfileRemoved = true; }
  proof.errors = errors; proof.finishedAt = new Date().toISOString();
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
}
console.log(JSON.stringify(proof, null, 2));
