// Suspend the actual observer of an isolated production Electron app.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, launchFolder, tempWorkspace } from './helpers.mjs';

const root = process.cwd(), temp = tempWorkspace(), profile = join(temp.path, 'profile'), launcher = join(temp.path, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: process.env.SPARK_BUILD_DIR || '.next-release', SPARK_CHAT_PROFILE: profile,
  SPARK_CHAT_DB: join(temp.path, 'history.db'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_AGENT_HOME: join(temp.path, 'agent'),
  AGENT_WORKSPACE: join(temp.path, 'workspace'), SPARK_LOG_DIR: join(temp.path, 'logs'), OLLAMA_LAN_DISCOVERY: 'false', AGENT_AUTO_LEARN: 'false', SPARK_MCP_HIDDEN: '*' });
let app, suspended;
try {
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(profile), env });
  const page = await appWindow(app); await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  const observers = () => app.evaluate(() => process._getActiveHandles().filter(handle => Number.isSafeInteger(handle.pid) && handle.pid > 0
    && handle.spawnargs?.some(arg => String(arg).endsWith('spectre-watchdog.js'))).map(handle => handle.pid));
  let old; const ready = Date.now() + 20000;
  while (Date.now() < ready) { const pids = await observers(); if (pids.length === 1) { old = pids[0]; break; } await new Promise(resolve => setTimeout(resolve, 200)); }
  assert.ok(old);
  if (process.platform === 'win32') {
    const native = 'using System;using System.Runtime.InteropServices;public static class FrozenSpectre { [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint rights,bool inherit,int pid); [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h); [DllImport("ntdll.dll")] static extern int NtSuspendProcess(IntPtr h); public static void Run(int pid) { var h=OpenProcess(0x0800,false,pid); if(h==IntPtr.Zero)throw new Exception("Cannot open observer"); try { if(NtSuspendProcess(h)!=0)throw new Exception("Cannot suspend observer"); } finally { CloseHandle(h); } } }';
    execFileSync(join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `Add-Type -TypeDefinition @'\n${native}\n'@\n[FrozenSpectre]::Run([int]$env:RELAY_TEST_PID)`], { windowsHide: true, env: { ...env, RELAY_TEST_PID: String(old) }, timeout: 15000 });
  } else process.kill(old, 'SIGSTOP');
  suspended = old;
  let unavailable = false, replacement; const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    const state = await app.evaluate(() => globalThis.__sparkSpectreObservation);
    unavailable ||= state?.available === false;
    const pids = await observers();
    if (unavailable && pids.length === 1 && pids[0] !== old && state?.available === true) { replacement = pids[0]; break; }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.ok(unavailable, 'The real app must report the frozen observer as unavailable.');
  assert.ok(replacement, 'The real app must replace the frozen observer and obtain a new sample.');
  assert.throws(() => process.kill(old, 0), { code: 'ESRCH' }); suspended = undefined;
  await app.close(); app = undefined;
  console.log(JSON.stringify({ passed: true, realElectron: true, frozenObserverReported: unavailable, restartedAfterExit: true, observationResumed: true }));
} finally { if (suspended) try { process.kill(suspended, 'SIGKILL'); } catch { /* Already gone. */ } if (app) await app.close().catch(() => {}); temp.cleanup(); }
