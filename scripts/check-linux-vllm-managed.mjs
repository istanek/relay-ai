// Native packaged UI + actual vLLM. Requires an existing GPU runtime/checkpoint.
// --external-only verifies that an already-running external server is left alone.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { _electron } from 'playwright';

assert.equal(process.platform, 'linux');
const option = name => process.argv[process.argv.indexOf(name) + 1];
const exe = resolve(option('--exe')), settings = JSON.parse(readFileSync(option('--settings'), 'utf8'));
const output = resolve(option('--output')); mkdirSync(output, { recursive: true });
// Never put a live Electron profile inside the build tree: its transient
// SingletonCookie/Socket symlinks break Next's source tracing.
const profile = mkdtempSync(join(tmpdir(), 'relay-vllm-check-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|HOME|USER|LOGNAME|LANG|DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|XDG_SESSION_TYPE|DBUS_SESSION_BUS_ADDRESS)$/.test(key)));
Object.assign(env, { NODE_ENV: 'production', SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'chat.db'), SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'),
  SPARK_AGENT_HOME: join(profile, 'agent'), AGENT_WORKSPACE: join(profile, 'workspace'), OLLAMA_LAN_DISCOVERY: 'false', TYPESAFE_ENABLED: 'false', AGENT_AUTO_LEARN: 'false',
  LLM_ENDPOINTS: 'local_vllm', LLM_LOCAL_VLLM_URL: `http://127.0.0.1:${settings.port}/v1`, LLM_LOCAL_VLLM_TYPE: 'openai', LLM_LOCAL_VLLM_LABEL: 'Local · vLLM',
  LLM_MODEL: settings.models[0].name, LLM_CONTEXT_TOKENS: String(settings.contextTokens), LLM_ENABLE_THINKING: 'false' });
const proof = { passed: false, realModel: true, mockedServices: false, profile, startedAt: new Date().toISOString(), externalOnly: process.argv.includes('--external-only'), uiOnly: process.argv.includes('--ui-only'), checks: [] };
const record = label => { proof.checks.push(label); console.log(new Date().toISOString(), label); writeFileSync(join(output, 'progress.json'), JSON.stringify(proof, null, 2)); };
let app, page;
const errors = [];
const wait = ms => new Promise(done => setTimeout(done, ms));
async function until(fn, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { const result = await fn(); if (result) return result; await wait(300); }
  throw new Error('Timed out waiting for actual vLLM lifecycle');
}
async function api(path, body, method) {
  return page.evaluate(async ({ path, body, method }) => {
    const response = await fetch(path, { method: method || (body ? 'POST' : 'GET'), ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: await response.json() };
  }, { path, body, method });
}
const state = async () => (await api('/api/local-models?status=1')).data.server;
async function open() {
  app = await _electron.launch({ executablePath: exe, cwd: profile, env, timeout: 60000 });
  page = await until(() => app.windows().find(win => !win.isClosed() && win.url().startsWith('http')), 60000);
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
}
async function localPage() {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('button', { name: 'Local models', exact: true }).click();
  await page.getByText('Linux · vLLM', { exact: true }).waitFor();
}
async function ready() {
  return until(async () => {
    const s = await state(); if (s.error) throw Error(s.error); return s.running && s.ours && !s.loading && s;
  }, 900000);
}
async function noServer() {
  await until(async () => { try { await fetch(`http://127.0.0.1:${settings.port}/health`, { signal: AbortSignal.timeout(500) }); return false; } catch { return true; } }, 15000);
}
try {
  await open();
  if (proof.externalOnly) {
    const initial = await state(); assert.equal(initial.runtime, 'vllm'); assert.equal(initial.running, true); assert.equal(initial.ours, false);
    const saved = await api('/api/local-models/vllm', settings); assert.equal(saved.status, 200, JSON.stringify(saved.data));
    const load = await api('/api/local-models', { file: settings.models[0].id }); assert.equal(load.status, 409); assert.match(load.data.error, /already in use/);
    const stopped = await api('/api/local-models', undefined, 'DELETE'); assert.equal(stopped.data.stopped, false);
    assert.equal((await state()).running, true); record('actual external vLLM survives Load rejection and Stop');
    await localPage(); assert.equal(await page.getByRole('button', { name: 'Load', exact: true }).isEnabled(), false);
    await page.screenshot({ path: join(output, 'external.png') });
  } else if (proof.uiOnly) {
    const saved = await api('/api/local-models/vllm', { ...settings, autoRestore: false }); assert.equal(saved.status, 200, JSON.stringify(saved.data));
    for (const theme of ['light', 'dark']) {
      assert.equal((await api('/api/ui-preferences', { theme }, 'PATCH')).status, 200);
      await page.reload(); await localPage(); await page.getByRole('tab', { name: 'Advanced', exact: true }).click();
      // A configured environment stays folded: its fields are read after the block is opened.
      const block = page.locator('details', { hasText: 'Environment and server details' });
      assert.equal(await block.evaluate(element => element.open), false); await block.locator('summary').click();
      const field = page.getByLabel('Python executable', { exact: true }); await field.waitFor();
      assert.equal(await field.inputValue(), settings.python);
      await field.scrollIntoViewIfNeeded();
      proof[`${theme}FieldStyle`] = await field.evaluate(el => ({ color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor, radius: getComputedStyle(el).borderRadius }));
      // 2026-12-19: NOT FOLLOWED, left as written for the owner to decide. The redesign of 3.3.0 gives every text field
      // of Settings a 6px radius (app/settingsDesign.css:129-134, specificity 0,3,1), which outweighs this form's own
      // 8px (app/VllmLocalModels.module.css:9, specificity 0,2,1; on main nothing outweighed it). Read from the source,
      // not run: the field now measures '6px' and this assertion fails. Either the vLLM form keeps its 8px (a change of
      // the styles) or this line expects 6px.
      assert.equal(proof[`${theme}FieldStyle`].radius, '8px');
      await page.screenshot({ path: join(output, `advanced-${theme}.png`) });
    }
    assert.notEqual(proof.lightFieldStyle.background, proof.darkFieldStyle.background);
    record('actual persisted light/dark themes and vLLM form render correctly');
    await page.getByRole('tab', { name: 'Installed', exact: true }).click();
    await page.getByRole('button', { name: 'Load', exact: true }).click();
    const start = Date.now();
    await page.getByRole('button', { name: 'Cancel loading', exact: true }).click({ timeout: 2000 });
    await until(async () => { const s = await state(); return !s.pid && !s.loading; }); await noServer();
    proof.cancelMilliseconds = Date.now() - start;
    record('Cancel is available immediately during runtime preflight; no server remains');
  } else {
    await localPage(); await page.getByRole('tab', { name: 'Advanced', exact: true }).click();
    await page.getByLabel('Python executable', { exact: true }).fill(settings.python);
    await page.getByLabel('CUDA directory (optional)', { exact: true }).fill(settings.cudaHome);
    await page.getByLabel('Model cache directory', { exact: true }).fill(settings.cacheDirectory);
    await page.getByLabel('Port', { exact: true }).fill(String(settings.port));
    await page.getByLabel('Context window', { exact: true }).fill(String(settings.contextTokens));
    await page.getByLabel('GPU memory fraction', { exact: true }).fill(String(settings.gpuMemoryUtilization));
    await page.getByLabel('Concurrent sequences', { exact: true }).fill(String(settings.maxSequences));
    await page.getByLabel('Batch tokens', { exact: true }).fill(String(settings.batchTokens));
    await page.getByLabel('Load the last model when Relay starts', { exact: true }).check();
    await page.getByRole('button', { name: 'Save vLLM settings', exact: true }).click();
    await page.getByText('Saved. These settings apply to the next Load.', { exact: true }).waitFor();
    await page.screenshot({ path: join(output, 'advanced.png') });
    const model = settings.models[0];
    // 2026-12-19, found while following the redesign of 3.3.0 but older than it: no view is named "Add model". Since
    // 628fdbf0 (2026-11-08) the views are Installed, Get models and Advanced (app/VllmLocalModels.tsx:11), and the form
    // for a checkpoint stands on Get models in a disclosure that starts closed, "Add a checkpoint manually or configure
    // parsers" (details#vllm-manual, app/VllmLocalModels.tsx:148-159): it is opened before its fields are filled.
    await page.getByRole('tab', { name: 'Get models', exact: true }).click();
    const manual = page.locator('#vllm-manual');
    if (!await manual.evaluate(element => element.open)) await manual.locator('summary').click();
    await page.getByLabel('Model name', { exact: true }).fill(model.name);
    await page.getByLabel('Checkpoint folder or Hugging Face repository', { exact: true }).fill(model.source);
    await page.getByLabel('Tool parser', { exact: true }).fill(model.toolParser);
    await page.getByLabel('Reasoning parser', { exact: true }).fill(model.reasoningParser);
    await page.getByRole('button', { name: 'Save model', exact: true }).click();
    await page.getByRole('button', { name: 'Load', exact: true }).waitFor();
    const stored = (await api('/api/local-models/vllm')).data.settings;
    assert.equal(stored.contextTokens, settings.contextTokens); assert.equal(stored.models[0].source, model.source);
    record('real settings and model registration through UI');
    const invalid = await api('/api/local-models/vllm', { ...stored, gpuMemoryUtilization: 1.5 }); assert.equal(invalid.status, 409);
    assert.deepEqual((await api('/api/local-models/vllm')).data.settings, stored);
    await page.getByRole('button', { name: 'Load', exact: true }).click();
    await until(async () => (await state()).pid);
    await page.getByRole('button', { name: 'Cancel loading', exact: true }).click();
    await until(async () => { const s = await state(); return !s.pid && !s.loading; });
    await noServer(); record('Cancel loading releases owned process and port');
    await page.getByRole('button', { name: 'Load', exact: true }).click();
    const started = Date.now(), serving = await ready(); proof.loadMilliseconds = Date.now() - started;
    assert.equal(serving.model, model.name); assert.equal(serving.contextTokens, settings.contextTokens); assert.equal(serving.slots, settings.maxSequences);
    await page.getByRole('button', { name: 'Stop', exact: true }).waitFor();
    await page.screenshot({ path: join(output, 'serving.png') });
    assert.equal(await page.getByText(/llama\.cpp/).filter({ visible: true }).count(), 0);
    const bot = (await api('/api/bots')).data.bots.find(b => b.id === 'spark'); assert.equal(bot.model, model.name); assert.equal(bot.endpoint, 'local_vllm');
    const c = (await api('/api/conversations', { title: 'Managed vLLM real response', bot_id: 'spark' })).data.conversation;
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    // 2026-12-19: the redesign of 3.3.0 gave a history row two buttons of its own, the chat itself (.sp-rail-item,
    // app/ChatHistory.tsx:75) and "Actions for <title>" (.rs-more, app/ChatHistory.tsx:83), where the chat was its only
    // one (0e29acb:app/page.tsx:1577; Rename and Delete stood in a span). "> button" names both now, and a click on two
    // elements is refused: the chat's button is named, as it was meant.
    await page.reload(); await page.locator(`[data-conversation-id="${c.id}"] > button.sp-rail-item`).click();
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Reply with exactly VLLM_READY. Do not use tools or delegate.');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    const run = await until(async () => { const r = (await api(`/api/conversations/${c.id}`)).data.runs.at(-1); return r && r.status !== 'running' && r; }, 120000);
    assert.equal(run.status, 'completed');
    const conversation = (await api(`/api/conversations/${c.id}`)).data;
    assert.ok(conversation.messages.some(m => m.role === 'assistant' && m.content?.includes('VLLM_READY')));
    proof.run = { id: run.id, status: run.status }; record('Load registers and selects model; actual chat responds');
    await app.close(); app = undefined; await noServer(); record('app exit stops its managed server');
    await open(); const restored = await ready(); assert.equal(restored.model, model.name); assert.equal(restored.contextTokens, settings.contextTokens);
    record('real restart restores model and saved memory settings');
    await localPage();
    await page.getByRole('button', { name: 'Reload', exact: true }).click();
    await until(async () => { const s = await state(); return s.pid && s.pid !== restored.pid && s.loading; }, 30000);
    await page.getByRole('button', { name: 'Cancel loading', exact: true }).click();
    await until(async () => { const s = await state(); return !s.pid && !s.loading; }); await noServer();
    record('Reload replaces only owned server; Cancel prevents replacement from serving');
    await app.close(); app = undefined; await open(); await wait(3000);
    assert.equal((await state()).ours, false); assert.equal((await state()).loading, null); await noServer();
    record('Stop clears startup selection');
  }
  assert.deepEqual(errors, []); proof.passed = true;
} catch (error) { proof.error = String(error.stack || error); process.exitCode = 1; try { await page?.screenshot({ path: join(output, 'failure.png'), timeout: 5000 }); } catch {} }
finally {
  try { await app?.close(); } catch (error) { proof.cleanupError = String(error); proof.passed = false; process.exitCode = 1; }
  proof.rendererErrors = errors; proof.endedAt = new Date().toISOString();
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2)); console.log(JSON.stringify(proof, null, 2));
}
