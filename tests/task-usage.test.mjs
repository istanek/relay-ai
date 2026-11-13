import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { closeDb, createConversation, db, finishRun, getRun } from '../lib/storage/db.ts';
import { beginRun, stopRun } from '../lib/agent/runs.ts';
import { taskContext, isTaskBudgetError } from '../lib/team/taskCoordinator.ts';
import { withTaskUsageContext, withTaskUsagePhase } from '../lib/team/taskUsageContext.ts';
import { completeText, resolveEndpoint, streamTurn } from '../lib/models/provider.ts';
import { searchX } from '../lib/tools/xSearch.ts';
import { generateImageBytes } from '../lib/tools/imageGeneration.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]; Object.assign(process.env, original);
});
async function setup(handler, cap=8) {
  const temp=tempWorkspace(); cleanups.push(()=>{closeDb();temp.cleanup();});
  const provider=await fakeProvider(handler); cleanups.push(()=>provider.close()); useProvider(provider.url);
  Object.assign(process.env,{AGENT_WORKSPACE:temp.path,SPARK_AGENT_HOME:join(temp.path,'agent'),SPARK_CHAT_CONFIG_FILE:join(temp.path,'config.env'),SPARK_MCP_SERVERS:'',SPARK_TASK_MAX_ROUNDS:String(cap)});
  const entry=beginRun(createConversation('Request accounting').id,temp.path,'test','fixture',30);
  cleanups.push(()=>{if(getRun(entry.run.id)?.status==='running'){stopRun(entry.run.id);finishRun(entry.run.id,'stopped');}entry.dispose();});
  const cfg={endpoint:resolveEndpoint('test'),model:'fixture',maxTokens:512,temperature:0,enableThinking:false};
  return {provider,entry,cfg};
}
const history=[{role:'user',content:'A small request'}];
const callbacks={onDelta:()=>{},onThinking:()=>{},useTools:false};
const ledger=()=>db().prepare('SELECT run_id,purpose,prompt_tokens,completion_tokens,quality,error FROM task_usage ORDER BY rowid').all().map(row=>({...row}));
function json(response,value){response.writeHead(200,{'content-type':'application/json'});response.end(JSON.stringify(value));}

test('each real HTTP retry spends shared allowance and preserves unknown versus reported usage',async()=>{
  const {provider,entry,cfg}=await setup((_body,response,n)=>{if(n===1){response.writeHead(503,{'retry-after':'0.1'});response.end('Try again');}else reply(response,{content:'Done'});});
  await withTaskUsageContext(entry.run.id,()=>streamTurn(history,cfg,callbacks));
  assert.equal(provider.requests.length,2); assert.equal(taskContext(entry.run.id).roundsUsed,2);
  assert.deepEqual(ledger().map(({run_id,...row})=>row),[
    {purpose:'chat',prompt_tokens:null,completion_tokens:null,quality:'unknown',error:'HTTP 503'},
    {purpose:'chat',prompt_tokens:100,completion_tokens:20,quality:'reported',error:''},
  ]);
});

test('exhaustion blocks the next transport retry before dispatch and survives Continue',async()=>{
  const {provider,entry,cfg}=await setup((_body,response)=>{response.writeHead(503,{'retry-after':'0.1'});response.end('Unavailable');},1);
  await assert.rejects(withTaskUsageContext(entry.run.id,()=>streamTurn(history,cfg,callbacks)),/shared limit of 1/);
  assert.equal(provider.requests.length,1); assert.equal(ledger().length,1);
  finishRun(entry.run.id,'budget_exhausted'); entry.dispose();
  const next=beginRun(entry.run.conversation_id,entry.run.workspace,'test','fixture',30,{resume:true});
  try { await assert.rejects(withTaskUsageContext(next.run.id,()=>completeText(cfg.endpoint,cfg.model,'Summarize','Evidence')),/shared limit of 1/); }
  finally { finishRun(next.run.id,'budget_exhausted');next.dispose(); }
  assert.equal(provider.requests.length,1); assert.equal(taskContext(next.run.id).roundsUsed,1);
});

test('auxiliary and explicit post-completion learning share the task allowance without reopening its outcome',async()=>{
  const {provider,entry,cfg}=await setup((_body,response)=>json(response,{choices:[{message:{content:'Short summary'},finish_reason:'stop'}],usage:{prompt_tokens:0,completion_tokens:0}}),2);
  await withTaskUsageContext(entry.run.id,async()=>{
    assert.equal(await completeText(cfg.endpoint,cfg.model,'Summarize','Evidence'),'Short summary');
    finishRun(entry.run.id,'completed');
    await assert.rejects(completeText(cfg.endpoint,cfg.model,'Ordinary stale call','Evidence'),/no longer running/);
    assert.equal(await withTaskUsagePhase('learning',()=>completeText(cfg.endpoint,cfg.model,'Learn','Evidence'),true),'Short summary');
    await assert.rejects(withTaskUsagePhase('learning',()=>completeText(cfg.endpoint,cfg.model,'Learn again','Evidence'),true),/shared limit of 2/);
  });
  assert.equal(provider.requests.length,2);assert.equal(getRun(entry.run.id).status,'completed');
  assert.deepEqual(ledger().map(({purpose,quality,prompt_tokens,completion_tokens})=>({purpose,quality,prompt_tokens,completion_tokens})),[
    {purpose:'auxiliary',quality:'reported',prompt_tokens:0,completion_tokens:0},
    {purpose:'learning',quality:'reported',prompt_tokens:0,completion_tokens:0},
  ]);
});

test('cancelled before dispatch is not spent; a successful response without usage remains unknown',async()=>{
  const {provider,entry,cfg}=await setup((_body,response)=>{
    response.writeHead(200,{'content-type':'text/event-stream'});
    response.end('data: {"choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  const controller=new AbortController();controller.abort(new DOMException('Stopped','AbortError'));
  await assert.rejects(withTaskUsageContext(entry.run.id,()=>streamTurn(history,cfg,{...callbacks,signal:controller.signal})),/Stopped/);
  assert.equal(provider.requests.length,0);assert.equal(taskContext(entry.run.id).roundsUsed,0);
  await withTaskUsageContext(entry.run.id,()=>streamTurn(history,cfg,callbacks));
  assert.equal(ledger()[0].quality,'unknown');assert.equal(ledger()[0].prompt_tokens,null);
});

test('native Ollama and Anthropic auxiliary requests preserve actual reported counts',async()=>{
  const {entry,cfg}=await setup((body,response,_n,request)=>{
    if(request.url.endsWith('/api/chat')) {response.writeHead(200);response.end(JSON.stringify({message:{content:'Done'},done:true,done_reason:'stop',prompt_eval_count:9,eval_count:2})+'\n');}
    else json(response,{stop_reason:'end_turn',content:[{type:'text',text:'Claude summary'}],usage:{input_tokens:3,cache_read_input_tokens:7,cache_creation_input_tokens:2,output_tokens:0}});
  });
  await withTaskUsageContext(entry.run.id,async()=>{
    await streamTurn(history,{...cfg,endpoint:{...cfg.endpoint,type:'ollama'},ollamaContext:32768},callbacks);
    assert.equal(await completeText({...cfg.endpoint,type:'anthropic'},cfg.model,'Summarize','Evidence'),'Claude summary');
  });
  assert.deepEqual(ledger().map(({prompt_tokens,completion_tokens,quality})=>({prompt_tokens,completion_tokens,quality})),[
    {prompt_tokens:9,completion_tokens:2,quality:'reported'}, {prompt_tokens:12,completion_tokens:0,quality:'reported'},
  ]);
});

test('X research and image generation charge their actual calls without copying private prompts to the ledger',async()=>{
  const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  const {entry}=await setup((_body,response,_n,request)=>{
    if(request.url.endsWith('/responses')) json(response,{status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'A sourced report',annotations:[{type:'url_citation',url:'https://example.com/source'}]}]}],usage:{input_tokens:11,output_tokens:4}});
    else json(response,{data:[{b64_json:png}]});
  });
  process.env.X_SEARCH_ENDPOINT='test';process.env.IMAGE_GENERATOR_ENDPOINT='test';
  await withTaskUsageContext(entry.run.id,async()=>{
    assert.equal((await searchX({query:'private research fixture'})).sources.length,1);
    assert.ok((await generateImageBytes('private image fixture')).bytes.length);
  });
  assert.equal(taskContext(entry.run.id).roundsUsed,2);
  const rows=ledger();assert.deepEqual(rows.map(row=>[row.purpose,row.quality]),[['x_search','reported'],['image_generation','unknown']]);
  assert.ok(!JSON.stringify(rows).includes('private'));assert.ok(!JSON.stringify(db().prepare('SELECT payload FROM task_events').all()).includes('private'));
});

test('independent server module copies share async ownership and response usage association',async()=>{
  const {entry,cfg}=await setup((_body,response)=>json(response,{usage:{prompt_tokens:4,completion_tokens:0}}));
  const duplicate=await import('../lib/team/taskUsageContext.ts?separate-server-chunk');
  const duplicateCoordinator=await import('../lib/team/taskCoordinator.ts?separate-server-chunk');
  assert.equal(isTaskBudgetError(new duplicateCoordinator.TaskBudgetError(1)),true);
  const {reportTaskResponseUsage}=await import('../lib/team/taskUsageContext.ts');
  await withTaskUsageContext(entry.run.id,async()=>{
    const response=await duplicate.taskModelFetch({purpose:'chunk-fixture',endpoint:cfg.endpoint.id,model:cfg.model},cfg.endpoint.baseUrl+'/chat/completions',{method:'POST',body:'{}'});
    const body=await response.json();reportTaskResponseUsage(response,{promptTokens:body.usage.prompt_tokens,completionTokens:body.usage.completion_tokens});
  });
  assert.equal(taskContext(entry.run.id).roundsUsed,1);assert.equal(ledger()[0].purpose,'chunk-fixture');assert.equal(ledger()[0].quality,'reported');assert.equal(ledger()[0].completion_tokens,0);
});
