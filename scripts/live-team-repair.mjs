// Real Spark/Einstein/Mia reproduction of the reported failed task. No model/route mocks or seeded runs.
// SPARK_LIVE_TEAM_REPAIR=1 SPARK_BUILD_DIR=.next-evidence node scripts/live-team-repair.mjs <stage> [run2.json]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
import { selectBot } from './bot-menu-driver.mjs';

assert.equal(process.env.SPARK_LIVE_TEAM_REPAIR, '1', 'Explicit live-service opt-in required');
assert.equal(process.platform, 'win32', 'Credential isolation currently uses Windows Electron encryption');
assert.ok(process.argv[2], 'Pass the isolated production stage');
const root = dirname(dirname(fileURLToPath(import.meta.url))), stage = resolve(process.argv[2]);
const build = process.env.SPARK_BUILD_DIR || '.next-evidence';
const sourceRecordPath = process.argv[3] || 'C:/Users/istanek/Desktop/run2.json';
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
const deadline = Date.now() + 15 * 60_000;
let app, page, phase = 'prepare', sourceHashes = {};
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
async function send(mia, conversationId, prompt, name) {
  const previous = new Set(query('SELECT id FROM runs').map(row => row.id));
  await page.reload(); await selectBot(page, mia.name);
  await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  // Reproduce an already selected coding team through the real HTTP entrypoint.
  // This is a harness/model + rendered UI test, not an intake-classifier test.
  const admission = await page.evaluate(async body => {
    const response = await fetch('/api/chat', { method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body) });
    if (!response.ok) throw new Error(`Chat admission ${response.status}: ${await response.text()}`);
    await response.body?.cancel(); // Detach observer only; the server owns the run.
    return response.status;
  }, { conversationId, codingTask:true, codingMode:'automatic', endpoint, model, message:{content:prompt,attachments:[]} });
  assert.equal(admission, 200);
  proof.entrypoint = 'Real /api/chat with explicit coding team, followed in actual Electron UI; intake classifier excluded';
  const first = await until(async () => {
    return query('SELECT id,conversation_id,status,error,started FROM runs ORDER BY started,rowid').find(run => !previous.has(run.id));
  }, 'real GLM run starts');
  assert.ok(query('SELECT task_id FROM coding_tasks WHERE conversation_id=?', conversationId).length, 'Actual admitted run has pinned coding-team configuration');
  await page.reload(); await selectBot(page,mia.name);
  await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  const result = proof.checks[name] = { runId: first.id, activities: [] };
  console.log(`${name}: ${first.id}`);
  let last = '';
  const run = await until(async () => {
    const current = query('SELECT id,conversation_id,status,error,stats FROM runs WHERE id=?', first.id)[0];
    const activity = query('SELECT phase,task_phase,step_label,stalled_steps FROM run_activity WHERE run_id=?', first.id)[0];
    if (activity && JSON.stringify(activity) !== last) {
      last = JSON.stringify(activity); result.activities.push({ elapsedMs: Date.now() - first.started, ...activity });
      console.log(`${name}: ${activity.step_label || activity.phase}; stalled=${activity.stalled_steps}`);
    }
    return current.status !== 'running' && current;
  }, `${name} actual model completes`, 720000);
  result.status = run.status; result.error = run.error; result.stats = JSON.parse(run.stats || '{}');
  const receipt = await api(`/api/runs/${run.id}/receipt`);
  writeFileSync(join(output, `${run.id}.json`), JSON.stringify(receipt, null, 2));
  result.finalAnswer = receipt.diagnostics.finalAnswer?.content || '';
  assert.equal(run.status, 'completed', run.error);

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
    AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', OBSIDIAN_VAULT: '',
    REDUCER_ENDPOINT: '', REDUCER_MODEL: '', X_SEARCH_ENDPOINT: '', IMAGE_GENERATOR_ENDPOINT: '', LLAMA_MODEL_DIRS: join(output, 'no-models') });
  const launcher = join(output, 'launch.cjs');
  writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);});import(${JSON.stringify(pathToFileURL(join(stage, 'electron/main.js')).href)});`);
  phase = 'launch'; console.log(phase);
  app = await _electron.launch({ executablePath: join(stage, 'node_modules/electron/dist/electron.exe'), args: [launcher], cwd: launchFolder(join(output, 'launch')), env, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(15000); page.on('pageerror', error => proof.errors.push(error.message));
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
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
  const installedDb = new DatabaseSync(join(installed, 'spark-chat.db'), { readOnly: true });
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
    maxRounds: 0, maxTaskRequests: 0, maxRunSeconds: 720, contextTokens: 32768, maxOutputTokens: 16384, approvalMode: 'auto', reducerEndpoint: '', reducerModel: '' });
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
  assert.ok(browser.some(args => args.action === 'click'), 'Spark exercised the actual page');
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
  assert.deepEqual(proof.errors, [], 'No renderer exceptions');
  proof.passed = true;
} catch (error) {
  proof.failure = { phase, message: error.message }; process.exitCode = 1;
  if (page && !page.isClosed()) {
    for (const check of Object.values(proof.checks)) if (check.runId) try { writeFileSync(join(output, `${check.runId}.json`), JSON.stringify(await api(`/api/runs/${check.runId}/receipt`), null, 2)); } catch {}
    await capture('failure').catch(() => {});
  }
} finally {
  if (page && !page.isClosed()) try { for (const run of query("SELECT id FROM runs WHERE status='running'")) await api(`/api/runs/${run.id}/stop`, {}); } catch {}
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
