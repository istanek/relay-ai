// Real configured provider, production app, two actual interrupted SSE streams.
// SPARK_LIVE_PROVIDER_RECOVERY=1 node scripts/live-provider-recovery.mjs <stage> <run export.json>
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';

assert.equal(process.env.SPARK_LIVE_PROVIDER_RECOVERY, '1', 'Explicit live-provider opt-in required');
assert.equal(process.platform, 'win32', 'Uses Windows encrypted credential isolation');
assert.ok(process.argv[2], 'Pass the isolated production stage');
const root = dirname(dirname(fileURLToPath(import.meta.url))), stage = resolve(process.argv[2]);
const build = process.env.SPARK_BUILD_DIR || '.next-evidence';
assert.ok(process.argv[3], 'Pass the run export (JSON) of the failed task');
const original = JSON.parse(readFileSync(resolve(process.argv[3]), 'utf8'));
const endpoint = original.run.endpoint, model = original.run.model;
const output = join(root, 'tests/.tmp', `live-provider-recovery-${Date.now()}`);
const profile = join(output, 'profile'), workspace = join(output, 'workspace');
for (const path of [profile, workspace]) mkdirSync(path, { recursive: true });
const installed = join(process.env.APPDATA, 'spark-chat');
const credentialFiles = ['config.env', 'config.secrets.json', 'Local State'];
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const originalHashes = Object.fromEntries(credentialFiles.map(name => [name, existsSync(join(installed, name)) ? hash(join(installed, name)) : null]));
const proof = { realProvider: true, realElectron: true, cannedResponses: false, cuts: [], forwarded: [], passed: false,
  endpoint, model, stage, buildId: readFileSync(join(stage, build, 'BUILD_ID'), 'utf8').trim() };
let app, page, proxy, upstreamBase, runId, proxyFailure;
const pending = new Set(), deadline = Date.now() + 12 * 60_000;
const route = `/relay-forward/${randomBytes(24).toString('hex')}`;
const query = (sql, ...args) => {
  const database = new DatabaseSync(join(profile, 'spark-chat.db'), { readOnly: true });
  try { return database.prepare(sql).all(...args); } finally { database.close(); }
};
const api = (path, body) => page.evaluate(async ({ path, body }) => {
  const response = await fetch(path, { signal: AbortSignal.timeout(15000), ...(body === undefined ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  const value = await response.json(); if (!response.ok) throw new Error(`${path}: ${response.status} ${value.error || ''}`); return value;
}, { path, body });
const wait = ms => new Promise(done => setTimeout(done, ms));
async function forward(request, response) {
  if (!request.url?.startsWith(`${route}/`)) { response.writeHead(404).end(); return; }
  const abort = new AbortController(); pending.add(abort);
  response.on('close', () => abort.abort());
  try {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks), suffix = request.url.slice(route.length);
    const parsed = body.length ? JSON.parse(body.toString()) : {};
    const nativeOllama = suffix === '/api/chat';
    const isTurn = (suffix === '/chat/completions' || nativeOllama) && parsed.stream === true && parsed.model === model && parsed.tools?.length;
    // The second outage occurs only after the first has recovered and a real file
    // appeared in this initially empty fixture. Observe the actual files because
    // the provider may legitimately create them through run_command as well.
    const writes = ['sorted.txt', 'total.txt'].filter(name => existsSync(join(workspace, name))).length;
    const cut = isTurn && (proof.cuts.length === 0 || (proof.cuts.length === 1 && writes > proof.cuts[0].writes && existsSync(join(workspace, 'sorted.txt'))));
    const headers = {};
    for (const name of ['content-type', 'authorization', 'accept']) if (request.headers[name]) headers[name] = request.headers[name];
    const remote = await fetch(`${nativeOllama ? upstreamBase.replace(/\/v1$/, '') : upstreamBase}${suffix}`, { method: request.method, headers,
      ...(body.length ? { body } : {}), signal: AbortSignal.any([abort.signal, AbortSignal.timeout(300000)]) });
    const record = { request: proof.forwarded.length + 1, status: remote.status, streamed: Boolean(isTurn), writes, cut: false, bytes: 0 };
    proof.forwarded.push(record);
    response.writeHead(remote.status, { 'content-type': remote.headers.get('content-type') || 'application/octet-stream', 'cache-control': 'no-store' });
    if (!remote.body) { response.end(); return; }
    const reader = remote.body.getReader(), decoder = new TextDecoder(); let lines = '';
    try {
      for (;;) {
        const next = await reader.read(); if (next.done) break;
        record.bytes += next.value.length;
        // Parse complete frames only to locate genuine content. Forward the
        // original bytes untouched; never manufacture tokens or tool calls.
        lines += decoder.decode(next.value, { stream: true });
        const frames = lines.split(nativeOllama ? /\r?\n/ : /\r?\n\r?\n/); lines = frames.pop();
        let semantic = false, terminal = false;
        for (const frame of frames) for (const line of frame.split(/\r?\n/)) if (nativeOllama || line.startsWith('data:')) {
          const text = nativeOllama ? line.trim() : line.slice(5).trim(); if (text === '[DONE]') { terminal = true; continue; }
          try {
            const data = JSON.parse(text);
            if (nativeOllama) {
              if (data.done) terminal = true;
              if (data.message?.content || data.message?.thinking || data.message?.tool_calls?.length) semantic = true;
            }
            for (const choice of data.choices || []) {
              if (choice.finish_reason) terminal = true;
              const delta = choice.delta || {};
              if (delta.content || delta.reasoning_content || delta.reasoning || delta.tool_calls?.some(call => call.function?.arguments || call.function?.name)) semantic = true;
            }
          } catch { /* Provider non-JSON frame; preserved unchanged. */ }
        }
        // A provider that sends a whole answer in one terminal chunk cannot be
        // honestly treated as a partially streamed interruption: leave it alone.
        response.write(next.value);
        if (cut && remote.ok && semantic && !terminal) {
          record.cut = true;
          proof.cuts.push({ request: record.request, writes, bytes: record.bytes, at: Date.now(),
            actualSavedArtifact: existsSync(join(workspace, 'sorted.txt')) ? hash(join(workspace, 'sorted.txt')) : null });
          response.end(); abort.abort(); await reader.cancel().catch(() => {}); return;
        }
      }
      response.end();
    } finally { reader.releaseLock(); }
  } catch (error) {
    if (!abort.signal.aborted) {
      proxyFailure = `${error.name}: forwarding failed`; // Never log provider headers or credentials.
      if (!response.headersSent) response.writeHead(502); response.end();
    }
  } finally { pending.delete(abort); }
}
try {
  for (const name of credentialFiles.filter(name => name !== 'Local State')) if (originalHashes[name]) copyFileSync(join(installed, name), join(profile, name));
  const encryptedKey = JSON.parse(readFileSync(join(installed, 'Local State'), 'utf8')).os_crypt?.encrypted_key;
  assert.equal(typeof encryptedKey, 'string'); writeFileSync(join(profile, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: encryptedKey } }));
  const configPath = join(profile, 'config.env'), config = readFileSync(configPath, 'utf8');
  const urlKey = `LLM_${endpoint.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_URL`;
  const pattern = new RegExp(`^${urlKey}=(.*)$`, 'm'), found = config.match(pattern);
  assert.ok(found, 'Configured real endpoint URL must exist'); upstreamBase = found[1].trim().replace(/^['"]|['"]$/g, '').replace(/\/$/, '');
  const upstream = new URL(upstreamBase); assert.ok(['https:', 'http:'].includes(upstream.protocol));
  assert.ok(!upstream.username && !upstream.password && !upstream.search && !upstream.hash);
  proxy = createServer((request, response) => { void forward(request, response); });
  proxy.listen(0, '127.0.0.1'); await once(proxy, 'listening');
  writeFileSync(configPath, config.replace(pattern, `${urlKey}=http://127.0.0.1:${proxy.address().port}${route}`));
  writeFileSync(join(workspace, 'source.txt'), '19\n2\n11\n2\n7\n', 'utf8');
  const checker = join(workspace, 'verify-fixture.ps1');
  writeFileSync(checker, "$ErrorActionPreference='Stop'\n$numbers = @(Get-Content -LiteralPath source.txt | Where-Object { $_.Trim() } | ForEach-Object { [int]$_ } | Sort-Object -Unique)\n$actual = @(Get-Content -LiteralPath sorted.txt | Where-Object { $_.Trim() } | ForEach-Object { [int]$_ })\nif (($numbers -join ',') -ne ($actual -join ',')) { throw 'Sorted values differ' }\n$sum = ($numbers | Measure-Object -Sum).Sum\nif ([int](Get-Content -LiteralPath total.txt -Raw).Trim() -ne $sum) { throw 'Total differs' }\nWrite-Output 'PASS'\n");
  proof.checkerHash = hash(checker);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'spark-chat.db'),
    SPARK_CHAT_CONFIG_FILE: configPath, SPARK_AGENT_HOME: join(profile, 'agent'), SPARK_LOG_DIR: join(profile, 'logs'), AGENT_WORKSPACE: workspace,
    AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', OBSIDIAN_VAULT: '',
    REDUCER_ENDPOINT: '', REDUCER_MODEL: '', X_SEARCH_ENDPOINT: '', IMAGE_GENERATOR_ENDPOINT: '', LLAMA_MODEL_DIRS: join(output, 'no-models') });
  const launcher = join(output, 'launch.cjs');
  writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);});import(${JSON.stringify(pathToFileURL(join(stage, 'electron/main.js')).href)});`);
  app = await _electron.launch({ executablePath: join(stage, 'node_modules/electron/dist/electron.exe'), args: [launcher], cwd: launchFolder(join(output, 'launch')), env, timeout: 60000 });
  page = await appWindow(app); await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  const settings = await api('/api/agent-settings');
  proof.protocol = settings.connections.endpoints.find(item => item.id === endpoint)?.type;
  assert.ok(['openai', 'ollama'].includes(proof.protocol), 'Live recovery test supports OpenAI and native Ollama');
  await api('/api/agent-settings', { ...settings.settings, revision: settings.revision, maxRounds: 0, maxTaskRequests: 0,
    maxRunSeconds: 600, contextTokens: 32768, maxOutputTokens: 4096, approvalMode: 'auto', typeSafeEnabled: false, reducerEndpoint: '', reducerModel: '' });
  const coding = await api('/api/coding-orchestration');
  await api('/api/coding-orchestration', { ...(coding.config || coding), autoRouting: false });
  const bots = (await api('/api/bots')).bots, spark = bots.find(bot => bot.id === 'spark');
  await api('/api/bots', { ...spark, endpoint, model, handoffs: false, teammates: [] });
  const conversation = (await api('/api/conversations', { title: 'Real provider transport recovery', bot_id: spark.id })).conversation;
  const prompt = 'Work directly using local file tools, without delegation. Read source.txt. Create sorted.txt with the unique numbers sorted numerically ascending, one per line. Then read the saved sorted.txt and create total.txt containing their sum as one decimal integer. Read both saved outputs and run acceptance checks for their exact contents. Define the task contract before modifying files. Its command check must run the supplied, immutable checker ./verify-fixture.ps1 with expected stdout PASS; inspect it if needed but do not edit it or source.txt. The supplied checker is compatible with this PowerShell shell. Do not invent input or substitute a verbal answer for files. Finish with a short verified summary.';
  await page.evaluate(async body => { const response = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`Admission ${response.status}`); await response.body?.cancel();
  }, { conversationId: conversation.id, endpoint, model, message: { content: prompt, attachments: [] } });
  let finished;
  while (Date.now() < deadline) {
    const run = query('SELECT id,status,error,stats FROM runs WHERE conversation_id=? ORDER BY rowid DESC LIMIT 1', conversation.id)[0];
    if (run) { runId = run.id; if (run.status !== 'running') { finished = run; break; } }
    await wait(500);
  }
  assert.ok(finished, 'Real provider run must settle before the test deadline');
  proof.run = { id: finished.id, status: finished.status, error: finished.error, stats: JSON.parse(finished.stats || '{}') };
  writeFileSync(join(output, 'run.json'), JSON.stringify(await api(`/api/runs/${runId}/receipt`), null, 2));
  assert.equal(proxyFailure, undefined); assert.equal(finished.status, 'completed', finished.error);
  assert.equal(proof.cuts.length, 2, 'Two actual partial streams must be interrupted, separated by real saved work');
  assert.equal(proof.cuts[0].actualSavedArtifact, null); assert.ok(proof.cuts[1].actualSavedArtifact);
  assert.ok(proof.cuts[1].writes > proof.cuts[0].writes);
  assert.equal(readFileSync(join(workspace, 'sorted.txt'), 'utf8').trim().replaceAll('\r', ''), '2\n7\n11\n19');
  assert.equal(readFileSync(join(workspace, 'total.txt'), 'utf8').trim(), '39');
  assert.equal(hash(checker), proof.checkerHash, 'The supplied acceptance checker must remain unchanged');
  const rows = query("SELECT name,state,content FROM messages WHERE run_id=? AND role='tool'", runId);
  proof.completedTools = rows.filter(row => row.state === 'done').map(row => row.name);
  proof.recoveries = query("SELECT count(*) n FROM messages WHERE run_id=? AND role='tool' AND name='recover_stream'", runId)[0].n;
  proof.executableInterruptedCalls = query("SELECT count(*) n FROM messages WHERE run_id=? AND state='rejected' AND tool_calls NOT IN ('','[]')", runId)[0].n;
  assert.ok(proof.recoveries >= 2); assert.equal(proof.executableInterruptedCalls, 0, 'Interrupted call fragments cannot execute');
  assert.ok(rows.some(row => row.name === 'verify_task' && JSON.parse(row.content).passed === true));
  proof.passed = true;
} catch (error) {
  proof.failure = `${error.name}: ${error.message}`; process.exitCode = 1;
} finally {
  if (page && !page.isClosed() && runId) await api(`/api/runs/${runId}/stop`, {}).catch(() => {});
  await app?.close().catch(() => {});
  for (const controller of pending) controller.abort(); proxy?.closeAllConnections();
  if (proxy) await new Promise(done => proxy.close(done));
  for (const name of [...credentialFiles, 'config.mcp-secrets.json']) if (existsSync(join(profile, name))) unlinkSync(join(profile, name));
  proof.installedConfigurationUnchanged = credentialFiles.every(name => originalHashes[name] === (existsSync(join(installed, name)) ? hash(join(installed, name)) : null));
  if (!proof.installedConfigurationUnchanged) { proof.passed = false; process.exitCode = 1; }
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
}
console.log(JSON.stringify({ passed: proof.passed, failure: proof.failure, proof: join(output, 'proof.json') }));
