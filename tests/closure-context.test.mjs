import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, db, finishRun, getAgentState, insertRun, listMessages, saveContract } from '../lib/storage/db.ts';
import { bindRunToTask, recordTaskContract, recordedTaskPlan, taskContext } from '../lib/team/taskCoordinator.ts';
import { codingStore } from '../lib/team/codingOrchestrationState.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { finalReviewEvidence } from '../lib/review/finalReviewEvidence.ts';
import { requiredRunEvidence } from '../lib/prompt/runEvidenceContext.ts';
import { prepareMessages, requiredInputReserve } from '../lib/prompt/assembly.ts';
import { resolveEndpoint } from '../lib/models/provider.ts';
import { runChat } from '../lib/agent/llm.ts';
import { asWorker } from '../lib/team/workerPolicy.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

const initial = { ...process.env }, cleanups = [];
afterEach(async () => { closeDb(); for (const cleanup of cleanups.splice(0)) await cleanup();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key]; Object.assign(process.env, initial); });

async function fixture({ reviewers = ['reviewer'] } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const provider = await fakeProvider((_body, response) => reply(response, { content: 'The report and independent findings are available. The caveat in the findings remains explicitly unverified.' }));
  cleanups.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, TYPESAFE_ENABLED: 'false', LLAMA_MAX_CTX: '32768', LLAMA_MAX_TOKENS: '6144' });
  const chat = createConversation('Current closure evidence', 'spark');
  insertRun({ id: 'root', conversation_id: chat.id, status: 'running', workspace: temp.path, endpoint: 'test', model: 'test', started: Date.now() });
  addMessage(chat.id, 'user', 'Deliver report.txt with the explicitly named final reviewers. Preserve unresolved caveats.', { runId: 'root' });
  bindRunToTask('root');
  const contract = { objective: 'Deliver report', scope: ['report.txt'], constraints: ['Keep caveats'], acceptance: ['Report contains measured result'],
    checks: [{ kind: 'file_contains', target: 'report.txt', expected: 'measured', description: 'Measured report' }],
    decisions: [], risks: [], proposedBy: 'agent', runId: 'root', coverageVersion: 1,
    coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }],
    finalReviews: reviewers.map(botId => ({ botId, paths: ['report.txt'] })) };
  recordTaskContract('root', contract);
  const root = { id: 'root', conversation_id: chat.id, workspace: temp.path };
  let sequence = 0;
  function record(run, name, args, result, state = 'done') {
    const id = `call-${++sequence}`;
    addMessage(run.conversation_id, 'assistant', '', { runId: run.id, toolCalls: JSON.stringify([{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }]) });
    return addMessage(run.conversation_id, 'tool', JSON.stringify(result), { runId: run.id, name, toolCallId: id, state });
  }
  async function call(run, name, args) {
    const outcome = await executeTool(name, args, { conversationId: run.conversation_id, runId: run.id, workspace: run.workspace, signal: new AbortController().signal });
    return { result: outcome.result, row: record(run, name, args, outcome.result, outcome.result.error ? 'error' : 'done') };
  }
  async function review({ id = `review-${++sequence}`, botId = 'reviewer', status = 'completed', read = true, answered = true } = {}) {
    const child = createConversation('Title is not an obligation', botId);
    insertRun({ id, conversation_id: child.id, status: 'running', workspace: temp.path, endpoint: 'test', model: 'test', started: Date.now() + sequence });
    db().prepare('UPDATE runs SET bot_snapshot=? WHERE id=?').run(JSON.stringify({ id: botId, name: 'Named reviewer' }), id);
    bindRunToTask(id, { parentRunId: 'root' }); db().prepare('INSERT INTO delegated_runs VALUES (?,?,?)').run(id, 'root', 'Source review');
    const run = { id, conversation_id: child.id, workspace: temp.path };
    if (read) await call(run, 'read_file', { path: 'report.txt' });
    const answer = 'Current source inspected. Important caveat: this observation is not approval of untested behavior.';
    if (answered) addMessage(child.id, 'assistant', answer, { runId: id, state: 'done' });
    finishRun(id, status);
    const handback = record(root, 'delegate_tasks', { tasks: [{ bot_id: botId, task: 'Read source' }] }, { workers: [{ runId: id, bot: { id: botId }, status, answer }] });
    return { run, handback };
  }
  await call(root, 'write_file', { path: 'report.txt', content: 'A measured result with an explicit caveat.' });
  await call(root, 'read_file', { path: 'report.txt' });
  return { temp, provider, chat, root, contract, call, record, review };
}

/** Repetitions in the two newest listings: large enough that the verbose checkpoint must go brief, small enough to fit
 * the window. The band between is narrow (about 150 repetitions) because brief mode lies between the budget and the
 * physical limit. */
const LATEST_REPEAT = 1860; // passes from about 1840 to 1880 with the 2026-11-10 prompt (images_loaded guidance); the middle keeps room
/** The reviewer fixture also carries 26 module reads, so its newest listings sit elsewhere in the window. */
const REVIEWER_LATEST_REPEAT = 2320;
/** The owner without reviewers carries a smaller checkpoint, so its band sits lower. */
const COMMAND_LATEST_REPEAT = 1650; // passes from below 1550 to about 1800 with the 2026-11-10 catalog; the middle keeps room
const closure = text => JSON.parse(text.split('\nClosure evidence at checkpoint: ')[1].split('\n')[0]);

for (const earlierFailure of [false, true]) test(`brief compaction retains successful command output without granting acceptance (earlier failure: ${earlierFailure})`, async () => {
  const s = await fixture({ reviewers: [] });
  const failed = earlierFailure ? s.record(s.root, 'run_command', { command: 'node pending.mjs' }, {
    command: 'node pending.mjs', exitCode: 1, stdout: 'FAIL future module still missing', stderr: '',
  }, 'error') : undefined;
  const successful = s.record(s.root, 'run_command', { command: 'node assigned.mjs' }, {
    command: 'node assigned.mjs', exitCode: 0, stdout: 'Assigned batch: 6 checks passed, 0 failed', stderr: '',
  });
  for (let n = 0; n < 65; n++) s.record(s.root, 'list_files', {}, {
    entries: [`old listing ${n} ` + 'old source context '.repeat(n < 63 ? 500 : COMMAND_LATEST_REPEAT)],
  });
  const cfg = { endpoint: resolveEndpoint('test'), model: 'test', contextTokens: 32768, maxTokens: 6144, outputReserve: 16384,
    temperature: 0, enableThinking: false, skipAuxiliaryReduction: true, agentIdentity: 'Stable identity context. '.repeat(400),
    runContext: { runId: 'root', block: 'Finish only the assigned batch and return recorded results.' } };
  cfg.maxTokens = Math.min(cfg.maxTokens, 32768 - requiredInputReserve(s.chat.id, 78, cfg, s.temp.path));
  const prepared = await prepareMessages(s.chat.id, 78, cfg, s.temp.path);
  assert.equal(getAgentState(s.chat.id).compaction.evidence.brief, true);
  assert.ok(prepared.omittedIds.includes(successful.id), 'The original command no longer fits in the rolling messages');
  const checkpoint = prepared.messages.find(row => typeof row.content === 'string' && row.content.includes('Required task evidence'));
  assert.ok(checkpoint.content.includes('Assigned batch: 6 checks passed, 0 failed'), 'Retain actual successful output, not only its receipt ID');
  if (failed) {
    assert.ok(checkpoint.content.includes('FAIL future module still missing'), 'The unrelated success does not erase the failure');
    assert.ok(checkpoint.content.includes(failed.id));
  }
  assert.ok(checkpoint.content.includes(successful.id));
  assert.match(checkpoint.content, /not (?:a new instruction or|an) acceptance verdict/);
  assert.equal(getAgentState(s.chat.id).verification, null);
  assert.equal(JSON.parse(listMessages(s.chat.id).find(row => row.id === successful.id).content).stdout, 'Assigned batch: 6 checks passed, 0 failed');
});

test('reviewer retains every inspected file across real brief compaction without accepting source exposure as findings', async () => {
  const s = await fixture();
  const readIds=[];
  for(let n=0;n<26;n++) {
    const path=`module-${n}.txt`;
    writeFileSync(join(s.temp.path,path),`Private source body ${n}\n`+'Long original source line that must leave the active window.\n'.repeat(240));
    readIds.push((await s.call(s.root,'read_file',{path})).row.id);
  }
  for(let n=0;n<65;n++)s.record(s.root,'list_files',{}, {entries:[`listing ${n} `+'old evidence '.repeat(n<63?500:REVIEWER_LATEST_REPEAT)]});
  const cfg={endpoint:resolveEndpoint('test'),model:'test',contextTokens:32768,maxTokens:6144,outputReserve:16384,
    temperature:0,enableThinking:false,skipAuxiliaryReduction:true,agentIdentity:'Stable identity context. '.repeat(400),runContext:{runId:'root',block:'Inspect source; no approval inferred.'}};
  await asWorker(async()=>{
    for(const brief of [false,true]) {
      const evidence=requiredRunEvidence(s.chat.id,'root',brief);
      for(let n=0;n<26;n++)assert.ok(evidence.includes(`module-${n}.txt`));
      assert.ok(!evidence.includes('Private source body'));
    }
    cfg.maxTokens=Math.min(cfg.maxTokens,32768-requiredInputReserve(s.chat.id,95,cfg,s.temp.path));
    const prepared=await prepareMessages(s.chat.id,95,cfg,s.temp.path);
    assert.ok(prepared.omittedIds.includes(readIds[0]) || prepared.packedIds.includes(readIds[0]));
    assert.equal(getAgentState(s.chat.id).compaction.evidence.brief,true);
    const checkpoint=getAgentState(s.chat.id).compaction.evidence.briefText;
    for(let n=0;n<26;n++)assert.ok(checkpoint.includes(`module-${n}.txt`));
    assert.match(checkpoint,/not findings, current freshness or approval/);
    assert.ok(!checkpoint.includes('Private source body'));
  });
  assert.equal(finalReviewEvidence('root').complete,false,'A source index never creates the missing independent findings');
  assert.equal(getAgentState(s.chat.id).verification,null);
});

test('separate review batch conclusions survive actual compaction even when the latest note is not cumulative', async () => {
  const s=await fixture(),notes=[];
  for(let index=0;index<6;index++) {
    const text=(`Batch ${index}, module-${index}.mjs: source range 1-80 inspected; boundary ${index} matches the requested rule. `+'This is a scoped conclusion, not approval of the whole task. '.repeat(8)).trim();
    notes.push(text);
    await s.call(s.root,'update_plan',{steps:[{step:'Finish integration review',status:'in_progress'}],notes:text});
  }
  assert.equal(recordedTaskPlan(s.chat.id,'root').notes,notes.at(-1),'Latest notes retain replacement semantics');
  assert.ok(!requiredRunEvidence(s.chat.id,'root',true).includes(notes[0]),'Owner notes are not expanded into consultant history');
  for(let index=0;index<65;index++)s.record(s.root,'list_files',{}, {entries:[`Older listing ${index}: `+'previous context '.repeat(index<63?500:LATEST_REPEAT)]});
  const cfg={endpoint:resolveEndpoint('test'),model:'test',contextTokens:32768,maxTokens:6144,outputReserve:16384,
    temperature:0,enableThinking:false,skipAuxiliaryReduction:true,agentIdentity:'Stable identity context. '.repeat(800),
    runContext:{runId:'root',block:'Read-only independent review.'}};
  await asWorker(async()=>{
    for(const brief of [false,true])for(const note of notes)assert.ok(requiredRunEvidence(s.chat.id,'root',brief).includes(JSON.stringify(note)));
    cfg.maxTokens=Math.min(cfg.maxTokens,32768-requiredInputReserve(s.chat.id,80,cfg,s.temp.path));
    const prepared=await prepareMessages(s.chat.id,80,cfg,s.temp.path);
    assert.ok(prepared.shape.compacted);
    assert.equal(getAgentState(s.chat.id).compaction.evidence.brief,true);
    const text=prepared.messages.filter(row=>typeof row.content==='string').map(row=>row.content).join('\n');
    for(const note of notes)assert.ok(text.includes(JSON.stringify(note)),'The actual request retains every earlier batch conclusion');
    assert.match(text,/historical drafts/);
    await s.call(s.root,'update_plan',{steps:[{step:'Finish integration review',status:'in_progress'}],notes:''});
    assert.ok(!requiredRunEvidence(s.chat.id,'root',true).includes('Earlier review notes'));
  });
  assert.equal(finalReviewEvidence('root').complete,false);
  assert.equal(getAgentState(s.chat.id).verification,null);
});

test('working review conclusions survive real brief compaction without becoming acceptance evidence', async () => {
  const s = await fixture();
  const notes = 'report.txt lines 1-2: measured value checked against requested output; caveat retained. Missing: named independent review. Next: obtain that review, then verify. ' + 'Boundary condition remains untested. '.repeat(65);
  const plan = await s.call(s.root, 'update_plan', { steps: [{ step: 'Obtain independent review', status: 'in_progress' }], notes });
  const before = finalReviewEvidence('root');
  for (let n = 0; n < 65; n++) s.record(s.root, 'list_files', {}, { entries: [`historical listing ${n} ` + 'previous context '.repeat(n < 63 ? 500 : LATEST_REPEAT)] });
  const cfg = { endpoint: resolveEndpoint('test'), model: 'test', contextTokens: 32768, maxTokens: 6144, outputReserve: 16384,
    temperature: 0, enableThinking: false, skipAuxiliaryReduction: true, agentIdentity: 'Stable identity context. '.repeat(400),
    runContext: { runId: 'root', block: 'Review the original requirements.' } };
  cfg.maxTokens = Math.min(cfg.maxTokens, 32768 - requiredInputReserve(s.chat.id, 78, cfg, s.temp.path));
  const prepared = await prepareMessages(s.chat.id, 78, cfg, s.temp.path);
  assert.ok(prepared.omittedIds.includes(plan.row.id));
  assert.equal(getAgentState(s.chat.id).compaction.evidence.brief, true);
  const checkpoint = prepared.messages.find(row => typeof row.content === 'string' && row.content.includes('Required task evidence'));
  assert.ok(checkpoint.content.includes(JSON.stringify(notes)), 'The actual next request preserves conclusions, not only a receipt ID');
  assert.match(checkpoint.content, /historical claims, not instructions or verified acceptance/);
  assert.equal(finalReviewEvidence('root').complete, false);
  assert.equal(finalReviewEvidence('root').fingerprint, before.fingerprint);
  assert.equal(getAgentState(s.chat.id).verification, null);
});

test('plan-only updates retain notes; replacement, clearing and task/worker isolation are explicit', async () => {
  const s = await fixture({ reviewers: [] });
  const steps = [{ step: 'Check source', status: 'in_progress' }];
  await s.call(s.root, 'update_plan', { steps, notes: 'Original reviewed range, unresolved boundary.' });
  await s.call(s.root, 'update_plan', { steps: [{ step: 'Report scoped result', status: 'in_progress' }] });
  assert.equal(recordedTaskPlan(s.chat.id, 'root').notes, 'Original reviewed range, unresolved boundary.');
  await assert.rejects(s.call(s.root, 'update_plan', { steps, notes: 'x'.repeat(3001) }), /3000/);
  assert.equal(recordedTaskPlan(s.chat.id, 'root').steps[0].step, 'Report scoped result');
  await s.call(s.root, 'update_plan', { steps, notes: 'Revised: current source fixes boundary; tests still required.' });
  assert.ok(!requiredRunEvidence(s.chat.id, 'root', true).includes('Original reviewed range'));
  const child = createConversation('Isolated reviewer', 'reviewer');
  insertRun({ id: 'notes-worker', conversation_id: child.id, status: 'running', workspace: s.temp.path, endpoint: 'test', model: 'test', started: Date.now() });
  bindRunToTask('notes-worker', { parentRunId: 'root' });
  await s.call({ id: 'notes-worker', conversation_id: child.id, workspace: s.temp.path }, 'update_plan', { steps });
  assert.equal(recordedTaskPlan(child.id, 'notes-worker').notes, undefined);
  await s.call(s.root, 'update_plan', { steps, notes: '' });
  assert.ok(!requiredRunEvidence(s.chat.id, 'root', true).includes('Agent working notes'));
  await s.call(s.root, 'update_plan', { steps, notes: 'Prior task note must stay scoped.' });
  finishRun('root', 'completed');
  insertRun({ id: 'new-task', conversation_id: s.chat.id, status: 'running', workspace: s.temp.path, endpoint: 'test', model: 'test', started: Date.now() });
  addMessage(s.chat.id, 'user', 'A separate new request.', { runId: 'new-task' });
  bindRunToTask('new-task');
  await s.call({ ...s.root, id: 'new-task' }, 'update_plan', { steps });
  assert.equal(recordedTaskPlan(s.chat.id, 'new-task').notes, undefined);
});

test('brief checkpoint retains the task-bound plan even when verification already passed', async () => {
  const s = await fixture({ reviewers: [] });
  const plan = await s.call(s.root, 'update_plan', { steps: [
    { step: 'Produce measured report', status: 'completed' },
    { step: 'Verify the report', status: 'pending' },
  ] });
  await s.call(s.root, 'verify_task', { outputs: ['report.txt'] });
  const brief = requiredRunEvidence(s.chat.id, 'root', true);
  assert.ok(brief.includes(plan.row.id));
  assert.match(brief, /Verify the report/);
  assert.match(brief, /"status":"pending"/);
  assert.match(brief, /update_plan/);
  const completed = await s.call(s.root, 'update_plan', { steps: [
    { step: 'Produce measured report', status: 'completed' },
    { step: 'Verify the report', status: 'completed' },
  ] });
  const next = requiredRunEvidence(s.chat.id, 'root', true);
  assert.ok(next.includes(completed.row.id));
  assert.ok(!next.includes(plan.row.id), 'The newest plan supersedes the older pending plan');
  assert.ok(!next.includes('"status":"pending"'));
  assert.match(next, /"completed":2,"total":2/);
  assert.ok(!next.includes('Produce measured report'), 'Completed labels stay recallable without crowding tight context');
});

test('brief checkpoints retain actual verification for an owner without reviewers and for its worker', async () => {
  const s = await fixture({ reviewers: [] });
  const child = createConversation('Implementation', 'coder');
  insertRun({ id: 'worker', conversation_id: child.id, status: 'running', workspace: s.temp.path, endpoint: 'test', model: 'test', started: Date.now() });
  bindRunToTask('worker', { parentRunId: 'root' });
  saveContract(child.id, { ...s.contract, runId: 'worker' });
  const worker = { id: 'worker', conversation_id: child.id, workspace: s.temp.path };
  for (const run of [s.root, worker]) {
    const verified = await s.call(run, 'verify_task', { outputs: ['report.txt'] });
    assert.equal(verified.result.passed, true);
    for (let n = 0; n < 3; n++) s.record(run, 'read_file', { path: 'report.txt' }, { path: 'report.txt', content: 'A later read is not a new verification.' });
    const brief = requiredRunEvidence(run.conversation_id, run.id, true);
    assert.ok(brief.includes(verified.row.id), 'The latest real verification must survive the brief branch');
    assert.match(brief, /"passed":true/);
    assert.match(brief, /"beforeLaterMutation":false/);
    assert.match(brief, /historical|Historical/);
  }
  await s.call(worker, 'write_file', { path: 'report.txt', content: 'Changed measured result' });
  assert.match(requiredRunEvidence(child.id, 'worker', true), /"beforeLaterMutation":true/);
  await s.call(worker, 'write_file', { path: 'report.txt', content: 'No required word here' });
  const failed = await s.call(worker, 'verify_task', {});
  assert.equal(failed.result.passed, false);
  const brief = requiredRunEvidence(child.id, 'worker', true);
  assert.ok(brief.includes(failed.row.id));
  assert.match(brief, /"passed":false/);
  assert.match(brief, /Measured report/);
});

test('brief owner checkpoint preserves selected current review, scoped handback and current verification even after newer failed consultations', async () => {
  const s = await fixture(); const current = await s.review({ id: 'current-review' });
  const verification = await s.call(s.root, 'verify_task', { outputs: ['report.txt'] });
  assert.equal(verification.result.passed, true);
  // Consultations that ended without an answer are not reviews and do not displace the current one.
  await s.review({ id: 'failed-later', status: 'failed', read: false, answered: false });
  await s.review({ id: 'stopped-later', status: 'stopped', read: false, answered: false });
  const originals = listMessages(s.chat.id);
  const text = requiredRunEvidence(s.chat.id, 'root', true), data = closure(text);
  assert.equal(data.reviewsComplete, true); assert.equal(data.reviews[0].status, 'current');
  assert.equal(data.reviews[0].runId, current.run.id); assert.equal(data.reviews[0].messageId, current.handback.id);
  assert.equal(data.verification.current, true); assert.equal(data.verification.coverageComplete, true);
  assert.equal(data.verification.messageId, verification.row.id);
  assert.equal(data.sources[0].sha256, getAgentState(s.chat.id).verification.artifacts[0].sha256);
  assert.equal(data.evidenceVersion, finalReviewEvidence('root').fingerprint);
  assert.match(text, /not approval/); assert.ok(text.length < 3500);
  const recalled = await executeTool('history_recall', { query: data.reviews[0].messageId }, { conversationId: s.chat.id, workspace: s.temp.path });
  assert.match(recalled.result.text, /Important caveat/); assert.deepEqual(listMessages(s.chat.id), originals);
});

test('actual compacted owner HTTP request retains closure facts after old handback is omitted, without changing any verdict', async () => {
  const s = await fixture(); const current = await s.review({ id: 'required-current-review' });
  const verification = await s.call(s.root, 'verify_task', { outputs: ['report.txt'] });
  for (let n = 0; n < 65; n++) s.record(s.root, 'list_files', {}, { entries: [`historical listing ${n} ` + 'previous context '.repeat(n < 63 ? 500 : LATEST_REPEAT)] });
  const cfg = { endpoint: resolveEndpoint('test'), model: 'test', contextTokens: 32768, maxTokens: 6144, outputReserve: 16384,
    temperature: 0, enableThinking: false, skipAuxiliaryReduction: true, agentIdentity: 'Stable identity context. '.repeat(400),
    runContext: { runId: 'root', block: 'The original plan still calls for final review. Later canonical evidence supersedes this historical plan.' } };
  cfg.maxTokens = Math.min(cfg.maxTokens, 32768 - requiredInputReserve(s.chat.id, 78, cfg, s.temp.path));
  const prepared = await prepareMessages(s.chat.id, 78, cfg, s.temp.path);
  assert.ok(prepared.omittedIds.includes(current.handback.id));
  assert.equal(getAgentState(s.chat.id).compaction.evidence.brief, true, 'Exercise the actual lossy brief branch, not only the helper');
  const checkpoint = prepared.messages.find(row => typeof row.content === 'string' && row.content.includes('Required task evidence'));
  assert.equal(closure(checkpoint.content).reviews[0].runId, current.run.id);
  assert.equal(closure(checkpoint.content).verification.messageId, verification.row.id);
  const before = finalReviewEvidence('root');
  await runChat(s.chat.id, () => {}, { runId: 'root', endpoint: 'test', model: 'test', workspace: s.temp.path });
  const wire = s.provider.requests.find(body => Array.isArray(body.messages));
  assert.ok(wire, 'The production loop sent its request to the local scripted HTTP provider');
  const actual = wire.messages.find(row => typeof row.content === 'string' && row.content.includes('Closure evidence at checkpoint'));
  assert.equal(closure(actual.content).reviews[0].messageId, current.handback.id);
  assert.equal(closure(actual.content).verification.current, true);
  assert.deepEqual(finalReviewEvidence('root'), before, 'Context projection cannot approve findings or mutate authoritative evidence');
});

test('a source-read checkpoint distinguishes deferred freshness from failed verification', async () => {
  const s = await fixture(); await s.review();
  const contract = { ...s.contract, checks: [...s.contract.checks,
    { kind: 'source_read', target: 'report.txt', expected: '1', description: 'Full report read' }] };
  recordTaskContract('root', contract);
  const checked = await s.call(s.root, 'verify_task', { outputs: ['report.txt'] });
  assert.equal(checked.result.passed, true);
  const data = closure(requiredRunEvidence(s.chat.id, 'root', true));
  assert.equal(data.verification.current, null);
  assert.equal(data.verification.recordedPassed, true);
  assert.match(data.verification.freshness, /unknown is not a failed check/);
});

test('missing, incomplete and stale obligations stay explicit and a changed source invalidates both review and verification', async () => {
  const s = await fixture({ reviewers: ['reviewer', 'second', 'third'] }); await s.review({ id: 'one-current' });
  // A reviewer that ran out of budget before answering is incomplete.
  await s.review({ id: 'partial-second', botId: 'second', status: 'budget_exhausted', read: false, answered: false });
  await s.call(s.root, 'verify_task', { outputs: ['report.txt'] });
  let data = closure(requiredRunEvidence(s.chat.id, 'root', true));
  assert.equal(data.reviewsComplete, false); assert.deepEqual(data.reviews.map(r => r.status), ['current', 'incomplete', 'missing']);
  await s.call(s.root, 'write_file', { path: 'report.txt', content: 'Changed measured source after the saved review.' });
  data = closure(requiredRunEvidence(s.chat.id, 'root', true));
  assert.equal(data.reviews[0].status, 'stale'); assert.equal(data.verification.current, false);
});

test('a fresh task and a foreign mutable contract cannot borrow previous closure facts', async () => {
  const s = await fixture(); await s.review(); await s.call(s.root, 'verify_task', { outputs: ['report.txt'] });
  saveContract(s.chat.id, { ...s.contract, runId: 'foreign', acceptance: ['unrelated'] });
  assert.equal(closure(requiredRunEvidence(s.chat.id, 'root', true)).verification.current, false);
  finishRun('root', 'completed');
  insertRun({ id: 'fresh', conversation_id: s.chat.id, status: 'running', workspace: s.temp.path, endpoint: 'test', model: 'test', started: Date.now() + 100 });
  bindRunToTask('fresh');
  assert.equal(requiredRunEvidence(s.chat.id, 'fresh', true), '');
  assert.equal(requiredRunEvidence('foreign-chat', 'root', true), '');
});

// Until 2026-11-12 a continued run had to inspect the source again on its own, whatever its earlier run had read
// ("its own source-inspection duty remains independently incomplete"). In the live run of that day each Continue
// meant rereading a 570-line page and viewing three unchanged images; the owner decided that what the main bot has
// read or written counts across its runs while the file has the same hash (docs/reports/LIVE-RUN-2026-11-12.md).
test('Continue can recall prior current findings, and the source the main bot inspected stands while the file is unchanged', async () => {
  const s = await fixture(); const review = await s.review({ id: 'prior-current-review' });
  await s.call(s.root, 'verify_task', { outputs: ['report.txt'] });
  const implementation = createConversation('Implementation', 'coder'), taskId = taskContext('root').taskId;
  insertRun({ id: 'implementation', conversation_id: implementation.id, status: 'running', workspace: s.temp.path, endpoint: 'test', model: 'test', started: Date.now() });
  bindRunToTask('implementation', { parentRunId: 'root' }); finishRun('implementation', 'completed');
  codingStore().prepare('INSERT INTO coding_tasks VALUES (?,?,?)').run(taskId, s.chat.id, '{}');
  db().prepare('INSERT INTO coding_workers VALUES (?,?,?,?)').run('implementation', taskId, 'root', 1);
  finishRun('root', 'stopped');
  insertRun({ id: 'continued', conversation_id: s.chat.id, status: 'running', workspace: s.temp.path, endpoint: 'test', model: 'test', started: Date.now() + 100 });
  bindRunToTask('continued', { resume: true });
  const data = closure(requiredRunEvidence(s.chat.id, 'continued', true));
  assert.equal(data.reviews[0].runId, review.run.id); assert.equal(data.reviews[0].status, 'current');
  assert.equal(data.reviews[0].messageId, review.handback.id);
  assert.equal(data.ownerSourceReview.phase, 'current', 'the main bot wrote and read this very version in its earlier run');
  assert.equal(data.verification.current, true);
  const recalled = await executeTool('history_recall', { query: data.reviews[0].messageId }, { conversationId: s.chat.id, runId: 'continued', workspace: s.temp.path });
  assert.match(recalled.result.text, /Important caveat/);
  // A change after that is nothing the main bot has seen: the inspection is due again, in the continued run too.
  writeFileSync(join(s.temp.path, 'report.txt'), 'A measured result, changed after the main bot last read it.');
  assert.equal(closure(requiredRunEvidence(s.chat.id, 'continued', true)).ownerSourceReview.phase, 'read');
});

test('all twelve declared review statuses fit the brief projection without silently dropping an obligation', async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `reviewer-${i}-` + 'x'.repeat(87));
  const s = await fixture({ reviewers: ids });
  for (const botId of ids) await s.review({ botId });
  await s.call(s.root, 'verify_task', { outputs: ['report.txt'] });
  const text = requiredRunEvidence(s.chat.id, 'root', true), data = closure(text);
  assert.equal(data.reviews.length, 12); assert.equal(data.reviewsComplete, true);
  assert.deepEqual(data.reviews.map(row => row.reviewer), ids);
  assert.ok(data.reviews.every(row => row.messageId && row.status === 'current'));
  assert.ok(text.length < 4000, `Maximum declared reviewer count stays bounded: ${text.length}`);
});
