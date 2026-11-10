// Actual production Electron + configured model, isolated profile. No mocked services or seeded runs.
// SPARK_LIVE_EVIDENCE=1 SPARK_BUILD_DIR=.next-evidence node scripts/live-run-evidence.mjs <stage>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import { appWindow, launchFolder } from '../tests/helpers.mjs';
import { selectBot } from './bot-menu-driver.mjs';

assert.equal(process.env.SPARK_LIVE_EVIDENCE, '1', 'Explicit live-service opt-in required');
assert.equal(process.platform, 'win32', 'Credential isolation currently uses Windows Electron encryption');
assert.ok(process.argv[2], 'Pass the isolated production stage');
const root = dirname(dirname(fileURLToPath(import.meta.url))), stage = resolve(process.argv[2]);
const build = process.env.SPARK_BUILD_DIR || '.next-evidence';
const output = join(root, 'tests/.tmp', `live-run-evidence-${Date.now()}`), profile = join(output, 'profile'), workspace = join(output, 'workspace');
for (const folder of [profile, workspace]) mkdirSync(folder, {recursive:true});
const installed = join(process.env.APPDATA, 'spark-chat'), credentialFiles = ['config.env','config.secrets.json','Local State'];
const hash = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const before = Object.fromEntries(credentialFiles.map(name => [name, existsSync(join(installed,name)) ? hash(join(installed,name)) : null]));
const model = process.env.SPARK_LIVE_MODEL || 'aws/anthropic/bedrock-claude-opus-5-5';
const endpoint = process.env.SPARK_LIVE_ENDPOINT || 'nvidia';
const proof = { actualElectron:true, providerMocks:false, routeMocks:false, seededRunStates:false, copiedUserChats:false,
  buildId:readFileSync(join(stage,build,'BUILD_ID'),'utf8').trim(), platform:process.platform, arch:process.arch,
  endpoint, model, passed:false, checks:{} };
let app, page, phase = 'prepare';
const query = (sql,...args) => { const db = new DatabaseSync(join(profile,'spark-chat.db'),{readOnly:true}); try{return db.prepare(sql).all(...args);}finally{db.close();} };
const api = (path,body) => page.evaluate(async ({path,body}) => {
  const response = await fetch(path, body === undefined ? {cache:'no-store'} : {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const value = await response.json(); if(!response.ok) throw new Error(`${path}: ${response.status} ${value.error || ''}`); return value;
},{path,body});
const until = async (fn,label,ms=60000) => { const end=Date.now()+ms; while(Date.now()<end){ const value=await fn(); if(value)return value; await new Promise(done=>setTimeout(done,500)); } throw new Error(`Timed out: ${label}`); };
async function send(bot,conversationId,prompt) {
  const previous = new Set(query('SELECT id FROM runs').map(row=>row.id));
  await page.reload(); await selectBot(page,bot.name);
  await page.locator(`[data-conversation-id="${conversationId}"] .sp-rail-item`).click();
  await page.getByRole('textbox',{name:'Message',exact:true}).fill(prompt);
  await page.getByRole('button',{name:'Send message',exact:true}).click();
  const run = await until(async()=>{
    const confirmation = page.getByRole('dialog',{name:'Choose who writes the code'});
    if(await confirmation.isVisible())await confirmation.getByRole('button',{name:/ writes it, .+ reviews$/}).click();
    const first = query('SELECT id,conversation_id,status,error,stats FROM runs ORDER BY started,rowid').find(row=>!previous.has(row.id));
    return first && first.status!=='running' && first;
  }, 'actual model task', 480000);
  assert.equal(run.status,'completed',run.error);
  await until(async()=>{ const m=await api(`/api/runs/${run.id}/memory`); return !m.pending && m.activity.length && m; },'learning settles');
  const exported = await api(`/api/runs/${run.id}/receipt`);
  writeFileSync(join(output,`${run.id}.json`),JSON.stringify(exported,null,2));
  return {run,exported};
}
try {
  assert.equal(existsSync(join(stage,'.env.local')),false);
  for(const name of credentialFiles.filter(name=>name!=='Local State')) if(before[name])copyFileSync(join(installed,name),join(profile,name));
  const encryptedKey=JSON.parse(readFileSync(join(installed,'Local State'),'utf8')).os_crypt?.encrypted_key;
  assert.equal(typeof encryptedKey,'string'); writeFileSync(join(profile,'Local State'),JSON.stringify({os_crypt:{encrypted_key:encryptedKey}}));
  const env={...process.env};
  for(const key of Object.keys(env))if(/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key))delete env[key];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  Object.assign(env,{NODE_ENV:'production',SPARK_BUILD_DIR:build,SPARK_CHAT_PROFILE:profile,SPARK_CHAT_DB:join(profile,'spark-chat.db'),
    SPARK_CHAT_CONFIG_FILE:join(profile,'config.env'),SPARK_AGENT_HOME:join(profile,'agent'),SPARK_LOG_DIR:join(profile,'logs'),
    AGENT_WORKSPACE:workspace,AGENT_AUTO_LEARN:'true',OLLAMA_LAN_DISCOVERY:'false',SPARK_MCP_HIDDEN:'*',SPARK_MCP_SERVERS:'',
    OBSIDIAN_VAULT:'',REDUCER_ENDPOINT:'',REDUCER_MODEL:'',X_SEARCH_ENDPOINT:'',IMAGE_GENERATOR_ENDPOINT:'',LLAMA_MODEL_DIRS:join(output,'no-models')});
  writeFileSync(join(workspace,'brand-guide.md'),'# Workspace file brand\nBrand: Midnight Otter. Accent: #51C7AE. Self-contained HTML. This is a workspace file, not a saved Shared project knowledge note.\n');
  phase='launch'; console.log(phase);
  app=await _electron.launch({executablePath:join(stage,'node_modules/electron/dist/electron.exe'),args:[join(stage,'electron/main.js')],cwd:launchFolder(join(output,'launch')),env,timeout:60000});
  page=await appWindow(app); page.setDefaultTimeout(15000);
  await page.getByRole('button',{name:'New chat',exact:true}).waitFor();
  const bots=(await api('/api/bots')).bots, spark=bots.find(bot=>bot.id==='spark'), mia=bots.find(bot=>bot.name==='Mia');assert.ok(spark&&mia);
  const settings=await api('/api/agent-settings');
  for(const bot of [spark,mia])await api('/api/bots',{...bot,endpoint,model});
  await api('/api/agent-settings',{...settings.settings,revision:settings.revision,typeSafeEnabled:true,jevStartChecks:true,jevAnswerReview:false,jevAssistance:false,
    maxRounds:0,maxTaskRequests:0,maxRunSeconds:420,contextTokens:32768,maxOutputTokens:4096,approvalMode:'auto',reducerEndpoint:'',reducerModel:''});
  assert.equal((await api('/api/project-knowledge?'+new URLSearchParams({workspace}))).notes.length,0);
  const conversation=(await api('/api/conversations',{title:'Actual evidence, mobile and delegation',bot_id:spark.id})).conversation;
  phase='coding';console.log(phase);
  assert.equal(conversation.bot_id,spark.id,'Coding chat stays with the bot the user addressed');
  const first=await send(spark,conversation.id,'Read shared project knowledge; if empty, use brand-guide.md. Have Mia create relay-test.html and Spark review it. Make a small self-contained responsive Czech coffee page with exact h1 "Káva pro ty, kteří tvoří dlouho do noci.", the project brand and accent, a working cart counter and light/dark toggle persisted in localStorage. No external dependencies or images. Test real clicks and reload in the SAME browser session, and test a 360px mobile viewport as well as desktop. Fix failures. Reply in English with a preview link, who implemented and reviewed, and the actual source of the brand. State what was and was not tested accurately.');
  const exported=first.exported, final=exported.diagnostics.finalAnswer.content;
  assert.equal(query('SELECT bot_id FROM conversations WHERE id=?',first.run.conversation_id)[0].bot_id,spark.id,'Accepted coding team chat stays with Spark');
  assert.equal(exported.export.version,2);assert.match(final,/brand-guide\.md/i);
  assert.match(final,/Midnight Otter/i);assert.match(final,/relay-test\.html/);
  assert.ok(exported.diagnostics.workers.some(w=>w.run.bot.name==='Mia'));
  const timeline=exported.diagnostics.timeline.messages;
  const calls=timeline.flatMap(m=>m.toolCalls||[]).filter(c=>c.name==='browser');
  const args=calls.map(c=>typeof c.arguments==='string'?JSON.parse(c.arguments):c.arguments);
  assert.ok(args.some(a=>a.action==='click'),'Parent really clicked');
  assert.ok(args.filter(a=>a.action==='open').length>=2,'Parent really reopened the page');
  const all=[...timeline,...exported.diagnostics.workers.flatMap(w=>w.timeline.messages)];
  assert.ok(all.flatMap(m=>m.toolCalls||[]).some(c=>c.name==='browser' && (typeof c.arguments==='string'?JSON.parse(c.arguments):c.arguments).action==='viewport'),'Real agent used mobile viewport');
  assert.ok(exported.diagnostics.memory.length,'Export includes actual memory activity');
  proof.checks.coding={runId:first.run.id,status:first.run.status,stats:JSON.parse(first.run.stats),finalAnswer:final,exportVersion:2,workerNames:exported.diagnostics.workers.map(w=>w.run.bot.name),browserActions:args.map(a=>a.action),memory:exported.diagnostics.memory};
  proof.checks.html={bytes:readFileSync(join(workspace,'relay-test.html')).length,sha256:hash(join(workspace,'relay-test.html'))};
  phase='shared-knowledge';console.log(phase);
  await api('/api/project-knowledge',{action:'save',workspace,title:'Project brand',content:'The project brand is Night Shift Coffee and its accent color is #B6FF5C. This explicit shared convention supersedes the older brand-guide.md file.'});
  const secondChat=(await api('/api/conversations',{title:'Actual shared project source',bot_id:spark.id})).conversation;
  const second=await send(spark,secondChat.id,'Which project brand and exact accent are currently saved in Shared project knowledge? Read the saved project notes and state their source. Reply briefly in English and keep files unchanged.');
  const secondFinal=second.exported.diagnostics.finalAnswer.content;
  assert.match(secondFinal,/Night Shift Coffee/);assert.match(secondFinal,/#B6FF5C/i);assert.match(secondFinal,/shared project/i);
  proof.checks.sharedKnowledge={runId:second.run.id,finalAnswer:secondFinal};
  await page.screenshot({path:join(output,'final-ui.png')});
  proof.passed=true;
} catch(error){proof.failure={phase,message:error.message};process.exitCode=1;if(page&&!page.isClosed())await page.screenshot({path:join(output,'failure.png')}).catch(()=>{});}
finally {
  if(page&&!page.isClosed())try{for(const run of query("SELECT id FROM runs WHERE status='running'"))await api(`/api/runs/${run.id}/stop`,{});}catch{}
  await app?.close().catch(()=>{});
  for(const name of [...credentialFiles,'config.mcp-secrets.json'])if(existsSync(join(profile,name)))unlinkSync(join(profile,name));
  proof.installedConfigurationUnchanged=credentialFiles.every(name=>before[name]===(existsSync(join(installed,name))?hash(join(installed,name)):null));
  writeFileSync(join(output,'proof.json'),JSON.stringify(proof,null,2));
}
console.log(JSON.stringify({passed:proof.passed,failure:proof.failure,proof:join(output,'proof.json')}));
