// Controlled real-model replay of a recorded coding assignment. No provider
// fixtures: runs the actual dispatch/worker/tools against local llama.cpp.
// It isolates handoff quality, not the coordinator's planning or desktop UI.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { backup } from 'node:sqlite';
import { tempWorkspace } from './helpers.mjs';
import { captureLocalModel } from './local-model-capture.mjs';

const source=process.env.RELAY_CODING_SOURCE, record=process.env.RELAY_CODING_REPLAY_RECORD, output=process.env.RELAY_CODING_LOG;
assert.ok(source && record && output, 'Select the recorded workspace, assignment and private evidence output.');
const recorded=JSON.parse(readFileSync(record,'utf8'));
const original=recorded[0].users[0].content;
const assignment=recorded[2].users[0].content.replace(/\n\nThe fixed original acceptance contract is in the app's run context\. Do not weaken or replace it\.$/, '');
const temp=tempWorkspace(), workspace=join(temp.path,'workspace');
cpSync(source,workspace,{recursive:true});
const fixed=['SPEC.md','package.json','tests/acceptance.mjs','tests/cli-input.json','tests/cli-bad.json'];
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const hashes=Object.fromEntries(fixed.map(path=>[path,sha(readFileSync(join(workspace,path)))]));
for(const file of fixed)assert.equal(hashes[file],sha(readFileSync(new URL(`./fixtures/order-engine/${file}`,import.meta.url))));
const log=value=>appendFileSync(output,JSON.stringify({at:new Date().toISOString(),...value})+'\n');
const check=()=>spawnSync(process.execPath,['tests/acceptance.mjs'],{cwd:workspace,encoding:'utf8',windowsHide:true,timeout:60000});
const before=check();assert.equal(before.status,1);
writeFileSync(output+'.baseline.log',before.stdout+before.stderr);
const slots=await (await fetch('http://127.0.0.1:8080/slots')).json();assert.ok(slots.every(slot=>!slot.is_processing));
const model=(await (await fetch('http://127.0.0.1:8080/v1/models')).json()).data[0].id;
const capture=await captureLocalModel(output+'.requests.jsonl');
for(const key of Object.keys(process.env))if(/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key))delete process.env[key];
Object.assign(process.env,{SPARK_CHAT_DB:join(temp.path,'history.db'),SPARK_DEFAULT_TEAM:'presets',SPARK_CHAT_CONFIG_FILE:join(temp.path,'config.env'),
  SPARK_AGENT_HOME:join(temp.path,'agent'),SPARK_LOG_DIR:join(temp.path,'logs'),AGENT_WORKSPACE:workspace,SPARK_TEST_NODE:process.execPath,
  SPARK_MCP_HIDDEN:'*',OLLAMA_LAN_DISCOVERY:'false',AGENT_AUTO_LEARN:'false',TYPESAFE_ENABLED:'false',
  LLM_ENDPOINTS:'localtest',LLM_LOCALTEST_URL:capture.url,LLM_LOCALTEST_TYPE:'openai',LLM_MODEL:model,LLM_ENABLE_THINKING:'false',
  AGENT_MAX_RUN_SECONDS:'900',SPARK_TASK_MAX_ROUNDS:'1000'});
const {addMessage,closeDb,createConversation,db,finishRun,getRun,setSetting}=await import('../lib/storage/db.ts');
const {getBot}=await import('../lib/team/bots.ts');
const {beginRun}=await import('../lib/agent/runs.ts');
const {recordTaskContract}=await import('../lib/team/taskCoordinator.ts');
const {pinCodingConfig,prepareCodingConfig,saveCodingOrchestrationConfig}=await import('../lib/team/codingOrchestrationState.ts');
const {dispatchCodingWorker}=await import('../lib/team/codingOrchestration.ts');
setSetting('development.node',process.execPath);
setSetting('bot_profiles',JSON.stringify(['spark','coder'].map(id=>({...getBot(id),endpoint:'localtest',model}))));
saveCodingOrchestrationConfig({orchestratorBotId:'spark',workerBotId:'coder',maxRepairs:1});
const conv=createConversation('Recorded repair assignment','spark'),parent=beginRun(conv.id,workspace,'localtest',model);
addMessage(conv.id,'user',original,{runId:parent.run.id});
pinCodingConfig(parent.run.id,prepareCodingConfig());
recordTaskContract(parent.run.id,{...recorded[0].state.contract,runId:parent.run.id});
let timer;
try {
  log({event:'starting',model,original,assignment,hashes,baseline:before.stdout.trim().split('\n').at(-1),
    sourceHash:sha(readFileSync(new URL('../lib/team/codingOrchestration.ts',import.meta.url)))});
  timer=setInterval(()=>log({event:'progress',runs:db().prepare('SELECT id,status FROM runs').all(),
    tools:db().prepare("SELECT name,count(*) AS count FROM messages WHERE role='tool' GROUP BY name").all()}),15000);
  const result=await dispatchCodingWorker({title:'Recorded remaining repair',prompt:assignment},
    {conversationId:conv.id,runId:parent.run.id,workspace,bot:getBot('spark'),signal:parent.controller.signal,endpoint:'localtest',model});
  log({event:'handback',result});
  for(const file of fixed)assert.equal(sha(readFileSync(join(workspace,file))),hashes[file],'Immutable input changed: '+file);
  const after=check();writeFileSync(output+'.acceptance.log',after.stdout+after.stderr);
  log({event:'independent_result',exitCode:after.status,result:after.stdout.trim().split('\n').at(-1),immutableInputs:true,
    runs:db().prepare('SELECT id,status,started,ended,stats FROM runs').all()});
  assert.equal(after.status,0,'The real worker must fix the defect despite the recorded incorrect diagnosis.');
} catch(error){log({event:'error',error:String(error)});process.exitCode=1;}
finally {
  clearInterval(timer);
  if(getRun(parent.run.id)?.status==='running')finishRun(parent.run.id,'stopped','Controlled dispatch test ended; no coordinator model was executed.');
  parent.dispose();await backup(db(),output+'.sqlite');closeDb();await capture.close();
  cpSync(workspace,output+'.workspace',{recursive:true});
  cpSync(join(temp.path,'logs'),output+'.logs',{recursive:true});
  temp.cleanup();
}
