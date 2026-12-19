// Actual production Electron, real configured model and real tools. No seeded runs or mocked routes.
// SPARK_LIVE_TEAM_PHASES=1 SPARK_BUILD_DIR=.next-evidence node scripts/live-team-phases.mjs <stage>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
import { selectBot } from './bot-menu-driver.mjs';

assert.equal(process.env.SPARK_LIVE_TEAM_PHASES, '1', 'Explicit live-service opt-in required');
assert.equal(process.platform, 'win32', 'Credential isolation currently uses Windows Electron encryption');
assert.ok(process.argv[2], 'Pass the isolated production stage');
const root = dirname(dirname(fileURLToPath(import.meta.url))), stage = resolve(process.argv[2]);
const build = process.env.SPARK_BUILD_DIR || '.next-evidence';
const output = join(root, 'tests/.tmp', `live-team-phases-${Date.now()}`);
const profile = join(output, 'profile'), workspace = join(output, 'workspace');
for (const folder of [profile, workspace]) mkdirSync(folder, { recursive: true });
const installed = join(process.env.APPDATA, 'spark-chat'), credentialFiles = ['config.env', 'config.secrets.json', 'Local State'];
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const before = Object.fromEntries(credentialFiles.map(name => [name, existsSync(join(installed, name)) ? hash(join(installed, name)) : null]));
const model = process.env.SPARK_LIVE_MODEL || 'aws/anthropic/bedrock-claude-opus-5-5', endpoint = process.env.SPARK_LIVE_ENDPOINT || 'nvidia';
const deadline = Date.now() + 8 * 60_000;
const proof = { actualElectron: true, actualModel: true, hiddenTestWindow: true, providerMocks: false, routeMocks: false, seededRunStates: false,
  copiedUserChats: false, buildId: readFileSync(join(stage, build, 'BUILD_ID'), 'utf8').trim(), platform: process.platform, arch: process.arch,
  endpoint, model, passed: false, checks: {}, errors: [] };
let app, page, phase = 'prepare';
const wait = ms => new Promise(done => setTimeout(done, ms));
const query = (sql, ...args) => {
  const database = new DatabaseSync(join(profile, 'spark-chat.db'), { readOnly: true });
  try { return database.prepare(sql).all(...args); } finally { database.close(); }
};
const api = (path, body) => page.evaluate(async ({ path, body }) => {
  const response = await fetch(path, { signal: AbortSignal.timeout(10000), ...(body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  const value = await response.json(); if (!response.ok) throw new Error(`${path}: ${response.status} ${value.error || ''}`); return value;
}, { path, body });
const until = async (fn, label, ms = 60000) => {
  const end = Math.min(deadline, Date.now() + ms);
  while (Date.now() < end) { const result = await fn(); if (result) return result; await wait(250); }
  throw new Error(`Timed out: ${label}`);
};
const capture = async name => {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const encoded = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http'));
    win.webContents.invalidate?.();
    return (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64');
  });
  writeFileSync(join(output, `${name}.png`), Buffer.from(encoded, 'base64'));
};
async function send(bot, conversationId, prompt) {
  const previous = new Set(query('SELECT id FROM runs').map(row => row.id));
  await page.reload(); await selectBot(page, bot.name);
  await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(prompt);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  return until(async () => {
    const confirmation = page.getByRole('dialog', { name: 'Choose who writes the code' });
    if (await confirmation.isVisible()) await confirmation.getByRole('button', { name: / writes it, .+ reviews$/ }).click();
    return query('SELECT id,conversation_id,status,error FROM runs ORDER BY started,rowid').find(row => !previous.has(row.id));
  }, 'real run starts');
}
async function observe(runId, result, terminal = 'completed', ms = 360000) {
  let lastApi = '', lastUi = '', lastCapture = '';
  const started = Date.now(), team = page.getByRole('tab', { name: 'Team', exact: true });
  await team.waitFor(); await team.click();
  const run = await until(async () => {
    // Actual tools may open Browser or Code; select Team again to observe its real polling.
    if (await team.getAttribute('aria-selected') !== 'true') await team.click();
    const snapshot = await api(`/api/runs/${runId}/activity`);
    const apiState = { phase: snapshot.phase, phaseStatus: snapshot.phaseStatus, running: snapshot.running };
    if (JSON.stringify(apiState) !== lastApi) {
      lastApi = JSON.stringify(apiState); result.api.push({ elapsedMs: Date.now() - started, ...apiState,
        agents: snapshot.nodes.filter(node => node.state !== 'source').map(node => ({ name: node.bot.name, status: node.status })) });
      console.log(`phase ${runId}: ${snapshot.phase ?? 'none'} / ${snapshot.phaseStatus ?? ''}`);
    }
    // 2026-12-19: the redesign of 3.3.0 draws the Team view's footer before the activity is read (it holds the choice
    // "Open Team with chats and new tasks", app/TeamActivityView.tsx:130-142) and its list of phases only while the task
    // has a phase (:136). On main the whole footer stood only with the activity. So the footer read here is the one that
    // already says the run's state: its heading (.sp-team-phase-heading, :131) is there only with the activity. Without
    // this a stopped task, which has no phase, would be read as settled from a footer that has loaded nothing yet.
    const ui = await page.locator('.sp-team-footer').evaluateAll(elements => {
      const footer = elements.find(element => element.getBoundingClientRect().height > 0 && element.querySelector('.sp-team-phase-heading'));
      return footer ? { phase: footer.querySelector('[aria-current="step"]')?.textContent?.trim() || null, text: footer.textContent } : null;
    });
    if (ui && JSON.stringify(ui) !== lastUi) {
      lastUi = JSON.stringify(ui); result.ui.push({ elapsedMs: Date.now() - started, ...ui });
      if (['Review', 'Done'].includes(ui.phase) && lastCapture !== ui.phase) {
        lastCapture = ui.phase; await capture(`${runId}-${ui.phase.toLowerCase()}`);
      }
    }
    const current = query('SELECT id,conversation_id,status,error,stats FROM runs WHERE id=?', runId)[0];
    if (current.status !== 'running' && current.status !== terminal) {
      result.run = current; result.finalActivity = snapshot;
      throw new Error(`Actual run ended ${current.status}: ${current.error || 'see run record'}`);
    }
    if (current.status !== 'running' && snapshot.running === false && ui && (terminal === 'completed' ? ui.phase === 'Done' : ui.phase === null)) {
      result.finalActivity = snapshot; return current;
    }
    return false;
  }, `${terminal} phase reaches actual rendered footer`, ms);
  assert.equal(run.status, terminal, run.error);
  result.run = run;
  return run;
}
try {
  for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) assert.equal(existsSync(join(stage, name)), false);
  for (const name of credentialFiles.filter(name => name !== 'Local State')) if (before[name]) copyFileSync(join(installed, name), join(profile, name));
  const encryptedKey = JSON.parse(readFileSync(join(installed, 'Local State'), 'utf8')).os_crypt?.encrypted_key;
  assert.equal(typeof encryptedKey, 'string'); writeFileSync(join(profile, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: encryptedKey } }));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'spark-chat.db'),
    SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'), SPARK_LOG_DIR: join(profile, 'logs'), AGENT_WORKSPACE: workspace,
    SPARK_TEAM_VIEW_ON_TASK: 'open', AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', OBSIDIAN_VAULT: '',
    REDUCER_ENDPOINT: '', REDUCER_MODEL: '', X_SEARCH_ENDPOINT: '', IMAGE_GENERATOR_ENDPOINT: '', LLAMA_MODEL_DIRS: join(output, 'no-models') });
  const launcher = join(output, 'launch.cjs');
  writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);});import(${JSON.stringify(pathToFileURL(join(stage, 'electron/main.js')).href)});`);
  phase = 'launch'; console.log(phase);
  app = await _electron.launch({ executablePath: join(stage, 'node_modules/electron/dist/electron.exe'), args: [launcher], cwd: launchFolder(join(output, 'launch')), env, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(15000); page.on('pageerror', error => proof.errors.push(error.message));
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  proof.rendererVisibility = await page.evaluate(() => ({ hidden: document.hidden, visibilityState: document.visibilityState }));
  assert.equal(proof.rendererVisibility.hidden, false, 'Native test renderer must support real foreground polling; visibility is never mocked');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http')).setContentSize(1500, 1050));
  const bots = (await api('/api/bots')).bots, spark = bots.find(bot => bot.id === 'spark'), mia = bots.find(bot => bot.name === 'Mia'), einstein = bots.find(bot => bot.name === 'Einstein');
  assert.ok(spark && mia && einstein, 'Test requires Spark, Mia and Einstein profiles');
  for (const bot of [spark, mia, einstein]) await api('/api/bots', { ...bot, endpoint, model, ...(bot.id === spark.id ? { teammates: [...new Set([...bot.teammates, mia.id, einstein.id])] } : {}) });
  const settings = await api('/api/agent-settings');
  await api('/api/agent-settings', { ...settings.settings, revision: settings.revision, typeSafeEnabled: true, jevStartChecks: true, jevAnswerReview: false, jevAssistance: false,
    maxRounds: 0, maxTaskRequests: 0, maxRunSeconds: 360, contextTokens: 32768, maxOutputTokens: 4096, approvalMode: 'auto', reducerEndpoint: '', reducerModel: '' });
  const conversation = (await api('/api/conversations', { title: 'Live Team phases — consultation, work and review', bot_id: spark.id })).conversation;
  phase = 'complete actual team task'; console.log(phase);
  const first = await send(spark, conversation.id, 'Spark, coordinate this small task. First actually consult Einstein with delegate_tasks for a bounded accessibility review checklist for a local coffee landing page (no web research). Use his returned checklist. Have Mia create phase-demo.html: a single self-contained page with title "Night Shift Coffee", a counter button labelled "Add coffee" and a clearly visible count initially 0. No images or dependencies. You review the result: open it in the actual browser, click Add coffee twice, confirm the displayed count is 2, and verify the task with recorded acceptance checks before completion. If a check fails, repair the file and rerun the check. Keep this small, and finish with the local preview link and a concise account of who actually worked.');
  const completed = proof.checks.completed = { runId: first.id, api: [], ui: [] };
  await observe(first.id, completed);
  const receipt = await api(`/api/runs/${first.id}/receipt`);
  writeFileSync(join(output, `${first.id}.json`), JSON.stringify(receipt, null, 2));
  const timeline = [...receipt.diagnostics.timeline.messages, ...receipt.diagnostics.workers.flatMap(worker => worker.timeline.messages)];
  const calls = timeline.flatMap(message => message.toolCalls || []);
  completed.tools = calls.map(call => call.name);
  completed.workers = completed.finalActivity.nodes.filter(node => node.id !== first.id && node.state !== 'source').map(node => node.bot.name);
  completed.exportedCodingWorkers = receipt.diagnostics.workers.map(worker => worker.run.bot.name);
  completed.finalAnswer = receipt.diagnostics.finalAnswer.content;
  completed.html = { bytes: readFileSync(join(workspace, 'phase-demo.html')).length, sha256: hash(join(workspace, 'phase-demo.html')) };
  assert.ok(completed.tools.includes('delegate_tasks'), 'Real consultation was requested');
  assert.ok(completed.workers.includes('Einstein'), 'Actual Einstein worker returned');
  assert.ok(completed.tools.includes('verify_task'), 'Real verification ran');
  for (const expected of ['work', 'review', 'done']) assert.ok(completed.api.some(item => item.phase === expected), `Activity API observed ${expected}`);
  for (const expected of ['Work', 'Review', 'Done']) assert.ok(completed.ui.some(item => item.phase === expected), `Real footer displayed ${expected}`);
  completed.assignmentObserved = completed.api.some(item => item.phase === 'assign');
  completed.reviewThenWorkObserved = completed.api.some((item, index) => item.phase === 'review' && completed.api.slice(index + 1).some(later => later.phase === 'work'));
  phase = 'collapse actual selected-agent details'; console.log(phase);
  const details = page.getByRole('region', { name: 'Selected agent details', exact: true });
  const expandedHeight = (await details.boundingBox()).height;
  const hide = details.getByRole('button', { name: 'Hide details', exact: true });
  assert.equal(await hide.getAttribute('aria-expanded'), 'true'); await hide.click();
  const show = details.getByRole('button', { name: 'Show details', exact: true });
  assert.equal(await show.getAttribute('aria-expanded'), 'false');
  // 2026-12-19, found while following the redesign of 3.3.0 but older than it: the details hold more than one line of
  // this class, the task (app/TeamActivityView.tsx:102) and, since 22c24d7b of 2026-12-11, the model (:104), and a
  // locator that matches two elements is a strict-mode error for isVisible(). The first of them stands for the body
  // that the button hides (:97), here and where the details are shown again below.
  assert.equal(await details.locator('.sp-team-assignment').first().isVisible(), false);
  const collapsedHeight = (await details.boundingBox()).height;
  assert.ok(collapsedHeight < expandedHeight, 'Collapsing gives space back to the team map');
  const footerVisible = await page.locator('.sp-team-footer').evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return bounds.height > 0 && bounds.top >= 0 && bounds.bottom <= innerHeight;
  });
  assert.equal(footerVisible, true, 'Overall phase remains in view while details are collapsed');
  await capture('completed-collapsed-details');
  await show.click(); assert.equal(await details.getByRole('button', { name: 'Hide details', exact: true }).getAttribute('aria-expanded'), 'true');
  assert.equal(await details.locator('.sp-team-assignment').first().isVisible(), true);
  await details.getByRole('button', { name: 'Hide details', exact: true }).click();
  const returnedWorker = completed.finalActivity.nodes.find(node => node.bot.name === 'Einstein' && node.state !== 'source');
  // 2026-12-19, found while following the redesign of 3.3.0 but older than it: a card of the map is not named by a
  // run. The activity that the API returns names its nodes by run (lib/team/teamActivitySnapshot.ts:107); the map
  // gives every card but the task's own the id "agent:<bot id>", one card for all the runs of a bot that the task's
  // own run or its coding worker gave work to (lib/client/teamActivityPresentation.ts:61-78 and :130, put on the card
  // as data-agent-id in app/TeamMap.tsx:105). Einstein, consulted by Spark, is such a card.
  assert.ok(returnedWorker); await page.locator(`[data-agent-id="agent:${returnedWorker.bot.id}"]`).click();
  assert.equal(await details.getByRole('button', { name: 'Hide details', exact: true }).getAttribute('aria-expanded'), 'true', 'Selecting an agent reopens its details');
  await details.getByRole('heading', { name: 'Einstein', exact: true }).waitFor();
  proof.checks.collapse = { expandedHeight, collapsedHeight, footerVisible, restoredByButton: true, restoredByAgentSelection: true };
  phase = 'stop actual model request'; console.log(phase);
  const stopChat = (await api('/api/conversations', { title: 'Live Team phase — Stop', bot_id: spark.id })).conversation;
  const stopping = await send(spark, stopChat.id, 'Compare five distinct approaches to organizing a local personal knowledge base, then draft a detailed step-by-step plan. Do not edit files or call external services.');
  await until(() => query('SELECT phase FROM run_activity WHERE run_id=?', stopping.id)[0]?.phase === 'model_wait', 'actual model request before Stop');
  const stopButton = page.getByRole('button', { name: 'Stop agent', exact: true });
  await stopButton.click();
  const stopped = proof.checks.stopped = { runId: stopping.id, api: [], ui: [] };
  await observe(stopping.id, stopped, 'stopped', 30000);
  assert.equal(stopped.finalActivity.phase, null, 'Stopped task has no active phase');
  assert.match(stopped.finalActivity.phaseStatus, /stopp/i);
  await capture('stopped-no-active-stage');
  assert.deepEqual(proof.errors, [], 'No renderer exceptions');
  proof.passed = true;
} catch (error) {
  proof.failure = { phase, message: error.message }; process.exitCode = 1;
  if (page && !page.isClosed()) for (const check of Object.values(proof.checks)) if (check.runId) {
    try { writeFileSync(join(output, `${check.runId}.json`), JSON.stringify(await api(`/api/runs/${check.runId}/receipt`), null, 2)); } catch {}
  }
  if (page && !page.isClosed()) await capture('failure').catch(() => {});
} finally {
  if (page && !page.isClosed()) try { for (const run of query("SELECT id FROM runs WHERE status='running'")) await api(`/api/runs/${run.id}/stop`, {}); } catch {}
  await app?.close().catch(() => {});
  for (const name of [...credentialFiles, 'config.mcp-secrets.json']) if (existsSync(join(profile, name))) unlinkSync(join(profile, name));
  proof.installedConfigurationUnchanged = credentialFiles.every(name => before[name] === (existsSync(join(installed, name)) ? hash(join(installed, name)) : null));
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
}
console.log(JSON.stringify({ passed: proof.passed, failure: proof.failure, proof: join(output, 'proof.json') }));
