import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { addMessage, closeDb, createConversation, db, getAgentState, insertRun, listMessages, saveContract } from '../lib/storage/db.ts';
import { bindRunToTask } from '../lib/team/taskCoordinator.ts';
import { codingStore } from '../lib/team/codingOrchestrationState.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { requiredRunEvidence, runEvidenceIndex } from '../lib/prompt/runEvidenceContext.ts';
import { contractInput, tempWorkspace, useProvider } from './helpers.mjs';
import { contractForModel, readContract } from '../lib/harness/contract.ts';

const initial = { ...process.env }, cleanups = [];
afterEach(() => { closeDb(); for (const cleanup of cleanups.splice(0)) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup(onDisk=false) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider('http://127.0.0.1:1/v1',onDisk?{SPARK_CHAT_DB:`${temp.path}/recall.sqlite`}:{});
  const conversation = createConversation('Recall after compaction');
  insertRun({ id:'root', conversation_id:conversation.id, status:'running', workspace:temp.path, endpoint:'test', model:'test', started:Date.now() });
  const binding=bindRunToTask('root');
  const context = { conversationId:conversation.id, runId:'root', workspace:temp.path };
  const call = (name,args,result,state='done') => {
    const id=`call-${listMessages(conversation.id).length}`;
    const assistant=addMessage(conversation.id,'assistant','',{runId:'root',toolCalls:JSON.stringify([{id,type:'function',function:{name,arguments:JSON.stringify(args)}}])});
    const tool=addMessage(conversation.id,'tool',JSON.stringify(result),{runId:'root',name,toolCallId:id,state});
    return {assistant,tool};
  };
  return { temp,conversation,context,call,taskId:binding.taskId };
}
const largeContract = () => ({ objective:'Repair every original feature',scope:['index.html'],constraints:[],decisions:[],risks:[],
  acceptance:Array.from({length:18},(_,i)=>`Original requirement ${i}: `+'preserve exact behavior and existing state; '.repeat(6)),
  checks:Array.from({length:18},(_,i)=>({kind:'file_contains',target:'index.html',description:`Required output ${i}`,expected:`feature-${i} `+'original output '.repeat(20)})),
  coverageVersion:1,coverage:Array.from({length:18},(_,i)=>({acceptanceIndex:i,kind:'artifact',checkIndexes:[i]})) });
async function recallAll(query,context) {
  let text='';for(let page=1,pages=1;page<=pages;page++) {
    const value=await executeTool('history_recall',{query,page},context);pages=value.result.pages;text+=value.result.text;
  }return text;
}

test('large saved contract has a compact acknowledgement, bounded run index and lossless separate contract view',async()=>{
  const {conversation,context,call}=setup(),contract=largeContract();
  assert.ok(JSON.stringify(contract).length>10000);
  const saved=await executeTool('set_task_contract',contractInput(contract),context);call('set_task_contract',contract,saved.result);
  const stored=getAgentState(conversation.id).contract;
  assert.equal(saved.result.saved,true);assert.equal(saved.result.version,1);
  assert.equal(saved.result.contract,contractForModel(stored),'The result shows the ids revise_checks refers to, without exact check specs');
  assert.doesNotMatch(saved.result.contract,/original output original output/);
  const source=call('read_file',{path:'index.html'},{path:'index.html',sha256:'a'.repeat(64),content:'SOURCE_BODY_NOT_AN_INDEX '.repeat(700)});
  for(let n=0;n<70;n++)call('history_recall',{query:'run:root'},{page:1,pages:99,text:'RECURSIVE_RECALL_PAYLOAD '.repeat(500)});
  const before=listMessages(conversation.id);
  const result=await executeTool('history_recall',{query:'run:root'},context);
  assert.equal(result.result.pages,1);assert.equal(result.result.indexed,2);assert.ok(result.result.text.length<=4000);
  assert.match(result.result.text,/"workers":\{"total":0,"active":0/);
  assert.match(result.result.text,/"requirements":18/);assert.match(result.result.text,/contract:root/);
  assert.ok(result.result.text.includes(source.tool.id));assert.ok(result.result.text.includes(source.assistant.id));
  assert.doesNotMatch(result.result.text,/SOURCE_BODY_NOT_AN_INDEX|RECURSIVE_RECALL_PAYLOAD|Original requirement 17/);
  assert.deepEqual(listMessages(conversation.id),before,'Index only projects existing records');
  call('history_recall',{query:'run:root'},result.result);
  const repeated=await executeTool('history_recall',{query:'run:root'},context);
  assert.deepEqual(repeated.result,result.result,'A recall cannot manufacture new evidence by indexing itself');
  const exact=await recallAll('contract:root',context);
  const parsed=JSON.parse(exact.slice(exact.indexOf('\n')+1).trim());
  assert.deepEqual(parsed.contract,stored,'The contract view is lossless, exact check specs included');
  assert.match(requiredRunEvidence(conversation.id,'root',true),/work summary and message index/);
  assert.match(requiredRunEvidence(conversation.id,'root',true),/contract:root/);
});

test('worker index comes from actual child runs, keeps failed-check provenance and never treats worker completion as acceptance',async()=>{
  const {conversation,context,call,temp,taskId}=setup();
  codingStore().prepare('INSERT INTO coding_tasks VALUES (?,?,?)').run(taskId,conversation.id,'{}');
  call('dispatch_coding_worker',{}, {runId:'invented',status:'completed',answer:'All done'});
  assert.equal(runEvidenceIndex(conversation.id,'root').summary.workers.total,0,'A tool body alone cannot invent a child run');
  for(const [id,status,consultation] of [['mia','running',false],['einstein','completed',true]]) {
    const child=createConversation(id);
    insertRun({id,conversation_id:child.id,status,workspace:temp.path,endpoint:'test',model:'test',started:Date.now(),botSnapshot:JSON.stringify({id,name:id})});
    bindRunToTask(id,{parentRunId:'root'});
    if(consultation)db().prepare('INSERT INTO delegated_runs VALUES (?,?,?)').run(id,'root','Review actual behavior');
    else db().prepare('INSERT INTO coding_workers VALUES (?,?,?,?)').run(id,taskId,'root',1);
  }
  const failed=call('verify_task',{}, {passed:false,results:[{passed:false,check:{description:'Checkout opens',target:'index.html',selector:'#reviewDialog'},detail:'Dialog never opened'}]},'error');
  const summary=runEvidenceIndex(conversation.id,'root').summary;
  assert.equal(summary.workers.total,2);assert.equal(summary.workers.active,1);
  assert.equal(summary.workers.implementation,1);assert.equal(summary.workers.consultation,1);
  assert.deepEqual(Object.fromEntries(summary.workers.latest.map(worker=>[worker.runId,[worker.recordedStatus,worker.role]])),{mia:['running','implementation'],einstein:['completed','consultation']});
  assert.equal(summary.latestVerification.recordedPassed,false);assert.equal(summary.latestVerification.messageId,failed.tool.id);
  const indexed=await executeTool('history_recall',{query:'run:root'},context);
  assert.match(indexed.result.text,/not proof of current acceptance/);assert.match(indexed.result.text,/Dialog never opened/);
  db().prepare("DELETE FROM task_attempts WHERE run_id IN ('mia','einstein')").run();
  assert.deepEqual(runEvidenceIndex(conversation.id,'root').summary.workers,summary.workers,'Legacy explicit child relationships survive missing task-attempt metadata');
});

test('recall output stays available by exact ID without recursive matches and run/contract views enforce chat boundaries',async()=>{
  const {conversation,context,call}=setup();
  const original=call('history_recall',{query:'anything'},{text:'EXACT_OLD_RECALL_RESULT'});
  call('history_recall',{query:original.tool.id},{text:`Quoted ${original.tool.id}: wrong recursive copy`});
  const exact=await executeTool('history_recall',{query:original.tool.id},context);
  assert.equal(exact.result.matches,1);assert.match(exact.result.text,/EXACT_OLD_RECALL_RESULT/);assert.doesNotMatch(exact.result.text,/wrong recursive copy/);
  const stranger=createConversation('Other chat');
  for(const query of ['run:root','contract:root'])await assert.rejects(executeTool('history_recall',{query},{...context,conversationId:stranger.id}),/does not belong/);
  const crossId=await executeTool('history_recall',{query:original.tool.id},{...context,conversationId:stranger.id});
  assert.equal(crossId.result.matches,0);assert.doesNotMatch(crossId.result.text,/EXACT_OLD_RECALL_RESULT/);
  assert.equal(runEvidenceIndex(conversation.id,'missing'),null);
});

test('paging a text search does not recursively add its own previous results',async()=>{
  const {context,call}=setup();
  for(let i=0;i<24;i++)call('read_file',{path:`item-${i}.txt`},{path:`item-${i}.txt`,content:`service evidence ${i} `+'detail '.repeat(90)});
  const initial=await executeTool('history_recall',{query:'service evidence',page:1},context);
  assert.ok(initial.result.pages>1);
  for(let page=1;page<=initial.result.pages;page++) {
    const next=await executeTool('history_recall',{query:'service evidence',page},context);
    assert.equal(next.result.pages,initial.result.pages,'New recall results do not extend the original search.');
    assert.equal(next.result.matches,initial.result.matches);
    call('history_recall',{query:'service evidence',page},next.result);
  }
  const after=await executeTool('history_recall',{query:'service evidence',page:1},context);
  assert.deepEqual(after.result,initial.result,'The same original page remains available after paging.');
});

test('unfiltered history paging does not grow from empty recall-only tool calls',async()=>{
  const {context,call}=setup();
  for(let i=0;i<20;i++)call('read_file',{path:`item-${i}.txt`},{path:`item-${i}.txt`,content:'original content '.repeat(40)});
  const initial=await executeTool('history_recall',{},context);
  assert.ok(initial.result.pages>1);
  for(let page=1;page<=initial.result.pages;page++) {
    const result=await executeTool('history_recall',{page},context);
    assert.equal(result.result.pages,initial.result.pages);assert.equal(result.result.matches,initial.result.matches);
    call('history_recall',{page},result.result);
  }
  const after=await executeTool('history_recall',{},context);
  assert.deepEqual(after.result,initial.result);
});

test('coding membership takes precedence over its general delegated relationship in the durable run index',async()=>{
  const {conversation,context,temp,taskId}=setup(true);
  codingStore().prepare('INSERT INTO coding_tasks VALUES (?,?,?)').run(taskId,conversation.id,'{}');
  // Production coding dispatch writes both relationships. Replay the actual
  // four-implementation/one-consultation shape from the v19 repair task.
  const children=[['mia-1','needs_review'],['mia-2','needs_review'],['mia-3','needs_review'],['einstein','needs_review'],['mia-4','completed']];
  for(const [index,[id,status]] of children.entries()) {
    const child=createConversation(id),implementation=id!=='einstein';
    insertRun({id,conversation_id:child.id,status,workspace:temp.path,endpoint:'test',model:'test',started:1000+index});
    db().prepare('UPDATE runs SET bot_snapshot=? WHERE id=?').run(JSON.stringify({id:implementation?'mia':'reviewer',name:implementation?'Mia':'Einstein'}),id);
    bindRunToTask(id,{parentRunId:'root'});
    db().prepare('INSERT INTO delegated_runs VALUES (?,?,?)').run(id,'root','Identical untrusted title');
    if(implementation)db().prepare('INSERT INTO coding_workers VALUES (?,?,?,?)').run(id,taskId,'root',index===4?4:index+1);
  }
  const snapshot=()=>['delegated_runs','coding_workers','task_attempts'].map(table=>db().prepare(`SELECT * FROM ${table} ORDER BY run_id`).all());
  const before=snapshot(),workers=runEvidenceIndex(conversation.id,'root').summary.workers;
  assert.deepEqual(workers,{total:5,active:0,implementation:4,consultation:1,other:0,latest:[
    {runId:'mia-3',recordedStatus:'needs_review',role:'implementation',botId:'mia'},
    {runId:'einstein',recordedStatus:'needs_review',role:'consultation',botId:'reviewer'},
    {runId:'mia-4',recordedStatus:'completed',role:'implementation',botId:'mia'},
  ]});
  const indexed=await executeTool('history_recall',{query:'run:root'},context);
  assert.match(indexed.result.text,/"implementation":4,"consultation":1,"other":0/);
  assert.deepEqual(snapshot(),before,'Classification only reads existing relationships');
  closeDb();
  assert.deepEqual(runEvidenceIndex(conversation.id,'root').summary.workers,workers,'Reopening preserves the exact recorded roles and statuses');
  const unknown=createConversation('Mia'),other=createConversation('Other parent');
  for(const [id,conversationId,parent] of [['unknown',unknown.id,'root'],['foreign',other.id,undefined]]) {
    insertRun({id,conversation_id:conversationId,status:'completed',workspace:temp.path,endpoint:'test',model:'test',started:2000});
    db().prepare('UPDATE runs SET bot_snapshot=? WHERE id=?').run(JSON.stringify({id:'mia',name:'Mia'}),id);
    bindRunToTask(id,parent?{parentRunId:parent}:undefined);
  }
  assert.equal(runEvidenceIndex(conversation.id,'root').summary.workers.other,1,'A task relationship alone has an unknown worker role, even with Mia identity');
  assert.equal(runEvidenceIndex(conversation.id,'root').summary.workers.total,6,'Another parent does not enter the index');
  assert.equal(runEvidenceIndex(other.id,'root'),null,'The run index remains scoped to its original conversation');
});


test('late unlinked requirements survive brief compaction checkpoints and incremental owner registration', async()=>{
  const {conversation,context,call}=setup(true);
  const contract=largeContract();
  contract.acceptance.push('Receipt Close and Escape both close the actual dialog.','Both dialogs stay unobscured at desktop and 360px widths.');
  contract.coverage.push({acceptanceIndex:18,kind:'artifact',checkIndexes:[]},{acceptanceIndex:19,kind:'artifact',checkIndexes:[]});
  const saved=await executeTool('set_task_contract',contractInput(contract),context);call('set_task_contract',contract,saved.result);
  const before=listMessages(conversation.id);
  const needs='needs a check; add one with revise_checks';
  const registration=runEvidenceIndex(conversation.id,'root').summary.contract.registration;
  assert.deepEqual(registration,{missingCheckLinks:[{requirement:'r19',text:contract.acceptance[18],needs},{requirement:'r20',text:contract.acceptance[19],needs}],omitted:0});
  for(const brief of [false,true]) {
    const text=requiredRunEvidence(conversation.id,'root',brief);
    assert.ok(text.includes(contract.acceptance[18]));assert.ok(text.includes(contract.acceptance[19]));
    assert.doesNotMatch(text,/Original requirement 0:/,'Already-linked early goals do not crowd out remaining registration work');
  }
  assert.deepEqual(listMessages(conversation.id),before,'Projection cannot write evidence');
  const extension={checks:[{requirement:'r19',kind:'file_contains',target:'index.html',description:'Receipt controls implemented',expected:'receiptClose'}]};
  const updated=await executeTool('revise_checks',extension,context);call('revise_checks',extension,updated.result);
  closeDb();
  assert.deepEqual(runEvidenceIndex(conversation.id,'root').summary.contract.registration,{missingCheckLinks:[{requirement:'r20',text:contract.acceptance[19],needs}],omitted:0});
  assert.match(requiredRunEvidence(conversation.id,'root',true),/not verification/);
  assert.equal(runEvidenceIndex(conversation.id,'root').summary.latestVerification,null,'A registered link is not a successful check');
  const stranger=createConversation('Different task');
  assert.equal(requiredRunEvidence(stranger.id,'root',true),'');
});

test('unlinked-check projection stays bounded and reports omitted requirements without declaring them verified', async()=>{
  const {conversation,context}=setup();const contract=largeContract();
  contract.acceptance=Array.from({length:64},(_,index)=>`Requirement ${index}: `+'preserve behavior '.repeat(15));
  contract.coverage=contract.acceptance.map((_,acceptanceIndex)=>({acceptanceIndex,kind:'artifact',checkIndexes:[]}));
  await executeTool('set_task_contract',contractInput(contract),context);
  const registration=runEvidenceIndex(conversation.id,'root').summary.contract.registration;
  assert.equal(registration.missingCheckLinks.length,3);assert.equal(registration.omitted,61);
  assert.ok(registration.missingCheckLinks.every(row=>row.text.length<=300));
  assert.deepEqual(registration.missingCheckLinks.map(row=>[row.requirement,row.text]),contract.acceptance.slice(0,3).map((text,index)=>[`r${index+1}`,text.trim()]), 'The exact saved requirement text, including its tail');
  assert.ok(requiredRunEvidence(conversation.id,'root',true).length<1400);
});

test('legacy contracts are recalled through the version 2 adapter and report requirements no check covers', async()=>{
  const {conversation,context}=setup(true);
  const contract={...largeContract(),runId:'root'};delete contract.coverageVersion;delete contract.coverage;
  saveContract(conversation.id,contract);
  const before=listMessages(conversation.id);
  // Without coverage indexes every legacy check belongs to the first requirement; the others are open, never verified.
  const registration=runEvidenceIndex(conversation.id,'root').summary.contract.registration;
  assert.deepEqual(registration.missingCheckLinks.map(row=>row.requirement),['r2','r3','r4']);assert.equal(registration.omitted,14);
  const recalled=await recallAll('contract:root',context);
  const value=JSON.parse(recalled.slice(recalled.indexOf('\n')+1).trim());
  assert.deepEqual(value.contract,readContract(contract));
  assert.deepEqual(value.contract.requirements.map(row=>row.text),contract.acceptance,'No requested outcome is lost in the conversion');
  assert.deepEqual(listMessages(conversation.id),before);
  closeDb();
  assert.deepEqual(runEvidenceIndex(conversation.id,'root').summary.contract.registration,registration);
  assert.equal(runEvidenceIndex(conversation.id,'root').summary.latestVerification,null);
});
