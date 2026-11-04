import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { closeDb, createConversation, db, finishRun, getAgentState, getRun, saveVerification } from '../lib/db.ts';
import { getBot } from '../lib/bots.ts';
import { beginRun, stopRun } from '../lib/runs.ts';
import { executeTool } from '../lib/tools.ts';
import { markTaskAction, taskContext } from '../lib/taskCoordinator.ts';
import { requiredRunEvidence } from '../lib/runEvidenceContext.ts';
import { contractDigest } from '../lib/artifactVerification.ts';
import { createHash } from 'node:crypto';
import { assertCorrectionShape, correctedContract } from '../lib/contractCorrection.ts';
import { asWorker } from '../lib/workerPolicy.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const cleanups=[],initial={...process.env};
afterEach(()=>{
  for(const cleanup of cleanups.splice(0).reverse())cleanup();
  closeDb();for(const key of Object.keys(process.env))if(!(key in initial))delete process.env[key];Object.assign(process.env,initial);
});
function setup(){
  const temp=tempWorkspace();cleanups.push(()=>{closeDb();temp.cleanup();});
  useProvider('http://127.0.0.1:1/v1',{SPARK_CHAT_DB:join(temp.path,'reviews.sqlite')});
  const conversation=createConversation('Explicit final review','spark');
  const entry=beginRun(conversation.id,temp.path,'test','fixture');
  cleanups.push(()=>{if(getRun(entry.run.id)?.status==='running'){stopRun(entry.run.id);finishRun(entry.run.id,'stopped');}entry.dispose();});
  return {temp,conversation,entry,context:{conversationId:conversation.id,runId:entry.run.id,workspace:temp.path,bot:getBot()}};
}

const reason='The keyboard setup adds three units at $18; the authored expected $36 was an arithmetic error. The requested $18 unit price and quantity behavior are unchanged.';
const oldCheck=()=>({kind:'browser',target:'index.html',description:'Keyboard total',assertion:'text_equals',selector:'#total',expected:'$36',steps:[{action:'click',selector:'#add'},{action:'click',selector:'#add'},{action:'press',key:'Enter'}]});
const requirement=check=>({requirement:'Preserve $18 unit price and working keyboard quantity controls',kind:'behavior',checks:[check]});
const request=check=>({operation:'correct_check',correctionReason:reason,finalReviews:[],requirements:[requirement(check)]});
async function fixture(){
  const s=setup();writeFileSync(join(s.temp.path,'index.html'),'<html><body><button id="add">Add</button><div id="total">$54</div></body></html>');
  await executeTool('set_task_contract',{objective:'Repair cart',requirements:[requirement(oldCheck())],finalReviews:[{botId:'reviewer',paths:['index.html']}]},s.context);
  markTaskAction(s.context.runId);
  s.previous=structuredClone(getAgentState(s.conversation.id).contract);
  s.verification={passed:false,checkedAt:Date.now(),contractHash:contractDigest(s.conversation.id),artifacts:[{path:'index.html',sha256:createHash('sha256').update(readFileSync(join(s.temp.path,'index.html'))).digest('hex'),bytes:readFileSync(join(s.temp.path,'index.html')).length}],results:[{check:oldCheck(),passed:false,detail:'Expected $36; rendered $54'}]};
  saveVerification(s.conversation.id,s.verification);
  return s;
}
test('owner correction versions one mistaken expectation, preserves goals and clears old verification',async()=>{
  const s=await fixture(),before=taskContext(s.context.runId),first=db().prepare('SELECT payload FROM task_contracts WHERE task_id=? AND version=1').get(before.taskId).payload;
  const changed=await executeTool('set_task_contract',request({...oldCheck(),expected:'$54'}),s.context);assert.equal(changed.result.criteriaChanged,true);
  const state=getAgentState(s.conversation.id),after=taskContext(s.context.runId);
  assert.equal(after.contractVersion,2);assert.equal(state.verification,null);
  assert.deepEqual({...state.contract,checks:s.previous.checks},s.previous);
  assert.equal(state.contract.checks[0].expected,'$54');
  assert.equal(db().prepare('SELECT payload FROM task_contracts WHERE task_id=? AND version=1').get(before.taskId).payload,first);
  const event=JSON.parse(db().prepare("SELECT payload FROM task_events WHERE task_id=? AND type='contract_check_corrected'").get(before.taskId).payload);
  assert.equal(event.reason,reason);assert.deepEqual(event.previousCheck,oldCheck());assert.equal(event.correctedCheck.expected,'$54');
  for(const brief of [false,true]){const evidence=requiredRunEvidence(s.conversation.id,s.context.runId,brief);assert.match(evidence,/recordedCheckCorrection/);assert.match(evidence,/newExpected.*\$54/);assert.match(evidence,/verify_task on the corrected/);}
  assert.equal(event.failedContractHash,s.verification.contractHash);assert.equal(event.requiresNewVerificationAndReview,true);
  await assert.rejects(executeTool('set_task_contract',request({...oldCheck(),expected:'$72'}),s.context),/verify_task/);
});
test('append missing setup without rewriting or dropping original actions',async()=>{
  const s=await fixture(),check={...oldCheck(),steps:[...oldCheck().steps,{action:'focus',selector:'#total'}]};
  await executeTool('set_task_contract',request(check),s.context);
  assert.deepEqual(getAgentState(s.conversation.id).contract.checks[0],check);
});

test('owner can repair one wrong setup selector while retaining the action sequence and exact expected result',async()=>{
  const s=await fixture(),check=oldCheck();
  check.steps[1]={action:'click',selector:'#quantity-plus'};
  await executeTool('set_task_contract',request(check),s.context);
  const current=getAgentState(s.conversation.id).contract;
  assert.deepEqual(current.checks[0],check);
  assert.deepEqual({...current,checks:s.previous.checks},s.previous);
  assert.equal(getAgentState(s.conversation.id).verification,null);
  const event=JSON.parse(db().prepare("SELECT payload FROM task_events WHERE type='contract_check_corrected'").get().payload);
  assert.deepEqual(event.previousCheck.steps,oldCheck().steps);
  assert.deepEqual(event.correctedCheck.steps,check.steps);
  assert.equal(event.requiresNewVerificationAndReview,true);
});

test('setup repair cannot replace actions, change keys or inputs, retarget multiple steps or also change the expectation',async()=>{
  const s=await fixture();
  const variants=[
    [{action:'focus',selector:'#add'},...oldCheck().steps.slice(1)],
    [...oldCheck().steps.slice(0,2),{action:'press',key:'Space'}],
    [{action:'click',selector:'#other'},{action:'click',selector:'#plus'},oldCheck().steps[2]],
    [{action:'click',selector:''},...oldCheck().steps.slice(1)],
    [{action:'click',selector:'#other',value:'new'},...oldCheck().steps.slice(1)],
  ];
  for(const steps of variants)await assert.rejects(executeTool('set_task_contract',request({...oldCheck(),steps}),s.context),/setup|input|selector/);
  await assert.rejects(executeTool('set_task_contract',request({...oldCheck(),expected:'$54',steps:[{action:'click',selector:'#other'},...oldCheck().steps.slice(1)]}),s.context),/both/);
  assert.deepEqual(getAgentState(s.conversation.id).contract,s.previous);
});

test('reviewer correction error gives the required empty-array syntax without allowing reviewer changes',async()=>{
  const s=await fixture();
  await assert.rejects(executeTool('set_task_contract',{...request({...oldCheck(),expected:'$54'}),finalReviews:[{botId:'reviewer',paths:['index.html']}]},s.context),/include finalReviews: \[\].*do not omit/);
  assert.deepEqual(getAgentState(s.conversation.id).contract,s.previous);
});
test('correction rejects changing requirements, predicates, selectors, targets, kinds or existing setup',async()=>{
  const s=await fixture();
  const changed=[{...oldCheck(),expected:'$54',selector:'body',assertion:'visible'},{...oldCheck(),expected:'$54',assertion:'text_contains'},
    {...oldCheck(),target:'other.html',expected:'$54'},{...oldCheck(),steps:[]},{...oldCheck(),steps:oldCheck().steps.slice(1)},
    {...oldCheck(),expected:'$54',steps:[...oldCheck().steps,{action:'reload'}]}, {...oldCheck(),expected:''},oldCheck(),
    {...oldCheck(),kind:'file_contains',expected:'$54'}, {...oldCheck(),description:'Changed',expected:'$54'}];
  for(const check of changed)await assert.rejects(executeTool('set_task_contract',request(check),s.context));
  for(const change of [{correctionReason:'short'},{objective:'Weaker goal'},{finalReviews:[{botId:'reviewer',paths:['index.html']}]},
    {requirements:[{...requirement({...oldCheck(),expected:'$54'}),requirement:'No keyboard requirement'}]}])
    await assert.rejects(executeTool('set_task_contract',{...request({...oldCheck(),expected:'$54'}),...change},s.context));
  assert.deepEqual(getAgentState(s.conversation.id).contract,s.previous);assert.equal(taskContext(s.context.runId).contractVersion,1);
});
test('requires current failed evidence; passing, cancelled, changed check, stale contract and artifact cannot authorize correction',async()=>{
  const s=await fixture();
  for(const verification of [null,{...s.verification,passed:true},{...s.verification,cancelled:true},{...s.verification,contractHash:'old'},
    {...s.verification,results:[{check:{...oldCheck(),selector:'other'},passed:false}]},{...s.verification,artifacts:[]}]){
    saveVerification(s.conversation.id,verification);
    await assert.rejects(executeTool('set_task_contract',request({...oldCheck(),expected:'$54'}),s.context),/verify_task|tested file/);
  }
  saveVerification(s.conversation.id,s.verification);writeFileSync(join(s.temp.path,'index.html'),'different bytes');
  await assert.rejects(executeTool('set_task_contract',request({...oldCheck(),expected:'$54'}),s.context),/inputs changed/);
  assert.equal(taskContext(s.context.runId).contractVersion,1);
});
test('correction requires independent review, unique check identity and a recorded reason even through the internal boundary',async()=>{
  const s=await fixture(),next=structuredClone(s.previous);next.checks[0].expected='$54';
  assert.throws(()=>assertCorrectionShape(s.previous,next,{index:0,reason:''}),/explanation/);
  const absent={...s.previous,finalReviews:undefined};assert.throws(()=>assertCorrectionShape(absent,{...next,finalReviews:undefined},{index:0,reason}),/reviewer/);
  assert.throws(()=>assertCorrectionShape(s.previous,{...next,acceptance:['weakened']},{index:0,reason}),/preserve/);
  const duplicate={...s.previous,checks:[oldCheck(),oldCheck()]};
  assert.throws(()=>correctedContract(duplicate,{checks:[next.checks[0]],coverage:[{acceptanceIndex:0,kind:'behavior',checkIndexes:[0]}]},reason),/exactly one existing/);
  const substring={...s.previous,checks:[{...oldCheck(),assertion:'text_contains'}]};
  assert.throws(()=>assertCorrectionShape(substring,{...substring,checks:[{...substring.checks[0],expected:'$'}]},{index:0,reason}),/substring/);
});
test('stopped owners and delegated workers cannot correct acceptance checks',async()=>{
  const s=await fixture();
  await assert.rejects(asWorker(()=>executeTool('set_task_contract',request({...oldCheck(),expected:'$54'}),s.context)),/Delegated workers/);
  stopRun(s.context.runId);finishRun(s.context.runId,'stopped');
  await assert.rejects(executeTool('set_task_contract',request({...oldCheck(),expected:'$54'}),s.context),/stop|running|cancel/i);
  assert.equal(taskContext(s.context.runId).contractVersion,1);
});


test('a wrong rendered-text target can be corrected together with its exact expectation; predicate and user goal stay fixed',async()=>{
  const s=await fixture();
  const check={...oldCheck(),selector:'#visible-counter',expected:'3'};
  await executeTool('set_task_contract',request(check),s.context);
  const current=getAgentState(s.conversation.id).contract;
  assert.deepEqual(current.acceptance,s.previous.acceptance);assert.deepEqual(current.checks[0],check);
  assert.deepEqual(current.checks[0].steps,s.previous.checks[0].steps);
  assert.deepEqual(current.finalReviews,s.previous.finalReviews);
});
