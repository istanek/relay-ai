import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, tempWorkspace, launchFolder, fakeProvider, reply } from './helpers.mjs';

// Real sidebar, confirmation, Undo and DELETE against disposable SQLite history.
const root = dirname(dirname(fileURLToPath(import.meta.url))), build = process.env.SPARK_BUILD_DIR;
if (!build) throw new Error('Set SPARK_BUILD_DIR to the production build to verify.');
const temp = tempWorkspace(), output = join(root, 'tests/.tmp/ui-worker-chat-delete');
mkdirSync(output, { recursive: true });
const provider = await fakeProvider((_body, response) => reply(response, { content: 'Unused fixture response.' }));
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_DEFAULT_TEAM: 'bundled', SPARK_BUILD_DIR: build,
  SPARK_CHAT_PROFILE: join(temp.path, 'profile'), SPARK_CHAT_DB: join(temp.path, 'test.db'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
  SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_LOG_DIR: join(temp.path, 'logs'), AGENT_WORKSPACE: join(temp.path, 'workspace'),
  OLLAMA_LAN_DISCOVERY: 'false', LLAMA_MODEL_DIRS: join(temp.path, 'no-models'), LLM_ENDPOINTS: 'fixture', LLM_FIXTURE_URL: provider.url,
  LLM_FIXTURE_TYPE: 'openai', LLM_MODEL: 'fixture', AGENT_AUTO_LEARN: 'false', TYPESAFE_ENABLED: 'false', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '' });
const launcher = join(temp.path, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
let app;
const errors = [], checks = [];
try {
  const seed = `
    import { addMessage, closeDb, createConversation, db, finishRun } from ${JSON.stringify(pathToFileURL(join(root, 'lib/db.ts')).href)};
    import { beginRun } from ${JSON.stringify(pathToFileURL(join(root, 'lib/runs.ts')).href)};
    const parent = createConversation('Keep parent task', 'spark');
    const main = beginRun(parent.id, process.env.AGENT_WORKSPACE, 'fixture', 'fixture');
    addMessage(parent.id, 'user', 'Keep the complete parent history.', { runId: main.run.id });
    const workers = ['reviewer', 'coder'].map(botId => {
      const chat = createConversation(botId === 'reviewer' ? 'Worker: Einstein analysis' : 'Worker: Picaso design', botId);
      const entry = beginRun(chat.id, process.env.AGENT_WORKSPACE, 'fixture', 'fixture', undefined, { parentRunId: main.run.id });
      db().prepare('INSERT INTO delegated_runs VALUES (?,?,?)').run(entry.run.id, main.run.id, chat.title);
      addMessage(chat.id, 'user', 'Read the supplied task.', { runId: entry.run.id });
      addMessage(chat.id, 'assistant', 'Keep recorded findings until explicitly deleted.', { runId: entry.run.id });
      finishRun(entry.run.id, 'completed'); entry.dispose(); return chat;
    });
    finishRun(main.run.id, 'completed'); main.dispose();
    const independent = createConversation(workers[0].title, 'reviewer');
    addMessage(independent.id, 'user', 'Independent chat with the same title.');
    console.log(JSON.stringify({ parent, workers, independent })); closeDb();
  `;
  const fixture = JSON.parse(execFileSync(process.execPath, ['--experimental-strip-types', '--import', pathToFileURL(join(root, 'tests/register.mjs')).href,
    '--input-type=module', '-e', seed], { cwd: temp.path, env, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(20000); page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  const selectBot = async name => {
    await page.getByRole('button', { name: /^Choose bot:/ }).click();
    await page.getByRole('region', { name: 'Your team', exact: true }).getByRole('button', { name, exact: true }).click();
  };
  const [einstein, picaso] = fixture.workers;
  const row = id => page.locator(`[data-conversation-id="${id}"]`);
  await selectBot('Picaso'); await row(picaso.id).waitFor();
  assert.equal(await row(picaso.id).getByRole('button', { name: `Delete ${picaso.title}`, exact: true }).count(), 1);
  assert.equal(await row(picaso.id).getByRole('button', { name: `Rename ${picaso.title}`, exact: true }).count(), 0);
  await selectBot('Einstein'); await row(einstein.id).waitFor();
  assert.equal(await row(fixture.independent.id).getByRole('button', { name: `Rename ${einstein.title}`, exact: true }).count(), 1);
  checks.push('both worker bots expose Delete; worker history stays read-only and independent chats keep Rename');
  await row(einstein.id).locator('button.sp-rail-item').click();
  await page.getByRole('region', { name: 'Delegated session', exact: true }).waitFor();
  const ask = async (header = false) => {
    if (header) await page.getByRole('button', { name: 'Delete worker chat', exact: true }).click();
    else {
      await row(einstein.id).hover();
      await row(einstein.id).getByRole('button', { name: `Delete ${einstein.title}`, exact: true }).click();
    }
    const dialog = page.getByRole('dialog', { name: 'Delete chat', exact: true }); await dialog.waitFor();
    await dialog.getByText(/The parent chat and other workers stay available/).waitFor(); return dialog;
  };
  let dialog = await ask(true);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click(); assert.equal(await row(einstein.id).count(), 1);
  dialog = await ask(); await dialog.getByRole('button', { name: 'Delete chat', exact: true }).click();
  await row(einstein.id).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Undo', exact: true }).click(); await row(einstein.id).waitFor();
  checks.push('worker-specific confirmation, Cancel and Undo preserve the chat');
  dialog = await ask();
  const deleted = page.waitForResponse(response => response.request().method() === 'DELETE' && new URL(response.url()).pathname === `/api/conversations/${einstein.id}`, { timeout: 25000 });
  await dialog.getByRole('button', { name: 'Delete chat', exact: true }).click();
  await page.mouse.move(300, 100); await page.getByRole('button', { name: 'New chat', exact: true }).focus();
  assert.equal((await deleted).status(), 200);
  const results = await page.evaluate(async ids => Promise.all(ids.map(async id => {
    const response = await fetch(`/api/conversations/${id}`); return { status: response.status, data: await response.json() };
  })), [einstein.id, fixture.parent.id, picaso.id, fixture.independent.id]);
  assert.deepEqual(results.map(result => result.status), [404, 200, 200, 200]);
  assert.equal(results[1].data.messages[0].content, 'Keep the complete parent history.');
  assert.equal(results[2].data.messages.at(-1).content, 'Keep recorded findings until explicitly deleted.');
  assert.equal(results[3].data.messages[0].content, 'Independent chat with the same title.');
  await page.reload(); await row(fixture.independent.id).waitFor(); assert.equal(await row(einstein.id).count(), 0);
  checks.push('confirmed deletion persists after reload and preserves parent, sibling and same-title independent chat');
  assert.deepEqual(errors, []);
  writeFileSync(join(output, 'proof.json'), JSON.stringify({ passed: true, checks, errors, personalProfileUsed: false }, null, 2));
  console.log('PASS ' + checks.join('; '));
} catch (error) {
  if (app) { const page = await appWindow(app); writeFileSync(join(output, 'failure.txt'), await page.locator('body').innerText()); }
  throw error;
} finally {
  if (app) await app.close();
  await provider.close(); temp.cleanup();
}
