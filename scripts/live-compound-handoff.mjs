// Opt-in real Electron, real APIs and real models. Copies only configuration/encrypted key material, never chat DB.
// All settings writes, model artifacts and tool execution belong to a fresh profile/workspace. No page.route mocks.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder, tempWorkspace } from '../tests/helpers.mjs';
assert.equal(process.env.SPARK_LIVE_COMPOUND, '1', 'Explicit real compound-task opt-in required');
const root = dirname(dirname(fileURLToPath(import.meta.url)));
assert.ok(!(process.env.SPARK_LIVE_RESUME_PROOF && process.env.SPARK_LIVE_FOLLOWUP_PROOF), 'Choose Continue or a new redesign message');
const followup = Boolean(process.env.SPARK_LIVE_FOLLOWUP_PROOF);
const priorProofInput = process.env.SPARK_LIVE_FOLLOWUP_PROOF || process.env.SPARK_LIVE_RESUME_PROOF;
const priorProofPath = priorProofInput ? resolve(priorProofInput) : null;
const priorProof = priorProofPath ? JSON.parse(readFileSync(priorProofPath, 'utf8')) : null;
const launchTemp = tempWorkspace();
const temp = priorProofPath ? { path: dirname(priorProofPath) } : launchTemp;
const profile = join(temp.path, 'profile'), workspace = join(temp.path, 'workspace');
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
let preservedAttempt;
let originalTask;
let originalContractSha256;
const contractDigest = contract => createHash('sha256').update(JSON.stringify(contract)).digest('hex');
if (priorProof) {
  assert.match(basename(temp.path), /^spark-harness-test-[A-Za-z0-9]+$/);
  assert.equal(basename(dirname(temp.path)), '.tmp');
  assert.equal(basename(dirname(dirname(temp.path))), 'tests');
  assert.equal(priorProof.actualElectron, true); assert.equal(priorProof.realProviders, true);
  assert.equal(resolve(priorProof.isolatedProfile), profile); assert.ok(priorProof.handoff?.ended);
  assert.ok(priorProof.copiedCredentialsRemoved, 'Resume only our previously closed isolated test');
  // Preserve the earlier proof, DB and generated artifacts before genuine UI Continue or a new redesign message.
  // Chromium caches and encrypted installed credentials are deliberately excluded from this archive.
  preservedAttempt = join(temp.path, `before-${followup ? 'followup' : 'continue'}-${Date.now()}`); mkdirSync(preservedAttempt);
  copyFileSync(priorProofPath, join(preservedAttempt, 'proof.json'));
  for (const name of ['spark-chat.db', 'spark-chat.db-wal', 'spark-chat.db-shm']) {
    if (existsSync(join(profile, name))) copyFileSync(join(profile, name), join(preservedAttempt, name));
  }
  cpSync(workspace, join(preservedAttempt, 'workspace'), { recursive: true });
  if (existsSync(join(profile, 'logs'))) cpSync(join(profile, 'logs'), join(preservedAttempt, 'logs'), { recursive: true });
  const previousDb = new DatabaseSync(join(profile, 'spark-chat.db'), { readOnly: true });
  try {
    originalTask = previousDb.prepare('SELECT task_id,work_key FROM task_attempts WHERE run_id=?').get(priorProof.handoff.id);
    const receipt = JSON.parse(previousDb.prepare('SELECT receipt FROM runs WHERE id=?').get(priorProof.handoff.id).receipt);
    originalContractSha256 = contractDigest(receipt.contract);
  }
  finally { previousDb.close(); }
  assert.ok(originalTask?.task_id);
}
const installed = join(process.env.APPDATA, 'spark-chat');
const secretFiles = ['config.env', 'config.secrets.json'];
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const priorHtmlSha256 = followup ? digest(join(workspace, 'index.html')) : null;
const sourceHashes = Object.fromEntries(secretFiles.map(file => [file, existsSync(join(installed, file)) ? digest(join(installed, file)) : null]));
for (const file of secretFiles) if (sourceHashes[file]) copyFileSync(join(installed, file), join(profile, file));
const encryptedKey = JSON.parse(readFileSync(join(installed, 'Local State'), 'utf8')).os_crypt?.encrypted_key;
assert.equal(typeof encryptedKey, 'string');
writeFileSync(join(profile, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: encryptedKey } }));
const sourceDb = new DatabaseSync(join(installed, 'spark-chat.db'), { readOnly: true });
let installedSettings;
try { installedSettings = JSON.parse(sourceDb.prepare("SELECT value FROM settings WHERE key='harness.settings'").get()?.value || '{}'); }
finally { sourceDb.close(); }
const proof = { actualElectron: true, realProviders: true, isolatedProfile: profile, installedJevEnabled: installedSettings.typeSafeEnabled === true,
  build: { root, directory: process.env.SPARK_BUILD_DIR || '.next-check', id: readFileSync(join(root, process.env.SPARK_BUILD_DIR || '.next-check', 'BUILD_ID'), 'utf8').trim() },
  routing: [], handoff: null, passed: false, ...(priorProof ? { [followup ? 'followupTo' : 'continuedFrom']: priorProofPath, preservedAttempt } : {}) };
if (followup && existsSync(join(temp.path, 'redesign-replay-setup.json'))) {
  proof.controlledReplay = JSON.parse(readFileSync(join(temp.path, 'redesign-replay-setup.json'), 'utf8'));
}
const output = join(temp.path, priorProof ? `proof-${followup ? 'followup' : 'continue'}-${Date.now()}.json` : 'proof.json');
let app, page, currentRunId, stage = 'launch';
const original = 'Muzes mi vymyslet brand kavy pro nocni programatory, udelat mi k tomu grafiku a vysmyslet cool web treba s pouzitim webgl';
const api = (path, body) => page.evaluate(async ({ path, body }) => {
  const response = await fetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`Live API ${path} returned HTTP ${response.status}`);
  return response.json();
}, { path, body });
const readSnapshot = () => {
  const database = new DatabaseSync(join(profile, 'spark-chat.db'), { readOnly: true });
  try {
    const parent = database.prepare("SELECT id,conversation_id,status,started,ended FROM runs WHERE id NOT IN (SELECT run_id FROM delegated_runs) ORDER BY started DESC LIMIT 1").get();
    if (!parent) return null;
    const children = database.prepare('SELECT r.id,r.conversation_id,r.status,r.started,r.ended FROM coding_workers w JOIN runs r ON r.id=w.run_id WHERE w.parent_run_id=? ORDER BY w.ordinal').all(parent.id);
    const toolMeta = runId => database.prepare("SELECT name,state,created FROM messages WHERE run_id=? AND role='tool' ORDER BY created").all(runId);
    const terminal = database.prepare('SELECT receipt FROM runs WHERE id=?').get(parent.id);
    const receipt = terminal.receipt ? JSON.parse(terminal.receipt) : null;
    return { ...parent, tools: toolMeta(parent.id), children: children.map(child => ({ ...child, tools: toolMeta(child.id) })),
      verification: receipt?.verification?.passed ?? null, contractSha256: receipt?.contract ? contractDigest(receipt.contract) : null,
      task: receipt?.task ? { taskId: receipt.task.taskId, roundsUsed: receipt.task.roundsUsed, roundLimit: receipt.task.roundLimit } : null,
      failureClasses: [...new Set((receipt?.failures || []).map(failure => failure.class))],
      identity: database.prepare('SELECT task_id,work_key FROM task_attempts WHERE run_id=?').get(parent.id) };
  } finally { database.close(); }
};
try { live: {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: process.env.SPARK_BUILD_DIR || '.next-check', SPARK_CHAT_PROFILE: profile,
    SPARK_CHAT_DB: join(profile, 'spark-chat.db'), SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'),
    SPARK_LOG_DIR: join(profile, 'logs'), AGENT_WORKSPACE: workspace, AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false',
    SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', OBSIDIAN_VAULT: '', X_SEARCH_ENDPOINT: '', REDUCER_ENDPOINT: '', REDUCER_MODEL: '',
    LLAMA_MODEL_DIRS: join(temp.path, 'no-managed-models'), LLM_MODEL: 'glm-5.3-flash' });
  // The profile may be our preserved earlier run; Chromium's working directory always belongs to this new launch.
  app = await _electron.launch({ executablePath: join(root, 'node_modules/electron/dist/electron.exe'), args: [join(root, 'electron/main.js')], cwd: launchFolder(join(launchTemp.path, 'launch')), env, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(30000);
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  const conversations = (await api('/api/conversations')).conversations;
  if (!priorProof) assert.equal(conversations.length, 0, 'No personal chat DB was copied');
  else assert.ok(conversations.some(chat => chat.id === priorProof.handoff.conversation_id), 'Continue the original isolated task');
  let settings = await api('/api/agent-settings');
  proof.encryptedKeyOpened = settings.keyProtection === 'os' && settings.typeSafeKeyConfigured === true;
  const bots = (await api('/api/bots')).bots, mia = bots.find(bot => bot.name === 'Mia');
  assert.ok(mia, 'Bundled Mia must exist for this regression');
  const modelChoice = { endpoint: 'local', model: 'glm-5.3-flash' };
  if (!priorProof) for (const bot of bots.filter(bot => ['spark', mia.id].includes(bot.id))) await api('/api/bots', { ...bot, ...modelChoice });
  const updateSettings = async enabled => {
    settings = await api('/api/agent-settings', { ...settings.settings, revision: settings.revision, typeSafeEnabled: enabled,
      typeSafeModel: installedSettings.typeSafeModel || settings.settings.typeSafeModel, jevStartChecks: true,
      maxTaskRequests: 96, maxRounds: 0, maxRunSeconds: 600, contextTokens: 32768, maxOutputTokens: 4096, approvalMode: 'auto', reducerEndpoint: '', reducerModel: '' });
  };
  if (process.argv.includes('--source-jev-only')) {
    // Rehearse new source criteria against the actual Jev service before rebuilding. The actual Electron process
    // owns/unlocks the key; only the request and genuine service response cross IPC, never the key. No fake answer.
    assert.ok(proof.encryptedKeyOpened);
    const sourceRoot = resolve(process.env.SPARK_LIVE_SOURCE_ROOT || root);
    Object.assign(process.env, { SPARK_CHAT_DB: join(temp.path, 'source-route.db'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'no-config.env'),
      SPARK_AGENT_HOME: join(temp.path, 'source-agent'), SPARK_LOG_DIR: join(temp.path, 'source-logs'), AGENT_WORKSPACE: workspace,
      TYPESAFE_ENABLED: 'true', TYPESAFE_API_KEY: 'native-transport-bridge-only', TYPESAFE_MODEL: installedSettings.typeSafeModel || 'jev-1.13.0',
      LLM_ENDPOINTS: 'unconfigured' });
    const nativeFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url) !== 'https://api.typesafe.ai/v1/systemone') return nativeFetch(url, init);
      init.signal?.throwIfAborted();
      const actual = await app.evaluate(async (_electron, { url, body }) => {
        const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.TYPESAFE_API_KEY}` }, body, signal: AbortSignal.timeout(2500) });
        return { status: response.status, body: await response.text() };
      }, { url: String(url), body: init.body });
      init.signal?.throwIfAborted(); return new Response(actual.body, { status: actual.status });
    };
    const sourceDb = await import(pathToFileURL(join(sourceRoot, 'lib/storage/db.ts')).href);
    sourceDb.setSetting('bot_profiles', JSON.stringify(bots));
    const { automaticTaskRoute } = await import(pathToFileURL(join(sourceRoot, 'lib/team/taskRouting.ts')).href);
    proof.sourceCriteriaSha256 = digest(join(sourceRoot, 'lib/team/taskRouting.ts'));
    proof.sourceServiceRehearsal = true;
    try {
      for (const [name, message, code] of [['original', original, true], ['stay', `${original}. Ale všechno udělej ty, nikomu to nedeleguj.`, false],
        ['concept-only', 'Jen mi navrhni koncept značky, grafiky a webu, zatím nechci nic implementovat ani vytvářet.', false]]) {
        const route = await automaticTaskRoute({ botId: 'spark', message });
        const event = readFileSync(join(temp.path, 'source-logs', 'spark-chat.log'), 'utf8').trim().split(/\r?\n/).map(line => { try { return JSON.parse(line); } catch { return {}; } }).filter(item => item.event === 'routing.task_decision').at(-1);
        const measured = { name, source: event.source, choice: event.choice, selectedProbability: event.selectedProbability, confidence: event.confidence, coding: route.coding, reason: event.reason };
        proof.routing.push(measured); console.log(JSON.stringify(measured));
        assert.equal(event.source, 'jev'); assert.equal(Boolean(route.coding), code, name);
        if (name === 'stay') assert.equal(Boolean(route.suggestion), false);
      }
      proof.passed = true;
    } finally { globalThis.fetch = nativeFetch; sourceDb.closeDb(); }
    break live;
  }
  if (priorProof) {
    stage = followup ? 'actual-ui-redesign-message' : 'actual-ui-continue';
    proof.executionJevEnabled = settings.settings.typeSafeEnabled;
    proof.originalPromptUsed = priorProof.originalPromptUsed;
    const chatId = priorProof.handoff.conversation_id;
    // 2026-12-19, found while following the redesign of 3.3.0 but older than it: the chat of a coding task is not
    // Mia's. Since 4564d367 of 2026-11-02 it stays with the bot the user addressed (app/page.tsx:960-962; the first run
    // of this script sends as Spark), and the sidebar lists under a bot only the chats that bot owns or handed over
    // (app/page.tsx:1505-1506), so with Mia selected the row below is not there. The chat is opened as its owner,
    // which is still Mia for a proof recorded while such a chat was hers.
    const owner = bots.find(bot => bot.id === conversations.find(chat => chat.id === chatId).bot_id);
    assert.ok(owner, 'The bot that owns the original chat must still exist');
    await page.getByRole('button', { name: /^Choose bot:/ }).click();
    await page.getByRole('navigation', { name: 'Bots', exact: true }).getByRole('button', { name: owner.name, exact: true }).click();
    await page.locator(`[data-conversation-id="${chatId}"] .sp-rail-item`).click();
    const resumedRequest = page.waitForRequest(request => request.url().endsWith('/api/chat') && request.method() === 'POST', { timeout: 30000 });
    const resumedResponse = page.waitForResponse(response => response.url().endsWith('/api/chat') && response.request().method() === 'POST', { timeout: 30000 });
    if (followup) {
      proof.followupPrompt = 'Predel design na japonsky minimalismus.';
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill(proof.followupPrompt);
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
    } else await page.getByRole('button', { name: /^Continue (?:task|and address the review)$/ }).click();
    const sent = (await resumedRequest).postDataJSON();
    assert.equal(Boolean(sent.resume), !followup); assert.equal(sent.conversationId, chatId);
    proof.submittedCoding = sent.codingTask === true;
    if (followup) {
      const event = readFileSync(join(profile, 'logs', 'spark-chat.log'), 'utf8').trim().split(/\r?\n/)
        .map(line => { try { return JSON.parse(line); } catch { return {}; } })
        .filter(item => item.event === 'routing.task_decision' && item.conversationId === chatId).at(-1);
      if (event) proof.routing.push({ source: event.source, choice: event.choice, selectedProbability: event.selectedProbability,
        confidence: event.confidence, reason: event.reason, decision: event.decision });
    }
    assert.equal((await resumedResponse).status(), 200);
  } else {
  stage = 'routing';
  for (const enabled of process.argv.includes('--handoff-only') ? [false] : [false, true]) {
    if (enabled && !proof.encryptedKeyOpened) { proof.routing.push({ jevEnabled: true, blocked: 'Encrypted Jev key unavailable' }); continue; }
    await updateSettings(enabled);
    const route = await api('/api/bots/suggest', { botId: 'spark', message: original, ...modelChoice });
    const event = readFileSync(join(profile, 'logs', 'spark-chat.log'), 'utf8').trim().split(/\r?\n/).map(line => { try { return JSON.parse(line); } catch { return {}; } }).filter(item => item.event === 'routing.task_decision').at(-1);
    proof.routing.push({ jevEnabled: enabled, coding: route.coding, source: event?.source ?? null, reason: event?.reason ?? null });
    assert.equal(route.coding?.orchestratorBotId, 'spark'); assert.equal(route.coding?.workerBotId, mia.id);
    if (enabled) assert.equal(event.source, 'jev', 'Jev ON must actually be judged by Jev, not hidden by the fallback');
    else assert.equal(event.source, 'current_model');
  }
  // The default full run exercises the owner's newly configured Jev key. --handoff-only isolates the original
  // Jev-off failure mode; both enter the same reviewed execution workflow after the UI confirmation.
  proof.executionJevEnabled = !process.argv.includes('--handoff-only');
  await updateSettings(proof.executionJevEnabled); await page.reload();
  const hasImages = await app.evaluate(() => Boolean(process.env.IMAGE_GENERATOR_ENDPOINT));
  proof.imageServiceConfigured = hasImages;
  const prompt = hasImages ? original : 'Vymysli brand kávy pro noční programátory, vytvoř k němu vektorové SVG logo a funkční jednostránkový web s WebGL animací.';
  proof.originalPromptUsed = hasImages;
  stage = 'actual-ui-send';
  const chatRequest = page.waitForRequest(request => request.url().endsWith('/api/chat') && request.method() === 'POST', { timeout: 90000 });
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(prompt);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Choose who writes the code', exact: true });
  await dialog.waitFor();
  assert.equal((await api('/api/conversations')).conversations.length, 0, 'No new task before explicit transfer confirmation');
  await dialog.getByRole('button', { name: / writes it, .+ reviews$/ }).click();
  const sent = (await chatRequest).postDataJSON(); assert.equal(sent.codingTask, true); assert.equal(sent.codingMode, 'automatic');
  }
  stage = 'actual-coding-worker-and-review';
  const deadline = Date.now() + 660000; let lastPhase = '';
  while (Date.now() < deadline) {
    const snapshot = readSnapshot();
    if (snapshot && snapshot.id !== priorProof?.handoff.id) {
      currentRunId = snapshot.id; proof.handoff = snapshot;
      const phase = `${snapshot.status}/${snapshot.children.length}/${snapshot.children.at(-1)?.status || ''}/${snapshot.tools.length}`;
      if (phase !== lastPhase) { lastPhase = phase; console.log(JSON.stringify({ stage, runId: snapshot.id, status: snapshot.status, workers: snapshot.children.length, workerStatus: snapshot.children.at(-1)?.status, tools: snapshot.tools.length })); }
      if (snapshot.ended) break;
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
  const result = proof.handoff; assert.ok(result?.ended, 'Actual task must terminate within its bounded run time');
  const children = [...(!followup ? priorProof?.handoff.children || [] : []), ...result.children];
  assert.ok(children.length, 'Mia must actually run, not only be mentioned');
  assert.ok(children.some(child => child.tools.some(tool => ['write_file', 'edit_file'].includes(tool.name) && tool.state === 'done')), 'Actual worker must implement files');
  const lastChildEnd = children.at(-1).ended;
  assert.ok(result.tools.some(tool => tool.name === 'read_file' && tool.state === 'done' && tool.created >= lastChildEnd), 'Spark must read current implementation after handback');
  assert.ok(result.tools.some(tool => tool.name === 'verify_task' && tool.state === 'done' && tool.created >= lastChildEnd), 'Spark must independently verify after handback');
  assert.equal(result.status, 'completed', 'A truthful blocker is not a completed task');
  assert.equal(result.verification, true, 'The original acceptance checks must actually pass');
  if (priorProof && !followup) {
    assert.ok(!result.tools.some(tool => tool.name === 'generate_image'), 'Continue should reuse the already generated graphics');
    assert.deepEqual(result.identity, originalTask, 'Continue preserves the original root task and work scope');
    assert.equal(result.contractSha256, originalContractSha256, 'Continue must not weaken the original acceptance contract');
    assert.equal(result.task.roundLimit, priorProof.handoff.task.roundLimit);
    assert.ok(result.task.roundsUsed > priorProof.handoff.task.roundsUsed, 'Continue consumes the original cumulative allowance');
  }
  if (followup) {
    assert.ok(!result.failureClasses.includes('workspace_busy'), 'The completed prior task must not leave a false workspace lock');
    proof.html = { beforeSha256: priorHtmlSha256, afterSha256: digest(join(workspace, 'index.html')) };
    assert.notEqual(proof.html.beforeSha256, proof.html.afterSha256, 'Mia must actually change the existing website');
    assert.notEqual(result.identity.task_id, originalTask.task_id, 'A new user redesign message starts a new task in the same chat');
    const nextWindow = app.waitForEvent('window');
    await app.evaluate(({ BrowserWindow }, url) => {
      const window = new BrowserWindow({ show: false, width: 1440, height: 1000,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
      void window.loadURL(url); return window.id;
    }, pathToFileURL(join(workspace, 'index.html')).href);
    const website = await nextWindow, browserErrors = [];
    website.on('pageerror', error => browserErrors.push(error.message));
    await website.waitForLoadState('load', { timeout: 30000 });
    await website.waitForTimeout(1200);
    const screenshot = join(temp.path, `redesign-website-${Date.now()}.png`);
    await website.screenshot({ path: screenshot, fullPage: true });
    proof.website = { screenshot, browserErrors, sha256: digest(join(workspace, 'index.html')) };
    await website.close();
  }
  await page.screenshot({ path: join(temp.path, followup ? 'handoff-redesign.png' : priorProof ? 'handoff-continued.png' : 'handoff.png'), fullPage: true });
  proof.passed = true;
} } catch (error) { proof.failureStage = stage; proof.failure = error instanceof assert.AssertionError ? error.message.slice(0, 300) : 'Live check failed; inspect the isolated diagnostic log'; throw error; }
finally {
  if (app) {
    if (currentRunId && !proof.handoff?.ended) { try { await api(`/api/runs/${currentRunId}/stop`, {}); } catch { /* Only the isolated owned run. */ } }
    await app.close().catch(() => {});
  }
  for (const file of [...secretFiles, 'Local State', 'config.secrets.mcp.json']) {
    const path = resolve(profile, file); assert.ok(!relative(profile, path).startsWith('..'));
    try { unlinkSync(path); } catch (error) { if (error.code !== 'ENOENT') proof.secretCleanupError = true; }
  }
  proof.copiedCredentialsRemoved = secretFiles.every(file => !existsSync(join(profile, file))) && !existsSync(join(profile, 'Local State'));
  proof.installedConfigUnchanged = secretFiles.every(file => sourceHashes[file] === (existsSync(join(installed, file)) ? digest(join(installed, file)) : null));
  writeFileSync(output, JSON.stringify(proof, null, 2)); console.log(`Proof: ${output}`);
}
