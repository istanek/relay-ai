// Real packaged Electron, public Hugging Face download and local vLLM inference.
// Never shares the user's profile, workspace, model process or port.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { _electron } from 'playwright';
assert.equal(process.platform, 'linux');
const option = name => process.argv[process.argv.indexOf(name) + 1];
const exe = resolve(option('--exe')), settings = JSON.parse(readFileSync(option('--settings'), 'utf8'));
const output = resolve(option('--output')); mkdirSync(output, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'relay-library-window-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|HOME|USER|LOGNAME|LANG|DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|XDG_SESSION_TYPE|DBUS_SESSION_BUS_ADDRESS)$/.test(k)));
Object.assign(env, { NODE_ENV: 'production', SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'chat.db'),
  SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'), AGENT_WORKSPACE: join(profile, 'workspace'),
  OLLAMA_LAN_DISCOVERY: 'false', TYPESAFE_ENABLED: 'false', AGENT_AUTO_LEARN: 'false' });
const proof = { passed: false, mockedServices: false, profile, startedAt: new Date().toISOString(), checks: [] };
const record = s => { proof.checks.push(s); console.log(new Date().toISOString(), s); writeFileSync(join(output, 'progress.json'), JSON.stringify(proof, null, 2)); };
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, timeout = 30000) { const end = Date.now() + timeout; while (Date.now() < end) { const result = await fn(); if (result) return result; await wait(300); } throw Error('Condition timed out'); }
let app, page; const errors = [];
async function api(path, body, method) {
  return page.evaluate(async ({ path, body, method }) => {
    const r = await fetch(path, { method: method || (body ? 'POST' : 'GET'), ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    return { status: r.status, data: await r.json() };
  }, { path, body, method });
}
async function search() {
  await page.getByRole('tab', { name: 'Get models', exact: true }).click();
  await page.getByRole('textbox', { name: 'Search Hugging Face', exact: true }).fill('Qwen3-0.6B');
  // 2026-12-19: the redesign of 3.3.0 lists the sections of Settings beside every page, and one of them is "Search"
  // (app/SettingsNavigation.tsx:10, a button of the list at :71): the window has two buttons of that name, and a click
  // on two elements is refused. The one meant is the library's (app/ModelLibrary.tsx:330), inside the Local models
  // page (.sp-lm, app/VllmLocalModels.tsx:72), as scripts/ui-local-models-page.mjs names it since the redesign.
  await page.locator('.sp-lm').getByRole('button', { name: 'Search', exact: true }).click();
  await page.locator('.sp-hub-results button').filter({ has: page.locator('strong', { hasText: /^Qwen\/Qwen3-0.6B$/ }) }).click({ timeout: 45000 });
  await page.getByRole('button', { name: 'Download model files', exact: true }).waitFor();
  await until(() => page.getByRole('button', { name: 'Download model files', exact: true }).isEnabled(), 60000);
}
try {
  app = await _electron.launch({ executablePath: exe, cwd: profile, env, timeout: 60000 });
  page = await until(() => app.windows().find(p => p.url().startsWith('http')), 60000);
  page.on('pageerror', e => errors.push(e.message));
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  const windowState = () => app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('http')); return { visible: w?.isVisible(), fullscreen: w?.isFullScreen(), bounds: w?.getBounds() }; });
  const unauthorized = await fetch(new URL('/api/desktop-window', page.url()), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'close' }) });
  assert.equal(unauthorized.status, 401); record('unauthenticated window action rejected');
  proof.initialWindow = await windowState();
  proof.windowBridge = (await api('/api/desktop-window')).data;
  if (proof.initialWindow.fullscreen) {
    await page.getByRole('button', { name: 'Exit full screen', exact: true }).click();
    await until(async () => !(await windowState()).fullscreen);
  }
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await until(async () => (await windowState()).fullscreen);
  await page.getByRole('button', { name: 'Exit full screen', exact: true }).click();
  await until(async () => !(await windowState()).fullscreen);
  await page.getByRole('button', { name: 'Minimize window', exact: true }).click();
  await until(async () => !(await windowState()).visible);
  await new Promise((resolve, reject) => { const child = spawn(exe, [], { cwd: profile, env, stdio: 'ignore' }); child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(Error('Second-instance launcher failed'))); });
  await until(async () => (await windowState()).visible);
  record('actual Hyprland full-screen/restore, hide and second-instance launcher restore');
  assert.equal((await api('/api/local-models/vllm', { ...settings, port: 8001, gpuMemoryUtilization: .12, contextTokens: 32768, maxSequences: 1, batchTokens: 512, autoRestore: false, models: [] })).status, 200);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Local models', exact: true }).click();
  await search();
  await page.screenshot({ path: join(output, 'review-download.png') });
  await page.getByRole('button', { name: 'Download model files', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel download', exact: true }).click({ timeout: 15000 });
  await until(async () => (await api('/api/model-library')).data.downloads.some(j => j.status === 'cancelled'), 60000);
  assert.equal((await api('/api/local-models')).data.models.length, 0);
  record('actual Hugging Face search/review/download cancellation; partial files never listed as installed');
  await search();
  await page.getByRole('button', { name: 'Download model files', exact: true }).click();
  const job = await until(async () => {
    const jobs = (await api('/api/model-library')).data.downloads;
    const latest = jobs.sort((a, b) => b.created - a.created)[0];
    if (latest?.status === 'failed') throw Error(latest.error);
    return latest?.status === 'completed' && latest;
  }, 900000);
  proof.download = { repo: job.repo, total: job.total, destination: job.destination };
  const manifest = JSON.parse(readFileSync(join(job.destination, 'spark-model.json'), 'utf8'));
  assert.match(manifest.revision, /^[a-f0-9]{40}$/);
  const hub = await (await fetch(`https://huggingface.co/api/models/${job.repo}/revision/${manifest.revision}?blobs=true`)).json();
  proof.weightHashes = [];
  for (const file of hub.siblings.filter(f => /\.safetensors$/.test(f.rfilename))) {
    const data = readFileSync(join(job.destination, file.rfilename));
    const hash = createHash('sha256').update(data).digest('hex'); assert.equal(hash, file.lfs.sha256);
    proof.weightHashes.push({ file: file.rfilename, sha256: hash, bytes: data.length });
  }
  await page.getByRole('tab', { name: 'Installed', exact: true }).click();
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.getByRole('button', { name: 'Load', exact: true }).waitFor();
  record('public Qwen checkpoint downloaded, pinned weights independently hash-verified and listed in Installed');
  await page.screenshot({ path: join(output, 'installed.png') });
  await page.getByRole('button', { name: 'Load', exact: true }).click();
  const server = await until(async () => {
    const s = (await api('/api/local-models?status=1')).data.server;
    if (s.error) {
      const runtime = (await api('/api/local-models/vllm')).data;
      writeFileSync(join(output, 'vllm-startup.log'), runtime.log || '');
      throw Error(s.error);
    }
    return s.running && s.ours && !s.loading && s;
  }, 600000);
  proof.model = server.model; proof.serverPid = server.pid;
  const response = await fetch('http://127.0.0.1:8001/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: server.model, messages: [{ role: 'user', content: 'Say hello in one short sentence.' }], max_tokens: 64, temperature: 0, chat_template_kwargs: { enable_thinking: false } }), signal: AbortSignal.timeout(120000) });
  assert.equal(response.status, 200); const answer = await response.json();
  assert.ok(answer.choices?.[0]?.message?.content?.length); proof.answer = answer.choices[0].message.content;
  record('downloaded checkpoint loaded by managed vLLM and returned a real model response');
  await page.getByRole('tab', { name: 'Advanced', exact: true }).click();
  assert.equal(await page.getByText('Hugging Face access', { exact: true }).isVisible(), true);
  assert.equal(await page.getByText('llama-server executable', { exact: true }).count(), 0);
  await page.screenshot({ path: join(output, 'advanced-window-controls.png') });
  const closing = app.waitForEvent('close', { timeout: 30000 });
  await page.getByRole('button', { name: 'Close window', exact: true }).click(); await closing;
  await until(async () => { try { await fetch('http://127.0.0.1:8001/health', { signal: AbortSignal.timeout(500) }); return false; } catch { return true; } });
  record('close button exits actual app and releases only its owned vLLM server');
  assert.deepEqual(errors, []); proof.passed = true;
} catch (error) {
  proof.error = String(error.stack || error); process.exitCode = 1;
  if (page) await page.screenshot({ path: join(output, 'failure.png') }).catch(() => {});
}
finally { if (app) await app.close().catch(() => {}); proof.rendererErrors = errors; proof.finishedAt = new Date().toISOString(); writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2)); }
