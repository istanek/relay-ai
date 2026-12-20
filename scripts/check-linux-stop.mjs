// Opt-in native Linux AppImage + real local vLLM cancellation. No mocked model.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';

assert.equal(process.platform, 'linux');
assert.ok(process.argv[2], 'Pass the AppImage path');
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const endpoint = 'http://127.0.0.1:8000';
const response = await fetch(endpoint + '/v1/models', { signal: AbortSignal.timeout(5000) });
assert.equal(response.status, 200);
const model = (await response.json()).data[0].id;
const profile = mkdtempSync(join(tmpdir(), 'relay-linux-stop-'));
const output = join(root, 'tests/.tmp', `linux-stop-${Date.now()}`);
mkdirSync(output, { recursive: true }); mkdirSync(join(profile, 'workspace'));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(PATH|HOME|USER|LOGNAME|LANG|DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|XDG_SESSION_TYPE|DBUS_SESSION_BUS_ADDRESS)$/.test(key)));
Object.assign(env, { NODE_ENV: 'production', SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'chat.db'),
  SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'), AGENT_WORKSPACE: join(profile, 'workspace'),
  LLM_ENDPOINTS: 'live', LLM_LIVE_URL: endpoint + '/v1', LLM_LIVE_TYPE: 'openai', LLM_LIVE_LABEL: 'Actual local cancellation', LLM_MODEL: model,
  LLM_ENABLE_THINKING: 'false', LLM_CONTEXT_TOKENS: '32768', LLM_MAX_TOKENS: '4096',
  OLLAMA_LAN_DISCOVERY: 'false', TYPESAFE_ENABLED: 'false', AGENT_AUTO_LEARN: 'false', LLAMA_PORT: '1', LLAMA_MODEL_DIRS: join(profile, 'no-models') });
const proof = { passed: false, realModel: true, mockedServices: false, model, startedAt: new Date().toISOString(), output };
let app, page;
const errors = [];
const api = (path, body) => page.evaluate(async ({ path, body }) => {
  const r = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  if (!r.ok) throw Error(`${path}: ${r.status}`);
  return r.json();
}, { path, body });
async function until(check, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await check(); if (value) return value; await new Promise(done => setTimeout(done, 200)); }
  throw Error('Timed out waiting for actual lifecycle state');
}
try {
  app = await _electron.launch({ executablePath: realpathSync(resolve(process.argv[2])), cwd: profile, env, timeout: 60000 });
  page = await until(() => app.windows().find(win => !win.isClosed() && win.url().startsWith('http')), 60000);
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  const coder = (await api('/api/bots')).bots.find(bot => bot.id === 'coder'); assert.ok(coder);
  await api('/api/bots', { ...coder, endpoint: 'live', model, handoffs: false, teammates: [] });
  const chat = (await api('/api/conversations', { title: 'Linux real Stop check', bot_id: coder.id })).conversation;
  await page.reload();
  await page.getByRole('button', { name: /^Choose bot:/ }).click();
  await page.getByRole('navigation', { name: 'Bots', exact: true }).getByRole('button', { name: coder.name, exact: true }).click();
  // 2026-12-19: the redesign of 3.3.0 gave a history row two buttons of its own, the chat itself (.sp-rail-item,
  // app/ChatHistory.tsx:75) and "Actions for <title>" (.rs-more, app/ChatHistory.tsx:83), where the chat was its only
  // one (0e29acb:app/page.tsx:1577; Rename and Delete stood in a span). "> button" names both now, and a click on two
  // elements is refused: the chat's button is named, as it was meant.
  await page.locator(`[data-conversation-id="${chat.id}"] > button.sp-rail-item`).click();
  const send = async text => {
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
  };
  await send('This is a local UI cancellation test. Write 150 detailed numbered paragraphs explaining sorting algorithms. Do not use tools or delegate.');
  const running = await until(async () => {
    const run = (await api(`/api/conversations/${chat.id}`)).runs.at(-1);
    return run?.status === 'running' && run;
  });
  await until(async () => {
    const metrics = await (await fetch(endpoint + '/metrics', { signal: AbortSignal.timeout(3000) })).text();
    return Number(/^vllm:num_requests_running(?:\{[^}]*\})?\s+([\d.]+)/m.exec(metrics)?.[1]) > 0;
  }, 60000);
  proof.providerRequestObserved = true;
  const stopStarted = Date.now();
  await page.getByRole('button', { name: 'Stop agent', exact: true }).click();
  const stopped = await until(async () => {
    const run = (await api(`/api/conversations/${chat.id}`)).runs.find(run => run.id === running.id);
    return run?.status !== 'running' && run;
  }, 10000);
  proof.stopMilliseconds = Date.now() - stopStarted; proof.stoppedStatus = stopped.status;
  assert.equal(stopped.status, 'stopped'); assert.ok(proof.stopMilliseconds < 3000, 'Stop must not wait for model completion');
  await until(async () => {
    const metrics = await (await fetch(endpoint + '/metrics', { signal: AbortSignal.timeout(3000) })).text();
    return /^vllm:num_requests_running(?:\{[^}]*\})?\s+0(?:\.0)?$/m.test(metrics);
  }, 10000);
  proof.providerIdleAfterStop = true;
  await send('Reply with exactly LINUX_READY. Do not use tools or delegate.');
  const next = await until(async () => {
    const run = (await api(`/api/conversations/${chat.id}`)).runs.at(-1);
    return run?.id !== running.id && run?.status !== 'running' && run;
  }, 60000);
  assert.equal(next.status, 'completed');
  const resumed = await api(`/api/conversations/${chat.id}`);
  const answer = resumed.messages.filter(message => message.role === 'assistant' && message.runId === next.id).map(message => message.content || '').join('\n');
  assert.match(answer, /LINUX_READY/);
  proof.newTaskAfterStop = { id: next.id, status: next.status };
  proof.modelServerStillHealthy = (await fetch(endpoint + '/health')).status === 200;
  assert.equal(proof.modelServerStillHealthy, true); assert.deepEqual(errors, []);
  writeFileSync(join(output, 'after-stop.png'), await page.screenshot({ timeout: 15000 }));
  proof.passed = true;
} catch (error) { proof.error = String(error.stack || error); process.exitCode = 1; }
finally {
  try { await app?.close(); } catch (error) { proof.cleanupError = String(error); proof.passed = false; process.exitCode = 1; }
  const target = realpathSync(profile);
  assert.ok(target.startsWith(realpathSync(tmpdir()) + sep) && basename(target).startsWith('relay-linux-stop-'));
  if (!proof.cleanupError) { rmSync(target, { recursive: true, force: true }); proof.ownedProfileRemoved = true; }
  proof.errors = errors; proof.finishedAt = new Date().toISOString();
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2) + '\n');
}
console.log(JSON.stringify(proof, null, 2));
