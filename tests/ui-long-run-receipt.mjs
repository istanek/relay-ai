// Render an archived REAL isolated test run in Electron. No seeded messages,
// mocked provider, model request, or modification of the source database.
// RELAY_RECEIPT_ARCHIVE=<completed soak.sqlite> SPARK_BUILD_DIR=<production build>
// node --experimental-strip-types --import ./tests/register.mjs tests/ui-long-run-receipt.mjs
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, launchFolder, tempWorkspace } from './helpers.mjs';

const root = process.cwd(), build = process.env.SPARK_BUILD_DIR;
assert.ok(build && existsSync(join(root, build, 'standalone', build, 'static')), 'Use a fully bundled production build.');
assert.ok(process.env.RELAY_RECEIPT_ARCHIVE, 'Supply the archived database of an isolated real-model test.');
const source = resolve(process.env.RELAY_RECEIPT_ARCHIVE);
const archived = new DatabaseSync(source, { readOnly: true });
let run, toolCount;
try {
  assert.equal(archived.prepare("SELECT count(*) AS count FROM runs WHERE status='running'").get().count, 0, 'Do not replay an unfinished run.');
  run = archived.prepare("SELECT id,conversation_id,status FROM runs ORDER BY started DESC,rowid DESC LIMIT 1").get();
  assert.equal(run?.status, 'completed');
  toolCount = archived.prepare("SELECT count(*) AS count FROM messages WHERE run_id=? AND role='tool'").get(run.id).count;
  assert.ok(toolCount >= 1000, 'Use the actual long-run record, not a small fixture.');
} finally { archived.close(); }

const temp = tempWorkspace(), profile = join(temp.path, 'profile'), database = join(temp.path, 'history.db');
copyFileSync(source, database);
const output = resolve(process.env.RELAY_RECEIPT_PROOF || join(root, 'tests/.tmp/long-run-receipt-proof.json'));
mkdirSync(resolve(output, '..'), { recursive: true });
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile,
  SPARK_CHAT_DB: database, SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_AGENT_HOME: join(temp.path, 'agent'),
  SPARK_LOG_DIR: join(temp.path, 'logs'), AGENT_WORKSPACE: join(temp.path, 'workspace'), AGENT_AUTO_LEARN: 'false',
  SPARK_DEFAULT_TEAM: 'presets', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', OLLAMA_LAN_DISCOVERY: 'false',
  LLAMA_MODEL_DIRS: join(temp.path, 'no-models'), LLAMA_PORT: '9', TYPESAFE_ENABLED: 'false',
  LLM_ENDPOINTS: 'unconfigured', LLM_UNCONFIGURED_URL: 'http://127.0.0.1:9/v1', LLM_UNCONFIGURED_TYPE: 'openai' });
const launcher = join(temp.path, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
const errors = [], measurements = [];
let app;
try {
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(profile), env });
  const page = await appWindow(app); page.setDefaultTimeout(20000);
  page.on('pageerror', error => errors.push(String(error)));
  page.on('request', request => {
    if (/\/api\/(chat|runs\/[^/]+\/(?:continue|resume))$/.test(new URL(request.url()).pathname)) errors.push(`Unexpected execution request: ${new URL(request.url()).pathname}`);
  });
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  await page.getByText('Finding models…', { exact: true }).waitFor({ state: 'hidden' });
  await page.locator(`.sp-rail-row[data-conversation-id="${run.conversation_id}"] .sp-rail-item`).click();
  const receipt = page.locator('details.sp-receipt').last(), summary = receipt.locator(':scope > summary');
  await summary.waitFor();
  const record = async state => measurements.push({ state, ...(await page.evaluate(() => ({ elements: document.querySelectorAll('*').length,
    toolRows: document.querySelectorAll('details.sp-receipt [aria-label="Tool history"] > li').length }))) });
  await record('initially-closed');
  assert.equal(await receipt.locator('ol[aria-label="Tool history"] li').count(), 0, 'Collapsed rows must be absent, not just hidden.');
  assert.equal(await receipt.locator('.sp-receipt-contract').count(), 0);
  await summary.click();
  const rows = receipt.locator('ol[aria-label="Tool history"] > li');
  await rows.first().waitFor();
  assert.equal(await rows.count(), toolCount, 'Every actual tool call remains accessible.');
  await record('expanded');
  const collapse = receipt.getByRole('button', { name: 'Collapse run details', exact: true });
  await collapse.click();
  await page.waitForFunction(() => !document.querySelector('details.sp-receipt:last-of-type')?.open);
  assert.equal(await rows.count(), 0, 'Collapsing must release all rendered rows.');
  assert.equal(await summary.evaluate(element => document.activeElement === element), true);
  await record('collapsed');
  await page.keyboard.press('Enter'); await rows.first().waitFor();
  assert.equal(await rows.count(), toolCount, 'Keyboard reopening restores the complete history.');
  await summary.click();
  await page.waitForFunction(() => document.querySelectorAll('details.sp-receipt [aria-label="Tool history"] > li').length === 0);
  // Notices and the composer remain outside the disclosure. Reload the actual
  // stored chat once more to catch a state-only pass that loses persisted rows.
  await page.reload();
  await page.locator(`.sp-rail-row[data-conversation-id="${run.conversation_id}"] .sp-rail-item`).click();
  await summary.waitFor();
  assert.equal(await rows.count(), 0);
  assert.equal(await page.getByRole('textbox', { name: 'Message', exact: true }).isEnabled(), true);
  const copied = new DatabaseSync(database, { readOnly: true });
  try {
    assert.equal(copied.prepare('SELECT status FROM runs WHERE id=?').get(run.id).status, 'completed');
    assert.equal(copied.prepare("SELECT count(*) AS count FROM messages WHERE run_id=? AND role='tool'").get(run.id).count, toolCount);
  } finally { copied.close(); }
  assert.deepEqual(errors, []);
  const proof = { passed: true, actualDesktop: true, archivedRealRun: run.id, build, toolCount, measurements, errors };
  writeFileSync(output, JSON.stringify(proof, null, 2)); console.log(JSON.stringify(proof));
} catch (error) {
  writeFileSync(output, JSON.stringify({ passed: false, archivedRealRun: run.id, measurements, errors, error: String(error) }, null, 2));
  throw error;
} finally { if (app) await app.close(); temp.cleanup(); }
