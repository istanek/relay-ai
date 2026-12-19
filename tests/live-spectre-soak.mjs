// Real task in an isolated desktop profile. Local by default; a reference provider
// requires an explicit URL/model/key and the --reference opt-in. Never load the
// installed profile or discover credentials here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { backup, DatabaseSync } from 'node:sqlite';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, launchFolder, tempWorkspace } from './helpers.mjs';

const root = process.cwd(), build = process.env.SPARK_BUILD_DIR || '.next-release';
assert.ok(existsSync(join(root, build, 'standalone', build, 'static')), 'Run npm run build (including bundle.mjs); an SSR-only page is not a working desktop.');
const temp = tempWorkspace(), profile = join(temp.path, 'profile'), workspace = join(temp.path, 'workspace');
// --source-proof asserts completion and source/output correctness. Its default
// is a short test; RELAY_SOAK_MS can explicitly allow a longer run.
const dataProof = process.argv.includes('--data-proof');
const outcomeProof = process.argv.includes('--outcome-proof') || dataProof;
const sourceProof = process.argv.includes('--source-proof') || outcomeProof;
const listingProof = process.argv.includes('--listing-proof');
assert.ok(!(sourceProof && listingProof), 'Select one proof mode.');
// Explicit test-profile setting only. Preserve the production default unless
// selected before launch, and record it so timings cannot hide a mode change.
const thinking = process.env.RELAY_SOAK_THINKING;
assert.ok(thinking === undefined || thinking === 'on' || thinking === 'off', 'RELAY_SOAK_THINKING must be on or off.');
// Opt in with enough real model work to inspect a growing transcript mid-run.
const checkLiveSteps = process.env.RELAY_SOAK_CHECK_LIVE_STEPS === '1';
const reference = process.argv.includes('--reference');
const endpointUrl = reference ? process.env.RELAY_SOAK_REFERENCE_URL : 'http://127.0.0.1:8080/v1';
let model;
if (reference) {
  const selected = new URL(endpointUrl);
  assert.ok(selected.protocol === 'https:' && !selected.username && !selected.password && !selected.search && !selected.hash,
    'Reference provider must use HTTPS without embedded credentials.');
  model = process.env.RELAY_SOAK_REFERENCE_MODEL;
  assert.ok(model && process.env.RELAY_SOAK_REFERENCE_KEY && !process.env.RELAY_SOAK_REFERENCE_KEY.startsWith('saved-encrypted:'),
    'Supply an explicit reference model and an in-memory credential.');
}
const output = process.env.RELAY_SOAK_LOG || join(root, 'tests/.tmp/spectre-soak.jsonl');
const durationMs = Math.min(7200000, Math.max(sourceProof || listingProof ? 1000 : 3600000,
  Number(process.env.RELAY_SOAK_MS) || (sourceProof || listingProof ? 600000 : 3600000)));
const workloadFiles = Math.min(10000, Math.max(1, Math.floor(Number(process.env.RELAY_SOAK_ITEMS) || (sourceProof ? 12 : listingProof ? 650 : 180))));
const sample = value => appendFileSync(output, `${JSON.stringify({ at: new Date().toISOString(), ...value })}\n`);
if (!reference) {
  const slots = await (await fetch('http://127.0.0.1:8080/slots', { signal: AbortSignal.timeout(5000) })).json();
  assert.ok(slots.every(slot => !slot.is_processing), 'The local model must be idle before the soak test.');
  model = (await (await fetch('http://127.0.0.1:8080/v1/models')).json()).data[0].id;
}
mkdirSync(join(workspace, 'records'), { recursive: true });
const expectedPaths = [];
const sourceHashes = new Map();
for (let i = 1; i <= workloadFiles; i++) {
  const id = String(i).padStart(3, '0'), latency = i % 7 === 0 ? 620 : 120 + (i % 50), errors = i % 11 === 0 ? 8 : i % 3;
  const name = listingProof ? `sample-${createHash('sha256').update(id).digest('hex').slice(0, 16)}.txt` : `service-${id}.txt`;
  expectedPaths.push(`records/${name}`);
  writeFileSync(join(workspace, 'records', name), `Service: service-${id}\nRegion: ${['north', 'south', 'east', 'west'][i % 4]}\nP95 latency ms: ${latency}\nError rate percent: ${errors}\nOwner: team-${i % 9}\nNotes: regular synthetic reliability sample ${id}.\n`);
  if (outcomeProof) sourceHashes.set(name, createHash('sha256').update(readFileSync(join(workspace, 'records', name))).digest('hex'));
}
writeFileSync(join(workspace, 'rules.txt'), 'A service is critical when p95 latency exceeds 500 ms OR its error rate is greater than 5 percent. Otherwise it is normal.\n');
const outcomeChecker = outcomeProof ? readFileSync(new URL('./fixtures/source-audit-check.cjs', import.meta.url)) : null;
if (outcomeChecker) writeFileSync(join(workspace, 'verify-audit.cjs'), outcomeChecker);
const launcher = join(temp.path, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile,
  SPARK_DEFAULT_TEAM: 'presets', SPARK_CHAT_DB: join(temp.path, 'history.db'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
  SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_LOG_DIR: join(temp.path, 'logs'), AGENT_WORKSPACE: workspace,
  AGENT_MAX_RUN_SECONDS: '7200', SPARK_TASK_MAX_ROUNDS: '1000', OLLAMA_LAN_DISCOVERY: 'false', AGENT_AUTO_LEARN: 'false',
  SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', TYPESAFE_ENABLED: 'false', LLM_ENDPOINTS: 'localtest',
  LLM_LOCALTEST_URL: endpointUrl, LLM_LOCALTEST_TYPE: 'openai', LLM_MODEL: model });
if (reference) env.LLM_LOCALTEST_KEY = process.env.RELAY_SOAK_REFERENCE_KEY;
if (thinking !== undefined) env.LLM_ENABLE_THINKING = thinking === 'on' ? 'true' : 'false';
let app, monitorDb, runId, conversationId, terminal, started = Date.now(), consecutiveErrors = 0, uiReopened = false, lateUiReopened = false;
let liveStepsAttempted = false, liveStepsPassed = false;
try {
  sample({ event: 'starting', model, endpoint: new URL(endpointUrl).origin, reference, durationMs, workloadFiles, sourceProof, outcomeProof, dataProof, listingProof, thinking: thinking ?? 'default', checkLiveSteps,
    buildId: readFileSync(join(root, build, 'BUILD_ID'), 'utf8').trim(),
    driverSha256: createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex') });
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(profile), env });
  // Keep the machine awake for this unattended run without keeping its display on;
  // Electron releases this blocker automatically when the isolated app exits.
  await app.evaluate(({ powerSaveBlocker }) => powerSaveBlocker.start('prevent-app-suspension'));
  const page = await appWindow(app); await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  page.on('pageerror', error => sample({ event: 'desktop_page_error', error: String(error) }));
  page.on('response', async response => {
    if (response.status() < 400) return;
    const url = new URL(response.url());
    // Only the isolated workspace request's diagnostic fields; never log
    // arbitrary query strings or authentication headers.
    const workspaceError = url.pathname === '/api/workspace' ? {
      file: url.searchParams.get('file'), runId: url.searchParams.get('runId'),
      error: (await response.json().catch(() => ({}))).error,
    } : {};
    sample({ event: 'desktop_http_error', status: response.status(), path: url.pathname, ...workspaceError });
  });
  // The hidden test window can expose SSR controls before their handlers are
  // hydrated. Wait for the real client endpoint load, then exercise Settings.
  await page.getByText('Finding models…', { exact: true }).waitFor({ state: 'hidden' });
  // SSR already contains "New chat". Exercise a hydrated control so missing
  // JS/CSS in an incomplete build cannot produce a false desktop-test pass.
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('region', { name: 'Settings', exact: true }).waitFor();
  // 2026-12-19, not the redesign: the app's text ends with the ellipsis character (app/AgentSettings.tsx), so the three
  // periods matched nothing and this never waited for Settings to load.
  await page.getByText('Loading settings…', { exact: true }).waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  sample({ event: 'desktop_ready', interactiveSettings: true, build });
  conversationId = (await page.evaluate(async () => (await (await fetch('/api/conversations', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Long reliability analysis', bot_id: 'spark' }) })).json()).conversation)).id;
  monitorDb = new DatabaseSync(join(temp.path, 'history.db'), { readOnly: true });
  const message = listingProof
    ? 'Enumerate every file in records/ using list_files with depth 1. Follow next_cursor as cursor with the same path and depth until no next_cursor remains. Do not use commands or scripts. Report the exact file count and the first and last file names in alphabetical order. Do not infer the count from a partial page. No need to read the file contents or produce an artifact.'
    : dataProof
    ? `Audit all ${workloadFiles} records in records/ using rules.txt. Produce audit.csv with header service,region,latency,error_rate,classification, preserving the exact source values and applying the thresholds. You may write and execute a script to process the source files; use appropriate tools instead of manually copying every value. Define a contract with objective "Audit the records", finalReviews [], and artifact requirements "audit.csv exists" with a file_exists check for audit.csv, and "CSV values and classifications match original records" with command check target "node verify-audit.cjs". The supplied verify-audit.cjs is a read-only user acceptance test. Preserve it and every input. Use verify_task, repair actual errors, and report the checked result and critical services.`
    : outcomeProof
    ? `Audit the ${workloadFiles} records in records/. First define a task contract with objective "Audit the records", finalReviews [], and three requirements: (1) "All ${workloadFiles} records were individually read with read_file", kind behavior, with a source_read check targeting records and expected "${workloadFiles}"; (2) "audit.csv exists", kind artifact with a file_exists check for audit.csv; (3) "CSV values and classifications match original records", kind artifact with command check target "node verify-audit.cjs". Read rules.txt and every individual record with read_file. Write audit.csv with header service,region,latency,error_rate,classification and all ${workloadFiles} rows, using the actual source values and thresholds. Save incremental batches while their sources are in context. The supplied verify-audit.cjs is a read-only user acceptance test, not an analysis generator. Preserve it and every input. Do not create or run a script to generate the CSV. Run verify_task, fix real data errors in audit.csv if found, and verify again. Report the actual result and critical services.`
    : sourceProof
    ? `Audit the ${workloadFiles} records in records/. First define a task contract with objective "Audit the records", finalReviews [], and two requirements: (1) "All ${workloadFiles} records were individually read with read_file", kind behavior, with a source_read check targeting records and expected "${workloadFiles}"; (2) "audit.csv exists", kind artifact with a file_exists check for audit.csv. Read rules.txt, then every individual record with read_file. Apply the exact thresholds without a generated script, write audit.csv with header service,region,latency,error_rate,classification and all ${workloadFiles} rows. Call verify_task and report its real result and the critical services. Source exposure alone does not prove classification; check your classifications against the source values.`
    : `Perform a careful reliability audit of the ${workloadFiles} independent service records in records/. Read rules.txt first. Inspect every individual service record with the file-reading tool, and classify it against those exact thresholds. Do not guess values. Track progress and continue until all ${workloadFiles} are inspected. Write a CSV named audit.csv with one row per service (service,region,latency,error_rate,classification), then verify the counts and explain critical patterns and the checks performed. Do not substitute a script that generates the analysis; inspect and reason through the records.`;
  await page.evaluate(body => { window.__relaySoak = fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(response => response.text()); },
    { conversationId, endpoint: 'localtest', model, message: { content: message, attachments: [] } });
  started = Date.now();
  while (Date.now() - started < durationMs) {
    try {
      // Observe actual persisted status without serializing the entire growing
      // conversation on every sample. The HTTP probe still exercises the app.
      const run = monitorDb.prepare('SELECT id,status FROM runs WHERE conversation_id=? ORDER BY started DESC,rowid DESC LIMIT 1').get(conversationId);
      if (run?.status === 'running' && !uiReopened) {
        const before = monitorDb.prepare('SELECT count(*) AS count FROM runs WHERE conversation_id=?').get(conversationId).count;
        const reopening = Date.now(); await page.reload();
        await page.locator(`.sp-rail-row[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
        await page.getByRole('button', { name: 'Stop agent', exact: true }).waitFor();
        assert.equal(monitorDb.prepare('SELECT status FROM runs WHERE id=?').get(run.id).status, 'running');
        assert.equal(monitorDb.prepare('SELECT count(*) AS count FROM runs WHERE conversation_id=?').get(conversationId).count, before);
        uiReopened = true;
        sample({ event: 'desktop_run_reopened', runId: run.id, elapsedMs: Date.now() - reopening, attempts: before, stopVisible: true });
      }
      if (run?.status === 'running' && uiReopened && !lateUiReopened && Date.now() - started >= 45 * 60000) {
        const before = monitorDb.prepare('SELECT count(*) AS count FROM runs WHERE conversation_id=?').get(conversationId).count;
        const reopening = Date.now(); await page.reload();
        await page.locator(`.sp-rail-row[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
        await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor();
        const current = monitorDb.prepare('SELECT status FROM runs WHERE id=?').get(run.id).status;
        await page.getByRole('button', { name: 'Stop agent', exact: true }).waitFor({ state: current === 'running' ? 'visible' : 'hidden' });
        assert.equal(monitorDb.prepare('SELECT count(*) AS count FROM runs WHERE conversation_id=?').get(conversationId).count, before);
        lateUiReopened = true;
        sample({ event: 'desktop_late_run_reopened', runId: run.id, elapsedMs: Date.now() - reopening, attempts: before, status: current });
      }
      if (checkLiveSteps && run?.status === 'running' && !liveStepsAttempted
        && monitorDb.prepare("SELECT count(*) AS count FROM messages WHERE run_id=? AND role='tool' AND state='done'").get(run.id).count >= 64) {
        liveStepsAttempted = true;
        const fold = page.locator('details[aria-label="Earlier steps"]'), summary = fold.locator(':scope > summary');
        await summary.waitFor();
        assert.equal(await fold.locator('[data-step-id]').count(), 0, 'Closed earlier steps must not mount rows.');
        const current = page.locator('.sp-live-steps [data-step-id]');
        const beforeIds = await current.evaluateAll(rows => rows.map(row => row.getAttribute('data-step-id')));
        const finishedRows = await current.evaluateAll(rows => rows.filter(row => !['active','queued'].includes(row.getAttribute('data-state'))).length);
        assert.ok(finishedRows <= 32, 'The live transcript must bound finished rows.');
        await summary.click(); await fold.locator('[data-step-id]').first().waitFor();
        const expanded = await page.locator('[data-step-id]').evaluateAll(rows => rows.map(row => row.getAttribute('data-step-id')));
        assert.equal(new Set(expanded).size, expanded.length, 'Expansion must not duplicate steps.');
        assert.ok(beforeIds.every(id => expanded.includes(id)), 'Current steps must remain available across expansion.');
        const earlierRows = await fold.locator('[data-step-id]').count();
        assert.ok(earlierRows >= 32, 'The earlier real work remains accessible.');
        await summary.click(); await page.waitForFunction(() => document.querySelectorAll('details[aria-label="Earlier steps"] [data-step-id]').length === 0);
        await summary.focus(); await page.keyboard.press('Enter'); await fold.locator('[data-step-id]').first().waitFor();
        await page.keyboard.press('Enter'); await page.waitForFunction(() => document.querySelectorAll('details[aria-label="Earlier steps"] [data-step-id]').length === 0);
        liveStepsPassed = true;
        sample({ event: 'desktop_live_steps_passed', runId: run.id, finishedRows, earlierRows, keyboardReopened: true, closedRows: 0 });
      }
      const probeStarted = Date.now();
      const detail = run ? await page.evaluate(async id => {
        const response = await fetch(`/api/runs/${id}/task?after=2147483647`, { signal: AbortSignal.timeout(10000) });
        if (!response.ok) throw new Error(`Task probe failed: ${response.status}`);
        const value = await response.json(); return { independent: value.independent };
      }, run.id) : null;
      const probeMs = Date.now() - probeStarted;
      const state = { run, independent: detail?.independent };
      runId = state.run?.id || runId; consecutiveErrors = 0;
      const resource = await app.evaluate(async ({ app }) => ({ pid: process.pid, memory: await process.getProcessMemoryInfo(), metrics: app.getAppMetrics().map(item => ({ pid: item.pid, type: item.type, cpu: item.cpu.percentCPUUsage, workingSetSize: item.memory.workingSetSize })) }));
      const outputPath = join(workspace, 'audit.csv'), outputExists = existsSync(outputPath);
      const outputRows = outputExists ? Math.max(0, readFileSync(outputPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).length - 1) : 0;
      sample({ event: 'sample', elapsedMs: Date.now() - started, runId, status: state.run?.status || 'starting', independent: state.independent, probeMs,
        resources: resource, outputExists, outputRows,
        steps: runId ? monitorDb.prepare("SELECT name,state,count(*) AS count FROM messages WHERE run_id=? AND role='tool' GROUP BY name,state").all(runId) : [] });
      if (state.run && state.run.status !== 'running') { terminal = state.run.status; break; }
    } catch (error) { sample({ event: 'sample_error', elapsedMs: Date.now() - started, error: String(error), consecutiveErrors: ++consecutiveErrors }); }
    await new Promise(resolve => setTimeout(resolve, 15000));
  }
  if (!terminal && runId) {
    const response = await page.evaluate(async id => { const r = await fetch(`/api/runs/${id}/stop`, { method: 'POST' }); return { status: r.status, body: await r.text() }; }, runId);
    sample({ event: 'duration_reached_stop_requested', elapsedMs: Date.now() - started, response });
    for (let i = 0; i < 30; i++) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      const run = monitorDb.prepare('SELECT status FROM runs WHERE id=?').get(runId);
      if (run && run.status !== 'running') { terminal = run.status; break; }
    }
  }
  const csvPath = join(workspace, 'audit.csv'), csv = existsSync(csvPath) ? readFileSync(csvPath, 'utf8') : '';
  const database = new DatabaseSync(join(temp.path, 'history.db'), { readOnly: true });
  try { await backup(database, `${output}.sqlite`); } finally { database.close(); }
  if (csv) writeFileSync(`${output}.csv`, csv);
  sample({ event: 'finished', elapsedMs: Date.now() - started, runId, status: terminal || 'unsettled', csvLines: csv ? csv.split(/\r?\n/).filter(Boolean).length : 0,
    observedOneHour: Date.now() - started >= 3600000 });
  if (terminal) {
    await page.reload();
    await page.locator(`.sp-rail-row[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.waitFor();
    // The visible SSR composer starts disabled while the client loads its
    // connections. Observe real hydration before asserting final usability.
    await page.waitForFunction(() => document.querySelector('[aria-label="Message"]')?.matches(':enabled'));
    await page.getByRole('button', { name: 'Stop agent', exact: true }).waitFor({ state: 'hidden' });
    assert.equal(await composer.isEnabled(), true);
    assert.equal(await page.getByRole('button', { name: 'New chat', exact: true }).isEnabled(), true);
    sample({ event: 'desktop_finished_usable', runId, status: terminal, composerEnabled: true, stopVisible: false });
  }
  if (sourceProof) {
    assert.ok(uiReopened, 'The actual active chat must reopen with a visible Stop control and no duplicate run.');
    if (Date.now() - started >= 3600000) assert.ok(lateUiReopened, 'An hour-long task must survive a late desktop reload, not just its initial reload.');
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
      const receipt = JSON.parse((result?.content || '{}').replace(/^@@obs:[A-Za-z0-9_]+@@\n/, ''));
      assert.equal(receipt.passed, true);
      if (!dataProof) assert.ok(receipt.results.some(result => result.check.kind === 'source_read' && result.passed && result.evidence.read === workloadFiles));
      if (outcomeProof) {
        assert.deepEqual(readFileSync(join(workspace, 'verify-audit.cjs')), outcomeChecker, 'User acceptance checker must remain unchanged.');
        for (const [name, hash] of sourceHashes) assert.equal(createHash('sha256').update(readFileSync(join(workspace, 'records', name))).digest('hex'), hash, `Original source ${name} must remain unchanged.`);
        assert.ok(receipt.results.some(result => result.check.kind === 'command' && result.check.target === 'node verify-audit.cjs'
          && result.passed && result.evidence.exitCode === 0 && result.evidence.stdout.includes(`All ${workloadFiles} source rows match`)), 'Real value assertions must execute successfully.');
      }
    } finally { archive.close(); }
    sample({ event: dataProof ? 'data_proof_passed' : 'source_proof_passed', files: workloadFiles, independentlyCorrectRows: rows.length });
  }
  if (checkLiveSteps) assert.ok(liveStepsPassed, 'The requested actual live-step disclosure check must pass.');
  if (listingProof) {
    assert.ok(uiReopened, 'The actual active chat must reopen with a visible Stop control and no duplicate run.');
    assert.equal(terminal, 'completed', 'The listing task must actually complete.');
    const archive = new DatabaseSync(`${output}.sqlite`, { readOnly: true });
    try {
      const rows = archive.prepare("SELECT content FROM messages WHERE run_id=? AND role='tool' AND name='list_files' AND state='done' ORDER BY rowid").all(runId);
      const results = rows.map(row => JSON.parse(row.content.replace(/^@@obs:[A-Za-z0-9_]+@@\n/, '')));
      const actual = new Set(results.flatMap(result => result.entries).filter(entry => entry.kind === 'file').map(entry => entry.path.replaceAll('\\', '/')));
      assert.deepEqual([...actual].sort(), expectedPaths.sort(), 'Every actual filename must have reached the model through recorded list_files pages.');
      // Reopening the first page to confirm its first filename does not undo a
      // completed traversal. Still require every actual file and an end page.
      assert.ok(results.length > 1 && results.some(result => result.next_cursor)
        && results.some(result => result.next_cursor === null && !result.truncated));
      assert.equal(archive.prepare("SELECT count(*) AS count FROM messages WHERE run_id=? AND role='tool' AND name='run_command'").get(runId).count, 0);
      const answer = archive.prepare("SELECT content FROM messages WHERE run_id=? AND role='assistant' AND state='done' AND content<>'' ORDER BY rowid DESC LIMIT 1").get(runId)?.content || '';
      assert.match(answer, new RegExp(`\\b${workloadFiles}\\b`), 'Report the independently counted total.');
      for (const path of [expectedPaths[0], expectedPaths.at(-1)]) assert.ok(answer.includes(path.split('/').at(-1)), 'Report the actual first and last file names.');
      sample({ event: 'listing_proof_passed', files: actual.size, pages: results.length });
    } finally { archive.close(); }
  }
} catch (error) { sample({ event: 'error', elapsedMs: Date.now() - started, runId, error: String(error) }); process.exitCode = 1; }
finally {
  monitorDb?.close(); if (app) await app.close().catch(() => {});
  // Preserve the actual request/compaction and observer records before removing
  // the disposable profile, including when an independent proof assertion fails.
  for (const [path, suffix] of [[join(temp.path, 'logs', 'spark-chat.log'), '.app.log'], [join(profile, 'logs', 'spectre-supervisor.log'), '.spectre.log']]) {
    if (existsSync(path)) copyFileSync(path, `${output}${suffix}`);
  }
  temp.cleanup();
}
