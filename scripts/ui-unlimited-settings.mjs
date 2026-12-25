import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { appWindow, launchFolder } from '../tests/helpers.mjs';

// Actual Electron settings controls and server persistence in a fresh owned
// profile. No copied user data, provider calls, mocked routes, or mailbox access.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const stage = resolve(process.argv[2] || root), build = process.env.SPARK_BUILD_DIR || '.next-check';
assert.ok(!existsSync(join(stage, '.env.local')), 'Use an isolated release stage');
const output = join(root, 'tests/.tmp', `unlimited-settings-${Date.now()}`);
const profile = join(output, 'profile'), workspace = join(output, 'workspace');
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|^(?:LLM_|LLAMA_|SPARK_|TYPESAFE_|SEARCH_|X_SEARCH_|AGENT_|OLLAMA_|IMAGE_GENERATOR_|MCP_|GOOGLE_|REDUCER_|OBSIDIAN_|NEXT_|__NEXT_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i.test(key)) delete env[key];
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_DEFAULT_TEAM: 'presets', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', TYPESAFE_ENABLED: 'false', OLLAMA_LAN_DISCOVERY: 'false', AGENT_AUTO_LEARN: 'false', OBSIDIAN_VAULT: '', LLAMA_MODEL_DIRS: join(output, 'no-models'),
  LLM_ENDPOINTS: 'unconfigured', LLM_UNCONFIGURED_URL: 'http://127.0.0.1:9/v1', LLM_UNCONFIGURED_TYPE: 'openai', LLM_UNCONFIGURED_MODEL: 'ui-no-inference', IMAGE_GENERATOR_ENDPOINT: '',
  SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'spark-chat.db'), SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'), AGENT_WORKSPACE: workspace });
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const proof = { stage, buildId: readFileSync(join(stage, build, 'BUILD_ID'), 'utf8').trim(), actualMain: true, routeMocks: false, providerMocks: false, modelInference: false, copiedUserData: false, checks: {}, pageErrors: [] };
const persist = () => writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
const limits = value => ({ maxTaskRequests: value.maxTaskRequests, maxRounds: value.maxRounds, maxRunSeconds: value.maxRunSeconds });
const zeroLimits = { maxTaskRequests: 0, maxRounds: 0, maxRunSeconds: 0 };
const launcher = join(output, 'launch-main.cjs');
writeFileSync(launcher, `const{app}=require('electron');app.on('browser-window-created',(_event,window)=>window.webContents.setBackgroundThrottling(false));import(${JSON.stringify(pathToFileURL(join(stage, 'electron/main.js')).href)});`);
let app;
try {
  app = await _electron.launch({ executablePath: join(stage, 'node_modules/electron/dist/electron.exe'), args: [launcher], cwd: launchFolder(profile), env, timeout: 30000 });
  const page = await appWindow(app); page.setDefaultTimeout(20000); await page.emulateMedia({ reducedMotion: 'reduce' });
  page.on('pageerror', error => proof.pageErrors.push(error.message));
  const chatRequests = [];
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/chat') chatRequests.push(true); });
  const openSettings = async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Settings', exact: true });
    await panel.getByRole('button', { name: 'Agent', exact: true }).click();
    await panel.locator('summary').filter({ hasText: /^Advanced settings$/ }).click();
    await panel.getByLabel('Tool rounds per attempt (0 = Auto)', { exact: true }).waitFor();
    return panel;
  };
  const readControls = async panel => ({
    maxTaskRequests: Number(await panel.getByLabel('Model requests per task (0 = no limit)', { exact: true }).inputValue()),
    maxRounds: Number(await panel.getByLabel('Tool rounds per attempt (0 = Auto)', { exact: true }).inputValue()),
    maxRunSeconds: Number(await panel.getByLabel('Time per attempt (seconds; 0 = no limit)', { exact: true }).inputValue()),
  });
  const readSettings = async () => page.evaluate(async () => {
    const response = await fetch('/api/agent-settings', { cache: 'no-store' }), value = await response.json();
    if (!response.ok) throw new Error(`Settings read failed: ${response.status}`);
    return { maxTaskRequests: value.settings.maxTaskRequests, maxRounds: value.settings.maxRounds, maxRunSeconds: value.settings.maxRunSeconds };
  });
  await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
  let panel = await openSettings();
  proof.checks.initial = await readControls(panel);
  assert.equal(proof.checks.initial.maxTaskRequests, 160, 'Fresh defaults stay finite until the user changes them');
  assert.equal(proof.checks.initial.maxRunSeconds, 7200);
  const apply = panel.getByRole('checkbox', { name: /^Apply the request limit to unfinished tasks too/ });
  assert.equal(await apply.isChecked(), false);
  await panel.getByRole('button', { name: 'Remove request and time limits', exact: true }).click();
  assert.deepEqual(await readControls(panel), zeroLimits); assert.equal(await apply.isChecked(), true);
  proof.checks.explicitControl = { ...zeroLimits, applyTaskLimitToExisting: true };
  await page.screenshot({ path: join(output, 'unlimited-selected.png'), timeout: 8000 });
  const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/agent-settings' && response.request().method() === 'POST');
  await panel.getByRole('button', { name: 'Save settings', exact: true }).click();
  const response = await saved;
  assert.equal(response.status(), 200, 'The actual settings API accepted the UI save');
  const submitted = response.request().postDataJSON();
  assert.deepEqual(limits(submitted), zeroLimits); assert.equal(submitted.applyTaskLimitToExisting, true);
  assert.equal(typeof submitted.revision, 'string'); assert.ok(submitted.revision.length > 0);
  proof.checks.submitted = { ...limits(submitted), applyTaskLimitToExisting: submitted.applyTaskLimitToExisting, actualRevision: true };
  // The saved panel stays open until Done, so confirm the new footer state before testing persistence.
  await panel.getByRole('button', { name: 'Done', exact: true }).click();
  await panel.waitFor({ state: 'hidden' });
  assert.deepEqual(await readSettings(), zeroLimits);
  await page.reload(); await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
  panel = await openSettings();
  assert.deepEqual(await readControls(panel), zeroLimits);
  assert.equal(await panel.getByRole('checkbox', { name: /^Apply the request limit to unfinished tasks too/ }).isChecked(), false, 'Apply-to-existing is a one-save action, not a permanent preference');
  assert.deepEqual(await readSettings(), zeroLimits);
  await page.screenshot({ path: join(output, 'unlimited-persisted.png'), timeout: 8000 });
  proof.checks.reloaded = { ...zeroLimits, applyActionReset: true };
  assert.equal(chatRequests.length, 0); assert.deepEqual(proof.pageErrors, []);
  proof.passed = true; console.log(`PASS actual unlimited settings controls and persistence: ${output}`);
} catch (error) { proof.passed = false; proof.error = String(error); throw error; }
finally {
  if (app) {
    const owned = app; let timer;
    const closed = await Promise.race([owned.close().then(() => true).catch(error => { proof.cleanupError = String(error); return false; }), new Promise(done => { timer = setTimeout(() => done(false), 10000); })]);
    clearTimeout(timer); if (!closed) { proof.forcedOwnedAppExit = true; owned.process().kill(); }
  }
  persist();
}
