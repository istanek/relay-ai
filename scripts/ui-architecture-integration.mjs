import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
import { desktopApiFetch } from './desktop-api.mjs';
// Actual app/API/processes only: no route stubs and no provider responses.
// CDP offline is a transport outage. Its cancellation is checked against the
// real durable command API, without ever letting a model request begin.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const stage = resolve(process.argv[2] || root), build = process.env.SPARK_BUILD_DIR || '.next-check';
assert.ok(!existsSync(join(stage,'.env.local')), 'Use an isolated release stage');
const output = join(root,'tests/.tmp',`architecture-ui-${Date.now()}`);
const profile = join(output,'profile'), workspace = join(output,'workspace');
mkdirSync(profile,{recursive:true}); mkdirSync(workspace,{recursive:true});
const env = {...process.env};
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|^(?:LLM_|LLAMA_|SPARK_|TYPESAFE_|SEARCH_|X_SEARCH_|AGENT_|OLLAMA_|IMAGE_GENERATOR_|MCP_|GOOGLE_|REDUCER_|OBSIDIAN_|NEXT_|__NEXT_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i.test(key)) delete env[key];
Object.assign(env,{NODE_ENV:'production',SPARK_BUILD_DIR:build,SPARK_CHAT_PROFILE:profile,SPARK_CHAT_DB:join(profile,'spark-chat.db'),SPARK_CHAT_CONFIG_FILE:join(profile,'config.env'),SPARK_AGENT_HOME:join(profile,'agent'),AGENT_WORKSPACE:workspace,
  SPARK_DEFAULT_TEAM:'presets',SPARK_MCP_HIDDEN:'*',SPARK_MCP_SERVERS:'',TYPESAFE_ENABLED:'false',OLLAMA_LAN_DISCOVERY:'false',AGENT_AUTO_LEARN:'false',OBSIDIAN_VAULT:'',LLAMA_MODEL_DIRS:join(output,'no-models'),
  LLM_ENDPOINTS:'unconfigured',LLM_UNCONFIGURED_URL:'http://127.0.0.1:9/v1',LLM_UNCONFIGURED_TYPE:'openai',LLM_UNCONFIGURED_MODEL:'no-inference',IMAGE_GENERATOR_ENDPOINT:''});
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const executablePath = join(stage,'node_modules/electron/dist/electron.exe');
const proof = {stage,buildId:readFileSync(join(stage,build,'BUILD_ID'),'utf8').trim(),actualMain:true,routeMocks:false,providerMocks:false,modelInference:false,userProfileCopied:false,clipboardWritten:false,pageErrors:[],checks:{}};
let app;
const persist = () => writeFileSync(join(output,'proof.json'),JSON.stringify(proof,null,2));
const phase = text => { proof.phase=text;persist();console.log(`[architecture-ui] ${text}`); };
const until = async (fn,label,ms=20000) => { const end=Date.now()+ms;while(Date.now()<end){const value=await fn();if(value)return value;await new Promise(done=>setTimeout(done,100));}throw Error(`Timed out: ${label}`); };
const close = async () => {
  if(!app)return;const current=app;app=null;let timer;
  const completed=await Promise.race([current.close().then(()=>true),new Promise(done=>{timer=setTimeout(()=>done(false),15000);})]);clearTimeout(timer);
  if(!completed){proof.forcedOwnedAppExit=true;await Promise.race([current.evaluate(({app})=>app.exit()).catch(()=>{}),new Promise(done=>setTimeout(done,3000))]);current.process().kill();}
};
async function launch(folder,appEnv) {
  const launcher=join(output,`launch-${appEnv.SPARK_PORTABLE_FIXER?'fixer':'main'}.cjs`);
  writeFileSync(launcher,`const{app}=require('electron');app.on('browser-window-created',(_e,w)=>w.webContents.setBackgroundThrottling(false));import(${JSON.stringify(pathToFileURL(join(folder,'electron/main.js')).href)});`);
  app=await _electron.launch({executablePath,args:[launcher],cwd:launchFolder(profile),env:appEnv,timeout:30000});
  const page=await appWindow(app);page.setDefaultTimeout(20000);await page.emulateMedia({reducedMotion:'reduce'});
  page.on('pageerror',error=>proof.pageErrors.push({mode:appEnv.SPARK_PORTABLE_FIXER?'fixer':'main',error:error.message}));
  await page.getByRole('textbox',{name:'Message',exact:true}).waitFor();
  const base=new URL(page.url()).origin, fetch=await desktopApiFetch(app,base);
  const api=async(path,body,method=body===undefined?'GET':'POST')=>{
    const response=await fetch(base+path,{method,...(body===undefined?{}:{headers:{'content-type':'application/json'},body:JSON.stringify(body)})});
    const data=await response.json();assert.ok(response.ok,`${method} ${path}: ${response.status} ${JSON.stringify(data)}`);return data;
  };
  return {page,api,base};
}
async function screenshot(page,name) {
  try { await page.screenshot({path:join(output,name),timeout:8000});return true; }
  catch(error){proof.captureLimit=String(error);return false;}
}
async function offlineStop(page,api,conversationId,label) {
  const before=await api(`/api/conversations/${conversationId}`), input=page.getByRole('textbox',{name:'Message',exact:true});
  const text=`${label}: this deliberately offline message must be cancelled without inference.`;
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
  try {
    await input.fill(text);await input.press('Enter');
    const saved=await until(()=>page.evaluate(()=>Object.entries(sessionStorage).flatMap(([key,value])=>{try{return key.includes('pending-chat-commands')?JSON.parse(value):[];}catch{return[];}}).find(item=>item.body.includes('deliberately offline message'))),'durable offline command');
    await page.getByRole('button',{name:label==='main'?'Stop agent':'Stop run',exact:true}).click();
    await until(()=>page.evaluate(id=>Object.entries(sessionStorage).some(([key,value])=>key.includes('pending-chat-commands')&&JSON.parse(value).some(item=>item.id===id&&item.cancelRequested)),saved.id),'durable pending Stop');
    await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1});
    const result=await until(async()=>{try{const value=await api(`/api/chat?commandId=${saved.id}&conversationId=${conversationId}`);return value.cancelled?value:false;}catch{return false;}},'actual command cancellation tombstone',30000);
    assert.equal(result.accepted,false);
    await until(async()=>(await input.inputValue()).includes(text),'unsent draft restored');
    await page.reload();await input.waitFor();
    if(label==='main')await page.locator(`[data-conversation-id="${conversationId}"]`).getByRole('button').first().click();
    let draftReload = true;
    try { await until(async()=>(await input.inputValue()).includes(text),'draft survives reload'); }
    catch (error) { draftReload = false; proof.draftReloadFailures ??= []; proof.draftReloadFailures.push({ mode: label, error: String(error) }); }
    const after=await api(`/api/conversations/${conversationId}`);
    assert.equal(after.runs.length,before.runs.length,'Offline Stop cannot create a run on reconnect');
    assert.equal(after.messages.length,before.messages.length,'Cancelled-before-admission command never becomes a user turn');
    proof.checks[`${label}OfflineStopReconnect`]={commandId:saved.id,cancelled:true,accepted:false,runCountUnchanged:true,draftReload,actualCdpTransportOutage:true};persist();
  } finally { await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:0,downloadThroughput:-1,uploadThroughput:-1}).catch(()=>{});await cdp.detach(); }
}
try {
  phase('actual shell/MCP production fixture');
  const seeded=spawnSync(executablePath,['--experimental-strip-types','--import',pathToFileURL(join(stage,'tests/register.mjs')).href,join(root,'scripts/architecture-ui-fixture.mjs'),stage,workspace,output,process.execPath],{cwd:stage,env:{...env,ELECTRON_RUN_AS_NODE:'1'},encoding:'utf8',windowsHide:true,timeout:90000});
  writeFileSync(join(output,'fixture.log'),`${seeded.stdout||''}\n${seeded.stderr||''}`);assert.equal(seeded.status,0,seeded.stderr);
  const evidence=JSON.parse(readFileSync(join(output,'actual-tool-evidence.json'),'utf8'));proof.checks.actualTools=evidence.map(({conversationId,runId,path,producer})=>({conversationId,runId,path,producer}));
  phase('actual main settings CAS and footer');
  const {page,api}=await launch(stage,env);
  const openSettings=async()=>{await page.getByRole('button',{name:'Settings',exact:true}).click();const panel=page.getByRole('region',{name:'Settings',exact:true});await panel.getByRole('button',{name:'Agent',exact:true}).click();await panel.locator('summary').filter({hasText:/^Advanced settings$/}).click();await panel.getByLabel('Tool rounds per attempt (0 = Auto)',{exact:true}).waitFor();return panel;};
  let panel=await openSettings();
  await panel.getByLabel('Tool rounds per attempt (0 = Auto)',{exact:true}).fill('7');
  let current=await api('/api/agent-settings');
  await api('/api/agent-settings',{...current.settings,revision:current.revision,maxTaskRequests:137});
  await panel.getByRole('button',{name:'Save settings',exact:true}).click();await panel.waitFor({state:'hidden'});
  current=await api('/api/agent-settings');assert.equal(current.settings.maxRounds,7);assert.equal(current.settings.maxTaskRequests,137);
  proof.checks.independentSettingsMerged=true;
  panel=await openSettings();await panel.getByLabel('Tool rounds per attempt (0 = Auto)',{exact:true}).fill('8');
  current=await api('/api/agent-settings');await api('/api/agent-settings',{...current.settings,revision:current.revision,maxRounds:9});
  await panel.getByRole('button',{name:'Save settings',exact:true}).click();
  const reload=panel.getByRole('button',{name:'Reload saved values (discard this draft)',exact:true});await reload.waitFor();
  assert.equal(await panel.getByLabel('Tool rounds per attempt (0 = Auto)',{exact:true}).inputValue(),'8');
  assert.equal((await api('/api/agent-settings')).settings.maxRounds,9);
  await reload.click();await until(async()=>await panel.getByLabel('Tool rounds per attempt (0 = Auto)',{exact:true}).inputValue()==='9','explicit settings reload');
  proof.checks.overlapPreservesDraftAndSavedValue=true;
  await app.evaluate(({BrowserWindow})=>{const w=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('http'));w.setMinimumSize(0,0);w.setContentSize(800,480);});
  const footer=panel.getByRole('button',{name:'Save settings',exact:true});
  const inView=async locator=>{const box=await locator.boundingBox(),height=await page.evaluate(()=>innerHeight);assert.ok(box&&box.y>=0&&box.y+box.height<=height);assert.equal(await locator.evaluate(node=>{const r=node.getBoundingClientRect();return node.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),true);};
  await inView(footer);await screenshot(page,'settings-800x480.png');await footer.click();await panel.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'Bot settings',exact:true}).click();
  const bot=page.getByRole('dialog',{name:'Bot settings',exact:true});await bot.getByRole('tab',{name:'Instructions',exact:true}).click();
  await bot.locator('summary').filter({hasText:/Memory & history/}).click();
  const saveBot=bot.getByRole('button',{name:'Save bot',exact:true});await inView(saveBot);await screenshot(page,'bot-save-800x480.png');await saveBot.click();await bot.waitFor({state:'hidden'});
  proof.checks.actualSaveFooters800x480=true;
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('http')).setContentSize(1280,850));
  phase('actual verified website delivery from shell and MCP');
  for(const item of evidence){
    await page.locator(`[data-conversation-id="${item.conversationId}"]`).getByRole('button').first().click();
    const site=page.getByRole('group',{name:'Website',exact:true});await site.getByRole('button',{name:`Open ${item.path} in default app`,exact:true}).waitFor();
    await page.getByRole('region',{name:'Agent activity',exact:true}).getByText('Run history',{exact:true}).waitFor();
    await site.getByRole('button',{name:`Review ${item.path}`,exact:true}).click();
    await page.locator('.sp-code-review').waitFor();
    const snapshot=await api(`/api/conversations/${item.conversationId}`),run=snapshot.runs.find(run=>run.id===item.runId),receipt=typeof run.receipt==='string'?JSON.parse(run.receipt):run.receipt;
    const file=receipt.artifacts.find(file=>file.path===item.path);assert.equal(file.sha256,createHash('sha256').update(readFileSync(join(workspace,item.path))).digest('hex'));
    await screenshot(page,`${item.producer}-website.png`);await page.reload();
    await page.locator(`[data-conversation-id="${item.conversationId}"]`).getByRole('button').first().click();await page.locator('.sp-code-review').waitFor();
  }
  proof.checks.actualShellMcpWebsiteReviewAndReopen=true;proof.checks.completedActivityShowsRunHistory=true;
  phase('actual chat deletion and asynchronous cleanup completion');
  const removed=evidence.find(item=>item.producer==='mcp_call'), beforeHash=createHash('sha256').update(readFileSync(join(workspace,removed.path))).digest('hex');
  let cleanupPolls=0;page.on('request',request=>{if(new URL(request.url()).pathname==='/api/backups'&&request.url().includes('cleanupId='))cleanupPolls++;});
  await page.getByRole('button',{name:'Delete Actual mcp_call website',exact:true}).click();
  const deletion=page.waitForResponse(response=>new URL(response.url()).pathname===`/api/conversations/${removed.conversationId}`&&response.request().method()==='DELETE');
  await page.getByRole('button',{name:'Delete now',exact:true}).click();
  const deleted=await deletion;assert.equal(deleted.status(),200);const result=await deleted.json();assert.ok(result.cleanup?.id);
  await until(async()=>!(await api(`/api/backups?cleanupId=${encodeURIComponent(result.cleanup.id)}`)).cleanup.pending,'durable outbox cleanup completed');
  await until(async()=>!await page.locator('.sp-staged').getByText(/history deleted|Related cleanup is pending|Cleaning saved history/).count(),'cleanup progress note removed');
  assert.ok(cleanupPolls>0,'The renderer follows cleanup through the real API');
  const missing=await page.evaluate(async id=>(await fetch(`/api/conversations/${id}`)).status,removed.conversationId);assert.equal(missing,404);
  const handle=new DatabaseSync(join(profile,'spark-chat.db'),{readOnly:true});
  try { assert.equal(handle.prepare('SELECT count(*) AS n FROM conversations WHERE id=?').get(removed.conversationId).n,0);assert.equal(handle.prepare('SELECT count(*) AS n FROM run_artifacts WHERE run_id=?').get(removed.runId).n,0); }
  finally { handle.close(); }
  assert.equal(createHash('sha256').update(readFileSync(join(workspace,removed.path))).digest('hex'),beforeHash);
  assert.ok((await api(`/api/conversations/${evidence[0].conversationId}`)).conversation);
  proof.checks.actualDeleteCleanup={status:200,cleanupPolls,api404:true,sqliteConversationAndArtifactRowsGone:true,workspaceHtmlUnchanged:true,otherChatPreserved:true};
  phase('main offline Stop durable recovery without model requests');
  // An unavailable localhost endpoint supplies only a saved identity. It never
  // responds, and the offline command must be tombstoned before any admission.
  const bots=await api('/api/bots'),spark=bots.bots.find(bot=>bot.id==='spark');await api('/api/bots',{...spark,endpoint:'unconfigured',model:'no-inference'});
  await page.reload();const mainId=evidence[0].conversationId;await page.locator(`[data-conversation-id="${mainId}"]`).getByRole('button').first().click();
  await offlineStop(page,api,mainId,'main');await close();
  phase('actual portable Fixer offline Stop durable recovery');
  const fixer=join(output,'fixer-runtime'),portable=join(output,'portable');mkdirSync(fixer,{recursive:true});mkdirSync(join(portable,'profile'),{recursive:true});
  cpSync(join(stage,'electron'),join(fixer,'electron'),{recursive:true});cpSync(join(stage,'build'),join(fixer,'build'),{recursive:true});cpSync(join(stage,'package.json'),join(fixer,'package.json'));
  // Portable bootstrap intentionally strips SPARK_BUILD_DIR. Its default .next
  // points to this same immutable build; production source is copied byte-for-byte.
  symlinkSync(join(stage,build),join(fixer,'.next'),'junction');
  writeFileSync(join(portable,'profile/portable.json'),JSON.stringify({version:1,connection:{baseUrl:'http://127.0.0.1:9/v1',type:'openai',model:'no-inference',label:'Deliberately unavailable local endpoint'}}));
  const portableEnv={...env,SPARK_PORTABLE_FIXER:'1',SPARK_PORTABLE_ROOT:portable};
  const session=await launch(fixer,portableEnv);
  const info=await session.api('/api/portable');const created=await session.api('/api/conversations',{bot_id:info.bot.id});
  await session.page.reload();await session.page.getByRole('textbox',{name:'Message',exact:true}).waitFor();
  await offlineStop(session.page,session.api,created.conversation.id,'fixer');
  await screenshot(session.page,'fixer-recovered.png');
  phase('portable Fixer deletion cleanup parity');
  let fixerCleanupPolls=0;session.page.on('request',request=>{if(new URL(request.url()).pathname==='/api/backups'&&request.url().includes('cleanupId='))fixerCleanupPolls++;});
  await session.page.getByRole('button',{name:`Delete chat: ${created.conversation.title}`,exact:true}).click();
  const fixerDeletion=session.page.waitForResponse(response=>new URL(response.url()).pathname===`/api/conversations/${created.conversation.id}`&&response.request().method()==='DELETE');
  await session.page.getByRole('button',{name:'Delete now',exact:true}).click();
  const fixerDeleted=await fixerDeletion;assert.equal(fixerDeleted.status(),200);const fixerResult=await fixerDeleted.json();assert.ok(fixerResult.cleanup?.id);
  await until(async()=>!(await session.api(`/api/backups?cleanupId=${encodeURIComponent(fixerResult.cleanup.id)}`)).cleanup.pending,'Fixer durable cleanup completed');
  await until(async()=>!await session.page.locator('.pf-note').filter({hasText:/history deleted|cleanup|Cleaning saved/}).count(),'Fixer cleanup note removed');
  assert.ok(fixerCleanupPolls>0,'Fixer renderer follows actual cleanup status');
  proof.checks.fixerDeleteCleanup={status:200,cleanupPolls:fixerCleanupPolls,noticeCleared:true};assert.deepEqual(proof.pageErrors,[]);assert.deepEqual(proof.draftReloadFailures??[],[],'Restored drafts must survive reload in both main and Fixer');proof.passed=true;
  console.log(`PASS actual architecture UI. Evidence: ${output}`);
} catch(error){proof.passed=false;proof.error=String(error);throw error;}
finally{await close().catch(error=>{proof.cleanupError=String(error);});persist();}
