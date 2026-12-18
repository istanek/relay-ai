// Real Spark/Einstein/Mia reproduction of the reported failed task. No model/route mocks or seeded runs.
// SPARK_LIVE_TEAM_REPAIR=1 SPARK_BUILD_DIR=.next-evidence node scripts/live-team-repair.mjs <stage> <run export.json>
// SPARK_LIVE_LONG_TASK=1 adds one sustained feature task with Stop/restart/Continue.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron, chromium } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
import { selectBot } from './bot-menu-driver.mjs';
import { browserJsonApi } from './browser-json-api.mjs';

assert.equal(process.env.SPARK_LIVE_TEAM_REPAIR, '1', 'Explicit live-service opt-in required');
assert.equal(process.platform, 'win32', 'Credential isolation currently uses Windows Electron encryption');
assert.ok(process.argv[2], 'Pass the isolated production stage');
const root = dirname(dirname(fileURLToPath(import.meta.url))), stage = resolve(process.argv[2]);
// Replays may use the actual profiles retained with an earlier isolated run
// when the original user chat/export has since been deleted. No run is seeded.
const recordedProfile = process.env.SPARK_LIVE_RECORDED_PROFILE ? resolve(process.env.SPARK_LIVE_RECORDED_PROFILE) : null;
assert.ok(!recordedProfile || recordedProfile.startsWith(join(root, 'tests', '.tmp') + sep), 'Archived run profiles must belong to this isolated test workspace');
const build = process.env.SPARK_BUILD_DIR || '.next-evidence';
assert.ok(process.argv[3], 'Pass the run export (JSON) of the failed task');
const sourceRecordPath = resolve(process.argv[3]);
const original = JSON.parse(readFileSync(sourceRecordPath, 'utf8'));
const originalFile = original.diagnostics.timeline.messages.find(message => message.name === 'read_file' && typeof message.result?.content === 'string')?.result;
assert.ok(originalFile?.path && originalFile.content && originalFile.startLine === 1 && !originalFile.truncated, 'Original full failed HTML evidence is required');
assert.equal(original.run.model, 'glm-5.3-flash');
const endpoint = original.run.endpoint, model = original.run.model;
const output = join(root, 'tests/.tmp', `live-team-repair-${Date.now()}`), profile = join(output, 'profile'), workspace = join(output, 'workspace');
const relativeFile = originalFile.path.replaceAll('\\', '/');
assert.equal(relativeFile, 'nocturne-demo/index.html');
const target = join(workspace, relativeFile), imageDestination = join(workspace, 'nocturne-demo/images');
for (const folder of [profile, dirname(target), imageDestination]) mkdirSync(folder, { recursive: true });
const sourceWorkspace = resolve(original.receipt.workspace), sourceImages = join(sourceWorkspace, 'nocturne-demo/images');
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const installed = join(process.env.APPDATA, 'spark-chat'), credentialFiles = ['config.env', 'config.secrets.json', 'Local State'];
const before = Object.fromEntries(credentialFiles.map(name => [name, existsSync(join(installed, name)) ? hash(join(installed, name)) : null]));
const watchedUserFiles = [join(sourceWorkspace, relativeFile)];
const proof = { actualElectron: true, actualModel: true, providerMocks: false, routeMocks: false, seededRunStates: false, copiedUserChats: false,
  inputFromRecordedToolResult: true, originalRunId: original.run.id, endpoint, model, contextTokens: 32768, maxOutputTokens: 16384,
  buildId: readFileSync(join(stage, build, 'BUILD_ID'), 'utf8').trim(), platform: process.platform, arch: process.arch, passed: false, checks: {}, errors: [] };
const longTask = process.env.SPARK_LIVE_LONG_TASK === '1';
const endurance = longTask || process.env.SPARK_LIVE_ENDURANCE === '1';
proof.workload = longTask ? 'single-feature-backlog-task-with-stop-restart-continue' : endurance ? 'successive-feature-tasks' : 'original-task-repair';
const deadline = Date.now() + (endurance ? 180 : 15) * 60_000;
let app, page, phase = 'prepare', sourceHashes = {}, restart;
const wait = ms => new Promise(done => setTimeout(done, ms));
const query = (sql, ...args) => {
  const database = new DatabaseSync(join(profile, 'spark-chat.db'), { readOnly: true });
  try { return database.prepare(sql).all(...args); } finally { database.close(); }
};
const taskBinding = runId => {
  const row = query(`SELECT a.task_id,a.previous_run_id,t.owner_bot_id,t.contract_version,r.bot_snapshot,c.config
    FROM task_attempts a JOIN agent_tasks t ON t.id=a.task_id JOIN runs r ON r.id=a.run_id
    LEFT JOIN coding_tasks c ON c.task_id=a.task_id WHERE a.run_id=?`, runId)[0];
  assert.ok(row, `Recorded task identity exists for ${runId}`);
  const config = row.config ? JSON.parse(row.config) : null;
  return { taskId: row.task_id, previousRunId: row.previous_run_id, ownerBotId: row.owner_bot_id,
    actingBotId: JSON.parse(row.bot_snapshot).id, contractVersion: row.contract_version,
    codingPair: config ? { orchestratorBotId: config.orchestratorBotId, workerBotId: config.workerBotId } : null,
    contracts: query('SELECT version,digest FROM task_contracts WHERE task_id=? ORDER BY version', row.task_id) };
};
const attemptFamily = runId => query(`WITH RECURSIVE family(id) AS (
  SELECT ? UNION SELECT a.run_id FROM task_attempts a JOIN family f ON a.parent_run_id=f.id
  UNION SELECT d.run_id FROM delegated_runs d JOIN family f ON d.parent_run_id=f.id
) SELECT r.id,r.status,r.cancel_requested FROM family f JOIN runs r ON r.id=f.id`, runId);
const workspaceHashes = () => {
  const entries = {};
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) entries[relative(workspace, file).replaceAll('\\', '/')] = hash(file);
    }
  };
  walk(workspace); return entries;
};
const changedTaskArtifact = (taskId, before) => {
  const artifacts = query(`SELECT a.run_id,a.path,a.producer,a.sha256 FROM run_artifacts a
    JOIN task_attempts t ON t.run_id=a.run_id WHERE t.task_id=? AND a.sha256 IS NOT NULL AND a.producer<>'browser' ORDER BY a.recorded DESC`, taskId);
  for (const artifact of artifacts) {
    const path = artifact.path.replaceAll('\\', '/'), file = resolve(workspace, path);
    if (!file.startsWith(resolve(workspace) + sep) || before[path] === artifact.sha256) continue;
    try { if (hash(file) === artifact.sha256) return { ...artifact, path }; } catch { /* Still being changed; wait for a stable recorded version. */ }
  }
  return null;
};
const api = (path, body, method) => browserJsonApi(page, path, body, method);
const until = async (fn, label, ms = 60000) => {
  const end = Math.min(deadline, Date.now() + ms);
  while (Date.now() < end) { const value = await fn(); if (value) return value; await wait(350); }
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
async function checkoutCheck(name) {
  const browser = await chromium.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const context = await browser.newContext({ viewport: { width: 1281, height: 900 } });
  const tab = await context.newPage(), dialogs = [], errors = [];
  tab.setDefaultTimeout(10000);
  tab.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  tab.on('pageerror', error => errors.push(error.message));
  await context.route(/^https?:/, route => route.abort());
  const file = join(workspace, 'relay-test/index.html'), beforeHash = hash(file);
  const evidence = { actualBrowser: true, file, beforeHash, dialogs, errors, passed: false };
  try {
    await tab.goto(pathToFileURL(file).href);
    await tab.locator('.add').first().click();
    await tab.locator('#cartOpen').click();
    // Let the preceding add-to-cart toast settle so it cannot be mistaken for
    // a checkout response. This is UI settling, not endurance time padding.
    await tab.waitForTimeout(4000);
    const beforeLines = (await tab.locator('body').innerText()).split(/\n+/).map(line => line.trim()).filter(Boolean);
    const dialogCount = dialogs.length;
    await tab.locator('#checkout').click();
    const responseWords = /checkout|demo|order|confirm|payment|purchase|thank|placed|review|shipping|billing|delivery/i;
    await tab.waitForFunction(before => document.body.innerText.split(/\n+/).some(line => line.trim() && !before.includes(line.trim())
      && /checkout|demo|order|confirm|payment|purchase|thank|placed|review|shipping|billing|delivery/i.test(line)), beforeLines, { timeout: 3000 }).catch(() => {});
    evidence.addedVisibleText = (await tab.locator('body').innerText()).split(/\n+/).map(line => line.trim()).filter(line => line && !beforeLines.includes(line));
    evidence.checkoutDialogs = dialogs.slice(dialogCount);
    evidence.visibleResponse = evidence.addedVisibleText.some(line => responseWords.test(line));
    evidence.passed = (evidence.visibleResponse || evidence.checkoutDialogs.some(text => responseWords.test(text))) && errors.length === 0;
    await tab.screenshot({ path: join(output, `${name}.png`) });
  } catch (error) { evidence.error = error.message; }
  finally {
    evidence.artifactUnchanged = hash(file) === beforeHash;
    await context.close(); await browser.close();
    proof.checks[name] = evidence;
    writeFileSync(join(output, `${name}.json`), JSON.stringify(evidence, null, 2));
  }
  return evidence.passed && evidence.artifactUnchanged;
}
async function send(mia, conversationId, prompt, name, options = {}) {
  const previous = new Set(query('SELECT id FROM runs').map(row => row.id));
  const beforeArtifacts = options.stopAtWorker ? workspaceHashes() : null;
  await page.reload(); await selectBot(page, mia.name);
  await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  // Reproduce an already selected coding team through the real HTTP entrypoint.
  // This is a harness/model + rendered UI test, not an intake-classifier test.
  const admission = await page.evaluate(async body => {
    const response = await fetch('/api/chat', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body) });
    if (!response.ok) throw new Error(`Chat admission ${response.status}: ${await response.text()}`);
    await response.body?.cancel(); // Detach observer only; the server owns the run.
    return response.status;
  }, { conversationId, ...(options.ordinary ? {} : { codingTask:true, codingMode:'automatic' }), endpoint, model, resume: options.resume === true, message:{content:prompt,attachments:[]} });
  assert.equal(admission, 200);
  proof.entrypoint = 'Real /api/chat with explicit coding team, followed in actual Electron UI; intake classifier excluded';
  const first = await until(async () => {
    return query('SELECT id,conversation_id,status,error,started FROM runs WHERE conversation_id=? ORDER BY started,rowid', conversationId).find(run => !previous.has(run.id));
  }, 'real GLM run starts');
  assert.ok(query('SELECT task_id FROM coding_tasks WHERE conversation_id=?', conversationId).length, 'Actual admitted run has pinned coding-team configuration');
  await page.reload(); await selectBot(page,mia.name);
  await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  const result = proof.checks[name] = { runId: first.id, activities: [], runtimeSamples: [] };
  console.log(`${name}: ${first.id}`);
  if (options.stopAtWorker) {
    const opportunity = await until(async () => {
      const current = query('SELECT status FROM runs WHERE id=?', first.id)[0];
      if (current.status !== 'running') return { finished: true, status: current.status };
      const binding = taskBinding(first.id);
      if (!binding.contracts.length || !query("SELECT r.id FROM coding_workers w JOIN runs r ON r.id=w.run_id WHERE w.parent_run_id=? AND r.status='running'", first.id).length) return false;
      const artifact = changedTaskArtifact(binding.taskId, beforeArtifacts);
      return artifact && { binding, artifact };
    }, 'active coding worker has made a recorded, persisted product change before Stop', Math.max(1, deadline - Date.now()));
    if (opportunity.finished) result.stopNotExercised = `The task became ${opportunity.status} before an active-worker/persisted-change Stop opportunity.`;
    else {
      result.bindingBeforeStop = opportunity.binding; result.progressBeforeStop = opportunity.artifact;
      const started = Date.now(); await api(`/api/runs/${first.id}/stop`, undefined, 'POST');
      result.stopAckMs = Date.now() - started; result.stopPerformed = true;
    }
  }
  let last = '', lastSample = 0;
  const run = await until(async () => {
    const current = query('SELECT id,conversation_id,status,error,stats FROM runs WHERE id=?', first.id)[0];
    const activity = query('SELECT phase,task_phase,step_label,stalled_steps FROM run_activity WHERE run_id=?', first.id)[0];
    if (activity && JSON.stringify(activity) !== last) {
      last = JSON.stringify(activity); result.activities.push({ elapsedMs: Date.now() - first.started, ...activity });
      console.log(`${name}: ${activity.step_label || activity.phase}; stalled=${activity.stalled_steps}`);
    }
    if (Date.now() - lastSample >= 10000) {
      lastSample = Date.now();
      const started = Date.now();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
      const rendererRoundTripMs = Date.now() - started;
      const processes = await app.evaluate(({ app }) => app.getAppMetrics().map(item => ({
        pid: item.pid, type: item.type, cpu: item.cpu.percentCPUUsage,
        workingSetKiB: item.memory.workingSetSize, peakWorkingSetKiB: item.memory.peakWorkingSetSize,
      })));
      result.runtimeSamples.push({ elapsedMs: Date.now() - first.started, rendererRoundTripMs, processes });
    }
    return current.status !== 'running' && current;
  }, `${name} actual model completes`, options.longTask ? Math.max(1, deadline - Date.now()) : 720000);
  result.status = run.status; result.error = run.error; result.stats = JSON.parse(run.stats || '{}');
  const receipt = await api(`/api/runs/${run.id}/receipt`);
  writeFileSync(join(output, `${run.id}.json`), JSON.stringify(receipt, null, 2));
  result.finalAnswer = receipt.diagnostics.finalAnswer?.content || '';
  assert.equal(run.status, result.stopPerformed ? 'stopped' : 'completed', run.error);
  result.taskBinding = taskBinding(run.id);
  if (result.stopPerformed) {
    // Check Stop itself before app shutdown has a chance to conceal a lingering
    // worker. Other tasks are outside this attempt's cancellation boundary.
    await until(async () => {
      const family = attemptFamily(run.id), activity = await api(`/api/runs/${run.id}/activity`);
      result.stoppedFamily = family; result.stopActivity = activity.activity;
      return family.every(member => member.status !== 'running') && activity.activity.activeRuns === 0;
    }, 'Stop settles the current attempt family before restart', 30000);
    assert.deepEqual(result.taskBinding.contracts, result.bindingBeforeStop.contracts, 'Stop preserves the saved immutable contract');
    result.savedProgressAfterStop = { path: result.progressBeforeStop.path, sha256: hash(join(workspace, result.progressBeforeStop.path)) };
  }

  return { run, receipt, result };
}
try {
  writeFileSync(target, originalFile.content, 'utf8');
  proof.input = { path: relativeFile, recordedHash: originalFile.sha256, copiedHash: hash(target), bytes: readFileSync(target).length, lines: originalFile.totalLines };
  assert.equal(proof.input.copiedHash, originalFile.sha256, 'Copied input is byte-identical to the failed original read');
  const imageNames = readdirSync(sourceImages, { withFileTypes: true }).filter(entry => entry.isFile() && /^generated-[a-f0-9-]+\.png$/i.test(entry.name)).map(entry => entry.name).sort();
  assert.ok(imageNames.length >= 5 && imageNames.length <= 20, 'Expected existing generated PNGs, not a bulk workspace copy');
  proof.copiedImages = imageNames.map(name => { const source = join(sourceImages, name); watchedUserFiles.push(source); copyFileSync(source, join(imageDestination, name)); return { name, sha256: hash(source), bytes: readFileSync(source).length }; });
  sourceHashes = Object.fromEntries(watchedUserFiles.map(path => [path, existsSync(path) ? hash(path) : null]));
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
  restart = async () => {
    await app.close();
    app = await _electron.launch({ executablePath: join(stage, 'node_modules/electron/dist/electron.exe'), args: [launcher], cwd: launchFolder(join(output, 'launch')), env, timeout: 60000 });
    page = await appWindow(app); page.setDefaultTimeout(15000); page.on('pageerror', error => proof.errors.push(error.message));
    await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  };
  assert.equal(await page.evaluate(() => document.hidden), false, 'Native renderer supports actual polling');
  const settings = await api('/api/agent-settings'), connection = settings.connections.endpoints.find(item => item.id === endpoint);
  assert.ok(connection, `The failed run's connection ${endpoint} must still be configured`);
  proof.connection = { id: connection.id, label: connection.label, type: connection.type };
  assert.match(connection.label, /GB300/i, 'Use the same GB300 connection, not an alternate model service');
  const bots = (await api('/api/bots')).bots;
  const spark = bots.find(bot => bot.id === 'spark'), mia = bots.find(bot => bot.name === 'Mia'), einstein = bots.find(bot => bot.name === 'Einstein');
  assert.ok(spark && mia && einstein);
  const recordedConsultations = original.diagnostics.timeline.messages.filter(message => message.name === 'delegate_tasks').flatMap(message => message.result?.workers || []);
  const reviewed = recordedConsultations.find(worker => worker.bot?.name === 'Einstein');
  assert.ok(reviewed?.usage?.model, 'Original reviewer model must be known');
  const reviewerConnection = settings.connections.endpoints.find(item => item.label === reviewed.usage.endpoint);
  assert.ok(reviewerConnection, 'Original reviewer connection must exist');
  const installedDb = new DatabaseSync(join(recordedProfile || installed, 'spark-chat.db'), { readOnly: true });
  let savedSettings, recordedProfiles, savedCoding;
  try {
    savedSettings = JSON.parse(installedDb.prepare("SELECT value FROM settings WHERE key='harness.settings'").get()?.value || '{}');
    savedCoding = JSON.parse(installedDb.prepare("SELECT value FROM settings WHERE key='coding.orchestration'").get()?.value || '{}');
    recordedProfiles = [original.run.id, original.diagnostics.workers[0].run.id, reviewed.runId].map(id => {
      const row = installedDb.prepare('SELECT bot_snapshot FROM runs WHERE id=?').get(id);
      assert.ok(row?.bot_snapshot, `Original bot configuration is required: ${id}`);
      return JSON.parse(row.bot_snapshot);
    });
  } finally { installedDb.close(); }
  const originalProfile = bot => recordedProfiles.find(item => item.name === bot.name);
  for (const bot of [spark, mia]) await api('/api/bots', { ...bot, ...originalProfile(bot), id: bot.id, endpoint, model, handoffs: true,
    teammates: bot.teammates,
    ...(bot.id === spark.id ? { teammates: [mia.id, einstein.id] } : {}) });
  await api('/api/bots', { ...einstein, ...originalProfile(einstein), id: einstein.id, teammates: einstein.teammates,
    endpoint: reviewerConnection.id, model: reviewed.usage.model });
  proof.teamModels = [{ bot: 'Spark', endpoint, model }, { bot: 'Mia', endpoint, model },
    { bot: 'Einstein', endpoint: reviewerConnection.id, model: reviewed.usage.model }];
  // Keep configured Jev behavior; do not swap services or disable the reviewer to make the test pass.
  proof.jev = Object.fromEntries(Object.entries({ ...settings.settings, ...savedSettings }).filter(([key]) => /^(?:typeSafeEnabled|jev)/.test(key)));
  await api('/api/agent-settings', { ...settings.settings, ...savedSettings, revision: settings.revision,
    maxRounds: 0, maxTaskRequests: 0, maxRunSeconds: longTask ? 0 : 720, contextTokens: 32768, maxOutputTokens: 16384, approvalMode: 'auto', reducerEndpoint: '', reducerModel: '' });
  await api('/api/coding-orchestration', { orchestratorBotId: spark.id, workerBotId: mia.id, maxRepairs: savedCoding.maxRepairs ?? 1, autoRouting: true });
  // The failed user run was already a coding-team task. Select that same mode
  // through the normal API, not an unrelated fresh direct-chat routing experiment.
  const conversation = (await api('/api/conversations', { title: 'Live team repair of nocturne-demo', bot_id: spark.id,
    codingTask: true, codingMode: 'automatic', codingWorkerBotId: mia.id, codingSourceBotId: spark.id })).conversation;
  proof.codingTeamSelected = true;
  phase = 'full actual team repair';
  const prompt = `Create a test copy of the existing nocturne-demo project in relay-test.
Ask Einstein to identify the main usability issues, then delegate implementation to Mia.

Fix missing images and non-working buttons using the existing assets.
Test the cart, quantity changes, removal, filters, theme switching,
and cart/theme persistence after reloading the same browser session.

Spark should review the result and return a clickable preview link
with a concise summary of what was actually tested.
Keep the original nocturne-demo unchanged.`;
  proof.prompt = prompt;
  const repaired = await send(spark, conversation.id, prompt, 'repair');
  const messages = repaired.receipt.diagnostics.timeline.messages;
  const calls = messages.flatMap(message => message.toolCalls || []);
  const browser = calls.filter(call => call.name === 'browser').map(call => typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments);
  proof.checks.repair.tools = calls.map(call => call.name);
  proof.checks.repair.browserActions = browser.map(args => args.action);
  proof.checks.repair.compactions = repaired.result.stats.speed?.compactions ?? 0;
  assert.equal(hash(target), originalFile.sha256, 'Original nocturne-demo remains unchanged');
  assert.ok(existsSync(join(workspace, 'relay-test/index.html')), 'Mia delivered the requested separate copy');
  proof.checks.repair.artifactHash = hash(join(workspace, 'relay-test/index.html'));
  assert.ok(calls.some(call => call.name === 'delegate_tasks'), 'Actual Einstein consultation occurred');
  assert.ok(calls.some(call => call.name === 'dispatch_coding_worker'), 'Actual Mia coding handoff occurred');
  const consultationResults = messages.filter(message => message.name === 'delegate_tasks').flatMap(message => message.result?.workers || []);
  assert.ok(consultationResults.some(worker => worker.bot?.name === 'Einstein' && worker.status === 'completed'), 'Einstein returned a completed review');
  assert.equal(repaired.receipt.receipt.verification?.passed, true, 'Parent acceptance passed');
  const browserScenarios = repaired.receipt.receipt.verification?.results.filter(result => result.check.kind === 'browser'
    && result.passed && result.evidence?.execution?.mode === 'isolated_scenario'
    && result.evidence.execution.setupActions === result.check.steps?.length) || [];
  proof.checks.repair.browserScenarios = browserScenarios.map(result => ({ description: result.check.description,
    steps: result.check.steps, assertion: result.check.assertion, evidence: result.evidence }));
  assert.ok(browser.some(args => args.action === 'click') || browserScenarios.some(result => result.check.steps.some(step => step.action === 'click')),
    'Spark exercised the actual page through native interactive browser or recorded native acceptance steps');
  proof.checks.repair.browserObservations = [
    { runId:repaired.run.id, messages },
    ...repaired.receipt.diagnostics.workers.map(worker=>({runId:worker.run.id,messages:worker.timeline.messages})),
  ].flatMap(owner=>owner.messages.filter(message=>message.name==='browser').map(message=>({runId:owner.runId,
    messageId:message.id,state:message.state,summary:message.result?.summary,changed:message.result?.changed,
    url:message.result?.url,sessionId:message.result?.browserSession?.id})));
  // Interaction counts are recorded observations, not proof of persistence.
  // An independent real-browser check validates the final artifact separately.
  const activity = await api(`/api/runs/${repaired.run.id}/activity`);
  proof.checks.repair.activity = activity;
  assert.equal(activity.phase, 'done'); assert.equal(activity.running, false);
  const team = page.getByRole('tab', { name: 'Team', exact: true });
  if (!await team.isVisible()) await page.getByRole('button', { name:'Team', exact:true }).click();
  await team.click();
  await until(async () => await page.locator('.sp-team-footer [aria-current="step"]').textContent().catch(()=>null) === 'Done', 'Actual Team reaches Done', 20000);
  proof.checks.repair.renderedCards = await page.locator('.sp-team-node').allTextContents();
  assert.equal(await page.locator(`.sp-team-node[data-bot-id="${einstein.id}"]`).count(), 1, 'One Einstein card, even when there are several assignments');
  await capture('completed-team');
  if (!await checkoutCheck('independent-checkout')) {
    // A real external check supplies the missed defect to the normal owner and
    // coding pair. Never edit the model's artifact in the test harness.
    await send(spark, conversation.id, 'Independent Chrome testing of relay-test found that Checkout does nothing with an item in the cart. Ask Mia to repair the actual button with clear demo-only feedback, preserving all cart/filter/theme behavior and the original nocturne-demo. Add a concrete browser scenario for this behavior, inspect the changed source, verify it, and return a clickable Markdown preview link. Do not add a payment service.', 'independent-checkout-repair', { ordinary: true });
    assert.ok(await checkoutCheck('independent-checkout-repaired'), 'Actual Checkout behavior must be repaired through the team');
  }
  if (endurance) {
    // Meaningful successive changes to one actual test project. Every phase
    // gets real model implementation, review and checks; elapsed waiting is not
    // credited as work or proof of a multi-hour single attempt.
    proof.endurance = { started: Date.now(), phases: [], interruptions: [], completed: false };
    const explained = await send(spark, conversation.id, 'Explain briefly whether I can email this HTML file by itself and what assets the recipient would need. This is a question only; do not change files.', 'endurance-explanation', { ordinary: true });
    assert.ok(!explained.receipt.diagnostics.timeline.messages.some(message => ['dispatch_coding_worker', 'write_file', 'edit_file'].includes(message.name)), 'An explanation must not force implementation');
    assert.equal(explained.result.taskBinding.actingBotId, spark.id, 'Spark remains the conversation owner for an ordinary question');
    assert.equal(explained.result.taskBinding.codingPair, null, 'The new explanation task has no implementation acceptance gate');
    const savedPair = { orchestratorBotId: spark.id, workerBotId: mia.id };
    const assertEditBinding = result => {
      assert.equal(result.taskBinding.actingBotId, spark.id);
      assert.deepEqual(result.taskBinding.codingPair, savedPair, 'Actual edits use the previously approved Spark/Mia pair');
      assert.notEqual(result.taskBinding.taskId, explained.result.taskBinding.taskId, 'A new edit does not inherit the explanation task');
    };
    const assertContinuationBinding = (stopped, resumed) => {
      assertEditBinding(resumed.result);
      assert.equal(resumed.result.taskBinding.taskId, stopped.result.taskBinding.taskId, 'Explicit Continue after restart preserves the task');
      assert.equal(resumed.result.taskBinding.previousRunId, stopped.run.id, 'The resumed attempt points to the stopped attempt');
      assert.deepEqual(resumed.result.taskBinding.contracts, stopped.result.taskBinding.contracts, 'Restart and Continue preserve every saved contract version and digest');
      assert.equal(resumed.result.taskBinding.contractVersion, stopped.result.taskBinding.contractVersion);
    };
    const restartWithSavedProgress = async stopped => {
      await restart();
      const saved = stopped.result.savedProgressAfterStop;
      assert.ok(saved?.path && saved.sha256, 'The stopped task saved real artifact bytes before restart');
      assert.equal(hash(join(workspace, saved.path)), saved.sha256, 'Persisted task progress survives actual application restart unchanged');
      assert.deepEqual(taskBinding(stopped.run.id).contracts, stopped.result.taskBinding.contracts, 'The reopened database retains the original contract');
      stopped.result.progressSurvivedRestart = true;
    };
    const phases = [
      'Add keyboard-accessible cart dialog focus management: focus enters on open, Escape closes, focus returns to opener. Preserve existing visual style and cart behavior.',
      'Add a product search field with live result count, clear button and accessible no-results state. Combine search correctly with existing filters.',
      'Add sort controls for name and price in both directions. Sorting must preserve filters, search and cart contents.',
      'Persist search, sort and selected category across reload. Include a Reset browsing controls button; it must not empty the cart.',
      'Add product detail dialogs with image, price, tasting notes, quantity selection and Add to cart. Make close, Escape, focus return and repeated opens work.',
      'Support cart quantity entry using an accessible number input, minimum 1 and maximum 20. Invalid input must not corrupt totals or storage.',
      'Add a saved-for-later list and moves between it and the cart. Persist both lists and ensure items are never silently lost.',
      'Add a discount demo: NIGHT10 takes ten percent off merchandise, invalid codes show an inline error, removal restores totals. No payment service.',
      'Add shipping choices with transparent fees and a free-shipping threshold. Persist choice and recompute total after quantity, removal and discounts.',
      'Add an order review dialog with a clear demo-only confirmation. Confirmation generates a local order record and clears only the purchased cart.',
      'Add an order history drawer with saved demo order details and an option to repeat an order into the cart with quantities. Handle empty history.',
      'Add a print-friendly order receipt using browser print CSS. Keep the interactive app usable and do not open the native print dialog during automated checks.',
      'Add local JSON export/import of cart and preferences with strict validation. Malformed files show an error without replacing existing state. No external service.',
      'Improve the layout at 360px and 768px widths: controls, dialogs and totals must fit without horizontal overflow. Preserve desktop design.',
      'Respect reduced-motion preference and add a persisted animation toggle. Preserve the static visual appearance when animation is disabled.',
      'Add a helpful keyboard shortcuts dialog and visible focus styles. Shortcuts must not hijack typing in input fields.',
      'Add a local compare tray for up to three products with remove/clear controls and an accessible comparison view. Keep it distinct from cart state.',
      'Perform a complete final regression of all features added in this project. Ask Einstein for defects, delegate any fixes to Mia, and deliver the actual working HTML with exact tests and remaining limitations.',
    ];
    if (longTask) {
      // One user task with one frozen contract and a real Stop/restart/Continue.
      // A faster finish is recorded as faster; no sleep is counted as endurance.
      phase = 'single long task with Stop and restart';
      proof.endurance.mode = 'single-task-with-stop-and-continue';
      const content = `Improve the existing relay-test coffee demo with the entire checklist below as ONE task. Preserve the original nocturne-demo and existing functionality. Create a plan and a single concrete acceptance contract covering this scope before implementation. Use Mia for implementation and repair cycles, ask Einstein to review behavior, and have Spark inspect the changed sources and execute actual interactive browser checks. Keep working through implementation, verification and repair until the complete checklist is delivered. Do not stop after the first feature. No external publication, accounts, purchases or native print dialogs.\n\n${phases.map((request, index) => `${index + 1}. ${request}`).join('\n')}\n\nKeep the existing .add, #cartOpen and #checkout controls usable for retained browser checks. Declare click/fill/reload setup steps for interactive acceptance. Return a clickable preview link and distinguish executed checks from anything unverified.`;
      proof.endurance.prompt = content;
      const started = Date.now();
      const stopped = await send(spark, conversation.id, content, 'long-task-stopped', { stopAtWorker: true, ordinary: true, longTask: true });
      assertEditBinding(stopped.result);
      let resumed = stopped;
      if (stopped.result.stopPerformed) {
        await restartWithSavedProgress(stopped);
        resumed = await send(spark, conversation.id, 'Continue the task I stopped. Keep the complete checklist and original acceptance contract, inspect what was already saved, and finish all implementation, review and checks.', 'long-task-completed', { resume: true, ordinary: true, longTask: true });
        assertContinuationBinding(stopped, resumed);
        proof.endurance.interruptions.push({ source: stopped.run.id, resumed: resumed.run.id, taskId: resumed.result.taskBinding.taskId,
          processRestart: true, stopAckMs: stopped.result.stopAckMs, contractPreserved: true, descendantsSettledBeforeRestart: true,
          savedProgress: stopped.result.savedProgressAfterStop, progressSurvivedRestart: true });
      } else {
        proof.endurance.interruptions.push({ source: stopped.run.id, exercised: false, reason: stopped.result.stopNotExercised });
        proof.checks['long-task-completed'] = stopped.result;
      }
      const state = await api(`/api/runs/${resumed.run.id}/activity`);
      assert.equal(state.phase, 'done'); assert.equal(state.running, false);
      assert.equal(resumed.receipt.receipt.verification?.passed, true, 'The resumed task must pass its frozen acceptance checks');
      assert.equal(hash(target), originalFile.sha256);
      assert.ok(await checkoutCheck('long-task-independent-checkout'), 'Final interactive Checkout behavior is still usable');
      proof.endurance.phases.push({ request: 'Complete feature checklist in one task', runId: resumed.run.id, finished: Date.now() });
      proof.endurance.singleTaskElapsedMs = Date.now() - started;
      proof.endurance.compactions = resumed.result.stats.speed?.compactions ?? 0;
    } else for (const [index, request] of phases.entries()) {
      if (Date.now() >= deadline) throw new Error('Endurance wall-clock budget exhausted; unfinished phases are not a pass');
      phase = `endurance ${index + 1}/${phases.length}`;
      const content = `Continue improving the existing relay-test coffee demo, preserving the original nocturne-demo. ${request}\nUse Mia for implementation and ask Einstein to review behavior where useful. Define concrete browser setup steps for interactive checks. Exercise the actual UI, repair defects, and return a clickable link. No external publication, accounts or purchases.`;
      if (index === 3) {
        const stopped = await send(spark, conversation.id, content, `endurance-${index + 1}-stopped`, { stopAtWorker: true, ordinary: true });
        if (stopped.result.stopPerformed) {
          await restartWithSavedProgress(stopped);
          const resumed = await send(spark, conversation.id, 'Continue the task I stopped. Keep the original requirements, inspect what was already saved, and finish implementation and review.', `endurance-${index + 1}`, { resume: true, ordinary: true });
          assertContinuationBinding(stopped, resumed);
          proof.endurance.interruptions.push({ source: stopped.run.id, resumed: resumed.run.id, processRestart: true, stopAckMs: stopped.result.stopAckMs,
            savedProgress: stopped.result.savedProgressAfterStop, progressSurvivedRestart: true });
        } else {
          proof.checks[`endurance-${index + 1}`] = stopped.result;
          proof.endurance.interruptions.push({ source: stopped.run.id, exercised: false, reason: stopped.result.stopNotExercised });
        }
      } else await send(spark, conversation.id, content, `endurance-${index + 1}`, { ordinary: true });
      assertEditBinding(proof.checks[`endurance-${index + 1}`]);
      const runId = proof.checks[`endurance-${index + 1}`].runId;
      const state = await api(`/api/runs/${runId}/activity`);
      assert.equal(state.phase, 'done'); assert.equal(state.running, false);
      assert.equal(hash(target), originalFile.sha256);
      proof.endurance.phases.push({ index: index + 1, request, runId, finished: Date.now() });
      writeFileSync(join(output, 'proof-in-progress.json'), JSON.stringify(proof, null, 2));
    }
    proof.endurance.completed = true; proof.endurance.elapsedMs = Date.now() - proof.endurance.started;
    proof.endurance.stopRestartExercised = proof.endurance.interruptions.some(item => item.processRestart && item.progressSurvivedRestart);
    assert.ok(proof.endurance.stopRestartExercised,
      'The workload completed, but Stop/restart after persisted progress was not exercised; endurance validation remains incomplete.');
    await capture('endurance-completed');
  }
  assert.deepEqual(proof.errors, [], 'No renderer exceptions');
  proof.passed = true;
} catch (error) {
  proof.failure = { phase, message: error.message }; process.exitCode = 1;
  if (page && !page.isClosed()) {
    for (const check of Object.values(proof.checks)) if (check.runId) try { writeFileSync(join(output, `${check.runId}.json`), JSON.stringify(await api(`/api/runs/${check.runId}/receipt`), null, 2)); } catch {}
    await capture('failure').catch(() => {});
  }
} finally {
  if (page && !page.isClosed()) try { for (const run of query("SELECT id FROM runs WHERE status='running'")) await api(`/api/runs/${run.id}/stop`, undefined, 'POST'); } catch {}
  await app?.close().catch(() => {});
  for (const name of [...credentialFiles, 'config.mcp-secrets.json']) if (existsSync(join(profile, name))) unlinkSync(join(profile, name));
  proof.installedConfigurationUnchanged = credentialFiles.every(name => before[name] === (existsSync(join(installed, name)) ? hash(join(installed, name)) : null));
  proof.userWorkspaceUnchanged = Object.entries(sourceHashes).every(([path, digest]) => digest === (existsSync(path) ? hash(path) : null));
  if (!proof.installedConfigurationUnchanged || !proof.userWorkspaceUnchanged) {
    proof.passed = false; process.exitCode = 1;
    proof.failure ||= { phase:'isolation', message:'Installed configuration or user workspace changed during test' };
  }
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
}
console.log(JSON.stringify({ passed: proof.passed, failure: proof.failure, proof: join(output, 'proof.json') }));
