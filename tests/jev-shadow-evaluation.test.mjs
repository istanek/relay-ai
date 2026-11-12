import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateShadowProposal } from '../lib/review/jevShadowEvaluation.ts';
const set={id:'decision',revision:'v1',created:100,expires:200,cancelled:false,baselineCandidateId:'base',candidates:[{id:'base',choice:'stay',workflow:'stay',botId:'spark',endpoint:'local',model:'small'},{id:'candidate',choice:'code_1',workflow:'coding',botId:'coder',endpoint:'permitted',model:'configured'}]};
const proposal={decisionId:'decision',revision:'v1',candidateId:'candidate',reason:'measured_quality'};
function rows(provenance='held_out_runtime') {return Array.from({length:20},(_,n)=>['baseline','shadow'].map(variant=>({caseId:`case-${n}`,variant,candidateId:variant==='baseline'?'base':'candidate',provenance,comparisonProtocol:'paired-v1',verificationProtocol:'checks-v1',verifiedCompletion:variant==='baseline'?n!==0:true,latencyMs:variant==='baseline'?100:90,inputTokens:12,outputTokens:4}))).flat();}
test('only the current explicit candidate set is eligible, cancellation/staleness/malformed values fail closed',()=>{
 for(const [changed,answer,reason] of [[{...set,cancelled:true},proposal,'cancelled'],[{...set,cancelled:undefined},proposal,'invalid_decision_set'],[set,{...proposal,revision:'v0'},'stale_decision'],[set,{...proposal,candidateId:'paid-unlisted'},'candidate_not_permitted'],[{...set,candidates:[null]},proposal,'invalid_candidates'],[{...set,candidates:['bad']},proposal,'invalid_candidates']]) {const result=evaluateShadowProposal(changed,answer,[],150);assert.equal(result.reason,reason);assert.equal(result.executionAllowed,false);}
 assert.equal(evaluateShadowProposal(set,proposal,[],200).reason,'stale_decision');
 assert.equal(evaluateShadowProposal(set,proposal,[],99).reason,'stale_decision');
});
test('development fixture agreement never masquerades as calibration or measured runtime benefit',()=>{
 const result=evaluateShadowProposal(set,proposal,rows('development_fixture'),150);
 assert.equal(result.recommendation,'insufficient_measured_benefit');assert.equal(result.calibration,false);assert.equal(result.automaticModelChange,false);assert.equal(result.executionAllowed,false);
 assert.equal(result.cohorts[0].pairedCases,20);assert.equal(result.cohorts[2].pairedCases,0);
});
test('paired held-out measurements are review-only; missing outcomes, duplication, mismatch or regressions block promotion',()=>{
 const good=evaluateShadowProposal(set,proposal,rows(),150);assert.equal(good.recommendation,'eligible_for_human_review');assert.equal(good.causalBenefitEstablished,false);assert.equal(good.executionAllowed,false);
 const missing=rows();missing[1].verifiedCompletion=null;assert.equal(evaluateShadowProposal(set,proposal,missing,150).recommendation,'insufficient_measured_benefit');
 const duplicate=rows();duplicate.push(duplicate[0]);const dup=evaluateShadowProposal(set,proposal,duplicate,150);assert.equal(dup.ambiguousCases,1);assert.equal(dup.recommendation,'insufficient_measured_benefit');
 const mismatch=rows();mismatch[1].verificationProtocol='different';assert.equal(evaluateShadowProposal(set,proposal,mismatch,150).unmatchedCases,1);
 const regression=rows();regression[3].verifiedCompletion=false;assert.equal(evaluateShadowProposal(set,proposal,regression,150).recommendation,'insufficient_measured_benefit');
});
test('unknown token/latency values are not zero savings and unpermitted measurement rows are rejected',()=>{
 const data=rows();for(const row of data){row.verifiedCompletion=true;row.latencyMs=null;row.inputTokens=null;row.outputTokens=null;}
 data.push({...data[0],caseId:'other',candidateId:'unpermitted'});
 const result=evaluateShadowProposal(set,proposal,data,150);assert.equal(result.rejectedMeasurements,1);assert.equal(result.cohorts[2].inputTokens.meanShadowMinusBaseline,null);assert.equal(result.recommendation,'insufficient_measured_benefit');
});
