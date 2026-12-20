// Actual Electron + loaded local model. No mocked provider or seeded run rows.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
const stage=resolve(process.argv[2]),build='.next-consolidation';
const output=resolve('tests/.tmp',`ui-local-inference-${Date.now()}`),profile=join(output,'profile');mkdirSync(profile,{recursive:true});
const url=process.env.RELAY_LOCAL_TEST_URL||'http://127.0.0.1:8080/v1';
assert.ok(['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname));
const slots=await(await fetch(new URL(url).origin+'/slots')).json();assert.ok(slots.every(s=>!s.is_processing),'Loaded model must be idle');
const model=(await(await fetch(url+'/models')).json()).data[0].id;
const env={...process.env};for(const key of Object.keys(env))if(/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_|OLLAMA_|MCP_|GOOGLE_)/i.test(key))delete env[key];
Object.assign(env,{NODE_ENV:'production',SPARK_BUILD_DIR:build,SPARK_CHAT_PROFILE:profile,SPARK_CHAT_DB:join(profile,'chat.db'),SPARK_CHAT_CONFIG_FILE:join(profile,'config.env'),
  SPARK_AGENT_HOME:join(profile,'agent'),SPARK_LOG_DIR:join(profile,'logs'),AGENT_WORKSPACE:join(output,'workspace'),AGENT_AUTO_LEARN:'false',OLLAMA_LAN_DISCOVERY:'false',
  LLAMA_MODEL_DIRS:join(output,'no-models'),LLM_ENDPOINTS:'bench',LLM_BENCH_URL:url,LLM_BENCH_TYPE:'openai',LLM_MODEL:model,LLM_MAX_TOKENS:'4096',LLM_BENCH_REASONING:'off',
  LLM_CONTEXT_TOKENS:'32768',TYPESAFE_ENABLED:'false',SPARK_MCP_HIDDEN:'*',SPARK_DEFAULT_TEAM:'presets'});
delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;writeFileSync(join(profile,'config.env'),'# Isolated actual-model UI test\n');
const launcher=join(output,'launch.cjs');writeFileSync(launcher,`const {app}=require('electron');app.on('browser-window-created',(_e,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);});import(${JSON.stringify(pathToFileURL(join(stage,'electron/main.js')).href)});`);
const proof={actualElectron:true,actualModel:true,model,providerMocks:false,seededRuns:false,buildId:readFileSync(join(stage,build,'BUILD_ID'),'utf8').trim(),passed:false,checks:{},errors:[]};
let app,page;
try {
  app=await _electron.launch({executablePath:join(stage,'node_modules/electron/dist/electron.exe'),args:[launcher],cwd:launchFolder(join(output,'launch')),env,timeout:60000});
  page=await appWindow(app);page.setDefaultTimeout(30000);page.on('pageerror',e=>proof.errors.push(e.message));
  const newChat=page.locator('button.sp-new-chat');
  await newChat.waitFor();
  const saved=await page.evaluate(async model=>{const {bots}=await(await fetch('/api/bots')).json();const bot=bots.find(b=>b.id==='spark');
    const r=await fetch('/api/bots',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...bot,endpoint:'bench',model,handoffs:false,teammates:[],tools:[],instructions:'Answer the user directly as text. No tools or delegation.'})});return r.status;},model);
  assert.equal(saved,200);await page.reload();
  const input=page.getByRole('textbox',{name:'Message',exact:true});
  const active=()=>app.evaluate(()=>globalThis.sparkChatDb.prepare("SELECT id,conversation_id,status FROM runs ORDER BY rowid").all());
  const until=async check=>{const end=Date.now()+30000;while(!await check()){if(Date.now()>end)throw new Error('UI inference condition timed out');await new Promise(r=>setTimeout(r,100));}};
  // Establish two chats through actual model runs. The first message also uses
  // the routing model; follow-ups isolate the queue for the reply itself.
  const chats=[];
  for(let index=0;index<2;index++) {
    if(index) await newChat.click();
    await input.fill('Reply with exactly READY.');await page.getByRole('button',{name:'Send message',exact:true}).click();
    await until(async()=>{const rows=await active();return rows.length===index+1&&rows.every(r=>r.status==='completed');});
    chats.push((await active())[index].conversation_id);
  }
  // 2026-12-19: the redesigned history row has two direct buttons, the chat itself (data-navigate) and "Actions for
  // <title>" (app/ChatHistory.tsx:75-87), where it had one. The chat is the one opened, as before; the redesign's own
  // checks name it the same way (ui-diagnostics-tools.mjs, ui-run-activity.mjs, ui-conversation-reset.mjs).
  await page.locator(`[data-conversation-id="${chats[0]}"] > button[data-navigate]`).click();
  await input.fill('Write a fictional 1800-word travel story about a quiet city on Mars. Use ordinary paragraphs. Do not create files, call tools or ask questions.');
  await page.getByRole('button',{name:'Send message',exact:true}).click();
  await until(async()=>{const rows=await active();return rows.length===3&&rows[2].status==='running';});
  const first=(await active())[2];
  await until(async()=>await app.evaluate((_electron,id)=>globalThis.sparkChatDb.prepare("SELECT COUNT(*) n FROM task_usage WHERE run_id=? AND purpose='chat'").get(id).n>0,first.id));
  await page.locator(`[data-conversation-id="${chats[1]}"] > button[data-navigate]`).click();
  await input.fill('Reply with exactly QUEUED_REQUEST_SHOULD_BE_CANCELLED.');await page.getByRole('button',{name:'Send message',exact:true}).click();
  await until(async()=> (await active()).length===4);
  const second=(await active())[3];
  await page.getByText('Waiting for model slot',{exact:true}).first().waitFor();
  proof.checks.waitingVisible=true;
  const queuedCalls=await app.evaluate((_electron,id)=>globalThis.sparkChatDb.prepare('SELECT COUNT(*) n FROM task_usage WHERE run_id=?').get(id).n,second.id);
  assert.equal(queuedCalls,0,'Waiting chat has dispatched no inference');
  // Let the hidden window paint the newly streamed stage before capturing it.
  await page.waitForTimeout(400);
  await page.screenshot({path:join(output,'waiting-for-model.png')});
  const stopAt=Date.now();await page.getByRole('button',{name:'Stop agent',exact:true}).click();
  await until(async()=> (await active()).find(r=>r.id===second.id)?.status==='stopped');
  proof.stopMs=Date.now()-stopAt;assert.ok(proof.stopMs<5000);
  proof.checks.queuedStop=true;
  assert.equal(await app.evaluate((_electron,id)=>globalThis.sparkChatDb.prepare('SELECT COUNT(*) n FROM task_usage WHERE run_id=?').get(id).n,second.id),0);
  proof.checks.cancelledBeforeDispatch=true;
  // Stop only this proof's first run through the real route after proving that
  // cancelling the queued chat did not stop the active generation.
  assert.equal((await active()).find(r=>r.id===first.id).status,'running');proof.checks.otherChatUnaffected=true;
  await page.evaluate(id=>fetch(`/api/runs/${id}/stop`,{method:'POST'}).then(r=>r.json()),first.id);
  await until(async()=> (await active()).every(r=>r.status!=='running'));
  const diagnostic=await page.evaluate(()=>fetch('/api/diagnostics').then(r=>r.json()));
  const queued=diagnostic.speed.recent.find(r=>r.runId===second.id);
  assert.ok(queued?.queueMs>=0&&queued.queueRequests===1);proof.queueMs=queued.queueMs;proof.checks.diagnosticQueueRecorded=true;
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  await page.getByRole('button',{name:'Diagnostics',exact:true}).click();
  await page.getByText('Recent runs',{exact:true}).click();await page.getByRole('columnheader',{name:'Model queue',exact:true}).waitFor();
  proof.checks.diagnosticsRendered=true;assert.equal(proof.errors.length,0);proof.passed=true;
}catch(error){proof.error=error.stack||String(error);process.exitCode=1;}
finally{writeFileSync(join(output,'proof.json'),JSON.stringify(proof,null,2));await app?.close();}
console.log(JSON.stringify({proof:join(output,'proof.json'),passed:proof.passed,checks:proof.checks,error:proof.error}));
