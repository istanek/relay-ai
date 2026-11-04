// Actual Electron UI and SQLite/API state; deterministic local model transport.
// The 71-branch stress family is explicitly seeded metadata, not a model-work claim.
// HTML opens in an isolated native BrowserWindow adapter; OS file association is not tested.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder, fakeProvider, reply } from '../tests/helpers.mjs';
import { browserJsonApi } from './browser-json-api.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url))), stage = resolve(process.argv[2] || root);
const build = process.env.SPARK_BUILD_DIR || '.next-consolidation';
const output = join(root, 'tests/.tmp', `task-view-consolidation-${Date.now()}`), profile = join(output, 'profile'), workspace = join(output, 'workspace');
mkdirSync(profile, { recursive: true }); mkdirSync(workspace);
writeFileSync(join(workspace, 'index.html'), '<!doctype html><html><title>Delivered website</title><h1>Relay delivery check</h1><button onclick="this.textContent=\'Clicked\'">Try interaction</button><script>document.body.dataset.rendered="yes"</script></html>');
const proof = { actualElectron: true, actualSQLite: true, apiRouteMocks: false, actualModel: false,
  seededFamilyMetadata: true, desktopOpenAdapter: 'isolated BrowserWindow rendering the actual local HTML; OS association not tested',
  buildId: readFileSync(join(stage, build, 'BUILD_ID'), 'utf8').trim(), checks: {}, errors: [], passed: false };
let held, streamRequests = 0, holdNext = false;
const provider = await fakeProvider((body, response) => {
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ choice: 'stay', clear: true }) }, finish_reason: 'stop' }] }));
  streamRequests++;
  if (streamRequests === 1 || holdNext) { holdNext = false; held = response; return; }
  reply(response, { content: 'Queued instruction received. [Open preview](index.html)' });
});
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_|OLLAMA_)/i.test(key)) delete env[key];
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'spark-chat.db'), SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'),
  SPARK_AGENT_HOME: join(profile, 'agent'), SPARK_LOG_DIR: join(profile, 'logs'), AGENT_WORKSPACE: workspace, AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false',
  // One answer per attempt leaves steering arriving during that answer for the
  // normal server continuation instead of consuming it within the first run.
  LLAMA_MODEL_DIRS: join(output, 'no-models'), LLM_ENDPOINTS: 'fixture', LLM_FIXTURE_URL: provider.url, LLM_FIXTURE_TYPE: 'openai', LLM_MODEL: 'fixture', LLM_MAX_ROUNDS: '1', TYPESAFE_ENABLED: 'false', SPARK_MCP_HIDDEN: '*' });
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
const launcher = join(output, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_e,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);});import(${JSON.stringify(pathToFileURL(join(stage, 'electron/main.js')).href)});`);
let app, page;
try {
  app = await _electron.launch({ executablePath: join(stage, 'node_modules/electron/dist/electron.exe'), args: [launcher], cwd: launchFolder(join(output, 'launch')), env, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(20000); page.on('pageerror', error => proof.errors.push(error.message));
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  // Fresh isolated profiles have no model selection. Configure the local fixture
  // through the real settings API before testing an authorized UI send.
  const configured = await page.evaluate(async () => {
    const response = await fetch('/api/bots', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'model', id: 'spark', endpoint: 'fixture', model: 'fixture' }) });
    return { status: response.status, body: await response.json() };
  });
  assert.equal(configured.status, 200, JSON.stringify(configured.body)); await page.reload();
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http')).setContentSize(1600, 1100));
  const capture = async name => {
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    const png = await app.evaluate(async ({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http')); window.webContents.invalidate?.(); return (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'); });
    writeFileSync(join(output, name), Buffer.from(png, 'base64'));
  };
  const input = page.getByRole('textbox', { name: 'Message', exact: true });
  await input.fill('Say hello in one sentence.'); await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const deadline = Date.now() + 20000; while (!held) { if (Date.now() > deadline) throw new Error('The app did not reach its local model transport'); await new Promise(resolve => setTimeout(resolve, 50)); }
  const ids = await app.evaluate(() => {
    const db = globalThis.sparkChatDb, parent = db.prepare("SELECT * FROM runs WHERE status='running' ORDER BY rowid DESC LIMIT 1").get();
    const conversation = db.prepare('SELECT * FROM conversations WHERE id=?').get(parent.conversation_id), attempt = db.prepare('SELECT * FROM task_attempts WHERE run_id=?').get(parent.id);
    const insert = (table, row) => { const keys = Object.keys(row); db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(key => row[key])); };
    const worker = { ...JSON.parse(parent.bot_snapshot), id: 'review-fixture', name: 'Einstein' };
    db.exec('BEGIN IMMEDIATE');
    try {
      for (let index = 0; index < 71; index++) {
        const id = `view-fixture-${index}`, chat = `view-chat-${index}`, active = index === 0, started = parent.started + index + 1;
        insert('conversations', { ...conversation, id: chat, bot_id: worker.id, title: `Recorded assignment ${index}` });
        insert('runs', { ...parent, id, conversation_id: chat, bot_snapshot: JSON.stringify(worker), status: active ? 'running' : 'completed', started, ended: active ? null : started + 1, error: '' });
        insert('task_attempts', { ...attempt, run_id: id, work_key: id, parent_run_id: parent.id, previous_run_id: null, attempt_no: 1, state: active ? 'running' : 'completed', started, ended: active ? null : started + 1 });
        insert('delegated_runs', { run_id: id, parent_run_id: parent.id, title: `Recorded assignment ${index}` });
        insert('run_activity', { run_id: id, phase: 'step', phase_since: started, last_signal: started, last_evidence: null, stalled_steps: 0, step_label: 'Checking files', task_phase: active ? 'work' : 'review' });
      }
      db.prepare("UPDATE run_activity SET task_phase='review' WHERE run_id=?").run(parent.id); db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
    return { runId: parent.id, conversationId: parent.conversation_id, child: 'view-fixture-0' };
  });
  const team = page.getByRole('tab', { name: 'Team', exact: true }); if (!await team.isVisible()) await page.getByRole('button', { name: 'Team', exact: true }).click(); await team.click();
  await page.locator('.sp-team-phases li[aria-current="step"]').filter({ hasText: 'Work' }).waitFor();
  await page.locator('.sp-activity-summary').filter({ hasText: 'Work in progress' }).waitFor();
  assert.equal(await page.locator('.sp-activity-other').count(), 0, 'Worker assignments must not appear as separate independent-task badges.');
  const snapshot = await page.evaluate(id => fetch(`/api/runs/${id}/activity`).then(response => response.json()), ids.runId);
  assert.equal(snapshot.activity.totalRuns, 72); assert.equal(snapshot.nodes.length, 64); assert.equal(snapshot.activity.activeRuns, 2);
  assert.ok(snapshot.nodes.some(node => node.id === ids.child));
  const card = page.locator('[data-bot-id="review-fixture"]'); await card.waitFor(); assert.equal(await card.count(), 1);
  await card.click(); await page.getByRole('button', { name: 'Hide details', exact: false }).click();
  assert.equal(await page.getByRole('button', { name: 'Show details', exact: false }).getAttribute('aria-expanded'), 'false');
  await capture('whole-family-work.png');
  await app.evaluate((_electron, id) => globalThis.sparkChatDb.prepare("UPDATE run_activity SET task_phase='review' WHERE run_id=?").run(id), ids.child);
  await page.locator('.sp-team-phases li[aria-current="step"]').filter({ hasText: 'Review' }).waitFor();
  await page.locator('.sp-activity-summary').filter({ hasText: 'Reviewing results' }).waitFor();
  assert.equal(await card.count(), 1); await capture('whole-family-review.png');
  proof.checks.fullFamilyPhaseAndOneCard = true; proof.checks.detailsCollapse = true;
  await app.evaluate((_electron, id) => { const db = globalThis.sparkChatDb; db.prepare("UPDATE runs SET status='completed',ended=? WHERE id=?").run(Date.now(), id); db.prepare("UPDATE task_attempts SET state='completed',ended=? WHERE run_id=?").run(Date.now(), id); }, ids.child);
  const steering = 'Keep this queued instruction after the renderer reload.';
  await input.fill(steering); await input.press('Enter');
  await page.waitForFunction(async ({ conversationId, steering }) => (await (await fetch(`/api/chat/queue?conversationId=${conversationId}`)).json()).queued.some(item => item.content === steering), { conversationId: ids.conversationId, steering });
  await page.reload(); await page.locator(`[data-conversation-id="${ids.conversationId}"] .sp-rail-item`).click();
  assert.ok(await page.evaluate(async ({ conversationId, steering }) => (await (await fetch(`/api/chat/queue?conversationId=${conversationId}`)).json()).queued.some(item => item.content === steering), { conversationId: ids.conversationId, steering }));
  reply(held, { content: 'Hello.' }); held = null;
  await page.getByText('Queued instruction received.', { exact: false }).waitFor();
  await page.waitForFunction(async id => { const data = await (await fetch(`/api/conversations/${id}`)).json(); return data.runs.every(run => run.status !== 'running'); }, ids.conversationId);
  const saved = await page.evaluate(id => fetch(`/api/conversations/${id}`).then(response => response.json()), ids.conversationId);
  assert.equal(saved.messages.filter(message => message.role === 'user' && message.content === steering).length, 1);
  proof.checks.queueReloadDeliveredOnce = true;
  const latestRun = saved.runs.at(-1); assert.notEqual(latestRun.id, ids.runId);
  const currentActivity = await page.evaluate(id => fetch(`/api/runs/${id}/activity`).then(response => response.json()), latestRun.id);
  assert.equal(currentActivity.activity.totalRuns, 1, 'The continuation is a new attempt, not the previous family history.');
  await card.waitFor({ state: 'detached' });
  await page.locator('.sp-team-phases li[aria-current="step"]').filter({ hasText: 'Done' }).waitFor();
  proof.checks.fastContinuationUsesLatestTeamAttempt = true;
  await app.evaluate(({ BrowserWindow }) => {
    globalThis.__sparkChatOpenFile = async path => {
      const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, nodeIntegration: false, contextIsolation: true } });
      globalThis.__relayArtifactWindow = window; await window.loadFile(path); return '';
    };
  });
  const link = page.getByRole('button', { name: 'Open index.html in default app', exact: true }).filter({ hasText: 'Open preview' });
  await link.click();
  let artifact;
  const openedUntil = Date.now() + 10000;
  while (!(artifact = app.windows().find(window => window.url().startsWith('file:')))) { if (Date.now() > openedUntil) throw new Error('HTML did not open'); await new Promise(resolve => setTimeout(resolve, 50)); }
  await artifact.getByRole('heading', { name: 'Relay delivery check' }).waitFor();
  assert.equal(await artifact.locator('body').getAttribute('data-rendered'), 'yes');
  await artifact.getByRole('button', { name: 'Try interaction' }).click(); await artifact.getByRole('button', { name: 'Clicked' }).waitFor();
  const artifactPng = await app.evaluate(async () => (await globalThis.__relayArtifactWindow.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'));
  writeFileSync(join(output, 'website-rendered.png'), Buffer.from(artifactPng, 'base64'));
  proof.checks.htmlLinkRendersInteractiveWebsite = true;
  await capture('queue-result-and-html-delivery.png');
  // Use exactly the live-driver request helper against the real perimeter and
  // Stop route. No JSON object or Content-Type is attached to this POST.
  holdNext = true;
  await input.fill('Wait for my next instruction.'); await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const stopDeadline = Date.now() + 20000;
  while (!held) { if (Date.now() > stopDeadline) throw new Error('Stop fixture did not reach its model transport'); await new Promise(resolve => setTimeout(resolve, 50)); }
  const stopping = await app.evaluate((_electron, id) => globalThis.sparkChatDb.prepare("SELECT id FROM runs WHERE conversation_id=? AND status='running' ORDER BY rowid DESC LIMIT 1").get(id), ids.conversationId);
  assert.ok(stopping?.id);
  const stopped = await browserJsonApi(page, `/api/runs/${stopping.id}/stop`, undefined, 'POST');
  assert.ok(stopped.run.cancel_requested !== null);
  await page.waitForFunction(async id => (await (await fetch(`/api/runs/${id}/activity`)).json()).activity.status === 'stopped', stopping.id);
  held.destroy(); held = null;
  proof.checks.bodylessStopThroughRealRoute = true;
  // Explicit persisted receipt fixtures exercise presentation only. They are
  // not claims that a model ran these checks or that an artifact was accepted.
  proof.seededReceiptFixtures = true;
  const coverageChats = await app.evaluate((_electron, baseId) => {
    const db = globalThis.sparkChatDb, base = db.prepare('SELECT * FROM runs WHERE id=?').get(baseId);
    const chat = db.prepare('SELECT * FROM conversations WHERE id=?').get(base.conversation_id);
    const messages = db.prepare("SELECT * FROM messages WHERE run_id=? AND role IN ('user','assistant') ORDER BY created").all(baseId);
    const insert = (table, row) => { const keys = Object.keys(row); db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(key => row[key])); };
    const names = ['Coverage missing fixture', 'Coverage complete fixture'];
    const output = [];
    for (const [index, title] of names.entries()) {
      const complete = index === 1, id = `coverage-ui-${index}`, runId = `coverage-ui-run-${index}`, now = Date.now() + index;
      const results = [0, 1].map(number => ({ check: { kind: 'command', target: `fixture-command-${number}`, description: `Recorded UI check ${number + 1}` }, passed: true, detail: 'Recorded UI fixture: check passed', evidence: null }));
      const requirements = [0, 1].map(acceptanceIndex => ({ acceptanceIndex, requirement: `UI requirement ${acceptanceIndex + 1}`,
        ...(complete ? { kind: 'behavior' } : {}), checkIndexes: complete ? [acceptanceIndex] : [],
        status: complete ? 'covered' : 'unverified', detail: complete ? 'All linked checks passed.' : 'No coverage declared.' }));
      const receipt = { ...JSON.parse(base.receipt), status: complete ? 'completed' : 'needs_review', contract: null,
        changes: [], commands: [], sources: [], failures: [], viewed: [], artifacts: [], codingWorkers: [],
        verification: { passed: complete, checksPassed: true, checkedAt: now, results, acceptanceCoverage: { version: complete ? 1 : null,
          complete, requirements, errors: complete ? [] : ['Acceptance coverage is not mapped.'] } } };
      insert('conversations', { ...chat, id, title, created: now, updated: now });
      insert('runs', { ...base, id: runId, conversation_id: id, status: receipt.status, started: now, ended: now + 1,
        error: '', receipt: JSON.stringify(receipt), cancel_requested: null });
      for (const [number, message] of messages.entries()) insert('messages', { ...message, id: `${runId}-message-${number}`,
        conversation_id: id, run_id: runId, created: now + number, content: `${title}: ${message.role === 'user' ? 'show the recorded verification' : 'Receipt display fixture.'}` });
      output.push({ id, complete });
    }
    return output;
  }, latestRun.id);
  await page.reload();
  for (const fixture of coverageChats) {
    await page.locator(`[data-conversation-id="${fixture.id}"] .sp-rail-item`).click();
    const receipt = page.locator('.sp-receipt');
    await receipt.locator(':scope > summary').click();
    await receipt.getByText(/2\/2 checks passed/).waitFor();
    const coverage = receipt.locator('details.sp-verification-notes');
    await coverage.locator(':scope > summary').filter({ hasText: fixture.complete ? 'Requirement checks · 2/2' : 'Requirement checks · 0/2 · Not mapped' }).waitFor();
    assert.equal(await coverage.evaluate(element => element.open), !fixture.complete, 'Missing coverage is expanded; passing coverage starts collapsed');
    assert.equal(await page.getByText('Checks failed', { exact: true }).count(), 0, 'All executed checks passed; an unmapped requirement must not be called a failed check');
    if (!fixture.complete) {
      await page.getByText('Requirements not verified', { exact: true }).waitFor();
      await receipt.getByText(/Requirement coverage incomplete/).waitFor();
      assert.equal(await coverage.locator('li').filter({ hasText: 'No coverage declared.' }).count(), 2);
    } else {
      await coverage.locator(':scope > summary').click();
      assert.equal(await coverage.locator('li').filter({ hasText: 'All linked checks passed.' }).count(), 2);
    }
    await capture(fixture.complete ? 'coverage-complete-receipt.png' : 'coverage-gap-receipt.png');
  }
  proof.checks.requirementCoverageDistinctFromCheckResults = true;
  assert.equal(proof.errors.length, 0); proof.passed = true;
} catch (error) { proof.error = error.stack || String(error); process.exitCode = 1; }
finally { writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2) + '\n'); await app?.close(); await provider.close(); }
console.log(JSON.stringify({ passed: proof.passed, proof: join(output, 'proof.json'), error: proof.error }));
