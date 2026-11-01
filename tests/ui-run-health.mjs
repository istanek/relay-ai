import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, tempWorkspace, launchFolder, fakeProvider } from './helpers.mjs';

// Actual desktop + local fake model. Synthetic health ages avoid a five-minute wait;
// the detector's clock boundaries are exercised independently by run-health.test.mjs.
const root = dirname(dirname(fileURLToPath(import.meta.url))), build = process.env.SPARK_BUILD_DIR;
if (!build) throw new Error('Set SPARK_BUILD_DIR to the production build to verify.');
const temp = tempWorkspace(), output = join(root, 'tests/.tmp/ui-run-health');
mkdirSync(output, { recursive: true });
let stream;
const provider = await fakeProvider((body, response) => {
  if (body.stream) { stream = response; return; }
  response.end(JSON.stringify({ choices: [{ message: { content: 'Health fixture' }, finish_reason: 'stop' }] }));
});
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: join(temp.path, 'profile'), SPARK_CHAT_DB: join(temp.path, 'test.db'),
  SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_LOG_DIR: join(temp.path, 'logs'), AGENT_WORKSPACE: join(temp.path, 'workspace'),
  OLLAMA_LAN_DISCOVERY: 'false', LLAMA_MODEL_DIRS: join(temp.path, 'no-models'), LLM_ENDPOINTS: 'fixture', LLM_FIXTURE_URL: provider.url, LLM_FIXTURE_TYPE: 'openai', LLM_MODEL: 'fixture',
  AGENT_AUTO_LEARN: 'false', TYPESAFE_ENABLED: 'false', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '' });
const launcher = join(temp.path, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
let app;
const errors = [], checks = [];
try {
  // This disposable UI fixture must not access the user's macOS Keychain.
  app = await _electron.launch({ executablePath: electronPath, args: [...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []), launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  const api = (path, body, method = 'POST') => page.evaluate(async ({ path, body, method }) => {
    const response = await fetch(path, body ? { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    const data = await response.json(); if (!response.ok) throw new Error(JSON.stringify(data)); return data;
  }, { path, body, method });
  await api('/api/ui-preferences', { theme: 'black' }, 'PATCH');
  const chat = (await api('/api/conversations', { title: 'Spectre test', bot_id: 'spark' })).conversation;
  await page.evaluate(conversationId => {
    window.healthFixture = fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ conversationId, endpoint: 'fixture', model: 'fixture', message: { content: 'Say hello.' } }) }).then(response => response.text());
  }, chat.id);
  await page.waitForFunction(async id => (await (await fetch(`/api/conversations/${id}`)).json()).runs?.some(run => run.status === 'running'), chat.id);
  await page.reload();
  await page.locator(`.sp-rail-row[data-conversation-id="${chat.id}"] .sp-rail-item`).click();
  const summary = page.locator('.sp-receipt > summary').last(), health = page.getByRole('region', { name: 'Run health', exact: true });
  await summary.waitFor(); assert.equal(await health.count(), 0); checks.push('details collapsed by default');
  const sessionToken = await app.evaluate(() => globalThis.__sparkChatHttpSession.token);
  let mode = 'real', polls = 0;
  await page.route('**/api/runs/*/task', async route => {
    polls++;
    if (mode === 'error') return route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } });
    const response = await route.fetch({ headers: { ...route.request().headers(), 'x-spark-desktop-session': sessionToken } });
    const data = await response.json();
    if (data.health && mode !== 'real') {
      const h = data.health;
      h.issues = [];
      if (mode === 'quiet') {
        h.lastSignalAt = h.checkedAt - 360000;
        h.issues = [{ id: 'fixture:quiet', runId: 'fixture', code: 'quiet', since: h.lastSignalAt, title: 'No recent update',
          detail: 'The model has sent no new update for at least 5 minutes. Loading or processing a large prompt can take time. Keep waiting, or use Stop if you want to end the run.' }];
      } else if (mode === 'long_response') {
        h.code = 'workers'; h.label = 'Waiting for a worker'; h.activeWorkers = 1;
        h.lastSignalAt = h.checkedAt; h.lastEvidenceAt = h.checkedAt - 360000;
        h.issues = [{ id: 'fixture:long_response', runId: 'fixture', code: 'long_response', since: h.lastEvidenceAt,
          title: 'A worker has a long model response without new evidence',
          detail: 'The model is still sending output, but this response has not finished and no new task evidence has been recorded for at least 5 minutes. Complex work can take time; inspect the current step or use Stop. This finding does not prove a failure or stop the run automatically.' }];
      } else if (mode === 'approval') { h.code = 'approval'; h.label = 'Waiting for approval'; h.detail = 'Review the pending action in this chat. Waiting for your decision is expected.'; }
    }
    return route.fulfill({ response, json: data });
  });
  await summary.click(); await health.getByText('Waiting for the model', { exact: true }).waitFor(); checks.push('real live model wait');
  const capture = async name => {
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http'));
      return (await window.webContents.capturePage()).toPNG().toString('base64');
    }); writeFileSync(join(output, name + '.png'), Buffer.from(png, 'base64'));
  };
  mode = 'quiet'; await health.getByText('No recent update', { exact: true }).waitFor();
  assert.equal(await health.getByRole('listitem').count(), 1); await page.waitForTimeout(2200);
  assert.equal(await health.getByRole('listitem').count(), 1, 'refresh does not duplicate findings'); checks.push('quiet finding without duplicate alerts');
  await capture('quiet');
  mode = 'long_response'; await health.getByText('A worker has a long model response without new evidence', { exact: true }).waitFor();
  await health.getByText('Waiting for a worker', { exact: true }).waitFor();
  assert.equal(await health.getByRole('listitem').count(), 1); await capture('long-response');
  checks.push('live worker output remains distinct from new evidence');
  await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http')); window.setMinimumSize(320, 500); window.setContentSize(390, 844); });
  await health.scrollIntoViewIfNeeded();
  assert.ok(await health.evaluate(element => element.scrollWidth <= element.clientWidth + 1), 'health fits narrow screen');
  await capture('long-response-390'); checks.push('390px layout');
  mode = 'approval'; await health.getByText('Waiting for approval', { exact: true }).waitFor();
  assert.equal(await health.getByRole('listitem').count(), 0); checks.push('approval view replaces silence finding');
  mode = 'error'; await health.getByText(/Live updates are unavailable/).waitFor(); checks.push('failed polling marks stale state');
  mode = 'real'; await health.getByText('Waiting for the model', { exact: true }).waitFor();
  assert.equal(await health.getByText(/Live updates are unavailable/).count(), 0); checks.push('polling recovers');
  await summary.click(); await page.waitForTimeout(500); const before = polls;
  await page.waitForTimeout(2500); assert.equal(polls, before); checks.push('closed details stop polling');
  assert.ok(stream, 'real fake-model request arrived');
  stream.writeHead(200, { 'content-type': 'text/event-stream' });
  stream.write('data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: 'Fixture reasoning' } }] }) + '\n\n');
  await summary.click(); await health.getByText('Model responding', { exact: true }).waitFor(); checks.push('real streaming activity');
  const run = (await api(`/api/conversations/${chat.id}`)).runs.at(-1);
  await page.evaluate(async id => {
    const response = await fetch(`/api/runs/${id}/stop`, { method: 'POST' });
    if (!response.ok) throw new Error(await response.text());
  }, run.id);
  await health.getByText('Stopped', { exact: true }).waitFor(); checks.push('real Stop wins over model state');
  assert.deepEqual(errors, []);
  writeFileSync(join(output, 'proof.json'), JSON.stringify({ passed: true, checks, errors, personalProfileUsed: false, model: 'local mock', syntheticViews: ['quiet age', 'long worker response age', 'approval', 'poll error'] }, null, 2));
  console.log('PASS ' + checks.join(', '));
} finally { if (app) await app.close(); await provider.close(); temp.cleanup(); }
