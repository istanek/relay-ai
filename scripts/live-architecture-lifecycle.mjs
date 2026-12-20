// Genuine provider + native Electron. Faults are real transport loss/reload,
// not canned API responses. Every write belongs to this isolated test profile.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
import { selectBot } from './bot-menu-driver.mjs';

assert.equal(process.env.SPARK_LIVE_ARCHITECTURE, '1', 'Explicit genuine-provider opt-in required');
const root = dirname(dirname(fileURLToPath(import.meta.url))), stage = resolve(process.argv[2] || root);
const build = process.env.SPARK_BUILD_DIR || '.next-check';
const output = join(root, 'tests/.tmp', `live-architecture-${Date.now()}`), profile = join(output, 'profile'), workspace = join(output, 'workspace');
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
const installed = join(process.env.APPDATA, 'spark-chat'), names = ['config.env', 'config.secrets.json'];
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const originals = Object.fromEntries(names.map(name => [name, existsSync(join(installed, name)) ? hash(join(installed, name)) : null]));
const proof = { buildId: readFileSync(join(stage, build, 'BUILD_ID'), 'utf8').trim(), stage, output, profile, workspace,
  actualElectron: true, realProvider: true, model: 'glm-5.3-flash', providerMocks: false, routeMocks: false,
  copiedUserChats: false, passed: false, checks: {} };
let app, page, appProcess, phase = 'prepare', conversationId;
const api = (path, body, method = body === undefined ? 'GET' : 'POST') => page.evaluate(async ({ path, body, method }) => {
  const response = await fetch(path, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  const data = await response.json(); if (!response.ok) throw new Error(`Actual API ${path}: ${response.status} ${data.code || ''}`); return data;
}, { path, body, method });
function query(sql, ...args) {
  const handle = new DatabaseSync(join(profile, 'spark-chat.db'), { readOnly: true });
  try { return handle.prepare(sql).all(...args); } finally { handle.close(); }
}
async function until(check, label, timeout = 120000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const found = await check(); if (found) return found; await new Promise(resolve => setTimeout(resolve, 150)); }
  throw new Error(`Timed out: ${label}`);
}
async function openChat(id) {
  await page.reload();
  const data = await api(`/api/conversations/${id}`), bots = (await api('/api/bots')).bots;
  const bot = bots.find(item => item.id === data.conversation.bot_id);
  await selectBot(page, bot.name);
  await page.locator(`[data-conversation-id="${id}"] .sp-rail-item`).click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
}
try {
  for (const name of names) if (originals[name]) copyFileSync(join(installed, name), join(profile, name));
  const encrypted_key = JSON.parse(readFileSync(join(installed, 'Local State'), 'utf8')).os_crypt?.encrypted_key;
  assert.equal(typeof encrypted_key, 'string');
  writeFileSync(join(profile, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key } }));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile,
    SPARK_CHAT_DB: join(profile, 'spark-chat.db'), SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'),
    SPARK_LOG_DIR: join(profile, 'logs'), AGENT_WORKSPACE: workspace, AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false',
    SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', OBSIDIAN_VAULT: '', REDUCER_ENDPOINT: '', REDUCER_MODEL: '',
    LLAMA_MODEL_DIRS: join(output, 'no-models'), LLM_MODEL: 'glm-5.3-flash' });
  phase = 'launch';
  app = await _electron.launch({ executablePath: join(stage, 'node_modules/electron/dist/electron.exe'), args: [join(stage, 'electron/main.js')],
    cwd: launchFolder(join(output, 'launch')), env, timeout: 60000 });
  appProcess = app.process(); page = await appWindow(app); page.setDefaultTimeout(30000);
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  proof.visible = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http'));
    window.webContents.setBackgroundThrottling(false); window.show(); return window.isVisible();
  });
  assert.equal((await api('/api/conversations')).conversations.length, 0);
  const settings = await api('/api/agent-settings'), bots = (await api('/api/bots')).bots;
  const spark = bots.find(bot => bot.id === 'spark'), mia = bots.find(bot => bot.name === 'Mia'); assert.ok(spark && mia);
  for (const bot of [spark, mia]) await api('/api/bots', { ...bot, endpoint: 'local', model: 'glm-5.3-flash' });
  await api('/api/agent-settings', { ...settings.settings, revision: settings.revision, typeSafeEnabled: false,
    maxRounds: 0, maxTaskRequests: 40, maxRunSeconds: 240, maxOutputTokens: 4096, approvalMode: 'auto', reducerEndpoint: '', reducerModel: '' });

  phase = 'real-command-queue-stop';
  conversationId = (await api('/api/conversations', { title: 'Architecture Stop and queue proof', bot_id: 'spark' })).conversation.id;
  await openChat(conversationId);
  const box = page.getByRole('textbox', { name: 'Message', exact: true });
  await box.fill('Stay with Spark; do not delegate. Run exactly one read-only diagnostic command: Start-Sleep -Seconds 30; Write-Output "diagnostic done". Declare outputs: [] on run_command. Do not create files or a task contract. After the command return a one-line summary.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const operation = await until(() => query("SELECT o.run_id,o.state FROM tool_operations o JOIN runs r ON r.id=o.run_id WHERE r.conversation_id=? AND o.tool='run_command' AND o.state='executing'", conversationId)[0], 'real PowerShell command executing');
  const retained = 'Reply with exactly: Retained instruction delivered.';
  await box.fill(retained); await box.press('Enter');
  await page.getByRole('list', { name: 'Queued messages', exact: true }).getByText(retained, { exact: true }).waitFor();
  const queue = query("SELECT id,state FROM user_commands WHERE conversation_id=? AND kind='steering'", conversationId);
  assert.equal(queue.length, 1); assert.equal(queue[0].state, 'queued');
  // Actual renderer networking is disconnected; the server and real shell keep running.
  await page.context().setOffline(true); await page.waitForTimeout(600); await page.context().setOffline(false);
  await openChat(conversationId);
  await page.getByRole('list', { name: 'Queued messages', exact: true }).getByText(retained, { exact: true }).waitFor();
  assert.equal(query('SELECT id FROM runs WHERE conversation_id=?', conversationId).length, 1);
  const stoppedAt = Date.now();
  await page.getByRole('button', { name: 'Stop agent', exact: true }).click();
  const stopped = await until(() => query("SELECT id,status,cancel_requested,ended FROM runs WHERE id=? AND status<>'running'", operation.run_id)[0], 'durable stopped run', 15000);
  assert.equal(stopped.status, 'stopped'); assert.ok(stopped.cancel_requested);
  await until(async () => (await box.inputValue()).includes(retained), 'retained instruction in composer');
  await page.waitForTimeout(1500);
  assert.equal(query('SELECT id FROM runs WHERE conversation_id=?', conversationId).length, 1, 'Stop cannot auto-start retained work');
  await openChat(conversationId);
  await until(async () => (await box.inputValue()).includes(retained), 'retained draft survives reload');
  proof.checks.stopAndRetention = { runId: stopped.id, queueId: queue[0].id, stopMs: stopped.ended - stoppedAt, durableStop: true, noAutomaticRestart: true, transportLossAndReload: true };
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const resumed = await until(() => query("SELECT id,status FROM runs WHERE conversation_id=? AND id<>? AND status<>'running'", conversationId, stopped.id)[0], 'explicit retained send');
  assert.equal(resumed.status, 'completed');
  assert.equal(query('SELECT state,consumed_run_id FROM user_commands WHERE id=?', queue[0].id)[0].state, 'consumed');
  assert.equal(query("SELECT count(*) AS n FROM messages WHERE conversation_id=? AND role='user' AND content=?", conversationId, retained)[0].n, 1);
  proof.checks.explicitRetainedSend = { runId: resumed.id, singleTranscriptCopy: true };
  console.log('PASS actual PowerShell, queued UI message, real network loss/reload, Stop and explicit resubmission.');

  phase = 'genuine-worker-and-artifact';
  conversationId = (await api('/api/conversations', { title: 'Architecture website proof', bot_id: 'spark', codingTask: true,
    codingMode: 'automatic', codingWorkerBotId: mia.id, codingSourceBotId: 'spark' })).conversation.id;
  await openChat(conversationId);
  const commandId = randomUUID();
  const body = { conversationId, commandId, codingTask: true, codingMode: 'automatic', message: {
    content: 'Create a small self-contained architecture-proof.html landing page for NIGHT COFFEE. Mia implements, Spark reviews. Use no network, images, packages or external resources. Define structured file_exists and file_contains checks for architecture-proof.html and NIGHT COFFEE. Delegate implementation to Mia, then run independent verification and deliver the verified website. Keep scope to this one file.', attachments: [] } };
  // A real duplicate POST while a genuine model works must attach to one accepted command.
  const sent = await page.evaluate(async body => {
    const response = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`Chat HTTP ${response.status}`);
    await response.body.cancel(); return true;
  }, body);
  assert.equal(sent, true);
  const duplicate = await api('/api/chat', body);
  assert.equal(duplicate.duplicate, true);
  const parent = await until(() => query("SELECT id,status,receipt FROM runs WHERE conversation_id=? AND status<>'running'", conversationId)[0], 'genuine Mia + Spark task', 300000);
  const children = query('SELECT r.id,r.status FROM coding_workers w JOIN runs r ON r.id=w.run_id WHERE w.parent_run_id=?', parent.id);
  const receipt = JSON.parse(parent.receipt);
  assert.ok(children.length); assert.equal(parent.status, 'completed'); assert.equal(receipt.verification.passed, true);
  assert.equal(query('SELECT count(*) AS n FROM runs WHERE conversation_id=?', conversationId)[0].n, 1);
  const artifact = receipt.verification.artifacts.find(item => item.path === 'architecture-proof.html'); assert.ok(artifact);
  assert.equal(artifact.sha256, hash(join(workspace, artifact.path)));
  await openChat(conversationId);
  // 2026-12-19: the redesign of 3.3.0 lists the files under an answer as rows (fileRow and RunFiles in
  // app/RunReceiptView.tsx:26 and :42). A verified website's row carries the caption "Website" and the same Review
  // button; it was a group named "Website" (0e29acb:app/RunReceiptView.tsx:53). As in scripts/ui-architecture-integration.mjs.
  const website = page.locator('.sp-result-files .sp-result-file').filter({ has: page.locator('small', { hasText: /^Website$/ }) }).first(); await website.waitFor();
  await website.getByRole('button', { name: 'Review architecture-proof.html', exact: true }).click();
  await page.getByRole('complementary', { name: 'Code review', exact: true }).getByRole('heading', { name: 'architecture-proof.html', exact: true }).waitFor();
  await page.screenshot({ path: join(output, 'verified-website.png'), timeout: 10000 });
  const rendered = await app.evaluate(async ({ BrowserWindow }, file) => {
    const preview = new BrowserWindow({ width: 1100, height: 800, show: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
    const errors = []; preview.webContents.on('console-message', (_event, level, message) => { if (level === 3) errors.push(message); });
    try {
      await preview.loadFile(file);
      const body = await preview.webContents.executeJavaScript('document.body.innerText');
      return { nightCoffeeVisible: /NIGHT\s*COFFEE/i.test(body), consoleErrors: errors.length, nativeBrowser: true };
    } finally { preview.destroy(); }
  }, join(workspace, artifact.path));
  assert.equal(rendered.nightCoffeeVisible, true); assert.equal(rendered.consoleErrors, 0);
  proof.checks.genuineOrchestration = { parentRunId: parent.id, children, verificationPassed: true, htmlSha256: artifact.sha256, duplicateCommandSingleRun: true, websiteControlVisible: true, rendered };
  console.log('PASS genuine Mia implementation, Spark review, same-UUID deduplication and visible verified website.');
  proof.passed = true;
} catch (error) { proof.failurePhase = phase; proof.failure = error.message.slice(0, 500); throw error; }
finally {
  if (app && page) {
    await page.context().setOffline(false).catch(() => {});
    if (existsSync(join(profile, 'spark-chat.db'))) for (const run of query("SELECT id FROM runs WHERE status='running'")) await api(`/api/runs/${run.id}/stop`, undefined, 'POST').catch(() => {});
    await Promise.race([app.close().catch(() => {}), new Promise(resolve => setTimeout(resolve, 12000))]);
    if (appProcess.exitCode === null) await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  }
  for (const name of [...names, 'Local State', 'config.secrets.mcp.json']) { try { unlinkSync(join(profile, name)); } catch (error) { if (error.code !== 'ENOENT') proof.secretCleanupFailed = true; } }
  proof.copiedCredentialsRemoved = [...names, 'Local State'].every(name => !existsSync(join(profile, name)));
  proof.installedConfigUnchanged = names.every(name => originals[name] === (existsSync(join(installed, name)) ? hash(join(installed, name)) : null));
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2)); console.log(`Proof: ${join(output, 'proof.json')}`);
}
