// Actual model-capability comparison: new normal task in a copied test profile.
// Does not rewrite/resume the original pinned task or modify its artifact.
// SPARK_LIVE_TEAM_REPAIR=1 SPARK_LIVE_FULL_MODEL_COMPARISON=1
// node scripts/live-model-capability.mjs <stage> <isolated fixture> <source run>
//   <prior continuation proof.json> <independent feedback.json>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
import { browserJsonApi } from './browser-json-api.mjs';
import { selectBot } from './bot-menu-driver.mjs';
import { prepareCoffeeAcceptance } from './coffee-repair-fixture.mjs';
import { repairParticipantEvidence, assertRepairParticipantEvidence } from './repair-participant-evidence.mjs';
class PreparationComplete extends Error {}

assert.equal(process.platform, 'win32');
assert.equal(process.env.SPARK_LIVE_TEAM_REPAIR, '1');
assert.equal(process.env.SPARK_LIVE_FULL_MODEL_COMPARISON, '1');
const root = dirname(dirname(fileURLToPath(import.meta.url))), temporary = join(root, 'tests', '.tmp') + sep;
const [stageArg, priorArg, sourceRunId, historyArg, feedbackArg] = process.argv.slice(2);
assert.ok(stageArg && priorArg && sourceRunId && historyArg && feedbackArg);
const stage = resolve(stageArg), prior = resolve(priorArg), historyPath = resolve(historyArg), feedbackPath = resolve(feedbackArg);
for (const path of [prior, historyPath, feedbackPath]) assert.ok(path.startsWith(temporary), 'Only isolated fictional test inputs');
const endpoint = process.env.SPARK_LIVE_MODEL_ENDPOINT || 'nvidia';
const model = process.env.SPARK_LIVE_MODEL || 'openai/openai/gpt-6.1-sol';
const build = process.env.SPARK_BUILD_DIR || '.next-consolidation';
const output = join(root, 'tests', '.tmp', `live-model-capability-${Date.now()}`), profile = join(output, 'profile'), workspace = join(output, 'workspace');
mkdirSync(profile, { recursive: true });
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sourceProfile = join(prior, 'profile'), sourceWorkspace = join(prior, 'workspace'), sourceDatabase = join(sourceProfile, 'spark-chat.db');
const queryAt = (file, sql, ...args) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare(sql).all(...args).map(row => ({ ...row })); } finally { db.close(); }
};
const sourceQuery = (sql, ...args) => queryAt(sourceDatabase, sql, ...args);
assert.equal(sourceQuery("SELECT count(*) n FROM runs WHERE status='running'")[0].n, 0);
const source = sourceQuery('SELECT * FROM runs WHERE id=?', sourceRunId)[0];
assert.ok(source && ['needs_review', 'failed', 'stopped', 'interrupted'].includes(source.status));
const sourceTaskId = sourceQuery('SELECT task_id FROM task_attempts WHERE run_id=?', sourceRunId)[0].task_id;
const sourceCoding = sourceQuery('SELECT config FROM coding_tasks WHERE task_id=?', sourceTaskId)[0].config;
const pair = JSON.parse(sourceCoding);
const sourceRows = () => Object.fromEntries(['runs','agent_tasks','task_attempts','task_contracts','coding_tasks','coding_workers','messages','file_changes']
  .map(table => [table, digest(sourceQuery(`SELECT * FROM ${table} ORDER BY rowid`))]));
const originalRows = sourceRows();
const snapshot = directory => {
  const files = {};
  const walk = folder => { for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const file = join(folder, entry.name);
    if (entry.isDirectory()) walk(file);
    else if (entry.isFile()) files[relative(directory, file).replaceAll('\\','/')] = hash(file);
  } }; walk(directory); return files;
};
const originalFiles = snapshot(sourceWorkspace), historyHash = hash(historyPath), feedbackHash = hash(feedbackPath);
const history = JSON.parse(readFileSync(historyPath, 'utf8')), requiredContract = history.requiredContract;
assert.equal(requiredContract.acceptance.length, 18);
assert.equal(requiredContract.checks.length, 8);
const feedback = JSON.parse(readFileSync(feedbackPath, 'utf8'));
assert.equal(feedback.beforeHash, hash(join(sourceWorkspace, 'relay-test/index.html')));
assert.equal(feedback.artifactUnchanged, true);
const installed = join(process.env.APPDATA, 'spark-chat'), credentialNames = ['config.env', 'config.secrets.json', 'Local State'];
const installedBefore = Object.fromEntries(credentialNames.map(name => [name, existsSync(join(installed, name)) ? hash(join(installed, name)) : null]));
const copiedCredentials = [], priorBots = [];
const proof = { scope: 'NEW normal task with stronger coordinator AND implementation model; configuration comparison, not an exact A/B or claim of repairing the previous task',
  actualElectron: true, actualModel: true, providerMocks: false, routeMocks: false, seededRunStates: false,
  copiedFixtureHistory: true, productSourceEditedByDriver: false, sourceRunId, sourceTaskId, prior,
  sourceArtifactHash: feedback.beforeHash, originalRows, historyPath, historyHash, feedbackPath, feedbackHash,
  endpoint, model, buildId: readFileSync(join(stage, build, 'BUILD_ID'), 'utf8').trim(), requiredContract,
  limits: { contextTokens: 32768, maxOutputTokens: 16384 }, passed: false, errors: [], activities: [],
  plannedStop: false, stopRestartVerified: false };
const persist = () => writeFileSync(join(output, 'proof-in-progress.json'), JSON.stringify(proof, null, 2));
const database = join(profile, 'spark-chat.db'), query = (sql, ...args) => queryAt(database, sql, ...args);
const family = runId => query(`WITH RECURSIVE f(id) AS (SELECT ?
  UNION SELECT a.run_id FROM task_attempts a JOIN f ON a.parent_run_id=f.id
  UNION SELECT d.run_id FROM delegated_runs d JOIN f ON d.parent_run_id=f.id)
  SELECT r.id,r.status,r.cancel_requested FROM f JOIN runs r ON r.id=f.id`, runId);
let app, page, phase = 'copy isolated fixture', runId, taskId, pinnedConfig;
const api = (path, body, method) => browserJsonApi(page, path, body, method);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const deadline = Date.now() + 180 * 60_000;
const until = async (read, label, end = deadline) => {
  while (Date.now() < Math.min(end, deadline)) { const value = await read(); if (value) return value; await wait(500); }
  throw new Error(`Test deadline: ${label}; not an application task limit`);
};
const settleForCleanup = async () => {
  // Cleanup has its own grace period even when the test deadline just expired.
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    if (family(runId).every(row => row.status !== 'running')) return;
    await wait(250);
  }
  throw new Error('Cleanup Stop did not settle the whole family within 30 seconds');
};
let pinnedTesters = {};
const assertFrozen = () => { for (const [file, expected] of Object.entries(pinnedTesters)) assert.equal(hash(file), expected, `Acceptance fixture changed: ${file}`); };
const assertTask = () => {
  assert.equal(query('SELECT config FROM coding_tasks WHERE task_id=?', taskId)[0].config, pinnedConfig, 'New task worker configuration remains pinned');
  for (const row of query('SELECT payload FROM task_contracts WHERE task_id=? ORDER BY version', taskId)) {
    const contract = JSON.parse(row.payload);
    for (const key of ['objective','scope','constraints','acceptance','decisions','risks','coverage','coverageVersion']) assert.deepEqual(contract[key], requiredContract[key], `Keep full supplied ${key}`);
    assert.deepEqual(contract.checks.slice(0, 8), requiredContract.checks, 'Keep exact native regression checks; strengthening may only append');
  }
  for (const child of query('SELECT r.id,r.endpoint,r.model FROM coding_workers w JOIN runs r ON r.id=w.run_id WHERE w.parent_run_id=?', runId)) {
    assert.equal(child.endpoint, endpoint); assert.equal(child.model, model);
  }
};
try {
  // SQLite's backup API reads a consistent snapshot without changing source rows
  // or copying a possibly live WAL at unrelated points in time.
  execFileSync(process.env.SPARK_LIVE_PYTHON || 'C:/Python314/python.exe', ['-c',
    'from pathlib import Path;import sqlite3,sys;s=sqlite3.connect(Path(sys.argv[1]).resolve().as_uri()+"?mode=ro",uri=True);t=sqlite3.connect(sys.argv[2]);s.backup(t);t.close();s.close()',
    sourceDatabase, database], { windowsHide: true });
  cpSync(sourceWorkspace, workspace, { recursive: true, errorOnExist: true, force: false });
  if (existsSync(join(sourceProfile, 'agent'))) cpSync(join(sourceProfile, 'agent'), join(profile, 'agent'), { recursive: true, errorOnExist: true, force: false });
  assert.deepEqual(snapshot(workspace), originalFiles, 'New task starts from exact current fixture bytes');
  const fixture = prepareCoffeeAcceptance(root, join(workspace, 'relay-test'));
  pinnedTesters = fixture.pinned;
  for (const name of ['live-model-capability.mjs','coffee-repair-fixture.mjs','coffee-repair-checks.mjs','repair-participant-evidence.mjs','browser-json-api.mjs']) {
    const file = join(root, 'scripts', name); pinnedTesters[file] = hash(file);
  }
  proof.pinnedTesters = pinnedTesters;
  proof.fixturesCopiedUnchanged = true; proof.initialCopiedRows = Object.fromEntries(Object.keys(originalRows).map(table => [table, digest(query(`SELECT * FROM ${table} ORDER BY rowid`))]));
  assert.deepEqual(proof.initialCopiedRows, originalRows);
  if (process.env.SPARK_LIVE_PREPARE_ONLY === '1') {
    proof.preparedOnly = true; proof.actualElectron = false; proof.actualModel = false;
    throw new PreparationComplete();
  }
  for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) assert.equal(existsSync(join(stage, name)), false);
  for (const name of credentialNames.filter(name => name !== 'Local State')) if (installedBefore[name]) {
    copyFileSync(join(installed, name), join(profile, name)); copiedCredentials.push(name);
  }
  const encryptedKey = JSON.parse(readFileSync(join(installed, 'Local State'), 'utf8')).os_crypt?.encrypted_key;
  assert.equal(typeof encryptedKey, 'string'); writeFileSync(join(profile, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: encryptedKey } })); copiedCredentials.push('Local State');
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_|OLLAMA_)/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: database,
    SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'), SPARK_LOG_DIR: join(output, 'logs'), AGENT_WORKSPACE: workspace,
    AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', OBSIDIAN_VAULT: '',
    REDUCER_ENDPOINT: '', REDUCER_MODEL: '', X_SEARCH_ENDPOINT: '', IMAGE_GENERATOR_ENDPOINT: '', LLAMA_MODEL_DIRS: join(output, 'no-models') });
  const launcher = join(output, 'launch.cjs');
  writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_e,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);});import(${JSON.stringify(pathToFileURL(join(stage, 'electron/main.js')).href)});`);
  phase = 'launch actual frozen application';
  app = await _electron.launch({ executablePath: join(stage, 'node_modules/electron/dist/electron.exe'), args: [launcher], cwd: launchFolder(join(output, 'launch')), env, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(15000); page.on('pageerror', error => proof.errors.push(error.message));
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  const settings = await api('/api/agent-settings'), listed = await api('/api/models');
  const connection = settings.connections.endpoints.find(item => item.id === endpoint);
  assert.ok(connection && listed.endpoints.find(item => item.id === endpoint)?.models.includes(model), 'Use an actually listed configured model');
  proof.connection = { id: endpoint, label: connection.label, host: new URL(connection.baseUrl || connection.url).hostname, model };
  assert.equal(settings.settings.contextTokens, 32768); assert.equal(settings.settings.maxOutputTokens, 16384);
  assert.equal(settings.settings.maxRunSeconds, 0); assert.equal(settings.settings.maxTaskRequests, 0);
  const bots = (await api('/api/bots')).bots, spark = bots.find(bot => bot.id === pair.orchestratorBotId), mia = bots.find(bot => bot.id === pair.workerBotId);
  const einstein = bots.find(bot => /^Einstein$/i.test(bot.name)); assert.ok(spark && mia && einstein);
  proof.reviewer = { id: einstein.id, endpoint: einstein.endpoint, model: einstein.model };
  for (const bot of [spark, mia]) { priorBots.push({ id: bot.id, endpoint: bot.endpoint, model: bot.model }); await api('/api/bots', { action: 'model', id: bot.id, endpoint, model }); }
  const afterBots = (await api('/api/bots')).bots; assert.deepEqual(afterBots.find(bot => bot.id === einstein.id), einstein, 'Reviewer configuration unchanged');
  phase = 'new normal task admission';
  const conversation = (await api('/api/conversations', { title: 'Coffee repair - full model capability comparison', bot_id: spark.id,
    codingTask: true, codingMode: 'automatic', codingWorkerBotId: mia.id, codingSourceBotId: spark.id })).conversation;
  proof.conversationId = conversation.id;
  const prompt = `Repair the existing relay-test coffee demo as a NEW task. Spark coordinates, Mia implements, Einstein performs a read-only review of the final current source and behavior, then Spark personally reads the final source and executes verification. Preserve the original nocturne-demo and existing images. Keep working through implementation, review and repair until the complete supplied contract is met. No publication, accounts, purchases or native print dialogs.\n\nSet the exact following supplied contract before implementation. Its native checks and full eighteen-scenario project tester are immutable; do not replace them or weaken coverage. The existing npm test runs the fixed independent browser suite.\n${JSON.stringify(requiredContract)}\n\nIndependent evidence on the current unchanged source: ${JSON.stringify({ passed: false, artifactSha256: feedback.beforeHash, failures: feedback.failures.map(item => ({ name: item.name, error: String(item.error).slice(0, 1200) })) })}\n\nReturn a working preview link, actual final review findings and only tests you really ran. This task is unfinished until every requirement, the independent eighteen scenarios and the final participant reviews pass.`;
  proof.prompt = prompt; persist();
  await page.evaluate(async body => {
    const response = await fetch('/api/chat', { method: 'POST', signal: AbortSignal.timeout(30000), headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`Admission ${response.status}: ${await response.text()}`); await response.body?.cancel();
  }, { conversationId: conversation.id, codingTask: true, codingMode: 'automatic', endpoint, model, message: { content: prompt, attachments: [] } });
  const admitted = await until(() => query('SELECT * FROM runs WHERE conversation_id=? ORDER BY started DESC', conversation.id)[0], 'new actual run admitted', Date.now() + 30000);
  runId = admitted.id; proof.runId = runId; assert.equal(admitted.endpoint, endpoint); assert.equal(admitted.model, model); assert.equal(resolve(admitted.workspace), workspace);
  const attempt = query('SELECT * FROM task_attempts WHERE run_id=?', runId)[0]; taskId = attempt.task_id;
  assert.notEqual(taskId, sourceTaskId); assert.equal(attempt.previous_run_id, null);
  pinnedConfig = query('SELECT config FROM coding_tasks WHERE task_id=?', taskId)[0].config;
  proof.taskId = taskId; proof.pinnedWorkerConfigSha256 = digest(pinnedConfig);
  console.log(JSON.stringify({ output, runId, taskId, endpoint, model, newNormalTask: true })); persist();
  await page.reload(); await selectBot(page, spark.name);
  await page.locator(`[data-conversation-id="${conversation.id}"] .sp-rail-item`).click();
  let previousActivity = '';
  phase = 'actual full-model repair';
  const terminal = await until(async () => {
    assertFrozen(); assertTask();
    const current = query('SELECT id,status,error,stats FROM runs WHERE id=?', runId)[0];
    const first = query('SELECT r.id,r.started FROM coding_workers w JOIN runs r ON r.id=w.run_id WHERE w.parent_run_id=? ORDER BY r.started LIMIT 1', runId)[0];
    if (first && !proof.firstDispatch) { proof.firstDispatch = { ...first, elapsedMs: first.started - admitted.started }; console.log(JSON.stringify({ firstDispatch: proof.firstDispatch })); persist(); }
    const activity = await api(`/api/runs/${runId}/activity`), detail = activity.activity?.detail || activity.activity?.phase || '';
    if (detail !== previousActivity) { previousActivity = detail; proof.activities.push({ at: Date.now(), detail }); console.log(`${runId}: ${detail}`); persist(); }
    return current.status === 'running' ? null : current;
  }, 'actual task reaches a terminal state');
  await until(() => family(runId).every(row => row.status !== 'running'), 'whole family settled', Date.now() + 30000);
  proof.terminal = terminal; proof.family = family(runId); proof.finalArtifactHash = hash(join(workspace, 'relay-test/index.html'));
  const receipt = await api(`/api/runs/${runId}/receipt`); writeFileSync(join(output, `${runId}.json`), JSON.stringify(receipt, null, 2));
  const image = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http')).webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
  writeFileSync(join(output, 'terminal.png'), Buffer.from(image, 'base64'));
  phase = 'independent final browser and participant checks';
  let independentOutput;
  try { independentOutput = execFileSync(process.execPath, [join(root, 'scripts/independent-coffee-artifact.mjs'), join(workspace, 'relay-test')], { encoding: 'utf8', timeout: 120000, windowsHide: true }); }
  catch (error) { independentOutput = String(error.stdout || ''); proof.independentExitCode = error.status; }
  const summary = independentOutput.trim().split('\n').map(line => { try { return JSON.parse(line); } catch { return null; } }).find(value => value?.proof);
  assert.ok(summary, 'Independent Chrome produced its own proof'); proof.independent = summary;
  const independent = JSON.parse(readFileSync(summary.proof, 'utf8')); assert.equal(independent.beforeHash, proof.finalArtifactHash); assert.equal(independent.artifactUnchanged, true);
  const options = { query, family, activeTaskId: taskId, originalBinding: { codingPair: { workerBotId: mia.id, orchestratorBotId: spark.id } }, workspace, finalRunId: runId, receipt: receipt.receipt };
  proof.participantEvidence = repairParticipantEvidence(options); persist();
  assert.equal(terminal.status, 'completed', terminal.error);
  assert.equal(independent.coverage.functionalScenarios, 18); assert.equal(independent.passed, true, 'Every independent functional scenario must pass');
  assertRepairParticipantEvidence(proof.participantEvidence, options);
  assert.equal(receipt.receipt.verification?.passed, true); assertFrozen(); assertTask();
  proof.passed = true;
} catch (error) {
  if (!(error instanceof PreparationComplete)) proof.failure = { phase, message: String(error.message) };
  if (page && !page.isClosed() && runId) try { writeFileSync(join(output, `${runId}.json`), JSON.stringify(await api(`/api/runs/${runId}/receipt`), null, 2)); } catch {}
} finally {
  if (page && !page.isClosed()) {
    if (runId) try { if (query('SELECT status FROM runs WHERE id=?', runId)[0]?.status === 'running') { await api(`/api/runs/${runId}/stop`, undefined, 'POST'); await settleForCleanup(); proof.cleanupStop = true; } } catch (error) { proof.cleanupError = String(error); }
    try { for (const bot of priorBots) await api('/api/bots', { action: 'model', ...bot }); proof.copiedBotSettingsRestored = true; } catch (error) { proof.restoreError = String(error); }
  }
  try { await app?.close(); } catch {}
  if (runId) try {
    proof.familyAfterAppClose = family(runId);
    if (proof.familyAfterAppClose.some(row => row.status === 'running')) proof.cleanupError ||= 'Recorded family still contains a running run after app close';
  } catch (error) { proof.cleanupError ||= String(error); }
  for (const name of [...new Set([...copiedCredentials, 'config.mcp-secrets.json'])]) if (existsSync(join(profile, name))) unlinkSync(join(profile, name));
  proof.credentialsRemoved = credentialNames.every(name => !existsSync(join(profile, name)));
  proof.installedConfigurationUnchanged = credentialNames.every(name => (existsSync(join(installed, name)) ? hash(join(installed, name)) : null) === installedBefore[name]);
  proof.originalFixtureRowsUnchanged = JSON.stringify(sourceRows()) === JSON.stringify(originalRows);
  proof.originalWorkspaceUnchanged = JSON.stringify(snapshot(sourceWorkspace)) === JSON.stringify(originalFiles);
  proof.originalHistoryProofUnchanged = hash(historyPath) === historyHash && hash(feedbackPath) === feedbackHash;
  proof.originalPinnedWorkerUnchanged = sourceQuery('SELECT config FROM coding_tasks WHERE task_id=?', sourceTaskId)[0].config === sourceCoding;
  if (!proof.credentialsRemoved || !proof.installedConfigurationUnchanged || !proof.originalFixtureRowsUnchanged || !proof.originalWorkspaceUnchanged || !proof.originalHistoryProofUnchanged || !proof.originalPinnedWorkerUnchanged || proof.cleanupError || proof.restoreError) {
    proof.passed = false;
    proof.failure ||= { phase: 'isolation', message: 'Profile cleanup or original-data preservation could not be verified' };
  }
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
}
console.log(JSON.stringify({ passed: proof.passed, failure: proof.failure, proof: join(output, 'proof.json') }));
if (proof.failure || (!proof.passed && !proof.preparedOnly)) process.exitCode = 1;
