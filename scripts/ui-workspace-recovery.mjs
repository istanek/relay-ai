import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { desktopApiFetch } from './desktop-api.mjs';
import { appWindow, buildDirectory, launchFolder } from '../tests/helpers.mjs';

// Actual Electron main, HTTP routes, renderer, SQLite and file mutations. Only
// historical incident records are synthetic; no provider, route or I/O mocks.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const output = join(root, 'tests/.tmp', `workspace-recovery-ui-${Date.now()}`);
const profile = join(output, 'profile'), workspace = join(output, 'workspace');
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
writeFileSync(join(workspace, 'index.html'), '<p>Keep these original bytes</p>');
const scope = process.platform === 'win32' ? realpathSync(workspace).toLowerCase() : realpathSync(workspace);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:SPARK_|LLM_|LLAMA_|OLLAMA_|AGENT_|OBSIDIAN_|TYPESAFE_|SEARCH_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_|GOOGLE_|MCP_|HF_|HUGGING|NEXT_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i.test(key)) delete env[key];
Object.assign(env, { NODE_ENV: 'production', SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'test.db'), SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'), AGENT_WORKSPACE: workspace,
  SPARK_BUILD_DIR: buildDirectory(root, '.next-check'), SPARK_TEAM_VIEW_ON_TASK: 'open', AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false', LLAMA_MODEL_DIRS: join(output, 'no-models'), LLM_ENDPOINTS: 'unconfigured', LLM_UNCONFIGURED_URL: 'http://127.0.0.1:9/v1', LLM_UNCONFIGURED_TYPE: 'openai', IMAGE_GENERATOR_ENDPOINT: '' });
const launcher = join(output, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron'); app.on('browser-window-created',(_event,window)=>{window.show=()=>{};window.showInactive=()=>{};window.webContents.setBackgroundThrottling(false);}); import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
const { _electron } = process.env.SPARK_PLAYWRIGHT_MODULE ? await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href) : await import('playwright');
const proof = { application: 'electron/main.js', build: env.SPARK_BUILD_DIR, historicalRecords: 'isolated synthetic reproduction of a proven preflight-refusal incident', actualSQLite: true, actualFileWrites: true, modelCalls: false, routeMocks: false, checks: {}, passed: false };
let app;
try {
  app = await _electron.launch({ executablePath: join(root, 'node_modules/electron/dist/electron.exe'), args: [launcher], cwd: launchFolder(profile), env, timeout: 60000 });
  const page = await appWindow(app), errors = [];
  page.setDefaultTimeout(20000); page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
  const base = new URL(page.url()).origin, fetch = await desktopApiFetch(app, base);
  const api = async (path, method = 'GET', body) => {
    const response = await fetch(base + path, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  };
  const create = async title => {
    const response = await api('/api/conversations', 'POST', { title, bot_id: 'spark' });
    assert.equal(response.status, 200); return response.data.conversation;
  };
  const owner = await create('Earlier verification refusal'), blocked = await create('Workspace recovery target'), uncertain = await create('Operation requiring review');
  const ids = { owner: `${owner.id}-run`, blocked: `${blocked.id}-run`, uncertain: `${uncertain.id}-run` };
  await app.evaluate((_electron, { owner, blocked, uncertain, ids, workspace }) => {
    const db = globalThis.sparkChatDb, at = Date.now(), busy = 'Workspace busy: another chat reserved this workspace because one of its actions has an unknown outcome, so this action was not run.';
    for (const [key, conversation] of [['owner', owner], ['blocked', blocked], ['uncertain', uncertain]]) {
      const runId = ids[key], stopped = key === 'blocked';
      db.prepare('INSERT INTO runs(id,conversation_id,status,workspace,endpoint,model,started,ended,error,receipt,owner_pid) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(runId, conversation.id, stopped ? 'needs_review' : 'completed', workspace, 'unconfigured', 'no-model-used', at, at + 10, stopped ? busy : '', JSON.stringify({ status: stopped ? 'needs_review' : 'completed', userRequest: 'Isolated workspace recovery check', changes: [], commands: [], sources: [], failures: stopped ? [{ tool: 'generate_image', class: 'workspace_busy', detail: busy }] : [], operations: [], verification: null }), process.pid);
      db.prepare("INSERT INTO messages(id,conversation_id,role,content,created,run_id,state) VALUES(?,?,'user',?,?,?,'done')").run(`${runId}-user`, conversation.id, 'Inspect the isolated workspace recovery result.', at, runId);
      db.prepare("INSERT INTO messages(id,conversation_id,role,content,created,run_id,state) VALUES(?,?,'assistant',?,?,?,'done')").run(`${runId}-answer`, conversation.id, stopped ? 'The workspace is reserved by an earlier action. The task remains unfinished.' : 'Historical fixture result.', at + 10, runId);
    }
  }, { owner, blocked, uncertain, ids, workspace });
  const firstLookup = await api(`/api/runs/${ids.blocked}/workspace-blockers`);
  assert.equal(firstLookup.status, 200, JSON.stringify(firstLookup.data)); // Real route creates its schema.
  await app.evaluate((_electron, { ids, owner, scope }) => {
    const db = globalThis.sparkChatDb, at = Date.now(), refusal = 'No acceptance checks are defined. Set a task contract with concrete checks first.';
    db.prepare('INSERT INTO workspace_write_owners VALUES(?,?,?)').run(scope, ids.owner, at);
    db.prepare("INSERT INTO tool_operations(id,run_id,scope,tool,input_hash,state,started,ended,detail) VALUES(?,?,?,'verify_task','historical-fixture','outcome_unknown',?,?,?)").run('legacy-verification', ids.owner, scope, at, at + 1, 'Action interrupted or failed after intent was recorded. Its outcome needs review.');
    db.prepare("INSERT INTO messages(id,conversation_id,role,content,created,run_id,state,name,detail) VALUES(?,?,'tool',?,?,?,'error','verify_task',?)").run('legacy-verification-result', owner.id, JSON.stringify({ error: refusal, cancelled: false }), at + 2, ids.owner, refusal);
  }, { ids, owner, scope });
  const open = async conversation => {
    await page.reload(); await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
    await page.locator(`[data-conversation-id="${conversation.id}"] > button[data-navigate]`).click();
  };
  await open(blocked);
  const panel = page.getByLabel('Workspace reservation', { exact: true });
  await panel.getByText(/no longer reserved by another chat/).waitFor();
  const recovered = await app.evaluate(() => ({ operation: { ...globalThis.sparkChatDb.prepare("SELECT state,detail FROM tool_operations WHERE id='legacy-verification'").get() }, owners: globalThis.sparkChatDb.prepare('SELECT count(*) n FROM workspace_write_owners').get().n,
    retainedError: globalThis.sparkChatDb.prepare("SELECT detail FROM messages WHERE id='legacy-verification-result'").get().detail }));
  assert.equal(recovered.operation.state, 'failed'); assert.equal(recovered.owners, 0);
  assert.match(recovered.retainedError, /No acceptance checks are defined/);
  proof.checks.legacyRefusalRecoveredWithoutLosingEvidence = true;
  const edit = async content => {
    const current = await api(`/api/workspace?file=index.html&edit=1&runId=${ids.blocked}`);
    assert.equal(current.status, 200);
    return api('/api/workspace', 'PATCH', { file: 'index.html', root: workspace, runId: ids.blocked, expectedHash: current.data.sha256, content });
  };
  assert.equal((await edit('<p>Saved after exact preflight recovery</p>')).status, 200);
  assert.equal(readFileSync(join(workspace, 'index.html'), 'utf8'), '<p>Saved after exact preflight recovery</p>');
  proof.checks.actualFileWriteAfterSafeRecovery = true;
  // The folder menu now opens the file tree inside the workspace. Check the same bytes there without committing another edit.
  await page.getByRole('button', { name: /^Working folder:/ }).click();
  await page.getByRole('menuitem', { name: 'Show files', exact: true }).click();
  const taskPanel = page.getByRole('region', { name: 'Task workspace', exact: true });
  await taskPanel.getByRole('tab', { name: 'Files', selected: true, exact: true }).waitFor();
  const tree = taskPanel.getByRole('region', { name: 'Workspace', exact: true });
  await tree.getByRole('button', { name: /^index\.html\b/ }).click();
  await taskPanel.getByRole('heading', { name: 'index.html', exact: true }).waitFor();
  await taskPanel.getByRole('button', { name: 'Edit file', exact: true }).click();
  const textarea = taskPanel.getByRole('textbox', { name: 'Edit index.html', exact: true });
  assert.equal(await textarea.inputValue(), '<p>Saved after exact preflight recovery</p>');
  await textarea.fill('Unsaved recovery draft');
  await textarea.press('Escape');
  const cancelEdit = taskPanel.getByRole('button', { name: 'Cancel edit', exact: true });
  assert.equal(await cancelEdit.evaluate(button => button === document.activeElement), true);
  await cancelEdit.click();
  await taskPanel.getByRole('button', { name: 'Keep editing', exact: true }).click();
  assert.equal(await textarea.inputValue(), 'Unsaved recovery draft');
  await cancelEdit.click();
  await taskPanel.getByRole('button', { name: 'Discard edits', exact: true }).click();
  await taskPanel.getByRole('button', { name: 'Show files', exact: true }).click();
  await tree.getByRole('button', { name: /^index\.html\b/ }).waitFor();
  await taskPanel.getByRole('button', { name: 'Return to file', exact: true }).click();
  await taskPanel.getByRole('heading', { name: 'index.html', exact: true }).waitFor();
  await taskPanel.getByRole('button', { name: 'Close task panel', exact: true }).click();
  assert.equal(readFileSync(join(workspace, 'index.html'), 'utf8'), '<p>Saved after exact preflight recovery</p>');
  proof.checks.recoveredFileOpenedAndDraftDiscarded = true;
  await app.evaluate((_electron, { ids, scope }) => {
    const db = globalThis.sparkChatDb, at = Date.now();
    db.prepare('INSERT INTO workspace_write_owners VALUES(?,?,?)').run(scope, ids.uncertain, at);
    db.prepare("INSERT INTO tool_operations(id,run_id,scope,tool,input_hash,state,started,ended,detail) VALUES(?,?,?,'mcp_call','uncertain-fixture','outcome_unknown',?,?,?)").run('unresolved-operation', ids.uncertain, scope, at, at + 1, 'Connection ended after dispatch; outcome is unconfirmed.');
  }, { ids, scope });
  await panel.getByRole('button', { name: 'Check reservation again', exact: true }).click();
  await panel.getByText('Operation requiring review', { exact: true }).waitFor();
  assert.equal((await edit('<p>Must not be written</p>')).status, 409);
  assert.equal(readFileSync(join(workspace, 'index.html'), 'utf8'), '<p>Saved after exact preflight recovery</p>');
  assert.equal((await api(`/api/runs/${ids.blocked}/workspace-blockers`)).data.blockers[0].operations[0].state, 'outcome_unknown');
  proof.checks.genuineUnknownStillBlocksActualWrites = true;
  await panel.getByRole('button', { name: 'Open the holding chat', exact: true }).click();
  await page.locator('.sp-turn').getByText('Historical fixture result.', { exact: true }).waitFor();
  proof.checks.holdingChatReachableFromBlockedChat = true;
  await open(blocked);
  await panel.getByText('Operation requiring review', { exact: true }).waitFor();
  await panel.getByRole('button', { name: 'I have reviewed it · release', exact: true }).click();
  await panel.getByText(/no longer reserved by another chat/).waitFor();
  const reviewed = await app.evaluate(() => ({ ...globalThis.sparkChatDb.prepare("SELECT state,detail FROM tool_operations WHERE id='unresolved-operation'").get() }));
  assert.equal(reviewed.state, 'reviewed'); assert.match(reviewed.detail, /Released by the user/);
  assert.equal((await edit('<p>Saved only after explicit review</p>')).status, 200);
  assert.equal(readFileSync(join(workspace, 'index.html'), 'utf8'), '<p>Saved only after explicit review</p>');
  proof.checks.explicitUserReviewAuditedAndActualWritesResume = true;
  await panel.scrollIntoViewIfNeeded();
  const capture = () => app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http'));
    return (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64');
  });
  await capture(); await page.waitForTimeout(250);
  writeFileSync(join(output, 'recovery.png'), Buffer.from(await capture(), 'base64'));
  assert.deepEqual(errors, []); proof.checks.noRendererErrors = true;
  proof.passed = true;
} catch (error) { proof.error = error.stack || String(error); throw error; }
finally {
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
  await app?.close();
  console.log(JSON.stringify({ passed: proof.passed, proof: join(output, 'proof.json') }));
}
