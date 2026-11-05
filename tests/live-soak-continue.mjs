// Continue the real failed soak transcript against the real local model in a disposable copy.
import assert from 'node:assert/strict';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { backup, DatabaseSync } from 'node:sqlite';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, launchFolder, tempWorkspace } from './helpers.mjs';

const [snapshot, log] = process.argv.slice(2);
if (!snapshot || !log) throw new Error('Expected the captured test database and output log.');
const root = process.cwd(), temp = tempWorkspace(), profile = join(temp.path, 'profile'), workspace = join(temp.path, 'workspace');
const databasePath = join(temp.path, 'history.db'), launcher = join(temp.path, 'launch.cjs');
const record = value => appendFileSync(log, `${JSON.stringify({ at: new Date().toISOString(), ...value })}\n`);
const slots = await (await fetch('http://127.0.0.1:8080/slots', { signal: AbortSignal.timeout(5000) })).json();
assert.ok(slots.every(slot => !slot.is_processing), 'The local model must be idle before continuing the captured run.');
const model = (await (await fetch('http://127.0.0.1:8080/v1/models')).json()).data[0].id;
copyFileSync(snapshot, databasePath);
const db = new DatabaseSync(databasePath), previous = db.prepare('SELECT id,conversation_id,status FROM runs ORDER BY started DESC LIMIT 1').get();
assert.ok(['budget_exhausted', 'failed', 'needs_review'].includes(previous?.status), `Expected an unfinished captured run, got ${previous?.status}`);
// Only the copied transcript is relocated; the original captured database stays untouched.
db.prepare('UPDATE runs SET workspace=? WHERE conversation_id=?').run(workspace, previous.conversation_id); db.close();
mkdirSync(join(workspace, 'records'), { recursive: true });
for (let i = 1; i <= 6000; i++) {
  const id = String(i).padStart(3, '0'), latency = i % 7 === 0 ? 620 : 120 + i % 50, errors = i % 11 === 0 ? 8 : i % 3;
  writeFileSync(join(workspace, 'records', `service-${id}.txt`), `Service: service-${id}\nRegion: ${['north', 'south', 'east', 'west'][i % 4]}\nP95 latency ms: ${latency}\nError rate percent: ${errors}\nOwner: team-${i % 9}\nNotes: regular synthetic reliability sample ${id}.\n`);
}
writeFileSync(join(workspace, 'rules.txt'), 'A service is critical when p95 latency exceeds 500 ms OR its error rate is greater than 5 percent. Otherwise it is normal.\n');
// Carry forward an actual partial output from the same disposable snapshot.
// The independent validator still decides whether its rows are correct.
const previousOutput = snapshot.replace(/\.sqlite$/, '.csv');
if (previousOutput !== snapshot && existsSync(previousOutput)) copyFileSync(previousOutput, join(workspace, 'audit.csv'));
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: process.env.SPARK_BUILD_DIR || '.next-release', SPARK_CHAT_PROFILE: profile,
  SPARK_DEFAULT_TEAM: 'presets', SPARK_CHAT_DB: databasePath, SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_AGENT_HOME: join(temp.path, 'agent'),
  SPARK_LOG_DIR: join(temp.path, 'logs'), AGENT_WORKSPACE: workspace, AGENT_MAX_RUN_SECONDS: '7200', OLLAMA_LAN_DISCOVERY: 'false',
  AGENT_AUTO_LEARN: 'false', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', TYPESAFE_ENABLED: 'false', LLM_ENDPOINTS: 'localtest',
  LLM_LOCALTEST_URL: 'http://127.0.0.1:8080/v1', LLM_LOCALTEST_TYPE: 'openai', LLM_MODEL: model });
let app, runId, terminal, started = Date.now();
try {
  record({ event: 'starting', originalRunId: previous.id, model, relocatedCopy: true });
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(profile), env });
  await app.evaluate(({ powerSaveBlocker }) => powerSaveBlocker.start('prevent-app-suspension'));
  const page = await appWindow(app); await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  await page.evaluate(body => { window.__relayContinue = fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(response => response.text()); },
    { conversationId: previous.conversation_id, endpoint: 'localtest', model, resume: true, message: { content: 'Continue the previous task and finish the requested audit.', attachments: [] } });
  started = Date.now(); const deadline = started + 7200000;
  while (Date.now() < deadline) {
    const runs = await page.evaluate(async id => (await (await fetch(`/api/conversations/${id}`, { signal: AbortSignal.timeout(15000) })).json()).runs || [], previous.conversation_id);
    const run = runs.at(-1);
    if (run?.id && run.id !== previous.id) {
      runId = run.id;
      const sample = await page.evaluate(async id => (await (await fetch(`/api/runs/${id}/task`, { signal: AbortSignal.timeout(15000) })).json()).independent, runId);
      record({ event: 'sample', elapsedMs: Date.now() - started, runId, status: run.status, independent: sample, outputExists: existsSync(join(workspace, 'audit.csv')) });
      if (run.status !== 'running') { terminal = run.status; break; }
    }
    await new Promise(resolve => setTimeout(resolve, 15000));
  }
  if (!terminal && runId) {
    const response = await page.evaluate(async id => (await fetch(`/api/runs/${id}/stop`, { method: 'POST' })).status, runId);
    record({ event: 'duration_reached_stop_requested', status: response });
  }
  const output = join(workspace, 'audit.csv');
  if (existsSync(output)) writeFileSync(`${log}.csv`, readFileSync(output));
  const finalDb = new DatabaseSync(databasePath, { readOnly: true });
  try { await backup(finalDb, `${log}.sqlite`); } finally { finalDb.close(); }
  record({ event: 'finished', elapsedMs: Date.now() - started, originalRunId: previous.id, runId, status: terminal || 'unsettled', outputExists: existsSync(output) });
} catch (error) { record({ event: 'error', elapsedMs: Date.now() - started, error: String(error) }); process.exitCode = 1; }
finally { if (app) await app.close().catch(() => {}); temp.cleanup(); }
