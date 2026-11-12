// One isolated Relay profile/process per trial. Production execution and tools.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ablationCases } from './local-agent-ablation-cases.mjs';
import { monitorInferenceResources } from './inference-resource-sampler.mjs';
const [id, mode] = process.argv.slice(2), scenario=ablationCases.find(c=>c.id===id);
if (!scenario || !['single','generic','specialized'].includes(mode) || !process.env.RELAY_ABLATION_CHILD) throw new Error('Launch through local-agent-ablation.mjs');
const profile=process.env.SPARK_CHAT_PROFILE, workspace=process.env.AGENT_WORKSPACE;
mkdirSync(workspace,{recursive:true}); writeFileSync(process.env.SPARK_CHAT_CONFIG_FILE,'# Disposable ablation profile\n');
for (const [name,content] of Object.entries(scenario.initial)) writeFileSync(join(workspace,name),content);
const { beginRun, stopRun }=await import('../lib/agent/runs.ts');
const database=await import('../lib/storage/db.ts');
const { executeRun }=await import('../lib/agent/execution.ts');
const { saveBot,getBot }=await import('../lib/team/bots.ts');
const { pinCodingConfig,prepareCodingConfig }=await import('../lib/team/codingOrchestrationState.ts');
const { inferenceAdmissionSnapshot }=await import('../lib/models/inferenceAdmission.ts');
const common='Complete the assigned workspace task. Inspect files, preserve unrelated content, verify results and report concrete findings. Use no network services or files outside this workspace.';
const tools=['list_files','read_file','write_file','edit_file','run_command','set_task_contract','verify_task','update_plan'];
for (const botId of ['spark','coder','reviewer']) {
  const specialized={spark:'Coordinate the implementation and independent review, reconcile findings and own the final result.',
    coder:'You specialize in JavaScript engineering: implement small correct changes, reason about integer precision, validation, mutation and boundary conditions, then run project tests.',
    reviewer:'You specialize in independent source review: inspect actual current code for concrete defects, validation, numeric accuracy, mutation and boundary conditions. Return actionable findings, or say which requirements you verified.'};
  saveBot({...getBot(botId),endpoint:'bench',model:process.env.LLM_MODEL,
    description:mode==='specialized'?specialized[botId]:'General task assistant', instructions:common+(mode==='specialized'?' '+specialized[botId]:''),
    handoffs:mode!=='single'&&botId==='spark',teammates:mode!=='single'&&botId==='spark'?['coder','reviewer']:[],
    tools:botId==='reviewer'?['list_files','read_file']:botId==='spark'&&mode!=='single'?[...tools,'dispatch_coding_worker','delegate_tasks']:tools});
}
const conversation=database.createConversation(`Ablation ${id} ${mode}`,'spark');
const entry=beginRun(conversation.id,workspace,'bench',process.env.LLM_MODEL,Number(process.env.AGENT_MAX_RUN_SECONDS));
if(mode!=='single') pinCodingConfig(entry.run.id,prepareCodingConfig({orchestratorBotId:'spark',workerBotId:'coder',maxRepairs:2,autoRouting:false},undefined,true));
const processInstruction=mode==='single'?'Implement and review the result yourself.':
  'Use dispatch_coding_worker to give implementation to coder. After implementation, use delegate_tasks to ask reviewer for an independent source review of the final file. Fix concrete findings through coder and verify the result yourself.';
database.addMessage(conversation.id,'user',scenario.requirement+'\n'+processInstruction,{runId:entry.run.id});
const monitor=process.env.RELAY_ABLATION_SAMPLE_CHILD==='0'?null:await monitorInferenceResources(), started=Date.now();
const proof={id,mode,actualModel:true,providerMocks:false,model:process.env.LLM_MODEL,runId:entry.run.id};
let peakActive=0, peakQueued=0;
const timer=setInterval(()=>{const lanes=inferenceAdmissionSnapshot(); peakActive=Math.max(peakActive,...lanes.map(l=>l.active)); peakQueued=Math.max(peakQueued,...lanes.map(l=>l.queued));},50);
const onStop=()=>stopRun(entry.run.id,'Benchmark interrupted by user.');
process.on('SIGINT',onStop);process.on('SIGTERM',onStop);
try {
  const outcome=await executeRun(entry,event=>{if(event.type==='stage' && event.state==='active') console.log(JSON.stringify({event:'stage',label:event.label}));});
  proof.status=outcome.run.status; proof.answer=outcome.answer; proof.reason=outcome.run.error;
  const runs=database.db().prepare('SELECT id,status,stats,error,bot_snapshot FROM runs').all();
  proof.runs=runs.map(({bot_snapshot,...r})=>({...r,bot:JSON.parse(bot_snapshot||'{}').id,stats:JSON.parse(r.stats||'{}')}));
  proof.usage=database.db().prepare('SELECT purpose,quality,prompt_tokens,completion_tokens FROM task_usage').all();
  proof.toolErrors=database.db().prepare("SELECT name,content FROM messages WHERE role='tool' AND state='error'").all();
  proof.workerCount=runs.length-1;
} catch(error) {proof.error=String(error);process.exitCode=1;}
finally {clearInterval(timer); proof.wallMs=Date.now()-started; proof.peakActive=peakActive;proof.peakQueued=peakQueued;proof.resources=await monitor?.stop();
  proof.permitsAfterRun=inferenceAdmissionSnapshot(); writeFileSync(join(profile,'result.json'),JSON.stringify(proof,null,2)); database.closeDb();
  console.log(JSON.stringify({event:'finished',id,mode,status:proof.status,error:proof.error,wallMs:proof.wallMs,workers:proof.workerCount}));}
