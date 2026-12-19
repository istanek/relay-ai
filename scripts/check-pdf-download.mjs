// Replay a completed, real PDF response in production Electron, using only that
// run's final message and a byte-for-byte PDF copy. No provider or route mocks.
// node --experimental-strip-types --import ./tests/register.mjs scripts/check-pdf-download.mjs <stage> <source.db> <run-id> <source.pdf>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import { createCanvas } from '@napi-rs/canvas';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
import { selectBot } from './bot-menu-driver.mjs';

assert.ok(process.argv[2] && process.argv[3] && process.argv[4] && process.argv[5], 'Pass stage, source database, completed run id and PDF path.');
const root = dirname(dirname(fileURLToPath(import.meta.url))), stage = resolve(process.argv[2]);
const sourceDatabase = resolve(process.argv[3]), runId = process.argv[4], sourcePdf = resolve(process.argv[5]);
const build = process.env.SPARK_BUILD_DIR || '.next-evidence';
assert.equal(existsSync(join(stage, '.env.local')), false, 'Use an isolated stage without personal configuration.');
const output = join(root, 'tests/.tmp', `pdf-download-${Date.now()}`), profile = join(output, 'profile'), workspace = join(output, 'workspace');
for (const path of [profile, workspace]) mkdirSync(path, { recursive: true });
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const originalHash = hash(sourcePdf), source = new DatabaseSync(sourceDatabase, { readOnly: true });
let run, message, userMessage, conversation, bot;
try {
  // Only the requested run and final PDF answer. No settings, credentials, avatars or unrelated chats.
  run = source.prepare("SELECT id,conversation_id,status,workspace,endpoint,model,started,ended,error,stats FROM runs WHERE id=?").get(runId);
  assert.equal(run?.status, 'completed');
  bot = source.prepare("SELECT json_extract(bot_snapshot,'$.id') id,json_extract(bot_snapshot,'$.name') name FROM runs WHERE id=? AND json_valid(bot_snapshot)").get(runId);
  conversation = source.prepare('SELECT id,title,model,endpoint,created,updated,bot_id FROM conversations WHERE id=?').get(run.conversation_id);
  message = source.prepare("SELECT id,conversation_id,role,content,created,run_id,state FROM messages WHERE run_id=? AND role='assistant' AND content LIKE '%.pdf)%' ORDER BY rowid DESC LIMIT 1").get(runId);
  userMessage = source.prepare("SELECT id,conversation_id,role,content,created,run_id,state FROM messages WHERE run_id=? AND role='user' ORDER BY rowid ASC LIMIT 1").get(runId);
  assert.ok(message); assert.ok(userMessage); assert.ok(bot?.id && bot?.name);
} finally { source.close(); }
const path = relative(run.workspace, sourcePdf).replaceAll('\\', '/');
assert.ok(path && !path.startsWith('..') && !isAbsolute(path));
assert.ok(message.content.includes(path), 'The real answer links the supplied PDF.');
const destination = join(workspace, path); mkdirSync(dirname(destination), { recursive: true }); copyFileSync(sourcePdf, destination);
const proof = { actualElectron: true, realRecordedRun: runId, sourceMessageId: message.id,
  providerInference: false, routeMocks: false, originalProfileModified: false,
  provenance: 'Final answer and completed run copied from the reported incident; only its workspace path is remapped to an isolated byte-identical PDF copy.',
  originalPdfSha256: originalHash, bytes: readFileSync(sourcePdf).length,
  buildId: readFileSync(join(stage, build, 'BUILD_ID'), 'utf8').trim(), checks: {}, passed: false };
let app, page;
const until = async (read, label) => { const end = Date.now() + 20000; while (Date.now() < end) { const value = await read(); if (value) return value; await new Promise(done => setTimeout(done, 100)); } throw new Error(`Timed out: ${label}`); };
try {
  const bytes = readFileSync(destination);
  assert.match(bytes.subarray(0, 10).toString('ascii'), /^%PDF-1\.3/);
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true });
  const pdf = await loadingTask.promise;
  assert.equal(pdf.numPages, 1);
  const first = await pdf.getPage(1), viewport = first.getViewport({ scale: 1.2 });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height)), context = canvas.getContext('2d');
  context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height);
  await first.render({ canvasContext: context, viewport, intent: 'print' }).promise;
  writeFileSync(join(output, 'actual-pdf-page.png'), canvas.toBuffer('image/png'));
  proof.checks.pdfParsedAndRendered = { pages: pdf.numPages, widthPoints: first.view[2], heightPoints: first.view[3] };
  await loadingTask.destroy();

  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile,
    SPARK_CHAT_DB: join(profile, 'spark-chat.db'), SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'),
    SPARK_AGENT_HOME: join(profile, 'agent'), SPARK_LOG_DIR: join(profile, 'logs'), AGENT_WORKSPACE: workspace,
    AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', OBSIDIAN_VAULT: '',
    TYPESAFE_ENABLED: 'false', REDUCER_ENDPOINT: '', REDUCER_MODEL: '', X_SEARCH_ENDPOINT: '', IMAGE_GENERATOR_ENDPOINT: '',
    LLAMA_MODEL_DIRS: join(output, 'no-models'), LLM_ENDPOINTS: 'unconfigured', LLM_UNCONFIGURED_URL: 'http://127.0.0.1:9/v1', LLM_UNCONFIGURED_TYPE: 'openai', LLM_MODEL: '' });
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key]; Object.assign(process.env, env);
  const { db, closeDb } = await import('../lib/storage/db.ts');
  const { bots } = await import('../lib/team/bots.ts');
  const allBots = bots(), matching = allBots.find(item => item.id === bot.id);
  if (!matching) {
    const replayBot = { ...(allBots.find(item => item.name === bot.name) || allBots[0]), id: bot.id, name: bot.name, endpoint: '', model: '', teammates: [] };
    db().prepare("INSERT INTO settings(key,value) VALUES('bot_profiles',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify([...allBots.filter(item => item.name !== bot.name), replayBot]));
  }
  const identity = JSON.stringify({ id: bot.id, name: bot.name, avatar: 'P', color: '#a78bfa' });
  const insert = (table, row) => { const keys = Object.keys(row); db().prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(key => row[key])); };
  insert('conversations', { ...conversation, bot_id: bot.id });
  insert('runs', { ...run, workspace, bot_snapshot: identity });
  insert('messages', userMessage);
  insert('messages', { ...message, bot_snapshot: identity });
  closeDb();
  app = await _electron.launch({ executablePath: join(stage, 'node_modules/electron/dist/electron.exe'), args: [join(stage, 'electron/main.js')], cwd: launchFolder(join(output, 'launch')), env, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(20000);
  await app.evaluate(({ BrowserWindow }) => { for (const window of BrowserWindow.getAllWindows()) if (window.webContents.getURL().startsWith('http')) { window.unmaximize(); window.setContentSize(1400, 900); } });
  const errors = [], pdfTextRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { const url = new URL(request.url()); if (url.pathname === '/api/workspace' && /\.pdf$/i.test(url.searchParams.get('file') || '')) pdfTextRequests.push(request.url()); });
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  await selectBot(page, bot.name);
  await page.locator(`[data-conversation-id="${conversation.id}"] .sp-rail-item`).click();
  const link = page.getByRole('link', { name: 'Stáhnout PDF pro tisk', exact: true });
  await link.waitFor();
  assert.equal(await link.getAttribute('download'), basename(sourcePdf));
  const download = async (locator, name) => {
    const target = join(output, name);
    await app.evaluate(({ BrowserWindow }, path) => {
      globalThis.pdfDownload = { status: 'waiting' };
      const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http'));
      window.webContents.session.once('will-download', (_event, item) => {
        item.setSavePath(path);
        globalThis.pdfDownload = { status: 'started', filename: item.getFilename(), mime: item.getMimeType(), disposition: item.getContentDisposition() };
        item.once('done', (_event, state) => { globalThis.pdfDownload.status = state; });
      });
    }, target);
    await locator.click();
    const result = await until(async () => { const state = await app.evaluate(() => globalThis.pdfDownload); return ['completed', 'cancelled', 'interrupted'].includes(state.status) && state; }, 'actual browser PDF download');
    assert.equal(result.status, 'completed'); assert.equal(result.filename, basename(sourcePdf)); assert.equal(result.mime, 'application/pdf');
    assert.match(result.disposition, /^attachment;/);
    assert.equal(hash(target), originalHash);
    return { ...result, sha256: hash(target) };
  };
  proof.checks.chatDownload = await download(link, 'chat-download.pdf');
  assert.equal(await page.getByRole('region', { name: 'Code content', exact: true }).count(), 0);
  await page.reload(); await selectBot(page, bot.name);
  await page.locator(`[data-conversation-id="${conversation.id}"] .sp-rail-item`).click();
  proof.checks.downloadAfterReload = await download(page.getByRole('link', { name: 'Stáhnout PDF pro tisk', exact: true }), 'after-reload.pdf');
  await page.getByRole('button', { name: /^Working folder: / }).click();
  await page.getByRole('menuitem', { name: 'Show files', exact: true }).click();
  // 2026-12-19: the redesign of 3.3.0 made Workspace a region of the task panel's Files tab (app/WorkspaceBrowser.tsx:66,
  // app/TaskPanel.tsx:67-69); it was a dialog with a preview pane of its own (0e29acb:app/WorkspaceBrowser.tsx). Its
  // entries are the buttons of its list. The folder trail above the list now holds a button for the root and for each
  // folder already entered (app/WorkspaceBrowser.tsx:67-71, 79-87), so an entry is looked for in the list alone.
  const browser = page.getByRole('region', { name: 'Workspace', exact: true }), entries = browser.locator('.sp-explorer-list');
  for (const folder of path.split('/').slice(0, -1)) await entries.getByRole('button', { name: new RegExp(folder) }).click();
  await entries.getByRole('button', { name: new RegExp(basename(sourcePdf).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).click();
  // 2026-12-19: choosing a file opens it in the reader, which takes the explorer's place in the same tab
  // (app/WorkspaceBrowser.tsx:83-84, app/TaskPanel.tsx:70-72), as in scripts/ui-smoke.mjs and scripts/ui-code-review.mjs.
  // The explorer's own preview and its "Open preview" button are gone, so that step is NOT FOLLOWED: there is nothing
  // to press between the two. The Download PDF link, which was read in that preview first and again in the panel after
  // "Open preview", is read once, in the reader; the absence of a text <pre>, which was read in that preview only, is
  // read in the reader as well. A PDF's reader is the region "PDF details" (app/ArtifactPreview.tsx:44); it was
  // "PDF document".
  const reader = page.getByRole('complementary', { name: 'Code review', exact: true });
  const document = reader.getByRole('region', { name: 'PDF details', exact: true });
  await document.getByRole('link', { name: 'Download PDF', exact: true }).waitFor();
  assert.equal(await reader.locator('pre').count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Edit file', exact: true }).count(), 0);
  assert.equal(await page.getByRole('region', { name: 'Code content', exact: true }).count(), 0);
  proof.checks.documentDownload = await download(document.getByRole('link', { name: 'Download PDF', exact: true }), 'document-download.pdf');
  assert.deepEqual(pdfTextRequests, []); proof.checks.noPdfTextReadsOrEditor = true;
  await page.screenshot({ path: join(output, 'pdf-document-panel.png') });
  assert.deepEqual(errors, []); proof.checks.rendererErrors = errors;
  const completed = new DatabaseSync(join(profile, 'spark-chat.db'), { readOnly: true });
  try { assert.equal(completed.prepare('SELECT count(*) n FROM runs').get().n, 1); assert.equal(completed.prepare('SELECT count(*) n FROM messages').get().n, 2); } finally { completed.close(); }
  proof.checks.noNewRunsOrMessages = true; proof.passed = true;
} catch (error) { proof.error = error.stack || String(error); process.exitCode = 1; }
finally {
  if (page && !proof.passed) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
  if (app) await app.close().catch(() => {});
  assert.equal(hash(sourcePdf), originalHash, 'The original user PDF remains byte-identical.');
  assert.equal(hash(destination), originalHash, 'Viewing and downloading never edits the PDF.');
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify({ passed: proof.passed, proof: join(output, 'proof.json'), error: proof.error }));
}
