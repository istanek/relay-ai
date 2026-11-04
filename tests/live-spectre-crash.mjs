// Exploratory regression for the unresolved forced-Electron-exit case.
// This currently fails when Playwright manages the app on tested Windows; the
// direct-launch counterpart passes. Investigate the launcher-dependent behavior.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, launchFolder, tempWorkspace } from './helpers.mjs';

const root = process.cwd(), temp = tempWorkspace(), profile = join(temp.path, 'profile');
const launcher = join(temp.path, 'launch.cjs'), build = process.env.SPARK_BUILD_DIR || '.next-release';
if (!existsSync(join(root, build, 'standalone', 'server.js'))) throw new Error('Build the standalone app first.');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile,
  SPARK_CHAT_DB: join(temp.path, 'history.db'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
  SPARK_AGENT_HOME: join(temp.path, 'agent'), AGENT_WORKSPACE: join(temp.path, 'workspace'),
  SPARK_LOG_DIR: join(temp.path, 'logs'), OLLAMA_LAN_DISCOVERY: 'false', AGENT_AUTO_LEARN: 'false', SPARK_MCP_HIDDEN: '*' });
let app, observerPid;
try {
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(profile), env });
  const page = await appWindow(app); await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  await new Promise(resolve => setTimeout(resolve, 3000));
  const observers = await app.evaluate(() => process._getActiveHandles()
    .filter(handle => Number.isSafeInteger(handle.pid) && handle.pid > 0 && handle.spawnargs?.some(arg => String(arg).endsWith('spectre-watchdog.js')))
    .map(handle => handle.pid));
  assert.equal(observers.length, 1); observerPid = observers[0];
  const parent = app.process(), exited = new Promise(resolve => parent.once('exit', resolve));
  parent.kill(); await exited;
  const log = join(profile, 'logs', 'spectre-supervisor.log'), deadline = Date.now() + 12000;
  while (!(existsSync(log) && readFileSync(log, 'utf8').split('\n').some(line => line && JSON.parse(line).event === 'parent_disconnected'))) {
    if (Date.now() > deadline) throw new Error('Spectre did not record the real Electron parent disconnect.');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  while (true) {
    try { process.kill(observerPid, 0); } catch (error) { if (error.code === 'ESRCH') break; throw error; }
    if (Date.now() > deadline) throw new Error('Spectre remained alive after its parent exited.');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  observerPid = undefined;
  console.log(JSON.stringify({ passed: true, realElectron: true, parentKilled: true, disconnectRecorded: true, observerExited: true }));
} finally {
  if (app) await app.close().catch(() => {});
  if (observerPid) try { process.kill(observerPid); } catch { /* Already exited. */ }
  temp.cleanup();
}
