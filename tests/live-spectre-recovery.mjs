// Kill a real isolated desktop during a real local-model task, then reopen its profile.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, launchFolder, tempWorkspace } from './helpers.mjs';

const root = process.cwd(), temp = tempWorkspace(), profile = join(temp.path, 'profile'), workspace = join(temp.path, 'workspace');
const launcher = join(temp.path, 'launch.cjs'), build = process.env.SPARK_BUILD_DIR || '.next-release';
const slots = await (await fetch('http://127.0.0.1:8080/slots', { signal: AbortSignal.timeout(5000) })).json();
assert.ok(slots.every(slot => !slot.is_processing), 'The local model must be idle before the recovery test.');
const model = (await (await fetch('http://127.0.0.1:8080/v1/models')).json()).data[0].id;
mkdirSync(workspace, { recursive: true }); writeFileSync(join(workspace, 'evidence.txt'), 'This isolated recovery record is unchanged.');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile, SPARK_DEFAULT_TEAM: 'presets',
  SPARK_CHAT_DB: join(temp.path, 'history.db'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_AGENT_HOME: join(temp.path, 'agent'),
  SPARK_LOG_DIR: join(temp.path, 'logs'), AGENT_WORKSPACE: workspace, OLLAMA_LAN_DISCOVERY: 'false', AGENT_AUTO_LEARN: 'false',
  SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', TYPESAFE_ENABLED: 'false', LLM_ENDPOINTS: 'localtest',
  LLM_LOCALTEST_URL: 'http://127.0.0.1:8080/v1', LLM_LOCALTEST_TYPE: 'openai', LLM_MODEL: model });
let app;
try {
  const launch = () => _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(profile), env });
  app = await launch();
  let page = await appWindow(app); await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  const chat = await page.evaluate(async () => (await (await fetch('/api/conversations', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Real crash recovery', bot_id: 'spark' }) })).json()).conversation);
  await page.evaluate(body => { window.__relayRecovery = fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(response => response.text()).catch(() => 'disconnected'); },
    { conversationId: chat.id, endpoint: 'localtest', model, message: { content: 'Read evidence.txt with the read_file tool. Then provide a detailed, 2500 word explanation of the evidence and your verification process.', attachments: [] } });
  let runId, evidence = false; const started = Date.now(), deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    const data = await page.evaluate(async id => (await (await fetch(`/api/conversations/${id}`)).json()).runs || [], chat.id);
    const run = data.at(-1); if (run) { runId = run.id; assert.equal(run.status, 'running', 'The real task ended before the crash.'); }
    if (runId) {
      const status = await page.evaluate(async id => (await (await fetch(`/api/runs/${id}/task`)).json()).independent, runId);
      if (status?.run?.lastEvidenceAt) { evidence = true; break; }
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.ok(runId && evidence, 'The actual observer must see tool evidence before the crash.');
  const oldPid = await app.evaluate(() => process.pid);
  const exited = new Promise(resolve => app.process().once('exit', resolve));
  process.kill(oldPid, 'SIGKILL'); await exited; await app.close().catch(() => {}); app = undefined;
  assert.throws(() => process.kill(oldPid, 0), { code: 'ESRCH' });
  app = await launch(); page = await appWindow(app); await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  const recovered = await page.evaluate(async id => (await (await fetch(`/api/conversations/${id}`)).json()).runs || [], chat.id);
  assert.equal(recovered.length, 1, 'A crash must not replay or create a second task.');
  assert.equal(recovered[0].id, runId); assert.equal(recovered[0].status, 'interrupted');
  assert.equal(readFileSync(join(workspace, 'evidence.txt'), 'utf8'), 'This isolated recovery record is unchanged.');
  await new Promise(resolve => setTimeout(resolve, 5000));
  const later = await page.evaluate(async id => (await (await fetch(`/api/conversations/${id}`)).json()).runs || [], chat.id);
  assert.equal(later.length, 1); assert.equal(later[0].status, 'interrupted');
  const idleDeadline = Date.now() + 60000; let idle = false;
  while (Date.now() < idleDeadline) {
    idle = (await (await fetch('http://127.0.0.1:8080/slots', { signal: AbortSignal.timeout(5000) })).json()).every(slot => !slot.is_processing);
    if (idle) break; await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.ok(idle, 'The first model request must end before starting the Stop test.');
  const stopChat = await page.evaluate(async () => (await (await fetch('/api/conversations', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Stop before real crash', bot_id: 'spark' }) })).json()).conversation);
  await page.evaluate(body => { window.__relayStopCrash = fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(response => response.text()).catch(() => 'disconnected'); },
    { conversationId: stopChat.id, endpoint: 'localtest', model, message: { content: 'Read evidence.txt with the read_file tool and explain it in detail.', attachments: [] } });
  let stopRun, modelProcessing = false; const stopDeadline = Date.now() + 60000;
  while (Date.now() < stopDeadline) {
    const runs = await page.evaluate(async id => (await (await fetch(`/api/conversations/${id}`)).json()).runs || [], stopChat.id);
    if (runs.at(-1)?.status === 'running') stopRun = runs.at(-1).id;
    modelProcessing ||= (await (await fetch('http://127.0.0.1:8080/slots', { signal: AbortSignal.timeout(5000) })).json()).some(slot => slot.is_processing);
    if (stopRun && modelProcessing) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(stopRun && modelProcessing, 'The second real model request must be running before Stop.');
  const stopped = await page.evaluate(async id => { const response = await fetch(`/api/runs/${id}/stop`, { method: 'POST' }); return response.status; }, stopRun);
  assert.equal(stopped, 200, 'Stop must be durably accepted before crashing the app.');
  const stoppedPid = await app.evaluate(() => process.pid), stoppedExit = new Promise(resolve => app.process().once('exit', resolve));
  process.kill(stoppedPid, 'SIGKILL'); await stoppedExit; await app.close().catch(() => {}); app = undefined;
  assert.throws(() => process.kill(stoppedPid, 0), { code: 'ESRCH' });
  app = await launch(); page = await appWindow(app); await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  const stopRecovered = await page.evaluate(async id => (await (await fetch(`/api/conversations/${id}`)).json()).runs || [], stopChat.id);
  assert.equal(stopRecovered.length, 1); assert.equal(stopRecovered[0].id, stopRun);
  assert.equal(stopRecovered[0].status, 'stopped', 'An accepted Stop must survive the crash and never turn into Continue.');
  console.log(JSON.stringify({ passed: true, realElectron: true, actualModel: model, realToolEvidence: evidence, elapsedMs: Date.now() - started,
    oldProcessExited: true, statusAfterRestart: recovered[0].status, acceptedStopAfterRestart: stopRecovered[0].status, automaticReplay: false }));
} finally { if (app) await app.close().catch(() => {}); temp.cleanup(); }
