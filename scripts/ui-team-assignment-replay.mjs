// Native UI replay of one recorded task, NOT a new successful model run.
// Reads the installed DB read-only; writes only an isolated test profile with no provider credentials.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url))), stage = resolve(process.argv[2] || root);
const build = process.env.SPARK_BUILD_DIR || '.next-evidence';
const replayProofMode = process.argv[3] === '--recorded-proof';
assert.ok(!replayProofMode || process.argv[4], '--recorded-proof requires a prior successful replay proof');
const exportPath = resolve((replayProofMode ? process.argv[4] : process.argv[3]) || join(process.env.USERPROFILE, 'Desktop/run2.json'));
const original = readFileSync(exportPath), exported = JSON.parse(original);
if (replayProofMode) assert.ok(exported.passed && exported.seededFromRecordedTrace && exported.runId && exported.exportSha256);
const runId = replayProofMode ? exported.runId : exported.run.id;
const sourcePath = replayProofMode ? join(dirname(exportPath), 'profile', 'spark-chat.db')
  : process.env.RELAY_REPLAY_SOURCE_DB || join(process.env.APPDATA, 'spark-chat/spark-chat.db');
const sourceFileHash = replayProofMode ? createHash('sha256').update(readFileSync(sourcePath)).digest('hex') : null;
const output = join(root, 'tests/.tmp', `team-assignment-replay-${Date.now()}`), profile = join(output, 'profile'), workspace = join(output, 'workspace');
mkdirSync(profile, { recursive: true }); mkdirSync(workspace);
const proof = { scope: 'Recorded task replay in actual Electron UI; not a live model run or a task-success claim', actualElectron: true, actualModel: false, routeMocks: false, seededFromRecordedTrace: true,
  sourceReadOnly: true, credentialsCopied: false, runId, exportSha256: createHash('sha256').update(original).digest('hex'),
  inputKind: replayProofMode ? 'Preserved original-family SQLite snapshot and prior successful replay proof; original desktop export is unavailable' : 'Original user run export and installed read-only SQLite snapshot',
  ...(replayProofMode ? { priorProof: exportPath, originalExportSha256: exported.exportSha256, sourceFileSha256: sourceFileHash } : {}),
  buildId: readFileSync(join(stage, build, 'BUILD_ID'), 'utf8').trim(), checks: {}, errors: [], passed: false };
const source = new DatabaseSync(sourcePath, { readOnly: true });
let record;
try {
  source.exec('BEGIN');
  const runs = source.prepare(`WITH RECURSIVE family(id) AS (SELECT ? UNION SELECT d.run_id FROM delegated_runs d JOIN family f ON d.parent_run_id=f.id)
    SELECT r.* FROM runs r JOIN family f ON r.id=f.id ORDER BY r.started,r.rowid`).all(runId);
  assert.ok(runs.length > 1 && runs[0].id === runId);
  if (!replayProofMode) assert.equal(runs[0].status, exported.run.status);
  else for (const previous of exported.checks.assignments) assert.equal(runs.find(run => run.id === previous.runId)?.status, previous.status, 'Preserved recorded assignment retains its original status');
  assert.ok(runs.every(run => run.status !== 'running'), 'Replay must not copy currently active runs');
  const ids = runs.map(run => run.id), marks = ids.map(() => '?').join(',');
  const conversations = source.prepare(`SELECT DISTINCT c.* FROM conversations c JOIN runs r ON r.conversation_id=c.id WHERE r.id IN (${marks})`).all(...ids);
  const messages = source.prepare(`SELECT * FROM messages WHERE run_id IN (${marks}) ORDER BY created,rowid`).all(...ids);
  const delegated = source.prepare(`SELECT * FROM delegated_runs WHERE run_id IN (${marks})`).all(...ids);
  const attempts = source.prepare(`SELECT * FROM task_attempts WHERE run_id IN (${marks})`).all(...ids);
  const taskIds = [...new Set(attempts.map(attempt => attempt.task_id))], taskMarks = taskIds.map(() => '?').join(',');
  const tasks = taskIds.length ? source.prepare(`SELECT * FROM agent_tasks WHERE id IN (${taskMarks})`).all(...taskIds) : [];
  const codingTasks = taskIds.length ? source.prepare(`SELECT * FROM coding_tasks WHERE task_id IN (${taskMarks})`).all(...taskIds) : [];
  const codingWorkers = source.prepare(`SELECT * FROM coding_workers WHERE run_id IN (${marks})`).all(...ids);
  const activity = source.prepare(`SELECT * FROM run_activity WHERE run_id IN (${marks})`).all(...ids);
  const messageIds = new Set(messages.map(message => message.id));
  const context = source.prepare(`SELECT * FROM run_context_events WHERE run_id IN (${marks})`).all(...ids)
    .filter(event => messageIds.has(event.delivery_id) && (!event.source_run_id || ids.includes(event.source_run_id)) && (!event.source_message_id || messageIds.has(event.source_message_id)));
  record = { runs, conversations, messages, delegated, attempts, tasks, codingTasks, codingWorkers, activity, context };
  source.exec('COMMIT');
} finally { source.close(); }
assert.ok(Buffer.byteLength(JSON.stringify(record)) < 20 * 1024 * 1024, 'Bounded single-task replay');
const expected = record.runs.filter(run => {
  try { return JSON.parse(run.bot_snapshot).name === 'Einstein'; } catch { return false; }
});
assert.equal(expected.length, 2, 'The supplied incident contains two distinct Einstein assignments');
assert.deepEqual(expected.map(run => run.status), ['completed', 'needs_review']);
const botId = JSON.parse(expected[0].bot_snapshot).id;
const identity = raw => { const bot = JSON.parse(raw); return { id: bot.id, name: bot.name, avatar: bot.avatar, color: bot.color, ...(bot.avatarImage ? { avatarImage: bot.avatarImage } : {}) }; };
const identities = [...new Map(record.runs.filter(run => run.bot_snapshot).map(run => { const bot = identity(run.bot_snapshot); return [bot.id, bot]; })).values()];
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'spark-chat.db'), SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'),
  SPARK_AGENT_HOME: join(profile, 'agent'), SPARK_LOG_DIR: join(profile, 'logs'), AGENT_WORKSPACE: workspace, SPARK_TEAM_VIEW_ON_TASK: 'open', AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false',
  LLAMA_MODEL_DIRS: join(output, 'no-models'), LLM_ENDPOINTS: 'unconfigured', LLM_UNCONFIGURED_URL: 'http://127.0.0.1:9/v1', LLM_UNCONFIGURED_TYPE: 'openai', SPARK_MCP_HIDDEN: '*', IMAGE_GENERATOR_ENDPOINT: '' });
delete env.ELECTRON_RUN_AS_NODE;
const launcher = join(output, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_e,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);});import(${JSON.stringify(pathToFileURL(join(stage, 'electron/main.js')).href)});`);
let app, page;
try {
  app = await _electron.launch({ executablePath: join(stage, 'node_modules/electron/dist/electron.exe'), args: [launcher], cwd: launchFolder(join(output, 'launch')), env, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(15000); page.on('pageerror', error => proof.errors.push(error.message));
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http')).setContentSize(1500, 1100));
  await page.evaluate(async () => { await fetch('/api/conversations'); }); // Initialize lazy coding tables before replay insertion.
  await app.evaluate((_electron, { record, identities, workspace }) => {
    const db = globalThis.sparkChatDb;
    const insert = (table, rows) => {
      const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name));
      for (const row of rows) { const keys = Object.keys(row).filter(key => columns.has(key)); db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(key => row[key])); }
    };
    db.exec('BEGIN IMMEDIATE');
    try {
      insert('conversations', record.conversations);
      insert('runs', record.runs.map(run => ({ ...run, workspace, owner_pid: 0 })));
      insert('messages', record.messages);
      insert('agent_tasks', record.tasks); insert('task_attempts', record.attempts);
      insert('delegated_runs', record.delegated); insert('coding_tasks', record.codingTasks); insert('coding_workers', record.codingWorkers);
      insert('run_activity', record.activity); insert('run_context_events', record.context);
      const bots = identities.map(bot => ({ ...bot, description: 'Recorded task participant', instructions: 'Recorded UI replay only.', handoffs: false, teammates: [], endpoint: 'unconfigured', model: 'recorded-replay' }));
      db.prepare("INSERT INTO settings(key,value) VALUES('bot_profiles',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(bots));
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }, { record, identities, workspace });
  await page.reload();
  await page.locator(`[data-conversation-id="${record.runs[0].conversation_id}"] .sp-rail-item`).click();
  const team = page.getByRole('tab', { name: 'Team', exact: true });
  // Opening a recorded chat should now select the Team map without a manual tab change.
  const openTeam = async () => {
    await team.waitFor();
    assert.equal(await team.getAttribute('aria-selected'), 'true');
    await page.locator('.sp-team-view[data-graph="true"] .sp-team-map').waitFor();
  };
  await openTeam();
  const card = page.locator(`.sp-team-node[data-bot-id="${botId}"]`);
  await card.waitFor(); assert.equal(await card.count(), 1);
  await card.click();
  // The new compact nodes move assignment counts to the selected agent's details.
  const detail = page.getByRole('region', { name: 'Selected agent details' });
  await detail.getByRole('heading', { name: 'Assignments (2)', exact: true }).waitFor();
  assert.match(await detail.locator('.sp-team-assignment-counts').innerText(), /1 completed · 1 needs attention/);
  const rows = page.locator('.sp-team-assignments details');
  assert.equal(await rows.count(), 2);
  proof.checks.assignments = [];
  for (const run of expected) {
    const row = page.locator(`[data-assignment-run="${run.id}"]`);
    await row.locator('summary').click();
    const label = run.status === 'completed' ? 'Run completed' : 'Needs attention';
    assert.match(await row.locator('summary').innerText(), new RegExp(label));
    assert.ok((await row.innerText()).includes(run.id));
    if (run.error) assert.equal(await row.locator('.sp-team-assignment-error').innerText(), run.error.slice(0, 1000));
    proof.checks.assignments.push({ runId: run.id, status: run.status, title: record.delegated.find(item => item.run_id === run.id)?.title, errorMatched: run.error ? true : null });
  }
  const capture = async name => {
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const png = await app.evaluate(async ({ BrowserWindow }) => { const win = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http')); win.webContents.invalidate?.(); return (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'); });
    writeFileSync(join(output, name), Buffer.from(png, 'base64'));
  };
  await capture('one-einstein-two-recorded-assignments.png');
  await page.locator(`[data-assignment-run="${expected[0].id}"] summary`).click();
  await page.locator(`[data-assignment-run="${expected[1].id}"] .sp-team-assignment-error`).scrollIntoViewIfNeeded();
  await capture('recorded-assignment-error-preserved.png');
  await page.getByRole('button', { name: 'Hide details', exact: false }).click();
  assert.equal(await page.getByRole('button', { name: 'Show details', exact: false }).getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('.sp-team-footer').isVisible(), true);
  await capture('recorded-assignments-collapsed.png');
  await card.click();
  assert.equal(await page.getByRole('button', { name: 'Hide details', exact: false }).getAttribute('aria-expanded'), 'true');
  await page.reload();
  await page.locator(`[data-conversation-id="${record.runs[0].conversation_id}"] .sp-rail-item`).click();
  await openTeam(); await card.waitFor();
  assert.equal(await card.count(), 1); await card.click(); assert.equal(await page.locator('.sp-team-assignments details').count(), 2);
  proof.checks.oneCard = true; proof.checks.collapseAndReload = true;
  const row = page.locator(`[data-assignment-run="${expected[1].id}"]`); await row.locator('summary').click();
  const workerOpened = page.waitForResponse(response => new URL(response.url()).pathname === `/api/conversations/${expected[1].conversation_id}` && response.status() === 200);
  await row.getByRole('button', { name: 'Open assignment chat', exact: false }).click(); await workerOpened;
  proof.checks.workerLink = true;
  assert.equal(proof.errors.length, 0);
  assert.equal(createHash('sha256').update(readFileSync(exportPath)).digest('hex'), proof.exportSha256);
  if (replayProofMode) assert.equal(createHash('sha256').update(readFileSync(sourcePath)).digest('hex'), sourceFileHash, 'Preserved recorded source DB is unchanged');
  proof.passed = true;
} catch (error) { proof.error = error.stack || String(error); process.exitCode = 1; }
finally { writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2) + '\n'); await app?.close(); }
console.log(JSON.stringify({ passed: proof.passed, proof: join(output, 'proof.json'), error: proof.error }));
