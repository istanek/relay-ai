// Actual Electron/API and configured provider. The opaque file chain makes every
// next path available only after a genuine tool result; no seeded model replies.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
import { selectBot } from './bot-menu-driver.mjs';

assert.equal(process.env.SPARK_LIVE_ATTEMPT_BUDGET, '1', 'Explicit live-provider opt-in required');
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const exeAt = process.argv.indexOf('--exe');
assert.ok(exeAt < 0 || process.argv[exeAt + 1], '--exe requires a packaged executable path');
const executable = exeAt < 0 ? null : realpathSync(resolve(process.argv[exeAt + 1]));
const stage = executable ? null : resolve(process.argv[2] || root);
const sourceBundle = executable ? dirname(executable) : null;
const packagedRoot = sourceBundle ? join(sourceBundle, 'resources', 'app') : null;
if (packagedRoot) assert.ok(existsSync(join(packagedRoot, 'package.json')), 'Expected the audited unpacked release layout');
const build = process.env.SPARK_BUILD_DIR || '.next-check', model = process.env.SPARK_LIVE_BUDGET_MODEL || 'glm-5.3-flash';
const output = join(root, 'tests/.tmp', `live-attempt-budget-${Date.now()}`), profile = join(output, 'profile'), workspace = join(output, 'workspace');
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
const installed = join(process.env.APPDATA, 'spark-chat'), credentialNames = ['config.env', 'config.secrets.json'];
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const originals = Object.fromEntries(credentialNames.map(name => [name, existsSync(join(installed, name)) ? hash(join(installed, name)) : null]));
const count = 45, paths = Array.from({ length: count }, () => `link-${randomUUID()}.txt`), terminalNonce = randomUUID();
for (const [index, path] of paths.entries()) writeFileSync(join(workspace, path), JSON.stringify({ ordinal: index + 1, next: paths[index + 1] || null,
  ...(index === count - 1 ? { terminalNonce, totalLinks: count } : {}) }) + '\n');
const fixtureHashes = Object.fromEntries(paths.map(path => [path, hash(join(workspace, path))]));
const buildIdFile = packagedRoot ? join(packagedRoot, '.next', 'standalone', '.next-release', 'BUILD_ID') : join(stage, build, 'BUILD_ID');
const expectedVersion = JSON.parse(readFileSync(join(packagedRoot || stage, 'package.json'), 'utf8')).version;
const proof = { buildId: readFileSync(buildIdFile, 'utf8').trim(), stage, output, profile, workspace, expectedVersion,
  packagedExecutable: executable, bundleCopiedOutsideCheckout: false,
  actualElectron: true, realProvider: true, model, providerMocks: false, routeMocks: false, syntheticModelHistory: false,
  copiedUserChats: false, pathCount: count, passed: false };
let app, page, appProcess, conversationId, isolated, copiedBundle, phase = 'prepare';
const api = (path, body, method = body === undefined ? 'GET' : 'POST') => page.evaluate(async ({ path, body, method }) => {
  const response = await fetch(path, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  const data = await response.json(); if (!response.ok) throw new Error(`Actual API ${path}: ${response.status} ${data.code || ''}`); return data;
}, { path, body, method });
function query(sql, ...args) {
  const handle = new DatabaseSync(join(profile, 'spark-chat.db'), { readOnly: true });
  try { return handle.prepare(sql).all(...args); } finally { handle.close(); }
}
async function until(check, label, timeout = 900000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const found = await check(); if (found) return found; await new Promise(done => setTimeout(done, 250)); }
  throw new Error(`Timed out: ${label}`);
}
try {
  isolated = mkdtempSync(join(tmpdir(), 'relay-packaged-budget-'));
  if (executable) {
    copiedBundle = join(isolated, basename(sourceBundle));
    cpSync(sourceBundle, copiedBundle, { recursive: true, dereference: true });
    assert.ok(!realpathSync(copiedBundle).toLowerCase().startsWith(realpathSync(root).toLowerCase() + sep), 'The package must run outside the checkout');
    proof.bundleCopiedOutsideCheckout = true;
  }
  for (const name of credentialNames) if (originals[name]) copyFileSync(join(installed, name), join(profile, name));
  const encrypted_key = JSON.parse(readFileSync(join(installed, 'Local State'), 'utf8')).os_crypt?.encrypted_key;
  assert.equal(typeof encrypted_key, 'string'); writeFileSync(join(profile, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key } }));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS; delete env.NODE_PATH;
  Object.assign(env, { NODE_ENV: 'production', ...(executable ? {} : { SPARK_BUILD_DIR: build }), SPARK_CHAT_PROFILE: profile,
    SPARK_CHAT_DB: join(profile, 'spark-chat.db'), SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'),
    SPARK_LOG_DIR: join(profile, 'logs'), AGENT_WORKSPACE: workspace, AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false',
    SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', OBSIDIAN_VAULT: '', REDUCER_ENDPOINT: '', REDUCER_MODEL: '',
    LLAMA_MODEL_DIRS: join(output, 'no-models'), LLM_MODEL: model });
  phase = 'launch';
  app = await _electron.launch({ executablePath: executable ? join(copiedBundle, relative(sourceBundle, executable)) : join(stage, 'node_modules/electron/dist/electron.exe'),
    args: executable ? [] : [join(stage, 'electron/main.js')], cwd: launchFolder(isolated), env, timeout: 60000 });
  appProcess = app.process(); page = await appWindow(app); page.setDefaultTimeout(30000);
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  proof.runtime = await app.evaluate(({ app }) => ({ isPackaged: app.isPackaged, version: app.getVersion(), arch: process.arch, executable: process.execPath }));
  if (executable) {
    assert.equal(proof.runtime.isPackaged, true); assert.equal(proof.runtime.version, expectedVersion);
    assert.equal(proof.runtime.arch, process.arch, 'This packaged test claims only the host native architecture');
    assert.equal(realpathSync(proof.runtime.executable), realpathSync(join(copiedBundle, relative(sourceBundle, executable))));
    assert.equal((await fetch(new URL(page.url()).origin + '/api/conversations', { signal: AbortSignal.timeout(3000) })).status, 401);
  }
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http'));
    window.webContents.setBackgroundThrottling(false);
  });
  assert.equal((await api('/api/conversations')).conversations.length, 0);
  const settings = await api('/api/agent-settings'), spark = (await api('/api/bots')).bots.find(bot => bot.id === 'spark');
  assert.ok(spark);
  await api('/api/bots', { ...spark, endpoint: process.env.SPARK_LIVE_BUDGET_ENDPOINT || 'local', model,
    handoffs: false, teammates: [], tools: ['read_file'] });
  await api('/api/agent-settings', { ...settings.settings, revision: settings.revision, typeSafeEnabled: false,
    maxRounds: 0, maxTaskRequests: 0, maxRunSeconds: 0, maxOutputTokens: 4096, approvalMode: 'auto', reducerEndpoint: '', reducerModel: '' });
  conversationId = (await api('/api/conversations', { title: 'Continuous opaque reference chain', bot_id: 'spark' })).conversation.id;
  const commandId = randomUUID(), body = { conversationId, commandId, keepCurrentBot: true, message: { content:
    `Inspect a chain of ${count} small reference files using read_file only. Start at ${paths[0]}. Each JSON file gives the next exact filename; read that file next until next is null. Use one read_file call per response because the next filename is unknown until its result. Do not delegate, run commands, search/glob, create files or skip links. This is read-only evidence gathering, not a coding task. After all ${count} links, return the exact terminalNonce and totalLinks found in the last file. Do not stop or ask me to Continue after forty steps; Auto has no request/time cap.`, attachments: [] } };
  phase = 'actual-provider-chain';
  await page.evaluate(async body => {
    const response = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`Chat HTTP ${response.status}`);
    await response.body.cancel();
  }, body);
  const run = await until(() => query("SELECT id,status,error,stats,receipt,started,ended FROM runs WHERE conversation_id=? AND status<>'running'", conversationId)[0], 'one genuine run past forty action rounds');
  proof.run = { id: run.id, status: run.status, error: run.error, elapsedMs: run.ended - run.started, stats: JSON.parse(run.stats) };
  const task = query('SELECT t.id,t.rounds_used,t.round_limit,t.request_limit_unlimited FROM agent_tasks t JOIN task_attempts a ON a.task_id=t.id WHERE a.run_id=?', run.id)[0];
  proof.task = task;
  const assistant = query("SELECT tool_calls,content FROM messages WHERE run_id=? AND role='assistant' ORDER BY created,rowid", run.id);
  const calls = assistant.flatMap(row => JSON.parse(row.tool_calls || '[]'));
  const readPaths = calls.filter(call => call.function?.name === 'read_file').map(call => JSON.parse(call.function.arguments).path);
  proof.readPaths = readPaths;
  assert.equal(run.status, 'completed');
  assert.deepEqual(readPaths, paths, 'Every opaque link is read exactly once and in order');
  assert.equal(calls.length, count, 'No substituted shell, lookup, delegation or unrelated call');
  assert.equal(query("SELECT count(*) n FROM messages WHERE run_id=? AND role='tool' AND name='read_file' AND state='done'", run.id)[0].n, count);
  const answer = assistant.filter(row => !JSON.parse(row.tool_calls || '[]').length).at(-1)?.content || '';
  assert.ok(answer.includes(terminalNonce)); assert.ok(answer.includes(String(count)));
  assert.equal(task.request_limit_unlimited, 1); assert.ok(task.rounds_used >= count + 1);
  assert.ok(JSON.parse(run.stats).rounds >= count + 1);
  assert.equal(query('SELECT count(*) n FROM task_attempts WHERE task_id=?', task.id)[0].n, 1);
  assert.equal(query('SELECT count(*) n FROM runs WHERE conversation_id=?', conversationId)[0].n, 1);
  assert.equal(query("SELECT count(*) n FROM messages WHERE conversation_id=? AND role='user'", conversationId)[0].n, 1);
  assert.equal(query('SELECT count(*) n FROM task_usage WHERE task_id=?', task.id)[0].n, task.rounds_used);
  assert.ok(paths.every(path => hash(join(workspace, path)) === fixtureHashes[path]));
  proof.checks = { oneRun: true, oneAttempt: true, noContinue: true, exactReadSequence: true, terminalNonceVerified: true, originalFilesUnchanged: true, allRequestsAccounted: true };
  phase = 'actual-ui';
  await page.reload(); await selectBot(page, spark.name);
  await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  await page.getByText(terminalNonce, { exact: false }).last().waitFor();
  await page.screenshot({ path: join(output, 'completed-chain.png'), timeout: 10000 });
  proof.passed = true;
  console.log(`PASS ${count} actual linked reads in one run; ${task.rounds_used} actual provider requests, no Continue.`);
} catch (error) { proof.failurePhase = phase; proof.failure = error.message.slice(0, 700); throw error; }
finally {
  if (app && page) {
    if (existsSync(join(profile, 'spark-chat.db'))) for (const run of query("SELECT id FROM runs WHERE status='running'")) await api(`/api/runs/${run.id}/stop`, undefined, 'POST').catch(() => {});
    await Promise.race([app.close().catch(() => {}), new Promise(done => setTimeout(done, 12000))]);
    if (appProcess.exitCode === null) await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  }
  for (const name of [...credentialNames, 'Local State', 'config.secrets.mcp.json']) { try { unlinkSync(join(profile, name)); } catch (error) { if (error.code !== 'ENOENT') proof.secretCleanupFailed = true; } }
  proof.copiedCredentialsRemoved = [...credentialNames, 'Local State'].every(name => !existsSync(join(profile, name)));
  proof.installedConfigUnchanged = credentialNames.every(name => originals[name] === (existsSync(join(installed, name)) ? hash(join(installed, name)) : null));
  if (!proof.copiedCredentialsRemoved || !proof.installedConfigUnchanged) { proof.passed = false; process.exitCode = 1; }
  if (isolated) {
    try {
      const location = realpathSync(isolated), parent = realpathSync(tmpdir());
      assert.ok(location.startsWith(parent + sep) && basename(location).startsWith('relay-packaged-budget-'), 'Unsafe package cleanup path');
      rmSync(location, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      proof.isolatedLaunchRemoved = true;
      if (executable) proof.copiedBundleRemoved = true;
    } catch (error) { proof.copiedBundleRemoved = false; proof.bundleCleanupError = error.message.slice(0, 500); process.exitCode = 1; }
  }
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2)); console.log(`Proof: ${join(output, 'proof.json')}`);
}
