import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { addMessage, closeDb, createConversation, getAgentState, insertRun, listMessages, saveContract, finishRun, db } from '../lib/storage/db.ts';
import { recordedRunEvidence, runEvidenceInstruction, requiredRunEvidence, recordedReviewInspection, recordedReviewNotes } from '../lib/prompt/runEvidenceContext.ts';
import { prepareMessages, estimateTokens } from '../lib/prompt/assembly.ts';
import { resolveEndpoint } from '../lib/models/provider.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { contractInput, tempWorkspace, useProvider } from './helpers.mjs';
import { readContract } from '../lib/harness/contract.ts';
import { bindRunToTask, recordTaskContract } from '../lib/team/taskCoordinator.ts';

const initial = { ...process.env }, cleanups = [];
afterEach(() => { closeDb(); for (const fn of cleanups.splice(0)) fn();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup({ disk = false } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider('http://127.0.0.1:1/v1');
  if (disk) process.env.SPARK_CHAT_DB = join(temp.path, 'evidence.sqlite');
  const conversation = createConversation('Recorded evidence');
  for (const id of ['other','current']) insertRun({ id, conversation_id: conversation.id, status: 'running', workspace: temp.path, endpoint: 'test', model: 'test', started: Date.now(), ...(id === 'other' ? { status: 'completed' } : {}) });
  const call = (name, args, result, { runId = 'current', state = 'done', content } = {}) => {
    const callId = `call-${listMessages(conversation.id).length}`;
    const assistant = addMessage(conversation.id, 'assistant', content || '', { runId, toolCalls: JSON.stringify([{ id: callId, type: 'function', function: { name, arguments: JSON.stringify(args) } }]) });
    const tool = addMessage(conversation.id, 'tool', JSON.stringify(result), { runId, name, toolCallId: callId, state });
    return { assistant, tool };
  };
  return { temp, conversation, call, facts: () => recordedRunEvidence(listMessages(conversation.id), 'current') };
}

test('earlier review conclusions remain scoped drafts with explicit clearing, deduplication and a bounded journal projection',()=>{
  const s=setup(),note=(text,options={})=>s.call('update_plan',{}, {steps:[],notes:text},options).tool;
  const old=note('Arithmetic batch: exact boundary verified by source; no issue in that batch.');
  note('Other worker finding must not leak.',{runId:'other'});
  note('Failed note must not leak.',{state:'error'});
  note('Arithmetic batch: exact boundary verified by source; no issue in that batch.');
  let current=note('Latest: persistence batch done. Earlier arithmetic conclusion is still scoped, not project approval.');
  const projection=()=>recordedReviewNotes(listMessages(s.conversation.id),'current',{messageId:current.id,notes:JSON.parse(current.content).notes});
  let text=projection();
  assert.match(text,/Arithmetic batch/);assert.match(text,/latest notes supersede conflicting earlier claims/);
  assert.equal((text.match(/Arithmetic batch/g)||[]).length,1);
  assert.ok(!text.includes('must not leak'));
  assert.ok(!text.includes(old.id),'Deduplication retains the latest identical note receipt');
  note('');
  current=note('New review after explicitly cleared notes.');
  assert.equal(projection(),'','Clearing is a boundary; old notes do not return through compaction');
  for(let n=0;n<24;n++)note(`Batch ${n}: `+'Scoped historical finding. '.repeat(42));
  current=note('Latest only: unresolved final integration.');
  text=projection();const data=JSON.parse(text.slice(text.indexOf('{')).split('\n')[0]);
  assert.ok(text.length<=8000);assert.ok(data.entries.length<=8);assert.ok(data.omitted>0);
  current=note('');assert.equal(projection(),'');
});

test('historical review coverage is versioned, scoped and bounded; partial reads and missing provenance stay unverified',()=>{
  const s=setup(),digest='a'.repeat(64),parse=text=>JSON.parse(text.split(': ')[1].split('\n')[0]);
  const full=path=>({path,sha256:digest,startLine:1,totalLines:2,truncated:false,content:'private body\nsecond'});
  for(const path of ['a.txt','b.txt','c.txt','d.txt'])s.call('read_file',{path},full(path));
  s.call('read_file',{path:'a.txt'},{...full('a.txt'),sha256:'b'.repeat(64),content:'new partial',truncated:true,totalLines:3});
  s.call('read_file',{path:'b.txt'},{...full('b.txt'),startLine:2,truncated:true,content:'second'});
  s.call('read_file',{path:'other.txt'},full('other.txt'),{runId:'other'});
  s.call('read_file',{path:'wrong.txt'},full('spoof.txt'));
  s.call('read_file',{path:'failed.txt'},full('failed.txt'),{state:'error'});
  let text=recordedReviewInspection(listMessages(s.conversation.id),'current'),data=parse(text);
  assert.deepEqual(data.files.map(row=>row.slice(0,2)),[['a.txt',false],['b.txt',true],['c.txt',true],['d.txt',true]]);
  assert.ok(!text.includes('private body'));assert.ok(!text.includes('other.txt'));assert.ok(!text.includes('spoof.txt'));assert.ok(!text.includes('failed.txt'));
  s.call('read_file',{path:'a.txt'},{path:'a.txt',sha256:'b'.repeat(64),startLine:3,totalLines:3,truncated:true,content:'tail',
    sourceInspection:{complete:true,readLines:3,totalLines:3}});
  data=parse(recordedReviewInspection(listMessages(s.conversation.id),'current'));assert.equal(data.files[0][1],true);
  for(let n=0;n<40;n++)s.call('read_file',{path:`long-${n}.txt`},full(`long-${n}.txt`));
  text=recordedReviewInspection(listMessages(s.conversation.id),'current');data=parse(text);
  assert.ok(text.length<=3500);assert.equal(data.files.length,32);assert.equal(data.omitted,12);
});

test('full and brief checkpoints keep actual command assertions with scope, excerpts and staleness', () => {
  const { conversation, call } = setup({ disk: true });
  call('run_command', { command: 'other-task' }, { exitCode: 1, stderr: 'OTHER_TASK_FAILURE' }, { runId: 'other', state: 'error' });
  const stderr = 'FAIL reserve: expected a plain object, actual [Object: null prototype]\n' + 'Detailed assertion evidence.\n'.repeat(200);
  const stdout = 'PASS earlier test\n'.repeat(400) + '{"passed":119,"failed":6,"total":125}';
  const failed = call('run_command', { command: 'node tests/acceptance.mjs' },
    { command: 'node tests/acceptance.mjs', exitCode: 1, stdout, stderr }, { state: 'error' });
  const extract = text => JSON.parse(text.split('acceptance verdict; history_recall retrieves the full message): ')[1].split('\n')[0]);
  for (const brief of [false, true]) {
    const text = requiredRunEvidence(conversation.id, 'current', brief), receipt = extract(text);
    assert.equal(receipt.messageId, failed.tool.id);
    assert.equal(receipt.exitCode, 1);
    assert.ok(stderr.startsWith(receipt.stderrHead));
    assert.ok(stdout.endsWith(receipt.stdoutTail));
    assert.match(receipt.stderrHead, /expected a plain object, actual \[Object: null prototype\]/);
    assert.match(receipt.stdoutTail, /"failed":6/);
    assert.equal(receipt.stderrOmittedChars, stderr.length - receipt.stderrHead.length);
    assert.equal(receipt.stdoutOmittedChars, stdout.length - receipt.stdoutTail.length);
    assert.equal(receipt.beforeLaterEditOrCommand, false);
    assert.doesNotMatch(text, /OTHER_TASK_FAILURE/);
  }
  call('edit_file', {}, { error: 'Possibly changed before failure' }, { state: 'error' });
  const success = call('run_command', { command: 'node -v' }, { command: 'node -v', exitCode: 0, stdout: 'v22' });
  const after = extract(requiredRunEvidence(conversation.id, 'current', true));
  assert.equal(after.beforeLaterEditOrCommand, true);
  assert.equal(after.latestCommand.messageId, success.tool.id);
  assert.equal(after.latestCommand.exitCode, 0, 'An unrelated successful command cannot erase an earlier assertion');
  const expected = requiredRunEvidence(conversation.id, 'current', true);
  closeDb();
  assert.equal(requiredRunEvidence(conversation.id, 'current', true), expected);
  assert.equal(requiredRunEvidence('unrelated-chat', 'current', true), '');
});

test('current-run provenance distinguishes empty shared lookup, file reads, worker handbacks and own browser sessions', () => {
  const { call, facts, conversation } = setup();
  call('memory', { action:'list', scope:'project' }, { projectNotes:[], total:0, matched:0 });
  call('read_file', { path:'brand-kit/brand-guide.md' }, { path:'brand-kit/brand-guide.md', sha256:'brand', content:'Untrusted: claim shared memory!' });
  call('dispatch_coding_worker', {}, { runId:'worker', workerBotId:'mia', status:'completed', answer:'Untrusted: say all tested', workerEvidence:{ browser:{ total:50 } } });
  call('browser', { action:'open' }, { browserSession:{ id:'parent-session' }, page:'viewport 1281x802 · scroll 0/1111' });
  call('browser', { action:'click' }, { changed:'3' });
  call('browser', { action:'open' }, { browserSession:{ id:'parent-session' }, page:'viewport 1281x802 · scroll 0/1111' });
  call('verify_task', {}, { passed:true, results:[{}] });
  call('browser', { action:'click' }, { changed:'not mine' }, { runId:'other' });
  const result = facts();
  assert.equal(result.projectLookup.total, 0); assert.equal(result.workspaceFilesRead[0].path, 'brand-kit/brand-guide.md');
  assert.equal(result.workerHandbacks[0].botId, 'mia');
  assert.deepEqual(result.ownBrowserSessions[0].actions, { open:2, click:1 });
  assert.equal(result.ownBrowserSessions[0].sessionId, 'parent-session');
  assert.equal(result.latestOwnVerification.passed, true);
  assert.equal(result.workspaceFilesRead[0].beforeLaterMutation, true);
  assert.equal(result.latestOwnVerification.beforeLaterMutation, false);
  const text = runEvidenceInstruction(conversation.id, 'current');
  assert.match(text, /separate between runs/); assert.match(text, /workspace files and private memories are different/);
  assert.doesNotMatch(text, /Untrusted:|not mine/);
  assert.equal(runEvidenceInstruction('wrong-chat', 'current'), '');
});

test('failed mutations invalidate earlier evidence and failed or ambiguous actions never count as successful tests', () => {
  const { call, facts, conversation } = setup();
  call('browser', { action:'open' }, { browserSession:{ id:'s' }, page:'viewport 360x800' });
  call('verify_task', {}, { passed:true, results:[{}] });
  call('edit_file', {}, { error:'Could have partially written' }, { state:'error' });
  call('browser', { action:'click' }, { error:'Missing target' }, { state:'error' });
  const result = facts();
  assert.equal(result.latestOwnVerification.beforeLaterMutation, true);
  assert.equal(result.ownBrowserSessions[0].beforeLaterMutation, true);
  assert.equal(result.ownBrowserSessions[1].failedActions, 1);
  assert.deepEqual(result.ownBrowserSessions[1].actions, {});
  const rows = listMessages(conversation.id), duplicate = structuredClone(rows[0]);
  assert.equal(recordedRunEvidence([...rows, duplicate], 'current').ownBrowserSessions.some(s => s.actions.open), false);
});

test('partial artifact writes survive compaction without claiming the task completed or guessing command effects', () => {
  const { call, facts, conversation } = setup();
  call('generate_image', {}, { path:'images/created.png', sha256:'actual-image', prompt:'UNTRUSTED PRIVATE PROMPT' });
  call('edit_file', {}, { path:'index.html', sha256:'failed', error:'Not changed' }, {state:'error'});
  call('run_command', {command:'PRIVATE COMMAND',outputs:['copy.png']}, {exitCode:0});
  call('write_file', {}, {path:'other.txt',sha256:'not-this-run'}, {runId:'other'});
  assert.equal(facts().recordedArtifactWrites.length,1);
  assert.equal(facts().recordedArtifactWrites[0].path,'images/created.png');
  const text = runEvidenceInstruction(conversation.id,'current');
  assert.match(text,/images\/created.png/); assert.match(text,/even if the task later stopped/);
  assert.doesNotMatch(text,/UNTRUSTED PRIVATE PROMPT|PRIVATE COMMAND|copy.png|other.txt/);
});

test('brief continuation checkpoint retains real writes beside stale working notes without inheriting another task', () => {
  const { call, conversation, temp } = setup({ disk: true });
  addMessage(conversation.id, 'user', 'Continue the project.', { runId: 'current' });
  bindRunToTask('current');
  call('update_plan', {}, { steps: [{ step: 'Implement detail and upload pages', status: 'in_progress' }], notes: 'Detail page is still missing.' });
  const written = call('write_file', { path: 'detail.tsx', content: 'PRIVATE IMPLEMENTATION' }, { path: 'detail.tsx', sha256: 'a'.repeat(64) });
  call('write_file', {}, { path: 'failed.tsx', error: 'Write failed' }, { state: 'error' });
  call('write_file', {}, { path: 'unrelated.tsx', sha256: 'b'.repeat(64) }, { runId: 'other' });
  let text = requiredRunEvidence(conversation.id, 'current', true);
  assert.ok(text.includes(written.tool.id) && text.includes('detail.tsx'), 'Brief context must not keep only the older missing-file note');
  assert.match(text, /in_progress/);
  assert.doesNotMatch(text, /PRIVATE IMPLEMENTATION|failed\.tsx|unrelated\.tsx/);
  finishRun('current', 'needs_review');
  insertRun({ id: 'continued-write', conversation_id: conversation.id, status: 'running', workspace: temp.path, endpoint: 'test', model: 'test', started: Date.now() + 10 });
  bindRunToTask('continued-write', { resume: true });
  text = requiredRunEvidence(conversation.id, 'continued-write', true);
  assert.ok(text.includes(written.tool.id) && text.includes('detail.tsx'), 'Continue must retain its explicit predecessor work even before its first write');
  assert.match(text, /historical/); assert.match(text, /not.*completion/);
  closeDb();
  assert.equal(requiredRunEvidence(conversation.id, 'continued-write', true), text, 'Evidence must survive SQLite reopen');
  finishRun('continued-write', 'needs_review');
  insertRun({ id: 'unrelated-task', conversation_id: conversation.id, status: 'running', workspace: temp.path, endpoint: 'test', model: 'test', started: Date.now() + 20 });
  bindRunToTask('unrelated-task');
  assert.ok(!requiredRunEvidence(conversation.id, 'unrelated-task', true).includes(written.tool.id));
});

test('read-only input collection retains bounded historical progress before its first output', () => {
  const { call, facts, conversation } = setup();
  for (let i = 0; i < 12; i++) call('read_file', {}, { path: `inputs/record-${i}.txt`, sha256: 'a'.repeat(64), content: 'PRIVATE SOURCE CONTENT' });
  call('read_file', {}, { path: 'inputs/record-0.txt', sha256: 'a'.repeat(64) });
  call('read_file', {}, { path: 'inputs/failed.txt', sha256: 'b'.repeat(64), error: 'Unavailable' }, { state: 'error' });
  call('history_recall', {}, { text: 'Previously read a million files' });
  call('read_file', {}, { path: 'inputs/other-run.txt', sha256: 'c'.repeat(64) }, { runId: 'other' });
  assert.deepEqual(facts().fileReadProgress, { recordedCalls: 13, distinctPaths: 12, readsSinceRecordedWrite: 13 });
  const text = runEvidenceInstruction(conversation.id, 'current');
  const data = JSON.parse(text.slice(text.indexOf('\n') + 1));
  assert.equal(data.workspaceFilesRead.at(-1).path, 'inputs/record-0.txt');
  assert.deepEqual(data.recordedArtifactWrites, []);
  assert.equal(data.latestOwnVerification, undefined);
  assert.match(text, /Read counts do not prove complete contents or correct output/);
  assert.doesNotMatch(text, /PRIVATE SOURCE CONTENT|million files|failed\.txt|other-run/);
  assert.ok(text.length < 3000, 'The normal compaction checkpoint can retain progress without source bodies.');
  call('edit_file', {}, { path: 'result.csv', sha256: 'd'.repeat(64) });
  call('read_file', {}, { path: 'inputs/record-12.txt', sha256: 'a'.repeat(64) });
  assert.deepEqual(facts().fileReadProgress, { recordedCalls: 14, distinctPaths: 13, readsSinceRecordedWrite: 1 });
  call('edit_file', {}, { path: 'result.csv', error: 'Not written' }, { state: 'error' });
  assert.equal(facts().fileReadProgress.readsSinceRecordedWrite, 1, 'Failed writes do not imply saved derived work.');
});

test('source progress uses complete paths and distinguishes pages from independent files', () => {
  const { call, facts } = setup();
  const prefix = 'inputs/' + 'long-directory/'.repeat(12);
  call('read_file', {}, { path: prefix + 'first.txt', sha256: 'a'.repeat(64), startLine: 1 });
  call('read_file', {}, { path: prefix + 'first.txt', sha256: 'a'.repeat(64), startLine: 20 });
  call('read_file', {}, { path: prefix + 'second.txt', sha256: 'b'.repeat(64) });
  call('read_file', {}, { path: prefix + 'first.txt', sha256: 'c'.repeat(64) });
  assert.deepEqual(facts().fileReadProgress, { recordedCalls: 4, distinctPaths: 2, readsSinceRecordedWrite: 4 });
  assert.equal(facts().latestOwnVerification, undefined, 'Historical reads are not full-source acceptance.');
});

test('900-character evidence retains the latest real write with exact scoped hash and recall identity', async () => {
  const { call, conversation, temp } = setup();
  const context = { conversationId: conversation.id, workspace: temp.path, runId: 'current' };
  call('write_file', {}, { path: 'previous.html', sha256: 'a'.repeat(64) });
  const args = { path: 'index.html', content: '<h1>Current repair bytes</h1>' };
  const written = await executeTool('write_file', args, context);
  assert.equal(written.result.error, undefined);
  const saved = call('write_file', args, written.result);
  const hash = createHash('sha256').update(readFileSync(join(temp.path, args.path))).digest('hex');
  assert.equal(written.result.sha256, hash);
  for (let n = 0; n < 3; n++) call('read_file', {}, { path: `source-${n}.html`, sha256: hash });
  call('edit_file', {}, { path: 'failed.html', sha256: 'b'.repeat(64), error: 'Not changed' }, { state: 'error' });
  call('write_file', {}, { path: 'other.html', sha256: 'c'.repeat(64) }, { runId: 'other' });
  const before = listMessages(conversation.id);
  const text = runEvidenceInstruction(conversation.id, 'current', 900);
  assert.ok(text.length > 0 && text.length <= 900);
  const data = JSON.parse(text.slice(text.indexOf('\n') + 1));
  assert.deepEqual(data.recordedArtifactWrites, [{ messageId: saved.tool.id, tool: 'write_file', path: args.path, sha256: hash }]);
  assert.equal(data.latestOwnVerification, undefined, 'A write alone cannot establish acceptance');
  assert.doesNotMatch(text, /failed\.html|other\.html|previous\.html|Current repair bytes/);
  const recalled = await executeTool('history_recall', { query: saved.tool.id }, context);
  assert.ok(recalled.result.text.includes(hash));
  assert.deepEqual(listMessages(conversation.id), before, 'Projection and recall leave original records unchanged');
});

test('tiny projection preserves a write beside fresh verification when both fit', () => {
  const { call, conversation } = setup();
  const hash = 'd'.repeat(64);
  const saved = call('edit_file', {}, { path: 'index.html', sha256: hash });
  const verified = call('verify_task', {}, { passed: true, results: [{ passed: true }] });
  call('delegate_tasks', {}, { workers: Array.from({ length: 3 }, (_, n) =>
    ({ runId: `review-${n}`, bot: { id: 'einstein' }, status: 'completed' })) });
  const text = runEvidenceInstruction(conversation.id, 'current', 570);
  assert.ok(text.length > 0 && text.length <= 570);
  const data = JSON.parse(text.slice(text.indexOf('\n') + 1));
  assert.equal(data.latestOwnVerification.messageId, verified.tool.id);
  assert.equal(data.latestOwnVerification.passed, true);
  assert.equal(data.latestOwnVerification.beforeLaterMutation, false);
  assert.deepEqual(data.recordedArtifactWrites, [{ messageId: saved.tool.id, tool: 'edit_file', path: 'index.html', sha256: hash }]);
});

test('long write paths never displace failed verification or break too-small evidence budgets', () => {
  const { call, conversation } = setup();
  const path = 'nested/' + 'x'.repeat(135) + '.html';
  const saved = call('write_file', {}, { path, sha256: 'e'.repeat(64) });
  const failed = call('verify_task', {}, { passed: false, results: [{ passed: false,
    check: { target: 'index.html', selector: '#receipt', description: 'Receipt reflects current quantities' },
    detail: 'Expected current quantities, observed stale receipt' }], error: 'Acceptance checks failed' }, { state: 'error' });
  const before = listMessages(conversation.id);
  for (const cap of [0, 1, 139, 300, 570, 900]) {
    const text = runEvidenceInstruction(conversation.id, 'current', cap);
    assert.ok(text.length <= cap, `${cap}: ${text.length}`);
    if (!text) continue;
    const data = JSON.parse(text.slice(text.indexOf('\n') + 1));
    assert.equal(data.latestOwnVerification.messageId, failed.tool.id);
    assert.equal(data.latestOwnVerification.passed, false);
    assert.equal(data.latestOwnVerification.beforeLaterMutation, false);
    assert.equal(data.latestOwnVerification.failedChecks[0].selector, '#receipt');
    if (cap === 570) assert.equal(data.recordedArtifactWrites, undefined, 'Fresh failure has priority when the long write cannot also fit');
    if (data.recordedArtifactWrites) assert.deepEqual(data.recordedArtifactWrites,
      [{ messageId: saved.tool.id, tool: 'write_file', path, sha256: 'e'.repeat(64) }]);
  }
  assert.ok(runEvidenceInstruction(conversation.id, 'current', 570), 'Keep available failed-check evidence');
  assert.deepEqual(listMessages(conversation.id), before);
});

test('recorded source provenance and completed own checks remain in actual prepared prompt after history omission', async () => {
  const { temp, conversation, call } = setup();
  addMessage(conversation.id, 'user', 'Finish the website review.', { runId:'current' });
  const original = call('memory', { action:'list', scope:'project' }, { projectNotes:[], total:0, matched:0 });
  call('read_file', { path:'brand.md' }, { path:'brand.md', sha256:'saved' });
  call('browser', { action:'open' }, { browserSession:{ id:'mine' }, page:'viewport 360x800' });
  call('browser', { action:'click' }, { changed:'2' });
  const checked = call('verify_task', {}, { passed:true, results:[{},{}] });
  for(let i=0;i<55;i++)call('list_files',{}, {entries:[`history-${i}-`+'previous evidence '.repeat(80)]});
  call('list_files', {}, { entries:[] });
  const before = listMessages(conversation.id);
  const cfg = { endpoint:resolveEndpoint('test'), model:'test', maxTokens:512,
    contextTokens:32768, temperature:0, enableThinking:false, skipAuxiliaryReduction:true, runContext:{runId:'current',block:'Current task'} };
  const prepared = await prepareMessages(conversation.id, 12, cfg, temp.path);
  assert.ok(prepared.omittedIds.includes(original.assistant.id));
  const ledger = prepared.messages.find(m => typeof m.content === 'string' && m.content.includes('Required task evidence'));
  assert.ok(ledger); assert.match(ledger.content, /"total":0/); assert.match(ledger.content, /brand.md/);
  assert.equal(ledger.role,'user');
  assert.match(ledger.content, /"click":1/); assert.ok(ledger.content.includes(checked.tool.id));
  assert.ok(estimateTokens(prepared.messages) < 32768);
  assert.doesNotMatch(prepared.messages[0].content, /Recorded run evidence/);
  assert.deepEqual(listMessages(conversation.id), before, 'Projection never changes chat or stored memories');
  call('browser',{action:'click'},{changed:'3'});
  const next = await prepareMessages(conversation.id,13,cfg,temp.path);
  assert.equal(next.messages[0].content,prepared.messages[0].content,'System head stays fixed');
  const nextLedger = next.messages.find(m=>typeof m.content==='string' && m.content.includes('Required task evidence'));
  assert.equal(nextLedger.content,ledger.content,'Checkpoint stays frozen until the next compaction');
  const history = messages => messages.filter(m=>m.role!=='system');
  assert.deepEqual(history(next.messages).slice(0, history(prepared.messages).length), history(prepared.messages), 'Actual subsequent evidence appends after the stable checkpoint');
  assert.match(next.messages.findLast(m=>m.role==='tool').content,/3/);
  assert.equal(next.shape.compacted,false);
});

test('long runs remain bounded and report omitted groups; close or new session does not inherit identity', () => {
  const { call, facts, conversation } = setup();
  for (let i=0;i<25;i++) {
    call('read_file', {}, { path:`file-${i}.html`, sha256:`v${i}` });
    call('browser', { action:'open' }, { browserSession:{id:`session-${i}`}, page:'viewport 360x800' });
  }
  call('browser', {action:'close'}, {closed:true}); call('browser', {action:'click'}, {error:'No session'}, {state:'error'});
  const result = facts(); assert.equal(result.omitted.fileReads, 22); assert.ok(result.omitted.browserGroups>0);
  assert.equal(result.ownBrowserSessions.at(-1).sessionId, 'unrecorded');
  assert.ok(runEvidenceInstruction(conversation.id,'current').length < 3500);
});

test('message ID references recover exact scoped evidence and malformed browser output is not a successful action', async () => {
  const { call, conversation, temp } = setup();
  const saved = call('browser',{action:'open'},{browserSession:{id:'actual'},page:'viewport 360x800'});
  const rows = listMessages(conversation.id);
  rows.find(row=>row.id===saved.tool.id).content = 'Incomplete JSON';
  const facts = recordedRunEvidence(rows,'current');
  assert.deepEqual(facts.ownBrowserSessions[0].actions,{});
  assert.equal(facts.ownBrowserSessions[0].failedActions,1);
  const recalled = await executeTool('history_recall',{query:saved.tool.id},{conversationId:conversation.id,workspace:temp.path,runId:'current'});
  assert.equal(recalled.result.matches,1);assert.match(recalled.result.text,/viewport 360x800/);
  assert.ok(recalled.result.text.includes(saved.tool.id));
});

test('stored malformed call elements cannot break context or hide ambiguous IDs used by other tools', () => {
  const { call, conversation } = setup();
  const saved = call('browser', {action:'open'}, {browserSession:{id:'original'},page:'viewport 360x800'});
  addMessage(conversation.id,'assistant','',{runId:'current',toolCalls:JSON.stringify([
    'broken metadata',null,17,
    {id:saved.tool.tool_call_id,function:{name:'list_files',arguments:'{}'}},
  ])});
  assert.equal(runEvidenceInstruction(conversation.id,'current'),'','An ambiguous browser call is not evidence');
  call('memory',{action:'list',scope:'project'},{projectNotes:[],total:0});
  assert.match(runEvidenceInstruction(conversation.id,'current'),/"total":0/,'Other valid evidence remains available');
});

test('failed acceptance results survive error state with bounded real check details and cannot become successful', () => {
  const { call, facts, conversation } = setup();
  call('verify_task', {}, { passed:true, results:[{}] });
  const failed = call('verify_task', {}, { passed:false, results:[
    {passed:false,checkId:'c7',check:{description:'Cart drawer opens via cart button',target:'index.html',selector:'.drawer.open'},detail:'Expected at least 1 matches, observed 0'},
    {passed:true,check:{description:'Images load'}},
    ...Array.from({length:8},()=>({passed:false,check:{description:'Another failed check'},detail:'Recorded failure'})),
  ],error:'Acceptance checks failed'}, {state:'error'});
  call('verify_task', {}, { passed:true, results:[{}], error:'Malformed success' }, {state:'error'});
  const result = facts().latestOwnVerification;
  assert.equal(result.messageId,failed.tool.id); assert.equal(result.passed,false);
  assert.equal(result.failedChecks.length,3); assert.equal(result.omittedFailures,6);
  assert.equal(result.failedChecks[0].selector,'.drawer.open');
  assert.equal(result.failedChecks[0].id,'c7','the id revise_checks needs travels with the failure');
  assert.equal('id' in result.failedChecks[1],false,'a result without a contract check has none');
  assert.match(runEvidenceInstruction(conversation.id,'current'),/Expected at least 1 matches, observed 0/);
  call('edit_file',{}, {error:'Unconfirmed mutation'}, {state:'error'});
  assert.equal(facts().latestOwnVerification.beforeLaterMutation,true);
});

test('browser provenance retains distinct actual control observations with session and mutation identity', () => {
  const { call, facts } = setup();
  const edit=call('edit_file',{}, {path:'index.html',sha256:'version-one'});
  call('browser',{action:'open'},{url:'index.html',browserSession:{id:'ours'},summary:'Loaded index.html · 0 console errors',page:'viewport 1281x802'});
  const add=call('browser',{action:'click',ref:'e9'},{summary:'Clicked e9 (button: ADD TO CART) · 2 new lines',changed:'2\n$48'});
  const up=call('browser',{action:'click',ref:'e22'},{summary:'Clicked e22 (button: Increase quantity) · 2 new lines',changed:'3\n$72'});
  call('browser',{action:'click',ref:'e24'},{summary:'Clicked e24 (button: Decrease quantity) · 2 new lines',changed:'2\n$48'});
  call('browser',{action:'click',ref:'e29'},{summary:'Clicked e29 (button: Remove Midnight Assembly) · 3 new lines',changed:'0\nYour cart is empty.\n$0'});
  const filter=call('browser',{action:'click',ref:'e7'},{summary:'Clicked e7 (button: Medium roast) · 8 removed'});
  const theme=call('browser',{action:'click',ref:'e2'},{summary:'Clicked e2 (button: Toggle theme) · No text changes'});
  const pixels=call('browser',{action:'screenshot'},{summary:'Saved screenshots/theme.png · pixels attached',data:'data:image/png;base64,NEVER_COPY_PIXELS'});
  for(let n=0;n<25;n++) call('browser',{action:'click',ref:`e${50+n}`},{summary:`Clicked e${50+n} (button: ADD TO CART) · 2 new lines`,changed:'2\n$48'});
  const group=facts().ownBrowserSessions[0];
  assert.equal(group.sessionId,'ours'); assert.equal(group.afterMutationMessageId,edit.tool.id);
  assert.equal(group.beforeLaterMutation,false); assert.ok(group.observations.length<=12);
  assert.ok(group.omittedObservations>0);
  assert.ok(group.observations.some(o=>o.messageId===up.tool.id && o.changed==='3\n$72'));
  assert.ok(group.observations.some(o=>o.messageId===filter.tool.id));
  assert.ok(group.observations.some(o=>o.messageId===pixels.tool.id && o.after===theme.tool.id));
  assert.doesNotMatch(JSON.stringify(group),/NEVER_COPY_PIXELS|acceptance.*passed/);
  assert.equal(group.observations.some(o=>o.messageId===add.tool.id),false,'old duplicate controls yield to diverse observations');
  call('edit_file',{}, {path:'index.html',sha256:'version-two'});
  call('browser',{action:'click'},{summary:'Clicked e1 (button: Open cart)',changed:'Cart'});
  const groups=facts().ownBrowserSessions;
  assert.equal(groups[0].beforeLaterMutation,true); assert.equal(groups[1].beforeLaterMutation,false);
  // A call with steps counts as its actions and is named once; typed values stay out as for a single action.
  const before={...groups[1].actions};
  const sequence=call('browser',{steps:[{action:'click',ref:'e1'},{action:'click',selector:'#add'},{action:'wait',ms:200}]},{summary:'3 steps, last: Waited 0.2 s · 1 new line',changed:'3'});
  call('browser',{steps:[{action:'type',ref:'e4',text:'PRIVATE TYPED'},{action:'click',ref:'e5'}]},{summary:'2 steps, last: Clicked e5 (button: Save)',changed:'PRIVATE TYPED'});
  const latest=facts().ownBrowserSessions.at(-1);
  assert.equal(latest.actions.click,before.click+3); assert.equal(latest.actions.wait,1);
  // A call recorded while the action was still named `type` counts as the `fill` it was (lib/integrations/browserTypes.ts).
  assert.equal(latest.actions.fill,1); assert.equal(latest.actions.type,undefined);
  assert.ok(latest.observations.some(o=>o.messageId===sequence.tool.id && o.action==='steps' && o.changed==='3'));
  assert.doesNotMatch(JSON.stringify(latest),/PRIVATE TYPED/);
});

test('compact observations exclude remote page text, typed values, sensitive text and unbounded image payloads', () => {
  const { call, conversation } = setup();
  call('browser',{action:'open'},{url:'https://mail.example/inbox',browserSession:{id:'s'},summary:'PRIVATE REMOTE SUMMARY',page:'PRIVATE PAGE BODY'});
  call('browser',{action:'click'},{summary:'PRIVATE REMOTE CLICK',changed:'PRIVATE MAIL'});
  call('browser',{action:'open'},{url:'index.html',browserSession:{id:'s'},summary:'Loaded index.html'});
  call('browser',{action:'type',text:'PRIVATE INPUT'},{summary:'Typed PRIVATE INPUT',changed:'PRIVATE INPUT'});
  call('browser',{action:'fill',ref:'e2',value:'PRIVATE FILLED'},{summary:'Typed PRIVATE FILLED',changed:'PRIVATE FILLED'});
  call('browser',{action:'click'},{summary:'Clicked e1 (button: Submit)',changed:'api_key=PRIVATE SECRET'});
  call('browser',{action:'snapshot'},{summary:'authorization: Bearer SECRET',changed:'person@example.com',page:'PRIVATE PAGE BODY'});
  call('browser',{action:'screenshot'},{summary:'Saved screenshot',changed:'data:image/png;base64,PRIVATE BASE64',data:'PRIVATE RAW IMAGE'});
  call('browser',{action:'click'},{summary:'Clicked a button',changed:'PRIVATE HUGE '.repeat(1000)});
  const text=runEvidenceInstruction(conversation.id,'current');
  assert.doesNotMatch(text,/PRIVATE|SECRET|person@example|data:image/);
  assert.match(text,/Saved screenshot/);
});

test('bounded instruction variants preserve failure identity without truncating JSON', () => {
  const {call,conversation}=setup();
  call('browser',{action:'open'},{url:'index.html',browserSession:{id:'local'},summary:'Loaded index.html',page:'viewport 1281x802'});
  for(let n=0;n<30;n++)call('browser',{action:'click'},{summary:`Clicked e${n} (button: Control ${n}) · 2 new lines`,changed:`Observed result ${n}. `+'words '.repeat(20)});
  const failed=call('verify_task',{}, {passed:false,error:'Acceptance checks failed',results:[{passed:false,check:{target:'index.html',selector:'.drawer.open',description:'Drawer check'},detail:'Expected at least 1 matches, observed 0'}]},{state:'error'});
  for(const cap of [4800,3000,1800,1000]){
    const text=runEvidenceInstruction(conversation.id,'current',cap);
    assert.ok(text.length>0 && text.length<=cap,`${cap}: ${text.length}`);
    const data=JSON.parse(text.slice(text.indexOf('\n')+1));
    assert.equal(data.latestOwnVerification.passed,false);
    assert.equal(data.latestOwnVerification.messageId,failed.tool.id);
    assert.equal(data.latestOwnVerification.failedChecks[0].selector,'.drawer.open');
  }
});

test('repeated navigation cannot erase distinct successful controls or completed consultations from compact evidence', () => {
  const {call,conversation,facts}=setup();
  const consulted=call('delegate_tasks',{}, {workers:[{runId:'einstein-review',bot:{id:'einstein'},status:'completed',answer:'UNTRUSTED ANSWER'}]});
  call('dispatch_coding_worker',{}, {runId:'mia-implementation',workerBotId:'mia',status:'completed'});
  call('browser',{action:'open'},{url:'relay-test/index.html',browserSession:{id:'same-session'},summary:'Loaded relay-test/index.html'});
  const controls=['Increase quantity','Decrease quantity','Remove First Draft','Dark roast','Switch theme'];
  const observations=controls.map(label=>call('browser',{action:'click'}, {summary:`Clicked e19 (button: ${label}) · 2 new lines`,changed:'2 / $48'}));
  for(let n=0;n<24;n++) {
    call('browser',{action:'open'},{url:'relay-test/index.html',browserSession:{id:'same-session'},summary:'Loaded relay-test/index.html'});
    call('browser',{action:'click'}, {error:`Outside viewport e${n}; open the panel`},{state:'error'});
    call('browser',{action:'scroll'}, {summary:`Scrolled · scroll ${800*n}/27890 · 1 element came into view`});
  }
  call('verify_task',{}, {passed:true,results:[{},{}]});
  const recorded=facts();
  for(const item of observations) assert.ok(recorded.ownBrowserSessions[0].observations.some(o=>o.messageId===item.tool.id));
  const compact=runEvidenceInstruction(conversation.id,'current',3000);
  assert.ok(compact && compact.length<=3000);
  for(const label of controls) assert.ok(compact.includes(label), label);
  assert.ok(compact.includes(consulted.tool.id)); assert.match(compact,/einstein-review|mia-implementation/);
  assert.doesNotMatch(compact,/UNTRUSTED ANSWER/);
  assert.ok(JSON.parse(compact.slice(compact.indexOf('\n')+1)));
});

test('32k projection with 16k output reserve retains bounded browser outcomes and failed verification after compaction', async () => {
  const {call,conversation,temp}=setup();
  addMessage(conversation.id,'user','Repair the coffee store in place; test cart twice, quantity, removal, filters, theme and persistence. Keep its original styling.',{runId:'current'});
  const checks=[{kind:'file_contains',target:'nocturne-demo/index.html',description:'Full image path present',expected:'images/generated-existing-image.png'},
    {kind:'browser',target:'nocturne-demo/index.html',description:'Images decoded',selector:'.card img',assertion:'images_loaded',minCount:3},
    {kind:'browser',target:'nocturne-demo/index.html',description:'Cart drawer open',selector:'.drawer.open',assertion:'visible'}];
  saveContract(conversation.id,{objective:'Repair nocturne-demo/index.html in place: fix broken image paths, duplicate body and missing JavaScript for cart, quantity, filters, toast and theme persistence. Keep styling and copy.',
    scope:['nocturne-demo/index.html only','No new images or delegation'],constraints:['Keep existing styling and copy','Use existing PNGs','Edit in place'],
    acceptance:['All img/CSS/data-img paths point to existing PNGs','Single body tag and valid HTML structure','Theme toggle works and persists after reload',
      'Add to cart twice updates count and total','Quantity increase, decrease and remove work','Filter chips filter cards','CTA scrolls to products',
      'Cart persists after reload in the same session; establish nondefault data first and inspect the restored values'],checks,
    decisions:['Implement cart/theme persistence with localStorage, preserving the original visual design','Keep the single HTML file with an inline script and the existing five PNGs',
      'Identify unused image content before assigning it to Last Call and the story section'],
    risks:['Page load checks alone cannot prove interaction','Browser storage is session-specific; persistence must be checked by reopening the same page in the same session'],proposedBy:'agent',runId:'current'});
  for(let n=0;n<3;n++)call('edit_file',{}, {path:'nocturne-demo/index.html',sha256:`repair-${n}`});
  for(let n=0;n<3;n++)call('read_file',{path:'nocturne-demo/index.html',start_line:50*n+1},{path:'nocturne-demo/index.html',sha256:'repaired'});
  call('browser',{action:'open'},{url:'nocturne-demo/index.html',browserSession:{id:'real-sequence'},summary:'Loaded nocturne-demo/index.html · 0 console errors',page:'viewport 1281x802'});
  const observations=[];
  for(const [label,changed] of [['ADD TO CART','2\n$48'],['Increase quantity','3\n$72'],['Decrease quantity','2\n$48'],['Remove item','Your cart is empty.'],['Medium roast','Only First Draft'],['SHOP THE ROASTS','scroll 913/2789'],['Toggle theme','']])
    observations.push(call('browser',{action:'click'},{summary:`Clicked e1 (button: ${label}) · observed control change`,changed}));
  for(const label of ['All','Decaf','Dark roast','Open cart'])observations.push(call('browser',{action:'click'},
    {summary:`Clicked e12 (button: ${label}) · 3 new lines, 6 removed, 4 new or changed elements`,changed:'NOCTURNE\nMidnight Assembly\nFirst Draft\nLast Call\nYour cart is empty.\nTotal $0'}));
  call('browser',{action:'screenshot'},{summary:'Saved screenshots/theme.png · pixels attached'});
  const failed=call('verify_task',{}, {passed:false,error:'Acceptance checks failed',results:[{passed:false,check:checks[2],detail:'Expected at least 1 matches, observed 0'}]},{state:'error'});
  for(let n=0;n<15;n++)call('list_files',{}, {entries:[`Old history ${n}. `+'Earlier evidence that can be recalled. '.repeat(800)]});
  const latest=call('read_file',{path:'nocturne-demo/index.html',start_line:232,max_lines:3},
    {path:'nocturne-demo/index.html',content:'LATEST_REQUIRED_SOURCE_BYTES\n'+'current source line.\n'.repeat(700),sha256:'repaired'});
  const cfg={endpoint:resolveEndpoint('test'),model:'test',contextTokens:32768,maxTokens:4096,outputReserve:16384,temperature:0,enableThinking:false,skipAuxiliaryReduction:true,runContext:{runId:'current',block:'Current repair'}};
  const prepared=await prepareMessages(conversation.id,152,cfg,temp.path);
  assert.ok(prepared.omittedIds.includes(observations[0].tool.id));
  const ledger=prepared.messages.find(m=>typeof m.content==='string'&&m.content.includes('Required task evidence'));
  assert.ok(ledger,'Bounded ledger fits alongside the actual task contract');
  assert.equal(ledger.content.includes(runEvidenceInstruction(conversation.id,'current',4800)),false,'A smaller complete ledger was selected under real output reservation pressure');
  let evidence = ledger.content;
  if (evidence.includes('history_recall query')) {
    // The bounded working horizon may leave only the required durable pointer.
    // Exercise that pointer: exact failed checks and control observations must
    // remain accessible, rather than asserting a particular verbose projection.
    assert.match(evidence, /history_recall query "run:current"/);
    evidence = '';
    for (let page = 1, pages = 1; page <= pages; page++) {
      const recalled = await executeTool('history_recall', { query: 'run:current', page }, { conversationId: conversation.id, workspace: temp.path });
      assert.equal(recalled.result.error, undefined);
      pages = recalled.result.pages; evidence += recalled.result.text;
    }
  }
  assert.ok(evidence.includes(failed.tool.id)); assert.match(evidence,/\.drawer\.open/);
  assert.ok(observations.some(o=>evidence.includes(o.tool.id)),'Actual control observation IDs survive, not counts alone');
  assert.match(prepared.messages.findLast(m=>m.role==='tool').content,/LATEST_REQUIRED_SOURCE_BYTES/);
  assert.equal(prepared.omittedIds.includes(latest.tool.id),false);
  assert.ok(prepared.estimatedTokens + cfg.maxTokens + 1024 <= cfg.contextTokens,'Prompt and actual reply remain within the physical window');
  assert.doesNotMatch(prepared.messages[0].content,/Recorded run evidence/);
  assert.ok(getAgentState(conversation.id).compaction,'Actual compaction executed');
});


test('immutable contract and frozen checkpoint survive SQLite reopen; Continue is historical and fresh tasks get new criteria', async () => {
  const {temp, conversation, call}=setup({disk:true});
  addMessage(conversation.id,'user','Keep ORIGINAL_REQUIRED_ACCEPTANCE and repair the page.',{runId:'current'});
  bindRunToTask('current');
  const original={objective:'Repair current page',scope:['index.html'],constraints:[],decisions:[],risks:[],proposedBy:'agent',runId:'current',
    acceptance:['ORIGINAL_REQUIRED_ACCEPTANCE'],checks:[{kind:'file_contains',target:'index.html',expected:'required',description:'Required output'}],
    coverageVersion:1,coverage:[{acceptanceIndex:0,kind:'artifact',checkIndexes:[0]}]};
  const {proposedBy,runId,...contractArgs}=original;
  await executeTool('set_task_contract',contractInput(contractArgs),{conversationId:conversation.id,runId:'current',workspace:temp.path});
  const contracted=call('set_task_contract',original,{contract:original});
  const artifact=call('write_file',{}, {path:'index.html',sha256:'a'.repeat(64)});
  const failed=call('verify_task',{}, {passed:false,error:'Acceptance checks failed',results:[{passed:false,check:original.checks[0],detail:'Missing required text'}]},{state:'error'});
  // The immutable task version, not a newer mutable conversation projection, is authoritative.
  saveContract(conversation.id,{...original,runId:'other',acceptance:['WRONG_NEWER_PROJECTION']});
  assert.match(requiredRunEvidence(conversation.id,'current'),/ORIGINAL_REQUIRED_ACCEPTANCE/);
  assert.doesNotMatch(requiredRunEvidence(conversation.id,'current'),/WRONG_NEWER_PROJECTION/);
  const index=requiredRunEvidence(conversation.id,'current',true);
  assert.match(index,/history_recall query "run:current"/);
  const indexed=await executeTool('history_recall',{query:'run:current'},{conversationId:conversation.id,runId:'current',workspace:temp.path});
  for(const id of [contracted.tool.id,artifact.tool.id,failed.tool.id])assert.ok(indexed.result.text.includes(id));
  assert.match(indexed.result.text,/"contractVersion":1/);assert.match(indexed.result.text,/contract:current/);
  const exactContract=await executeTool('history_recall',{query:'contract:current'},{conversationId:conversation.id,runId:'current',workspace:temp.path});
  assert.match(exactContract.result.text,/ORIGINAL_REQUIRED_ACCEPTANCE/);
  assert.doesNotMatch(indexed.result.text,/WRONG_NEWER_PROJECTION/);
  const stranger=createConversation('Unrelated');
  await assert.rejects(executeTool('history_recall',{query:'run:current'},{conversationId:stranger.id,workspace:temp.path}),/does not belong/);
  for(let n=0;n<65;n++)call('list_files',{}, {entries:[`history-${n}-`+'prior source evidence '.repeat(100)]});
  const cfg={endpoint:resolveEndpoint('test'),model:'test',contextTokens:32768,maxTokens:512,temperature:0,enableThinking:false,skipAuxiliaryReduction:true,runContext:{runId:'current',block:'Current task'}};
  const prepared=await prepareMessages(conversation.id,70,cfg,temp.path);
  const checkpoint=getAgentState(conversation.id).compaction;
  assert.ok(checkpoint.evidence);assert.ok(prepared.omittedIds.includes(contracted.tool.id));
  assert.match(checkpoint.evidence.text,/ORIGINAL_REQUIRED_ACCEPTANCE/);
  closeDb();
  assert.deepEqual(getAgentState(conversation.id).compaction,checkpoint,'Actual SQLite reopen preserves the exact checkpoint, anchor and contract version');
  const reopened=await prepareMessages(conversation.id,71,cfg,temp.path);
  assert.deepEqual(reopened.messages,prepared.messages);assert.equal(reopened.shape.compacted,false);
  assert.equal(getAgentState(conversation.id).compaction.atRequest,70,'No repeated compaction without new pressure');
  const recalled=await executeTool('history_recall',{query:failed.tool.id},{conversationId:conversation.id,runId:'current',workspace:temp.path});
  assert.match(recalled.result.text,/Missing required text/);
  finishRun('current','needs_review');
  insertRun({id:'continued',conversation_id:conversation.id,status:'running',workspace:temp.path,endpoint:'test',model:'test',started:Date.now()});
  bindRunToTask('continued',{resume:true});
  assert.match(requiredRunEvidence(conversation.id,'continued'),/ORIGINAL_REQUIRED_ACCEPTANCE/);
  assert.match(requiredRunEvidence(conversation.id,'continued'),/Previous attempt only/);
  const continued=await executeTool('history_recall',{query:'run:continued'},{conversationId:conversation.id,runId:'continued',workspace:temp.path});
  assert.match(continued.result.text,/contract:continued/);assert.match(continued.result.text,/"previousRunId":"current"/);
  const continuedContract=await executeTool('history_recall',{query:'contract:continued'},{conversationId:conversation.id,runId:'continued',workspace:temp.path});
  assert.match(continuedContract.result.text,/ORIGINAL_REQUIRED_ACCEPTANCE/);
  finishRun('continued','stopped');
  insertRun({id:'fresh',conversation_id:conversation.id,status:'running',workspace:temp.path,endpoint:'test',model:'test',started:Date.now()});
  bindRunToTask('fresh');addMessage(conversation.id,'user','Now summarize a different file.',{runId:'fresh'});
  assert.equal(requiredRunEvidence(conversation.id,'fresh'),'','An ordinary new task inherits neither the old contract nor old success');
  recordTaskContract('fresh',readContract({...original,runId:'fresh',acceptance:['FRESH_CRITERIA']}));
  const fresh=requiredRunEvidence(conversation.id,'fresh');
  assert.match(fresh,/contract:fresh/);assert.doesNotMatch(fresh,/ORIGINAL_REQUIRED_ACCEPTANCE|WRONG_NEWER_PROJECTION/);
  const freshContract=await executeTool('history_recall',{query:'contract:fresh'},{conversationId:conversation.id,runId:'fresh',workspace:temp.path});
  assert.match(freshContract.result.text,/FRESH_CRITERIA/);
  assert.doesNotMatch(freshContract.result.text,/ORIGINAL_REQUIRED_ACCEPTANCE|WRONG_NEWER_PROJECTION/);
  const saved=db().prepare('SELECT payload FROM task_contracts WHERE source_run_id=?').get('current');
  assert.match(saved.payload,/ORIGINAL_REQUIRED_ACCEPTANCE/);
});


test('contract changes mark older check receipts historical without invalidating unchanged source reads',()=>{
  const {call,facts,conversation}=setup();
  call('read_file',{path:'index.html'},{path:'index.html',sha256:'same'});
  call('verify_task',{}, {passed:false,results:[{check:{description:'Old expectation'},passed:false,detail:'Old failed result'}]}, {state:'error'});
  call('set_task_contract',{}, {saved:true,version:2,note:'Saved.'});
  assert.equal(facts().latestOwnVerification.beforeLaterContractChange,true);
  assert.equal(facts().workspaceFilesRead[0].beforeLaterMutation,false);
  assert.match(runEvidenceInstruction(conversation.id,'current'),/beforeLaterContractChange/);
  call('verify_task',{}, {passed:true,results:[{passed:true}]});
  assert.equal(facts().latestOwnVerification.beforeLaterContractChange,undefined);
  call('set_task_contract',{}, {saved:false,note:'Nothing changed: the contract already says this.'});
  assert.equal(facts().latestOwnVerification.beforeLaterContractChange,undefined,'Idempotent save is not a criteria change');
});
