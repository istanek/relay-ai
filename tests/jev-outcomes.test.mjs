import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { closeDb, createConversation, db, finishRun, insertRun, addMessage, saveReceipt } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { bindRunToTask, recordTaskUsage } from '../lib/team/taskCoordinator.ts';
import { beginJevRequest, finishJevRequest, withJevUsageBatch, currentJevUsageBatch } from '../lib/review/jevUsage.ts';
import { withRoutingUsageBatch, bindRoutingUsageToRun } from '../lib/review/jevRoutingUsage.ts';
import { recordRoutingDecision } from '../lib/review/jevDecisionTelemetry.ts';
import { measuredUsage, recordedRunOutcome, readJevOutcomeReport } from '../lib/review/jevOutcomeEvaluation.ts';
import { contractDigest, defineContract } from '../lib/harness/contract.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';
import { automaticTaskRoute } from '../lib/team/taskRouting.ts';

const original = { ...process.env }, cleanups = [];
afterEach(() => { for(const done of cleanups.splice(0).reverse()) done(); closeDb(); for(const key of Object.keys(process.env))if(!(key in original))delete process.env[key]; Object.assign(process.env,original); });
function setup() { const temp=tempWorkspace();useProvider('http://127.0.0.1:9/v1',{SPARK_CHAT_DB:join(temp.path,'history.db'),SPARK_CHAT_CONFIG_FILE:join(temp.path,'config.env'),AGENT_WORKSPACE:temp.path,SPARK_AGENT_HOME:join(temp.path,'agent')});cleanups.push(()=>{closeDb();temp.cleanup()});return temp; }
const metadata = { candidates:[{choice:'stay',workflow:'stay',botId:'spark'}], evidence:{requestBytes:12,stateBytes:700,contextAvailable:4,contextSupplied:2,roles:1,rolesExcerpted:1,rolesOmitted:0,descriptionsExcerpted:0,hasImages:false,artifactBriefSupplied:false},source:'jev',choice:'stay',decision:'stay',reason:'current_role',totalMs:42,jevMs:35,currentModelMs:0,jevStatus:'answered',currentModelStatus:'not_requested',selectedProbability:.9,confidence:.8 };
function receipt(started=100,checkedAt=120) {const contract={objective:'Private fixture text',scope:[],constraints:[],acceptance:['Contains expected'],checks:[{kind:'file_contains',target:'index.html',expected:'expected',description:'Contains expected'}],decisions:[],risks:[],proposedBy:'agent',runId:'test'};return {status:'completed',contract,verification:{passed:true,checkedAt,contractHash:createHash('sha256').update(JSON.stringify(contract)).digest('hex'),results:contract.checks.map(check=>({check,passed:true,detail:'private output',evidence:{}}))},semanticReview:{status:'supported',coverage:'complete',gaps:[]},failures:[],operations:[]};}

test('terminal completed never substitutes for verified criteria; partial and unsupported evidence remain explicit',()=>{
 const run={status:'completed',started:100,ended:200};
 assert.equal(recordedRunOutcome(run).recordedVerifiedCompletion,false);
 assert.equal(recordedRunOutcome({...run,receipt:receipt()}).recordedVerifiedCompletion,true);
 for(const mutate of [r=>r.verification.checkedAt=99,r=>r.verification.checkedAt=201,r=>r.verification.contractHash='other',r=>r.verification.results=[],r=>r.verification.results[0].passed=false,r=>r.contract.checks.push({...r.contract.checks[0],target:'other.html'})]) {const r=receipt();mutate(r);assert.equal(recordedRunOutcome({...run,receipt:r}).recordedVerifiedCompletion,false);}
 const partial=receipt();partial.semanticReview.coverage='excerpted';partial.semanticReview.gaps=['tools_omitted'];assert.equal(recordedRunOutcome({...run,receipt:partial}).semanticCoverage,'partial');
 const unsupported=receipt();unsupported.semanticReview.answers={unsupported_completion:{decision:'yes'}};assert.equal(recordedRunOutcome({...run,receipt:unsupported}).unsupportedCompletion,true);assert.equal(recordedRunOutcome({...run,receipt:unsupported}).recordedVerifiedCompletion,false);
 const cancelled=receipt();assert.equal(recordedRunOutcome({...run,status:'stopped',receipt:cancelled}).recordedVerifiedCompletion,false);
 const noReview=receipt();delete noReview.semanticReview;assert.equal(recordedRunOutcome({...run,receipt:noReview}).semantic,'not_measured');
 const executing=receipt();executing.operations=[{id:'o',state:'executing'}];assert.equal(recordedRunOutcome({...run,receipt:executing}).recordedVerifiedCompletion,false);
 const browser=receipt();browser.contract.checks=[{kind:'browser',target:'index.html',assertion:'visible',selector:'#one',minCount:1},{kind:'browser',target:'index.html',assertion:'visible',selector:'#two',minCount:2}];browser.verification.results=[{check:browser.contract.checks[0],passed:true}];browser.verification.contractHash=createHash('sha256').update(JSON.stringify(browser.contract)).digest('hex');assert.equal(recordedRunOutcome({...run,receipt:browser}).checkedCriteria,1);assert.equal(recordedRunOutcome({...run,receipt:browser}).recordedVerifiedCompletion,false);
});

test('token unknown, reported zero and estimated usage keep their distinct meanings',()=>{
 assert.equal(measuredUsage([{prompt_tokens:null,completion_tokens:null}]).inputTokens,null);
 const result=measuredUsage([{prompt_tokens:0,completion_tokens:0,quality:'reported'},{prompt_tokens:7,completion_tokens:null,quality:'reported'},{prompt_tokens:4,completion_tokens:3,quality:'estimated'}]);
 assert.equal(result.requests,3);assert.equal(result.inputTokens,11);assert.equal(result.completeUsage,2);assert.equal(result.reportedUsage,1);
});

test('actual SQLite routing bind, workers, Continue and sidecar meters are correlated once without private text',async()=>{
 const temp=setup(),conv=createConversation('Private title','spark'),prompt='Private source prompt';
 const routed=await withRoutingUsageBatch({conversationId:conv.id,botId:'spark',message:prompt},async()=>{
  const request=beginJevRequest({purpose:'start_task_route',model:'fixture-jev',conversationId:conv.id});finishJevRequest(request,{inputTokens:10,outputTokens:0,durationMs:35});
  recordRoutingDecision(currentJevUsageBatch(),conv.id,metadata);return {suggestion:null,coding:null};
 });
 const entry=beginRun(conv.id,temp.path,'test','fixture');cleanups.push(()=>entry.dispose());addMessage(conv.id,'user',prompt,{runId:entry.run.id});
 assert.equal(bindRoutingUsageToRun(routed.jevUsageBatch,entry.run.id,conv.id,'wrong'),false);
 assert.equal(bindRoutingUsageToRun(routed.jevUsageBatch,entry.run.id,conv.id,prompt),true);
 assert.equal(bindRoutingUsageToRun(routed.jevUsageBatch,entry.run.id,conv.id,prompt),false);
 recordTaskUsage(entry.run.id,{purpose:'start_task_route_current_model',endpoint:'test',model:'fixture',promptTokens:11,completionTokens:2,reported:true});
 const worker=createConversation('Worker');insertRun({id:'worker-measure',conversation_id:worker.id,status:'running',workspace:temp.path,endpoint:'test',model:'fixture',started:Date.now()});bindRunToTask('worker-measure',{parentRunId:entry.run.id});
 recordTaskUsage('worker-measure',{purpose:'model',endpoint:'test',model:'fixture',promptTokens:20,completionTokens:5,reported:true});finishRun('worker-measure','completed');
 finishRun(entry.run.id,'needs_review');
 const continued='continued-measure';insertRun({id:continued,conversation_id:conv.id,status:'running',workspace:temp.path,endpoint:'test',model:'fixture',started:Date.now()});bindRunToTask(continued,{resume:true});
 recordTaskUsage(continued,{purpose:'model',endpoint:'test',model:'fixture',promptTokens:6,completionTokens:1,reported:true});
 addMessage(conv.id,'tool',JSON.stringify({recovery:{action:'repair',fingerprint:'a'.repeat(64),reason:'PRIVATE recovery reason'}}),{runId:continued,name:'review_answer'});
 finishRun(continued,'completed');const run=db().prepare('SELECT started,ended FROM runs WHERE id=?').get(continued);saveReceipt(continued,receipt(run.started,run.ended));
 const reader=new DatabaseSync(join(temp.path,'history.db'),{readOnly:true});let report;try{report=readJevOutcomeReport(reader);}finally{reader.close();}
 assert.equal(report.decisions.length,1);assert.equal(report.tasks.length,1);assert.equal(report.tasks[0].rootAttempts,2);assert.equal(report.tasks[0].workerAttempts,1);assert.equal(report.tasks[0].taskLedger.requests,3);assert.equal(report.tasks[0].taskLedger.inputTokens,37);
 assert.equal(report.tasks[0].currentModelRoutingRequestsIncludedInLedger,1);assert.equal(report.tasks[0].jevMeter.requests,1);assert.equal(report.tasks[0].metersMayOverlapDoNotAdd,true);
 assert.equal(report.totals.recordedVerifiedCompletion,1);assert.equal(report.calibration,false);assert.equal(report.causalBenefitEstablished,false);
 assert.equal(report.tasks[0].recoveryPlans.actions.repair,1);assert.equal(report.tasks[0].recoveryPlans.executionOrBenefitProven,false);
 assert.doesNotMatch(JSON.stringify(report),/Private|PRIVATE|private output|index\.html|expected/);
 db().prepare('DELETE FROM conversations WHERE id=?').run(conv.id);assert.equal(db().prepare('SELECT count(*) n FROM jev_route_decisions').get().n,0);
});

test('unbound and unavailable decisions stay measurable without fabricated successful tasks; failures do not change routing',()=>{
 setup();recordRoutingDecision(undefined,undefined,{...metadata,source:'policy',choice:undefined,reason:'cancelled',jevStatus:'not_requested'});
 const report=readJevOutcomeReport(db());assert.equal(report.totals.unboundDecisions,1);assert.equal(report.totals.distinctTasks,0);
 db().exec("CREATE TRIGGER reject_decision BEFORE INSERT ON jev_route_decisions BEGIN SELECT RAISE(FAIL,'fixture'); END");
 assert.doesNotThrow(()=>recordRoutingDecision(undefined,undefined,metadata));
});

test('legacy databases are explicitly unmeasured and read-only reporting creates no schema',()=>{
 const handle=new DatabaseSync(':memory:');try {const before=handle.prepare('SELECT count(*) n FROM sqlite_master').get().n;const report=readJevOutcomeReport(handle);assert.equal(report.measurementAvailable,false);assert.equal(handle.prepare('SELECT count(*) n FROM sqlite_master').get().n,before);} finally{handle.close();}
});

test('real coordinator cancellation records a policy result without dispatch or model selection',async()=>{
 setup();const controller=new AbortController();controller.abort();
 const result=await withJevUsageBatch('policy-case',()=>automaticTaskRoute({botId:'spark',message:'Private task'},controller.signal));
 assert.equal(result.suggestion,null);assert.equal(result.coding,null);
 const report=readJevOutcomeReport(db());assert.equal(report.decisions[0].metadata.reason,'cancelled');assert.equal(report.decisions[0].metadata.evidence,null);assert.equal(report.decisions[0].routingUsage.jev.requests,0);assert.equal(report.decisions[0].routingUsage.currentModel.requests,0);
});

test('actual Node CLI reads the isolated SQLite file and evaluates stale shadow input without providers',()=>{
 const temp=setup();recordRoutingDecision(undefined,undefined,metadata);
 const node=process.env.SPARK_TEST_NODE || process.execPath,out=join(temp.path,'report.json');
 const command=spawnSync(node,['scripts/jev-outcomes-report.mjs','--db',join(temp.path,'history.db'),'--out',out],{cwd:process.cwd(),encoding:'utf8',windowsHide:true,timeout:20000,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});
 assert.equal(command.status,0,command.stderr);assert.equal(JSON.parse(readFileSync(out,'utf8')).totals.unboundDecisions,1);
 const source=join(temp.path,'shadow.json');writeFileSync(source,JSON.stringify({decisionSet:{id:'d',revision:'v1',created:1,expires:2,cancelled:false,candidates:[],baselineCandidateId:'a'},proposal:{decisionId:'d',revision:'v1',candidateId:'a',reason:'workflow_fit'}}));
 const shadow=spawnSync(node,['scripts/jev-outcomes-report.mjs','--shadow',source,'--out',out],{cwd:process.cwd(),encoding:'utf8',windowsHide:true,timeout:20000,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});
 assert.equal(shadow.status,0,shadow.stderr);assert.equal(JSON.parse(readFileSync(out,'utf8')).reason,'stale_decision');
});

// Found 2026-12-03 with the team benchmark: every run of a current build counted as unverified. A verification is saved
// with contractDigest (lib/harness/contract.ts), and the evaluation compared it with a hash of the whole saved contract,
// which matched only receipts from before the check ledger. The fixtures above still cover those.
test('a verification saved under the check ledger is recognized by the contract digest, and a replaced check is not a declared one', () => {
  const contract = defineContract({ objective: 'Fixture objective', requirements: [{ requirement: 'The file has the text', kind: 'artifact',
    checks: [{ kind: 'file_contains', target: 'a.txt', expected: 'x', description: 'Has x' }] }] }, null, { runId: 'first-run', policy: { allowCommands: false }, frozen: false }).contract;
  const saved = stored => ({ status: 'completed', contract: stored, failures: [], operations: [],
    verification: { passed: true, checkedAt: 150, contractHash: contractDigest(stored), results: stored.checks.filter(check => check.state === 'active').map(check => ({ check, passed: true })) } });
  const run = { status: 'completed', started: 100, ended: 200 };
  const outcome = recordedRunOutcome({ ...run, receipt: saved(contract) });
  assert.equal(outcome.contractBound, true); assert.equal(outcome.declaredChecks, 1); assert.equal(outcome.verification, 'passed_declared_checks');
  assert.equal(outcome.recordedVerifiedCompletion, true);

  const ledger = { ...contract, checks: [{ ...contract.checks[0], id: 'c0', state: 'superseded', target: 'old.txt' }, ...contract.checks] };
  const revised = recordedRunOutcome({ ...run, receipt: saved(ledger) });
  assert.equal(revised.declaredChecks, 1, 'the replaced check stays in the ledger and is not run'); assert.equal(revised.recordedVerifiedCompletion, true);

  const continued = saved(contract); continued.contract = { ...contract, runId: 'a-later-run' };
  assert.equal(recordedRunOutcome({ ...run, receipt: continued }).contractBound, true, 'the digest does not count run ids');
  const changed = saved(contract); changed.contract = { ...contract, objective: 'Changed after verification' };
  assert.equal(recordedRunOutcome({ ...run, receipt: changed }).recordedVerifiedCompletion, false, 'a verification of another contract proves nothing about this one');
  const uncovered = saved(contract); uncovered.verification.results = [];
  assert.equal(recordedRunOutcome({ ...run, receipt: uncovered }).recordedVerifiedCompletion, false);
});
