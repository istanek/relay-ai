// Real GLM repair of the user's failed input, copied into an isolated workspace/profile.
// SPARK_LIVE_CONTEXT_REPAIR=1 SPARK_BUILD_DIR=.next-evidence node scripts/live-context-repair.mjs <stage> <run export.json>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
import { selectBot } from './bot-menu-driver.mjs';

assert.equal(process.env.SPARK_LIVE_CONTEXT_REPAIR, '1', 'Explicit live-service opt-in required');
assert.equal(process.platform, 'win32', 'Credential isolation currently uses Windows Electron encryption');
assert.ok(process.argv[2], 'Pass the isolated production stage');
const root = dirname(dirname(fileURLToPath(import.meta.url))), stage = resolve(process.argv[2]);
const build = process.env.SPARK_BUILD_DIR || '.next-evidence';
assert.ok(process.argv[3], 'Pass the run export (JSON) of the failed task');
const sourceRecordPath = resolve(process.argv[3]);
const original = JSON.parse(readFileSync(sourceRecordPath, 'utf8'));
const originalFile = original.diagnostics.timeline.messages.find(message => message.name === 'read_file' && typeof message.result?.content === 'string')?.result;
assert.ok(originalFile?.path && originalFile.content && originalFile.startLine === 1 && !originalFile.truncated, 'Original full failed HTML evidence is required');
assert.equal(original.run.model, 'glm-5.3-flash');
const endpoint = original.run.endpoint, model = original.run.model;
const output = join(root, 'tests/.tmp', `live-context-repair-${Date.now()}`), profile = join(output, 'profile'), workspace = join(output, 'workspace');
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
const deadline = Date.now() + 6 * 60_000;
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
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(prompt);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const first = await until(async () => {
    const coding = page.getByRole('dialog', { name: 'Choose who writes the code' });
    // 2026-12-19: in the chat of the bot that is to write the code, which this chat is when Mia is proposed, the answer
    // that declines the team reads "<bot> writes it alone" (ownChat in app/RoutingConfirmation.tsx:30 and :36, since
    // 8fff64b8 of 2026-12-02, so before the redesign of 3.3.0; scripts/ui-routing-confirmation.mjs presses it). Where
    // another bot is proposed it still reads "<bot> writes it". Both keep the task with Mia alone.
    // Second reading, 2026-12-19: neither dialog is expected in this script. Mia is saved with no teammates before the
    // first send, so routing has nobody to offer and no team she may join (routingRoster in lib/team/botRouting.ts:106,
    // assertCodingAccess in lib/team/codingRouting.ts:25). As routing stands, these two lines are guards and not reached.
    if (await coding.isVisible()) await coding.getByRole('button', { name: new RegExp(`^${mia.name} writes it(?: alone)?$`) }).click();
    const transfer = page.getByRole('dialog', { name: 'Confirm task transfer' });
    if (await transfer.isVisible()) await transfer.getByRole('button', { name: `Stay with ${mia.name}`, exact: true }).click();
    return query('SELECT id,conversation_id,status,error,started FROM runs ORDER BY started,rowid').find(run => !previous.has(run.id));
  }, 'real GLM run starts');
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
  }, `${name} actual model completes`, 300000);
  result.status = run.status; result.error = run.error; result.stats = JSON.parse(run.stats || '{}');
  const receipt = await api(`/api/runs/${run.id}/receipt`);
  writeFileSync(join(output, `${run.id}.json`), JSON.stringify(receipt, null, 2));
  result.finalAnswer = receipt.diagnostics.finalAnswer?.content || '';
  assert.equal(run.status, 'completed', run.error);
  assert.equal(query('SELECT count(*) AS n FROM runs WHERE conversation_id<>?', conversationId)[0].n, 0, 'Direct Mia task creates no hidden coding/delegation workers');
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
  const mia = (await api('/api/bots')).bots.find(bot => bot.name === 'Mia'); assert.ok(mia);
  await api('/api/bots', { ...mia, endpoint, model, handoffs: false, teammates: [] });
  await api('/api/agent-settings', { ...settings.settings, revision: settings.revision, typeSafeEnabled: false, jevStartChecks: false, jevAnswerReview: false, jevAssistance: false,
    maxRounds: 0, maxTaskRequests: 0, maxRunSeconds: 300, contextTokens: 32768, maxOutputTokens: 16384, approvalMode: 'auto', reducerEndpoint: '', reducerModel: '' });
  const conversation = (await api('/api/conversations', { title: 'Real GLM repair from run2 — original HTML', bot_id: mia.id })).conversation;
  phase = 'inspect existing page';
  const inspection = await send(mia, conversation.id, 'Inspect nocturne-demo/index.html and the existing PNG files in nocturne-demo/images. Read the source and give a short diagnosis of missing pictures and non-working buttons. Do not modify files or generate images in this inspection turn. List the concrete defects you actually found, then wait for my repair request.', 'inspection');
  assert.equal(hash(target), originalFile.sha256, 'Inspection does not alter the broken input');
  phase = 'repair existing page';
  const repaired = await send(mia, conversation.id, 'The web is ready, but pictures are missing and buttons do not work. Repair nocturne-demo/index.html in place, keeping its existing NOCTURNE styling and copy. The five needed PNGs already exist in nocturne-demo/images; use them and do not generate or download any images. Work directly as Mia without delegation. Fix the exact image paths, malformed HTML and missing button logic. Actually open the page in the browser and test images, Add to cart twice, quantity changes and removal, product filters, the CTA, and theme plus cart persistence after reload in the same browser session. Record and run verify_task against the repaired page before reporting completion. If a check fails, fix it and check again. Finish with the local preview link and a truthful concise test result.', 'repair');
  const messages = repaired.receipt.diagnostics.timeline.messages;
  const calls = messages.flatMap(message => message.toolCalls || []);
  const browser = calls.filter(call => call.name === 'browser').map(call => typeof call.arguments === 'string' ? JSON.parse(call.arguments) : call.arguments);
  proof.checks.repair.tools = calls.map(call => call.name); proof.checks.repair.browserActions = browser.map(args => args.action);
  proof.checks.repair.browserCalls = browser.map(({ action, selector, url, text, key, session_id }) => ({ action, selector, url, text, key, session_id }));
  proof.checks.repair.htmlHash = hash(target);
  proof.checks.repair.compactions = repaired.result.stats.speed?.compactions ?? 0;
  proof.checks.inspection.compactions = inspection.result.stats.speed?.compactions ?? 0;
  proof.compactionExercised = proof.checks.repair.compactions + proof.checks.inspection.compactions > 0;
  assert.notEqual(hash(target), originalFile.sha256, 'Real model changed the broken source');
  assert.ok(calls.some(call => call.name === 'edit_file' || call.name === 'write_file' || call.name === 'run_command'), 'Real implementation tool ran');
  assert.ok(browser.some(args => args.action === 'click'), 'Model actually clicked the page');
  assert.ok(browser.filter(args => args.action === 'open').length >= 2, 'Model actually reopened the page to check persistence');
  assert.ok(calls.some(call => call.name === 'verify_task'), 'Actual verification tool ran');
  assert.equal(repaired.receipt.receipt.verification?.passed, true, 'Recorded acceptance verification passed');
  assert.equal(calls.some(call => call.name === 'generate_image'), false, 'Existing assets were reused');
  assert.equal(proof.compactionExercised, true, 'Actual context compaction must be exercised, not merely a short successful run');
  await capture('repaired-page-run'); assert.deepEqual(proof.errors, [], 'No renderer errors');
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
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
}
console.log(JSON.stringify({ passed: proof.passed, failure: proof.failure, proof: join(output, 'proof.json') }));
