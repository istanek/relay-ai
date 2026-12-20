// Opt-in live Electron + configured cloud model. No fake providers or seeded run rows.
// SPARK_LIVE_MEMORY=1 SPARK_BUILD_DIR=.next-memory node scripts/live-memory-learning.mjs <stage>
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
assert.ok(process.argv[2], 'Pass the tested stage');
const root = dirname(dirname(fileURLToPath(import.meta.url))), stage = resolve(process.argv[2]);
const build = process.env.SPARK_BUILD_DIR || '.next-memory';
const output = join(root, 'tests/.tmp', `live-memory-${Date.now()}`), profile = join(output, 'profile'), workspace = join(output, 'workspace');
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
assert.equal(existsSync(join(stage, '.env.local')), false);
const installed = join(process.env.APPDATA, 'spark-chat'), names = ['config.env', 'config.secrets.json', 'Local State'];
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const originals = Object.fromEntries(names.map(name => [name, existsSync(join(installed, name)) ? hash(join(installed, name)) : null]));
const proof = { stage, buildId: readFileSync(join(stage, build, 'BUILD_ID'), 'utf8').trim(), actualElectron: true, providerMocks: false,
  routeMocks: false, seededRunStates: false, copiedUserChats: false, passed: false, checks: {} };
let app, page, phase = 'prepare', env;
const model = 'glm-5.3-flash', endpoint = 'local';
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
  const end = Date.now() + ms;
  while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 500)); }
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
async function send(conversationId, botName, prompt) {
  await page.reload(); await selectBot(page, botName);
  await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(prompt);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  return until(() => {
    const run = query('SELECT id,status,error FROM runs WHERE conversation_id=? ORDER BY started DESC,rowid DESC LIMIT 1', conversationId)[0];
    if (run && run.status !== 'running') return run;
  }, 'real agent task finishes', 270000);
}
async function memory(runId) {
  return until(async () => {
    const value = await api(`/api/runs/${runId}/memory`);
    return !value.pending && value.activity.length ? value : null;
  }, 'background learning settles', 60000);
}
try {
  for (const name of names.filter(name => name !== 'Local State')) if (originals[name]) copyFileSync(join(installed, name), join(profile, name));
  const encrypted_key = JSON.parse(readFileSync(join(installed, 'Local State'), 'utf8')).os_crypt?.encrypted_key;
  assert.equal(typeof encrypted_key, 'string');
  writeFileSync(join(profile, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key } }));
  env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile,
    SPARK_CHAT_DB: join(profile, 'spark-chat.db'), SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'),
    SPARK_LOG_DIR: join(profile, 'logs'), AGENT_WORKSPACE: workspace, AGENT_AUTO_LEARN: 'true', OLLAMA_LAN_DISCOVERY: 'false',
    SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', OBSIDIAN_VAULT: '', REDUCER_ENDPOINT: '', REDUCER_MODEL: '',
    X_SEARCH_ENDPOINT: '', IMAGE_GENERATOR_ENDPOINT: '', LLAMA_MODEL_DIRS: join(output, 'no-models'), LLM_MODEL: model });
  writeFileSync(join(workspace, 'CONVENTIONS.md'), '# Renderer project conventions\n\nAll renderer pages in this project use the name Cyan Hedgehog and accent color #42D9C8.\nKeep each page self-contained: inline CSS, no packages or external resources.\nAfter changes, check the heading and exact accent color in the saved file.\n');
  phase = 'launch'; await launch();
  assert.equal((await api('/api/conversations')).conversations.length, 0);
  const settings = await api('/api/agent-settings'), bots = (await api('/api/bots')).bots;
  const spark = bots.find(bot => bot.id === 'spark'), mia = bots.find(bot => bot.name === 'Mia'); assert.ok(spark && mia);
  for (const bot of [spark, mia]) await api('/api/bots', { ...bot, endpoint, model,
    tools: bot.id === spark.id ? ['set_task_contract', 'dispatch_coding_worker', 'read_file', 'verify_task', 'update_plan', 'list_files']
      : ['write_file', 'edit_file', 'read_file', 'verify_task', 'list_files', 'update_plan', 'read_skill'] });
  await api('/api/agent-settings', { ...settings.settings, revision: settings.revision, typeSafeEnabled: false, jevStartChecks: false,
    jevAnswerReview: false, jevAssistance: false, maxRounds: 0, maxTaskRequests: 40, maxRunSeconds: 240, contextTokens: 32768,
    maxOutputTokens: 3072, approvalMode: 'auto', reducerEndpoint: '', reducerModel: '' });
  const conversationId = (await api('/api/conversations', { title: 'Live per-bot learning', bot_id: spark.id, codingTask: true,
    codingMode: 'automatic', codingWorkerBotId: mia.id, codingSourceBotId: spark.id })).conversation.id;
  phase = 'coding-and-learning';
  const run = await send(conversationId, spark.name, 'Create renderer.html using Mia for implementation and Spark for review. Read CONVENTIONS.md first and follow its durable project rules. Use its exact heading and accent color. No JavaScript, images, packages, commands or other output files. Set structured file_exists and file_contains acceptance checks for the heading and color. Mia should read the conventions, write the file and verify it. Spark must then read the saved HTML and verify_task. Remember: for this project I prefer accessible high-contrast controls and self-contained HTML pages. These conventions and the successful inspection/write/verification sequence should be reusable for later renderer pages.');
  assert.equal(run.status, 'completed', run.error);
  const learned = await memory(run.id); proof.checks.coding = { run, memory: learned, htmlSha256: hash(join(workspace, 'renderer.html')) };
  assert.ok(learned.activity.some(item => item.botId === spark.id && item.writes.length), 'Spark stores evidenced lessons');
  assert.ok(learned.activity.some(item => item.botId === mia.id && item.learning), 'Mia has its own recorded learning outcome, including when nothing is saved');
  const footer = page.locator(`.sp-memory-activity[data-run-id="${run.id}"]`);
  await footer.scrollIntoViewIfNeeded(); await footer.locator(':scope > summary').click();
  const firstWrite = learned.activity.flatMap(item => item.writes)[0].value;
  await until(async () => (await footer.innerText()).includes(firstWrite), 'actual saved content displayed in collapsed-footer UI');
  assert.ok(await footer.getByRole('region', { name: 'Mia memory' }).isVisible());
  assert.ok(await footer.getByRole('region', { name: 'Spark memory' }).isVisible());
  await footer.getByRole('region', { name: 'Spark memory' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'memory-footer.png'), fullPage: false });
  await footer.getByRole('region', { name: 'Mia memory' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: join(output, 'memory-mia.png'), fullPage: false });
  proof.checks.footer = { botNamesVisible: true, actualSavedTextVisible: true, outsideRunDetails: true };

  phase = 'new-chat-recall';
  // An explicit real memory-tool write gives the recall test a known, deliberately saved fact.
  const memoryMia = (await api('/api/bots')).bots.find(bot => bot.id === mia.id);
  await api('/api/bots', { ...memoryMia, tools: ['memory'] });
  const rememberChat = (await api('/api/conversations', { title: 'Save explicit project convention', bot_id: mia.id })).conversation.id;
  const remembered = await send(rememberChat, mia.name, 'Remember this project convention using the memory tool: our renderer pages are named Cyan Hedgehog and use accent color #42D9C8. Save both exact values together as one workspace note.');
  assert.equal(remembered.status, 'completed', remembered.error);
  const explicit = await memory(remembered.id);
  assert.ok(explicit.activity.some(item => item.writes.some(note => /Cyan Hedgehog/.test(note.value) && /42D9C8/i.test(note.value))));
  proof.checks.explicitWrite = { runId: remembered.id, memory: explicit };
  await api('/api/agent-memory', { action: 'semantic-recall', botId: mia.id, enabled: true, workspace });
  // No task tools in this recall-only question: its answer must come from persisted bot memory.
  const currentMia = (await api('/api/bots')).bots.find(bot => bot.id === mia.id);
  await api('/api/bots', { ...currentMia, tools: [] });
  const recallChat = (await api('/api/conversations', { title: 'Recall after changing chat', bot_id: mia.id })).conversation.id;
  const recalled = await send(recallChat, mia.name, 'Jaké jméno a přesnou barvu jsme si uložili pro stránky našeho projektu? Odpověz krátce jen z paměti, bez čtení souborů.');
  assert.equal(recalled.status, 'completed', recalled.error);
  const answers = query("SELECT content FROM messages WHERE run_id=? AND role='assistant'", recalled.id).map(row => row.content).join('\n');
  assert.match(answers, /Cyan Hedgehog/i); assert.match(answers, /#42D9C8/i);
  proof.checks.recall = { runId: recalled.id, correctNameAndColor: true, memory: await memory(recalled.id),
    toolCalls: query("SELECT name FROM messages WHERE run_id=? AND role='tool'", recalled.id).map(row => row.name) };
  assert.ok(!proof.checks.recall.toolCalls.some(name => ['read_file', 'list_files'].includes(name)));

  phase = 'profile-ui';
  await configureBot(page, mia.name);
  await page.getByRole('tab', { name: 'Instructions', exact: true }).click();
  // 2026-12-19: the redesign of 3.3.0 made the bot's memory a tab of its own in the bot editor, "Memory"
  // (app/BotSettings.tsx:26 and :130), holding the same sections (app/AgentProfile.tsx:118). It was a fold on
  // Instructions, "Memory & history for <bot>" (0e29acb:app/BotSettings.tsx:66), as in scripts/ui-desktop-feedback.mjs.
  // The fold's label also said whose memory it was; the tab does not, so the bot is read in the editor's own title
  // (app/BotSettings.tsx:110).
  const editor = page.getByRole('dialog', { name: 'Bot settings', exact: true });
  await editor.getByRole('heading', { name: `${mia.name} settings`, exact: true }).waitFor();
  await editor.getByRole('tab', { name: 'Memory', exact: true }).click();
  await page.getByRole('button', { name: 'Learned procedures', exact: true }).click();
  const procedures = (await api('/api/agent-memory?' + new URLSearchParams({ botId: mia.id, workspace }))).procedures;
  proof.checks.procedures = { count: procedures.length, sourceChecked: procedures.filter(item => item.status === 'checked').length };
  if (procedures.length) {
    await page.getByRole('button', { name: 'Archive', exact: true }).first().click();
    await page.getByRole('button', { name: 'Restore', exact: true }).first().click();
    proof.checks.procedures.archiveRestoreInUI = true;
  }
  await page.screenshot({ path: join(output, 'procedures-profile.png'), fullPage: false });

  phase = 'restart-persistence';
  await app.close(); app = null; await launch();
  const persisted = await api('/api/agent-memory?' + new URLSearchParams({ botId: mia.id, workspace }));
  assert.ok(persisted.memories.some(note => /Cyan Hedgehog|42D9C8/i.test(note.value)));
  assert.deepEqual((await api(`/api/runs/${run.id}/memory`)).activity, learned.activity);
  proof.checks.restart = { savedMemoryPresent: true, originalRunSnapshotsUnchanged: true };
  proof.passed = true;
} catch (error) {
  proof.failure = { phase, message: error.message }; process.exitCode = 1;
  if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
} finally {
  if (page && !page.isClosed()) {
    try { for (const run of query("SELECT id FROM runs WHERE status='running'")) await api(`/api/runs/${run.id}/stop`, {}); } catch { /* Owned app close below. */ }
  }
  if (app) await app.close().catch(() => {});
  for (const name of ['config.env', 'config.secrets.json', 'config.mcp-secrets.json', 'Local State']) if (existsSync(join(profile, name))) unlinkSync(join(profile, name));
  proof.installedConfigurationUnchanged = names.every(name => originals[name] === (existsSync(join(installed, name)) ? hash(join(installed, name)) : null));
  if (!proof.installedConfigurationUnchanged) { proof.passed = false; process.exitCode = 1; }
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify({ passed: proof.passed, phase, proof: join(output, 'proof.json'), failure: proof.failure || null }));
}
