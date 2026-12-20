import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { writeFileSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { addMessage, closeDb, createConversation, db, deleteConversation, finishRun, getRun, getConversation, getAgentState, listMessages, listRuns, recoverInterruptedRuns } from '../lib/storage/db.ts';
import { beginRun, stopRun } from '../lib/agent/runs.ts';
import { executeRun } from '../lib/agent/execution.ts';
import { taskContext, reserveTaskRound, recordTaskContract, recordTaskHandoff, markTaskAction, recordTaskUsage, taskEvents } from '../lib/team/taskCoordinator.ts';
import { defineContract } from '../lib/harness/contract.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { approveCodingAction, approveBotHandoff, decideApproval, pendingApprovals } from '../lib/tools/toolApprovals.ts';
import { harnessSettings, saveHarnessSettings } from '../lib/storage/harnessSettings.ts';
import { acquireWorkspaceWriter, runToolOperation, operationsForRun, releaseReviewedOperations } from '../lib/tools/toolOperations.ts';
import { getBot, saveBot } from '../lib/team/bots.ts';
import { botIdentity } from '../lib/team/botTypes.ts';
import { createHandoffCallback } from '../lib/agent/runLoopHandoff.ts';
import { POST as postChat } from '../app/api/chat/route.ts';
import { DELETE as deleteChat } from '../app/api/conversations/[id]/route.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

const original = { ...process.env }, cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();for(const key of Object.keys(process.env))if(!(key in original))delete process.env[key];Object.assign(process.env,original);
});
function setup({ disk=false, rounds=4 }={}) {
  const temp=tempWorkspace();cleanups.push(()=>{closeDb();temp.cleanup();});useProvider('http://127.0.0.1:1/v1');
  Object.assign(process.env,{AGENT_WORKSPACE:temp.path,SPARK_AGENT_HOME:join(temp.path,'agent'),SPARK_CHAT_CONFIG_FILE:join(temp.path,'config.env'),SPARK_MCP_SERVERS:'',SPARK_TASK_MAX_ROUNDS:String(rounds)});
  if(disk)process.env.SPARK_CHAT_DB=join(temp.path,'tasks.db');
  return temp.path;
}
function start(conversation,workspace,options={}) {
  const entry=beginRun(conversation.id,workspace,'test','fixture',30,options);
  cleanups.push(()=>{if(getRun(entry.run.id)?.status==='running'){stopRun(entry.run.id);finishRun(entry.run.id,'stopped');}entry.dispose();});return entry;
}
function finish(entry,status='budget_exhausted'){finishRun(entry.run.id,status,'Original outcome');entry.dispose();}
const input={objective:'Deliver the original file',requirements:[{requirement:'Verified original text',kind:'artifact',checks:[{kind:'file_contains',target:'page.txt',expected:'original',description:'Original text'}]}]};
const contract=runId=>defineContract(input,null,{runId,policy:{allowCommands:true},frozen:false}).contract;

test('Continue retains root, immutable prior outcome and criteria; a new user task gets a separate budget',async()=>{
  const root=setup(),conversation=createConversation('One actual goal'),first=start(conversation,root);
  addMessage(conversation.id,'user','Deliver the original file',{runId:first.run.id});
  const before=listMessages(conversation.id),saved=contract(first.run.id);
  recordTaskContract(first.run.id,saved);markTaskAction(first.run.id);reserveTaskRound(first.run.id);reserveTaskRound(first.run.id);
  const originalTask=taskContext(first.run.id);finish(first);
  const second=start(conversation,root,{resume:true}),continued=taskContext(second.run.id);
  assert.equal(continued.taskId,originalTask.taskId);assert.equal(continued.attempt,2);assert.equal(continued.previousRunId,first.run.id);assert.equal(continued.roundsRemaining,2);
  // Requirements stay fixed across Continue; the same requirements without checks remove nothing.
  const context={conversationId:conversation.id,runId:second.run.id,workspace:root};
  await assert.rejects(executeTool('set_task_contract',{...input,requirements:[{requirement:'A smaller goal',kind:'artifact'}]},context),/requirements are fixed/);
  assert.equal((await executeTool('set_task_contract',{...input,requirements:[{...input.requirements[0],checks:[]}]},context)).result.saved,false);
  assert.deepEqual(getAgentState(conversation.id).contract,saved);
  assert.throws(()=>db().prepare("UPDATE task_contracts SET payload='{}' WHERE task_id=?").run(originalTask.taskId),/immutable/);
  finishRun(first.run.id,'completed','Late callback must not rewrite failure');assert.equal(getRun(first.run.id).status,'budget_exhausted');
  reserveTaskRound(second.run.id);reserveTaskRound(second.run.id);assert.throws(()=>reserveTaskRound(second.run.id),/shared limit of 4/);finish(second);
  const third=start(conversation,root,{resume:false});assert.notEqual(taskContext(third.run.id).taskId,originalTask.taskId);assert.equal(taskContext(third.run.id).roundsRemaining,4);
  assert.deepEqual(listMessages(conversation.id),before);
  const events=taskEvents(first.run.id);assert.deepEqual(events.map(e=>e.sequence),Array.from({length:events.length},(_,i)=>i+1));
});

test('parallel children share root reservations; rolled-back nested dispatch leaves no child task or consumed budget',()=>{
  const root=setup({rounds:3}),parent=start(createConversation('Parent'),root),parentTask=taskContext(parent.run.id);
  const child=start(createConversation('Reader'),root,{parentRunId:parent.run.id});
  assert.equal(taskContext(child.run.id).taskId,parentTask.taskId);
  reserveTaskRound(parent.run.id);reserveTaskRound(child.run.id);reserveTaskRound(child.run.id);
  assert.throws(()=>reserveTaskRound(parent.run.id),/shared limit/);assert.equal(taskContext(parent.run.id).roundsUsed,3);
  const count=db().prepare('SELECT count(*) n FROM task_attempts').get().n;
  db().exec('BEGIN IMMEDIATE');const rolled=beginRun(createConversation('Rolled back').id,root,'test','fixture',30,{parentRunId:parent.run.id});db().exec('ROLLBACK');rolled.dispose();
  assert.equal(getRun(rolled.run.id),null);assert.equal(db().prepare('SELECT count(*) n FROM task_attempts').get().n,count);
  finish(child,'completed');assert.equal(taskContext(parent.run.id).state,'running');
});

test('explicit resume supplied at execution binds before inference and reports cumulative exhaustion without a provider call',async()=>{
  const root=setup({rounds:1}),conversation=createConversation('Continue budget'),first=start(conversation,root);
  addMessage(conversation.id,'user','Original goal',{runId:first.run.id});reserveTaskRound(first.run.id);finish(first);
  const provider=await fakeProvider((body,response)=>reply(response,{content:'Must never be called'}));cleanups.push(()=>provider.close());process.env.LLM_TEST_URL=provider.url;
  const second=start(conversation,root);addMessage(conversation.id,'user','Continue the same goal',{runId:second.run.id});
  const result=await executeRun(second,()=>{},{resume:true});
  assert.equal(result.run.status,'budget_exhausted');assert.equal(provider.requests.length,0);assert.equal(taskContext(second.run.id).taskId,taskContext(first.run.id).taskId);
  assert.equal(taskContext(second.run.id).attempt,2);assert.equal(getRun(first.run.id).error,'Original outcome');
});

test('usage retains unknown values separately from reported zero and survives closing the database',()=>{
  const root=setup({disk:true}),entry=start(createConversation('Usage'),root);
  recordTaskUsage(entry.run.id,{purpose:'chat',endpoint:'test',model:'fixture',error:'AbortError'});
  recordTaskUsage(entry.run.id,{purpose:'chat',endpoint:'test',model:'fixture',promptTokens:10,completionTokens:0,reported:true});
  finish(entry);closeDb();
  const values=db().prepare('SELECT prompt_tokens,completion_tokens,quality FROM task_usage ORDER BY rowid').all();
  assert.deepEqual(values.map(v=>({...v})),[{prompt_tokens:null,completion_tokens:null,quality:'unknown'},{prompt_tokens:10,completion_tokens:0,quality:'reported'}]);
});

test('reading a legacy receipt context does not create a task or mutate its history',()=>{
  const root=setup(),entry=start(createConversation('Legacy history'),root);
  addMessage(entry.run.conversation_id,'user','Legacy request',{runId:entry.run.id});finish(entry);
  db().prepare('DELETE FROM agent_tasks WHERE id=?').run(taskContext(entry.run.id).taskId);
  const before=listMessages(entry.run.conversation_id);
  assert.equal(taskContext(entry.run.id),null);assert.deepEqual(taskEvents(entry.run.id),[]);
  assert.equal(db().prepare('SELECT count(*) n FROM agent_tasks').get().n,0);assert.deepEqual(listMessages(entry.run.conversation_id),before);
});

test('lazy writer recovery releases only terminal owners with definitive operations',async()=>{
  const root=setup(),first=start(createConversation('Abandoned definitive writer'),root);
  await runToolOperation('write_file',{path:'safe.txt',content:'fixture'},first.run.id,root,async()=>({result:{ok:true}}));
  finish(first,'completed');
  const second=start(createConversation('Recovered writer'),root);
  assert.doesNotThrow(()=>acquireWorkspaceWriter(second.run.id,root));
  await assert.rejects(runToolOperation('run_command',{command:'fixture-only'},second.run.id,root,async()=>{throw new Error('Unknown remote result');}),/Unknown/);
  finish(second,'failed');
  const third=start(createConversation('Must wait for resolution'),root);
  assert.throws(()=>acquireWorkspaceWriter(third.run.id,root),/reserved/);
  assert.equal(db().prepare('SELECT run_id FROM workspace_write_owners').get().run_id,second.run.id);
});

test('durable one-time approval is invalidated when the reviewed file changes and cannot execute after restart',async()=>{
  const root=setup({disk:true}),entry=start(createConversation('Approval scope'),root),id=entry.run.conversation_id;
  saveHarnessSettings({...harnessSettings(),approvalMode:'ask'});writeFileSync(join(root,'page.txt'),'original');
  const action=approveCodingAction('edit_file',{path:'page.txt',old_text:'original',new_text:'replacement'},{conversationId:id,runId:entry.run.id,workspace:root,signal:entry.controller.signal},root);
  const rejected=assert.rejects(action,/Stopped/),request=pendingApprovals(id)[0];assert.ok(request);
  assert.equal(db().prepare('SELECT state FROM task_approvals WHERE id=?').get(request.id).state,'pending');
  writeFileSync(join(root,'page.txt'),'external user change');
  assert.throws(()=>decideApproval(request.id,entry.run.id,true),/file changed/);await rejected;
  assert.equal(readFileSync(join(root,'page.txt'),'utf8'),'external user change');
  finish(entry,'stopped');closeDb();
  assert.equal(db().prepare('SELECT state FROM task_approvals WHERE id=?').get(request.id).state,'expired');
  assert.throws(()=>decideApproval(request.id,entry.run.id,true),/expired/);
});

test('changing the destination connection invalidates a pending handoff even if its profile ID is unchanged',async()=>{
  const root=setup(),entry=start(createConversation('Reviewed destination'),root);
  Object.assign(process.env,{LLM_ENDPOINTS:'test,peer',LLM_PEER_URL:'http://127.0.0.1:1/v1',LLM_PEER_TYPE:'openai'});
  saveBot({...getBot('coder'),endpoint:'peer',model:'recipient-model'});
  const action=approveBotHandoff({from:botIdentity(getBot()),to:botIdentity(getBot('coder')),reason:'Continue the coding task'},
    {conversationId:entry.run.conversation_id,runId:entry.run.id,workspace:root,signal:entry.controller.signal,bot:getBot(),endpoint:'test',model:'fixture'},root);
  const rejected=assert.rejects(action,/Stopped/),request=pendingApprovals(entry.run.conversation_id)[0];assert.ok(request);
  process.env.LLM_PEER_URL='http://127.0.0.1:2/v1';
  assert.throws(()=>decideApproval(request.id,entry.run.id,true),/model.*changed/);await rejected;
  assert.equal(db().prepare('SELECT state FROM task_approvals WHERE id=?').get(request.id).state,'expired');
  assert.equal(taskContext(entry.run.id).ownerBotId,'spark');
});

test('a bot created and added to the team during the run is an allowed handoff target, and one removed is refused',async()=>{
  const root=setup(),entry=start(createConversation('Team changed in the run'),root),stale=getBot(),roster=[stale];
  const provider=await fakeProvider((_body,response)=>reply(response,{content:'ok'}));cleanups.push(()=>provider.close());
  Object.assign(process.env,{LLM_ENDPOINTS:'test',LLM_TEST_URL:provider.url});
  const james=saveBot({name:'James',avatar:'J',color:'#8B1E3F',description:'Series',instructions:'Recommend series.',handoffs:false,endpoint:'',model:'',teammates:['spark']},{author:'agent'}),jid=james.id;
  const added=saveBot({...getBot(),teammates:[...getBot().teammates,jid]},{author:'agent'});
  const ctx={conversationId:entry.run.conversation_id,runId:entry.run.id,root,signal:entry.controller.signal,roster,emit(){},settings:{maxTokens:1024}};
  const speaker={bot:stale,handoffs:0,endpoint:{id:'test'},model:'fixture'};
  const callback=createHandoffCallback({ctx,cfg:{},speaker,guard:{},budget:{},ledger:{},identity(){}},{messages:[],toolCallCount:1,storedId:'m'});
  assert.ok(james&&added);assert.ok(!stale.teammates.includes(jid));
  const rejected=callback(jid,'Series bot').catch(error=>error);
  const ask=await Promise.race([rejected,new Promise(resolve=>setTimeout(()=>resolve(pendingApprovals(ctx.conversationId)[0]),200))]);
  assert.ok(ask&&!(ask instanceof Error),String(ask));assert.equal(ask.tool,'handoff_to_bot');
  saveBot({...getBot(),teammates:getBot().teammates.filter(id=>id!==jid)},{author:'agent'});
  await assert.rejects(callback(jid,'Again'),/not an allowed teammate/);
  stopRun(entry.run.id);await rejected;
});

test('Continue keeps its task budget and new requests stay in the approved recipient chat',async()=>{
  const root=setup({rounds:8}),conversation=createConversation('Persistent owner'),first=start(conversation,root);
  const provider=await fakeProvider((_body,response)=>reply(response,{content:'A complete prose answer.'}));cleanups.push(()=>provider.close());
  Object.assign(process.env,{LLM_ENDPOINTS:'test,peer',LLM_TEST_URL:provider.url,LLM_PEER_URL:provider.url,LLM_PEER_TYPE:'openai'});
  saveBot({...getBot('coder'),endpoint:'peer',model:'recipient-model'});
  addMessage(conversation.id,'user','Original task',{runId:first.run.id});reserveTaskRound(first.run.id);
  const approval=approveBotHandoff({from:botIdentity(getBot()),to:botIdentity(getBot('coder')),reason:'Transfer responsibility'},
    {conversationId:conversation.id,runId:first.run.id,workspace:root,signal:first.controller.signal,bot:getBot(),endpoint:'test',model:'fixture'},root);
  decideApproval(pendingApprovals(conversation.id)[0].id,first.run.id,true);assert.equal(await approval,true);
  recordTaskHandoff(first.run.id,{fromBotId:'spark',toBotId:'coder',endpoint:'peer',model:'recipient-model'});
  const taskId=taskContext(first.run.id).taskId;finish(first,'needs_review');
  for(let i=0;i<2;i++){
    const response=await postChat(new Request('http://localhost/api/chat',{method:'POST',body:JSON.stringify({conversationId:conversation.id,resume:true,endpoint:'test',model:'source-model',message:{content:'Continue the original task'}})}));
    assert.equal(response.status,200);await response.text();
    const latest=listRuns(conversation.id).at(-1);assert.equal(latest.status,'completed');assert.equal(latest.endpoint,'peer');assert.equal(latest.model,'recipient-model');
    assert.equal(JSON.parse(latest.bot_snapshot).id,'coder');assert.equal(taskContext(latest.id).taskId,taskId);assert.equal(taskContext(latest.id).attempt,i+2);
  }
  assert.equal(taskContext(first.run.id).roundsUsed,3);assert.equal(provider.requests.length,2);
  const response=await postChat(new Request('http://localhost/api/chat',{method:'POST',body:JSON.stringify({conversationId:conversation.id,resume:false,endpoint:'test',model:'source-model',message:{content:'A new unrelated request'}})}));
  assert.equal(response.status,200);await response.text();
  const latest=listRuns(conversation.id).at(-1);assert.equal(JSON.parse(latest.bot_snapshot).id,'coder');assert.equal(latest.model,'recipient-model');assert.notEqual(taskContext(latest.id).taskId,taskId);
});

test('conversation deletion preserves uncertain operation evidence and the owned workspace',async()=>{
  const root=setup(),entry=start(createConversation('Uncertain work'),root);
  await assert.rejects(runToolOperation('run_command',{command:'fixture'},entry.run.id,root,async()=>{throw new Error('Uncertain outcome');}),/Uncertain/);finish(entry,'failed');
  const response=await deleteChat(new Request('http://localhost',{method:'DELETE'}),{params:Promise.resolve({id:entry.run.conversation_id})});
  assert.equal(response.status,409);assert.throws(()=>deleteConversation(entry.run.conversation_id),/unknown outcome/);
  assert.ok(getConversation(entry.run.conversation_id));assert.ok(taskContext(entry.run.id));assert.equal(operationsForRun(entry.run.id)[0].state,'outcome_unknown');
  assert.equal(db().prepare('SELECT run_id FROM workspace_write_owners').get().run_id,entry.run.id);
});

test('the user can release a workspace an unconfirmed action reserved, and the record says who released it',async()=>{
  const root=setup(),entry=start(createConversation('Uncertain work'),root);
  await assert.rejects(runToolOperation('run_command',{command:'fixture'},entry.run.id,root,async()=>{throw new Error('Uncertain outcome');}),/Uncertain/);finish(entry,'failed');
  // Old journals had no local executor identity/settlement contract. Preserve
  // that explicit migration acknowledgement, not a bypass for new local work.
  db().prepare('UPDATE tool_operations SET lifecycle_version=0 WHERE run_id=?').run(entry.run.id);
  // Nothing else clears this: settleOperation only hears from a background command that finished.
  const blocked=start(createConversation('Blocked by it'),root);
  assert.throws(()=>acquireWorkspaceWriter(blocked.run.id,root),/reserved/);
  assert.equal(releaseReviewedOperations(entry.run.id),1);
  assert.equal(operationsForRun(entry.run.id)[0].state,'reviewed');
  assert.match(operationsForRun(entry.run.id)[0].detail,/Released by the user/);
  assert.doesNotThrow(()=>acquireWorkspaceWriter(blocked.run.id,root),'the workspace is writable again');
  assert.equal(releaseReviewedOperations(entry.run.id),0,'releasing twice changes nothing');
  finish(blocked,'completed');
  // And the evidence it was guarding can now be deleted, which it could not before.
  assert.doesNotThrow(()=>deleteConversation(entry.run.conversation_id));
});

test('deleting a definitive conversation family cascades task data and removes only definitive operation metadata',async()=>{
  const root=setup(),parent=start(createConversation('Parent to delete'),root),child=start(createConversation('Child to delete'),root,{parentRunId:parent.run.id});
  db().prepare('INSERT INTO delegated_runs VALUES (?,?,?)').run(child.run.id,parent.run.id,'Read-only consultation');
  recordTaskContract(parent.run.id,contract(parent.run.id));recordTaskUsage(child.run.id,{purpose:'chat',endpoint:'test',model:'fixture'});
  await runToolOperation('write_file',{path:'done.txt',content:'done'},parent.run.id,root,async()=>{writeFileSync(join(root,'done.txt'),'done');return {result:{ok:true}};});
  finish(child,'completed');finish(parent,'completed');
  const response=await deleteChat(new Request('http://localhost',{method:'DELETE'}),{params:Promise.resolve({id:parent.run.conversation_id})});
  assert.equal(response.status,200);assert.equal(getRun(parent.run.id),null);assert.equal(getRun(child.run.id),null);
  for(const table of ['agent_tasks','task_attempts','task_contracts','task_events','task_usage','task_approvals','workspace_write_owners','tool_operations']) assert.equal(db().prepare(`SELECT count(*) n FROM ${table}`).get().n,0,table);
  assert.deepEqual(db().prepare('PRAGMA foreign_key_check').all(),[]);assert.equal(readFileSync(join(root,'done.txt'),'utf8'),'done');
});

test('real second process preserves a live owner then recovers its dead attempt and expires pending approval without replay',async()=>{
  const root=setup({disk:true}),filename=resolve('tests/fixtures/task-process-owner.mjs');
  const child=spawn(process.execPath,['--experimental-strip-types','--import','./tests/register.mjs',filename],{cwd:resolve('.'),env:{...process.env},windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
  let stderr='';child.stderr.on('data',chunk=>{stderr+=chunk.toString();});
  cleanups.push(async()=>{if(child.exitCode===null){child.kill();await once(child,'exit');}});
  const data=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Child startup timed out')),10000);child.once('message',value=>{clearTimeout(timer);resolve(value);});child.once('error',reject);child.once('exit',code=>{clearTimeout(timer);if(code)reject(new Error(`Child failed ${code}: ${stderr}`));});});
  assert.equal(getRun(data.runId).status,'running');recoverInterruptedRuns();assert.equal(getRun(data.runId).status,'running');
  child.send({action:'exit'});await once(child,'exit');recoverInterruptedRuns();
  assert.equal(getRun(data.runId).status,'interrupted');assert.equal(db().prepare('SELECT state FROM task_attempts WHERE run_id=?').get(data.runId).state,'interrupted');
  assert.equal(db().prepare('SELECT state FROM task_approvals WHERE id=?').get(data.approvalId).state,'expired');
  assert.equal(pendingApprovals(data.conversationId).length,0);
  const before=db().prepare('SELECT count(*) n FROM runs').get().n;recoverInterruptedRuns();assert.equal(db().prepare('SELECT count(*) n FROM runs').get().n,before);
});
