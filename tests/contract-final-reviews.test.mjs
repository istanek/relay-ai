import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { closeDb, createConversation, db, finishRun, getAgentState, getRun, saveVerification, setSetting } from '../lib/db.ts';
import { getBot } from '../lib/bots.ts';
import { beginRun, stopRun } from '../lib/runs.ts';
import { executeTool, tools } from '../lib/tools.ts';
import { contractCoverage, assertContractStrengthening } from '../lib/contractCoverage.ts';
import { markTaskAction, recordTaskContract, taskContext } from '../lib/taskCoordinator.ts';
import { contractDigest } from '../lib/artifactVerification.ts';
import { asWorker } from '../lib/workerPolicy.ts';
import { recordGoogleSource, withGoogleRun } from '../lib/googleWorkspacePolicy.ts';
import { GOOGLE_SERVICE_SCOPES } from '../lib/googleWorkspaceTypes.ts';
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
const contract=()=>({objective:'Produce a report',scope:['report.txt'],constraints:[],acceptance:['Report has required content'],
  checks:[{kind:'file_contains',target:'report.txt',expected:'required',description:'Required report text'}],decisions:[],risks:[],
  coverageVersion:1,coverage:[{acceptanceIndex:0,kind:'artifact',checkIndexes:[0]}]});
const review=(botId='reviewer',paths=['report.txt'])=>({botId,paths});
const payload=value=>{const{runId:_runId,proposedBy:_proposedBy,...rest}=value;return rest;};

test('explicit final reviewer is optional, persists losslessly and does not rewrite existing executable coverage',async()=>{
  const {temp,conversation,context}=setup(),legacy=contract();
  const schema=tools.find(tool=>tool.function.name==='set_task_contract').function.parameters;
  assert.ok(schema.properties.finalReviews);assert.ok(!schema.required.includes('finalReviews'));
  await executeTool('set_task_contract',legacy,context);
  assert.equal(getAgentState(conversation.id).contract.finalReviews,undefined,'Legacy contracts acquire no implied reviewer');
  const empty=await executeTool('set_task_contract',{...legacy,finalReviews:[]},context);
  assert.equal(empty.result.contractVersion,1,'An empty optional declaration does not invent a new contract version');
  const explicit={...legacy,finalReviews:[review()]};
  const saved=await executeTool('set_task_contract',explicit,context);
  assert.equal(saved.result.contractVersion,2);
  assert.deepEqual(payload(getAgentState(conversation.id).contract),explicit);
  const again=await executeTool('set_task_contract',structuredClone(explicit),context);
  assert.equal(again.result.contractVersion,2,'Same review obligation is idempotent');
  writeFileSync(join(temp.path,'report.txt'),'required');
  const checks=await executeTool('verify_task',{},context);
  assert.equal(checks.result.checksPassed,true,'Executable checks retain their own result; final reviewer is a separate completion obligation');
  closeDb();assert.deepEqual(getAgentState(conversation.id).contract.finalReviews,[review()]);
  assert.deepEqual(getAgentState(conversation.id).contract.coverage,legacy.coverage);
});

test('owner can only strengthen frozen reviewer obligations; versions and prior evidence stay intact',async()=>{
  const {conversation,context}=setup();
  await executeTool('set_task_contract',contract(),context);markTaskAction(context.runId);
  const first=taskContext(context.runId),original=db().prepare('SELECT payload FROM task_contracts WHERE task_id=? AND version=1').get(first.taskId).payload;
  const oldHash=contractDigest(conversation.id);saveVerification(conversation.id,{passed:true,checkedAt:Date.now(),contractHash:oldHash,results:[]});
  await executeTool('set_task_contract',{...contract(),finalReviews:[review()]},context);
  assert.equal(taskContext(context.runId).contractVersion,2);assert.equal(getAgentState(conversation.id).verification,null);
  assert.notEqual(contractDigest(conversation.id),oldHash);
  assert.equal(db().prepare('SELECT payload FROM task_contracts WHERE task_id=? AND version=1').get(first.taskId).payload,original);
  const stronger={...contract(),finalReviews:[review('reviewer',['report.txt','appendix.txt']),review('researcher')]};
  await executeTool('set_task_contract',stronger,context);
  assert.equal(taskContext(context.runId).contractVersion,3);
  for(const finalReviews of [undefined,[],[review('researcher')],[review('reviewer',['different.txt']),review('researcher')],[review(),review('researcher')]]){
    const next={...stronger,finalReviews};if(finalReviews===undefined)delete next.finalReviews;
    await assert.rejects(executeTool('set_task_contract',next,context),/frozen.*reviewer|reviewer.*removed/i);
  }
  assert.equal(taskContext(context.runId).contractVersion,3);
});

test('invalid, unknown, self, unauthorized and out-of-workspace reviewer declarations cannot change grants or save a contract',async()=>{
  const {context,conversation}=setup();
  for(const finalReviews of [[review('missing')],[review('spark')],[review('',[])],[review(),review()],
    [review('reviewer',[])],[review('reviewer',['../outside.txt'])],[review('reviewer',['C:\\outside.txt'])],
    [review('reviewer',['/outside.txt'])],[review('reviewer',['folder/report.txt','folder\\report.txt'])]]){
    await assert.rejects(executeTool('set_task_contract',{...contract(),finalReviews},context));
    assert.equal(getAgentState(conversation.id).contract,null);
  }
  const bot={...getBot(),teammates:[]};
  await assert.rejects(executeTool('set_task_contract',{...contract(),finalReviews:[review()]},{...context,bot}),/allowed independent teammate/);
  await assert.rejects(executeTool('set_task_contract',{...contract(),finalReviews:[review()]},{...context,bot:{...getBot(),tools:['set_task_contract']}}),/needs delegate_tasks/);
  assert.deepEqual(getBot().teammates,['researcher','coder','reviewer']);
  assert.equal(taskContext(context.runId).contractVersion,0);
});

test('review globs are rejected before freezing a contract or adding obligations; concrete future paths remain valid',async()=>{
  const {context,conversation}=setup();
  for(const path of ['src/*.mjs','src/**/index.mjs','src/module?.mjs']) {
    await assert.rejects(executeTool('set_task_contract',{...contract(),finalReviews:[review('reviewer',[path])]},context),/exact files, not globs.*list_files/);
    assert.equal(getAgentState(conversation.id).contract,null);
    assert.equal(taskContext(context.runId).contractVersion,0);
  }
  const paths=['src/money.mjs','app/[slug]/page.tsx'];
  await executeTool('set_task_contract',{...contract(),finalReviews:[review('reviewer',paths)]},context);
  markTaskAction(context.runId);
  const before=taskContext(context.runId).contractVersion,saved=getAgentState(conversation.id).contract;
  await assert.rejects(executeTool('set_task_contract',{operation:'extend_verification',requirements:[],
    finalReviews:[review('reviewer',['src/*.mjs'])]},context),/exact files, not globs/);
  assert.deepEqual(getAgentState(conversation.id).contract,saved);
  assert.equal(taskContext(context.runId).contractVersion,before);
  assert.deepEqual(saved.finalReviews,[review('reviewer',paths)],'No glob expansion, weakening or existence requirement for planned files');
});

test('final reviewer declarations retain source-account grants and reject a reviewer without access',async()=>{
  const {context,conversation}=setup();
  const account={id:'google_fixture',subject:'fixture',email:'fixture@example.test',grantedScopes:GOOGLE_SERVICE_SCOPES.gmail,
    enabledServices:['gmail'],grants:[{botId:'spark',services:['gmail']}],calendarIds:[],status:'connected',connectedAt:Date.now(),updatedAt:Date.now()};
  const settings=JSON.stringify({clientId:'fixture.apps.googleusercontent.com',accounts:[account]});
  setSetting('google_workspace.v1',settings);
  await withGoogleRun(conversation.id,'spark',async()=>{
    recordGoogleSource(conversation.id,account.id,'gmail');
    await assert.rejects(executeTool('set_task_contract',{...contract(),finalReviews:[review()]},context),/access|grant|Google/i);
  });
  assert.equal(db().prepare("SELECT value FROM settings WHERE key='google_workspace.v1'").get().value,settings);
  assert.equal(getAgentState(conversation.id).contract,null);
});

test('workers and stopped owners cannot introduce or remove final review obligations',async()=>{
  const {temp,context,conversation}=setup();
  const saved={...contract(),finalReviews:[review()]};await executeTool('set_task_contract',saved,context);markTaskAction(context.runId);
  const child=beginRun(createConversation('Child').id,temp.path,'test','fixture',undefined,{parentRunId:context.runId});
  cleanups.push(()=>{if(getRun(child.run.id)?.status==='running'){stopRun(child.run.id);finishRun(child.run.id,'stopped');}child.dispose();});
  assert.throws(()=>recordTaskContract(child.run.id,{...saved,proposedBy:'agent',runId:child.run.id,finalReviews:[review('researcher')]}),/Only its active owner|frozen/);
  await assert.rejects(asWorker(()=>executeTool('set_task_contract',saved,{...context,runId:child.run.id,conversationId:child.run.conversation_id})),/Delegated workers/);
  stopRun(context.runId);
  await assert.rejects(executeTool('set_task_contract',{...saved,finalReviews:[review(),review('researcher')]},context),/stopped|no longer|cancel/i);
  assert.deepEqual(getAgentState(conversation.id).contract.finalReviews,[review()]);
});

test('pure strengthening cannot turn rename, reordering or equivalent path spelling into relaxed final review',()=>{
  const saved={...contract(),proposedBy:'agent',runId:'fixture',finalReviews:[review('reviewer',['docs/report.txt'])]};
  assert.throws(()=>assertContractStrengthening(saved,{...saved,finalReviews:[review('researcher',['docs/report.txt'])]}),/frozen/);
  assert.throws(()=>assertContractStrengthening(saved,{...saved,finalReviews:[review('reviewer',['docs\\report.txt'])]}),/No verification strengthening/);
  assert.equal(contractCoverage({...saved,finalReviews:null}).complete,false);
  assert.ok(contractCoverage({...saved,finalReviews:[review('reviewer',['../report.txt'])]}).errors.some(error=>error.includes('workspace-relative')));
});
