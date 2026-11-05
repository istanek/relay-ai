// Long, real local-model task in an isolated desktop profile; no remote providers.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { backup, DatabaseSync } from 'node:sqlite';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, launchFolder, tempWorkspace } from './helpers.mjs';

const root = process.cwd(), temp = tempWorkspace(), profile = join(temp.path, 'profile'), workspace = join(temp.path, 'workspace');
// --source-proof is a short completion test, never reported as a long soak.
const sourceProof = process.argv.includes('--source-proof');
const output = process.env.RELAY_SOAK_LOG || join(root, 'tests/.tmp/spectre-soak.jsonl');
const durationMs = sourceProof ? 600000 : Math.min(7200000, Math.max(3600000, Number(process.env.RELAY_SOAK_MS) || 3600000));
const workloadFiles = Math.min(10000, Math.max(1, Math.floor(Number(process.env.RELAY_SOAK_ITEMS) || (sourceProof ? 12 : 180))));
const sample = value => appendFileSync(output, `${JSON.stringify({ at: new Date().toISOString(), ...value })}\n`);
const slots = await (await fetch('http://127.0.0.1:8080/slots', { signal: AbortSignal.timeout(5000) })).json();
assert.ok(slots.every(slot => !slot.is_processing), 'The local model must be idle before the soak test.');
const model = (await (await fetch('http://127.0.0.1:8080/v1/models')).json()).data[0].id;
mkdirSync(join(workspace, 'records'), { recursive: true });
for (let i = 1; i <= workloadFiles; i++) {
  const id = String(i).padStart(3, '0'), latency = i % 7 === 0 ? 620 : 120 + (i % 50), errors = i % 11 === 0 ? 8 : i % 3;
  writeFileSync(join(workspace, 'records', `service-${id}.txt`), `Service: service-${id}\nRegion: ${['north', 'south', 'east', 'west'][i % 4]}\nP95 latency ms: ${latency}\nError rate percent: ${errors}\nOwner: team-${i % 9}\nNotes: regular synthetic reliability sample ${id}.\n`);
}
writeFileSync(join(workspace, 'rules.txt'), 'A service is critical when p95 latency exceeds 500 ms OR its error rate is greater than 5 percent. Otherwise it is normal.\n');
const launcher = join(temp.path, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: process.env.SPARK_BUILD_DIR || '.next-release', SPARK_CHAT_PROFILE: profile,
  SPARK_DEFAULT_TEAM: 'presets', SPARK_CHAT_DB: join(temp.path, 'history.db'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
  SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_LOG_DIR: join(temp.path, 'logs'), AGENT_WORKSPACE: workspace,
  AGENT_MAX_RUN_SECONDS: '7200', SPARK_TASK_MAX_ROUNDS: '1000', OLLAMA_LAN_DISCOVERY: 'false', AGENT_AUTO_LEARN: 'false',
  SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', TYPESAFE_ENABLED: 'false', LLM_ENDPOINTS: 'localtest',
  LLM_LOCALTEST_URL: 'http://127.0.0.1:8080/v1', LLM_LOCALTEST_TYPE: 'openai', LLM_MODEL: model });
let app, runId, conversationId, terminal, started = Date.now(), consecutiveErrors = 0;
try {
  sample({ event: 'starting', model, durationMs, workloadFiles, sourceProof });
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(profile), env });
  // Keep the machine awake for this unattended run without keeping its display on;
  // Electron releases this blocker automatically when the isolated app exits.
  await app.evaluate(({ powerSaveBlocker }) => powerSaveBlocker.start('prevent-app-suspension'));
  const page = await appWindow(app); await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  conversationId = (await page.evaluate(async () => (await (await fetch('/api/conversations', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Long reliability analysis', bot_id: 'spark' }) })).json()).conversation)).id;
  const message = sourceProof
    ? `Audit the ${workloadFiles} records in records/. First define a task contract with objective "Audit the records", finalReviews [], and two requirements: (1) "All ${workloadFiles} records were individually read with read_file", kind behavior, with a source_read check targeting records and expected "${workloadFiles}"; (2) "audit.csv exists", kind artifact with a file_exists check for audit.csv. Read rules.txt, then every individual record with read_file. Apply the exact thresholds without a generated script, write audit.csv with header service,region,latency,error_rate,classification and all ${workloadFiles} rows. Call verify_task and report its real result and the critical services. Source exposure alone does not prove classification; check your classifications against the source values.`
    : `Perform a careful reliability audit of the ${workloadFiles} independent service records in records/. Read rules.txt first. Inspect every individual service record with the file-reading tool, and classify it against those exact thresholds. Do not guess values. Track progress and continue until all ${workloadFiles} are inspected. Write a CSV named audit.csv with one row per service (service,region,latency,error_rate,classification), then verify the counts and explain critical patterns and the checks performed. Do not substitute a script that generates the analysis; inspect and reason through the records.`;
  await page.evaluate(body => { window.__relaySoak = fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(response => response.text()); },
    { conversationId, endpoint: 'localtest', model, message: { content: message, attachments: [] } });
  started = Date.now();
  while (Date.now() - started < durationMs) {
    try {
      const state = await page.evaluate(async ({ conversationId, runId }) => {
        const response = await fetch(`/api/conversations/${conversationId}`, { signal: AbortSignal.timeout(10000) });
        const data = await response.json(), run = (data.runs || []).at(-1);
        const id = run?.id || runId;
        const detail = id ? await fetch(`/api/runs/${id}/task`, { signal: AbortSignal.timeout(10000) }).then(r => r.json()) : null;
        return { run, independent: detail?.independent };
      }, { conversationId, runId });
      runId = state.run?.id || runId; consecutiveErrors = 0;
      const resource = await app.evaluate(async ({ app }) => ({ pid: process.pid, memory: await process.getProcessMemoryInfo(), metrics: app.getAppMetrics().map(item => ({ pid: item.pid, type: item.type, cpu: item.cpu.percentCPUUsage, workingSetSize: item.memory.workingSetSize })) }));
      sample({ event: 'sample', elapsedMs: Date.now() - started, runId, status: state.run?.status || 'starting', independent: state.independent,
        resources: resource, outputExists: existsSync(join(workspace, 'audit.csv')) });
      if (state.run && state.run.status !== 'running') { terminal = state.run.status; break; }
    } catch (error) { sample({ event: 'sample_error', elapsedMs: Date.now() - started, error: String(error), consecutiveErrors: ++consecutiveErrors }); }
    await new Promise(resolve => setTimeout(resolve, 15000));
  }
  if (!terminal && runId) {
    const response = await page.evaluate(async id => { const r = await fetch(`/api/runs/${id}/stop`, { method: 'POST' }); return { status: r.status, body: await r.text() }; }, runId);
    sample({ event: 'duration_reached_stop_requested', elapsedMs: Date.now() - started, response });
    for (let i = 0; i < 30; i++) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      const runs = await page.evaluate(async id => (await (await fetch(`/api/conversations/${id}`)).json()).runs || [], conversationId);
      const run = runs.find(item => item.id === runId); if (run && run.status !== 'running') { terminal = run.status; break; }
    }
  }
  const csvPath = join(workspace, 'audit.csv'), csv = existsSync(csvPath) ? readFileSync(csvPath, 'utf8') : '';
  const database = new DatabaseSync(join(temp.path, 'history.db'), { readOnly: true });
  try { await backup(database, `${output}.sqlite`); } finally { database.close(); }
  if (csv) writeFileSync(`${output}.csv`, csv);
  sample({ event: 'finished', elapsedMs: Date.now() - started, runId, status: terminal || 'unsettled', csvLines: csv ? csv.split(/\r?\n/).filter(Boolean).length : 0,
    observedOneHour: Date.now() - started >= 3600000 });
  if (sourceProof) {
    assert.equal(terminal, 'completed', 'The source-proof task must actually complete.');
    const [header, ...rows] = csv.trim().split(/\r?\n/).map(row => row.split(','));
    assert.deepEqual(header, ['service', 'region', 'latency', 'error_rate', 'classification']);
    assert.equal(rows.length, workloadFiles);
    for (let i = 1; i <= workloadFiles; i++) {
      const id = `service-${String(i).padStart(3, '0')}`, row = rows.find(row => row[0] === id);
      assert.ok(row, `Missing ${id}`);
      assert.deepEqual(row, [id, ['north', 'south', 'east', 'west'][i % 4], String(i % 7 === 0 ? 620 : 120 + i % 50),
        String(i % 11 === 0 ? 8 : i % 3), i % 7 === 0 || i % 11 === 0 ? 'critical' : 'normal']);
    }
    const archive = new DatabaseSync(`${output}.sqlite`, { readOnly: true });
    try {
      const result = archive.prepare("SELECT content FROM messages WHERE run_id=? AND role='tool' AND name='verify_task' AND state='done' ORDER BY rowid DESC LIMIT 1").get(runId);
      const receipt = JSON.parse(result?.content || '{}');
      assert.equal(receipt.passed, true);
      assert.ok(receipt.results.some(result => result.check.kind === 'source_read' && result.passed && result.evidence.read === workloadFiles));
    } finally { archive.close(); }
    sample({ event: 'source_proof_passed', files: workloadFiles, independentlyCorrectRows: rows.length });
  }
} catch (error) { sample({ event: 'error', elapsedMs: Date.now() - started, runId, error: String(error) }); process.exitCode = 1; }
finally { if (app) await app.close().catch(() => {}); temp.cleanup(); }
