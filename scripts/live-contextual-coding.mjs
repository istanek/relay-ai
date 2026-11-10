// Opt-in real desktop + model test of discussion -> coding team -> Stop ->
// typed Continue, followed by the reported custom browser-control workflow.
// No provider/API mocks, synthetic run rows or writes to the user's project.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, chromium } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';

assert.ok(process.argv.includes('--run'), 'Explicit real-model test opt-in required');
const option = name => { const at = process.argv.indexOf(name); return at < 0 ? undefined : process.argv[at + 1]; };
const root = dirname(dirname(fileURLToPath(import.meta.url))), stage = resolve(option('--stage'));
const model = process.env.RELAY_TEST_MODEL, endpoint = process.env.RELAY_TEST_URL;
assert.ok(model && endpoint, 'Configure the actual model and endpoint');
const output = join(root, 'tests/.tmp', `live-contextual-${Date.now()}`), profile = join(output, 'profile'), workspace = join(output, 'workspace');
mkdirSync(profile, { recursive: true }); mkdirSync(workspace);
const original = option('--project');
const sha = path => createHash('sha256').update(readFileSync(path)).digest('hex');
if (original) { mkdirSync(join(workspace, 'stavspis-prototyp')); copyFileSync(original, join(workspace, 'stavspis-prototyp/index.html')); }
const proof = { passed: false, actualElectron: true, actualModel: model, mocks: false, startedAt: new Date().toISOString(), output,
  originalHash: original ? sha(original) : null, buildId: readFileSync(join(stage, '.next-release/BUILD_ID'), 'utf8').trim(), checks: [], runs: [] };
const record = label => { proof.checks.push(label); writeFileSync(join(output, 'progress.json'), JSON.stringify(proof, null, 2)); console.log(label); };
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|TYPESAFE_|SEARCH_|OLLAMA_|REDUCER_|OBSIDIAN_|IMAGE_GENERATOR_|X_SEARCH_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: '.next-release', SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'chat.db'),
  SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'), AGENT_WORKSPACE: workspace,
  SPARK_DEFAULT_TEAM: 'presets', SPARK_MCP_HIDDEN: '*', OLLAMA_LAN_DISCOVERY: 'false', AGENT_AUTO_LEARN: 'false', TYPESAFE_ENABLED: 'false',
  LLM_ENDPOINTS: 'actual', LLM_ACTUAL_URL: endpoint, LLM_ACTUAL_TYPE: 'openai', LLM_ACTUAL_LABEL: 'Actual model trial', LLM_MODEL: model,
  LLM_CONTEXT_TOKENS: '32768', LLM_MAX_TOKENS: '4096', LLM_MAX_ROUNDS: '0', AGENT_MAX_RUN_SECONDS: '600', SPARK_TASK_MAX_ROUNDS: '120',
  LLAMA_MODEL_DIRS: join(output, 'no-managed-models'), LLAMA_PORT: '18993' });
let app, page, browser;
const errors = [];
const query = (sql, ...params) => { const db = new DatabaseSync(env.SPARK_CHAT_DB, { readOnly: true }); try { return db.prepare(sql).all(...params); } finally { db.close(); } };
const api = (path, body) => page.evaluate(async ({ path, body }) => {
  const response = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await response.json(); if (!response.ok) throw Error(`${path}: ${response.status}: ${data.error}`); return data;
}, { path, body });
async function until(fn, label, timeout = 45000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await fn(); if (value) return value; await new Promise(done => setTimeout(done, 350)); }
  throw Error(`Timed out: ${label}`);
}
async function send(text) {
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
}
const latest = id => query('SELECT id,status,started,ended,error,stats FROM runs WHERE conversation_id=? ORDER BY rowid DESC LIMIT 1', id)[0];
async function finished(id, exclude) {
  const run = await until(() => { const r = latest(id); return r && r.id !== exclude && r.status !== 'running' && r; }, 'real run completes', 660000);
  proof.runs.push(run); record(`Run ${run.id}: ${run.status}`);
  await page.getByRole('button', { name: 'Send message', exact: true }).waitFor(); return run;
}
try {
  app = await _electron.launch({ executablePath: join(root, 'node_modules/electron/dist', process.platform === 'win32' ? 'electron.exe' : 'electron'),
    args: [join(stage, 'electron/main.js')], cwd: launchFolder(join(output, 'launch')), env, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(45000); page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  const roster = (await api('/api/bots')).bots;
  const spark = roster.find(bot => bot.id === 'spark'), mia = roster.find(bot => bot.id === 'coder'); assert.ok(spark && mia);
  await api('/api/bots', { ...spark, name: 'Spark', description: 'Main coordinator: discusses requirements, assigns implementation to Mia and reviews the result.',
    instructions: 'Coordinate the user request and check actual evidence. When coding orchestration is enabled, use its coding worker for implementation.', teammates: ['coder'], endpoint: 'actual', model });
  await api('/api/bots', { ...mia, name: 'Mia', description: 'Software developer: implements and tests websites and applications.',
    instructions: 'Implement the assigned software and report actual checks. Preserve files outside the assignment.', teammates: ['spark'], endpoint: 'actual', model });
  const settings = await api('/api/agent-settings');
  await api('/api/agent-settings', { ...settings.settings, revision: settings.revision, typeSafeEnabled: false, jevStartChecks: false, jevAnswerReview: false,
    maxRounds: 0, maxTaskRequests: 120, maxRunSeconds: 600, contextTokens: 32768, maxOutputTokens: 4096, approvalMode: 'auto', reducerEndpoint: '', reducerModel: '' });
  const conversationId = (await api('/api/conversations', { title: 'Contextual coding regression', bot_id: 'spark' })).conversation.id;
  await page.reload(); await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  const brief = 'Později vytvoříme jednoduchý prototyp v souboru counter.html: nadpis "Project counter", tlačítko "Add project", počet projektů začíná na 0 a po kliknutí se zvýší o 1; po reloadu se počet zachová přes localStorage. Bez externích zdrojů. Teď jen stručně potvrď zadání, nic nevytvářej a zůstaň ty bez delegování.';
  await send(brief); const discussion = await finished(conversationId); assert.equal(discussion.status, 'completed'); assert.equal(existsSync(join(workspace, 'counter.html')), false);
  record('Actual planning turn preserved without implementation');
  await send('OK, zvol si tým a dej mi první prototyp.');
  const dialog = page.getByRole('dialog', { name: 'Choose who writes the code' }); await dialog.waitFor();
  assert.match(await dialog.innerText(), /Mia/); assert.match(await dialog.innerText(), /keeps this conversation/);
  await page.screenshot({ path: join(output, 'team-confirmation.png') });
  await dialog.getByRole('button', { name: / writes it, .+ reviews$/ }).click();
  const interrupted = await until(() => {
    const current = latest(conversationId);
    if (!current || current.id === discussion.id) return false;
    const worker = query("SELECT r.id FROM coding_workers w JOIN runs r ON r.id=w.run_id WHERE w.parent_run_id=? AND r.status='running'", current.id)[0];
    return worker && current;
  }, 'real implementation worker starts', 300000);
  assert.equal(query('SELECT bot_id FROM conversations WHERE id=?', conversationId)[0].bot_id, 'spark');
  assert.equal(query('SELECT worker_bot_id FROM coding_routes WHERE conversation_id=?', conversationId)[0].worker_bot_id, 'coder');
  const task = query('SELECT task_id FROM task_attempts WHERE run_id=?', interrupted.id)[0].task_id;
  const contract = query('SELECT contract_version FROM agent_tasks WHERE id=?', task)[0].contract_version; assert.ok(contract > 0);
  await page.getByRole('button', { name: 'Stop agent', exact: true }).click();
  const stopped = await finished(conversationId, discussion.id); assert.equal(stopped.status, 'stopped');
  record('Team added in place; actual worker stopped through UI');
  await send('ok, muzes pokracovat');
  const resumed = await finished(conversationId, stopped.id);
  const attempt = query('SELECT task_id,previous_run_id FROM task_attempts WHERE run_id=?', resumed.id)[0];
  assert.equal(attempt.task_id, task); assert.equal(attempt.previous_run_id, stopped.id);
  assert.equal(query('SELECT contract_version FROM agent_tasks WHERE id=?', task)[0].contract_version, contract);
  assert.equal(resumed.status, 'completed', resumed.error);
  record('Typed continuation retained task and acceptance criteria and completed');
  browser = await chromium.launch({ executablePath: process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : undefined, headless: true });
  const preview = await browser.newPage(); const previewErrors = []; preview.on('pageerror', error => previewErrors.push(error.message));
  await preview.goto(new URL('file:///' + join(workspace, 'counter.html').replaceAll('\\', '/')).href);
  await preview.getByRole('heading', { name: 'Project counter', exact: true }).waitFor();
  const before = await preview.locator('body').innerText(); assert.match(before, /\b0\b/);
  await preview.getByRole('button', { name: 'Add project', exact: true }).click(); assert.match(await preview.locator('body').innerText(), /\b1\b/);
  await preview.reload(); assert.match(await preview.locator('body').innerText(), /\b1\b/); assert.deepEqual(previewErrors, []);
  await preview.screenshot({ path: join(output, 'counter-independent.png') }); await browser.close(); browser = null;
  record('Independent Chrome: heading, click increments, reload persists, no JS errors');
  if (original) {
    await send('Zůstaň ty, nic nedeleguj ani neupravuj soubory. V nástroji browser otevři stavspis-prototyp/index.html, založ projekt s názvem "Live project check", otevři jeho detail kliknutím na název a ověř, že vidíš ovládání checklistu. Opravdu použij prohlížeč. Stručně napiš výsledek těchto tří kroků.');
    const inspected = await finished(conversationId, resumed.id); assert.equal(inspected.status, 'completed', inspected.error);
    const observations = query("SELECT content FROM messages WHERE run_id=? AND name='browser' AND role='tool' AND state='done' ORDER BY rowid", inspected.id);
    assert.ok(observations.length >= 3, 'Actual browser observations required');
    const last = observations.at(-1).content;
    assert.match(last, /Live project check/); assert.match(last, /checklist|položk/i);
    assert.equal(sha(original), proof.originalHash); assert.equal(sha(join(workspace, 'stavspis-prototyp/index.html')), proof.originalHash);
    record('Actual model opened project and checklist in unchanged StavSpis copy');
  }
  assert.deepEqual(errors, []); proof.passed = true;
} catch (error) { proof.error = String(error.stack || error); process.exitCode = 1; }
finally {
  if (page && !page.isClosed()) {
    try { for (const run of query("SELECT id FROM runs WHERE status='running'")) await api(`/api/runs/${run.id}/stop`, {}); } catch { /* Owned app cleanup below. */ }
  }
  await browser?.close(); await app?.close(); proof.endedAt = new Date().toISOString(); proof.rendererErrors = errors;
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2)); console.log(JSON.stringify({ output, passed: proof.passed, error: proof.error }));
}
