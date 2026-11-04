// Real isolated Relay run against the user's already loaded local model.
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, launchFolder, tempWorkspace } from './helpers.mjs';
const root = process.cwd(), temp = tempWorkspace(), profile = join(temp.path, 'profile'), workspace = join(temp.path, 'workspace');
const launcher = join(temp.path, 'launch.cjs'), build = process.env.SPARK_BUILD_DIR || '.next-release';
const slots = await (await fetch('http://127.0.0.1:8080/slots', { signal: AbortSignal.timeout(5000) })).json();
assert.ok(slots.every(slot => !slot.is_processing), 'The local model must be idle before the live test.');
const model = (await (await fetch('http://127.0.0.1:8080/v1/models')).json()).data[0].id;
mkdirSync(workspace, { recursive: true }); writeFileSync(join(workspace, 'evidence.txt'), 'The observatory is open at midnight.');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile, SPARK_DEFAULT_TEAM: 'presets',
  SPARK_CHAT_DB: join(temp.path, 'history.db'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_AGENT_HOME: join(temp.path, 'agent'),
  SPARK_LOG_DIR: join(temp.path, 'logs'), AGENT_WORKSPACE: workspace, OLLAMA_LAN_DISCOVERY: 'false', AGENT_AUTO_LEARN: 'false',
  SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', TYPESAFE_ENABLED: 'false', LLM_ENDPOINTS: 'localtest',
  LLM_LOCALTEST_URL: 'http://127.0.0.1:8080/v1', LLM_LOCALTEST_TYPE: 'openai', LLM_MODEL: model });
let app, conversationId, runId, suspendedPid;
function suspendObserver(pid, suspend) {
  const source = `using System;using System.Runtime.InteropServices;public static class RelaySpectreTestNative {
    [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint rights,bool inherit,int pid);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("ntdll.dll")] static extern int NtSuspendProcess(IntPtr handle);
    [DllImport("ntdll.dll")] static extern int NtResumeProcess(IntPtr handle);
    public static void Set(int pid,bool suspend) { var handle=OpenProcess(0x0800,false,pid);if(handle==IntPtr.Zero)throw new Exception("Cannot open test observer");
      try { if((suspend?NtSuspendProcess(handle):NtResumeProcess(handle))!=0)throw new Exception("Cannot change test observer state"); } finally { CloseHandle(handle); } }
  }`;
  const command = `Add-Type -TypeDefinition @'\n${source}\n'@\n[RelaySpectreTestNative]::Set([int]$env:RELAY_SPECTRE_TEST_PID,$env:RELAY_SPECTRE_TEST_SUSPEND -eq '1')`;
  const executable = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  execFileSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, timeout: 60000,
    env: { ...env, RELAY_SPECTRE_TEST_PID: String(pid), RELAY_SPECTRE_TEST_SUSPEND: suspend ? '1' : '0' } });
}
try {
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(profile), env });
  const page = await appWindow(app); await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  const chat = await page.evaluate(async () => (await (await fetch('/api/conversations', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Independent Spectre local model trial', bot_id: 'spark' }) })).json()).conversation);
  conversationId = chat.id;
  await page.evaluate(body => { window.__spectreLive = fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(response => response.text()); },
    { conversationId, endpoint: 'localtest', model, message: { content: 'Read evidence.txt using the read_file tool, report its exact sentence, and then explain your verification process in at least 1200 words.', attachments: [] } });
  const log = join(profile, 'logs', 'spectre-supervisor.log'), deadline = Date.now() + 300000;
  let observed = false, evidence = false, terminal, observerFailureReported = false, observerRecovered = false, outageShown = false, staleShown = false;
  while (Date.now() < deadline) {
    if (runId && existsSync(log)) {
      const events = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
      const active = events.filter(event => event.event === 'run_activity' && event.runId === runId);
      observed ||= active.length > 0; evidence ||= active.some(event => event.lastEvidenceAt !== null);
    }
    const runs = await page.evaluate(async id => (await (await fetch(`/api/conversations/${id}`)).json()).runs || [], conversationId);
    if (runs.length) {
      runId = runs.at(-1).id;
      if (runs.at(-1).status !== 'running') { terminal = runs.at(-1).status; break; }
      if (observed && !observerFailureReported) {
        await page.reload();
        await page.locator(`.sp-rail-row[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
        const activeSummary = page.locator('.sp-receipt > summary').last(); await activeSummary.waitFor(); await activeSummary.click();
        const outage = page.getByLabel('Independent Spectre observation').getByText('Observation unavailable.', { exact: true });
        const pids = await app.evaluate(() => process._getActiveHandles()
          .filter(handle => Number.isSafeInteger(handle.pid) && handle.pid > 0 && handle.spawnargs?.some(arg => String(arg).endsWith('spectre-watchdog.js')))
          .map(handle => handle.pid));
        assert.equal(pids.length, 1);
        await app.evaluate((_electron, pid) => process.kill(pid), pids[0]);
        const outageResult = outage.waitFor({ timeout: 12000 }).then(() => true, () => false);
        const restartDeadline = Date.now() + 15000;
        while (Date.now() < restartDeadline && !observerRecovered) {
          const sample = await page.evaluate(async id => (await (await fetch(`/api/runs/${id}/task`)).json()).independent, runId);
          if (sample?.available === false) observerFailureReported = true;
          if (observerFailureReported && sample?.available === true) observerRecovered = true;
          if (!observerRecovered) await new Promise(resolve => setTimeout(resolve, 100));
        }
        assert.equal(observerFailureReported, true, 'An actual observer crash must be reported as unavailable.');
        assert.equal(observerRecovered, true, 'The observer must restart and resume reading the real task.');
        outageShown = await outageResult;
        assert.equal(outageShown, true, 'The real UI must show the observer outage.');
        if (process.platform === 'win32') {
          const panel = page.getByLabel('Independent Spectre observation');
          await panel.getByText(/Sampled/).waitFor({ timeout: 15000 });
          const resumed = await app.evaluate(() => process._getActiveHandles()
            .filter(handle => Number.isSafeInteger(handle.pid) && handle.pid > 0 && handle.spawnargs?.some(arg => String(arg).endsWith('spectre-watchdog.js')))
            .map(handle => handle.pid));
          assert.equal(resumed.length, 1); suspendedPid = resumed[0]; suspendObserver(suspendedPid, true);
          try {
            await panel.getByText('The independent observation is out of date.', { exact: true }).waitFor({ timeout: 45000 });
            staleShown = true;
          } finally { suspendObserver(suspendedPid, false); suspendedPid = undefined; }
          await panel.getByText('The independent observation is out of date.', { exact: true }).waitFor({ state: 'hidden', timeout: 20000 });
        }
      }
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  assert.ok(runId && terminal, 'The real local model run must finish.');
  const observeDeadline = Date.now() + 20000;
  while ((!observed || !evidence) && Date.now() < observeDeadline) {
    if (existsSync(log)) {
      const events = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
      const active = events.filter(event => event.event === 'run_activity' && event.runId === runId);
      observed ||= active.length > 0; evidence ||= active.some(event => event.lastEvidenceAt !== null);
    }
    if (!observed || !evidence) await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.equal(terminal, 'completed'); assert.equal(observed, true, 'The independent process must record the real run.');
  assert.equal(evidence, true, 'The independent process must record new evidence from the real tool call.');
  let details; const snapshotDeadline = Date.now() + 15000;
  while (Date.now() < snapshotDeadline) {
    details = await page.evaluate(async id => (await (await fetch(`/api/runs/${id}/task`)).json()).independent, runId);
    if (details?.available && details.run?.runId === runId && details.run?.lastEvidenceAt) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.equal(details.available, true); assert.equal(details.run?.runId, runId); assert.ok(details.run?.lastEvidenceAt);
  await page.reload(); await page.locator(`.sp-rail-row[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  const summary = page.locator('.sp-receipt > summary').last(); await summary.waitFor(); await summary.click();
  const independent = page.getByLabel('Independent Spectre observation');
  await independent.getByText('Independent Spectre observation', { exact: true }).waitFor();
  assert.match(await independent.innerText(), /Last new evidence:/);
  await independent.getByText(/recorded state: completed/).waitFor({ timeout: 25000 });
  assert.doesNotMatch(await independent.innerText(), /completed · finishing/, 'A terminal run must not appear to still be finishing.');
  await independent.scrollIntoViewIfNeeded();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.ok(await independent.evaluate(element => element.scrollWidth <= element.clientWidth + 1), 'The observation fits the desktop panel.');
  const capture = async name => {
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http'));
      return (await window.webContents.capturePage()).toPNG().toString('base64');
    });
    writeFileSync(join(root, 'tests/.tmp', name), Buffer.from(png, 'base64'));
  };
  await capture('spectre-independent-desktop.png');
  await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http')); window.setMinimumSize(320, 500); window.setContentSize(390, 844); });
  await independent.scrollIntoViewIfNeeded();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.ok(await independent.evaluate(element => element.scrollWidth <= element.clientWidth + 1), 'The observation fits a narrow window.');
  await capture('spectre-independent-narrow.png');
  assert.ok(observerFailureReported && observerRecovered && outageShown && (process.platform !== 'win32' || staleShown), 'Exercise the real observer outage and stale-state warning.');
  console.log(JSON.stringify({ passed: true, actualElectron: true, actualModel: model, status: terminal, observed, evidenceObserved: evidence,
    observerFailureReported, observerRecovered, outageShown, staleShown, initialSampleStatus: details.run.status, apiAndUi: true }));
} finally {
  if (suspendedPid) try { suspendObserver(suspendedPid, false); } catch { /* App cleanup still runs. */ }
  if (app) await app.close().catch(() => {});
  const log = join(profile, 'logs', 'spectre-supervisor.log');
  if (existsSync(log)) copyFileSync(log, join(root, 'tests/.tmp/spectre-last-live-events.jsonl'));
  temp.cleanup();
}
