// Actual local inference only. Fresh Relay profile/workspace per trial, identical
// limits, rotated order, independent held-out oracle and whole-device samples.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, createWriteStream, existsSync, readdirSync } from 'node:fs';
import { join, resolve, delimiter, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { ablationCases } from './local-agent-ablation-cases.mjs';
import { monitorInferenceResources } from './inference-resource-sampler.mjs';
const args=process.argv.slice(2), arg=(name,fallback)=>{const i=args.indexOf(name);return i<0?fallback:args[i+1];};
for(let i=0;i<args.length;i+=2) assert.ok(['--repeat','--seconds','--requests','--only','--modes','--out'].includes(args[i])&&args[i+1],`Invalid option ${args[i]}`);
const integer=(name,defaultValue,min,max)=>{const n=Number(arg(name,defaultValue));assert.ok(Number.isInteger(n)&&n>=min&&n<=max,`Invalid ${name}`);return n;};
const repeats=integer('--repeat','2',1,20), seconds=integer('--seconds','600',30,7200), requests=integer('--requests','80',4,1000);
const modes=arg('--modes','single,generic,specialized').split(','), only=arg('--only','cart,intervals').split(',');
assert.ok(modes.length&&modes.every(m=>['single','generic','specialized'].includes(m))); assert.ok(only.every(id=>ablationCases.some(c=>c.id===id)));
const url=process.env.RELAY_LOCAL_TEST_URL||'http://127.0.0.1:8080/v1', parsed=new URL(url);
assert.ok(['127.0.0.1','localhost','[::1]'].includes(parsed.hostname)&&!parsed.username&&!parsed.password&&!parsed.search&&!parsed.hash,'Local server only, without embedded credentials');
const read=async path=>{const r=await fetch(path,{signal:AbortSignal.timeout(5000)});if(!r.ok)throw new Error(`Server preflight HTTP ${r.status}`);return r.json();};
const models=await read(url+'/models'),props=await read(parsed.origin+'/props'), model=models.data[0].id;
const output=resolve(arg('--out',`tests/.tmp/local-agent-ablation-${Date.now()}`));
assert.ok(!existsSync(join(output,'config.json')),'Use a new output directory; earlier trials must remain intact');
mkdirSync(output,{recursive:true});
const hash=s=>createHash('sha256').update(s).digest('hex');
const sourceFiles=[...readdirSync('lib',{recursive:true}).filter(name=>name.endsWith('.ts')).map(name=>'lib/'+name.replaceAll('\\','/')),
  ...['local-agent-ablation','local-agent-ablation-worker','local-agent-ablation-cases','local-agent-ablation-oracle','inference-resource-sampler'].map(name=>'scripts/'+name+'.mjs'), 'package-lock.json'].sort();
const sourceHash=hash(sourceFiles.map(path=>`${path}:${hash(readFileSync(path))}`).join('\n'));
const config={model,url,build:props.build_info,serverSlots:props.total_slots,contextTokens:32768,maxOutputTokens:4096,reasoning:'off',temperature:0,
  sourceHash, inputs:ablationCases.filter(c=>only.includes(c.id)).map(c=>({id:c.id,sha256:hash(JSON.stringify(c))})),
  concurrentRequests:1,seconds,sharedRequests:requests,repeats,modes,cases:only,order:'Rotate modes by repetition and case; no KV cache flush',
  limitations:['Equal ceilings do not mean equal consumed tokens or GPU time.','Whole-device memory includes other processes and preallocated server caches.','Small authored coding pilot; not an accuracy claim for long tasks.','Same tool set across trials, with production role restrictions in team modes.','Reviewer is read-only in both team modes. Jev and persistent learning disabled in every trial.']};
writeFileSync(join(output,'config.json'),JSON.stringify(config,null,2));
console.log(JSON.stringify({output,config}));
const results=[];
for(let rep=0;rep<repeats;rep++) for(const [caseIndex,id] of only.entries()) {
  const scenario=ablationCases.find(c=>c.id===id),offset=(rep+caseIndex)%modes.length, order=[...modes.slice(offset),...modes.slice(0,offset)];
  for(const mode of order) {
    const slots=await read(parsed.origin+'/slots');assert.ok(slots.every(s=>!s.is_processing),'Model is busy; do not interfere with another chat');
    const profile=join(output,`${rep+1}-${id}-${mode}`);mkdirSync(profile,{recursive:true});
    const env={};for(const [key,value] of Object.entries(process.env))if(/^(PATH|SystemRoot|WINDIR|COMSPEC|PATHEXT|SYSTEMDRIVE|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|LANG|LC_ALL|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP)$/i.test(key))env[key]=value;
    const pathKey=Object.keys(env).find(k=>k.toLowerCase()==='path')||'PATH';env[pathKey]=dirname(process.execPath)+delimiter+(env[pathKey]||'');
    Object.assign(env,{ELECTRON_RUN_AS_NODE:'1',RELAY_ABLATION_CHILD:'1',RELAY_ABLATION_SAMPLE_CHILD:'0',SPARK_CHAT_PROFILE:profile,SPARK_CHAT_CONFIG_FILE:join(profile,'config.env'),SPARK_CHAT_DB:join(profile,'runs.db'),
      SPARK_AGENT_HOME:join(profile,'agent'),AGENT_WORKSPACE:join(profile,'workspace'),SPARK_DEFAULT_TEAM:'presets',SPARK_MCP_HIDDEN:'*',SPARK_MCP_SERVERS:'',SPARK_LOG_DIR:join(profile,'logs'),
      OLLAMA_LAN_DISCOVERY:'false',AGENT_AUTO_LEARN:'false',TYPESAFE_ENABLED:'false',LLM_ENDPOINTS:'bench',LLM_BENCH_URL:url,LLM_BENCH_TYPE:'openai',LLM_BENCH_KEY:'not-needed',LLM_BENCH_REASONING:'off',
      LLM_MODEL:model,LLM_ENABLE_THINKING:'false',LLM_TEMPERATURE:'0',LLM_CONTEXT_TOKENS:'32768',LLM_MAX_TOKENS:'4096',LLM_MAX_ROUNDS:'0',SPARK_TASK_MAX_ROUNDS:String(requests),AGENT_MAX_RUN_SECONDS:String(seconds)});
    console.log(JSON.stringify({event:'starting',rep:rep+1,id,mode}));
    assert.equal(hash(sourceFiles.map(path=>`${path}:${hash(readFileSync(path))}`).join('\n')),sourceHash,'Source changed during experiment; start a new series');
    const monitor=await monitorInferenceResources();
    const log=createWriteStream(join(profile,'worker.log'));
    const child=spawn(process.execPath,['--experimental-strip-types','--no-warnings','--import','./tests/register.mjs','scripts/local-agent-ablation-worker.mjs',id,mode],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
    child.stdout.pipe(log,{end:false});child.stderr.pipe(log,{end:false});
    const exit=await new Promise((accept,reject)=>{child.once('error',reject);child.once('close',code=>accept(code));});log.end();
    let result;try {result=JSON.parse(readFileSync(join(profile,'result.json'),'utf8'));}catch{result={id,mode,error:`No trial result, child exit ${exit}`};}
    result.resources=await monitor.stop();writeFileSync(join(profile,'result.json'),JSON.stringify(result,null,2));
    const target=join(profile,'workspace',scenario.target);
    let checks;try{checks=JSON.parse(execFileSync(process.execPath,['scripts/local-agent-ablation-oracle.mjs',id,target],{env,windowsHide:true,timeout:10000,maxBuffer:65536,encoding:'utf8'}));}
    catch{checks=[{name:'Independent grader executed',passed:false}];}
    for(const [name,content]of Object.entries(scenario.initial))if(name!==scenario.target){let passed=false;try{passed=hash(readFileSync(join(profile,'workspace',name)))===hash(content);}catch{/* missing input is a failure */}checks.push({name:`Preserved ${name}`,passed});}
    const extra=readdirSync(join(profile,'workspace'),{withFileTypes:true}).filter(file=>file.isFile()&&!(file.name in scenario.initial)).map(file=>file.name);
    checks.push({name:'Only requested source changed; no extra workspace files',passed:extra.length===0,...(extra.length?{extra}:{})});
    const usage=result.usage||[], reported=usage.filter(r=>r.quality==='reported');
    const item={rep:rep+1,id,mode,status:result.status,error:result.error,checksPassed:checks.filter(c=>c.passed).length,checksTotal:checks.length,
      qualityPassed:checks.every(c=>c.passed),completed:result.status==='completed',wallMs:result.wallMs,workers:result.workerCount,
      participantBots:[...new Set((result.runs||[]).map(r=>r.bot))],
      workflowFollowed:mode==='single'?result.workerCount===0:['coder','reviewer'].every(bot=>(result.runs||[]).some(r=>r.bot===bot)),
      requests:usage.length,reportedRequests:reported.length,reportedPromptTokens:reported.reduce((s,r)=>s+(r.prompt_tokens||0),0),reportedCompletionTokens:reported.reduce((s,r)=>s+(r.completion_tokens||0),0),
      gpuPeakMiB:result.resources?.gpuPeakMiB,peakActive:result.peakActive,peakQueued:result.peakQueued,profile};
    results.push(item);writeFileSync(join(profile,'grade.json'),JSON.stringify({checks,summary:item},null,2));writeFileSync(join(output,'summary.json'),JSON.stringify({config,results},null,2));console.log(JSON.stringify(item));
    if(result.error) throw new Error(`Infrastructure failure: ${result.error}`);
  }
}
console.log(JSON.stringify({event:'finished',output,trials:results.length,qualityPassed:results.filter(r=>r.qualityPassed).length,completed:results.filter(r=>r.completed).length}));
