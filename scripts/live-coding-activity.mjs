// Opt-in real chat-model + coding dispatcher + native UI activity check.
// No provider/route mocks, synthetic run rows, or copied personal conversations.
// SPARK_LIVE_CODING_ACTIVITY=1 SPARK_BUILD_DIR=.next-check node scripts/live-coding-activity.mjs <stage>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
import { openBotMenu, selectBot } from './bot-menu-driver.mjs';

assert.equal(process.env.SPARK_LIVE_CODING_ACTIVITY, '1', 'Explicit live-service opt-in required');
assert.ok(process.argv[2] && !process.argv[2].startsWith('--'), 'Pass the frozen stage path');
const root = dirname(dirname(fileURLToPath(import.meta.url))), stage = resolve(process.argv[2]);
const build = process.env.SPARK_BUILD_DIR || '.next-check';
const output = join(root, 'tests/.tmp', `live-coding-activity-${Date.now()}`), profile = join(output, 'profile'), workspace = join(output, 'workspace');
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
assert.equal(existsSync(join(stage, '.env.local')), false, 'No stage credential fallback');
const installed = join(process.env.APPDATA, 'spark-chat'), configNames = ['config.env', 'config.secrets.json', 'Local State'];
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const originals = Object.fromEntries(configNames.map(name => [name, existsSync(join(installed, name)) ? hash(join(installed, name)) : null]));
const model = 'glm-5.3-flash', endpoint = 'local';
const proof = { buildId: readFileSync(join(stage, build, 'BUILD_ID'), 'utf8').trim(), stage, output,
  actualElectron: true, actualModel: model, providerMocks: false, routeMocks: false, seededRunStates: false,
  copiedUserChats: false, invocation: 'Existing coding route; actual composer Send and streamed UI; observed real API and database',
  jevCallsRequested: false, passed: false, checks: {}, transitions: [] };
let app, page, conversationId, phase = 'prepare';
function proofJson(value) {
  return JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== 'object' || !Object.hasOwn(item, 'avatarImage')) return item;
    const { avatarImage, ...rest } = item;
    return { ...rest, hasAvatarImage: typeof avatarImage === 'string' && avatarImage.length > 0 };
  }, 2);
}
const api = (path, body) => page.evaluate(async ({ path, body }) => {
  const response = await fetch(path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const value = await response.json();
  if (!response.ok) throw new Error(`Actual API ${path}: ${response.status} ${value.code || ''}`);
  return value;
}, { path, body });
function query(sql, ...args) {
  const database = new DatabaseSync(join(profile, 'spark-chat.db'), { readOnly: true });
  try { return database.prepare(sql).all(...args); } finally { database.close(); }
}
async function until(check, label, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check(); if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out: ${label}`);
}
async function captureRoles(name, activity, reviewerPhase, workerPhase) {
  const region = page.getByRole('region', { name: 'Team activity', exact: true });
  if (!await region.isVisible()) await page.getByRole('button', { name: /^Team activity:/ }).click();
  const selector = surface => `[data-coding-surface="${surface}"][data-conversation-id="${conversationId}"]`;
  const header = page.locator(selector('header'));
  const summary = reviewerPhase === 'reviewing' ? 'Reviewing' : workerPhase === 'coding' ? 'Coding' : 'Working';
  if (await header.locator('.sp-activity-summary').innerText() !== summary) return false;
  for (const surface of ['activity']) {
    const scope = page.locator(selector(surface));
    if (!await scope.locator(`[data-coding-role="reviewer"][data-phase="${reviewerPhase}"]`).isVisible()
      || !await scope.locator(`[data-coding-role="worker"][data-phase="${workerPhase}"]`).isVisible()) return false;
  }
  // Match the UI against actual API state, not only against expected wording.
  for (const surface of ['activity']) for (const role of ['reviewer', 'worker']) {
    const chip = page.locator(selector(surface)).locator(`[data-coding-role="${role}"]`);
    // A legitimate UI poll can move to the next phase between locator reads.
    // Retry that observation; permanently incorrect output still fails the required captures.
    if (await chip.getAttribute('data-bot-id') !== activity[role].bot.id || await chip.getAttribute('data-run-id') !== activity[role].runId
      || !(await chip.innerText()).includes(activity[role].bot.name) || !(await chip.innerText()).includes(activity[role].label)) return false;
  }
  const menu = await openBotMenu(page);
  let botMenu;
  try {
    const worker = menu.getByRole('button', { name: activity.worker.bot.name, exact: true });
    const reviewer = menu.getByRole('button', { name: activity.reviewer.bot.name, exact: true });
    const workerStatus = workerPhase === 'coding' ? 'working' : 'waiting';
    const reviewerStatus = reviewerPhase === 'reviewing' ? 'working' : 'waiting';
    botMenu = {
      selectedWorkerLabel: await page.locator('.sp-bot-trigger').getAttribute('aria-description'),
      workerStatus: await worker.getAttribute('data-bot-status'), workerLabel: await worker.getAttribute('data-bot-status-label'),
      workerWorkingIcon: await worker.getByRole('img', { name: 'Bot is working', exact: true }).count(),
      reviewerStatus: await reviewer.getAttribute('data-bot-status'), reviewerLabel: await reviewer.getAttribute('data-bot-status-label'),
      reviewerWorkingIcon: await reviewer.getByRole('img', { name: 'Bot is working', exact: true }).count(),
    };
    if (botMenu.selectedWorkerLabel !== activity.worker.label || botMenu.workerStatus !== workerStatus || botMenu.workerLabel !== activity.worker.label
      || botMenu.workerWorkingIcon !== Number(workerStatus === 'working') || botMenu.reviewerStatus !== reviewerStatus
      || botMenu.reviewerLabel !== activity.reviewer.label || botMenu.reviewerWorkingIcon !== Number(reviewerStatus === 'working')) return false;
    await page.screenshot({ path: join(output, `${name}-bot-menu.png`), timeout: 15000 });
  } finally { await page.getByRole('button', { name: 'Close team menu', exact: true }).click(); }
  if (!await region.isVisible()) await page.getByRole('button', { name: /^Team activity:/ }).click();
  const screenshot = join(output, `${name}.png`);
  await page.screenshot({ path: screenshot, timeout: 15000 });
  proof.checks[name] = { observedAt: Date.now(), runId: activity.runId, reviewer: activity.reviewer, worker: activity.worker,
    headerAndTeamActivity: true, botMenu, screenshot };
  return true;
}
try {
  for (const name of configNames.filter(name => name !== 'Local State')) if (originals[name]) copyFileSync(join(installed, name), join(profile, name));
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
    X_SEARCH_ENDPOINT: '', IMAGE_GENERATOR_ENDPOINT: '', LLAMA_MODEL_DIRS: join(output, 'no-models'), LLM_MODEL: model });
  phase = 'launch';
  app = await _electron.launch({ executablePath: join(stage, 'node_modules/electron/dist/electron.exe'), args: [join(stage, 'electron/main.js')],
    cwd: launchFolder(join(output, 'launch')), env, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(15000);
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) if (window.webContents.getURL().startsWith('http')) {
      window.setSize(1440, 900); window.webContents.setBackgroundThrottling(false);
    }
  });
  assert.ok(await page.evaluate(() => innerWidth > 1000), 'The desktop header role chips require a desktop-width viewport');
  assert.equal((await api('/api/conversations')).conversations.length, 0);
  const settings = await api('/api/agent-settings'), bots = (await api('/api/bots')).bots;
  const spark = bots.find(bot => bot.id === 'spark'), mia = bots.find(bot => bot.name === 'Mia'); assert.ok(spark && mia);
  const mainTools = ['set_task_contract', 'dispatch_coding_worker', 'read_file', 'verify_task', 'update_plan', 'list_files'];
  const workerTools = ['write_file', 'edit_file', 'read_file', 'verify_task', 'list_files', 'update_plan'];
  for (const bot of [spark, mia]) await api('/api/bots', { ...bot, endpoint, model, tools: bot.id === spark.id ? mainTools : workerTools });
  await api('/api/agent-settings', { ...settings.settings, revision: settings.revision, typeSafeEnabled: false,
    jevStartChecks: false, jevAnswerReview: false, jevAssistance: false, maxRounds: 0, maxTaskRequests: 40, maxRunSeconds: 240,
    contextTokens: 32768, maxOutputTokens: 3072, approvalMode: 'auto', reducerEndpoint: '', reducerModel: '' });
  conversationId = (await api('/api/conversations', { title: 'Live coding team activity', bot_id: spark.id, codingTask: true,
    codingMode: 'automatic', codingWorkerBotId: mia.id, codingSourceBotId: spark.id })).conversation.id;
  await page.reload(); await selectBot(page, spark.name);
  await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
  const prompt = 'Build one tiny self-contained HTML file activity-check.html. Use Mia for implementation and Spark for review. It must have the heading "Team activity check", the paragraph "Ready for review", and simple inline CSS. No JavaScript, images, WebGL, external resources, packages, commands, or other files. First save structured file_exists and file_contains checks for those exact texts. Have Mia implement the file; Spark must then read the actual current file itself and run verify_task before delivering the result.';
  phase = 'real-coding-and-ui-observation';
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(prompt);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  proof.checks.sentThroughComposer = true;
  const deadline = Date.now() + 270000;
  let terminal, lastTransition = '';
  while (Date.now() < deadline) {
    const chat = (await api('/api/conversations')).conversations.find(item => item.id === conversationId);
    const parent = query('SELECT id,status,cancel_requested FROM runs WHERE conversation_id=? ORDER BY started DESC,rowid DESC LIMIT 1', conversationId)[0];
    const children = parent ? query('SELECT r.id,r.status,r.conversation_id FROM coding_workers w JOIN runs r ON r.id=w.run_id WHERE w.parent_run_id=? ORDER BY r.started,r.rowid', parent.id) : [];
    const child = children.at(-1), activity = chat?.codingActivity;
    // API and SQLite are separately read snapshots. A child can legitimately finish
    // between them: only assert phase semantics when the API brackets agree.
    const after = (await api('/api/conversations')).conversations.find(item => item.id === conversationId);
    const signature = value => JSON.stringify([value?.running, value?.lastRunId, value?.lastRunStatus, value?.codingActivity]);
    if (signature(chat) !== signature(after)) {
      await new Promise(resolve => setTimeout(resolve, 250));
      continue;
    }
    if (activity) {
      assert.equal(activity.runId, parent.id); assert.equal(activity.reviewer.bot.id, spark.id); assert.equal(activity.worker.bot.id, mia.id);
      const transition = JSON.stringify([parent.status, child?.status, activity.reviewer.phase, activity.worker.phase]);
      if (transition !== lastTransition) { proof.transitions.push({ at: Date.now(), parentStatus: parent.status, childStatus: child?.status,
        parentRunId: parent.id, childRunId: child?.id, reviewerPhase: activity.reviewer.phase, workerPhase: activity.worker.phase }); lastTransition = transition; }
      if (parent.status === 'running' && child?.status === 'running') {
        assert.equal(activity.reviewer.phase, 'waiting'); assert.equal(activity.worker.phase, 'coding');
        if (!proof.checks.workerCodingReviewerWaiting) await captureRoles('workerCodingReviewerWaiting', activity, 'waiting', 'coding');
      }
      if (parent.status === 'running' && child?.status === 'completed') {
        assert.equal(activity.reviewer.phase, 'reviewing'); assert.equal(activity.worker.phase, 'returned');
        if (!proof.checks.workerReturnedReviewerReviewing) await captureRoles('workerReturnedReviewerReviewing', activity, 'reviewing', 'returned');
      }
    }
    if (parent && parent.status !== 'running') { terminal = parent; break; }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.ok(terminal, 'The bounded actual coding task must terminate');
  assert.equal(terminal.status, 'completed', 'The real coding workflow did not complete');
  assert.ok(proof.checks.workerCodingReviewerWaiting, 'Must observe the actual active child and waiting reviewer in both UI surfaces');
  assert.ok(proof.checks.workerReturnedReviewerReviewing, 'Must observe actual parent review after the child returned in both UI surfaces');
  const final = query('SELECT id,status,receipt FROM runs WHERE id=?', terminal.id)[0], receipt = JSON.parse(final.receipt || 'null');
  const children = query('SELECT r.id,r.status,r.ended,r.conversation_id FROM coding_workers w JOIN runs r ON r.id=w.run_id WHERE w.parent_run_id=? ORDER BY r.started,r.rowid', terminal.id);
  const tools = query("SELECT id,name,state,created,content FROM messages WHERE run_id=? AND role='tool' ORDER BY created,rowid", terminal.id);
  const latest = children.at(-1);
  assert.ok(children.length && children.every(child => child.status === 'completed'));
  assert.ok(tools.some(tool => tool.name === 'dispatch_coding_worker' && tool.state === 'done'));
  assert.ok(tools.some(tool => tool.name === 'read_file' && tool.state === 'done' && tool.created >= latest.ended));
  assert.ok(tools.some(tool => tool.name === 'verify_task' && tool.state === 'done' && tool.created >= latest.ended));
  assert.equal(receipt?.verification?.passed, true);
  const artifact = receipt.verification.artifacts.find(item => item.path === 'activity-check.html');
  assert.ok(artifact); assert.equal(artifact.sha256, hash(join(workspace, artifact.path)));
  assert.equal(query("SELECT id FROM messages WHERE role='tool' AND name IN ('run_command','generate_image','fetch_page','web_search','x_search')").length, 0);
  const listed = (await api('/api/conversations')).conversations;
  assert.ok(children.every(child => !listed.some(chat => chat.id === child.conversation_id)), 'Implementation attempts must remain hidden sidebar records');
  proof.checks.actualWorkflow = { parentRunId: final.id, status: final.status, children,
    parentTools: tools.map(({ id, name, state, created }) => ({ id, name, state, created })), verificationPassed: true, artifact,
    childrenHiddenFromSidebar: true, noImageOrCommandOrWebTools: true };
  phase = 'terminal-ui';
  await until(async () => {
    const activity = (await api('/api/conversations')).conversations.find(chat => chat.id === conversationId)?.codingActivity;
    if (!activity || activity.reviewer.phase !== 'completed' || activity.worker.phase !== 'completed') return false;
    // Open the task again if its terminal activity notification has already been marked read.
    const scope = page.locator(`[data-coding-surface="header"][data-conversation-id="${conversationId}"]`);
    if (await scope.locator('.sp-activity-summary').innerText() !== 'Completed') return false;
    proof.checks.terminalRoles = activity;
    return true;
  }, 'completed header roles');
  await page.screenshot({ path: join(output, 'completed.png'), timeout: 15000 });
  assert.ok(await page.getByText(prompt, { exact: true }).isVisible(), 'Actual composer submission remains visible in the chat');
  proof.checks.streamedTranscriptVisible = true;
  proof.passed = true;
} catch (error) {
  proof.failure = { phase, message: error.message }; process.exitCode = 1;
} finally {
  if (page && !page.isClosed()) {
    try { for (const run of query("SELECT id FROM runs WHERE status='running'")) await api(`/api/runs/${run.id}/stop`, {}); }
    catch { /* Closing this owned app finishes its own cleanup. */ }
  }
  if (app) await app.close().catch(() => {});
  for (const name of ['config.env', 'config.secrets.json', 'config.mcp-secrets.json', 'Local State']) if (existsSync(join(profile, name))) unlinkSync(join(profile, name));
  proof.installedConfigurationUnchanged = configNames.every(name => originals[name] === (existsSync(join(installed, name)) ? hash(join(installed, name)) : null));
  if (!proof.installedConfigurationUnchanged) { proof.passed = false; process.exitCode = 1; }
  writeFileSync(join(output, 'proof.json'), proofJson(proof));
  console.log(JSON.stringify({ passed: proof.passed, phase, proof: join(output, 'proof.json'), failure: proof.failure || null }));
}
