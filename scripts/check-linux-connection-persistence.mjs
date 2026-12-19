// Real Linux desktop / keyring / settings-save / application-restart regression.
// Uses only an isolated profile and dummy credentials; no model service or mocks.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron } from 'playwright';

assert.equal(process.platform, 'linux');
const option = name => { const i = process.argv.indexOf(name); assert.ok(i > 0 && process.argv[i + 1], `Missing ${name}`); return resolve(process.argv[i + 1]); };
const executable = option('--exe'), launcher = option('--launcher'), output = option('--output');
mkdirSync(output, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'relay-connections-'));
const workspace = join(profile, 'saved-workspace'), fallback = join(profile, 'fallback-workspace');
mkdirSync(workspace);
const secret = `persistence-probe-${randomUUID()}`;
writeFileSync(join(profile, 'config.env'), [
  'LLM_ENDPOINTS=vllm,office', 'LLM_VLLM_URL=http://127.0.0.1:9/v1', 'LLM_VLLM_TYPE=openai', 'LLM_VLLM_LABEL=Local saved',
  'LLM_OFFICE_URL=http://127.0.0.1:9/v1', 'LLM_OFFICE_TYPE=openai', 'LLM_OFFICE_LABEL=Office saved',
  `LLM_OFFICE_KEY=${secret}`, 'LLM_MODEL=persistence-probe', 'LLM_CONTEXT_TOKENS=32768', 'LLM_MAX_TOKENS=4096',
  'OLLAMA_LAN_DISCOVERY=false', 'TYPESAFE_ENABLED=false', 'AGENT_AUTO_LEARN=false', `AGENT_WORKSPACE=${workspace}`, ''
].join('\n'));
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const wrapper = join(profile, 'launch.sh');
const writeLauncher = faulty => writeFileSync(wrapper, `#!/usr/bin/env bash\n${faulty ? 'export LLM_ENDPOINTS=vllm\n' : ''}exec bash ${[launcher, executable, profile, fallback].map(quote).join(' ')} "$@"\n`, { mode: 0o700 });
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|HOME|USER|LOGNAME|LANG|DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|XDG_CURRENT_DESKTOP|XDG_SESSION_TYPE|DBUS_SESSION_BUS_ADDRESS)$/.test(k)));
const proof = { passed: false, mockedServices: false, personalProfileUsed: false, profile, startedAt: new Date().toISOString(), checks: [] };
let app, page; const errors = [];
const record = message => { proof.checks.push(message); console.log(message); };
async function launch() {
  app = await _electron.launch({ executablePath: wrapper, cwd: profile, env, timeout: 60000 });
  const until = Date.now() + 60000;
  page = null;
  while (!page && Date.now() < until) {
    page = app.windows().find(p => p.url().startsWith('http'));
    if (!page) await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(page, 'Actual desktop window must open');
  page.setDefaultTimeout(15000);
  page.on('pageerror', e => errors.push(e.message));
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
}
async function settings() {
  return page.evaluate(async () => { const r = await fetch('/api/agent-settings'); if (!r.ok) throw Error(`settings ${r.status}`); return r.json(); });
}
async function close() {
  const exited = app.waitForEvent('close', { timeout: 30000 });
  await page.getByRole('button', { name: 'Close window', exact: true }).click();
  await exited; app = null;
}
try {
  writeLauncher(true); await launch();
  assert.deepEqual((await settings()).connections.endpoints.map(e => e.id), ['vllm']);
  assert.match(readFileSync(join(profile, 'config.env'), 'utf8'), /^LLM_ENDPOINTS=vllm,office$/m);
  record('Reproduced old launcher: saved connections stay on disk but environment hides office');
  await close();
  writeLauncher(false); await launch();
  let state = await settings();
  assert.deepEqual(state.connections.endpoints.map(e => e.id), ['vllm', 'office']);
  assert.equal(state.connections.endpoints.find(e => e.id === 'office').keyConfigured, true);
  assert.equal(state.keyProtection, 'os'); assert.equal(state.keyNotice, '');
  assert.equal(await app.evaluate((_e, expected) => process.env.LLM_OFFICE_KEY === expected, secret), true);
  assert.equal(await app.evaluate(() => process.env.AGENT_WORKSPACE), workspace);
  assert.ok(!readFileSync(join(profile, 'config.env'), 'utf8').includes(secret));
  record('Corrected launcher restores both connections, OS-encrypted key and saved workspace');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const region = page.getByRole('region', { name: 'Settings', exact: true });
  const card = region.getByRole('region', { name: 'Office saved', exact: true });
  await card.locator('.sp-connection-heading').click();
  await card.getByRole('textbox', { name: 'Name', exact: true }).fill('Office persisted');
  const saved = page.waitForResponse(r => r.url().endsWith('/api/agent-settings') && r.request().method() === 'POST');
  await region.getByRole('button', { name: 'Save settings', exact: true }).click();
  assert.equal((await saved).status(), 200);
  // 2026-12-19: the redesign of 3.3.0 keeps Settings open after Save settings (app/AgentSettings.tsx:211, save() closes
  // only when it was asked for on leaving, :263). With nothing unsaved the footer offers Done in its place
  // (app/AgentSettings.tsx:601-603), and Done closes Settings, as scripts/ui-settings-footer.mjs does it. On main the
  // save itself closed Settings (0e29acb:app/AgentSettings.tsx:223), which is what the wait below was written for.
  await region.getByRole('button', { name: 'Done', exact: true }).click();
  await region.waitFor({ state: 'hidden' });
  record('Saved an actual Connections UI edit with the existing encrypted key retained');
  await close(); await launch();
  state = await settings();
  assert.deepEqual(state.connections.endpoints.map(e => e.id), ['vllm', 'office']);
  const office = state.connections.endpoints.find(e => e.id === 'office');
  assert.equal(office.label, 'Office persisted'); assert.equal(office.keyConfigured, true);
  assert.equal(await app.evaluate((_e, expected) => process.env.LLM_OFFICE_KEY === expected, secret), true);
  assert.equal(state.keyProtection, 'os'); assert.equal(state.keyNotice, '');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const reopened = page.getByRole('region', { name: 'Settings', exact: true });
  await reopened.getByRole('region', { name: 'Office persisted', exact: true }).waitFor();
  await page.screenshot({ path: join(output, 'connections-after-restart.png') });
  record('After real close and relaunch: both connections, edited name and decryptable key survived');
  await reopened.getByRole('button', { name: 'Close settings', exact: true }).click();
  await close();
  assert.deepEqual(errors, []); proof.passed = true;
} catch (error) {
  proof.error = String(error.stack || error); process.exitCode = 1;
  try { await page?.screenshot({ path: join(output, 'failure.png') }); } catch {}
} finally {
  try { await app?.close(); } catch (e) { proof.cleanupError = String(e); proof.passed = false; process.exitCode = 1; }
  proof.rendererErrors = errors; proof.finishedAt = new Date().toISOString();
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
}
console.log(JSON.stringify(proof, null, 2));
