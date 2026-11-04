// Real Electron main process and independent watchdog; no provider or run-state fixture.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, launchFolder, tempWorkspace } from './helpers.mjs';

const root = process.cwd(), temp = tempWorkspace(), profile = join(temp.path, 'profile');
const launcher = join(temp.path, 'launch.cjs');
const build = process.env.SPARK_BUILD_DIR || '.next-release';
if (!existsSync(join(root, build, 'standalone', 'server.js'))) throw new Error('Build the standalone app first.');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile,
  SPARK_CHAT_DB: join(temp.path, 'history.db'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
  SPARK_AGENT_HOME: join(temp.path, 'agent'), AGENT_WORKSPACE: join(temp.path, 'workspace'),
  SPARK_LOG_DIR: join(temp.path, 'logs'), OLLAMA_LAN_DISCOVERY: 'false', AGENT_AUTO_LEARN: 'false', SPARK_MCP_HIDDEN: '*' });
let app;
try {
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(profile), env });
  const page = await appWindow(app); await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  await new Promise(resolve => setTimeout(resolve, 3000));
  let finished = false;
  const block = app.evaluate(() => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 26000); return true; }).then(result => { finished = true; return result; });
  const log = join(profile, 'logs', 'spectre-supervisor.log'), deadline = Date.now() + 35000;
  while (!(existsSync(log) && readFileSync(log, 'utf8').includes('unresponsive'))) {
    if (Date.now() > deadline) throw new Error('Spectre did not record the real Electron freeze.');
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.equal(finished, false, 'The independent observer recorded the freeze before Electron recovered.');
  assert.equal(await block, true);
  const recoveryDeadline = Date.now() + 10000;
  while (!readFileSync(log, 'utf8').split('\n').some(line => line && JSON.parse(line).event === 'responsive')) {
    if (Date.now() > recoveryDeadline) throw new Error('Spectre did not record recovery.');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const events = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(events.map(event => event.event), ['unresponsive', 'responsive']);
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  const observers = () => app.evaluate(() => process._getActiveHandles()
    .filter(handle => Number.isSafeInteger(handle.pid) && handle.pid > 0 && handle.spawnargs?.some(arg => String(arg).endsWith('spectre-watchdog.js')))
    .map(handle => handle.pid));
  const before = await observers(); assert.equal(before.length, 1, 'Actual Electron has one independent observer.');
  await app.evaluate((_electron, pid) => process.kill(pid), before[0]);
  const restartDeadline = Date.now() + 12000;
  let after = [];
  do {
    await new Promise(resolve => setTimeout(resolve, 200)); after = await observers();
    if (Date.now() > restartDeadline) throw new Error('Electron did not restart its killed observer.');
  } while (after.length !== 1 || after[0] === before[0]);
  await app.close(); app = undefined;
  const quitDeadline = Date.now() + 5000;
  while (true) {
    try { process.kill(after[0], 0); } catch (error) { if (error.code === 'ESRCH') break; throw error; }
    if (Date.now() > quitDeadline) throw new Error('The observer remained alive after the application closed.');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  console.log(JSON.stringify({ passed: true, realElectron: true, detectedWhileBlocked: true, recovered: true, observerRestarted: true, cleanShutdown: true, logEvents: events.length }));
} finally {
  if (app) await app.close().catch(() => {});
  temp.cleanup();
}
