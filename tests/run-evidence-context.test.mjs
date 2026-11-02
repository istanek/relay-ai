import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { addMessage, closeDb, createConversation, insertRun, listMessages } from '../lib/db.ts';
import { recordedRunEvidence, runEvidenceInstruction } from '../lib/runEvidenceContext.ts';
import { prepareMessages, estimateTokens } from '../lib/context.ts';
import { resolveEndpoint } from '../lib/provider.ts';
import { executeTool } from '../lib/tools.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const initial = { ...process.env }, cleanups = [];
afterEach(() => { closeDb(); for (const fn of cleanups.splice(0)) fn();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup()); useProvider('http://127.0.0.1:1/v1');
  const conversation = createConversation('Recorded evidence');
  for (const id of ['current','other']) insertRun({ id, conversation_id: conversation.id, status: 'running', workspace: temp.path, endpoint: 'test', model: 'test', started: Date.now(), ...(id === 'other' ? { status: 'completed' } : {}) });
  const call = (name, args, result, { runId = 'current', state = 'done', content } = {}) => {
    const callId = `call-${listMessages(conversation.id).length}`;
    const assistant = addMessage(conversation.id, 'assistant', content || '', { runId, toolCalls: JSON.stringify([{ id: callId, type: 'function', function: { name, arguments: JSON.stringify(args) } }]) });
    const tool = addMessage(conversation.id, 'tool', JSON.stringify(result), { runId, name, toolCallId: callId, state });
    return { assistant, tool };
  };
  return { temp, conversation, call, facts: () => recordedRunEvidence(listMessages(conversation.id), 'current') };
}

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
  const ledger = prepared.messages.find(m => typeof m.content === 'string' && m.content.includes('Recorded run evidence at compaction'));
  assert.ok(ledger); assert.match(ledger.content, /"total":0/); assert.match(ledger.content, /brand.md/);
  assert.equal(ledger.role,'user');
  assert.match(ledger.content, /"click":1/); assert.ok(ledger.content.includes(checked.tool.id));
  assert.ok(estimateTokens(prepared.messages) < 32768);
  assert.doesNotMatch(prepared.messages[0].content, /Recorded run evidence/);
  assert.deepEqual(listMessages(conversation.id), before, 'Projection never changes chat or stored memories');
  call('browser',{action:'click'},{changed:'3'});
  const next = await prepareMessages(conversation.id,13,cfg,temp.path);
  assert.equal(next.messages[0].content,prepared.messages[0].content,'System head stays fixed');
  assert.equal(next.messages.find(m=>typeof m.content==='string' && m.content.includes('Recorded run evidence at compaction')).content,ledger.content,'Snapshot remains byte-stable until another compaction');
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
