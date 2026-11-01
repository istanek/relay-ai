import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, tempWorkspace, launchFolder, fakeProvider, reply } from './helpers.mjs';

// Real desktop + local fake model. The multi-agent layout uses a synthetic API snapshot;
// backend provenance and per-attempt isolation are covered by team-collaboration.test.mjs.
const root = dirname(dirname(fileURLToPath(import.meta.url))), build = process.env.SPARK_BUILD_DIR;
if (!build) throw new Error('Set SPARK_BUILD_DIR to the production build to verify.');
const temp = tempWorkspace(), output = join(root, 'tests/.tmp/ui-team-panel');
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
  const resize = (width, height) => app.evaluate(({ BrowserWindow }, size) => { const win = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http')); win.setMinimumSize(320, 500); win.setContentSize(size.width, size.height); }, { width, height });
  const capture = async name => { const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http')).webContents.capturePage()).toPNG().toString('base64')); writeFileSync(join(output, name + '.png'), Buffer.from(png, 'base64')); };
  const details = page.getByRole('region', { name: 'Selected agent details' });
  const assertSelectedVisible = async name => {
    await details.getByRole('heading', { name, exact: true }).waitFor();
    assert.ok(await details.evaluate(element => {
      const header = element.querySelector('header'), rect = header.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return rect.top >= 0 && rect.bottom <= innerHeight && header.contains(hit);
    }), `${name}'s details are visible without scrolling after selection`);
    assert.equal(await page.getByRole('tab', { name: 'Team', exact: true }).getAttribute('aria-selected'), 'true');
  };
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  await page.evaluate(() => fetch('/api/ui-preferences', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ theme: 'black' }) }));
  await page.evaluate(() => localStorage.setItem('spark-chat.choice', JSON.stringify({ endpoint: 'fixture', model: 'fixture' })));
  await page.reload(); await resize(1680, 1100);
  const sessionToken = await app.evaluate(() => globalThis.__sparkChatHttpSession.token);
  let mode = 'real', polls = 0;
  await page.route('**/api/runs/*/activity', async route => {
    polls++;
    if (mode === 'error') return route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } });
    const response = await route.fetch({ headers: { ...route.request().headers(), 'x-spark-desktop-session': sessionToken } });
    const data = await response.json();
    if ((mode === 'team' || mode === 'large' || mode === 'retry') && data.nodes) {
      const rootNode = data.nodes[0];
      rootNode.bot = { id: 'spark', name: 'Spark', avatar: '♧', color: '#8bceb3' }; rootNode.role = 'Orchestrator'; rootNode.status = 'Coordinating';
      const worker = (id, name, role, status, state, avatar, color) => ({ ...rootNode, id, runId: id, bot: { id, name, avatar, color }, role, status, state, detail: id === 'mia' ? 'Connecting tasks, filters, and storage. Working from the shared design and storage guidance.' : 'Recorded activity for the layout fixture.', task: 'Build a simple task list app.' });
      data.title = 'Task list · build'; data.phase = 'work';
      data.messages = [{ id: 'question-fixture', senderRunId: 'mia', recipientRunId: data.runId, kind: 'question',
        body: 'Should tasks survive a browser reload?', reply: 'Yes. Verify saved tasks after reloading the actual page.',
        status: 'Reply received', created: Date.now(), waiting: false }];
      data.nodes = [rootNode, worker('picaso', 'Picaso', 'UI design', 'Design shared', 'completed', '♧', '#d9b058'), worker('mia', 'Mia', 'Implementation', 'Building app', 'working', 'M', '#b49af9'), worker('einstein', 'Einstein', 'From another chat', 'Context retrieved', 'source', 'E', '#9b9ba6')];
      data.edges = [{ id: 'a', from: data.runId, to: 'picaso', kind: 'assignment', label: 'Assigned task' }, { id: 'b', from: data.runId, to: 'mia', kind: 'assignment', label: 'Assigned task' }, { id: 'c', from: 'picaso', to: 'mia', kind: 'context', label: 'Context retrieved' }, { id: 'd', from: 'einstein', to: 'mia', kind: 'context', label: 'Context retrieved' }];
      if (mode === 'retry') {
        Object.assign(data.nodes[1], { status: 'Limit reached', state: 'attention', ended: Date.now() - 1000 });
        data.nodes.push({ ...worker('picaso-retry', 'Picaso', 'UI design', 'Responding', 'working', '♧', '#d9b058'),
          bot: data.nodes[1].bot, started: Date.now(), ended: null });
        data.edges.push({ id: 'retry', from: data.runId, to: 'picaso-retry', kind: 'assignment', label: 'Assigned task' });
      }
      if (mode === 'large') {
        data.nodes.push(worker('fixer', 'Fixer', 'Verification', 'Review completed', 'completed', 'F', '#8bceb3'), worker('mia-followup', 'Mia', 'Implementation', 'Applying review', 'working', 'M', '#b49af9'));
        data.edges.push({ id: 'e', from: 'mia', to: 'fixer', kind: 'assignment', label: 'Assigned task' }, { id: 'f', from: 'fixer', to: 'mia-followup', kind: 'assignment', label: 'Assigned task' });
      }
    }
    return route.fulfill({ response, json: data });
  });
  const input = page.getByRole('textbox', { name: 'Message', exact: true });
  await input.fill('Create a file named panel-fixture.txt with a short greeting.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const team = page.getByRole('tab', { name: 'Team', exact: true }), browser = page.getByRole('tab', { name: 'Browser' }), code = page.getByRole('tab', { name: 'Code & files' });
  await page.getByRole('button', { name: 'Team details', exact: true }).waitFor();
  assert.equal(await team.isVisible(), false, 'a new task preserves the quiet chat instead of opening a panel');
  await page.getByRole('button', { name: 'Team details', exact: true }).click();
  await team.waitFor(); assert.equal(await team.getAttribute('aria-selected'), 'true');
  await page.locator('.sp-team-node').first().waitFor(); assert.equal(await page.locator('.sp-team-node').count(), 1); checks.push('send keeps the quiet chat; explicit Team opens the real single owner');
  await browser.click(); await page.getByText('When the agent opens a browser, its live view will appear here.').waitFor();
  await browser.press('ArrowRight'); assert.equal(await code.getAttribute('aria-selected'), 'true'); await code.press('Home'); assert.equal(await team.getAttribute('aria-selected'), 'true'); checks.push('keyboard tab navigation');
  mode = 'team'; await page.locator('[data-agent-id="mia"]').waitFor();
  await page.locator('[data-agent-id="mia"]').click();
  assert.equal(await details.getByRole('button', { name: 'Expand details', exact: true }).getAttribute('aria-expanded'), 'false', 'selection preserves collapsed details');
  await details.getByRole('button', { name: 'Expand details', exact: true }).click();
  await details.getByText(/Connecting tasks/).waitFor();
  const exchange = details.locator('.sp-team-messages details');
  await exchange.getByText('Reply received', { exact: true }).click();
  await exchange.getByText('Should tasks survive a browser reload?', { exact: true }).waitFor();
  await exchange.getByText('Yes. Verify saved tasks after reloading the actual page.', { exact: true }).waitFor();
  checks.push('selected agent shows the recorded question, reply and receipt state');
  assert.equal(await page.locator('.sp-team-connections > path').count(), 4);
  await capture('team-wide'); checks.push('synthetic collaboration map and selected context sources');
  await exchange.getByText('Reply received', { exact: true }).click();
  await page.locator('[data-agent-id="picaso"]').click();
  mode = 'retry'; await details.getByText('Responding', { exact: true }).waitFor();
  assert.equal(await page.locator('.sp-team-node').count(), 4, 'limit recovery reuses the existing agent card');
  assert.equal(await page.locator('[data-agent-id="picaso-retry"]').count(), 0);
  assert.equal(await page.locator('[data-agent-id="picaso"]').getAttribute('aria-pressed'), 'true', 'selection survives recovery');
  await details.getByText('Previous work (1)', { exact: true }).click();
  await details.getByRole('button', { name: /Limit reached/ }).waitFor();
  await capture('team-retry'); checks.push('limit recovery replaces the original card and preserves selection and attempt history');
  mode = 'team'; await details.getByText('Previous work (1)', { exact: true }).waitFor({ state: 'hidden' });
  await resize(1680, 900); mode = 'large'; await page.locator('[data-agent-id="mia-followup"]').waitFor();
  const overview = page.locator('.sp-team-overview');
  assert.ok(await overview.evaluate(node => node.scrollHeight > node.clientHeight), 'deep team map needs scrolling');
  await page.locator('[data-agent-id="picaso"]').click(); await assertSelectedVisible('Picaso');
  await page.locator('[data-agent-id="mia"]').focus(); await page.locator('[data-agent-id="mia"]').press('Enter'); await assertSelectedVisible('Mia');
  await details.getByRole('button', { name: /Einstein/ }).click(); await assertSelectedVisible('Einstein');
  await details.getByRole('button', { name: 'Open source chat' }).waitFor();
  await page.locator('[data-agent-id="mia-followup"]').click(); await assertSelectedVisible('Mia');
  await details.getByText('Applying review', { exact: true }).waitFor();
  const scrollBefore = await overview.evaluate(node => node.scrollTop);
  await page.waitForTimeout(2400); await assertSelectedVisible('Mia');
  assert.ok(Math.abs(await overview.evaluate(node => node.scrollTop) - scrollBefore) < 2, 'polling preserves map scroll and selection');
  await capture('team-deep-selected'); checks.push('deep map keeps clicked, keyboard-selected and context-source details visible; polling preserves selection');
  mode = 'team'; await page.locator('[data-agent-id="mia-followup"]').waitFor({ state: 'detached' });
  mode = 'error'; await page.getByText(/Updates unavailable/).waitFor();
  // Keep the failure active through the click: background polling must not remove Retry before it can be used.
  const retryRequest = page.waitForRequest('**/api/runs/*/activity');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await retryRequest;
  mode = 'team';
  await page.getByText(/Updates unavailable/).waitFor({ state: 'hidden' }); checks.push('stale state and retry');
  await resize(390, 844); await page.waitForTimeout(300);
  assert.ok(await page.locator('.sp-team-view').evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'map fits 390px');
  await page.locator('[data-agent-id="picaso"]').click(); await assertSelectedVisible('Picaso');
  await page.locator('[data-agent-id="mia"]').click(); await assertSelectedVisible('Mia');
  assert.ok(await overview.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'scrolling map fits 390px');
  await capture('team-narrow'); checks.push('390px layout');
  await resize(1680, 1100); mode = 'real'; await browser.click();
  assert.ok(stream, 'real fake model request arrived');
  const first = stream; stream = null;
  reply(first, { calls: [{ name: 'write_file', args: { path: 'panel-fixture.txt', content: 'Hello from the team panel.\n' } }] });
  await page.waitForFunction(() => !!document.querySelector('[role="tab"][id$="-code"] i'));
  assert.equal(await browser.getAttribute('aria-selected'), 'true', 'automatic file preview does not steal Browser tab');
  await code.click(); await page.getByRole('region', { name: 'Code content' }).getByText('Hello from the team panel.', { exact: false }).waitFor(); checks.push('real file preview cached without stealing the selected tab');
  await team.click(); await code.click(); await page.getByRole('region', { name: 'Code content' }).waitFor(); checks.push('file survives switching to Team and back');
  await page.getByRole('button', { name: 'Edit file', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Edit panel-fixture.txt', exact: true }); await editor.fill('Unsaved fixture edit');
  await team.click(); assert.equal(await code.getAttribute('aria-selected'), 'true'); await page.getByText(/Save or cancel editing before/).waitFor();
  await page.getByRole('button', { name: 'Close task panel', exact: true }).click(); assert.equal(await editor.inputValue(), 'Unsaved fixture edit'); checks.push('dirty editor protected from tab switch and close');
  await page.getByRole('button', { name: 'Cancel edit', exact: true }).click(); await page.getByRole('button', { name: 'Discard edits', exact: true }).click(); await editor.waitFor({ state: 'hidden' });
  await team.click(); await page.locator('.sp-team-node').first().waitFor();
  await page.getByRole('button', { name: 'Close task panel', exact: true }).click(); await team.waitFor({ state: 'hidden' });
  await page.waitForTimeout(400); const before = polls; await page.waitForTimeout(2400); assert.equal(polls, before); checks.push('manual close stays closed and stops polling');
  await page.getByRole('button', { name: 'Team details', exact: true }).click(); await team.waitFor();
  await page.getByRole('button', { name: 'Stop agent', exact: true }).click(); await page.locator('.sp-team-node .sp-team-status').filter({ hasText: 'Stopped' }).waitFor(); checks.push('real Stop stays available and updates graph');
  await code.click(); await page.getByRole('button', { name: 'Edit file', exact: true }).click(); await editor.fill('Saved fixture edit'); await page.getByRole('button', { name: 'Save file', exact: true }).click(); await editor.waitFor({ state: 'hidden' }); checks.push('file saves after the agent stops');
  await page.getByRole('button', { name: 'Close task panel', exact: true }).click();
  await input.fill('Say hello again.'); await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await page.getByRole('button', { name: 'Stop agent', exact: true }).waitFor(); assert.equal(await team.isVisible(), false, 'next task does not reopen a closed panel');
  await page.getByRole('button', { name: 'Team details', exact: true }).click(); await team.waitFor(); assert.equal(await team.getAttribute('aria-selected'), 'true'); checks.push('next task respects the closed panel until explicitly opened');
  await page.getByRole('button', { name: 'Stop agent', exact: true }).click();
  await capture('single-owner');
  assert.deepEqual(errors, []);
  writeFileSync(join(output, 'proof.json'), JSON.stringify({ passed: true, checks, errors, personalProfileUsed: false, model: 'local mock', syntheticViews: ['multi-agent layout', 'poll error'] }, null, 2));
  console.log('PASS ' + checks.join(', '));
} catch (error) {
  if (app) { const page = await appWindow(app); writeFileSync(join(output, 'failure.txt'), await page.locator('body').innerText()); }
  throw error;
} finally {
  if (app) {
    // Let an in-flight polling fixture finish reading its response before Electron
    // disposes the request context; otherwise cleanup can fail after every assertion passed.
    for (const page of app.windows()) await page.unrouteAll({ behavior: 'wait' });
    await app.close();
  }
  await provider.close(); temp.cleanup();
}
