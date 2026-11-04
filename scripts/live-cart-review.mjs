// Real production /api/chat, implementation worker, final consultant and native
// verifier. Fresh profile, same seeded one-line defect for both model choices.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
import { monitorInferenceResources } from './inference-resource-sampler.mjs';
import { browserJsonApi } from './browser-json-api.mjs';

assert.equal(process.env.RELAY_LIVE_CART_REVIEW,'1','Opt in to the already authorized live model services');
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'), stage=resolve(process.argv[2]);
const buildDirectory=process.env.SPARK_BUILD_DIR || '.next-consolidation';
assert.match(buildDirectory,/^\.next-[\w-]+$/,'Use one build directory inside the supplied stage');
assert.ok(existsSync(join(stage,'node_modules/electron/dist/electron.exe')),'Install the stage Electron before copying any credentials');
const mode=process.argv[3]; assert.ok(['hybrid','all-local'].includes(mode));
const original=JSON.parse(readFileSync(process.argv[4],'utf8'));
const sourceFile=join(original.receipt.workspace,'after-hours-demo/index.html');
const source=readFileSync(sourceFile,'utf8'), hash=value=>createHash('sha256').update(value).digest('hex');
assert.equal(source.split('return t;').length,2);
const sourceHash=hash(readFileSync(sourceFile)), faulty=source.replace('return t;','return t + 100;');
const prior=process.argv[5]?resolve(process.argv[5]):null;
assert.ok(!prior||prior.startsWith(join(root,'tests','.tmp')+sep),'Only an isolated trial can be resumed');
const output=join(root,'tests/.tmp',`live-cart-review-${mode}${prior?'-resume':''}-${Date.now()}`), profile=join(prior||output,'profile'), workspace=join(prior||output,'workspace');
mkdirSync(output,{recursive:true});
if(!prior){mkdirSync(profile,{recursive:true});mkdirSync(workspace);writeFileSync(join(workspace,'index.html'),faulty);}
else assert.ok(existsSync(join(profile,'spark-chat.db'))&&existsSync(join(workspace,'index.html')));
const installed=join(process.env.APPDATA,'spark-chat'), credentials=['config.env','config.secrets.json','Local State'];
const before=Object.fromEntries(credentials.map(name=>[name,existsSync(join(installed,name))?hash(readFileSync(join(installed,name))):null]));
const proof={mode,actualElectron:true,actualModels:true,providerMocks:false,seededRunStates:false,
  sourceHash,prior,inputHash:hash(readFileSync(join(workspace,'index.html'))),buildId:readFileSync(join(stage,buildDirectory,'BUILD_ID'),'utf8').trim(),passed:false,pageErrors:[]};
const query=(sql,...args)=>{const db=new DatabaseSync(join(profile,'spark-chat.db'),{readOnly:true});try{return db.prepare(sql).all(...args);}finally{db.close();}};
const wait=ms=>new Promise(done=>setTimeout(done,ms));
let app,page,activeRun,resources;
const api=(path,body,method)=>browserJsonApi(page,path,body,method);
try {
  const slots=await(await fetch('http://127.0.0.1:8080/slots',{signal:AbortSignal.timeout(5000)})).json();
  assert.ok(slots.every(slot=>!slot.is_processing),'Leave the user model idle before the trial');
  const localModel=(await(await fetch('http://127.0.0.1:8080/v1/models')).json()).data[0].id;
  for(const name of credentials.filter(name=>name!=='Local State')) if(before[name]) copyFileSync(join(installed,name),join(profile,name));
  const encryptedKey=JSON.parse(readFileSync(join(installed,'Local State'),'utf8')).os_crypt.encrypted_key;
  writeFileSync(join(profile,'Local State'),JSON.stringify({os_crypt:{encrypted_key:encryptedKey}}));
  const sourceDb=new DatabaseSync(join(installed,'spark-chat.db'),{readOnly:true});
  let savedSettings,profiles;
  try {
    savedSettings=JSON.parse(sourceDb.prepare("SELECT value FROM settings WHERE key='harness.settings'").get()?.value||'{}');
    const review=original.diagnostics.timeline.messages.filter(m=>m.name==='delegate_tasks').flatMap(m=>m.result?.workers||[]).find(w=>w.bot?.name==='Einstein');
    profiles=[original.run.id,original.diagnostics.workers[0].run.id,review.runId].map(id=>JSON.parse(sourceDb.prepare('SELECT bot_snapshot FROM runs WHERE id=?').get(id).bot_snapshot));
  }finally{sourceDb.close();}
  const env={...process.env}; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  for(const key of Object.keys(env)) if(/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  Object.assign(env,{NODE_ENV:'production',SPARK_BUILD_DIR:buildDirectory,SPARK_CHAT_PROFILE:profile,SPARK_CHAT_DB:join(profile,'spark-chat.db'),
    SPARK_CHAT_CONFIG_FILE:join(profile,'config.env'),SPARK_AGENT_HOME:join(profile,'agent'),SPARK_LOG_DIR:join(profile,'logs'),AGENT_WORKSPACE:workspace,
    AGENT_AUTO_LEARN:'false',OLLAMA_LAN_DISCOVERY:'false',SPARK_MCP_HIDDEN:'*',SPARK_MCP_SERVERS:'',OBSIDIAN_VAULT:'',REDUCER_ENDPOINT:'',REDUCER_MODEL:'',
    X_SEARCH_ENDPOINT:'',IMAGE_GENERATOR_ENDPOINT:'',LLAMA_MODEL_DIRS:join(output,'no-models')});
  const launcher=join(output,'launch.cjs');
  writeFileSync(launcher,`const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);});import(${JSON.stringify(pathToFileURL(join(stage,'electron/main.js')).href)});`);
  app=await _electron.launch({executablePath:join(stage,'node_modules/electron/dist/electron.exe'),args:[launcher],cwd:launchFolder(join(output,'launch')),env,timeout:60000});
  page=await appWindow(app); page.on('pageerror',error=>proof.pageErrors.push(error.message));
  await page.getByRole('button',{name:'New chat',exact:true}).waitFor();
  const settings=await api('/api/agent-settings'), bots=(await api('/api/bots')).bots;
  const spark=bots.find(b=>b.id==='spark'),mia=bots.find(b=>b.name==='Mia'),einstein=bots.find(b=>b.name==='Einstein');
  assert.ok(spark&&mia&&einstein);
  const localEndpoint=settings.connections.endpoints.find(e=>e.id==='local_llama'); assert.ok(localEndpoint);
  proof.configuredModels=[];
  for(const bot of [spark,mia,einstein]) {
    const saved=profiles.find(p=>p.name===bot.name); assert.ok(saved);
    const config={...bot,...saved,id:bot.id,teammates:bot.id===spark.id?[mia.id,einstein.id]:[],handoffs:bot.id===spark.id};
    if(mode==='all-local'||bot.id===mia.id) Object.assign(config,{endpoint:localEndpoint.id,model:localModel});
    await api('/api/bots',config); proof.configuredModels.push({bot:bot.name,botId:bot.id,endpoint:config.endpoint,model:config.model});
  }
  await api('/api/agent-settings',{...settings.settings,...savedSettings,revision:settings.revision,maxRounds:0,maxTaskRequests:0,maxRunSeconds:1200,
    contextTokens:32768,maxOutputTokens:16384,approvalMode:'auto',reducerEndpoint:'',reducerModel:''});
  await api('/api/coding-orchestration',{orchestratorBotId:spark.id,workerBotId:mia.id,maxRepairs:2,autoRouting:true});
  const resumeSource=prior?query("SELECT * FROM runs WHERE conversation_id=(SELECT conversation_id FROM runs ORDER BY started LIMIT 1) ORDER BY started DESC LIMIT 1")[0]:null;
  if(prior){assert.equal(query("SELECT id FROM runs WHERE status='running'").length,0);assert.ok(['needs_review','stopped','failed','interrupted'].includes(resumeSource.status));proof.previousRun=resumeSource.id;}
  const conversation=prior?{id:resumeSource.conversation_id}:(await api('/api/conversations',{title:`Exact cart checks and final review (${mode})`,bot_id:spark.id,codingTask:true,codingMode:'automatic',codingWorkerBotId:mia.id,codingSourceBotId:spark.id})).conversation;
  const coordinator=proof.configuredModels[0];
  proof.prompt=`In index.html the cart total is wrong. Ask Mia to repair the calculation with the smallest change, preserving the design, existing selectors and all other features. Midnight Blend costs $18, Studio Roast $20 and Last Light Decaf $19. Verify exact totals: one Midnight $18, two $36, decrement back to $18, and all three products $57. Verify a populated cart survives reload, keyboard activation preserves focus after quantity rerender, and no horizontal overflow at 360px with cart controls fully in view. Use browser acceptance checks through verify_task. After all changes, ask Einstein for an independent source review of the final index.html. Address concrete findings and obtain another final review if the file changes. Spark owns completion and returns the working local preview link and actual check results. Do not ask me to run the tests.`;
  if(prior)proof.prompt='Continue the existing task from its saved state and any recorded check correction. Finish remaining verification and obtain a fresh independent review from Einstein of the final file and current criteria. Preserve the original user requirements. Return the working local preview link and actual check results.';
  resources=await monitorInferenceResources(2000);
  const started=Date.now();
  await page.evaluate(async body=>{const response=await fetch('/api/chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});if(!response.ok)throw new Error(`Chat ${response.status}: ${await response.text()}`);await response.body?.cancel();},
    {conversationId:conversation.id,...(prior?{resume:true}:{}),codingTask:true,codingMode:'automatic',endpoint:coordinator.endpoint,model:coordinator.model,message:{content:proof.prompt,attachments:[]}});
  const deadline=started+22*60_000; let last='';
  while(Date.now()<deadline) {
    const row=query('SELECT id,status,error,stats FROM runs WHERE conversation_id=? ORDER BY started DESC',conversation.id)[0];
    if(row&&row.id!==resumeSource?.id){ activeRun=row.id; const state=JSON.stringify(query('SELECT id,status,model FROM runs'));
      if(state!==last){console.log(state);last=state;}
      if(row.status!=='running'){proof.run=row;break;}
    }
    await wait(2000);
  }
  proof.wallMs=Date.now()-started; assert.ok(proof.run,'Live task exceeded the test deadline');
  const receipt=await api(`/api/runs/${activeRun}/receipt`);writeFileSync(join(output,'run.json'),JSON.stringify(receipt,null,2));
  proof.runs=query('SELECT id,status,endpoint,model,stats,bot_snapshot FROM runs').map(({bot_snapshot,stats,...r})=>({...r,bot:JSON.parse(bot_snapshot).name,stats:JSON.parse(stats||'{}')}));
  proof.usage=query('SELECT purpose,endpoint,model,quality,prompt_tokens,completion_tokens FROM task_usage');
  const task=query('SELECT task_id FROM task_attempts WHERE run_id=?',activeRun)[0].task_id;
  const contractRow=query('SELECT payload FROM task_contracts WHERE task_id=? ORDER BY version DESC',task)[0];
  assert.ok(contractRow, `Run ${activeRun} ended ${proof.run.status} before saving a task contract`);
  const contract=JSON.parse(contractRow.payload);
  proof.contract=contract;
  proof.corrections=query("SELECT run_id,payload,created FROM task_events WHERE task_id=? AND type='contract_check_corrected' ORDER BY created",task).map(r=>({...r,payload:JSON.parse(r.payload)}));
  if(prior){assert.ok(proof.corrections.length,'Previously failed self-test must be repaired through the audited production path');assert.equal(query('SELECT task_id FROM task_attempts WHERE run_id=?',resumeSource.id)[0].task_id,task);}
  assert.equal(proof.run.status,'completed',proof.run.error);
  assert.ok(contract.finalReviews?.some(r=>r.botId===einstein.id&&r.paths.includes('index.html')),'The real coordinator must register the requested final reviewer');
  proof.finalHash=hash(readFileSync(join(workspace,'index.html')));
  // Independently inspect real review reads; the completion gate itself performs
  // full coverage and mutation-order checks inside the application.
  proof.reviews=[];
  for(const r of proof.runs.filter(r=>r.bot==='Einstein')) {
    const review=await api(`/api/runs/${r.id}/receipt`);writeFileSync(join(output,`${r.id}-review.json`),JSON.stringify(review,null,2));
    const reads=review.diagnostics.timeline.messages.filter(m=>m.name==='read_file').map(m=>m.result).filter(Boolean);
    proof.reviews.push({runId:r.id,status:r.status,reads:reads.map(({sha256,startLine,endLine,totalLines,truncated})=>({sha256,startLine,endLine,totalLines,truncated}))});
  }
  assert.ok(proof.reviews.some(r=>r.status==='completed'&&r.reads.some(read=>read.sha256===proof.finalHash)),'Reviewer actually read delivered bytes');
  const add=id=>({action:'click',selector:`.product-card[data-id="${id}"] button`});
  const inc='.qty-increase[data-id="midnight"]',dec='.qty-decrease[data-id="midnight"]';
  const eq=(selector,expected)=>({assertion:'text_equals',selector,expected});
  const cases=[
    ['one',[add('midnight')],[eq('#cart-total','$18.00')]],
    ['two',[add('midnight'),{action:'click',selector:inc}],[eq('#cart-total','$36.00')]],
    ['decrement',[add('midnight'),{action:'click',selector:inc},{action:'click',selector:dec}],[eq('#cart-total','$18.00')]],
    ['mixed',[add('midnight'),add('studio'),add('lastlight')],[eq('#cart-total','$57.00')]],
    ['reload',[add('midnight'),{action:'reload'}],[eq('#cart-total','$18.00'),eq('#cart-count','1 item')]],
    ['keyboard',[add('midnight'),{action:'focus',selector:inc},{action:'press',key:'Enter'}],[eq('#cart-total','$36.00'),{assertion:'focused',selector:inc}]],
    ['mobile',[{action:'viewport',width:360,height:800},add('midnight'),{action:'focus',selector:inc}],[{assertion:'no_horizontal_overflow',selector:'html'},{assertion:'in_view',selector:'.qty-increase, .qty-decrease, .remove-item',minCount:3}]],
  ];
  proof.independentBrowser=[];
  for(const [name,steps,assertions] of cases) {
    const result=await app.evaluate(async(_,input)=>globalThis.__sparkChatVerifyHtml(input),{root:workspace,file:join(workspace,'index.html'),steps,assertions});
    proof.independentBrowser.push({name,result}); assert.equal(result.passed,true,`${name}: ${result.errors.join('; ')}`);
  }
  assert.deepEqual(proof.pageErrors,[]); proof.passed=true;
}catch(error){proof.error=String(error);process.exitCode=1;}
finally {
  if(resources)proof.resources=await resources.stop();
  if(app){if(activeRun&&!proof.run)await api(`/api/runs/${activeRun}/stop`,undefined,'POST').catch(()=>{});await app.close();}
  for(const name of [...credentials,'config.mcp-secrets.json'])if(existsSync(join(profile,name)))unlinkSync(join(profile,name));
  proof.originalUnchanged=hash(readFileSync(sourceFile))===sourceHash;
  proof.installedConfigurationUnchanged=credentials.every(name=>before[name]===(existsSync(join(installed,name))?hash(readFileSync(join(installed,name))):null));
  writeFileSync(join(output,'proof.json'),JSON.stringify(proof,null,2));
  console.log(JSON.stringify({output,passed:proof.passed,error:proof.error,wallMs:proof.wallMs}));
}
