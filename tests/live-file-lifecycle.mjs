// Real Electron, local model, saved write history and filesystem changes.
// No provider/route stubs or fabricated run records.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync, backup } from 'node:sqlite';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, launchFolder, tempWorkspace } from './helpers.mjs';

const root = process.cwd(), build = process.env.SPARK_BUILD_DIR, output = process.env.RELAY_LIFECYCLE_LOG;
assert.ok(build && output, 'Select a production build and a private evidence file.');
const temp = tempWorkspace(), profile = join(temp.path, 'profile'), workspace = join(temp.path, 'workspace');
mkdirSync(workspace);
const slots = await (await fetch('http://127.0.0.1:8080/slots')).json();
assert.ok(slots.every(slot => !slot.is_processing), 'Do not compete with active local tasks.');
const model = (await (await fetch('http://127.0.0.1:8080/v1/models')).json()).data[0].id;
const launcher = join(temp.path, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile,
  SPARK_DEFAULT_TEAM: 'presets', SPARK_CHAT_DB: join(temp.path, 'history.db'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
  SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_LOG_DIR: join(temp.path, 'logs'), AGENT_WORKSPACE: workspace,
  OLLAMA_LAN_DISCOVERY: 'false', AGENT_AUTO_LEARN: 'false', SPARK_MCP_HIDDEN: '*', TYPESAFE_ENABLED: 'false',
  LLM_ENDPOINTS: 'localtest', LLM_LOCALTEST_URL: 'http://127.0.0.1:8080/v1', LLM_LOCALTEST_TYPE: 'openai',
  LLM_MODEL: model, LLM_ENABLE_THINKING: 'false', AGENT_MAX_RUN_SECONDS: '240' });
const report = { model, buildId: readFileSync(join(root, build, 'BUILD_ID'), 'utf8').trim(), requests: [], checks: {} };
let app, monitor;
try {
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(profile), env });
  const page = await appWindow(app);
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.pathname === '/api/workspace') report.requests.push({ file: url.searchParams.get('file'), status: response.status() });
  });
  await page.getByText('Finding models…', { exact: true }).waitFor({ state: 'hidden' });
  const conversation = await page.evaluate(async () => (await (await fetch('/api/conversations', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'File lifecycle desktop check', bot_id: 'spark' }) })).json()).conversation);
  await page.evaluate(body => { window.__lifecycle = fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.text()); }, {
    conversationId: conversation.id, endpoint: 'localtest', model,
    message: { content: 'Write a single file lifecycle.txt containing exactly "Recorded file content". Keep this file. No other work is needed.', attachments: [] },
  });
  monitor = new DatabaseSync(join(temp.path, 'history.db'), { readOnly: true });
  let run;
  const deadline = Date.now() + 300000;
  while (Date.now() < deadline) {
    run = monitor.prepare('SELECT * FROM runs WHERE conversation_id=? ORDER BY started DESC,rowid DESC LIMIT 1').get(conversation.id);
    if (run && run.status !== 'running') break;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  assert.equal(run?.status, 'completed'); report.runId = run.id;
  const path = join(workspace, 'lifecycle.txt'), saved = readFileSync(path, 'utf8');
  assert.equal(saved.trim(), 'Recorded file content');
  await page.reload();
  await page.locator(`.sp-rail-row[data-conversation-id="${conversation.id}"] .sp-rail-item`).click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
  // 2026-12-19: the redesign of 3.3.0 lists the files under an answer as rows of one block, .sp-result-files (fileRow
  // and RunFiles in app/RunReceiptView.tsx:30-36, 79-89); the group labelled "Changed files" is gone. The row's button
  // keeps its name, and the only file of a run is the row that leads the block, outside "N more files".
  await page.locator('.sp-result-files').getByRole('button', { name: 'Review lifecycle.txt', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Code review', exact: true });
  // 2026-12-19: since the redesign of 3.3.0 Refresh is in the reader's "More file actions" menu, a <details> that stays
  // closed until it is asked for (app/CodeReview.tsx:137-154); it stood in the toolbar. Opened and closed again as
  // fileAction in scripts/ui-code-review.mjs does it.
  const refreshFile = async () => {
    const menu = panel.locator('details.sp-reader-actions'), trigger = menu.getByLabel('More file actions', { exact: true });
    if (!await menu.evaluate(node => node.open)) await trigger.click();
    await menu.getByRole('button', { name: 'Refresh code file' }).click();
    if (await menu.evaluate(node => node.open)) await trigger.press('Escape');
  };
  await panel.getByRole('button', { name: 'Current file', exact: true }).click();
  await panel.getByRole('region', { name: 'Code content', exact: true }).waitFor();
  assert.ok((await panel.locator('.sp-review-source').innerText()).includes(saved.trim()));
  report.checks.existing = true;
  // An actual external deletion while the real recorded file is open, not a
  // mocked HTTP error or a constructed history row.
  unlinkSync(path);
  await refreshFile();
  await panel.getByText('This file is no longer in the workspace.', { exact: false }).waitFor();
  assert.equal(await panel.getByRole('alert').count(), 0);
  assert.equal(await panel.getByRole('button', { name: 'Edit file', exact: true }).isEnabled(), false);
  // 2026-12-19, NOT FOLLOWED, for the owner to decide: the redesign of 3.3.0 gives the missing-file notice a Try again
  // button of its own (app/CodeReview.tsx:157-159). Before it only a read error had one, and this line says a file
  // removed outside is not shown as that error. The assertion is left as main had it, so on a build of the redesign the
  // script stops here, before the checks of the recorded change and of the restored file below.
  assert.equal(await panel.getByRole('button', { name: 'Try again', exact: true }).count(), 0);
  report.checks.removed = true;
  await panel.getByRole('button', { name: 'Changes', exact: true }).click();
  await panel.getByRole('region', { name: 'File changes', exact: true }).waitFor();
  assert.ok((await panel.getByRole('region', { name: 'File changes', exact: true }).innerText()).includes(saved.trim()));
  report.checks.historyPreserved = true;
  await panel.getByRole('button', { name: 'Current file', exact: true }).click();
  await panel.getByText('This file is no longer in the workspace.', { exact: false }).waitFor();
  const capture = await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(window => /http:\/\/127\.0\.0\.1/.test(window.webContents.getURL()));
    // First capture wakes the hidden compositor; let its next paint reflect the
    // already-asserted DOM before storing the screenshot.
    await window.capturePage(undefined, { stayHidden: true, stayAwake: true });
    await new Promise(resolve => setTimeout(resolve, 150));
    return (await window.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64');
  });
  writeFileSync(`${output}.png`, Buffer.from(capture, 'base64'));
  writeFileSync(path, 'Restored file content');
  await refreshFile();
  await panel.locator('.sp-review-source').getByText('Restored file content', { exact: true }).waitFor();
  assert.equal(await panel.getByText('This file is no longer in the workspace.', { exact: false }).count(), 0);
  assert.equal(await panel.getByRole('button', { name: 'Edit file', exact: true }).isEnabled(), true);
  report.checks.restored = true;
  assert.equal(await page.getByRole('textbox', { name: 'Message', exact: true }).isEnabled(), true);
  report.checks.composerEnabled = true;
  assert.ok(report.requests.some(row => row.file === 'lifecycle.txt' && row.status === 404));
  assert.ok(!report.requests.some(row => row.status === 400 || row.status >= 500));
  report.passed = true;
} catch (error) { report.error = String(error); process.exitCode = 1; }
finally {
  if (monitor) { await backup(monitor, `${output}.sqlite`); monitor.close(); }
  if (app) await app.close().catch(() => {});
  writeFileSync(output, JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
  temp.cleanup();
}
