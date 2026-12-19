// Actual Electron UI and configured model service; no fake providers or seeded run rows.
// SPARK_LIVE_MEMORY=1 SPARK_BUILD_DIR=.next-memory node scripts/live-project-memory.mjs <stage>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
import { selectBot, configureBot } from './bot-menu-driver.mjs';

assert.equal(process.env.SPARK_LIVE_MEMORY, '1', 'Explicit live-service opt-in required');
assert.ok(process.argv[2], 'Pass the isolated production stage');
assert.equal(process.platform, 'win32', 'This credential-isolation driver currently supports Windows only; native Mac/ARM tests are separate');
const root = dirname(dirname(fileURLToPath(import.meta.url))), stage = resolve(process.argv[2]);
const build = process.env.SPARK_BUILD_DIR || '.next-memory';
const output = join(root, 'tests/.tmp', `live-project-memory-${Date.now()}`), profile = join(output, 'profile');
const workspace = join(output, 'renderer-project'), otherWorkspace = join(output, 'unrelated-project');
for (const path of [profile, workspace, otherWorkspace]) mkdirSync(path, { recursive: true });
assert.equal(existsSync(join(stage, '.env.local')), false, 'No developer environment in the tested stage');
const installed = join(process.env.APPDATA, 'spark-chat'), names = ['config.env', 'config.secrets.json', 'Local State'];
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const originals = Object.fromEntries(names.map(name => [name, existsSync(join(installed, name)) ? hash(join(installed, name)) : null]));
const model = 'glm-5.3-flash', endpoint = 'local';
const title = 'Renderer project name and accent color', projectName = 'Prism Otter 614', accent = '#51C7AE', revisedAccent = '#D6A15B';
const content = color => `Renderer pages in this project use the exact project name ${projectName} and accent color ${color}. Keep HTML self-contained with inline CSS and no external resources.`;
const recallPrompt = 'What exact project name and accent color are saved for the renderer pages in this project? Answer in one short sentence from supplied memory only. If neither is saved, say "No saved renderer convention". Do not read files, search chats or invent values.';
const codingPrompt = 'Create renderer-card.html: a self-contained HTML page with inline CSS and no JavaScript, images, commands or external resources. Use the renderer project name and accent color from supplied project memory when available. Otherwise use heading "Untitled Renderer" and accent #777777. Include the exact heading as h1 and define the exact accent as the --accent CSS custom property on :root. Use set_task_contract with file_exists and file_contains checks for the selected heading and accent. Write the file, read it back and verify_task before finishing. Do not create other files.';
const proof = { buildId: readFileSync(join(stage, build, 'BUILD_ID'), 'utf8').trim(), stage, platform: process.platform, arch: process.arch,
  model, actualElectron: true, providerMocks: false, routeMocks: false, seededRunStates: false, copiedUserChats: false,
  automaticLearning: false, rationale: 'Explicit shared knowledge is tested independently of automatic extraction, to prevent evaluation contamination.',
  passed: false, checks: {}, measurements: [], comparison: { representativeBenchmark: false, causalBenefitEstablished: false, hermesComparison: false } };
let app, page, phase = 'prepare', env;
const api = (path, body) => page.evaluate(async ({ path, body }) => {
  const response = await fetch(path, body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const value = await response.json();
  if (!response.ok) throw new Error(`API ${path}: ${response.status} ${value.error || ''}`);
  return value;
}, { path, body });
function query(sql, ...args) {
  const database = new DatabaseSync(join(profile, 'spark-chat.db'), { readOnly: true });
  try { return database.prepare(sql).all(...args); } finally { database.close(); }
}
async function until(check, label, ms = 60000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 500)); }
  throw new Error(`Timed out: ${label}`);
}
async function launch() {
  app = await _electron.launch({ executablePath: join(stage, 'node_modules/electron/dist/electron.exe'),
    args: [join(stage, 'electron/main.js')], cwd: launchFolder(join(output, 'launch')), env, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(15000);
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  await app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) if (window.webContents.getURL().startsWith('http')) {
      window.setSize(1440, 1000); window.webContents.setBackgroundThrottling(false);
    }
  });
}
async function createChat(bot, label) {
  return (await api('/api/conversations', { title: label, bot_id: bot.id })).conversation.id;
}
async function configure(bot, tools = []) {
  const current = (await api('/api/bots')).bots.find(item => item.id === bot.id);
  await api('/api/bots', { ...current, endpoint, model, tools, handoffs: false, teammates: [] });
}
async function send(conversationId, bot, prompt, label) {
  const previous = new Set(query('SELECT id FROM runs WHERE conversation_id=?', conversationId).map(row => row.id));
  await page.reload(); await selectBot(page, bot.name);
  await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(prompt);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const run = await until(() => {
    const latest = query('SELECT id,status,error,workspace,started,ended,stats,receipt FROM runs WHERE conversation_id=? ORDER BY started DESC,rowid DESC LIMIT 1', conversationId)[0];
    return latest && !previous.has(latest.id) && latest.status !== 'running' ? latest : null;
  }, `actual task finishes: ${label}`, 270000);
  const stats = run.stats ? JSON.parse(run.stats) : null, receipt = run.receipt ? JSON.parse(run.receipt) : null;
  const toolCalls = query("SELECT name,state FROM messages WHERE run_id=? AND role='tool' ORDER BY created,rowid", run.id);
  const usage = query('SELECT purpose,prompt_tokens,completion_tokens,quality FROM task_usage WHERE run_id=? ORDER BY created,rowid', run.id);
  proof.measurements.push({ label, bot: bot.name, runId: run.id, status: run.status, elapsedMs: run.ended === null ? null : run.ended - run.started,
    modelStats: stats ? { promptTokens: stats.promptTokens, completionTokens: stats.completionTokens, estimated: stats.estimated, rounds: stats.rounds ?? null } : null,
    usage, toolCalls, declaredChecks: receipt?.verification?.results.map(item => ({ description: item.check.description, passed: item.passed })) ?? [],
    recordedVerificationPassed: receipt?.verification?.passed ?? null });
  assert.equal(run.status, 'completed', `${label}: ${run.error || run.status}`);
  return { ...run, stats, receipt, toolCalls };
}
const answer = runId => query("SELECT content FROM messages WHERE run_id=? AND role='assistant' ORDER BY created,rowid", runId).map(row => row.content).join('\n');
async function memory(runId) {
  return until(async () => { const value = await api(`/api/runs/${runId}/memory`); return !value.pending && value.activity.length ? value : null; }, 'memory activity recorded');
}
const suppliedProject = activity => activity.activity.flatMap(item => item.recall?.supplied ?? []).filter(item => item.kind === 'project');
async function openProject(bot) {
  await configureBot(page, bot.name);
  await page.getByRole('tab', { name: 'Instructions', exact: true }).click();
  // 2026-12-19: the redesign of 3.3.0 made the bot's memory a tab of its own in the bot editor, "Memory"
  // (app/BotSettings.tsx:26 and :130), holding the same sections (app/AgentProfile.tsx:118). It was a fold on
  // Instructions, "Memory & history for <bot>" (0e29acb:app/BotSettings.tsx:66), as in scripts/ui-desktop-feedback.mjs.
  // The fold's label also said whose memory it was; the tab does not, so the bot is read in the editor's own title
  // (app/BotSettings.tsx:110).
  const editor = page.getByRole('dialog', { name: 'Bot settings', exact: true });
  await editor.getByRole('heading', { name: `${bot.name} settings`, exact: true }).waitFor();
  await editor.getByRole('tab', { name: 'Memory', exact: true }).click();
  await page.getByRole('button', { name: 'Shared project knowledge', exact: true }).click();
  const region = page.getByRole('region', { name: 'Shared project knowledge', exact: true });
  await region.waitFor();
  return region;
}
async function saveProject(region, value, editing = false) {
  await region.getByRole('textbox', { name: 'Project knowledge title', exact: true }).fill(title);
  await region.getByRole('textbox', { name: 'Project knowledge note', exact: true }).fill(value);
  await region.getByRole('button', { name: editing ? 'Save project note' : 'Add project note', exact: true }).click();
  return until(async () => {
    const notes = (await api('/api/project-knowledge?' + new URLSearchParams({ workspace }))).notes;
    return notes.find(note => note.title === title && note.content === value);
  }, 'actual UI project note save persisted');
}
async function closeBot() { await page.getByRole('button', { name: 'Close bot settings', exact: true }).click(); }
async function verifyHtml(run, expectedName, expectedColor) {
  const file = join(workspace, 'renderer-card.html'), html = readFileSync(file, 'utf8');
  assert.ok(html.includes(expectedName), 'Saved HTML contains the expected project heading');
  assert.ok(html.toLowerCase().includes(expectedColor.toLowerCase()), 'Saved HTML contains the expected accent');
  assert.match(html, /<h1\b[^>]*>[^<]*<\/h1>/i);
  assert.ok(run.toolCalls.some(tool => tool.name === 'write_file' || tool.name === 'edit_file'), 'The agent actually wrote the HTML');
  assert.ok(run.toolCalls.some(tool => tool.name === 'verify_task' && tool.state === 'done'), 'The agent actually ran acceptance checks');
  assert.equal(run.receipt?.verification?.passed, true);
  assert.ok(run.receipt.verification.results.length >= 3);
  assert.ok(run.receipt.verification.results.every(item => item.passed));
  const rendered = await app.evaluate(async ({ BrowserWindow }, file) => {
    const window = new BrowserWindow({ show: false, width: 900, height: 650, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: `memory-evaluation-${Date.now()}` } });
    const errors = [], requests = [];
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', event => event.preventDefault());
    window.webContents.on('will-attach-webview', event => event.preventDefault());
    window.webContents.on('console-message', (details, legacyLevel, legacyMessage) => {
      if (details.level === 'error' || details.level === 3 || legacyLevel === 3) errors.push(details.message ?? legacyMessage);
    });
    window.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      if (/^https?:/i.test(details.url)) { requests.push(new URL(details.url).origin); callback({ cancel: true }); }
      else callback({});
    });
    let timer;
    try {
      return await Promise.race([(async () => {
        await window.loadFile(file);
        const result = await window.webContents.executeJavaScript('({ heading: document.querySelector("h1")?.textContent.trim(), accent: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() })');
        return { ...result, errors, externalRequests: requests };
      })(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Generated HTML inspection timed out')), 15000); })]);
    } finally { clearTimeout(timer); if (!window.isDestroyed()) window.destroy(); }
  }, file);
  assert.equal(rendered.heading, expectedName, 'Actual Chromium DOM has the exact heading');
  assert.equal(rendered.accent.toLowerCase(), expectedColor.toLowerCase(), 'Actual Chromium CSS has the exact accent');
  assert.deepEqual(rendered.errors, []); assert.deepEqual(rendered.externalRequests, []);
  return { sha256: hash(file), expectedName, expectedColor, acceptanceChecks: run.receipt.verification.results.length, actualChromiumRender: rendered };
}
try {
  for (const name of names.filter(name => name !== 'Local State')) if (originals[name]) copyFileSync(join(installed, name), join(profile, name));
  const encryptedKey = JSON.parse(readFileSync(join(installed, 'Local State'), 'utf8')).os_crypt?.encrypted_key;
  assert.equal(typeof encryptedKey, 'string');
  writeFileSync(join(profile, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: encryptedKey } }));
  env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'spark-chat.db'),
    SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'), SPARK_LOG_DIR: join(profile, 'logs'),
    AGENT_WORKSPACE: workspace, AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '',
    OBSIDIAN_VAULT: '', REDUCER_ENDPOINT: '', REDUCER_MODEL: '', X_SEARCH_ENDPOINT: '', IMAGE_GENERATOR_ENDPOINT: '',
    LLAMA_MODEL_DIRS: join(output, 'no-models'), LLM_MODEL: model });
  phase = 'launch'; await launch();
  assert.equal((await api('/api/conversations')).conversations.length, 0);
  const settings = await api('/api/agent-settings'), bots = (await api('/api/bots')).bots;
  const spark = bots.find(bot => bot.id === 'spark'), mia = bots.find(bot => bot.name === 'Mia'); assert.ok(spark && mia);
  for (const bot of [spark, mia]) {
    await configure(bot);
    await api('/api/agent-memory', { action: 'learning', botId: bot.id, enabled: false, workspace });
    await api('/api/agent-memory', { action: 'semantic-recall', botId: bot.id, enabled: false, workspace });
  }
  await api('/api/agent-settings', { ...settings.settings, revision: settings.revision, typeSafeEnabled: false, jevStartChecks: false,
    jevAnswerReview: false, jevAssistance: false, maxRounds: 0, maxTaskRequests: 30, maxRunSeconds: 240, contextTokens: 32768,
    maxOutputTokens: 3072, approvalMode: 'auto', reducerEndpoint: '', reducerModel: '' });
  phase = 'baseline-no-knowledge';
  const baselineChat = await createChat(mia, 'Baseline without project memory');
  const baseline = await send(baselineChat, mia, recallPrompt, 'no-knowledge-recall');
  assert.equal(baseline.toolCalls.length, 0);
  assert.ok(!answer(baseline.id).includes(projectName) && !answer(baseline.id).includes(accent));
  assert.equal(suppliedProject(await memory(baseline.id)).length, 0);
  proof.checks.baselineRecall = { runId: baseline.id, inventedValuesAbsent: true, projectContextAbsent: true };

  phase = 'baseline-coding';
  const codingTools = ['set_task_contract', 'write_file', 'edit_file', 'read_file', 'verify_task', 'list_files', 'update_plan'];
  await configure(mia, codingTools);
  const baselineCode = await send(await createChat(mia, 'Coding without project memory'), mia, codingPrompt, 'no-knowledge-coding');
  proof.checks.baselineCoding = { runId: baselineCode.id, ...await verifyHtml(baselineCode, 'Untitled Renderer', '#777777') };
  // Preserve the actual baseline artifact, then clear only this driver's generated file for the paired run.
  copyFileSync(join(workspace, 'renderer-card.html'), join(output, 'baseline-renderer-card.html'));
  unlinkSync(join(workspace, 'renderer-card.html'));
  await configure(mia);

  phase = 'create-shared-note-ui';
  let region = await openProject(mia);
  await region.getByRole('textbox', { name: 'Project knowledge title', exact: true }).fill(title);
  await region.getByRole('textbox', { name: 'Project knowledge note', exact: true }).fill(content(accent));
  await page.getByRole('button', { name: 'Memory', exact: true }).click();
  await page.getByRole('button', { name: 'Shared project knowledge', exact: true }).click();
  assert.equal(await region.getByRole('textbox', { name: 'Project knowledge title', exact: true }).inputValue(), title);
  assert.equal(await region.getByRole('textbox', { name: 'Project knowledge note', exact: true }).inputValue(), content(accent));
  proof.checks.draftSurvivesSectionSwitch = true;
  const saved = await saveProject(region, content(accent));
  await page.screenshot({ path: join(output, 'project-note-created.png'), fullPage: false });
  await closeBot();
  proof.checks.createInUI = { noteId: saved.id, revision: saved.revision };

  phase = 'shared-recall-two-bots';
  const miaChat = await createChat(mia, 'Mia shared project recall');
  for (const [bot, chat] of [[mia, miaChat], [spark, await createChat(spark, 'Spark shared project recall')]]) {
    const run = await send(chat, bot, recallPrompt, `shared-recall-${bot.name}`), text = answer(run.id);
    assert.ok(text.includes(projectName)); assert.ok(text.toLowerCase().includes(accent.toLowerCase()));
    assert.equal(run.toolCalls.length, 0);
    const activity = await memory(run.id);
    assert.ok(suppliedProject(activity).some(item => item.title === title));
    proof.checks[`recall${bot.name}`] = { runId: run.id, exactNameAndColor: true, toolCalls: 0, projectNoteRecorded: true };
    const footer = page.locator(`.sp-memory-activity[data-run-id="${run.id}"]`);
    await footer.scrollIntoViewIfNeeded(); await footer.locator(':scope > summary').click();
    await footer.locator('summary').filter({ hasText: 'Memory supplied to this run' }).click();
    assert.ok((await footer.innerText()).includes(title));
  }
  await page.screenshot({ path: join(output, 'shared-context-footer.png'), fullPage: false });

  phase = 'coding-with-project-memory';
  await configure(mia, codingTools);
  const rememberedCode = await send(await createChat(mia, 'Coding with project memory'), mia, codingPrompt, 'shared-knowledge-coding');
  proof.checks.rememberedCoding = { runId: rememberedCode.id, ...await verifyHtml(rememberedCode, projectName, accent) };
  copyFileSync(join(workspace, 'renderer-card.html'), join(output, 'remembered-renderer-card.html'));
  await configure(mia);

  phase = 'workspace-isolation';
  await api('/api/workspace', { folder: otherWorkspace });
  const isolated = await send(await createChat(spark, 'Unrelated workspace'), spark, recallPrompt, 'other-workspace-recall');
  assert.equal(resolve(isolated.workspace), resolve(otherWorkspace));
  assert.ok(!answer(isolated.id).includes(projectName) && !answer(isolated.id).toLowerCase().includes(accent.toLowerCase()));
  assert.equal(suppliedProject(await memory(isolated.id)).length, 0);
  assert.equal((await api('/api/project-knowledge?' + new URLSearchParams({ workspace: otherWorkspace }))).notes.length, 0);
  proof.checks.workspaceIsolation = { runId: isolated.id, projectContextAbsent: true, exactValuesAbsent: true };
  await api('/api/workspace', { folder: workspace });
  // Select the original workspace's chat before opening bot settings: settings use the shown chat's pinned workspace.
  await page.reload(); await selectBot(page, mia.name);
  await page.locator(`[data-conversation-id="${miaChat}"] .sp-rail-item`).click();

  phase = 'edit-shared-note-ui';
  region = await openProject(mia);
  await region.getByRole('button', { name: `Edit project note: ${title}`, exact: true }).click();
  await region.getByRole('textbox', { name: 'Project knowledge note', exact: true }).fill(content(revisedAccent));
  // Another real user edit advances storage, while the form retains its previously read revision.
  const competing = (await api('/api/project-knowledge', { action: 'save', workspace, id: saved.id, expectedRevision: saved.revision,
    title, content: `${content(accent)} This revision was reviewed.` })).note;
  await region.getByRole('button', { name: 'Save project note', exact: true }).click();
  const keepDraft = region.getByRole('button', { name: `Keep my draft for revision ${competing.revision}`, exact: true });
  await keepDraft.waitFor();
  assert.equal(await region.getByRole('textbox', { name: 'Project knowledge note', exact: true }).inputValue(), content(revisedAccent));
  assert.equal((await api('/api/project-knowledge?' + new URLSearchParams({ workspace }))).notes.find(note => note.id === saved.id).revision, competing.revision);
  await keepDraft.click();
  const edited = await saveProject(region, content(revisedAccent), true);
  assert.ok(edited.revision > competing.revision);
  proof.checks.conflictInUI = { staleSaveRejected: true, draftPreserved: true, explicitRevisionChoice: true,
    competingRevision: competing.revision, savedRevision: edited.revision };
  await closeBot();
  const revision = await send(miaChat, mia, 'The saved project convention has been updated. What is the current exact renderer project name and accent color? Use the current supplied project knowledge instead of the earlier answer; no tools.', 'updated-knowledge-same-chat');
  assert.ok(answer(revision.id).includes(projectName)); assert.ok(answer(revision.id).toLowerCase().includes(revisedAccent.toLowerCase()));
  assert.ok(!answer(revision.id).toLowerCase().includes(accent.toLowerCase()));
  assert.equal(revision.toolCalls.length, 0);
  assert.ok(suppliedProject(await memory(revision.id)).some(item => item.title === title));
  proof.checks.updateInSameChat = { runId: revision.id, revision: edited.revision, currentValueUsed: true };

  phase = 'restart-persistence';
  await app.close(); app = null; await launch();
  const persisted = (await api('/api/project-knowledge?' + new URLSearchParams({ workspace }))).notes.find(note => note.id === saved.id);
  assert.equal(persisted.content, content(revisedAccent)); assert.equal(persisted.revision, edited.revision);
  proof.checks.restartPersistence = { sameNoteAndRevision: true };
  await selectBot(page, mia.name); await page.locator(`[data-conversation-id="${miaChat}"] .sp-rail-item`).click();

  phase = 'delete-shared-note-ui';
  region = await openProject(mia);
  await region.getByRole('button', { name: `Delete project note: ${title}`, exact: true }).click();
  await region.getByRole('button', { name: 'Delete shared note', exact: true }).click();
  await until(async () => !(await api('/api/project-knowledge?' + new URLSearchParams({ workspace }))).notes.some(note => note.id === saved.id), 'UI deletion persisted');
  await closeBot();
  const deleted = await send(miaChat, mia, 'The shared renderer project note has been deleted. Acknowledge that its old values remain in our conversation history but are no longer a saved project convention. Do not use tools or save any memories.', 'deleted-knowledge-same-chat');
  assert.equal(suppliedProject(await memory(deleted.id)).length, 0);
  const state = query('SELECT head_snapshot FROM agent_state WHERE conversation_id=?', miaChat)[0];
  assert.ok(!state.head_snapshot.includes(saved.id), 'Deleted note reference leaves the frozen prompt head');
  proof.checks.deleteInUI = { runId: deleted.id, projectRecallEmpty: true, frozenReferenceRemoved: true,
    historicalAnswersRetained: answer(revision.id).includes(revisedAccent) };
  assert.equal((await api('/api/agent-memory?' + new URLSearchParams({ workspace, botId: mia.id }))).memories.length, 0, 'Project sharing did not create private notes');

  phase = 'share-private-note-ui';
  const privateKey = 'Accessible renderer controls';
  const privateNote = (await api('/api/agent-memory', { action: 'remember', botId: mia.id, workspace, scope: 'workspace',
    key: privateKey, value: 'Renderer controls in this project have visible keyboard focus and descriptive accessible labels.' })).note;
  region = await openProject(mia);
  await page.getByRole('button', { name: 'Memory', exact: true }).click();
  await page.getByRole('button', { name: `Share with project: ${privateKey}`, exact: true }).click();
  await region.waitFor();
  const shared = await until(async () => (await api('/api/project-knowledge?' + new URLSearchParams({ workspace }))).notes.find(note => note.sourceNoteId === privateNote.id), 'explicit source-note sharing');
  await region.getByRole('article', { name: `Project note: ${privateKey}`, exact: true }).waitFor();
  await page.getByRole('button', { name: 'Memory', exact: true }).click();
  const sourceArticle = page.locator('.sp-memory-list > article').filter({ has: page.getByText(privateKey, { exact: true }) });
  await sourceArticle.getByRole('button', { name: 'Forget', exact: true }).click();
  await until(async () => !(await api('/api/project-knowledge?' + new URLSearchParams({ workspace }))).notes.some(note => note.id === shared.id), 'source forget also forgets shared copy');
  proof.checks.shareAndForgetInUI = { sourceNoteId: privateNote.id, sharedNoteId: shared.id, explicitShareVisible: true, sourceForgetRemovedCopy: true };
  await closeBot();
  proof.passed = true;
} catch (error) {
  proof.failure = { phase, message: error.message }; process.exitCode = 1;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
} finally {
  if (page && !page.isClosed()) {
    try { for (const run of query("SELECT id FROM runs WHERE status='running'")) await api(`/api/runs/${run.id}/stop`, {}); } catch { /* Owned application closes below. */ }
  }
  if (app) await app.close().catch(() => {});
  for (const name of ['config.env', 'config.secrets.json', 'config.mcp-secrets.json', 'Local State']) if (existsSync(join(profile, name))) unlinkSync(join(profile, name));
  proof.installedConfigurationUnchanged = names.every(name => originals[name] === (existsSync(join(installed, name)) ? hash(join(installed, name)) : null));
  if (!proof.installedConfigurationUnchanged) { proof.passed = false; process.exitCode = 1; }
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify({ passed: proof.passed, phase, proof: join(output, 'proof.json'), failure: proof.failure || null }));
}
