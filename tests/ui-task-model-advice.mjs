import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, tempWorkspace, launchFolder, fakeProvider, reply } from './helpers.mjs';
import { selectBot } from '../scripts/bot-menu-driver.mjs';

// Model availability/advice use synthetic catalog and local health; profile updates use the real API and disposable SQLite.
const root = dirname(dirname(fileURLToPath(import.meta.url))), build = process.env.SPARK_BUILD_DIR;
if (!build) throw new Error('Set SPARK_BUILD_DIR to the production build to verify.');
const temp = tempWorkspace(), output = join(root, 'tests/.tmp/ui-task-model-advice');
mkdirSync(output, { recursive: true });
const generationRequests = [];
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === 'GET') { response.writeHead(404); response.end('Fixture metadata unavailable'); return; }
  generationRequests.push(body); reply(response, { content: 'No task should be sent by this fixture.' });
});
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_DEFAULT_TEAM: 'bundled', SPARK_BUILD_DIR: build,
  SPARK_CHAT_PROFILE: join(temp.path, 'profile'), SPARK_CHAT_DB: join(temp.path, 'test.db'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
  SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_LOG_DIR: join(temp.path, 'logs'), AGENT_WORKSPACE: join(temp.path, 'workspace'),
  OLLAMA_LAN_DISCOVERY: 'false', LLAMA_MODEL_DIRS: join(temp.path, 'no-models'), LLAMA_PORT: new URL(provider.url).port,
  LLM_ENDPOINTS: 'fixture_local,fixture_cloud', LLM_FIXTURE_LOCAL_URL: provider.url, LLM_FIXTURE_LOCAL_TYPE: 'openai',
  LLM_FIXTURE_CLOUD_URL: provider.url, LLM_FIXTURE_CLOUD_TYPE: 'openai', LLM_MODEL: 'tiny-fixture-3b',
  AGENT_AUTO_LEARN: 'false', TYPESAFE_ENABLED: 'false', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '' });
const launcher = join(temp.path, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
const localChoice = { endpoint: 'fixture_local', model: 'tiny-fixture-3b' }, cloudChoice = { endpoint: 'fixture_cloud', model: 'cloud-fixture' };
const catalog = { endpoints: [
  { id: localChoice.endpoint, label: 'Local fixture', type: 'openai', baseUrl: provider.url, localServer: true, models: [localChoice.model], error: null },
  // Only display metadata is hosted. Both real backend endpoints above target the local fake provider.
  { id: cloudChoice.endpoint, label: 'Cloud fixture', type: 'openai', baseUrl: 'https://api.openai.com/v1', models: [cloudChoice.model], error: null },
], defaultModel: localChoice.model, savedChoice: localChoice };
let localHealth = { baseUrl: provider.url, port: Number(new URL(provider.url).port), running: false, occupied: false,
  ours: false, pid: null, model: null, loading: null, error: null };
const draft = 'Build a task board with multiple agents.\n- Coordinate the agents and agree the exact calculation rules.\n- Implement the board, filtering and persistent task status.\n- Verify the calculations and inspect the final page independently.';
let app;
const errors = [], checks = [], writes = [];
try {
  const seed = `
    import { addMessage, closeDb, createConversation } from ${JSON.stringify(pathToFileURL(join(root, 'lib/db.ts')).href)};
    import { bots, saveBot } from ${JSON.stringify(pathToFileURL(join(root, 'lib/bots.ts')).href)};
    const mia = bots().find(bot => bot.name === 'Mia');
    if (!mia) throw new Error('The bundled Mia profile is missing.');
    saveBot({ ...mia, endpoint: 'fixture_local', model: 'tiny-fixture-3b' });
    const history = createConversation('Hydrated fixture history', 'spark');
    addMessage(history.id, 'user', 'Fixture history only.');
    console.log(JSON.stringify({ miaId: mia.id, historyId: history.id })); closeDb();
  `;
  const fixture = JSON.parse(execFileSync(process.execPath, ['--experimental-strip-types', '--import', pathToFileURL(join(root, 'tests/register.mjs')).href,
    '--input-type=module', '-e', seed], { cwd: temp.path, env, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(20000); page.on('pageerror', error => errors.push(error.message));
  const capture = async name => {
    const snapshot = () => app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http'));
      return (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64');
    });
    await snapshot(); await page.waitForTimeout(250);
    writeFileSync(join(output, name), Buffer.from(await snapshot(), 'base64'));
  };
  await page.route(/\/api\/models(?:\?.*)?$/, route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(catalog) }));
  await page.route(/\/api\/local-models(?:\?.*)?$/, route => {
    if (route.request().method() !== 'GET') throw new Error('This fixture must not load or configure a local model.');
    return route.fulfill({ json: { models: [], server: localHealth, autoRestore: false, connection: true } });
  });
  await page.route(/\/api\/model-recommendations(?:\?.*)?$/, route => route.fulfill({ status: 503, json: { error: 'Catalog disabled in this fixture.' } }));
  // Exercise the same local-health polling as a visible app, without opening a native window.
  await page.addInitScript(() => Object.defineProperty(document, 'hidden', { get: () => false }));
  page.on('request', request => {
    if (request.method() === 'POST') writes.push({ path: new URL(request.url()).pathname, body: request.postDataJSON() });
  });
  await page.reload();
  await page.locator(`.sp-rail-row[data-conversation-id="${fixture.historyId}"]`).waitFor();
  await selectBot(page, 'Mia');
  const input = page.getByRole('textbox', { name: 'Message', exact: true });
  const recipient = page.locator('.sp-composer-recipient');
  await recipient.filter({ hasText: 'Selected: Mia · tiny-fixture-3b · Local fixture' }).waitFor();
  const model = page.getByRole('button', { name: 'Model', exact: true });
  const picker = page.getByRole('dialog', { name: 'Choose model', exact: true });
  const localGroup = picker.getByRole('group', { name: 'Local fixture', exact: true });
  const refreshHealth = async change => {
    localHealth = { ...localHealth, ...change };
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  };
  await model.filter({ hasText: 'not loaded' }).waitFor();
  await model.click(); await localGroup.getByText('Not loaded', { exact: true }).waitFor();
  assert.equal(await localGroup.getByRole('button', { name: 'Expand Local fixture', exact: true }).isDisabled(), true);
  assert.equal(await localGroup.getByRole('option').count(), 0, 'A stale positive catalog cannot make an unloaded local model selectable.');
  await localGroup.getByRole('button', { name: 'Load local model…', exact: true }).waitFor();
  await capture('local-model-not-loaded.png');
  await refreshHealth({ loading: localChoice.model, occupied: true });
  await model.filter({ hasText: 'loading…' }).waitFor();
  await localGroup.getByText('Loading…', { exact: true }).waitFor();
  assert.equal(await localGroup.getByRole('button', { name: 'Load local model…', exact: true }).count(), 0);
  await refreshHealth({ loading: null, error: 'Fixture model failed to load.' });
  await localGroup.getByText('Fixture model failed to load.', { exact: true }).waitFor();
  assert.equal(await model.getAttribute('title'), 'Fixture model failed to load.');
  await refreshHealth({ error: null });
  await model.filter({ hasText: 'unavailable' }).waitFor();
  await localGroup.getByText('The local server port is in use, but no model is ready. Open Local models to check it.', { exact: true }).waitFor();
  assert.equal(await localGroup.getByText('Not loaded', { exact: true }).count(), 0);
  await refreshHealth({ running: true, model: localChoice.model });
  await localGroup.getByText('1 models', { exact: true }).waitFor();
  await localGroup.getByRole('button', { name: 'Expand Local fixture', exact: true }).click();
  assert.equal(await localGroup.getByRole('option', { name: localChoice.model, exact: true }).isEnabled(), true);
  await refreshHealth({ running: false, occupied: false, model: null });
  await localGroup.getByRole('button', { name: 'Load local model…', exact: true }).click();
  await page.getByRole('heading', { name: 'Local models', level: 2, exact: true }).waitFor();
  assert.equal(await picker.count(), 0);
  assert.equal(writes.filter(request => request.path === '/api/local-models').length, 0);
  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  checks.push('fresh local health overrides a stale catalog; idle, loading, error and occupied states differ; Load local model opens its settings without loading');
  const readBots = () => page.evaluate(async () => {
    const response = await fetch('/api/bots'); if (!response.ok) throw new Error('Could not read fixture bots.');
    return (await response.json()).bots;
  });
  const initialBots = await readBots();
  const botWrites = () => writes.filter(request => request.path === '/api/bots');
  const taskWrites = () => writes.filter(request => /^\/api\/(?:chat(?:\/|$)|bots\/suggest$|conversations$)/.test(request.path));
  assert.equal(botWrites().length, 0); assert.equal(taskWrites().length, 0);
  const advice = page.getByRole('complementary', { name: 'Model advice for this task', exact: true });
  await input.fill('Hello.'); assert.equal(await advice.count(), 0);
  await input.fill(draft); await advice.waitFor();
  assert.equal(await advice.locator('details').getAttribute('open'), null);
  assert.equal(await advice.getByLabel('Available cloud models').isVisible(), false);
  await capture('advice-collapsed.png');
  await advice.locator('summary').click();
  assert.equal(await advice.getByRole('button', { name: 'Use for Mia', exact: true }).isDisabled(), true);
  await advice.getByText('Consider a cloud model for this task', { exact: true }).waitFor();
  assert.equal(await advice.getByLabel('Available cloud models').locator('option').allTextContents().then(options => options.includes('cloud-fixture · Cloud fixture')), true);
  await capture('advice-expanded.png');
  checks.push('the composer shows Mia and its local model; a complex draft offers an available cloud choice');
  await advice.getByRole('button', { name: 'Keep current model', exact: true }).click();
  await advice.waitFor({ state: 'detached' });
  assert.equal(await input.inputValue(), draft); assert.deepEqual(await readBots(), initialBots);
  assert.equal(botWrites().length, 0); assert.equal(taskWrites().length, 0);
  checks.push('Keep current preserves the bot model and full draft without sending a task');
  // A new draft remounts the advice, allowing an independent explicit choice.
  await input.fill(''); await input.fill(draft); await advice.waitFor();
  assert.equal(await advice.locator('details').getAttribute('open'), null);
  await advice.locator('summary').click();
  await advice.getByLabel('Available cloud models').selectOption(JSON.stringify(cloudChoice));
  assert.equal(botWrites().length, 0); assert.equal(taskWrites().length, 0);
  const saved = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/bots');
  await advice.getByRole('button', { name: 'Use for Mia', exact: true }).click();
  assert.equal((await saved).status(), 200);
  await recipient.filter({ hasText: 'Selected: Mia · cloud-fixture · Cloud fixture' }).waitFor();
  await advice.waitFor({ state: 'detached' });
  assert.equal(await input.inputValue(), draft);
  assert.deepEqual(botWrites(), [{ path: '/api/bots', body: { action: 'model', id: fixture.miaId, ...cloudChoice } }]);
  const expectedBots = initialBots.map(bot => bot.id === fixture.miaId ? { ...bot, ...cloudChoice } : bot);
  assert.deepEqual(await readBots(), expectedBots); assert.equal(taskWrites().length, 0);
  checks.push('only explicit Use updates Mia through the real API; other profiles and the draft remain intact');
  await page.reload();
  await page.getByRole('button', { name: 'Choose bot: Mia', exact: true }).waitFor();
  await recipient.filter({ hasText: 'Selected: Mia · cloud-fixture · Cloud fixture' }).waitFor();
  await input.waitFor(); assert.equal(await input.inputValue(), draft);
  assert.equal(await advice.count(), 0); assert.deepEqual(await readBots(), expectedBots);
  assert.equal(botWrites().length, 1); assert.equal(taskWrites().length, 0); assert.equal(generationRequests.length, 0);
  checks.push('reload restores the selected cloud model and unsent draft without a model generation or task request');
  assert.deepEqual(errors, []);
  writeFileSync(join(output, 'proof.json'), JSON.stringify({ passed: true, checks, errors, modelUpdates: botWrites().length, taskRequests: taskWrites().length, modelRequests: generationRequests.length, personalProfileUsed: false }, null, 2));
  console.log('PASS ' + checks.join('; '));
} catch (error) {
  if (app) { const page = await appWindow(app); writeFileSync(join(output, 'failure.txt'), await page.locator('body').innerText()); }
  throw error;
} finally {
  if (app) await app.close();
  await provider.close(); temp.cleanup();
}
