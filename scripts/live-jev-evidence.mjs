// Opt-in genuine Jev + chat-model + native Chromium check. No response interception.
// Uses an isolated profile; installed configuration is copied encrypted and never edited.
// SPARK_LIVE_JEV_EVIDENCE=1 SPARK_BUILD_DIR=.next-check node scripts/live-jev-evidence.mjs <stage>
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
import { selectBot } from './bot-menu-driver.mjs';

assert.equal(process.env.SPARK_LIVE_JEV_EVIDENCE, '1', 'Explicit live-service opt-in required');
const root = dirname(dirname(fileURLToPath(import.meta.url))), stage = resolve(process.argv[2] || root);
const preparedOnly = process.argv.includes('--prepared-recovery-only');
const build = process.env.SPARK_BUILD_DIR || '.next-check';
const output = join(root, 'tests/.tmp', `live-jev-evidence-${Date.now()}`), profile = join(output, 'profile'), workspace = join(output, 'workspace');
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
const installed = join(process.env.APPDATA, 'spark-chat'), names = ['config.env', 'config.secrets.json', 'Local State'];
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const originals = Object.fromEntries(names.map(name => [name, existsSync(join(installed, name)) ? hash(join(installed, name)) : null]));
const proof = { buildId: readFileSync(join(stage, build, 'BUILD_ID'), 'utf8').trim(), stage, output,
  actualElectron: true, realJev: true, realChatModel: !preparedOnly, providerMocks: false, routeMocks: false,
  copiedUserChats: false, model: 'glm-5.3-flash', passed: false, checks: {} };
let app, page, phase = 'prepare';
const api = (path, body) => page.evaluate(async ({ path, body }) => {
  const response = await fetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const value = await response.json();
  if (!response.ok) throw new Error(`Actual API ${path}: ${response.status} ${value.code || ''}`);
  return value;
}, { path, body });
function query(sql, ...args) {
  const database = new DatabaseSync(join(profile, 'spark-chat.db'), { readOnly: true });
  try { return database.prepare(sql).all(...args); } finally { database.close(); }
}
async function until(check, label, timeout = 300000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check(); if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 300));
  }
  throw new Error(`Timed out: ${label}`);
}
async function send(conversationId, content, extra = {}) {
  await page.evaluate(async body => {
    const response = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`Chat HTTP ${response.status}`);
    // Cancelling the observer must leave the durable work running normally.
    await response.body.cancel();
  }, { conversationId, commandId: randomUUID(), endpoint: 'local', model: proof.model, message: { content, attachments: [] }, ...extra });
  const row = await until(() => query("SELECT id,status,error,receipt FROM runs WHERE conversation_id=? AND status<>'running' ORDER BY started DESC LIMIT 1", conversationId)[0], 'genuine task completion');
  return { ...row, receipt: JSON.parse(row.receipt || 'null') };
}
try {
  for (const name of names.filter(name => name !== 'Local State')) if (originals[name]) copyFileSync(join(installed, name), join(profile, name));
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
    X_SEARCH_ENDPOINT: '', IMAGE_GENERATOR_ENDPOINT: '', LLAMA_MODEL_DIRS: join(output, 'no-models'), LLM_MODEL: proof.model });
  phase = 'launch';
  app = await _electron.launch({ executablePath: join(stage, 'node_modules/electron/dist/electron.exe'), args: [join(stage, 'electron/main.js')],
    cwd: launchFolder(join(output, 'launch')), env, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(30000);
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) if (window.webContents.getURL().startsWith('http')) window.webContents.setBackgroundThrottling(false);
  });
  assert.equal((await api('/api/conversations')).conversations.length, 0);
  const settings = await api('/api/agent-settings'), bots = (await api('/api/bots')).bots;
  const spark = bots.find(bot => bot.id === 'spark'), mia = bots.find(bot => bot.name === 'Mia'); assert.ok(spark && mia);
  for (const bot of [spark, mia]) await api('/api/bots', { ...bot, endpoint: 'local', model: proof.model });
  await api('/api/agent-settings', { ...settings.settings, revision: settings.revision, typeSafeEnabled: true,
    jevStartChecks: true, jevAnswerReview: true, maxRounds: 0, maxTaskRequests: 0, maxRunSeconds: 0,
    contextTokens: 32768, maxOutputTokens: 4096, approvalMode: 'auto', reducerEndpoint: '', reducerModel: '' });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const settingsPanel = page.getByRole('region', { name: 'Settings', exact: true });
  // 2026-12-19: the redesign of 3.3.0 split the section "Jev, X & search" in two (app/SettingsNavigation.tsx:10 and :14):
  // Jev and the explanation waited for below (app/AgentSettings.tsx:506) are under "Answer checks".
  await settingsPanel.getByRole('button', { name: 'Answer checks', exact: true }).click();
  await settingsPanel.getByText('Uncertainty alone does not start a correction.', { exact: false }).waitFor();
  await settingsPanel.getByRole('button', { name: 'Close settings', exact: true }).click();
  proof.checks.settingsRecoveryExplanation = true;

  if (!preparedOnly) {
  phase = 'real-jev-routing';
  const brief = 'Build a small self-contained NIGHT COFFEE website with an animated WebGL background. Use Mia for implementation and Spark for review. No images, external resources, network, packages or commands. Produce only night-coffee.html. First save the task contract, including this browser check: {"kind":"browser","target":"night-coffee.html","assertion":"webgl_rendered","selector":"#bg-canvas","animated":true,"description":"WebGL draws and changes its framebuffer"}. The canvas must be visible. Implement and verify the actual page, then deliver the verified website.';
  const route = await api('/api/bots/suggest', { botId: spark.id, endpoint: 'local', model: proof.model, message: brief });
  assert.ok(route.coding, 'Real routing should offer a coding workflow');
  assert.equal(route.coding.orchestratorBotId, spark.id); assert.equal(route.coding.workerBotId, mia.id);
  proof.checks.routing = { coding: route.coding, attributed: Boolean(route.jevUsageBatch) };
  const conversationId = (await api('/api/conversations', { title: 'Live Jev and browser evidence', bot_id: spark.id, codingTask: true,
    codingMode: 'automatic', codingWorkerBotId: mia.id, codingSourceBotId: spark.id, jevUsageBatch: route.jevUsageBatch })).conversation.id;
  phase = 'autonomous-coding';
  const run = await send(conversationId, brief, { codingTask: true, codingMode: 'automatic', jevUsageBatch: route.jevUsageBatch });
  proof.checks.website = { runId: run.id, status: run.status, verification: run.receipt?.verification };
  assert.equal(run.status, 'completed', run.error || 'Coding did not complete');
  assert.equal(run.receipt.verification.passed, true);
  const browserCheck = run.receipt.verification.results.find(result => result.check.kind === 'browser' && result.check.assertion === 'webgl_rendered');
  assert.ok(browserCheck?.passed, 'Actual browser framebuffer assertion must pass');
  const artifact = run.receipt.verification.artifacts.find(item => item.path === 'night-coffee.html');
  assert.ok(artifact); assert.equal(artifact.sha256, hash(join(workspace, artifact.path)));
  const children = query('SELECT r.id,r.status FROM coding_workers w JOIN runs r ON r.id=w.run_id WHERE w.parent_run_id=?', run.id);
  assert.ok(children.length && children.every(child => child.status === 'completed'));
  proof.checks.website.children = children;
  console.log('PASS actual Jev routing, real worker/coordinator, native animated WebGL verification.');

  phase = 'actual-ui-delivery';
  await page.reload(); await selectBot(page, spark.name);
  await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  // 2026-12-19: the redesign of 3.3.0 lists the files under an answer as rows (fileRow and RunFiles in
  // app/RunReceiptView.tsx:26-37 and :79) where main had a group named "Website". A verified website's row carries the
  // caption "Website" (:32, :58) and the same two buttons (:33, app/ArtifactPreview.tsx:22); found as
  // scripts/ui-architecture-integration.mjs finds it.
  const website = page.locator('.sp-result-files .sp-result-file').filter({ has: page.locator('small', { hasText: /^Website$/ }) }).first(); await website.waitFor();
  assert.equal(await website.getByRole('button', { name: 'Open night-coffee.html in default app', exact: true }).isVisible(), true);
  await website.getByRole('button', { name: 'Review night-coffee.html', exact: true }).click();
  await page.getByRole('complementary', { name: 'Code review', exact: true }).getByRole('heading', { name: 'night-coffee.html', exact: true }).waitFor();
  await page.screenshot({ path: join(output, 'verified-website.png'), timeout: 15000 });
  proof.checks.website.deliveredInUi = true;

  phase = 'real-noncoding-review';
  writeFileSync(join(workspace, 'release-evidence.txt'), 'Internal test product: Night Coffee. Launch date: 12 November 2026. Stock: 24 bags. All three statements belong to this authored test document, not a real product announcement.\n');
  const reviewChat = (await api('/api/conversations', { title: 'Live factual evidence review', bot_id: spark.id })).conversation.id;
  const reviewed = await send(reviewChat, 'Stay with Spark. Read release-evidence.txt and give the launch date and stock in two short sentences. Explicitly identify this as an authored test document. Use only its contents, do not browse, create files or delegate.', { keepCurrentBot: true });
  const messages = query("SELECT name,content,state FROM messages WHERE run_id=? AND role='tool'", reviewed.id);
  const answer = query("SELECT content FROM messages WHERE run_id=? AND role='assistant' AND content<>'' ORDER BY created DESC,rowid DESC LIMIT 1", reviewed.id)[0]?.content || '';
  assert.match(answer, /12 November 2026|November 12,? 2026/);
  assert.match(answer, /24\s+bags/);
  assert.ok(messages.some(row => row.name === 'read_file' && row.state === 'done'));
  const review = messages.find(row => row.name === 'review_answer'); assert.ok(review, 'Real Jev final review must execute');
  const reviewedValue = JSON.parse(review.content);
  proof.checks.factualReview = { runId: reviewed.id, status: reviewed.status, review: reviewedValue, answer,
    recoveryCount: messages.filter(row => row.name === 'review_answer' && JSON.parse(row.content).recovery).length };
  assert.equal(reviewed.status, 'completed', reviewed.error || 'Factual review did not complete');
  assert.notEqual(reviewedValue.status, 'unavailable');
  assert.ok(['supported', 'uncertain'].includes(reviewedValue.status));
  console.log('PASS actual file read, actual chat-model answer and real Jev evidence review.');

  phase = 'real-small-context';
  const currentSettings = await api('/api/agent-settings');
  await api('/api/agent-settings', { ...currentSettings.settings, revision: currentSettings.revision, contextTokens: 16384 });
  let records = '', recordCount = 0;
  while (Buffer.byteLength(records) < 8192) {
    recordCount++;
    records += `Record-${String(recordCount).padStart(4, '0')}: authored context test; measurement ${recordCount * 17}; status checked.\n`;
  }
  const lastRecord = `Record-${String(recordCount).padStart(4, '0')}`;
  const smallChat = (await api('/api/conversations', { title: 'Live 16k context and pasted input', bot_id: spark.id })).conversation.id;
  const smallRun = await send(smallChat, `Stay with Spark. From the authored rows below report the first and last Record identifiers. Also read release-evidence.txt and report its stock. Answer in three short lines. Do not use commands, browse, delegate or write files.\n\n${records}`, { keepCurrentBot: true });
  const smallAnswer = query("SELECT content FROM messages WHERE run_id=? AND role='assistant' AND content<>'' ORDER BY created DESC,rowid DESC LIMIT 1", smallRun.id)[0]?.content || '';
  assert.equal(smallRun.status, 'completed', smallRun.error || '16k context run did not complete');
  assert.ok(smallAnswer.includes('Record-0001') && smallAnswer.includes(lastRecord));
  assert.match(smallAnswer, /24\s+bags/i);
  assert.ok(query("SELECT id FROM messages WHERE run_id=? AND role='tool' AND name='read_file' AND state='done'", smallRun.id).length);
  proof.checks.smallContext = { runId: smallRun.id, configuredContext: 16384, pastedBytes: Buffer.byteLength(records), status: smallRun.status, answer: smallAnswer };
  console.log('PASS actual 16k configured context with 8 KiB pasted input and real file read.');
  }

  phase = 'real-jev-prepared-recovery';
  // The application has decrypted its own copied credentials in memory. Pass them
  // directly to a child process; never return secrets through Playwright or a file.
  const recovery = await app.evaluate(async (_electron, input) => {
    const { spawn } = process.getBuiltinModule('node:child_process');
    const childEnv = { ...process.env };
    delete childEnv.ELECTRON_RUN_AS_NODE; delete childEnv.NODE_OPTIONS;
    return await new Promise(resolve => {
      const child = spawn(input.node, ['--experimental-strip-types', input.script, '--live'],
        { cwd: input.stage, env: childEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      let stdout = '', settled = false;
      const finish = result => { if (!settled) { settled = true; clearTimeout(timer); resolve(result); } };
      const timer = setTimeout(() => { child.kill(); finish({ exitCode: null, timedOut: true }); }, 180000);
      child.stdout.on('data', chunk => { stdout += chunk.toString(); });
      child.on('error', () => finish({ exitCode: null, launchFailed: true }));
      child.on('exit', code => {
        let result;
        try { result = JSON.parse(stdout.trim().split('\n').at(-1)); } catch { result = null; }
        finish({ exitCode: code, result });
      });
    });
  }, { node: process.execPath, script: join(stage, 'scripts/live-jev-recovery.mjs'), stage });
  proof.checks.preparedRecovery = recovery;
  assert.equal(recovery.exitCode, 0, 'Actual Jev prepared-candidate recovery probe must finish');
  assert.equal(recovery.result?.passed, true);
  console.log('PASS real Jev on explicitly prepared corrections, repeated findings and Stop.');

  proof.passed = true;
} catch (error) {
  proof.failure = { phase, message: error.message }; process.exitCode = 1;
} finally {
  if (page && !page.isClosed()) {
    try {
      for (const run of query("SELECT id FROM runs WHERE status='running'")) await api(`/api/runs/${run.id}/stop`, {});
    } catch { /* Application shutdown terminates only this driver's isolated profile. */ }
  }
  if (app) await app.close().catch(() => {});
  if (existsSync(join(profile, 'spark-chat.db'))) {
    const reportPath = join(output, 'jev-outcomes.json');
    const report = spawnSync(process.execPath, [join(stage, 'scripts/jev-outcomes-report.mjs'), '--db', join(profile, 'spark-chat.db'), '--out', reportPath],
      { cwd: stage, windowsHide: true, encoding: 'utf8', timeout: 30000 });
    proof.checks.outcomesReport = { exitCode: report.status, path: reportPath };
    if (report.status !== 0) { proof.passed = false; process.exitCode = 1; }
  }
  for (const name of ['config.env', 'config.secrets.json', 'config.mcp-secrets.json', 'Local State']) if (existsSync(join(profile, name))) unlinkSync(join(profile, name));
  proof.installedConfigurationUnchanged = names.every(name => originals[name] === (existsSync(join(installed, name)) ? hash(join(installed, name)) : null));
  if (!proof.installedConfigurationUnchanged) { proof.passed = false; process.exitCode = 1; }
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify({ passed: proof.passed, phase, proof: join(output, 'proof.json'), failure: proof.failure || null }));
}
