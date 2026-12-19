// Opt-in genuine model + desktop test. The only external edit is to our own
// fixture after the model's real read. No seeded assistant/tool replies or routes.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { appWindow, buildDirectory, launchFolder } from '../tests/helpers.mjs';

assert.equal(process.env.SPARK_LIVE_HTML_CONFLICT, '1', 'Explicit live HTML conflict opt-in required.');
const root = dirname(dirname(fileURLToPath(import.meta.url)));
assert.equal(existsSync(join(root, '.env.local')), false, 'Use an isolated build snapshot without provider fallback configuration.');
const modelUrl = process.env.SPARK_LIVE_MODEL_URL, model = process.env.SPARK_LIVE_MODEL;
assert.ok(modelUrl && model, 'Choose the actual test model and endpoint explicitly.');
assert.ok(['127.0.0.1', 'localhost', '100.89.157.29'].includes(new URL(modelUrl).hostname), 'Use only the authorized local test server.');
const output = join(root, 'tests/.tmp', `live-html-conflict-${Date.now()}`), profile = join(output, 'profile'), workspace = join(output, 'workspace');
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
const originalPath = join(workspace, 'index.html');
const original = '<!doctype html><html><head><title>Earlier page</title></head><body><h1>Earlier page</h1></body></html>';
const external = '<!doctype html><html><head><title>External version</title></head><body><h1>External edit that must survive</h1></body></html>';
const hash = text => createHash('sha256').update(text).digest('hex');
writeFileSync(originalPath, original);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:SPARK_|LLM_|LLAMA_|OLLAMA_|AGENT_|OBSIDIAN_|TYPESAFE_|SEARCH_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_|GOOGLE_|MCP_|HF_|HUGGING|NEXT_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i.test(key)) delete env[key];
Object.assign(env, { NODE_ENV: 'production', SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'test.db'), SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'),
  SPARK_AGENT_HOME: join(profile, 'agent'), SPARK_LOG_DIR: join(profile, 'logs'), AGENT_WORKSPACE: workspace, SPARK_BUILD_DIR: buildDirectory(root, '.next-check'),
  AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false', LLAMA_MODEL_DIRS: join(output, 'no-managed-models'), LLM_ENDPOINTS: 'actual', LLM_ACTUAL_URL: modelUrl,
  LLM_ACTUAL_TYPE: process.env.SPARK_LIVE_MODEL_TYPE || 'openai', LLM_ACTUAL_MODEL: model, LLM_MODEL: model, IMAGE_GENERATOR_ENDPOINT: '', TYPESAFE_ENABLED: 'false',
  SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', OBSIDIAN_VAULT: '', REDUCER_ENDPOINT: '', REDUCER_MODEL: '', X_SEARCH_ENDPOINT: '' });
const launcher = join(output, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron'); app.on('browser-window-created',(_event,window)=>{window.show=()=>{};window.showInactive=()=>{};window.webContents.setBackgroundThrottling(false);}); import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
const { _electron } = process.env.SPARK_PLAYWRIGHT_MODULE ? await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href) : await import('playwright');
const prompt = `Stay with this bot; do not delegate. Redesign the existing index.html into a small self-contained Night Desk page. Read index.html once first and use its full SHA-256 in expected_hash when writing the complete replacement with write_file. Before writing, record the original task contract with these exact structured checks: file_exists index.html; file_contains index.html with expected "Night Desk v2"; file_contains index.html with expected 'id="count"'; file_contains index.html with expected 'id="increment"'. Do not add command checks or weaken these criteria. The new complete HTML must have a heading Night Desk v2, a visible counter initially 0 in id="count", and a button id="increment" whose JavaScript adds one to the counter on each click. Include simple inline CSS, no external resources, no images, and no other files. If a stale-write conflict requires a new sibling version, preserve the changed original, follow the tool's actual returned path and keep the original criteria. Run verify_task and state the actual output path and what was verified. Do not claim the original was overwritten when a sibling was created.`;
const proof = { actualElectron: true, actualModel: model, providerMocks: false, seededAssistantOrToolMessages: false, installedProfileTouched: false,
  build: env.SPARK_BUILD_DIR, buildId: readFileSync(join(env.SPARK_BUILD_DIR, 'BUILD_ID'), 'utf8').trim(),
  invocation: 'trusted renderer real chat API followed by actual UI inspection', profile, workspace, started: Date.now(), externalEdit: null, run: null, checks: {}, passed: false };
let app, page, runId;
try {
  app = await _electron.launch({ executablePath: join(root, 'node_modules/electron/dist/electron.exe'), args: [launcher], cwd: launchFolder(profile), env, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(20000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
  const api = (path, body) => page.evaluate(async ({ path, body }) => {
    const response = await fetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`Live API ${path}: HTTP ${response.status}`); return response.json();
  }, { path, body });
  const settings = await api('/api/agent-settings');
  await api('/api/agent-settings', { ...settings.settings, revision: settings.revision, typeSafeEnabled: false, maxTaskRequests: 24, maxRounds: 14, maxRunSeconds: 240,
    contextTokens: 32768, maxOutputTokens: 3072, approvalMode: 'auto', reducerEndpoint: '', reducerModel: '' });
  const bots = (await api('/api/bots')).bots, spark = bots.find(bot => bot.id === 'spark');
  await api('/api/bots', { ...spark, endpoint: 'actual', model, handoffs: false, tools: ['read_file', 'write_file', 'set_task_contract', 'verify_task'] });
  const { conversation } = await api('/api/conversations', { title: 'Real HTML version conflict', bot_id: 'spark' });
  // 2026-12-19: since the redesign of 3.3.0 a history row has two direct buttons, the chat itself (.sp-rail-item,
  // app/ChatHistory.tsx:75) and "Actions for <title>" (.rs-more, app/ChatHistory.tsx:83), where the chat was its only
  // one (0e29acb:app/page.tsx). The chat is the one opened, here and after the run below.
  const chat = page.locator(`[data-conversation-id="${conversation.id}"] .sp-rail-item`);
  await page.reload(); await chat.click();
  // A trusted renderer request exercises the real API/server lifecycle. Read
  // observations below are from the real DB, never fabricated model responses.
  await page.evaluate(({ conversationId, content, model }) => {
    window.__htmlConflictRequest = { done: false };
    void fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ conversationId, message: { content, attachments: [] }, endpoint: 'actual', model, keepCurrentBot: true }) })
      .then(async response => { const text = await response.text(); window.__htmlConflictRequest = { done: true, status: response.status, stream: text }; })
      .catch(error => { window.__htmlConflictRequest = { done: true, error: error.message }; });
  }, { conversationId: conversation.id, content: prompt, model });
  const deadline = Date.now() + 280000;
  for (;;) {
    const state = await app.evaluate((_electron, conversationId) => {
      const db = globalThis.sparkChatDb;
      const run = db.prepare('SELECT id,status,started,ended,error,receipt FROM runs WHERE conversation_id=? ORDER BY started DESC LIMIT 1').get(conversationId);
      const tools = run ? db.prepare("SELECT id,name,state,content,created FROM messages WHERE run_id=? AND role='tool' ORDER BY created").all(run.id) : [];
      return { run, tools };
    }, conversation.id);
    if (state.run) runId = state.run.id;
    else {
      const request = await page.evaluate(() => window.__htmlConflictRequest);
      assert.ok(!request?.error, request?.error);
      if (request?.done) assert.equal(request.status, 200, request.stream);
    }
    if (!proof.externalEdit) {
      const read = state.tools.find(row => row.name === 'read_file' && row.state === 'done');
      if (read) {
        const value = JSON.parse(read.content.replace(/^@@obs:[^\n]+@@\n/, ''));
        assert.equal(value.path, 'index.html'); assert.equal(value.sha256, hash(original));
        writeFileSync(originalPath, external);
        proof.externalEdit = { afterRealReadMessage: read.id, at: Date.now(), beforeSha256: hash(original), afterSha256: hash(external) };
        console.log('Injected isolated external file change after the model read.');
      }
    }
    if (state.run && state.run.status !== 'running') {
      proof.run = { ...state.run, receipt: state.run.receipt ? JSON.parse(state.run.receipt) : null, tools: state.tools };
      break;
    }
    assert.ok(Date.now() < deadline, 'The bounded genuine task did not finish.');
    await page.waitForTimeout(75);
  }
  assert.ok(proof.externalEdit, 'The real model must have read the existing file.');
  assert.equal(readFileSync(originalPath, 'utf8'), external, 'The externally changed original must survive exactly.');
  proof.checks.originalPreserved = true;
  const results = proof.run.tools.filter(row => row.name === 'write_file' && row.state === 'done')
    .map(row => JSON.parse(row.content.replace(/^@@obs:[^\n]+@@\n/, '')));
  const version = results.find(result => result.versionCreated === true && result.originalPath === 'index.html');
  assert.ok(version, 'The real model must exercise stale-write sibling fallback, not bypass it with shell or another path.');
  assert.equal(version.path, 'index-v2.html'); assert.equal(version.originalPreserved, true);
  const actual = readFileSync(join(workspace, version.path), 'utf8'); assert.equal(hash(actual), version.sha256);
  for (const expected of ['Night Desk v2', 'id="count"', 'id="increment"']) assert.ok(actual.includes(expected), expected);
  proof.checks.actualSibling = { path: version.path, sha256: version.sha256, bytes: Buffer.byteLength(actual) };
  assert.equal(proof.run.status, 'completed', proof.run.error);
  assert.equal(proof.run.receipt.verification?.passed, true, 'Only real verification can pass.');
  const sourceChecks = proof.run.receipt.verification.results.filter(result => result.evidence?.declaredTarget === 'index.html' && result.evidence?.path === version.path);
  assert.equal(sourceChecks.length, 4); assert.ok(sourceChecks.every(result => result.passed));
  assert.ok(proof.run.receipt.contract.checks.every(check => check.target === 'index.html'), 'Verification must not rewrite the original contract.');
  proof.checks.structuredAcceptancePassed = sourceChecks;
  await page.reload(); await chat.click();
  const artifact = page.getByRole('button', { name: `Review ${version.path}`, exact: true }).first();
  await artifact.waitFor(); await artifact.click();
  const review = page.getByRole('complementary', { name: 'Code review', exact: true }); await review.waitFor();
  await review.getByRole('button', { name: 'Current file', exact: true }).click();
  assert.ok((await page.getByRole('region', { name: 'Code content', exact: true }).innerText()).includes('Night Desk v2'));
  proof.checks.siblingVisibleInActualUI = true;
  const fileUrl = pathToFileURL(join(workspace, version.path)).href;
  const nextWindow = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }) => {
    const window = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
    // Playwright attaches after navigation; an untouched blank BrowserWindow
    // does not emit its observed window event. Keep the content load below so
    // pageerror is registered before any generated JavaScript runs.
    void window.loadURL('about:blank');
  });
  const browser = await nextWindow;
  const browserErrors = []; browser.on('pageerror', error => browserErrors.push(error.message));
  await browser.goto(fileUrl);
  await browser.getByRole('heading', { name: 'Night Desk v2', exact: true }).waitFor();
  assert.equal((await browser.locator('#count').innerText()).trim(), '0');
  await browser.locator('#increment').click(); await browser.locator('#increment').click();
  assert.equal((await browser.locator('#count').innerText()).trim(), '2');
  assert.deepEqual(browserErrors, []); proof.checks.actualBrowserCounter = true;
  assert.deepEqual(errors, []); proof.checks.noRendererErrors = true;
  proof.passed = true;
} catch (error) { proof.error = error.stack || String(error); throw error; }
finally {
  if (!proof.passed && page && runId) await page.evaluate(async id => {
    await fetch(`/api/runs/${encodeURIComponent(id)}/stop`, { method: 'POST' });
  }, runId).catch(() => {});
  proof.finished = Date.now(); writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
  await app?.close(); console.log(JSON.stringify({ passed: proof.passed, proof: join(output, 'proof.json') }));
}
