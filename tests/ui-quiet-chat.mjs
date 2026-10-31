import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, tempWorkspace, launchFolder, fakeProvider, reply } from './helpers.mjs';

// Exercise real persisted history and panels without starting a task or touching a personal profile.
const root = dirname(dirname(fileURLToPath(import.meta.url))), build = process.env.SPARK_BUILD_DIR;
if (!build) throw new Error('Set SPARK_BUILD_DIR to the production build to verify.');
const temp = tempWorkspace(), output = join(root, 'tests/.tmp/ui-quiet-chat');
mkdirSync(output, { recursive: true });
const generationRequests = [];
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === 'GET') { response.writeHead(404); response.end('Fixture metadata unavailable'); return; }
  generationRequests.push(body); reply(response, { content: 'No task should be sent by this fixture.' });
});
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_DEFAULT_TEAM: 'bundled', SPARK_BUILD_DIR: build,
  SPARK_CHAT_PROFILE: join(temp.path, 'profile'), SPARK_CHAT_DB: join(temp.path, 'test.db'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
  SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_LOG_DIR: join(temp.path, 'logs'), AGENT_WORKSPACE: join(temp.path, 'workspace'),
  OLLAMA_LAN_DISCOVERY: 'false', LLAMA_MODEL_DIRS: join(temp.path, 'no-models'), LLAMA_PORT: new URL(provider.url).port,
  LLM_ENDPOINTS: 'fixture', LLM_FIXTURE_URL: provider.url, LLM_FIXTURE_TYPE: 'openai', LLM_MODEL: 'fixture',
  AGENT_AUTO_LEARN: 'false', TYPESAFE_ENABLED: 'false', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '' });
const launcher = join(temp.path, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
let app;
const errors = [], checks = [], taskRequests = [];
try {
  const seed = `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { createHash } from 'node:crypto';
    import { addMessage, closeDb, createConversation, finishRun, savePlan, saveReceipt } from ${JSON.stringify(pathToFileURL(join(root, 'lib/db.ts')).href)};
    import { beginRun } from ${JSON.stringify(pathToFileURL(join(root, 'lib/runs.ts')).href)};
    const workspace = process.env.AGENT_WORKSPACE;
    mkdirSync(workspace, { recursive: true });
    const content = '# Fixture notes\\n\\nThe saved artifact stays available.\\n';
    writeFileSync(join(workspace, 'notes.md'), content);
    const complete = createConversation('Quiet completed fixture', 'spark');
    const entry = beginRun(complete.id, workspace, 'fixture', 'fixture');
    const extra = { runId: entry.run.id, botSnapshot: entry.run.bot_snapshot };
    addMessage(complete.id, 'user', 'Summarize the fixture notes.', extra);
    addMessage(complete.id, 'assistant', 'Earlier fixture update.', { ...extra, toolCalls: JSON.stringify([
      { id: 'fixture-read', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'notes.md' }) } }
    ]) });
    addMessage(complete.id, 'tool', content, { ...extra, toolCallId: 'fixture-read', name: 'read_file', detail: 'Read the saved fixture notes.' });
    addMessage(complete.id, 'assistant', 'Final fixture answer.', extra);
    savePlan(complete.id, [{ step: 'Inspect fixture notes', status: 'completed' }, { step: 'Summarize the saved result', status: 'completed' }]);
    saveReceipt(entry.run.id, { status: 'completed', objective: 'Summarize the fixture notes.', userRequest: 'Summarize the fixture notes.', workspace,
      changes: [{ path: 'notes.md', sha256: createHash('sha256').update(content).digest('hex'), operation: 'write_file' }],
      commands: [], sources: [], failures: [], contract: null, verification: null, semanticReview: null, stats: null });
    finishRun(entry.run.id, 'completed'); entry.dispose();
    const failed = createConversation('Quiet failed fixture', 'spark');
    const failure = beginRun(failed.id, workspace, 'fixture', 'fixture');
    addMessage(failed.id, 'user', 'Show the recoverable fixture failure.', { runId: failure.run.id });
    addMessage(failed.id, 'assistant', 'The fixture could not finish.', { runId: failure.run.id, botSnapshot: failure.run.bot_snapshot });
    finishRun(failure.run.id, 'failed', 'Fixture verification failed.'); failure.dispose();
    const steered = createConversation('Quiet steering fixture', 'spark');
    const steering = beginRun(steered.id, workspace, 'fixture', 'fixture');
    const steeringExtra = { runId: steering.run.id, botSnapshot: steering.run.bot_snapshot };
    addMessage(steered.id, 'user', 'Start the steering fixture.', steeringExtra);
    addMessage(steered.id, 'assistant', 'First update before steering.', { ...steeringExtra, toolCalls: JSON.stringify([
      { id: 'steering-read', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'notes.md' }) } }
    ]) });
    addMessage(steered.id, 'tool', content, { ...steeringExtra, toolCallId: 'steering-read', name: 'read_file', detail: 'Read before steering.' });
    addMessage(steered.id, 'assistant', 'Latest update before steering.', steeringExtra);
    addMessage(steered.id, 'user', 'Adjust the fixture while it runs.', steeringExtra);
    addMessage(steered.id, 'assistant', 'Final answer after steering.', steeringExtra);
    finishRun(steering.run.id, 'completed'); steering.dispose();
    console.log(JSON.stringify({ completeId: complete.id, failedId: failed.id, steeredId: steered.id })); closeDb();
  `;
  const fixture = JSON.parse(execFileSync(process.execPath, ['--experimental-strip-types', '--import', pathToFileURL(join(root, 'tests/register.mjs')).href,
    '--input-type=module', '-e', seed], { cwd: temp.path, env, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(20000); page.on('pageerror', error => errors.push(error.message));
  // Hidden Electron windows need their compositor awakened for screenshots.
  // Capture only this fixture's web contents, without showing a desktop window.
  const capture = async name => {
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http'));
      await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    });
    await page.waitForTimeout(250);
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http'));
      return (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64');
    });
    writeFileSync(join(output, name), Buffer.from(png, 'base64'));
  };
  page.on('request', request => {
    if (request.method() !== 'POST') return;
    const path = new URL(request.url()).pathname;
    // Opening saved history claims any undelivered steering messages. The fixture has none;
    // a claim neither sends a prompt nor starts a run and is distinct from queue/interrupt.
    if (path === '/api/chat/queue' && request.postDataJSON()?.action === 'claim') return;
    if (/^\/api\/(?:chat(?:\/|$)|bots\/suggest$|conversations$)/.test(path)) taskRequests.push(request.url());
  });
  const row = id => page.locator(`.sp-rail-row[data-conversation-id="${id}"]`);
  await row(fixture.completeId).waitFor();
  await row(fixture.completeId).locator('button.sp-rail-item').click();
  const turn = page.locator('.sp-turn'), receipt = turn.locator('details.sp-receipt');
  const panel = page.getByRole('region', { name: 'Task workspace', exact: true });
  await turn.locator(':scope > .sp-bot-response').getByText('Final fixture answer.', { exact: true }).waitFor();
  assert.equal(await receipt.count(), 1);
  assert.equal(await receipt.locator(':scope > summary').innerText(), 'Details');
  assert.equal(await receipt.getAttribute('open'), null);
  assert.equal(await turn.getByText('Earlier fixture update.', { exact: true }).isVisible(), false);
  assert.equal(await turn.getByRole('heading', { name: 'Plan', exact: true }).isVisible(), false);
  assert.equal(await turn.getByRole('list', { name: 'Tool history', exact: true }).isVisible(), false);
  assert.equal(await turn.getByRole('button', { name: 'Review notes.md', exact: true }).isVisible(), false);
  assert.equal(await panel.count(), 0);
  assert.equal(await page.locator('.sp-team-open').getAttribute('aria-pressed'), 'false');
  await capture('default.png');
  checks.push('the latest answer is visible; one closed Details keeps earlier updates, plan, tools and changed files quiet');

  // The native summary is keyboard accessible and reveals all recorded activity in one step.
  await receipt.locator(':scope > summary').focus(); await page.keyboard.press('Enter');
  await receipt.getByText('Earlier fixture update.', { exact: true }).waitFor();
  await receipt.getByRole('heading', { name: 'Plan', exact: true }).waitFor();
  await receipt.getByText('Inspect fixture notes', { exact: true }).waitFor();
  await receipt.getByRole('list', { name: 'Tool history', exact: true }).waitFor();
  await receipt.getByRole('button', { name: 'Review notes.md', exact: true }).waitFor();
  assert.equal(await panel.count(), 0);
  await capture('details-open.png');
  assert.equal(await receipt.locator(':scope > summary').evaluate(summary => {
    const stream = summary.closest('.sp-stream');
    if (!stream) return false;
    const bounds = summary.getBoundingClientRect(), viewport = stream.getBoundingClientRect();
    return bounds.top >= viewport.top && bounds.bottom <= viewport.bottom;
  }), true, 'Opening Details immediately after loading a chat must keep its summary in the stream viewport.');
  await receipt.locator(':scope > summary').click();
  await receipt.getByRole('list', { name: 'Tool history', exact: true }).waitFor({ state: 'hidden' });
  await turn.locator(':scope > .sp-bot-response').getByText('Final fixture answer.', { exact: true }).waitFor();
  checks.push('keyboard opening Details reveals the earlier update, plan, tool history and file; closing preserves the answer');

  await page.locator('.sp-team-open').click(); await panel.waitFor();
  assert.equal(await panel.getByRole('tab', { name: 'Team', exact: true }).getAttribute('aria-selected'), 'true');
  // The automatic artifact preview was cached without opening the workspace.
  const codeTab = panel.getByRole('tab', { name: /^Code & files/ });
  await codeTab.locator('[aria-label="Content available"]').waitFor();
  await codeTab.click(); await panel.getByText('The saved artifact stays available.', { exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Close task panel', exact: true }).click();
  await panel.waitFor({ state: 'detached' });
  await page.locator('.sp-team-open').click(); await panel.waitFor();
  await codeTab.click();
  await panel.getByText('The saved artifact stays available.', { exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Close task panel', exact: true }).click();
  await panel.waitFor({ state: 'detached' });
  checks.push('Team opens the workspace explicitly; cached file content survives closing and reopening the panel');

  await row(fixture.failedId).locator('button.sp-rail-item').click();
  await turn.getByText('Task failed', { exact: true }).waitFor();
  await turn.getByRole('button', { name: 'Continue task', exact: true }).waitFor();
  assert.equal(await receipt.getAttribute('open'), null);
  assert.equal(await turn.getByText('Technical detail:', { exact: true }).isVisible(), false);
  assert.equal(await panel.count(), 0);
  await capture('failed-default.png');
  checks.push('a failed task keeps its actionable notice and Continue visible with diagnostics and workspace closed');

  // A steering message moves run/stats/error metadata onto the newest turn.
  // The preceding turn must keep access to its folded prose and tool history.
  await row(fixture.steeredId).locator('button.sp-rail-item').click();
  await turn.getByText('Final answer after steering.', { exact: true }).waitFor();
  assert.equal(await turn.count(), 2);
  const earlierTurn = turn.first(), earlierDetails = earlierTurn.locator('details.sp-receipt');
  await earlierTurn.getByText('Latest update before steering.', { exact: true }).waitFor();
  assert.equal(await earlierDetails.count(), 1, 'turn without run metadata retains its Details');
  assert.equal(await earlierDetails.getAttribute('open'), null);
  assert.equal(await earlierTurn.getByText('First update before steering.', { exact: true }).isVisible(), false);
  await earlierDetails.locator(':scope > summary').click();
  await earlierDetails.getByText('First update before steering.', { exact: true }).waitFor();
  await earlierDetails.getByRole('list', { name: 'Tool history', exact: true }).waitFor();
  await capture('steering-history.png');
  checks.push('earlier turns without run metadata retain Details, prior prose and tool history after a steering message');
  assert.equal(generationRequests.length, 0); assert.deepEqual(taskRequests, []); assert.deepEqual(errors, []);
  writeFileSync(join(output, 'proof.json'), JSON.stringify({ passed: true, checks, errors, taskRequests: taskRequests.length, modelRequests: generationRequests.length, personalProfileUsed: false }, null, 2));
  console.log('PASS ' + checks.join('; '));
} catch (error) {
  if (app) { const page = await appWindow(app); writeFileSync(join(output, 'failure.txt'), await page.locator('body').innerText()); }
  throw error;
} finally {
  if (app) await app.close();
  await provider.close(); temp.cleanup();
}
