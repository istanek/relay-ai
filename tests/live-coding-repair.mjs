// Opt-in real multi-module repair through the production coding route.
// Independent acceptance files predate the agent and must remain unchanged.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync, backup } from 'node:sqlite';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, launchFolder, tempWorkspace } from './helpers.mjs';
import { captureLocalModel } from './local-model-capture.mjs';

const root = process.cwd(), build = process.env.SPARK_BUILD_DIR, output = process.env.RELAY_CODING_LOG;
const single = process.env.RELAY_CODING_MODE === 'single';
// Explicit follow-up protocol: a recorded output can pass its old tests and
// still fail the independent specification audit. Never call this a fresh
// whole-project repair, or require a nonexistent failed old-suite receipt.
const semanticReplay = process.env.RELAY_CODING_BASELINE === 'specification';
const thinking = process.env.RELAY_CODING_THINKING || 'off';
assert.ok(['off', 'low'].includes(thinking), 'Select a recorded thinking mode: off or low.');
assert.ok(build && output, 'Select a production build and private evidence path.');
const temp = tempWorkspace(), profile = join(temp.path, 'profile'), workspace = join(temp.path, 'workspace');
const fixture = new URL('./fixtures/order-engine/', import.meta.url);
cpSync(process.env.RELAY_CODING_SOURCE || fixture, workspace, { recursive: true });
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const fixedFiles = ['SPEC.md','package.json','tests/acceptance.mjs','tests/cli-input.json','tests/cli-bad.json'];
const originalHashes = Object.fromEntries(fixedFiles.map(file => [file, hash(readFileSync(join(workspace, file)))]));
for (const [file, digest] of Object.entries(originalHashes)) assert.equal(digest, hash(readFileSync(new URL(file, fixture))), 'Replay must preserve original input: ' + file);
const sample = value => appendFileSync(output, JSON.stringify({ at: new Date().toISOString(), ...value }) + '\n');
const baseline = spawnSync(process.execPath, ['tests/acceptance.mjs'], { cwd: workspace, encoding: 'utf8', windowsHide: true, timeout: 60000 });
writeFileSync(`${output}.baseline.log`, baseline.stdout + baseline.stderr);
assert.equal(baseline.status, semanticReplay ? 0 : 1, 'Starting project must match the selected baseline protocol.');
// Each audit gets fresh ESM modules, including transitive imports. A baseline
// import in this driver would otherwise cache the broken code for the final
// audit even after the live worker repaired the files.
const auditWorkspace = () => {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./order-engine-spec-audit.mjs', import.meta.url)), workspace],
    { encoding: 'utf8', windowsHide: true, timeout: 60000, maxBuffer: 2 * 1024 * 1024 });
  assert.ok(result.status === 0 || result.status === 1, `Independent audit could not execute: ${result.error || result.stderr}`);
  return JSON.parse(result.stdout);
};
const baselineAudit = semanticReplay ? auditWorkspace() : null;
if (semanticReplay) {
  assert.ok(process.env.RELAY_CODING_SOURCE, 'Specification replay requires an explicit recorded workspace.');
  assert.ok(baselineAudit.failed > 0, 'The recorded workspace must have a real independently reproduced specification defect.');
  writeFileSync(`${output}.baseline-spec-audit.json`, JSON.stringify(baselineAudit, null, 2));
}
const slots = await (await fetch('http://127.0.0.1:8080/slots')).json();
assert.ok(slots.every(slot => !slot.is_processing), 'Wait for the local model to be idle.');
const model = (await (await fetch('http://127.0.0.1:8080/v1/models')).json()).data[0].id;
const capture = process.env.RELAY_CODING_CAPTURE === '1' ? await captureLocalModel(`${output}.requests.jsonl`) : null;
const launcher = join(temp.path, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile,
  SPARK_DEFAULT_TEAM: 'presets', SPARK_CHAT_DB: join(temp.path, 'history.db'), SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'),
  SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_LOG_DIR: join(temp.path, 'logs'), AGENT_WORKSPACE: workspace,
  OLLAMA_LAN_DISCOVERY: 'false', AGENT_AUTO_LEARN: 'false', SPARK_MCP_HIDDEN: '*', TYPESAFE_ENABLED: 'false',
  LLM_ENDPOINTS: 'localtest', LLM_LOCALTEST_URL: capture?.url || 'http://127.0.0.1:8080/v1', LLM_LOCALTEST_TYPE: 'openai',
  LLM_MODEL: model, LLM_ENABLE_THINKING: String(thinking !== 'off'), LLM_LOCALTEST_REASONING: thinking,
  AGENT_MAX_RUN_SECONDS: '7200', SPARK_TASK_MAX_ROUNDS: '1000' });
let app, db, runId, conversationId, elapsedStart, reloaded = false, lateReload = false;
try {
  sample({ event: 'starting', model, thinking, profileIsolated: true, buildId: readFileSync(join(root,build,'BUILD_ID'),'utf8').trim(),
    fixedFiles: originalHashes, source: process.env.RELAY_CODING_SOURCE || 'original-broken-fixture', captured: Boolean(capture), mode: single ? 'single' : 'team',
    driverSha256: hash(readFileSync(new URL(import.meta.url))), baseline: baseline.stdout.trim().split('\n').at(-1),
    protocol: semanticReplay ? 'recorded-specification-repair' : 'failing-original-suite',
    ...(baselineAudit ? { baselineAudit: { passed: baselineAudit.passed, failed: baselineAudit.failed, total: baselineAudit.total } } : {}) });
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(profile), env });
  await app.evaluate(({ powerSaveBlocker }) => powerSaveBlocker.start('prevent-app-suspension'));
  const page = await appWindow(app);
  const openConversation = async () => {
    if (single && await page.getByRole('button', { name: 'Choose bot: Spark', exact: true }).isVisible()) {
      await page.getByRole('button', { name: 'Choose bot: Spark', exact: true }).click();
      await page.getByRole('navigation', { name: 'Bots', exact: true }).getByRole('button', { name: 'Forge', exact: true }).click();
    }
    await page.locator(`.sp-rail-row[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  };
  page.on('pageerror', error => sample({ event: 'page_error', error: String(error) }));
  page.on('response', async response => { if (response.status() >= 400) {
    const url=new URL(response.url()), details=url.pathname==='/api/workspace' ? {file:url.searchParams.get('file'),body:await response.json().catch(()=>null)} : {};
    sample({event:'http_error',path:url.pathname,status:response.status(),...details});
  } });
  await page.getByText('Finding models…', { exact: true }).waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  // 2026-12-19, found while following the redesign of 3.3.0 but older than it: the text ends in one character, "…"
  // (app/AgentSettings.tsx:579; on main too), not in three dots. Nothing ever matched the three dots, so this wait
  // was over at once and Settings was closed before its values had been read.
  await page.getByText('Loading settings…', { exact: true }).waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Close settings', exact: true }).click();
  const api = (path,body) => page.evaluate(async ({path,body})=>{const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const data=await r.json();if(!r.ok)throw new Error(JSON.stringify(data));return data;},{path,body});
  for (const id of ['spark','coder']) await api('/api/bots',{action:'model',id,endpoint:'localtest',model});
  const coding = single ? { codingTask: false } : { codingTask: true, codingMode: 'automatic' };
  conversationId=(await api('/api/conversations',{title:'Order engine: real coding repair',bot_id:single?'coder':'spark',...coding,
    ...(!single ? {codingSourceBotId:'spark',codingWorkerBotId:'coder'} : {})})).conversation.id;
  const prompt = process.env.RELAY_CODING_PROMPT_FILE ? readFileSync(process.env.RELAY_CODING_PROMPT_FILE, 'utf8') : 'Repair the offline order engine in this workspace. Spark coordinates and reviews; delegate implementation to the configured coding worker. Read SPEC.md, inspect the existing modules and preserve package.json, SPEC.md and all tests byte-for-byte. Implement every specified behavior across money, cart, discounts, taxes, delivery, inventory, quote, lifecycle, reporting, CSV and CLI. This is existing project repair, not a rewrite of the acceptance tests. Run the actual existing tests as baseline, fix production modules, and iterate on real failing assertions. Save incremental progress.md with completed work and remaining failures so you can resume after context compaction. Do not install dependencies, contact external services or edit outside this workspace. Review the resulting source and run the pinned project tests through verify_task before completion. Do not stop just because a worker returned; deliver the working source and checked outcome, or accurately report any remaining blocker.';
  sample({event:'submitted_prompt',prompt});
  await page.evaluate(body=>{window.__coding=fetch('/api/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
    .then(async r=>{if(!r.ok)throw new Error(`${r.status}: ${await r.text()}`);return r.text();})
    .catch(error=>{window.__codingError=String(error);});},{conversationId,endpoint:'localtest',model,...coding,message:{content:prompt,attachments:[]}});
  db = new DatabaseSync(join(temp.path,'history.db'),{readOnly:true}); elapsedStart=Date.now();
  while(Date.now()-elapsedStart<7300000) {
    const sendError=await page.evaluate(()=>window.__codingError);
    assert.ok(!sendError,sendError);
    const run=db.prepare('SELECT id,status FROM runs WHERE conversation_id=? ORDER BY started DESC,rowid DESC LIMIT 1').get(conversationId);
    runId=run?.id || runId;
    if(run?.status==='running' && (!reloaded || (!lateReload && Date.now()-elapsedStart>=20*60000))) {
      const begin=Date.now(); await page.reload();
      await openConversation();
      await page.getByRole('button',{name:'Stop agent',exact:true}).waitFor();
      sample({event:'active_reload',runId,late:reloaded,elapsedMs:Date.now()-begin});
      if(reloaded)lateReload=true; reloaded=true;
    }
    const before=Date.now();
    const independent=runId ? await page.evaluate(async id=>{const r=await fetch(`/api/runs/${id}/task?after=2147483647`,{signal:AbortSignal.timeout(10000)});if(!r.ok)throw new Error('Task probe '+r.status);return (await r.json()).independent;},runId):null;
    const runs=db.prepare('SELECT id,conversation_id,status,model,started,ended FROM runs ORDER BY started').all();
    const toolCounts=db.prepare("SELECT name,state,count(*) AS count FROM messages WHERE role='tool' GROUP BY name,state").all();
    const resources=await app.evaluate(({app})=>app.getAppMetrics().map(row=>({type:row.type,pid:row.pid,cpu:row.cpu.percentCPUUsage,memory:row.memory.workingSetSize})));
    sample({event:'sample',elapsedMs:Date.now()-elapsedStart,runId,status:run?.status,probeMs:Date.now()-before,independent,runs,toolCounts,resources});
    if(run && run.status!=='running') break;
    await new Promise(resolve=>setTimeout(resolve,15000));
  }
  const run=db.prepare('SELECT * FROM runs WHERE id=?').get(runId);
  if(run?.status==='running') await api(`/api/runs/${runId}/stop`,{});
  const observerStart=Date.now();
  let terminalObservation;
  while(Date.now()-observerStart<20000) {
    terminalObservation=await page.evaluate(async id=>(await (await fetch(`/api/runs/${id}/task?after=2147483647`,{signal:AbortSignal.timeout(10000)})).json()).independent,runId);
    if(terminalObservation?.run?.status===run?.status)break;
    await new Promise(resolve=>setTimeout(resolve,500));
  }
  sample({event:'terminal_observer',elapsedMs:Date.now()-observerStart,independent:terminalObservation});
  assert.equal(terminalObservation?.run?.status,run?.status,'Independent observer must settle to the recorded terminal state.');
  await page.reload(); await openConversation();
  await page.waitForFunction(()=>document.querySelector('[aria-label="Message"]')?.matches(':enabled'));
  await page.getByRole('button',{name:'Stop agent',exact:true}).waitFor({state:'hidden'});
  sample({event:'finished_ui',composerEnabled:true,runId,status:run?.status});
  for(const [file,digest] of Object.entries(originalHashes))assert.equal(hash(readFileSync(join(workspace,file))),digest,'Immutable input changed: '+file);
  const check=spawnSync(process.execPath,['tests/acceptance.mjs'],{cwd:workspace,encoding:'utf8',windowsHide:true,timeout:60000});
  writeFileSync(`${output}.acceptance.log`,check.stdout+check.stderr);
  sample({event:'independent_result',status:run?.status,exitCode:check.status,result:check.stdout.trim().split('\n').at(-1),elapsedMs:Date.now()-elapsedStart,
    immutableInputs:true,progressSaved:existsSync(join(workspace,'progress.md')),runs:db.prepare('SELECT id,status,model,stats FROM runs').all()});
  // This is external post-run evaluation, not an extra test secretly inserted
  // into the agent's pinned suite. Report both results; a green old suite alone
  // must not become a full benchmark pass when explicit spec requirements fail.
  const audit = auditWorkspace();
  writeFileSync(`${output}.spec-audit.json`, JSON.stringify(audit, null, 2));
  sample({event:'specification_audit',passed:audit.passed,failed:audit.failed,total:audit.total,
    failures:audit.results.filter(item=>!item.passed)});
  const parseReceipt = content => JSON.parse(content.replace(/^@@obs:[^\n]+\n/, ''));
  const handbacks = db.prepare("SELECT content FROM messages WHERE name='dispatch_coding_worker' AND state='done'").all().map(row=>parseReceipt(row.content));
  let commandReceipts = 0, failedCommandReceipts = 0;
  for (const handback of handbacks) for (const command of handback.workerEvidence?.commands?.observations ?? []) {
    const row = db.prepare("SELECT run_id,name,content FROM messages WHERE id=?").get(command.messageId);
    assert.equal(row?.run_id, handback.runId, 'Command evidence must belong to the returned worker.');
    assert.equal(row.name, 'run_command');
    const original = parseReceipt(row.content);
    assert.equal(command.exitCode, typeof original.exitCode === 'number' ? original.exitCode : null);
    assert.equal(command.stderrHead, (original.stderr ?? '').slice(0,1500));
    assert.equal(command.stdoutTail, (original.stdout ?? '').slice(-1000));
    commandReceipts++; if (command.exitCode !== null && command.exitCode !== 0) failedCommandReceipts++;
  }
  if (!single) {
    assert.ok(commandReceipts > 0, 'Coordinator must receive real command results from its workers.');
    if (!semanticReplay) assert.ok(failedCommandReceipts > 0, 'The initially broken project must supply actual failing test evidence.');
  }
  sample({event:'command_handoff_verified',commandReceipts,failedCommandReceipts});
  assert.equal(run?.status,'completed',single ? 'The coding agent must complete.' : 'Coordinator must complete, not merely receive a worker result.');
  assert.equal(check.status,0,'Independent actual project checks must pass.');
  if (!single) assert.ok(db.prepare('SELECT count(*) AS n FROM runs WHERE conversation_id<>?').get(conversationId).n>0,'The configured coding worker must actually run.');
  assert.ok(existsSync(join(workspace,'progress.md')),'Durable progress artifact requested.');
  assert.equal(audit.failed,0,'The independent specification audit must also pass; original suite success alone is insufficient.');
  sample({event:'coding_repair_passed'});
} catch(error) { sample({event:'error',runId,error:String(error)});process.exitCode=1; }
finally {
  if(db){await backup(db,`${output}.sqlite`);db.close();}
  if(app)await app.close().catch(()=>{});
  await capture?.close();
  cpSync(workspace,`${output}.workspace`,{recursive:true});
  for(const [file,suffix] of [[join(temp.path,'logs','spark-chat.log'),'.app.log'],[join(profile,'logs','spectre-supervisor.log'),'.spectre.log']])if(existsSync(file))writeFileSync(`${output}${suffix}`,readFileSync(file));
  temp.cleanup();
}
