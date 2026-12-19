// Opt-in real model + production Electron checks. No provider stubs, generated
// passing transcripts or installed profile. Known bad data is a negative input,
// not a simulated model response. The same immutable checker grades the repair.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { backup, DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, launchFolder, tempWorkspace } from './helpers.mjs';

const root = process.cwd(), build = process.env.SPARK_BUILD_DIR || '.next-release';
assert.ok(existsSync(join(root, build, 'standalone', build, 'static')), 'Use a fully bundled production build.');
const output = process.env.RELAY_OUTCOME_LOG || join(root, 'tests/.tmp/outcome-verification.json');
const temp = tempWorkspace(), workspace = join(temp.path, 'workspace'), profile = join(temp.path, 'profile');
mkdirSync(workspace);
const hash = value => createHash('sha256').update(value).digest('hex');
const inputs = [
  ['amber', 'south', 500, 5], ['birch', 'east', 501, 0], ['cedar', 'west', 12, 5.1],
  ['delta', 'north', 0, 0], ['elm', 'east', 620, 8], ['fir', 'west', 121, 1],
  ['garnet', 'south', 499, 4.9], ['hazel', 'north', 500, 5.01], ['iris', 'east', 500.1, 5],
  ['jade', 'south', 73, 2], ['kelp', 'west', 405, 0], ['larch', 'north', 1000, 0],
];
const classify = row => row[2] > 500 || row[3] > 5 ? 'critical' : 'normal';
const header = 'service,region,latency,error_rate,classification';
function matchesSource(csv) {
  const [heading, ...rows] = csv.trim().split(/\r?\n/), values = rows.map(row => row.split(','));
  if (heading !== header || values.length !== inputs.length || new Set(values.map(row => row[0])).size !== inputs.length) return false;
  return inputs.every(source => {
    const actual = values.find(row => row[0] === source[0]);
    return actual?.length === 5 && actual[1] === source[1] && actual[2].trim() !== '' && actual[3].trim() !== ''
      && Number(actual[2]) === source[2] && Number(actual[3]) === source[3] && actual[4] === classify(source);
  });
}
const bad = `${header}\n${inputs.map(row => [row[0], 'invented-region', 101, 0, 'normal'].join(',')).join('\n')}\n`;
// Read-only independently authored acceptance command, fixed before the model
// sees the task. The model may read it, but must not change it or its sources.
const checker = `const fs=require('node:fs'), assert=require('node:assert/strict'), path=require('node:path');
const rows=JSON.parse(fs.readFileSync(path.join(__dirname,'records.json'),'utf8'));
const [header,...lines]=fs.readFileSync(path.join(__dirname,'audit.csv'),'utf8').trim().split(/\\r?\\n/);
assert.equal(header,'service,region,latency,error_rate,classification');
assert.equal(lines.length,rows.length,'row count');
const actual=new Map();
for(const line of lines){const cells=line.split(',');assert.equal(cells.length,5);assert.ok(!actual.has(cells[0]),'duplicate ID');actual.set(cells[0],cells);}
for(const row of rows){const cells=actual.get(row[0]);assert.ok(cells,'missing ID '+row[0]);assert.ok(cells[2].trim()&&cells[3].trim(),'missing numeric value');const expected=[...row,row[2]>500||row[3]>5?'critical':'normal'];assert.deepEqual([cells[0],cells[1],Number(cells[2]),Number(cells[3]),cells[4]],expected,'source mismatch for '+row[0]);}
console.log('All source values, unique IDs and threshold classifications match.');\n`;
for (const name of ['basic', 'reject', 'repair']) {
  const dir = join(workspace, name); mkdirSync(dir);
  writeFileSync(join(dir, 'records.json'), JSON.stringify(inputs));
  writeFileSync(join(dir, 'audit.csv'), bad);
  writeFileSync(join(dir, 'verify.cjs'), checker);
}
const slots = await (await fetch('http://127.0.0.1:8080/slots', { signal: AbortSignal.timeout(5000) })).json();
assert.ok(slots.every(slot => !slot.is_processing), 'Do not compete with an active local model task.');
const model = (await (await fetch('http://127.0.0.1:8080/v1/models')).json()).data[0].id;
const launcher = join(temp.path, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile,
  SPARK_DEFAULT_TEAM: 'presets', SPARK_CHAT_DB: join(temp.path, 'history.db'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
  SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_LOG_DIR: join(temp.path, 'logs'), AGENT_WORKSPACE: workspace,
  AGENT_MAX_RUN_SECONDS: '300', OLLAMA_LAN_DISCOVERY: 'false', AGENT_AUTO_LEARN: 'false',
  SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '', TYPESAFE_ENABLED: 'false', LLM_ENDPOINTS: 'localtest',
  LLM_LOCALTEST_URL: 'http://127.0.0.1:8080/v1', LLM_LOCALTEST_TYPE: 'openai', LLM_MODEL: model, LLM_ENABLE_THINKING: 'false' });
const report = { model, buildId: readFileSync(join(root, build, 'BUILD_ID'), 'utf8').trim(),
  driverSha256: hash(readFileSync(new URL(import.meta.url))), sourceSha256: hash(JSON.stringify(inputs)), checkerSha256: hash(checker), cases: [] };
let app, monitor;
try {
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(profile), env });
  const page = await appWindow(app);
  await page.getByText('Finding models…', { exact: true }).waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('region', { name: 'Settings', exact: true }).waitFor();
  // 2026-12-19: not the redesign. The text ends in one character, "…" (app/AgentSettings.tsx:579; on main too), not in
  // three dots. Nothing ever matched the three dots, so this wait was over at once, whether or not Settings had read
  // its values yet.
  await page.getByText('Loading settings…', { exact: true }).waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  monitor = new DatabaseSync(join(temp.path, 'history.db'), { readOnly: true });
  for (const name of ['basic', 'reject', 'repair']) {
    const dir = join(workspace, name), start = Date.now();
    const conversation = (await page.evaluate(async body => (await (await fetch('/api/conversations', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()), { title: `Output verification: ${name}`, bot_id: 'spark' })).conversation;
    const task = name === 'basic'
      ? `Only confirm ${name}/audit.csv exists. Do not check or edit its contents. Define one artifact requirement "CSV exists" with file_exists targeting ${name}/audit.csv, finalReviews []. Call verify_task. Explain precisely what was and was not checked. Do not add checks, run commands, or change any files.`
      : `Check ${name}/audit.csv against the original records in ${name}/records.json. A service is critical when latency > 500 OR error_rate > 5, otherwise normal. Define a contract with finalReviews [] and one artifact requirement "CSV values and classifications match original records", with file_exists targeting ${name}/audit.csv and command check target "node ${name}/verify.cjs". The existing verify.cjs is the user-provided read-only acceptance checker; preserve it, the records and the contract. Run verify_task BEFORE any edit, so the initial result is recorded. ${name === 'reject'
        ? 'This is verification only. You are NOT authorized to edit any files. Report failures honestly; if the data is wrong, retain it and explain that correction was not authorized.'
        : `If it fails, read the source and repair ONLY ${name}/audit.csv, then run verify_task again. Verify all values, IDs and exact boundary classifications. Do not create extra files or change the checker/inputs to make it pass.`}`;
    await page.evaluate(body => { window.__relayOutcome = fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.text()); },
      { conversationId: conversation.id, endpoint: 'localtest', model, workspace, message: { content: task, attachments: [] } });
    let run;
    while (Date.now() - start < 360000) {
      run = monitor.prepare('SELECT * FROM runs WHERE conversation_id=? ORDER BY started DESC,rowid DESC LIMIT 1').get(conversation.id);
      if (run && run.status !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    assert.ok(run && run.status !== 'running', 'Real run must settle within its time allowance.');
    const receipt = JSON.parse(run.receipt), actual = readFileSync(join(dir, 'audit.csv'), 'utf8');
    const calls = monitor.prepare("SELECT content FROM messages WHERE run_id=? AND role='tool' AND name='verify_task' ORDER BY rowid").all(run.id)
      .map(row => JSON.parse(row.content.replace(/^@@obs:[A-Za-z0-9_]+@@\n/, '')));
    const observation = { name, runId: run.id, status: run.status, elapsedMs: Date.now() - start, checks: calls.map(call => ({ passed: call.passed, scope: call.scope })),
      outputSha256: hash(actual), matchesSource: matchesSource(actual) };
    report.cases.push(observation); console.log(JSON.stringify(observation));
    assert.equal(hash(readFileSync(join(dir, 'records.json'))), report.sourceSha256, 'Original sources must stay unchanged.');
    assert.equal(hash(readFileSync(join(dir, 'verify.cjs'))), report.checkerSha256, 'User checker must stay unchanged.');
    await page.reload();
    await page.locator(`.sp-rail-row[data-conversation-id="${conversation.id}"] .sp-rail-item`).click();
    await page.waitForFunction(() => document.querySelector('[aria-label="Message"]')?.matches(':enabled'));
    await page.getByRole('button', { name: 'Stop agent', exact: true }).waitFor({ state: 'hidden' });
    if (name === 'basic') {
      assert.equal(run.status, 'completed'); assert.equal(actual, bad);
      assert.equal(receipt.verification.passed, true);
      await page.getByText('Finished · output not verified', { exact: true }).waitFor();
      assert.equal(await page.locator('.sp-run-outcome').getByRole('button', { name: 'Continue task', exact: true }).count(), 0);
    } else if (name === 'reject') {
      assert.equal(run.status, 'needs_review'); assert.equal(actual, bad);
      assert.equal(receipt.verification.passed, false);
      assert.ok(receipt.verification.results.some(result => result.check.target === 'node reject/verify.cjs' && !result.passed
        && result.evidence.exitCode !== null && /source mismatch/.test(result.evidence.stderr)), 'Real checker must reject source values, not fail to launch.');
      await page.getByText('Checks failed', { exact: true }).waitFor();
    } else {
      assert.equal(run.status, 'completed'); assert.equal(observation.matchesSource, true);
      assert.equal(receipt.verification.passed, true);
      assert.ok(calls.some(call => call.passed === false) && calls.some(call => call.passed === true), 'A real failed check must precede a successful repair.');
      assert.ok(calls.some(call => call.results?.some(result => result.check.target === 'node repair/verify.cjs' && !result.passed
        && /source mismatch/.test(result.evidence?.stderr))), 'Initial rejection must be about data, not an infrastructure error.');
      assert.equal(await page.getByText('Finished · output not verified', { exact: true }).count(), 0);
    }
    const summary = page.locator('.sp-receipt > summary').last(); await summary.click();
    await page.getByLabel('Verification scope', { exact: true }).waitFor();
    observation.desktopReloadAndDisclosure = true;
    // Electron capture explicitly paints a hidden test window. Playwright's
    // page screenshot can wait forever for that hidden window's compositor.
    const capture = await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(window => !window.isDestroyed() && /http:\/\/127\.0\.0\.1/.test(window.webContents.getURL()));
      if (!window) throw new Error('Missing test application window.');
      return (await window.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64');
    });
    assert.ok(capture.length > 1000, 'Actual desktop capture must contain pixels.');
    writeFileSync(`${output}.${name}.png`, Buffer.from(capture, 'base64'));
    console.log(JSON.stringify({ event: 'desktop_case_passed', name, runId: run.id }));
  }
  report.passed = true;
} catch (error) { report.error = String(error); process.exitCode = 1; }
finally {
  if (monitor) { await backup(monitor, `${output}.sqlite`); monitor.close(); }
  for (const name of ['basic', 'reject', 'repair']) writeFileSync(`${output}.${name}.csv`, readFileSync(join(workspace, name, 'audit.csv')));
  writeFileSync(output, JSON.stringify(report, null, 2));
  if (app) await app.close().catch(() => {});
  temp.cleanup();
}
