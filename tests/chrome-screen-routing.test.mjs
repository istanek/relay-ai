import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { tempWorkspace, useProvider } from './helpers.mjs';
import { getBot } from '../lib/team/bots.ts';
import { createConversation, closeDb } from '../lib/storage/db.ts';
import { screenRequest } from '../lib/integrations/screenRoute.ts';
import { beginChromePair, cancelChromePair, chromePairStatus } from '../lib/integrations/chromeTab.ts';
import { startSharedScreen, stopSharedScreen, pauseSharedScreen, setScreenControl, readSharedScreen, prepareScreenAction, hasScreenControl, hasSelectedSharedScreen, hasSharedScreen } from '../lib/integrations/sharedScreen.ts';
import { combineScreenTransports } from '../electron/screen-transports.js';
import sharp from 'sharp';

const cleanup = [], original = { ...process.env };
afterEach(() => {
  stopSharedScreen();
  for (const key of ['__sparkChromeTabs','__sparkChromePairState','__sparkScreenPicker','__sparkWindowInput','__sparkScreenRequestFrame']) delete globalThis[key];
  closeDb(); for (const fn of cleanup.splice(0)) fn();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
async function setup() {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup()); useProvider('http://127.0.0.1:1/v1');
  delete process.env.SPARK_PORTABLE_FIXER;
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path,'agent'), AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path,'config.env') });
  const bot = getBot('spark'), chat = createConversation('Chrome fixture', bot.id), calls = [];
  const source = { id:`chrome:${randomUUID()}`, name:'Fixture tab' };
  let state='idle';
  const data='data:image/jpeg;base64,'+(await sharp({create:{width:10,height:10,channels:3,background:'#345678'}}).jpeg().toBuffer()).toString('base64');
  const bridge = {
    begin: async()=>{state='pairing';return {code:'fixture',expiresAt:Date.now()+120000};},
    status:()=>({state,...(state==='connected'?{source}:{})}),
    reset:()=>{state='idle';}, active:()=>state==='connected', target:()=>state==='connected'?source:null,
    availability:async()=>({available:state==='connected'}), capture:async()=>({data,target:{sourceId:source.id,binding:'document-one'}}),
    inspect:async()=>({connection:'fixture'}), execute:async(target,action,signal)=>{signal.throwIfAborted(); calls.push(action);return {executed:true};},
  };
  globalThis.__sparkChromeTabs=bridge;
  let nativeActive=false;
  const native={active:()=>nativeActive,target:()=>nativeActive?{id:'window:123:0',name:'Native'}:null,reset:()=>{nativeActive=false;},select:()=>{nativeActive=true;}};
  const transports=combineScreenTransports(native,{inspect:()=>{throw Error('NATIVE INSPECT');},execute:()=>{throw Error('NATIVE INPUT');},restoreFocus:()=>{throw Error('NATIVE FOCUS');}},bridge);
  globalThis.__sparkScreenPicker=transports.picker;globalThis.__sparkWindowInput=transports.input;
  const scope={pairingId:randomUUID(),conversationId:chat.id,botId:bot.id};
  await beginChromePair(scope,()=>stopSharedScreen());state='connected';
  return {chat,bot,source,data,bridge,scope,calls};
}
function request(body,origin='http://localhost:3210') {
  return screenRequest(new Request('http://localhost:3210/api/screen',{method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify(body)}));
}
test('Chrome capture and control stay in the selected tab, with existing approvals and no native input/focus',async()=>{
  const {chat,bot,source,data,scope,calls}=await setup();
  const response=await request({...scope,action:'start',source:source.name});assert.equal(response.status,200);const {id}=await response.json();
  const frame=await request({...scope,id,action:'chromeCapture'});assert.equal(frame.status,200);assert.equal((await frame.json()).data,data);
  assert.equal(hasScreenControl(chat.id,bot.id),false);
  await setScreenControl(id,chat.id,bot.id,true);
  const observed=await readSharedScreen(chat.id,undefined,bot.id);
  const click=prepareScreenAction(chat.id,bot.id,{action:'click',x:500,y:500,frame_id:observed.result.frame_id});
  assert.equal(click.requiresApproval,true); click.release();
  await setScreenControl(id,chat.id,bot.id,true,'session');
  const second=await readSharedScreen(chat.id,undefined,bot.id);
  const typing=prepareScreenAction(chat.id,bot.id,{action:'type',text:'Relay test',frame_id:second.result.frame_id});
  assert.equal(typing.requiresApproval,false);await typing.execute();assert.equal(await typing.restoreFocus(),false);typing.release();
  assert.equal(calls.length,1);
  await request({...scope,id,action:'chromeCapture'});await request({...scope,id,action:'chromeCapture'});
  const third=await readSharedScreen(chat.id,undefined,bot.id);
  const pending=prepareScreenAction(chat.id,bot.id,{action:'key',key:'Enter',frame_id:third.result.frame_id});
  stopSharedScreen(id);await assert.rejects(pending.execute());pending.release();assert.equal(calls.length,1);
});
test('Chrome API rejects different chat, bot, canceled pairing, and cross-origin submission',async()=>{
  const {chat,bot,source,scope}=await setup();
  const other=createConversation('Other',bot.id);
  assert.equal((await request({...scope,pairingId:randomUUID(),action:'start',source:source.name})).status,400);
  assert.equal((await request({...scope,conversationId:other.id,action:'start',source:source.name})).status,400);
  assert.equal((await request({...scope,botId:'mia',action:'start',source:source.name})).status,400);
  assert.equal((await request({...scope,action:'chromePair'},'https://outside.example')).status,403);
  const id=startSharedScreen(chat.id,source.name,bot.id);
  assert.equal((await request({...scope,conversationId:other.id,id,action:'chromeCapture'})).status,400);
  cancelChromePair(scope);assert.equal((await request({...scope,action:'start',source:source.name})).status,400);
});
test('browser-only pairing reports trust without creating a selected screen or granting input',async()=>{
  const {chat,bot,scope,bridge}=await setup();
  let remembered=false, state='idle';const modes=[];
  bridge.begin=async options=>{modes.push(options);state='pairing';return {code:'fixture',expiresAt:Date.now()+120000,remembered};};
  bridge.status=()=>({state});bridge.active=()=>false;bridge.target=()=>null;
  bridge.hasRemembered=()=>remembered;bridge.reset=()=>{state='idle';};
  bridge.capture=async()=>{assert.fail('Pairing must not request a screenshot');};
  bridge.inspect=async()=>{assert.fail('Pairing must not inspect a tab');};
  bridge.execute=async()=>{assert.fail('Pairing must not send input');};
  const browserScope={...scope,pairingId:randomUUID()};
  const response=await request({...browserScope,action:'chromePair',browserOnly:true});
  assert.equal(response.status,200);assert.deepEqual(modes,[{automatic:false,browserOnly:true}]);
  remembered=true;state='paired';
  const status=await (await request({...browserScope,action:'chromeStatus'})).json();
  assert.deepEqual(status,{state:'paired'});
  assert.equal(hasSelectedSharedScreen(chat.id,bot.id),false);
  assert.equal(hasScreenControl(chat.id,bot.id),false);
  assert.equal((await request({...browserScope,action:'chromeStatus',botId:'mia'})).status,400);
  assert.equal((await request({...browserScope,action:'chromePair',browserOnly:true,automatic:true})).status,400);
  assert.equal(modes.length,1,'An invalid mixed request must not create an invitation');
  await request({...browserScope,action:'chromeCancel'});
  assert.equal(bridge.hasRemembered(),true,'Closing successful pairing keeps browser trust');
  assert.equal((await (await request({...browserScope,action:'chromeStatus'})).json()).state,'idle');
});

test('pairing cancel before begin and late cancel cannot connect or revoke a replacement',async()=>{
  const {scope,bridge}=await setup();
  const canceled={...scope,pairingId:randomUUID()};cancelChromePair(canceled);
  await assert.rejects(beginChromePair(canceled,()=>{}),/canceled/);
  let release;bridge.begin=()=>new Promise(resolve=>{release=()=>resolve({code:'fixture',expiresAt:Date.now()+1000});});
  const pendingScope={...scope,pairingId:randomUUID()};
  const pending=beginChromePair(pendingScope,()=>{});const rejection=assert.rejects(pending,/canceled/);
  await new Promise(resolve=>setImmediate(resolve));cancelChromePair(pendingScope);release();await rejection;
  bridge.begin=async()=>({code:'new',expiresAt:Date.now()+1000});
  const next={...scope,pairingId:randomUUID()};await beginChromePair(next,()=>{});
  bridge.status=()=>({state:'pairing'});cancelChromePair(pendingScope);
  assert.equal(chromePairStatus(next).state,'pairing');assert.equal(chromePairStatus(scope).state,'idle');
});
test('a delayed Chrome screenshot cannot cross a stop and source replacement',async()=>{
  const {chat,bot,source,scope,bridge,data}=await setup();const id=startSharedScreen(chat.id,source.name,bot.id);
  let release;bridge.capture=()=>new Promise(resolve=>{release=()=>resolve({data});});
  const response=request({...scope,id,action:'chromeCapture'});await new Promise(resolve=>setImmediate(resolve));
  stopSharedScreen(id);release();assert.equal((await response).status,400);
  assert.equal(globalThis.__sparkScreenShare,undefined);
});

test('Chrome input binds to the observed document, not the initial grant or a newer periodic capture',async()=>{
  const {chat,bot,source,scope,bridge,data}=await setup();
  const id=startSharedScreen(chat.id,source.name,bot.id), targets=[];
  let document='one';
  bridge.capture=async()=>({data,target:{sourceId:source.id,binding:document}});
  bridge.execute=async(target)=>{targets.push(target);return {executed:true};};
  await setScreenControl(id,chat.id,bot.id,true,'session');
  await request({...scope,id,action:'chromeCapture'});
  const first=await readSharedScreen(chat.id,undefined,bot.id);
  document='two'; await request({...scope,id,action:'chromeCapture'});
  const action=prepareScreenAction(chat.id,bot.id,{action:'click',x:500,y:500,frame_id:first.result.frame_id});
  await action.execute();action.release();
  assert.deepEqual(targets,[{sourceId:source.id,binding:'one'}]);
  await request({...scope,id,action:'chromeCapture'});await request({...scope,id,action:'chromeCapture'});
  const next=await readSharedScreen(chat.id,undefined,bot.id);
  const nextAction=prepareScreenAction(chat.id,bot.id,{action:'click',x:500,y:500,frame_id:next.result.frame_id});
  await nextAction.execute();nextAction.release();
  assert.deepEqual(targets[1],{sourceId:source.id,binding:'two'});
});

test('a scroll-bound Chrome observation from the real capture route may be as old as an approved action; an unbound one keeps 15 s',async t=>{
  // 2026-10-20: session-mode clicks into a loan calculator were refused as [expired] because the model took 13-18 s
  // to answer. Extension 0.3.5 re-checks the scroll position before the first input event, and the bridge marks its
  // bindings scrollBound. The first version of this fix read a target shape the route never stores; this drives the
  // route itself, so the stored shape and the check cannot drift apart again.
  const {chat,bot,source,scope,bridge,data}=await setup();
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  const id=startSharedScreen(chat.id,source.name,bot.id);
  for(const [scrollBound,actionable] of [[true,true],[undefined,false]]) {
    bridge.capture=async()=>({data,target:{sourceId:source.id,binding:`document-${scrollBound}`,...(scrollBound?{scrollBound}:{})}});
    assert.equal((await request({...scope,id,action:'chromeCapture'})).status,200);
    await setScreenControl(id,chat.id,bot.id,true,'session');
    const frame=await readSharedScreen(chat.id,undefined,bot.id);
    globalThis.__sparkScreenShare.observed.capturedAt-=20_000;
    const click=()=>prepareScreenAction(chat.id,bot.id,{action:'click',x:500,y:500,frame_id:frame.result.frame_id});
    if(actionable) { const action=click(); assert.equal(action.requiresApproval,false,'a 20 s old scroll-bound observation is still actionable'); action.release(); }
    else assert.throws(click,/\[expired\]/,'an extension that does not bind the scroll position keeps the 15 s limit');
  }
  // The binding sees the page's own scroll position, not a panel scrolled inside it (webmail, chat apps). So an older
  // click or fill also needs the newest frame to show exactly the observed pixels; type and key aim at nothing.
  const moved='data:image/jpeg;base64,'+(await sharp({create:{width:10,height:10,channels:3,background:'#876543'}}).jpeg().toBuffer()).toString('base64');
  bridge.capture=async()=>({data,target:{sourceId:source.id,binding:'document-bound',scrollBound:true}});
  await request({...scope,id,action:'chromeCapture'});
  await setScreenControl(id,chat.id,bot.id,true,'session');
  const frame=await readSharedScreen(chat.id,undefined,bot.id);
  globalThis.__sparkScreenShare.observed.capturedAt-=20_000;
  bridge.capture=async()=>({data:moved,target:{sourceId:source.id,binding:'document-moved',scrollBound:true}});
  await request({...scope,id,action:'chromeCapture'});
  for(const action of [{action:'click',x:500,y:500},{action:'fill',x:500,y:500,text:'600000'}]) {
    assert.throws(()=>prepareScreenAction(chat.id,bot.id,{...action,frame_id:frame.result.frame_id}),/\[expired\]/,`${action.action}: an older aimed action needs unchanged pixels`);
  }
  for(const action of [{action:'type',text:'600000'},{action:'key',key:'Tab'}]) {
    const prepared=prepareScreenAction(chat.id,bot.id,{...action,frame_id:frame.result.frame_id});
    assert.equal(prepared.requiresApproval,false,`${action.action}: aims at no point, so the scroll-bound 60 s applies`); prepared.release();
  }
});

test('Chrome transition retries keep the share and consent; renderer cannot inject a Chrome frame binding',async()=>{
  const {chat,bot,source,scope,bridge,data}=await setup();
  const id=startSharedScreen(chat.id,source.name,bot.id);
  await request({...scope,id,action:'chromeCapture'});
  await setScreenControl(id,chat.id,bot.id,true,'session');
  const share=globalThis.__sparkScreenShare, revision=share.frameRevision;
  bridge.capture=async()=>{throw Object.assign(new Error('Transition'),{code:'chrome_frame_changed'});};
  const response=await request({...scope,id,action:'chromeCapture'});
  assert.equal(response.status,200);assert.equal((await response.json()).retrying,true);
  assert.equal(share.frameRevision,revision);assert.equal(hasScreenControl(chat.id,bot.id),true);
  assert.equal((await request({...scope,id,action:'frame',data,target:{sourceId:source.id,binding:'forged'}})).status,400);
  bridge.capture=async()=>({data});
  assert.equal((await request({...scope,id,action:'chromeCapture'})).status,400);
  assert.equal(share.frameRevision,revision);
});

test('a changed Chrome document rejected before input requires a fresh observation and preserves consent',async()=>{
  const {chat,bot,source,scope,bridge}=await setup();
  const id=startSharedScreen(chat.id,source.name,bot.id);
  await request({...scope,id,action:'chromeCapture'});await setScreenControl(id,chat.id,bot.id,true,'session');
  const frame=await readSharedScreen(chat.id,undefined,bot.id);
  bridge.execute=async()=>{throw Object.assign(new Error('Document changed before input'),{code:'chrome_target_changed'});};
  const action=prepareScreenAction(chat.id,bot.id,{action:'click',x:500,y:500,frame_id:frame.result.frame_id});
  await assert.rejects(action.execute(),/was not sent/);action.release();
  assert.equal(hasScreenControl(chat.id,bot.id),true);assert.equal(globalThis.__sparkScreenShare.observed,undefined);
});

test('a Chrome frame gap pauses stale pixels without disconnecting the paired tab, then recovers',async t=>{
  const {chat,bot,source,scope,bridge,data}=await setup();
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  try {
    const id=startSharedScreen(chat.id,source.name,bot.id);
    await request({...scope,id,action:'chromeCapture'});
    await setScreenControl(id,chat.id,bot.id,true,'session');
    const observed=await readSharedScreen(chat.id,undefined,bot.id);
    const action=prepareScreenAction(chat.id,bot.id,{action:'click',x:500,y:500,frame_id:observed.result.frame_id});
    t.mock.timers.tick(15_000);
    assert.equal(bridge.active(),true,'stale pixels must not disconnect the debugger/paired tab');
    assert.equal(hasSelectedSharedScreen(chat.id,bot.id),true);
    assert.equal(hasSharedScreen(chat.id,bot.id),false);
    assert.equal(hasScreenControl(chat.id,bot.id),true,'a prepared action that sent nothing yet does not end a kept grant');
    await assert.rejects(readSharedScreen(chat.id,undefined,bot.id),/paused/);
    await assert.rejects(action.execute(),/sharing paused meanwhile/); action.release();
    t.mock.timers.tick(30_001);
    assert.equal(hasScreenControl(chat.id,bot.id),false,'a pause over 30 s does');
    const response=await request({...scope,id,action:'chromeCapture'});
    assert.equal(response.status,200); assert.equal((await response.json()).data,data);
    assert.equal(hasSharedScreen(chat.id,bot.id),true);
    assert.equal(hasScreenControl(chat.id,bot.id),false,'recovery never replays a revoked input grant');
    assert.ok((await readSharedScreen(chat.id,undefined,bot.id)).images.length);
    stopSharedScreen(id); t.mock.timers.tick(60_000);
    assert.equal(bridge.active(),false,'explicit Stop is final');
  } finally { t.mock.timers.reset(); }
});

const unreadable=async()=>{throw Object.assign(new Error('Read unavailable'),{code:'chrome_read_unavailable'});};

test('a Chrome read pause keeps the control grant, and no input is sent until the page has been read again',async()=>{
  // 20 October: a failed read about every 12 s paused sharing 7 times in 50 s, each pause revoked control and the owner
  // enabled it again 7 times (audit, 2026-10-21).
  const {chat,bot,source,scope,bridge,calls}=await setup();
  const id=startSharedScreen(chat.id,source.name,bot.id), capture=bridge.capture;
  await request({...scope,id,action:'chromeCapture'});
  await setScreenControl(id,chat.id,bot.id,true,'session');
  const before=await readSharedScreen(chat.id,undefined,bot.id);
  bridge.capture=unreadable;
  const status=await (await request({...scope,id,action:'chromeCapture'})).json();
  assert.deepEqual([status.paused,status.controlEnabled,status.inputApproval],[true,true,'session']);
  assert.equal(hasScreenControl(chat.id,bot.id),true);
  assert.throws(()=>prepareScreenAction(chat.id,bot.id,{action:'click',x:500,y:500,frame_id:before.result.frame_id}),/^Error: click was not sent\. Chrome screen sharing is paused/);
  assert.equal(globalThis.__sparkScreenShare.control.staleFailures,0,'waiting for an image is not a stale attempt');
  await assert.rejects(readSharedScreen(chat.id,undefined,bot.id),/paused/);
  bridge.capture=capture;
  assert.equal((await (await request({...scope,id,action:'chromeCapture'})).json()).controlEnabled,true,'viewing resumes with the grant');
  assert.throws(()=>prepareScreenAction(chat.id,bot.id,{action:'click',x:500,y:500,frame_id:before.result.frame_id}),/\[missing_frame\]/,'the image from before the pause authorizes nothing');
  const after=await readSharedScreen(chat.id,undefined,bot.id);
  const click=prepareScreenAction(chat.id,bot.id,{action:'click',x:500,y:500,frame_id:after.result.frame_id});
  await click.execute(); click.release();
  assert.deepEqual(calls.map(call=>call.action),['click'],'no re-enabling was needed');
  // Anything but a read hiccup still ends it: input in flight, or a Chrome source that is no longer there.
  for (let n=0;n<2;n++) await request({...scope,id,action:'chromeCapture'}); // the frames after that input
  const frame=await readSharedScreen(chat.id,undefined,bot.id);
  const scroll=prepareScreenAction(chat.id,bot.id,{action:'scroll',x:500,y:500,steps:1,frame_id:frame.result.frame_id});
  let sent; const sending=new Promise(resolve=>{sent=resolve;}), execute=bridge.execute;
  bridge.execute=(target,action,signal)=>new Promise((resolve,reject)=>{sent(); signal.addEventListener('abort',()=>reject(signal.reason),{once:true});});
  const scrolling=scroll.execute(); await sending;
  bridge.capture=unreadable; await request({...scope,id,action:'chromeCapture'});
  await assert.rejects(scrolling); scroll.release(); bridge.execute=execute;
  assert.equal(hasScreenControl(chat.id,bot.id),false,'a pause while input is in flight never keeps its grant');
  bridge.capture=capture; await request({...scope,id,action:'chromeCapture'});
  await setScreenControl(id,chat.id,bot.id,true);
  pauseSharedScreen(id,chat.id,bot.id,'unavailable');
  assert.equal(hasScreenControl(chat.id,bot.id),false,'an unavailable tab is not a read hiccup');
});

test('a read pause during the approval wait or the result read keeps the grant, and the canceled action is not a stale attempt',async()=>{
  // Review 2026-10-21: the grant was dropped whenever an action was pending (share.busy), which spans the approval card
  // and the post-action frame read. One failed read there - about every 12 s on 20 October - revoked control again.
  const {chat,bot,source,scope,bridge,calls}=await setup();
  const id=startSharedScreen(chat.id,source.name,bot.id), capture=bridge.capture;
  const pause=async()=>{bridge.capture=unreadable; return (await request({...scope,id,action:'chromeCapture'})).json();};
  const resume=async()=>{bridge.capture=capture; return (await request({...scope,id,action:'chromeCapture'})).json();};
  await resume(); await setScreenControl(id,chat.id,bot.id,true);
  const prepare=async()=>prepareScreenAction(chat.id,bot.id,{action:'click',x:500,y:500,frame_id:(await readSharedScreen(chat.id,undefined,bot.id)).result.frame_id});
  let click=await prepare();
  assert.equal(click.requiresApproval,true);
  assert.equal((await pause()).controlEnabled,true,'paused while the approval card is open');
  await assert.rejects(click.execute(),/^Error: click canceled after approval: sharing paused meanwhile\. No click was sent\. Chrome screen sharing is paused/);
  click.release(); await resume();
  click=await prepare();
  await pause(); await resume();
  await assert.rejects(click.execute(),/^Error: click canceled after approval: sharing paused meanwhile\. No click was sent\. Read the shared screen again/,'a pause that already ended');
  click.release();
  assert.equal(hasScreenControl(chat.id,bot.id),true);
  assert.equal(globalThis.__sparkScreenShare.control.staleFailures,0,'neither cancellation is a stale attempt');
  assert.equal(calls.length,0);
  click=await prepare();
  await click.execute();
  assert.equal((await pause()).controlEnabled,true,'paused while Relay reads the result frame, after the input was sent');
  click.release();
  assert.deepEqual(calls.map(call=>call.action),['click']);
});

test('a kept Chrome grant ends after 30 s of pause, or at the fourth read pause in a row without a successful action',async t=>{
  const {chat,bot,source,scope,bridge}=await setup();
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  try {
    const id=startSharedScreen(chat.id,source.name,bot.id), capture=bridge.capture;
    const pause=async()=>{bridge.capture=unreadable; return (await request({...scope,id,action:'chromeCapture'})).json();};
    const resume=async()=>{bridge.capture=capture; return (await request({...scope,id,action:'chromeCapture'})).json();};
    await resume(); await setScreenControl(id,chat.id,bot.id,true);
    assert.equal((await pause()).controlEnabled,true);
    t.mock.timers.tick(30_000); assert.equal(hasScreenControl(chat.id,bot.id),true,'30 s is within the bound');
    t.mock.timers.tick(1_000); assert.equal(hasScreenControl(chat.id,bot.id),false,'a longer pause ends the grant');
    assert.equal((await resume()).controlEnabled,false,'and recovery does not restore it');
    await setScreenControl(id,chat.id,bot.id,true);
    for (let n=1;n<=3;n++) { assert.equal((await pause()).controlEnabled,true,`pause ${n}`); await resume(); }
    assert.equal((await pause()).controlEnabled,false,'the fourth read pause in a row ends it');
    await resume(); await setScreenControl(id,chat.id,bot.id,true);
    for (let n=1;n<=3;n++) { await pause(); await resume(); }
    const frame=await readSharedScreen(chat.id,undefined,bot.id);
    const scroll=prepareScreenAction(chat.id,bot.id,{action:'scroll',x:500,y:500,steps:1,frame_id:frame.result.frame_id});
    await scroll.execute(); scroll.release();
    assert.equal((await pause()).controlEnabled,true,'a successful action starts the count again');
    await resume();
    for (let n=1;n<=2;n++) { await pause(); await resume(); }
    // Healthy frames for over two minutes: the next pause is not "in a row" with the earlier ones.
    for (let n=0;n<13;n++) { t.mock.timers.tick(10_000); await resume(); }
    assert.equal((await pause()).controlEnabled,true,'pauses more than two minutes apart do not add up');
  } finally { t.mock.timers.reset(); }
});

test('Forget paired browsers in Relay stops a Chrome share and forgets every browser; the page offers it with a confirmation',async()=>{
  const {chat,bot,source,scope,bridge}=await setup();
  let remembered=true, forgotten=0;
  bridge.forgetBrowsers=()=>{forgotten++; bridge.reset(); remembered=false; return 2;}; bridge.hasRemembered=()=>remembered;
  const id=startSharedScreen(chat.id,source.name,bot.id);
  await request({...scope,id,action:'chromeCapture'});
  const response=await request({action:'chromeForget'});
  assert.equal(response.status,200); assert.deepEqual(await response.json(),{forgotten:2,chromeBrowserPaired:false});
  assert.equal(forgotten,1); assert.equal(hasSelectedSharedScreen(chat.id,bot.id),false,'the Chrome share ended with its trust');
  assert.equal((await request({action:'chromeForget'},'https://evil.example')).status,403,'only the app itself can ask');
  delete bridge.forgetBrowsers;
  assert.equal((await request({action:'chromeForget'})).status,400);
  const page=readFileSync(new URL('../app/ScreenShare.tsx',import.meta.url),'utf8');
  assert.match(page,/request<\{ chromeBrowserPaired\?: boolean \}>\(\{ action: "chromeForget" \}\)/);
  assert.match(page,/onClick=\{\(\) => setForgetConfirm\(true\)\}>Forget paired browsers<\/button>/,'one click only asks');
  assert.match(page,/Each must be paired again with a new code\. <button type="button" disabled=\{pending\} onClick=\{\(\) => void forgetBrowsers\(\)\}>Forget<\/button>/);
  assert.doesNotMatch(page,/your browser pairing is saved/,'a page request nobody answered no longer claims the pairing is saved');
});

test('the page shows a grant the server kept through a read pause, and Stop control works while paused',()=>{
  // app/ScreenShare.tsx has no component harness here; these pin its wiring at the source.
  const page=readFileSync(new URL('../app/ScreenShare.tsx',import.meta.url),'utf8');
  assert.match(page,/const showChromePaused = \(status\?: ControlStatus, current = false\) => \{[^]*?if \(status\?\.controlEnabled\) \{/,'a kept grant is not cleared in the page');
  assert.match(page,/showChromePaused\(status, !controlWasPending/,'the capture answer decides');
  assert.match(page,/showChromePaused\(paused, !controlChange\.current\.pending/,'and so does the answer to a page-side pause');
  assert.match(page,/if \(!active\?\.id \|\| active\.paused && enabled \|\| controlChange\.current\.pending\) return;/,'only enabling waits for an image');
  assert.match(page,/disabled=\{controlPending \|\| paused && !control\}/);
});

test('a frame too large to send pauses under its own name in the log',async()=>{
  const {chat,bot,source,scope,bridge}=await setup();
  const logs=tempWorkspace(); cleanup.push(()=>logs.cleanup()); process.env.SPARK_LOG_DIR=logs.path;
  const id=startSharedScreen(chat.id,source.name,bot.id);
  await request({...scope,id,action:'chromeCapture'});
  bridge.capture=async()=>{throw Object.assign(new Error('Read unavailable'),{code:'chrome_read_unavailable',reason:'image_too_large'});};
  assert.equal((await (await request({...scope,id,action:'chromeCapture'})).json()).paused,true);
  const paused=readFileSync(join(logs.path,'spark-chat.log'),'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(entry=>entry.event==='screen.sharing.paused');
  assert.deepEqual(paused.map(entry=>entry.reason),['chrome_image_too_large']);
  assert.equal(bridge.active(),true);
});

test('a repeatedly unavailable Chrome capture waits within a bounded pause without replaying old frames',async()=>{
  const {chat,bot,source,scope,bridge,data}=await setup();
  const id=startSharedScreen(chat.id,source.name,bot.id);
  await request({...scope,id,action:'chromeCapture'});
  bridge.capture=async()=>{throw Object.assign(new Error('Read unavailable'),{code:'chrome_read_unavailable'});};
  for(let n=0;n<3;n++) {
    const response=await request({...scope,id,action:'chromeCapture'});
    assert.equal(response.status,200);
    const status=await response.json(); assert.equal(status.paused,true); assert.equal(status.data,undefined);
    assert.equal(bridge.active(),true); assert.equal(hasSharedScreen(chat.id,bot.id),false);
  }
  bridge.capture=async()=>({data,target:{sourceId:source.id,binding:'recovered'}});
  assert.equal((await request({...scope,id,action:'chromeCapture'})).status,200);
  assert.equal(hasSharedScreen(chat.id,bot.id),true);
});

test('the first model the page learns does not cancel a Share screen pressed before it',()=>{
  // ui-screen-controls failed once in six runs on the stage of 44be5d9: Share screen was pressed while the header still
  // said "Finding models...", the models arrived, the model-change stop moved the picker's revision, and open() returned
  // without opening anything. app/ScreenShare.tsx has no component harness here; this pins the rule at the source.
  const page=readFileSync(new URL('../app/ScreenShare.tsx',import.meta.url),'utf8');
  assert.match(page,/if \(previous && previous !== modelKey\) void stop\(\{ reason: "model_changed" \}\);/,'only a model that replaces another ends a share');
  assert.doesNotMatch(page,/useEffect\(\(\) => \{ setModelSupportsImages\(undefined\); void stop\(\{ reason: "model_changed" \}\); \}/);
});
