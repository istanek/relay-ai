import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { addMessage, closeDb, createConversation, getAgentState, insertRun, listMessages, saveContract } from '../lib/db.ts';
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

test('failed acceptance results survive error state with bounded real check details and cannot become successful', () => {
  const { call, facts, conversation } = setup();
  call('verify_task', {}, { passed:true, results:[{}] });
  const failed = call('verify_task', {}, { passed:false, results:[
    {passed:false,check:{description:'Cart drawer opens via cart button',target:'index.html',selector:'.drawer.open'},detail:'Expected at least 1 matches, observed 0'},
    {passed:true,check:{description:'Images load'}},
    ...Array.from({length:8},()=>({passed:false,check:{description:'Another failed check'},detail:'Recorded failure'})),
  ],error:'Acceptance checks failed'}, {state:'error'});
  call('verify_task', {}, { passed:true, results:[{}], error:'Malformed success' }, {state:'error'});
  const result = facts().latestOwnVerification;
  assert.equal(result.messageId,failed.tool.id); assert.equal(result.passed,false);
  assert.equal(result.failedChecks.length,3); assert.equal(result.omittedFailures,6);
  assert.equal(result.failedChecks[0].selector,'.drawer.open');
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
});

test('compact observations exclude remote page text, typed values, sensitive text and unbounded image payloads', () => {
  const { call, conversation } = setup();
  call('browser',{action:'open'},{url:'https://mail.example/inbox',browserSession:{id:'s'},summary:'PRIVATE REMOTE SUMMARY',page:'PRIVATE PAGE BODY'});
  call('browser',{action:'click'},{summary:'PRIVATE REMOTE CLICK',changed:'PRIVATE MAIL'});
  call('browser',{action:'open'},{url:'index.html',browserSession:{id:'s'},summary:'Loaded index.html'});
  call('browser',{action:'type',text:'PRIVATE INPUT'},{summary:'Typed PRIVATE INPUT',changed:'PRIVATE INPUT'});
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
  const ledger=prepared.messages.find(m=>typeof m.content==='string'&&m.content.includes('Recorded run evidence at compaction'));
  assert.ok(ledger,'Bounded ledger fits alongside the actual task contract');
  assert.equal(ledger.content.includes(runEvidenceInstruction(conversation.id,'current',4800)),false,'A smaller complete ledger was selected under real output reservation pressure');
  assert.ok(ledger.content.includes(failed.tool.id)); assert.match(ledger.content,/\.drawer\.open/);
  assert.ok(observations.some(o=>ledger.content.includes(o.tool.id)),'Actual control observation IDs survive, not counts alone');
  assert.match(prepared.messages.findLast(m=>m.role==='tool').content,/LATEST_REQUIRED_SOURCE_BYTES/);
  assert.equal(prepared.omittedIds.includes(latest.tool.id),false);
  assert.ok(estimateTokens(prepared.messages)<32768-16384,'Prompt remains within the reserved window');
  assert.doesNotMatch(prepared.messages[0].content,/Recorded run evidence/);
  assert.ok(getAgentState(conversation.id).compaction,'Actual compaction executed');
});
