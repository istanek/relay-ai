import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { tempWorkspace, useProvider } from './helpers.mjs';
import { createConversation, closeDb, finishRun } from '../lib/storage/db.ts';
import { getBot } from '../lib/team/bots.ts';
import { beginRun, stopRun } from '../lib/agent/runs.ts';
import { availableTools, executeTool } from '../lib/tools/tools.ts';
import { pendingApprovals, decideApproval } from '../lib/tools/toolApprovals.ts';
import { harnessSettings, saveHarnessSettings } from '../lib/storage/harnessSettings.ts';
import { startSharedScreen, updateSharedScreen, stopSharedScreen, pauseSharedScreen, readSharedScreen, hasSharedScreen, hasSelectedSharedScreen, hasScreenControl, screenControlStatus, setScreenControl, prepareScreenAction } from '../lib/integrations/sharedScreen.ts';
import { screenRequest } from '../lib/integrations/screenRoute.ts';
import { createScreenPicker } from '../electron/screen-sharing.js';
import { prepareMessages } from "../lib/prompt/assembly.ts";
import { resolveEndpoint } from "../lib/models/provider.ts";
import { createHandoffCallback } from "../lib/agent/runLoopHandoff.ts";
import { automaticTaskRoute } from '../lib/team/taskRouting.ts';
import { POST as suggestBot } from '../app/api/bots/suggest/route.ts';

const original = { ...process.env }, cleanup = [];
afterEach(() => {
  stopSharedScreen(); delete globalThis.__sparkWindowInput; delete globalThis.__sparkScreenPicker; delete globalThis.__sparkScreenRequestFrame;
  for (const f of cleanup.splice(0).reverse()) f();
  closeDb(); delete globalThis.sparkToolApprovals;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
async function setup() {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  useProvider('http://127.0.0.1:1/v1'); delete process.env.SPARK_PORTABLE_FIXER;
  Object.assign(process.env, { SPARK_AGENT_HOME: join(temp.path,'agent'), AGENT_WORKSPACE: temp.path, SPARK_CHAT_CONFIG_FILE: join(temp.path,'config.env') });
  saveHarnessSettings({ ...harnessSettings(), approvalMode: 'auto', maxRunSeconds: 30 });
  const bot = getBot('spark'), chat = createConversation('Screen fixture', bot.id), calls = [];
  let active = true;
  globalThis.__sparkScreenPicker = { active: () => active, reset: () => { active = false; }, target: () => ({ id:'window:123:0',name:'Fixture window' }) };
  globalThis.__sparkWindowInput = { inspect: async () => ({ hwnd:'123',pid:123 }), execute: async (target,action,signal) => { signal.throwIfAborted(); calls.push({target,action}); return { sent:true }; } };
  const data = 'data:image/jpeg;base64,' + (await sharp({ create:{ width:10,height:10,channels:3,background:'#234567' } }).jpeg().toBuffer()).toString('base64');
  const id = startSharedScreen(chat.id,'Fixture window',bot.id); updateSharedScreen(id,chat.id,data,bot.id);
  return { temp,bot,chat,calls,data,id };
}
async function pending(id) { for(let i=0;i<100;i++) { const a=pendingApprovals(id)[0]; if(a)return a; await new Promise(r=>setTimeout(r,5)); } throw new Error('Missing approval'); }

test('Chrome fill retains exact approval, explicit session consent and stop revocation', async () => {
  const {bot,chat,id,temp,calls,data}=await setup();
  globalThis.__sparkScreenPicker.target=()=>({id:'chrome:fixture',name:'Fixture form'});
  const target={sourceId:'chrome:fixture',binding:'fixture-document'};
  updateSharedScreen(id,chat.id,data,bot.id,undefined,target);
  await setScreenControl(id,chat.id,bot.id,true);
  const entry=beginRun(chat.id,temp.path,'test','test-model');
  cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
  const context={bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal};
  let frame=await readSharedScreen(chat.id,undefined,bot.id);
  assert.equal(frame.result.sourceKind,'chrome_tab'); assert.ok(frame.result.supportedActions.includes('fill'));
  const args={action:'fill',x:400,y:300,text:'600000',frame_id:frame.result.frame_id};
  await assert.rejects(executeTool('control_shared_window',{...args,x:undefined},context),/x/);
  await assert.rejects(executeTool('control_shared_window',{...args,text:'600000\n'},context),/control characters/);
  assert.equal(calls.length,0);
  const filling=executeTool('control_shared_window',args,context);
  const approval=await pending(chat.id);
  assert.equal(approval.args.text,'600000'); assert.equal(approval.args.x,400);
  assert.equal(calls.length,0); decideApproval(approval.id,entry.run.id,true);
  assert.equal((await filling).result.sent,true);
  updateSharedScreen(id,chat.id,data,bot.id,undefined,target); updateSharedScreen(id,chat.id,data,bot.id,undefined,target);
  await setScreenControl(id,chat.id,bot.id,true,'session');
  frame=await readSharedScreen(chat.id,undefined,bot.id);
  assert.equal((await executeTool('control_shared_window',{...args,text:'450000',frame_id:frame.result.frame_id},context)).result.sent,true);
  assert.equal(pendingApprovals(chat.id).length,0); assert.deepEqual(calls.map(c=>c.action.text),['600000','450000']);
  await setScreenControl(id,chat.id,bot.id,false);
  await assert.rejects(executeTool('control_shared_window',args,context),/enable window control/);
  assert.equal(calls.length,2);
});

test('fill never reaches native input and rejected Chrome fields preserve viewing and grant', async () => {
  const {bot,chat,id,data,calls}=await setup();
  await setScreenControl(id,chat.id,bot.id,true,'session');
  let frame=await readSharedScreen(chat.id,undefined,bot.id);
  const action={action:'fill',x:500,y:300,text:'600000',frame_id:frame.result.frame_id};
  assert.throws(()=>prepareScreenAction(chat.id,bot.id,action),/only for a connected Chrome tab/);
  assert.equal(calls.length,0);
  globalThis.__sparkScreenPicker.target=()=>({id:'chrome:fixture'});
  const target={sourceId:'chrome:fixture',binding:'fixture'};
  updateSharedScreen(id,chat.id,data,bot.id,undefined,target);
  await setScreenControl(id,chat.id,bot.id,true,'session');
  frame=await readSharedScreen(chat.id,undefined,bot.id);
  globalThis.__sparkWindowInput.execute=async()=>{throw Object.assign(new Error('private page details'),{code:'chrome_field_not_editable'});};
  const op=prepareScreenAction(chat.id,bot.id,{...action,frame_id:frame.result.frame_id});
  await assert.rejects(op.execute(),error=>error.code==='chrome_field_not_editable' && /No input was sent/.test(error.message) && !/private page/.test(error.message));
  op.release();
  assert.equal(hasScreenControl(chat.id,bot.id),true); assert.equal(hasSharedScreen(chat.id,bot.id),true);
  updateSharedScreen(id,chat.id,data,bot.id,undefined,target); updateSharedScreen(id,chat.id,data,bot.id,undefined,target);
  assert.ok((await readSharedScreen(chat.id,undefined,bot.id)).images.length);
});
test('pausing a live source clears pixels and input consent; a new frame resumes only viewing', async () => {
  const {bot,chat,id,data,calls}=await setup();
  await setScreenControl(id,chat.id,bot.id,true,'session');
  const frame=await readSharedScreen(chat.id,undefined,bot.id);
  const pending=prepareScreenAction(chat.id,bot.id,{action:'type',text:'125.50',frame_id:frame.result.frame_id});
  const previous=globalThis.__sparkScreenShare, control=previous.control;
  pauseSharedScreen(id,chat.id,bot.id);
  assert.equal(globalThis.__sparkScreenShare,previous); assert.equal(previous.id,id);
  assert.equal(previous.data,undefined); assert.equal(previous.observed,undefined); assert.equal(previous.inputVerification,undefined);
  assert.equal(control.abort.signal.aborted,true); assert.equal(pending.signal.aborted,true);
  assert.equal(hasSharedScreen(chat.id,bot.id),false); assert.equal(hasScreenControl(chat.id,bot.id),false);
  assert.equal(globalThis.__sparkScreenPicker.active(),true);
  await assert.rejects(readSharedScreen(chat.id,undefined,bot.id),/sharing is paused/);
  await assert.rejects(setScreenControl(id,chat.id,bot.id,true,'session'),/sharing is paused/);
  await assert.rejects(pending.execute()); pending.release(); assert.equal(calls.length,0);
  updateSharedScreen(id,chat.id,data,bot.id);
  assert.equal(previous.pausedAt,undefined); assert.equal(hasSharedScreen(chat.id,bot.id),true);
  assert.deepEqual(screenControlStatus(chat.id,bot.id),{controlEnabled:false,inputApproval:'each_action'});
  const resumed=await readSharedScreen(chat.id,undefined,bot.id);
  assert.notEqual(resumed.result.frame_id,frame.result.frame_id);
  assert.throws(()=>prepareScreenAction(chat.id,bot.id,{action:'type',text:'125.50',frame_id:resumed.result.frame_id}),/enable window control/);
});

test('pausing wakes post-input reads and invalidates image decoding even after an immediate resume', async () => {
  const {bot,chat,id,data}=await setup();
  await setScreenControl(id,chat.id,bot.id,true);
  const frame=await readSharedScreen(chat.id,undefined,bot.id);
  const op=prepareScreenAction(chat.id,bot.id,{action:'scroll',x:500,y:500,steps:-2,frame_id:frame.result.frame_id});
  await op.execute(); op.release();
  const waiting=readSharedScreen(chat.id,undefined,bot.id), rejected=assert.rejects(waiting,/sharing is paused/);
  assert.equal(globalThis.__sparkScreenShare.frameWaiters.size,1);
  pauseSharedScreen(id,chat.id,bot.id); updateSharedScreen(id,chat.id,data,bot.id);
  await rejected; assert.equal(globalThis.__sparkScreenShare.frameWaiters.size,0);
  const decoding=readSharedScreen(chat.id,undefined,bot.id), rejectedDecode=assert.rejects(decoding,/sharing is paused/);
  await Promise.resolve();
  pauseSharedScreen(id,chat.id,bot.id); updateSharedScreen(id,chat.id,data,bot.id);
  await rejectedDecode;
  assert.equal(globalThis.__sparkScreenShare.observed,undefined,'an old asynchronous read cannot reintroduce its pre-pause observation');
  assert.ok((await readSharedScreen(chat.id,undefined,bot.id)).images.length);
});

test('pause has a fixed five-minute lifetime and resume returns to ordinary frame expiry', async t => {
  const {bot,chat,id,data}=await setup();
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  pauseSharedScreen(id,chat.id,bot.id);
  const first=globalThis.__sparkScreenShare.pausedAt;
  t.mock.timers.tick(239_000); pauseSharedScreen(id,chat.id,bot.id);
  assert.equal(globalThis.__sparkScreenShare.pausedAt,first,'repeated pause cannot extend the original deadline');
  t.mock.timers.tick(60_999);
  await assert.rejects(readSharedScreen(chat.id,undefined,bot.id),/sharing is paused/);
  t.mock.timers.tick(1);
  assert.equal(globalThis.__sparkScreenShare,undefined); assert.equal(globalThis.__sparkScreenPicker.active(),false);
  assert.throws(()=>updateSharedScreen(id,chat.id,data,bot.id),/sharing ended/);
  globalThis.__sparkScreenPicker.active=()=>true;
  const next=startSharedScreen(chat.id,'Fixture window',bot.id);
  updateSharedScreen(next,chat.id,data,bot.id); pauseSharedScreen(next,chat.id,bot.id);
  t.mock.timers.tick(60_000); updateSharedScreen(next,chat.id,data,bot.id);
  t.mock.timers.tick(14_999); assert.equal(hasSharedScreen(chat.id,bot.id),true);
  t.mock.timers.tick(1); assert.equal(globalThis.__sparkScreenShare,undefined);
  t.mock.timers.reset();
});

test('pause API is limited to the same origin, current source and chat owner', async () => {
  const {bot,chat,id,data}=await setup();
  const other=createConversation('Different screen chat',bot.id);
  const request=(body,origin='http://localhost:3210')=>new Request('http://localhost:3210/api/screen',{method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify(body)});
  const body={action:'pause',id,conversationId:chat.id,botId:bot.id};
  for(const invalid of [{...body,id:'old-id'},{...body,botId:'mia'},{...body,conversationId:other.id}]) {
    assert.equal((await screenRequest(request(invalid))).status,400);
    assert.equal(hasSharedScreen(chat.id,bot.id),true);
  }
  assert.equal((await screenRequest(request(body,'https://outside.example'))).status,403);
  assert.equal(hasSharedScreen(chat.id,bot.id),true);
  assert.deepEqual(await (await screenRequest(request(body))).json(),{paused:true,controlEnabled:false,inputApproval:'each_action'});
  assert.equal(hasSharedScreen(chat.id,bot.id),false);
  assert.deepEqual(await (await screenRequest(request({action:'frame',id,conversationId:chat.id,botId:bot.id,data}))).json(),{updated:true,controlEnabled:false,inputApproval:'each_action'});
});

test('pausing during control inspection cancels the old enable without reviving input on resume', async () => {
  const {bot,chat,id,data}=await setup(); let finish;
  globalThis.__sparkWindowInput.inspect=()=>new Promise(resolve=>{finish=resolve;});
  const enabling=setScreenControl(id,chat.id,bot.id,true,'session'), rejected=assert.rejects(enabling,/changed/);
  pauseSharedScreen(id,chat.id,bot.id); updateSharedScreen(id,chat.id,data,bot.id);
  finish({hwnd:'123',pid:123}); await rejected;
  assert.deepEqual(screenControlStatus(chat.id,bot.id),{controlEnabled:false,inputApproval:'each_action'});
});

test('a paused selection keeps routing and screen tools with its owner without claiming readable pixels', async () => {
  const {bot,chat,id}=await setup();
  pauseSharedScreen(id,chat.id,bot.id);
  assert.equal(hasSharedScreen(chat.id,bot.id),false);
  assert.equal(hasSelectedSharedScreen(chat.id,bot.id),true);
  assert.equal(hasSelectedSharedScreen(chat.id,'mia'),false);
  assert.equal(hasSelectedSharedScreen('other-chat',bot.id),false);
  assert.ok(availableTools(bot,chat.id).some(tool=>tool.function.name==='view_shared_screen'));
  assert.ok(!availableTools(bot,chat.id).some(tool=>tool.function.name==='control_shared_window'));
  assert.ok(!availableTools(bot,chat.id).some(tool=>tool.function.name==='handoff_to_bot'));
  const route={botId:bot.id,conversationId:chat.id,message:'Please research this page'};
  const direct=await automaticTaskRoute(route);
  assert.equal(direct.suggestion,null); assert.equal(direct.coding,null); assert.match(direct.notice,/Screen sharing keeps/);
  for(const checkCoding of [undefined,true,false]) {
    const result=await suggestBot(new Request('http://localhost:3210/api/bots/suggest',{method:'POST',headers:{origin:'http://localhost:3210','content-type':'application/json'},body:JSON.stringify({...route,...(checkCoding===undefined?{}:{checkCoding})})}));
    assert.equal(result.status,200); const value=await result.json();
    assert.equal(value.suggestion,null); assert.equal(value.coding,null); assert.match(value.notice,/Screen sharing keeps/);
  }
  const speaker={bot}, handoff=createHandoffCallback({ctx:{conversationId:chat.id},speaker},{});
  await assert.rejects(handoff('researcher','Read this page'),/Screen sharing is scoped/);
  assert.equal(pendingApprovals(chat.id).length,0); assert.equal(speaker.bot.id,bot.id);
  stopSharedScreen(); assert.equal(hasSelectedSharedScreen(chat.id,bot.id),false);
});

test('main desktop gets the same explicit native picker; wrong route and frame cannot capture', async () => {
  let url='http://localhost:3210/'; const contents={ mainFrame:{}, isDestroyed:()=>false, getURL:()=>url };
  const picker=createScreenPicker({contents,origin:'http://localhost:3210',path:'/',getSources:async()=>[{id:'window:123:0',name:'Fixture'}]});
  await picker.sources(); picker.select('window:123:0');
  picker.handle({frame:contents.mainFrame,securityOrigin:'http://localhost:3210',userGesture:true,videoRequested:true,audioRequested:false},result=>assert.equal(result.video.id,'window:123:0'));
  assert.equal(picker.target().id,'window:123:0'); url='http://localhost:3210/portable'; assert.equal(picker.active(),false); assert.equal(picker.target(),null);
});
test('main bots see only their own shared frame and control needs an independent grant', async () => {
  const {bot,chat,id}=await setup();
  assert.equal(hasSharedScreen(chat.id,bot.id),true); assert.equal(hasSharedScreen(chat.id,'mia'),false);
  assert.ok(availableTools(bot,chat.id).some(t=>t.function.name==='view_shared_screen'));
  assert.ok(!availableTools(bot,chat.id).some(t=>t.function.name==='control_shared_window'));
  await assert.rejects(readSharedScreen(chat.id,undefined,'mia'));
  await setScreenControl(id,chat.id,bot.id,true);
  assert.ok(availableTools(bot,chat.id).some(t=>t.function.name==='control_shared_window'));
  await setScreenControl(id,chat.id,bot.id,false); assert.equal(hasScreenControl(chat.id,bot.id),false);
});
test('one control grant permits successive bounded scrolls without action approval in Auto and Ask', async () => {
  for(const approvalMode of ['auto','ask']) {
    const {bot,chat,id,temp,calls,data}=await setup();
    saveHarnessSettings({...harnessSettings(),approvalMode});
    await setScreenControl(id,chat.id,bot.id,true);
    const entry=beginRun(chat.id,temp.path,'test','test-model');
    cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
    const context={bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal};
    for(const steps of [-3,-2,2]) {
      const frame=await readSharedScreen(chat.id,undefined,bot.id);
      const args={action:'scroll',frame_id:frame.result.frame_id,x:500,y:500,steps};
      assert.equal((await executeTool('control_shared_window',args,context)).result.sent,true);
      assert.equal(pendingApprovals(chat.id).length,0);
      await assert.rejects(executeTool('control_shared_window',args,context),/Read the shared screen again/);
      // Every next action still needs an observation from two post-input uploads.
      let settled=false;
      const reading=readSharedScreen(chat.id,undefined,bot.id).then(value=>{settled=true;return value;});
      updateSharedScreen(id,chat.id,data,bot.id);
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(settled,false);
      updateSharedScreen(id,chat.id,data,bot.id); await reading;
    }
    assert.deepEqual(calls.map(call=>call.action.steps),[-3,-2,2]);
    const frame=await readSharedScreen(chat.id,undefined,bot.id);
    await assert.rejects(executeTool('control_shared_window',{action:'scroll',frame_id:frame.result.frame_id,x:500,y:500,steps:-11},context),/from -10 to 10/);
    await assert.rejects(executeTool('control_shared_window',{action:'scroll',frame_id:frame.result.frame_id,x:500,y:500,steps:0},context),/nonzero steps/);
    assert.equal(calls.length,3); assert.equal(pendingApprovals(chat.id).length,0);
  }
});

test('session-consented scroll tolerates refreshed log pixels and freezes the dispatched action', async () => {
  const {bot,chat,id,temp,calls}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  const frame=await readSharedScreen(chat.id,undefined,bot.id), entry=beginRun(chat.id,temp.path,'test','test-model');
  cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
  const image=async color=>'data:image/jpeg;base64,'+(await sharp({create:{width:10,height:10,channels:3,background:color}}).jpeg().toBuffer()).toString('base64');
  updateSharedScreen(id,chat.id,await image('#345678'),bot.id);
  const args={action:'scroll',frame_id:frame.result.frame_id,x:450,y:600,steps:-2};
  const context={bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal};
  let finish;
  globalThis.__sparkWindowInput.execute=async(target,action,signal)=>{
    await new Promise(resolve=>{finish=resolve;}); signal.throwIfAborted();
    calls.push({target,action}); return {sent:true};
  };
  const result=executeTool('control_shared_window',args,context);
  assert.equal(calls.length,0); assert.equal(pendingApprovals(chat.id).length,0);
  updateSharedScreen(id,chat.id,await image('#456789'),bot.id);
  // Session consent never lets later argument mutations change the sent action.
  args.steps=10; args.x=999;
  finish();
  assert.equal((await result).result.sent,true); assert.equal(calls.length,1);
  assert.equal(calls[0].action.steps,-2); assert.equal(calls[0].action.x,450); assert.equal(calls[0].action.y,600);
  await assert.rejects(executeTool('control_shared_window',{...args,steps:-2,x:450},context),/Read the shared screen again/);
});

test('explicit session input consent permits repeated click, text and key actions in Auto and Ask', async () => {
  for(const approvalMode of ['auto','ask']) {
    const {bot,chat,id,temp,calls,data}=await setup();
    saveHarnessSettings({...harnessSettings(),approvalMode});
    await setScreenControl(id,chat.id,bot.id,true,'session');
    const entry=beginRun(chat.id,temp.path,'test','test-model');
    cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
    const context={bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal};
    const actions=[{action:'click',x:500,y:500},{action:'type',text:'Relay test'},{action:'key',key:'Enter'}];
    for(const action of [...actions,...actions]) {
      const frame=await readSharedScreen(chat.id,undefined,bot.id);
      assert.equal(frame.result.inputApproval,'session');
      assert.equal((await executeTool('control_shared_window',{...action,frame_id:frame.result.frame_id},context)).result.sent,true);
      assert.equal(pendingApprovals(chat.id).length,0);
      updateSharedScreen(id,chat.id,data,bot.id); updateSharedScreen(id,chat.id,data,bot.id);
    }
    assert.deepEqual(calls.map(call=>call.action.action),['click','type','key','click','type','key']);
    // Permission is for one screen session, never another bot/chat or a tool argument.
    assert.deepEqual(screenControlStatus(chat.id,'mia'),{controlEnabled:false,inputApproval:'each_action'});
    const other=createConversation('Other screen chat',bot.id);
    assert.deepEqual(screenControlStatus(other.id,bot.id),{controlEnabled:false,inputApproval:'each_action'});
    const frame=await readSharedScreen(chat.id,undefined,bot.id);
    await assert.rejects(executeTool('control_shared_window',{...actions[0],frame_id:frame.result.frame_id,inputApproval:'session'},context),/inputApproval is unknown/);
    stopSharedScreen(id); globalThis.__sparkScreenPicker.active=()=>true;
    const next=startSharedScreen(chat.id,'Replacement window',bot.id); updateSharedScreen(next,chat.id,data,bot.id);
    assert.deepEqual(screenControlStatus(chat.id,bot.id),{controlEnabled:false,inputApproval:'each_action'});
    await setScreenControl(next,chat.id,bot.id,true);
    assert.equal((await readSharedScreen(chat.id,undefined,bot.id)).result.inputApproval,'each_action');
  }
});

test('session click, text and key tolerate changing pixels while retaining the observed frame and user grant', async () => {
  const {bot,chat,id,data,calls}=await setup();
  const changed='data:image/jpeg;base64,YQ==';
  await setScreenControl(id,chat.id,bot.id,true,'session');
  for(const action of [{action:'click',x:500,y:500},{action:'type',text:'125.50'},{action:'key',key:'Tab'}]) {
    updateSharedScreen(id,chat.id,data,bot.id); updateSharedScreen(id,chat.id,data,bot.id);
    const before=await readSharedScreen(chat.id,undefined,bot.id);
    // A caret blink or a changing page element can happen before preparing or sending input.
    updateSharedScreen(id,chat.id,changed,bot.id);
    const op=prepareScreenAction(chat.id,bot.id,{...action,frame_id:before.result.frame_id});
    assert.equal(op.requiresApproval,false);
    updateSharedScreen(id,chat.id,data,bot.id);
    assert.equal((await op.execute()).sent,true); op.release();
  }
  assert.deepEqual(calls.map(call=>call.action.action),['click','type','key']);
  assert.equal(calls[1].action.text,'125.50');
  assert.equal(pendingApprovals(chat.id).length,0);
});

test('session input observations expire after fifteen seconds even when the live screen keeps updating', async t => {
  const {bot,chat,id,data,calls}=await setup();
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  for(const action of [{action:'click',x:500,y:500},{action:'type',text:'125.50'},{action:'key',key:'Tab'}]) {
    await setScreenControl(id,chat.id,bot.id,true,'session');
    updateSharedScreen(id,chat.id,data,bot.id); updateSharedScreen(id,chat.id,data,bot.id);
    let frame=await readSharedScreen(chat.id,undefined,bot.id);
    globalThis.__sparkScreenShare.observed.capturedAt-=15_001;
    updateSharedScreen(id,chat.id,data,bot.id);
    assert.throws(()=>prepareScreenAction(chat.id,bot.id,{...action,frame_id:frame.result.frame_id}),/\[expired\]/);
    await setScreenControl(id,chat.id,bot.id,true,'session');
    frame=await readSharedScreen(chat.id,undefined,bot.id);
    const op=prepareScreenAction(chat.id,bot.id,{...action,frame_id:frame.result.frame_id});
    globalThis.__sparkScreenShare.observed.capturedAt-=15_001;
    updateSharedScreen(id,chat.id,data,bot.id);
    await assert.rejects(op.execute(),/\[expired\]/); op.release();
    await setScreenControl(id,chat.id,bot.id,true,'session');
    frame=await readSharedScreen(chat.id,undefined,bot.id);
    assert.throws(()=>prepareScreenAction(chat.id,bot.id,{...action,frame_id:'different-observation'}),/\[frame_id_mismatch\]/);
    await setScreenControl(id,chat.id,bot.id,true,'session');
    frame=await readSharedScreen(chat.id,undefined,bot.id);
    globalThis.__sparkScreenShare.observed.capturedAt-=15_000;
    const boundary=prepareScreenAction(chat.id,bot.id,{...action,frame_id:frame.result.frame_id});
    assert.equal((await boundary.execute()).sent,true); boundary.release();
  }
  t.mock.timers.reset();
  assert.equal(calls.length,3,'only the observations at the accepted age boundary dispatch');
});

test('session input retains live run and action bounds', async () => {
  const {bot,chat,id,temp,calls,data}=await setup(); await setScreenControl(id,chat.id,bot.id,true,'session');
  const entry=beginRun(chat.id,temp.path,'test','test-model');
  cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
  const context={bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal};
  const args={action:'click',x:500,y:500,frame_id:(await readSharedScreen(chat.id,undefined,bot.id)).result.frame_id};
  updateSharedScreen(id,chat.id,data,bot.id);
  await assert.rejects(executeTool('control_shared_window',{...args,x:1001},context),/from 0 to 1000/);
  await assert.rejects(executeTool('control_shared_window',{action:'type',text:'line\nEnter',frame_id:args.frame_id},context),/control characters/);
  stopRun(entry.run.id);
  await assert.rejects(executeTool('control_shared_window',args,{...context,signal:undefined}),/active.*run|run.*active|Stopped/i);
  assert.equal(calls.length,0); assert.equal(pendingApprovals(chat.id).length,0);
});

test('upgrading to session input cancels an existing per-action approval instead of approving it', async () => {
  const {bot,chat,id,temp,calls}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  const entry=beginRun(chat.id,temp.path,'test','test-model');
  cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
  const context={bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal};
  const action={action:'click',x:500,y:500,frame_id:(await readSharedScreen(chat.id,undefined,bot.id)).result.frame_id};
  const result=executeTool('control_shared_window',action,context), rejected=assert.rejects(result);
  const approval=await pending(chat.id);
  await setScreenControl(id,chat.id,bot.id,true,'session'); await rejected;
  assert.equal(calls.length,0); assert.equal(pendingApprovals(chat.id).length,0);
  assert.throws(()=>decideApproval(approval.id,entry.run.id,true),/expired/);
  assert.equal(screenControlStatus(chat.id,bot.id).inputApproval,'session');
  assert.throws(()=>prepareScreenAction(chat.id,bot.id,action),/\[missing_frame\]/);
});

test('downgrading session input aborts in-flight native work and requires new per-action approval', async () => {
  const {bot,chat,id,temp,calls,data}=await setup(); await setScreenControl(id,chat.id,bot.id,true,'session');
  const entry=beginRun(chat.id,temp.path,'test','test-model');
  cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
  const context={bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal};
  const action={action:'type',text:'Relay test',frame_id:(await readSharedScreen(chat.id,undefined,bot.id)).result.frame_id};
  const execute=globalThis.__sparkWindowInput.execute; let entered, nativeSignal;
  const enteredPromise=new Promise(resolve=>{entered=resolve;});
  globalThis.__sparkWindowInput.execute=async (_target,_action,signal)=>{
    nativeSignal=signal; entered();
    await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  };
  const result=executeTool('control_shared_window',action,context), rejected=assert.rejects(result);
  await enteredPromise; assert.equal(pendingApprovals(chat.id).length,0);
  await setScreenControl(id,chat.id,bot.id,true,'each_action'); await rejected;
  assert.equal(nativeSignal.aborted,true); assert.equal(calls.length,0);
  assert.deepEqual(screenControlStatus(chat.id,bot.id),{controlEnabled:true,inputApproval:'each_action'});
  updateSharedScreen(id,chat.id,data,bot.id); updateSharedScreen(id,chat.id,data,bot.id);
  globalThis.__sparkWindowInput.execute=execute;
  action.frame_id=(await readSharedScreen(chat.id,undefined,bot.id)).result.frame_id;
  const next=executeTool('control_shared_window',action,context), nextRejected=assert.rejects(next);
  const approval=await pending(chat.id); assert.equal(calls.length,0);
  decideApproval(approval.id,entry.run.id,false); await nextRejected; assert.equal(calls.length,0);
});

test('session input consent never bypasses shell approval', async () => {
  const {bot,chat,id,temp,calls}=await setup(); saveHarnessSettings({...harnessSettings(),approvalMode:'ask'});
  await setScreenControl(id,chat.id,bot.id,true,'session');
  const entry=beginRun(chat.id,temp.path,'test','test-model');
  cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
  const result=executeTool('run_command',{command:"Write-Output 'FIXTURE_ONLY'"},{bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal});
  const rejected=assert.rejects(result), approval=await pending(chat.id);
  assert.equal(approval.tool,'run_command'); decideApproval(approval.id,entry.run.id,false); await rejected;
  assert.equal(calls.length,0);
});

test('scroll session consent requires a live matching run and never crosses grant scope', async () => {
  const {bot,chat,id,temp,calls,data}=await setup();
  const entry=beginRun(chat.id,temp.path,'test','test-model');
  cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
  const context={bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal};
  const action={action:'scroll',frame_id:(await readSharedScreen(chat.id,undefined,bot.id)).result.frame_id,x:500,y:500,steps:-2};
  await assert.rejects(executeTool('control_shared_window',action,context),/enable window control/);
  await setScreenControl(id,chat.id,bot.id,true);
  action.frame_id=(await readSharedScreen(chat.id,undefined,bot.id)).result.frame_id;
  await assert.rejects(executeTool('control_shared_window',action,{...context,runId:undefined}),/active.*run|run.*active/i);
  await assert.rejects(executeTool('control_shared_window',action,{...context,runId:'unknown-run'}),/active.*run|run.*active/i);
  const other=createConversation('Other screen chat',bot.id);
  await assert.rejects(executeTool('control_shared_window',action,{...context,conversationId:other.id}));
  await assert.rejects(executeTool('control_shared_window',action,{...context,bot:getBot('researcher')}));
  await setScreenControl(id,chat.id,bot.id,false);
  await assert.rejects(executeTool('control_shared_window',action,context),/enable window control/);
  await setScreenControl(id,chat.id,bot.id,true);
  action.frame_id=(await readSharedScreen(chat.id,undefined,bot.id)).result.frame_id;
  stopRun(entry.run.id);
  // Even if a caller omits the run's signal, a stopped run cannot use the grant.
  await assert.rejects(executeTool('control_shared_window',action,{...context,signal:undefined}),/active.*run|run.*active|Stopped/i);
  stopSharedScreen(id);
  globalThis.__sparkScreenPicker.active=()=>true; // The user chooses a source again.
  const replacement=startSharedScreen(chat.id,'Fixture window',bot.id);
  updateSharedScreen(replacement,chat.id,data,bot.id);
  assert.equal(hasScreenControl(chat.id,bot.id),false);
  assert.equal(calls.length,0); assert.equal(pendingApprovals(chat.id).length,0);
});

test('per-action click, text and key still reject changed pixels before and after approval', async () => {
  const {bot,chat,id,data,calls}=await setup();
  for(const action of [{action:'click',x:500,y:500},{action:'type',text:'Relay test'},{action:'key',key:'Enter'}]) {
    await setScreenControl(id,chat.id,bot.id,true);
    updateSharedScreen(id,chat.id,data,bot.id);
    const frame=await readSharedScreen(chat.id,undefined,bot.id), args={...action,frame_id:frame.result.frame_id};
    updateSharedScreen(id,chat.id,'data:image/jpeg;base64,YQ==',bot.id);
    assert.throws(()=>prepareScreenAction(chat.id,bot.id,args),/observed pixels changed/);
    updateSharedScreen(id,chat.id,data,bot.id);
    const op=prepareScreenAction(chat.id,bot.id,args);
    updateSharedScreen(id,chat.id,'data:image/jpeg;base64,YQ==',bot.id);
    await assert.rejects(op.execute(),/changed/); op.release();
  }
  assert.equal(calls.length,0);
});

test('per-action input retains its sixty-second observation limit for an approval wait', async t => {
  const {bot,chat,id,data,calls}=await setup();
  t.mock.timers.enable({apis:['Date'],now:Date.now()});
  await setScreenControl(id,chat.id,bot.id,true);
  let frame=await readSharedScreen(chat.id,undefined,bot.id);
  // Exactly 60 s by the mocked clock: this frame arrived in setup, before the mock, so subtracting from its own time
  // made it older than 60 s whenever a millisecond passed in between.
  globalThis.__sparkScreenShare.observed.capturedAt=Date.now()-60_000;
  const op=prepareScreenAction(chat.id,bot.id,{action:'type',text:'125.50',frame_id:frame.result.frame_id});
  assert.equal(op.requiresApproval,true);
  assert.equal((await op.execute()).sent,true); op.release();
  updateSharedScreen(id,chat.id,data,bot.id); updateSharedScreen(id,chat.id,data,bot.id);
  frame=await readSharedScreen(chat.id,undefined,bot.id);
  globalThis.__sparkScreenShare.observed.capturedAt-=60_001;
  assert.throws(()=>prepareScreenAction(chat.id,bot.id,{action:'type',text:'125.50',frame_id:frame.result.frame_id}),/\[expired\]/);
  t.mock.timers.reset();
  assert.equal(calls.length,1);
});

test('scroll still rejects changed source, replaced or revoked permission and expired observations', async () => {
  const {bot,chat,id,data,calls}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  const source=globalThis.__sparkScreenPicker.target;
  const prepare=async()=>{ const frame=await readSharedScreen(chat.id,undefined,bot.id); return prepareScreenAction(chat.id,bot.id,{action:'scroll',frame_id:frame.result.frame_id,x:500,y:500,steps:-2}); };
  let op=await prepare(); globalThis.__sparkScreenPicker.target=()=>({id:'window:456:0',name:'Other window'});
  await assert.rejects(op.execute(),/changed/); op.release();
  globalThis.__sparkScreenPicker.target=source;
  op=await prepare(); await setScreenControl(id,chat.id,bot.id,true);
  await assert.rejects(op.execute()); op.release();
  op=await prepare(); await setScreenControl(id,chat.id,bot.id,false);
  await assert.rejects(op.execute()); op.release();
  await setScreenControl(id,chat.id,bot.id,true);
  const frame=await readSharedScreen(chat.id,undefined,bot.id);
  globalThis.__sparkScreenShare.observed.capturedAt-=60_001;
  updateSharedScreen(id,chat.id,data,bot.id);
  assert.throws(()=>prepareScreenAction(chat.id,bot.id,{action:'scroll',frame_id:frame.result.frame_id,x:500,y:500,steps:-2}),/expired/);
  op=await prepare(); globalThis.__sparkScreenShare.observed.capturedAt-=60_001;
  await assert.rejects(op.execute(),/expired/); op.release();
  await setScreenControl(id,chat.id,bot.id,true);
  op=await prepare(); globalThis.__sparkScreenShare.updated-=16_000;
  await assert.rejects(op.execute(),/changed/); op.release();
  assert.equal(calls.length,0);
});

test('two stale actions pause only control and cannot loop through fresh frame IDs', async () => {
  const {bot,chat,id,data,calls}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  const changed='data:image/jpeg;base64,YQ==';
  let frame=await readSharedScreen(chat.id,undefined,bot.id);
  updateSharedScreen(id,chat.id,changed,bot.id);
  assert.throws(()=>prepareScreenAction(chat.id,bot.id,{action:'click',frame_id:frame.result.frame_id,x:500,y:500}),/Read the shared screen again/);
  assert.equal(hasScreenControl(chat.id,bot.id),true);
  updateSharedScreen(id,chat.id,data,bot.id);
  frame=await readSharedScreen(chat.id,undefined,bot.id);
  const op=prepareScreenAction(chat.id,bot.id,{action:'key',frame_id:frame.result.frame_id,key:'Enter'});
  updateSharedScreen(id,chat.id,changed,bot.id);
  await assert.rejects(op.execute(),/paused after two stale attempts.*Stop retrying/); op.release();
  assert.equal(hasScreenControl(chat.id,bot.id),false); assert.equal(hasSharedScreen(chat.id,bot.id),true);
  assert.ok(!availableTools(bot,chat.id).some(t=>t.function.name==='control_shared_window'));
  assert.throws(()=>prepareScreenAction(chat.id,bot.id,{action:'scroll',frame_id:frame.result.frame_id,x:500,y:500,steps:-2}),/user must enable/);
  assert.equal(calls.length,0);
  // Only a new user grant restores input and clears the previous failures.
  await setScreenControl(id,chat.id,bot.id,true); updateSharedScreen(id,chat.id,data,bot.id);
  frame=await readSharedScreen(chat.id,undefined,bot.id);
  const next=prepareScreenAction(chat.id,bot.id,{action:'scroll',frame_id:frame.result.frame_id,x:500,y:500,steps:-2});
  await next.execute(); next.release(); assert.equal(calls.length,1);
});

test('stale diagnostics distinguish missing, mismatched, expired and replaced observations', async () => {
  const {bot,chat,id}=await setup();
  const action={action:'scroll',x:500,y:500,steps:-2};
  await setScreenControl(id,chat.id,bot.id,true);
  assert.throws(()=>prepareScreenAction(chat.id,bot.id,{...action,frame_id:'not-read'}),/scroll canceled before preparation:.*\[missing_frame\]. No scroll was sent/);
  await setScreenControl(id,chat.id,bot.id,true);
  await readSharedScreen(chat.id,undefined,bot.id);
  assert.throws(()=>prepareScreenAction(chat.id,bot.id,{...action,frame_id:'wrong-id'}),/scroll canceled before preparation:.*\[frame_id_mismatch\]. No scroll was sent/);
  await setScreenControl(id,chat.id,bot.id,true);
  let frame=await readSharedScreen(chat.id,undefined,bot.id);
  globalThis.__sparkScreenShare.observed.capturedAt-=60_001;
  assert.throws(()=>prepareScreenAction(chat.id,bot.id,{...action,frame_id:frame.result.frame_id}),/scroll canceled before preparation:.*\[expired\]. No scroll was sent/);
  await setScreenControl(id,chat.id,bot.id,true);
  frame=await readSharedScreen(chat.id,undefined,bot.id);
  const op=prepareScreenAction(chat.id,bot.id,{...action,frame_id:frame.result.frame_id});
  await readSharedScreen(chat.id,undefined,bot.id);
  await assert.rejects(op.execute(),/scroll canceled before execution:.*\[read_replaced\]. No scroll was sent/); op.release();
});

test('successful scrolls followed by canceled clicks are diagnosed as clicks, with no sensitive diagnostic data', async () => {
  const {bot,chat,id,temp,data,calls}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  process.env.SPARK_LOG_DIR=join(temp.path,'isolated-logs');
  const entry=beginRun(chat.id,temp.path,'test','test-model');
  cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
  const context={bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal};
  for(const action of [{action:'scroll',x:500,y:500,steps:-8},{action:'scroll',x:715,y:600,steps:-10},{action:'click',x:715,y:980},{action:'click',x:715,y:980}]) {
    updateSharedScreen(id,chat.id,data,bot.id);
    updateSharedScreen(id,chat.id,data,bot.id);
    const frame=await readSharedScreen(chat.id,undefined,bot.id);
    const result=executeTool('control_shared_window',{...action,frame_id:frame.result.frame_id},context);
    if(action.action==='scroll') {
      await result; assert.equal(pendingApprovals(chat.id).length,0); continue;
    }
    const approval=await pending(chat.id);
    updateSharedScreen(id,chat.id,'data:image/jpeg;base64,YQ==',bot.id);
    const expected=assert.rejects(result,/^Error: click canceled after approval: the observed pixels changed \[pixels_changed\]. No click was sent/);
    decideApproval(approval.id,entry.run.id,true); await expected;
  }
  assert.deepEqual(calls.map(call=>call.action.action),['scroll','scroll']);
  assert.equal(hasScreenControl(chat.id,bot.id),false); assert.equal(hasSharedScreen(chat.id,bot.id),true);
  const events=readFileSync(join(process.env.SPARK_LOG_DIR,'spark-chat.log'),'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(event=>event.event==='screen.control.stale');
  assert.equal(events.length,2);
  for(const [index,event] of events.entries()) {
    assert.equal(event.action,'click'); assert.equal(event.phase,'after_approval'); assert.equal(event.reason,'pixels_changed');
    assert.equal(event.staleFailures,index+1); assert.equal(event.expiredFailures,0); assert.equal(event.controlPaused,index===1);
    assert.equal(typeof event.observationAgeMs,'number'); assert.equal(typeof event.liveFrameAgeMs,'number');
    assert.deepEqual(Object.keys(event).sort(),['ts','level','event','pid','action','phase','reason','staleFailures','expiredFailures','controlPaused','observationAgeMs','liveFrameAgeMs'].sort());
  }
});

test('a successful action clears the stale streak; native failure pauses control immediately', async () => {
  const {bot,chat,id,data}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  const stale=async()=>{
    updateSharedScreen(id,chat.id,data,bot.id);
    updateSharedScreen(id,chat.id,data,bot.id);
    const frame=await readSharedScreen(chat.id,undefined,bot.id);
    updateSharedScreen(id,chat.id,'data:image/jpeg;base64,YQ==',bot.id);
    return ()=>prepareScreenAction(chat.id,bot.id,{action:'click',frame_id:frame.result.frame_id,x:500,y:500});
  };
  assert.throws(await stale(),/Read the shared screen again/);
  updateSharedScreen(id,chat.id,data,bot.id);
  let frame=await readSharedScreen(chat.id,undefined,bot.id);
  let op=prepareScreenAction(chat.id,bot.id,{action:'scroll',frame_id:frame.result.frame_id,x:500,y:500,steps:-2});
  await op.execute(); op.release();
  assert.throws(await stale(),/Read the shared screen again/); assert.equal(hasScreenControl(chat.id,bot.id),true);
  updateSharedScreen(id,chat.id,data,bot.id);
  frame=await readSharedScreen(chat.id,undefined,bot.id);
  globalThis.__sparkWindowInput.execute=async()=>{throw new Error('Native target changed');};
  op=prepareScreenAction(chat.id,bot.id,{action:'scroll',frame_id:frame.result.frame_id,x:500,y:500,steps:-2});
  await assert.rejects(op.execute(),/may have partly executed.*Do not retry automatically/); op.release();
  assert.equal(hasScreenControl(chat.id,bot.id),false); assert.equal(hasSharedScreen(chat.id,bot.id),true);
  updateSharedScreen(id,chat.id,data,bot.id); updateSharedScreen(id,chat.id,data,bot.id);
  frame=await readSharedScreen(chat.id,undefined,bot.id);
  assert.throws(()=>prepareScreenAction(chat.id,bot.id,{action:'scroll',frame_id:frame.result.frame_id,x:500,y:500,steps:-2}),/user must enable/);
});

/** A 1600 x 900 window: a button at (500, 500) of 1000, and optional extras drawn over it. */
async function windowFrame(...extras) {
  const box = (width, height, background, left, top) => ({ input: { create: { width, height, channels: 3, background } }, left, top });
  const image = sharp({ create: { width: 1600, height: 900, channels: 3, background: '#ffffff' } })
    .composite([box(160, 60, '#2050a0', 720, 420), ...extras.map(extra => box(...extra))]).jpeg({ quality: 65 });
  return 'data:image/jpeg;base64,' + (await image.toBuffer()).toString('base64');
}
const caret = [2, 24, '#000000', 200, 200];
const settled = () => globalThis.__sparkScreenShare.frameThumbnail.promise;

test('per-action approval tolerates a caret or spinner away from the point, but not a change at it', async () => {
  // Approvals used to need a byte-identical JPEG while frames refresh every 3 s: a blinking caret anywhere cancelled
  // the approved click, pushing users to session input (audit, 2026-10-21).
  const {bot,chat,id,calls}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  const [steady,blinked,spinner,changedButton,dialog]=await Promise.all([windowFrame(caret),windowFrame(),windowFrame(caret,[24,24,'#808080',1300,150]),
    windowFrame(caret,[160,60,'#d03030',720,420]),windowFrame(caret,[700,400,'#404040',450,250])]);
  // Twice: an action asks for a fresh frame after it before the next observation (the post-input barrier).
  const observe=async()=>{ for (let n=0;n<2;n++) updateSharedScreen(id,chat.id,steady,bot.id); await settled(); return (await readSharedScreen(chat.id,undefined,bot.id)).result.frame_id; };
  const show=async data=>{ updateSharedScreen(id,chat.id,data,bot.id); await settled(); };
  const attempt=async (action,data)=>{
    const frame_id=await observe(); await show(data);
    const operation=prepareScreenAction(chat.id,bot.id,{...action,frame_id});
    try { assert.equal(operation.requiresApproval,true); await operation.execute(); } finally { operation.release(); }
  };
  await attempt({action:'click',x:500,y:500},blinked);
  await attempt({action:'click',x:500,y:500},spinner);
  await attempt({action:'type',text:'42'},blinked);
  assert.deepEqual(calls.map(call=>call.action.action),['click','click','type'],'none of these changed what the action aims at');
  await assert.rejects(attempt({action:'click',x:500,y:500},changedButton),/click canceled before approval: the observed pixels changed \[pixels_changed\]/);
  await assert.rejects(attempt({action:'type',text:'42'},dialog),/\[pixels_changed\]/,'a native type needs nearly the whole frame unchanged');
  assert.equal(calls.length,3);
  // A change that lands after approval is caught too, with copies made only after the decision.
  await setScreenControl(id,chat.id,bot.id,true);
  const frame_id=await observe();
  const operation=prepareScreenAction(chat.id,bot.id,{action:'click',x:500,y:500,frame_id});
  updateSharedScreen(id,chat.id,changedButton,bot.id);
  await assert.rejects(operation.execute(),/click canceled after approval: the observed pixels changed \[pixels_changed\]/); operation.release();
  // A frame that cannot be decoded is never "alike".
  const unreadable=await observe(); updateSharedScreen(id,chat.id,'data:image/jpeg;base64,YQ==',bot.id); await settled();
  assert.throws(()=>prepareScreenAction(chat.id,bot.id,{action:'click',x:500,y:500,frame_id:unreadable}),/\[pixels_changed\]/);
});

test('per-action approval sees a recoloured control at the point even when its brightness is the same', async () => {
  // Review 2026-10-21: frames were compared in greyscale, where a green #2e7d32 "Save" and a red #d03030 "Delete" of the
  // same shape are one grey level apart, so the approved click went to the changed control.
  const {bot,chat,id,calls}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  const [green,greenBlinked,red]=await Promise.all([windowFrame(caret,[160,60,'#2e7d32',720,420]),windowFrame([160,60,'#2e7d32',720,420]),
    windowFrame(caret,[160,60,'#d03030',720,420])]);
  const attempt=async data=>{
    for (let n=0;n<2;n++) updateSharedScreen(id,chat.id,green,bot.id); await settled();
    const frame_id=(await readSharedScreen(chat.id,undefined,bot.id)).result.frame_id;
    updateSharedScreen(id,chat.id,data,bot.id); await settled();
    const operation=prepareScreenAction(chat.id,bot.id,{action:'click',x:500,y:500,frame_id});
    try { await operation.execute(); } finally { operation.release(); }
  };
  await attempt(greenBlinked);
  await assert.rejects(attempt(red),/click canceled before approval: the observed pixels changed \[pixels_changed\]/);
  assert.equal(calls.length,1);
});

test('a Chrome type or key under per-action approval relies on the scroll-bound binding, not on pixels', async () => {
  const {bot,chat,id,calls}=await setup();
  globalThis.__sparkScreenPicker.target=()=>({id:'chrome:fixture',name:'Fixture tab'});
  const [steady,dialog]=await Promise.all([windowFrame(caret),windowFrame(caret,[700,400,'#404040',450,250])]);
  for (const [scrollBound,allowed] of [[true,true],[false,false]]) {
    const target={relayTransport:'chrome',binding:{sourceId:'chrome:fixture',binding:`document-${scrollBound}`,...(scrollBound?{scrollBound}:{})}};
    for (let n=0;n<2;n++) updateSharedScreen(id,chat.id,steady,bot.id,undefined,target);
    await setScreenControl(id,chat.id,bot.id,true);
    const frame_id=(await readSharedScreen(chat.id,undefined,bot.id)).result.frame_id;
    updateSharedScreen(id,chat.id,dialog,bot.id,undefined,target); await settled();
    const prepare=()=>prepareScreenAction(chat.id,bot.id,{action:'key',key:'Tab',frame_id});
    if (allowed) { const operation=prepare(); await operation.execute(); operation.release(); }
    else assert.throws(prepare,/\[pixels_changed\]/,'extension 0.3.4 binds no scroll position: pixels decide');
  }
  assert.deepEqual(calls.map(call=>call.action.action),['key']);
});

test('in a terminal window, session input still asks for typing and Enter, and says when the text is a risky command', async () => {
  // One "Allow clicks, typing and keys without asking" on PowerShell let the agent, or text injected into it, type and
  // Enter any command with none of run_command's checks (audit, 2026-10-21).
  const {bot,chat,id,temp,calls,data}=await setup();
  globalThis.__sparkWindowInput.inspect=async()=>({hwnd:'123',pid:123,executable:'C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal_1.21\\WindowsTerminal.exe'});
  await setScreenControl(id,chat.id,bot.id,true,'session');
  assert.deepEqual(screenControlStatus(chat.id,bot.id),{controlEnabled:true,inputApproval:'session',terminal:true});
  const read=async()=>{ for (let n=0;n<2;n++) updateSharedScreen(id,chat.id,data,bot.id); return (await readSharedScreen(chat.id,undefined,bot.id)).result.frame_id; };
  for (const [action,asks] of [[{action:'type',text:'dir'},true],[{action:'key',key:'Enter'},true],[{action:'key',key:'Tab'},false],[{action:'click',x:500,y:500},false],[{action:'scroll',x:500,y:500,steps:1},false]]) {
    const operation=prepareScreenAction(chat.id,bot.id,{...action,frame_id:await read()});
    assert.equal(operation.requiresApproval,asks,JSON.stringify(action));
    assert.equal(Boolean(operation.warning),asks,JSON.stringify(action)); operation.release();
  }
  const risky=prepareScreenAction(chat.id,bot.id,{action:'type',text:'Stop-Process -Name chrome -Force',frame_id:await read()});
  assert.match(risky.warning,/^This window is a terminal: typed text can run a command.*Ends processes this task did not start.*Matched: Stop-Process/); risky.release();
  // The warning reaches the approval card with the action itself.
  const entry=beginRun(chat.id,temp.path,'test','test-model');
  cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
  const context={bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal};
  const typing=executeTool('control_shared_window',{action:'type',text:'Stop-Process -Name chrome -Force',frame_id:await read()},context);
  const approval=await pending(chat.id);
  assert.match(approval.args.warning,/Matched: Stop-Process/); assert.equal(approval.args.text,'Stop-Process -Name chrome -Force');
  decideApproval(approval.id,entry.run.id,false); await assert.rejects(typing);
  assert.equal(calls.length,0,'nothing was typed');
  // Any other window keeps session input as granted.
  globalThis.__sparkWindowInput.inspect=async()=>({hwnd:'123',pid:123,executable:'C:\\Windows\\System32\\notepad.exe'});
  await setScreenControl(id,chat.id,bot.id,true,'session');
  assert.deepEqual(screenControlStatus(chat.id,bot.id),{controlEnabled:true,inputApproval:'session'});
  const notepad=prepareScreenAction(chat.id,bot.id,{action:'type',text:'Stop-Process -Name chrome -Force',frame_id:await read()});
  assert.equal(notepad.requiresApproval,false); assert.equal(notepad.warning,undefined); notepad.release();
});

test('in a terminal, typing and Enter approved over 15 s after the screen read still run: they ask, so they have the per-action bound', async () => {
  // Review 2026-10-21: they kept session input's 15 s bound, so the user's own decision time expired them - approved after
  // 20 s, canceled as [expired] "before execution", and three such approvals ended control.
  const {bot,chat,id,temp,calls,data}=await setup();
  globalThis.__sparkWindowInput.inspect=async()=>({hwnd:'123',pid:123,executable:'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'});
  await setScreenControl(id,chat.id,bot.id,true,'session');
  const entry=beginRun(chat.id,temp.path,'test','test-model');
  cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
  const context={bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal};
  const read=async()=>{ for (let n=0;n<2;n++) updateSharedScreen(id,chat.id,data,bot.id); return (await readSharedScreen(chat.id,undefined,bot.id)).result.frame_id; };
  const approveAfter=async(action,ms)=>{
    const sending=executeTool('control_shared_window',{...action,frame_id:await read()},context);
    const approval=await pending(chat.id);
    globalThis.__sparkScreenShare.observed.capturedAt-=ms;
    decideApproval(approval.id,entry.run.id,true);
    return sending;
  };
  for (const action of [{action:'type',text:'git status'},{action:'key',key:'Enter'}])
    assert.equal((await approveAfter(action,20_000)).result.sent,true,JSON.stringify(action));
  assert.deepEqual(calls.map(call=>call.action.action),['type','key']);
  await assert.rejects(approveAfter({action:'type',text:'dir'},60_001),/^Error: type canceled after approval: the observed frame expired \[expired\]\. No type was sent/);
  assert.equal(calls.length,2);
});

test('terminal hosts are recognised by their executable, not by a window title', async () => {
  const { shellHostWindow } = await import('../lib/integrations/sharedScreen.ts');
  for (const path of ['C:\\Windows\\System32\\conhost.exe','C:\\Windows\\System32\\cmd.exe','C:\\Program Files\\PowerShell\\7\\pwsh.exe','C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe','C:\\Windows\\System32\\wsl.exe','C:\\Program Files\\Git\\usr\\bin\\mintty.exe','C:\\Windows\\System32\\OpenSSH\\ssh.exe','C:/x/WindowsTerminal.exe','C:\\x\\OpenConsole.exe'])
    assert.equal(shellHostWindow(path),true,path);
  for (const path of ['C:\\Windows\\System32\\notepad.exe','C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe','C:\\x\\cmd.exe.bak','C:\\x\\mycmd.exe',undefined,42])
    assert.equal(shellHostWindow(path),false,String(path));
  const page=readFileSync(new URL('../app/ScreenShare.tsx',import.meta.url),'utf8');
  assert.match(page,/\{terminal && <small role="note">\{terminal === "shell" \? "This window is a terminal: typing and Enter can run commands, so they still ask each time\." : "This window can show a terminal panel: Enter can run a command there, so it still asks each time\."\}<\/small>\}/);
  assert.match(page,/const terminalKind = \(status: ControlStatus\) => !status\.controlEnabled \? null : status\.terminal === true \? "shell" : status\.integratedTerminal === true \? "editor" : null;/);
  assert.equal(page.match(/setTerminal\(terminalKind\(status\)\);/g)?.length,2,'both the frame and the control answers decide');
});

test('in an editor that can show a terminal panel, session input still asks for Enter, and only for Enter', async () => {
  // Review 2026-10-21: only stand-alone terminals were recognised, so VS Code shared with session input let the agent,
  // or text injected into what it read, type a command into its terminal panel and press Enter unasked.
  const {bot,chat,id,calls,data}=await setup();
  const { terminalIdeWindow } = await import('../lib/integrations/sharedScreen.ts');
  for (const path of ['C:\\Users\\fixture\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe','C:\\x\\Code - Insiders.exe','C:\\x\\Cursor.exe',
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\Common7\\IDE\\devenv.exe','C:\\x\\idea64.exe','C:\\x\\pycharm64.exe','C:\\x\\rider64.exe'])
    assert.equal(terminalIdeWindow(path),true,path);
  for (const path of ['C:\\Windows\\System32\\notepad.exe','C:\\x\\codex.exe','C:\\x\\Code.exe.bak','C:\\x\\WindowsTerminal.exe',undefined])
    assert.equal(terminalIdeWindow(path),false,String(path));
  globalThis.__sparkWindowInput.inspect=async()=>({hwnd:'123',pid:123,executable:'C:\\Users\\fixture\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe'});
  await setScreenControl(id,chat.id,bot.id,true,'session');
  assert.deepEqual(screenControlStatus(chat.id,bot.id),{controlEnabled:true,inputApproval:'session',integratedTerminal:true});
  const read=async()=>{ for (let n=0;n<2;n++) updateSharedScreen(id,chat.id,data,bot.id); return (await readSharedScreen(chat.id,undefined,bot.id)).result.frame_id; };
  for (const [action,asks] of [[{action:'key',key:'Enter'},true],[{action:'type',text:'git status'},false],[{action:'key',key:'Tab'},false],[{action:'click',x:500,y:500},false]]) {
    const operation=prepareScreenAction(chat.id,bot.id,{...action,frame_id:await read()});
    assert.equal(operation.requiresApproval,asks,JSON.stringify(action));
    if (asks) assert.match(operation.warning,/^This window can show a terminal panel, where Enter runs the line typed there, so Enter is approved one action at a time/);
    else assert.equal(operation.warning,undefined,JSON.stringify(action));
    operation.release();
  }
  assert.equal(calls.length,0);
});

test('a failing in-flight native action never revokes a replacement user grant or restores stopped control', async () => {
  for(const replace of [true,false]) {
    const {bot,chat,id,calls,data}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
    const native=globalThis.__sparkWindowInput.execute;
    let reject;
    globalThis.__sparkWindowInput.execute=()=>new Promise((_,fail)=>{reject=fail;});
    let frame=await readSharedScreen(chat.id,undefined,bot.id);
    const op=prepareScreenAction(chat.id,bot.id,{action:'type',text:'Relay test',frame_id:frame.result.frame_id});
    const rejected=assert.rejects(op.execute(),/may have partly executed/);
    await setScreenControl(id,chat.id,bot.id,replace);
    reject(new Error('Native timeout after partial input')); await rejected; op.release();
    updateSharedScreen(id,chat.id,data,bot.id); updateSharedScreen(id,chat.id,data,bot.id);
    frame=await readSharedScreen(chat.id,undefined,bot.id);
    assert.equal(hasScreenControl(chat.id,bot.id),replace); assert.equal(hasSharedScreen(chat.id,bot.id),true);
    globalThis.__sparkWindowInput.execute=native;
    if(replace) {
      const next=prepareScreenAction(chat.id,bot.id,{action:'scroll',frame_id:frame.result.frame_id,x:500,y:500,steps:-2});
      await next.execute(); next.release(); assert.equal(calls.length,1);
    } else assert.equal(calls.length,0);
  }
});

test('native failures retain fixed diagnostics without exposing arbitrary error text or codes', async () => {
  const {bot,chat,id,data,temp}=await setup();
  process.env.SPARK_LOG_DIR=join(temp.path,'logs');
  const examples = [
    {code:'focus_lost',reason:'focus_lost',message:/selected window lost focus/},
    {code:'target_covered',reason:'target_covered',message:/another window covers the approved point/},
    {code:'window_minimized',reason:'window_minimized',message:/selected window is minimized/},
    {code:'scroll_incomplete',reason:'scroll_incomplete',message:/accepted only part of the scroll input/},
    {code:'C:\\Private\\provider-secret',reason:'input_failed'},
    {code:'constructor',reason:'input_failed'},
    {code:{private:'provider-secret'},reason:'input_failed'},
    {reason:'input_failed'},
  ];
  for(const example of examples) {
    updateSharedScreen(id,chat.id,data,bot.id);
    updateSharedScreen(id,chat.id,data,bot.id);
    await setScreenControl(id,chat.id,bot.id,true);
    const frame=await readSharedScreen(chat.id,undefined,bot.id);
    globalThis.__sparkWindowInput.execute=async()=>{throw Object.assign(new Error('C:\\Private\\provider-secret'),{code:example.code});};
    const op=prepareScreenAction(chat.id,bot.id,{action:'scroll',frame_id:frame.result.frame_id,x:500,y:500,steps:-2});
    await assert.rejects(op.execute(),error=>{
      assert.equal(error.code,example.reason);
      assert.ok(error.message.includes(`[${example.reason}]`));
      if(example.message) assert.match(error.message,example.message);
      assert.doesNotMatch(error.message,/Private|provider-secret|constructor/);
      assert.match(error.message,/Do not retry automatically/);
      return true;
    });
    op.release();
    assert.equal(hasScreenControl(chat.id,bot.id),false);
    assert.equal(hasSharedScreen(chat.id,bot.id),true);
  }
  const events=readFileSync(join(process.env.SPARK_LOG_DIR,'spark-chat.log'),'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(event=>event.event==='screen.control.native_failed');
  assert.deepEqual(events.map(event=>event.reason),examples.map(example=>example.reason));
  assert.ok(events.every(event=>event.action==='scroll'));
  for(const event of events) assert.deepEqual(Object.keys(event).sort(),['ts','level','event','pid','action','reason'].sort());
  assert.doesNotMatch(JSON.stringify(events),/Private|provider-secret|constructor/);
});

test('post-input verification excludes the old frame and one already in-flight upload', async () => {
  const {bot,chat,id,data}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  const fresh='data:image/jpeg;base64,'+(await sharp({create:{width:10,height:10,channels:3,background:'#abcdef'}}).jpeg().toBuffer()).toString('base64');
  for(const action of [{action:'scroll',x:500,y:500,steps:-2},{action:'click',x:500,y:500},{action:'type',text:'Relay test'},{action:'key',key:'Enter'}]) {
    updateSharedScreen(id,chat.id,data,bot.id);
    const before=await readSharedScreen(chat.id,undefined,bot.id);
    const operation=prepareScreenAction(chat.id,bot.id,{...action,frame_id:before.result.frame_id});
    await operation.execute(); operation.release();
    let settled=false;
    const reading=readSharedScreen(chat.id,undefined,bot.id).then(result=>{settled=true;return result;});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(settled,false,'an immediate read cannot reuse pre-input pixels');
    updateSharedScreen(id,chat.id,data,bot.id); // Captured before input, uploaded afterwards.
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(settled,false,'one upload cannot prove a new capture cycle');
    updateSharedScreen(id,chat.id,fresh,bot.id);
    const after=await reading;
    assert.notEqual(after.result.sha256,before.result.sha256);
    assert.equal(globalThis.__sparkScreenShare.observed.data,fresh);
  }
});

test('an on-demand tagged frame is kept when focus return is unavailable or declined', async () => {
  for(const returnResult of [false,undefined]) {
  const {bot,chat,id,temp,calls}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  const fresh='data:image/jpeg;base64,'+(await sharp({create:{width:10,height:10,channels:3,background:'#abcdef'}}).jpeg().toBuffer()).toString('base64');
  const before=await readSharedScreen(chat.id,undefined,bot.id), events=[];
  const entry=beginRun(chat.id,temp.path,'test','test-model');
  cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
  const native=globalThis.__sparkWindowInput.execute;
  let nativeTarget,nativeSignal,restored;
  globalThis.__sparkWindowInput.execute=async(target,action,signal)=>{
    nativeTarget=target; nativeSignal=signal; events.push('native-start');
    const result=await native(target,action,signal); events.push('native-end'); return result;
  };
  globalThis.__sparkScreenRequestFrame=(shareId,requestId)=>{
    events.push('frame-request');
    updateSharedScreen(shareId,chat.id,fresh,bot.id,requestId);
  };
  globalThis.__sparkWindowInput.restoreFocus=async(target,signal)=>{
    events.push('restore');
    restored={target,signal,busy:globalThis.__sparkScreenShare.busy,observed:globalThis.__sparkScreenShare.observed};
    return returnResult;
  };
  const result=await executeTool('control_shared_window',{action:'scroll',frame_id:before.result.frame_id,x:500,y:500,steps:-2},
    {bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal});
  assert.equal(calls.length,1); assert.equal(pendingApprovals(chat.id).length,0);
  assert.deepEqual(events,['native-start','native-end','frame-request','restore']);
  assert.equal(result.result.sent,true);
  assert.equal(result.images.length,1);
  assert.notEqual(result.result.postActionScreen.sha256,before.result.sha256);
  assert.equal(result.result.postActionScreen.frame_id,restored.observed.id);
  assert.equal(restored.observed.data,fresh);
  assert.equal(restored.target,nativeTarget); assert.equal(restored.signal,nativeSignal);
  assert.equal(restored.busy,true); assert.equal(globalThis.__sparkScreenShare.busy,false);
  }
});

test('successful focus return gives every action a new frame barrier and ignores a pre-return queued upload', async () => {
  for(const action of [{action:'scroll',x:500,y:500,steps:-2},{action:'click',x:500,y:500},{action:'type',text:'125.50'},{action:'key',key:'Tab'}]) {
    const {bot,chat,id,temp,calls,data}=await setup(); await setScreenControl(id,chat.id,bot.id,true,'session');
    const returned='data:image/jpeg;base64,'+(await sharp({create:{width:10,height:10,channels:3,background:'#abcdef'}}).jpeg().toBuffer()).toString('base64');
    const before=await readSharedScreen(chat.id,undefined,bot.id), requests=[], events=[];
    const entry=beginRun(chat.id,temp.path,'test','test-model');
    cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
    let notify,restored;
    const returnCaptureRequested=new Promise(resolve=>{notify=resolve;});
    globalThis.__sparkScreenRequestFrame=(shareId,requestId)=>{
      requests.push(requestId); events.push('capture');
      if(requests.length===1) updateSharedScreen(shareId,chat.id,data,bot.id,requestId);
      else notify();
    };
    globalThis.__sparkWindowInput.restoreFocus=async(_target,signal)=>{
      signal.throwIfAborted(); events.push('return'); restored=globalThis.__sparkScreenShare.observed;
      // This upload started before focus changed and cannot prove the final visible state.
      updateSharedScreen(id,chat.id,data,bot.id,requests[0]);
      return true;
    };
    let settled=false;
    const result=executeTool('control_shared_window',{...action,frame_id:before.result.frame_id},
      {bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal})
      .then(value=>{settled=true;return value;});
    await returnCaptureRequested;
    assert.deepEqual(events,['capture','return','capture']);
    assert.equal(requests.length,2); assert.notEqual(requests[0],requests[1]);
    assert.ok(restored,'the first post-input frame is read before returning focus');
    assert.equal(globalThis.__sparkScreenShare.observed,undefined,'the pre-return observation cannot authorize another action');
    assert.equal(globalThis.__sparkScreenShare.busy,true);
    updateSharedScreen(id,chat.id,data,bot.id,requests[0]);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(settled,false,'one late upload tagged for the first request is not a post-return frame');
    updateSharedScreen(id,chat.id,returned,bot.id,requests[1]);
    const outcome=await result;
    assert.equal(outcome.result.sent,true); assert.equal(outcome.images.length,1);
    assert.notEqual(outcome.result.postActionScreen.frame_id,restored.id);
    assert.equal(outcome.result.postActionScreen.frame_id,globalThis.__sparkScreenShare.observed.id);
    assert.equal(globalThis.__sparkScreenShare.observed.data,returned);
    assert.equal(globalThis.__sparkScreenShare.busy,false); assert.equal(calls.length,1);
    assert.equal(pendingApprovals(chat.id).length,0);
  }
});

test('post-return capture timeout reports sent but unverified without reusing the pre-return image', async t => {
  const {bot,chat,id,temp,calls,data}=await setup(); await setScreenControl(id,chat.id,bot.id,true,'session');
  const before=await readSharedScreen(chat.id,undefined,bot.id), entry=beginRun(chat.id,temp.path,'test','test-model');
  cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
  let notify,requests=0,returns=0;
  const returnCaptureRequested=new Promise(resolve=>{notify=resolve;});
  globalThis.__sparkScreenRequestFrame=(shareId,requestId)=>{
    if(++requests===1) updateSharedScreen(shareId,chat.id,data,bot.id,requestId);
    else notify();
  };
  globalThis.__sparkWindowInput.restoreFocus=async(_target,signal)=>{signal.throwIfAborted();returns++;return true;};
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  const pendingResult=executeTool('control_shared_window',{action:'type',text:'125.50',frame_id:before.result.frame_id},
    {bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal});
  await returnCaptureRequested; await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(8_000);
  const result=await pendingResult; t.mock.timers.reset();
  assert.equal(result.result.sent,true); assert.equal(result.result.postActionScreen,null);
  assert.match(result.result.verification,/Do not repeat the action/);
  assert.equal(result.images,undefined); assert.equal(calls.length,1); assert.equal(returns,1);
  assert.equal(globalThis.__sparkScreenShare.observed,undefined); assert.equal(globalThis.__sparkScreenShare.busy,false);
});

test('Stop and replacement scope preserve sent input but never expose the pre-return frame', async () => {
  for(const mode of ['control','share','replace']) {
    const {bot,chat,id,temp,calls,data}=await setup(); await setScreenControl(id,chat.id,bot.id,true,'session');
    const before=await readSharedScreen(chat.id,undefined,bot.id), previous=globalThis.__sparkScreenShare;
    const entry=beginRun(chat.id,temp.path,'test','test-model');
    cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
    let notify,requests=0,returns=0;
    const returnCaptureRequested=new Promise(resolve=>{notify=resolve;});
    globalThis.__sparkScreenRequestFrame=(shareId,requestId)=>{
      if(++requests===1) updateSharedScreen(shareId,chat.id,data,bot.id,requestId);
      else notify();
    };
    globalThis.__sparkWindowInput.restoreFocus=async(_target,signal)=>{signal.throwIfAborted();returns++;return true;};
    const result=executeTool('control_shared_window',{action:'click',x:500,y:500,frame_id:before.result.frame_id},
      {bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal});
    await returnCaptureRequested;
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(previous.frameWaiters.size,1);
    if(mode==='control') await setScreenControl(id,chat.id,bot.id,false);
    else if(mode==='share') stopSharedScreen(id);
    else {
      const next=startSharedScreen('replacement-chat','Other window',bot.id);
      updateSharedScreen(next,'replacement-chat',data,bot.id);
    }
    const outcome=await result;
    assert.equal(outcome.result.sent,true); assert.equal(outcome.result.postActionScreen,null); assert.equal(outcome.images,undefined);
    assert.equal(calls.length,1); assert.equal(returns,1); assert.equal(previous.busy,false);
    assert.equal(previous.observed,undefined); assert.equal(previous.frameWaiters.size,0);
  }
});

test('capture is requested after native completion and a queued old upload cannot satisfy it early', async () => {
  const {bot,chat,id,data}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  const before=await readSharedScreen(chat.id,undefined,bot.id), requests=[];
  let finish;
  globalThis.__sparkWindowInput.execute=()=>new Promise(resolve=>{finish=resolve;});
  globalThis.__sparkScreenRequestFrame=(shareId,requestId)=>{requests.push({shareId,requestId});};
  const operation=prepareScreenAction(chat.id,bot.id,{action:'scroll',x:500,y:500,steps:-2,frame_id:before.result.frame_id});
  const executing=operation.execute();
  let settled=false;
  const reading=readSharedScreen(chat.id,undefined,bot.id).then(result=>{settled=true;return result;});
  updateSharedScreen(id,chat.id,data,bot.id,'old-token-during-input');
  updateSharedScreen(id,chat.id,data,bot.id);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(settled,false); assert.equal(requests.length,0);
  finish({sent:true}); await executing;
  assert.equal(requests.length,1); assert.equal(requests[0].shareId,id);
  assert.equal(typeof requests[0].requestId,'string'); assert.ok(requests[0].requestId.length>0);
  updateSharedScreen(id,chat.id,data,bot.id); // A periodic upload already queued before the native result.
  await new Promise(resolve=>setImmediate(resolve)); assert.equal(settled,false);
  updateSharedScreen(id,chat.id,data,bot.id,requests[0].requestId);
  await reading; operation.release();
});

test('missing, stale and failed capture requests keep the two-upload verification fallback', async () => {
  for(const response of ['untagged','stale','throw']) {
    const {bot,chat,id,data}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
    let before=await readSharedScreen(chat.id,undefined,bot.id), requested, previousRequest;
    globalThis.__sparkScreenRequestFrame=(_id,requestId)=>{requested=requestId;if(response==='throw')throw new Error('Fixture delivery unavailable');};
    if(response==='stale') {
      const prior=prepareScreenAction(chat.id,bot.id,{action:'scroll',x:500,y:500,steps:-2,frame_id:before.result.frame_id});
      await prior.execute(); prior.release(); previousRequest=requested;
      updateSharedScreen(id,chat.id,data,bot.id,previousRequest);
      before=await readSharedScreen(chat.id,undefined,bot.id);
    }
    const operation=prepareScreenAction(chat.id,bot.id,{action:'scroll',x:500,y:500,steps:-2,frame_id:before.result.frame_id});
    await operation.execute(); operation.release();
    assert.equal(typeof requested,'string');
    assert.notEqual(requested,previousRequest,'each post-action capture has its own token');
    let settled=false;
    const reading=readSharedScreen(chat.id,undefined,bot.id).then(result=>{settled=true;return result;});
    const stale=response==='stale' ? previousRequest : undefined;
    updateSharedScreen(id,chat.id,data,bot.id,stale);
    await new Promise(resolve=>setImmediate(resolve)); assert.equal(settled,false);
    updateSharedScreen(id,chat.id,data,bot.id,stale);
    await reading;
  }
});

test('on-demand timeout preserves the sent result without cached images or a repeated native action', async t => {
  const {bot,chat,id,temp,calls}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  const before=await readSharedScreen(chat.id,undefined,bot.id), entry=beginRun(chat.id,temp.path,'test','test-model');
  cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
  let notify,restored=false;
  const frameRequested=new Promise(resolve=>{notify=resolve;});
  globalThis.__sparkScreenRequestFrame=()=>{notify();};
  globalThis.__sparkWindowInput.restoreFocus=async(_target,signal)=>{signal.throwIfAborted();restored=true;};
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  const pendingResult=executeTool('control_shared_window',{action:'scroll',frame_id:before.result.frame_id,x:500,y:500,steps:-2},
    {bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal});
  await frameRequested;
  await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(8_000);
  const result=await pendingResult;
  t.mock.timers.reset(); // Run disposal below must clear its original real deadline timer.
  assert.equal(result.result.sent,true); assert.equal(result.result.postActionScreen,null);
  assert.match(result.result.verification,/Do not repeat the action/);
  assert.equal(result.images,undefined); assert.equal(calls.length,1);
  assert.equal(restored,false,'focus stays with the target until its new pixels have been inspected'); assert.equal(globalThis.__sparkScreenShare.busy,false);
  assert.equal(globalThis.__sparkScreenShare.observed,undefined);
});

test('Stop and replacement scope preserve sent input without a stale frame or focus restore', async () => {
  for(const mode of ['control','share','replace']) {
    const {bot,chat,id,temp,data,calls}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
    const before=await readSharedScreen(chat.id,undefined,bot.id), previous=globalThis.__sparkScreenShare;
    const entry=beginRun(chat.id,temp.path,'test','test-model');
    cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
    let requested,notify,restoreSignal,restored=false;
    const frameRequested=new Promise(resolve=>{notify=resolve;});
    globalThis.__sparkScreenRequestFrame=(_id,requestId)=>{requested=requestId;notify();};
    globalThis.__sparkWindowInput.restoreFocus=async(_target,signal)=>{restoreSignal=signal;if(!signal.aborted)restored=true;};
    const result=executeTool('control_shared_window',{action:'scroll',frame_id:before.result.frame_id,x:500,y:500,steps:-2},
      {bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal});
    await frameRequested;
    if(mode==='control') await setScreenControl(id,chat.id,bot.id,false);
    else if(mode==='share') stopSharedScreen(id);
    else {
      const next=startSharedScreen('other-chat','Different fixture',bot.id);
      updateSharedScreen(next,'other-chat',data,bot.id);
    }
    const outcome=await result;
    assert.equal(outcome.result.sent,true); assert.equal(outcome.result.postActionScreen,null); assert.equal(outcome.images,undefined);
    assert.equal(calls.length,1); assert.equal(previous.busy,false);
    assert.equal(restored,false); assert.equal(restoreSignal,undefined,'cancelled inspection must not attempt to return focus');
    assert.equal(previous.observed,undefined);
    if(mode!=='control') assert.throws(()=>updateSharedScreen(id,chat.id,data,bot.id,requested),/sharing ended/);
  }
});

test('a read started during native input waits for updates after its completion', async () => {
  const {bot,chat,id,data}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  const before=await readSharedScreen(chat.id,undefined,bot.id);
  let finish;
  globalThis.__sparkWindowInput.execute=()=>new Promise(resolve=>{finish=resolve;});
  const operation=prepareScreenAction(chat.id,bot.id,{action:'scroll',x:500,y:500,steps:-2,frame_id:before.result.frame_id});
  const executing=operation.execute();
  let settled=false;
  const reading=readSharedScreen(chat.id,undefined,bot.id).then(result=>{settled=true;return result;});
  updateSharedScreen(id,chat.id,data,bot.id); updateSharedScreen(id,chat.id,data,bot.id);
  await new Promise(resolve=>setImmediate(resolve)); assert.equal(settled,false);
  finish({sent:true}); await executing; operation.release();
  updateSharedScreen(id,chat.id,data,bot.id);
  await new Promise(resolve=>setImmediate(resolve)); assert.equal(settled,false);
  updateSharedScreen(id,chat.id,data,bot.id);
  await reading;
});

test('possibly partial native failures and replacement control grants still require fresh inspection', async () => {
  const {bot,chat,id,data}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  let requests=0;
  globalThis.__sparkScreenRequestFrame=()=>{requests++;};
  const before=await readSharedScreen(chat.id,undefined,bot.id);
  globalThis.__sparkWindowInput.execute=async()=>{throw Object.assign(new Error('Private native detail'),{code:'scroll_incomplete'});};
  const operation=prepareScreenAction(chat.id,bot.id,{action:'scroll',x:500,y:500,steps:-2,frame_id:before.result.frame_id});
  await assert.rejects(operation.execute(),/scroll_incomplete/); operation.release();
  assert.equal(requests,0,'failed native input does not claim a successful post-action capture');
  let settled=false;
  const reading=readSharedScreen(chat.id,undefined,bot.id).then(result=>{settled=true;return result;});
  await setScreenControl(id,chat.id,bot.id,false);
  await setScreenControl(id,chat.id,bot.id,true);
  updateSharedScreen(id,chat.id,data,bot.id);
  await new Promise(resolve=>setImmediate(resolve)); assert.equal(settled,false);
  updateSharedScreen(id,chat.id,data,bot.id);
  assert.equal((await reading).result.controlEnabled,true);
});

test('post-input waits cancel on abort, stopped sharing or replacement scope without returning old pixels', async () => {
  for(const mode of ['abort','stop','replace']) {
    const {bot,chat,id,data}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
    const before=await readSharedScreen(chat.id,undefined,bot.id);
    const operation=prepareScreenAction(chat.id,bot.id,{action:'scroll',x:500,y:500,steps:-2,frame_id:before.result.frame_id});
    await operation.execute(); operation.release();
    const previous=globalThis.__sparkScreenShare, controller=new AbortController();
    const rejected=assert.rejects(readSharedScreen(chat.id,controller.signal,bot.id),mode==='abort' ? /cancelled verification/ : /sharing stopped/);
    await assert.rejects(readSharedScreen(chat.id,undefined,'mia'),/No fresh screen/);
    if(mode==='abort') controller.abort(new Error('cancelled verification'));
    else if(mode==='stop') stopSharedScreen(id);
    else {
      const replacement=startSharedScreen('different-chat','Different fixture',bot.id);
      updateSharedScreen(replacement,'different-chat',data,bot.id);
      updateSharedScreen(replacement,'different-chat',data,bot.id);
    }
    await rejected;
    assert.equal(previous.observed,undefined);
    assert.equal(previous.frameWaiters.size,0);
  }
});

test('post-input wait times out instead of returning a cached pre-input image', async t => {
  const {bot,chat,id}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  const before=await readSharedScreen(chat.id,undefined,bot.id);
  const operation=prepareScreenAction(chat.id,bot.id,{action:'scroll',x:500,y:500,steps:-2,frame_id:before.result.frame_id});
  await operation.execute(); operation.release();
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  const rejected=assert.rejects(readSharedScreen(chat.id,undefined,bot.id),/visual result is unverified.*earlier image was not returned/);
  t.mock.timers.tick(8_000);
  await rejected;
  assert.equal(globalThis.__sparkScreenShare.observed,undefined);
  assert.equal(globalThis.__sparkScreenShare.frameWaiters.size,0);
});

test('denied input never reaches native bridge; stop sharing cancels a waiting approval', async () => {
  for (const stop of [false,true]) for (const action of [{action:'type',text:'hello'},{action:'click',x:500,y:500},{action:'key',key:'Enter'}]) {
    const {bot,chat,id,temp,calls}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
    const frame=await readSharedScreen(chat.id,undefined,bot.id), entry=beginRun(chat.id,temp.path,'test','test-model');
    cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
    const result=executeTool('control_shared_window',{...action,frame_id:frame.result.frame_id},{bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal});
    const rejected=assert.rejects(result); const approval=await pending(chat.id);
    if(stop) stopSharedScreen(id); else decideApproval(approval.id,entry.run.id,false);
    await rejected; assert.equal(calls.length,0);
  }
});

test('click, typing and Enter default to their own approved observed frame in Auto and Ask', async () => {
  for(const approvalMode of ['auto','ask']) {
  const {bot,chat,id,temp,calls,data}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  saveHarnessSettings({...harnessSettings(),approvalMode});
  const entry=beginRun(chat.id,temp.path,'test','test-model');
  cleanup.push(()=>{stopRun(entry.run.id);finishRun(entry.run.id,'stopped');entry.dispose();});
  const context={bot,conversationId:chat.id,runId:entry.run.id,workspace:temp.path,signal:entry.controller.signal};
  for (const action of [{action:'click',x:500,y:500},{action:'type',text:'Write-Output FIXER_OK'},{action:'key',key:'Enter'}]) {
    const frame=await readSharedScreen(chat.id,undefined,bot.id), before=calls.length;
    const result=executeTool('control_shared_window',{...action,frame_id:frame.result.frame_id},context);
    const approval=await pending(chat.id); assert.equal(calls.length,before);
    for(const [key,value] of Object.entries(action)) assert.equal(approval.args[key],value);
    decideApproval(approval.id,entry.run.id,true); await result; assert.equal(calls.length,before+1);
    // Simulate the serialized live stream advancing after each native action.
    updateSharedScreen(id,chat.id,data,bot.id); updateSharedScreen(id,chat.id,data,bot.id);
  }
  }
});
test('changed pixels, parallel actions, revoked grant and stale frames fail before native input', async () => {
  const {bot,chat,id,data,calls}=await setup(); await setScreenControl(id,chat.id,bot.id,true);
  const frame=await readSharedScreen(chat.id,undefined,bot.id), args={action:'click',x:10,y:20,frame_id:frame.result.frame_id};
  const op=prepareScreenAction(chat.id,bot.id,args);
  assert.throws(()=>prepareScreenAction(chat.id,bot.id,args),/pending/);
  updateSharedScreen(id,chat.id,'data:image/jpeg;base64,YQ==',bot.id);
  await assert.rejects(op.execute(),/changed/); op.release(); assert.equal(calls.length,0);
  updateSharedScreen(id,chat.id,data,bot.id);
  const seen=await readSharedScreen(chat.id,undefined,bot.id), next=prepareScreenAction(chat.id,bot.id,{...args,frame_id:seen.result.frame_id});
  await setScreenControl(id,chat.id,bot.id,false); await assert.rejects(next.execute()); next.release();
  globalThis.__sparkScreenShare.updated-=16000; assert.equal(hasSharedScreen(chat.id,bot.id),false);
});
test('an in-flight enable cannot restore revoked control; monitors remain read-only', async () => {
  const {bot,chat,id}=await setup(); let finish;
  globalThis.__sparkWindowInput.inspect=()=>new Promise(r=>finish=r);
  const pending=setScreenControl(id,chat.id,bot.id,true); const rejected=assert.rejects(pending,/changed/);
  await setScreenControl(id,chat.id,bot.id,false); finish({hwnd:'123'}); await rejected;
  assert.equal(hasScreenControl(chat.id,bot.id),false);
  globalThis.__sparkScreenPicker.target=()=>({id:'screen:0:0',name:'Monitor'});
  await assert.rejects(setScreenControl(id,chat.id,bot.id,true),/window instead/);
});
test('main screen API rejects a different chat owner and cross-origin submission', async () => {
  const {bot,chat}=await setup();
  const request=(body,origin='http://localhost:3210')=>new Request('http://localhost:3210/api/screen',{method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify(body)});
  assert.equal((await screenRequest(request({action:'start',conversationId:chat.id,botId:'mia',source:'Fixture'}))).status,400);
  assert.equal((await screenRequest(request({action:'stop'},'https://external.test'))).status,403);
  assert.equal(hasSharedScreen(chat.id,bot.id),true);
});

test('screen API grants session input only to the same origin, source and chat owner and reports it with frames', async () => {
  const {bot,chat,id,data}=await setup();
  const request=(body,origin='http://localhost:3210')=>new Request('http://localhost:3210/api/screen',{method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify(body)});
  const control={action:'control',id,conversationId:chat.id,botId:bot.id,enabled:true,inputApproval:'session'};
  const other=createConversation('Different chat',bot.id);
  for(const body of [{...control,botId:'mia'},{...control,conversationId:other.id},{...control,id:'old-session'},{...control,inputApproval:'always'}]) {
    assert.equal((await screenRequest(request(body))).status,400);
    assert.equal(hasScreenControl(chat.id,bot.id),false);
  }
  assert.equal((await screenRequest(request(control,'https://external.test'))).status,403);
  assert.deepEqual(await (await screenRequest(request(control))).json(),{enabled:true,controlEnabled:true,inputApproval:'session'});
  assert.deepEqual(await (await screenRequest(request({action:'frame',id,conversationId:chat.id,botId:bot.id,data}))).json(),{updated:true,controlEnabled:true,inputApproval:'session'});
  assert.deepEqual(await (await screenRequest(request({...control,enabled:false}))).json(),{enabled:false,controlEnabled:false,inputApproval:'each_action'});
  const {inputApproval: _omit,...defaultControl}=control;
  assert.deepEqual(await (await screenRequest(request(defaultControl))).json(),{enabled:true,controlEnabled:true,inputApproval:'each_action'});
});

test('native availability rejects cached minimized pixels and resumes only viewing after restore', async () => {
  const {bot,chat,id,data}=await setup();
  const request=body=>new Request('http://localhost:3210/api/screen',{method:'POST',headers:{'content-type':'application/json',origin:'http://localhost:3210'},body:JSON.stringify({id,conversationId:chat.id,botId:bot.id,...body})});
  let available=true;
  globalThis.__sparkScreenPicker.availability=async()=>({available,reason:available?undefined:'minimized'});
  await setScreenControl(id,chat.id,bot.id,true,'session');
  const grant=globalThis.__sparkScreenShare.control;
  for(let i=0;i<3;i++) {
    assert.equal((await (await screenRequest(request({action:'frame',data}))).json()).updated,true);
    assert.equal(globalThis.__sparkScreenShare.control,grant,'Identical fresh pixels must preserve the session grant');
  }
  available=false;
  assert.deepEqual(await (await screenRequest(request({action:'frame',data}))).json(),{updated:false,paused:true,controlEnabled:false,inputApproval:'each_action'});
  assert.equal(globalThis.__sparkScreenShare.data,undefined);
  assert.equal(grant.abort.signal.aborted,true);
  available=true;
  assert.deepEqual(await (await screenRequest(request({action:'availability'}))).json(),{available:true,frameGeneration:1});
  assert.equal(globalThis.__sparkScreenShare.data,undefined,'Metadata alone cannot resume old pixels');
  assert.equal((await (await screenRequest(request({action:'frame',data}))).json()).updated,true);
  assert.equal(hasScreenControl(chat.id,bot.id),false);
});

test('late native availability cannot publish a frame into a replacement share', async () => {
  const {bot,chat,id,data}=await setup(); let finish;
  globalThis.__sparkScreenPicker.availability=()=>new Promise(resolve=>{finish=resolve;});
  const request=new Request('http://localhost:3210/api/screen',{method:'POST',headers:{'content-type':'application/json',origin:'http://localhost:3210'},body:JSON.stringify({action:'frame',id,conversationId:chat.id,botId:bot.id,data})});
  const response=screenRequest(request);
  while(!finish) await new Promise(resolve=>setTimeout(resolve,0));
  const replacement=startSharedScreen(chat.id,'Replacement',bot.id);
  finish({available:true});
  assert.equal((await response).status,400);
  assert.equal(globalThis.__sparkScreenShare.id,replacement);
  assert.equal(globalThis.__sparkScreenShare.data,undefined);
});

test('an in-flight frame cannot cross a pause or a pause-and-resume in the same shared source', async () => {
  for(const tagged of [false,true]) for(const resumed of [false,true]) {
    const {bot,chat,id,data}=await setup(); let finish;
    await setScreenControl(id,chat.id,bot.id,true,'session');
    const grant=globalThis.__sparkScreenShare.control;
    globalThis.__sparkScreenPicker.availability=()=>new Promise(resolve=>{finish=resolve;});
    const request=new Request('http://localhost:3210/api/screen',{method:'POST',headers:{'content-type':'application/json',origin:'http://localhost:3210'},body:JSON.stringify({action:'frame',id,conversationId:chat.id,botId:bot.id,data,...(tagged?{frameGeneration:0}:{})})});
    const response=screenRequest(request);
    while(!finish) await new Promise(resolve=>setImmediate(resolve));
    pauseSharedScreen(id,chat.id,bot.id);
    const newer='data:image/jpeg;base64,YQ==';
    if(resumed) updateSharedScreen(id,chat.id,newer,bot.id);
    finish({available:true});
    assert.deepEqual(await (await response).json(),{updated:false,paused:true,controlEnabled:false,inputApproval:'each_action'});
    assert.equal(globalThis.__sparkScreenShare.data,resumed?newer:undefined,'the old upload cannot republish or replace pixels');
    assert.equal(globalThis.__sparkScreenShare.frameGeneration,resumed?2:1);
    assert.equal(grant.abort.signal.aborted,true); assert.equal(hasScreenControl(chat.id,bot.id),false);
  }
});

test('a capture generation sampled before pause is rejected before native probing and a new generation resumes viewing', async () => {
  const {bot,chat,id,data}=await setup(); let probes=0;
  const request=body=>new Request('http://localhost:3210/api/screen',{method:'POST',headers:{'content-type':'application/json',origin:'http://localhost:3210'},body:JSON.stringify({id,conversationId:chat.id,botId:bot.id,...body})});
  globalThis.__sparkScreenPicker.availability=async()=>{probes++;return {available:true};};
  const sampled=await (await screenRequest(request({action:'availability'}))).json();
  assert.deepEqual(sampled,{available:true,frameGeneration:0});
  pauseSharedScreen(id,chat.id,bot.id);
  assert.deepEqual(await (await screenRequest(request({action:'frame',data,frameGeneration:sampled.frameGeneration}))).json(),{updated:false,paused:true,controlEnabled:false,inputApproval:'each_action'});
  assert.equal(probes,1,'reject a known stale capture before asking the native bridge');
  assert.equal(globalThis.__sparkScreenShare.data,undefined);
  const restored=await (await screenRequest(request({action:'availability'}))).json();
  assert.deepEqual(restored,{available:true,frameGeneration:1});
  assert.deepEqual(await (await screenRequest(request({action:'frame',data,frameGeneration:restored.frameGeneration}))).json(),{updated:true,controlEnabled:false,inputApproval:'each_action'});
  assert.equal(globalThis.__sparkScreenShare.data,data); assert.equal(globalThis.__sparkScreenShare.frameGeneration,2);
  assert.deepEqual(await (await screenRequest(request({action:'availability'}))).json(),{available:true,frameGeneration:2});
});

test('screen frame generations must be safe nonnegative integers scoped to the selected chat', async () => {
  const {bot,chat,id,data}=await setup(); let probes=0;
  const request=body=>new Request('http://localhost:3210/api/screen',{method:'POST',headers:{'content-type':'application/json',origin:'http://localhost:3210'},body:JSON.stringify({action:'frame',id,conversationId:chat.id,botId:bot.id,data,...body})});
  globalThis.__sparkScreenPicker.availability=async()=>{probes++;return {available:true};};
  for(const frameGeneration of [-1,0.5,null,'0',{},Number.MAX_SAFE_INTEGER+1]) {
    const response=await screenRequest(request({frameGeneration}));
    assert.equal(response.status,400); assert.match((await response.json()).error,/Invalid screen frame generation/);
  }
  for(const body of [{id:'old-source',frameGeneration:0},{conversationId:'other-chat',frameGeneration:0},{botId:'mia',frameGeneration:0}]) {
    assert.equal((await screenRequest(request(body))).status,400);
  }
  assert.equal(probes,0); assert.equal(globalThis.__sparkScreenShare.data,data);
});

test('an older pending enable cannot regrant session input after a downgrade', async () => {
  const {bot,chat,id}=await setup(); let finish;
  const inspect=globalThis.__sparkWindowInput.inspect;
  globalThis.__sparkWindowInput.inspect=()=>new Promise(resolve=>{finish=resolve;});
  const oldEnable=setScreenControl(id,chat.id,bot.id,true,'session'), rejected=assert.rejects(oldEnable,/changed/);
  globalThis.__sparkWindowInput.inspect=inspect;
  await setScreenControl(id,chat.id,bot.id,true,'each_action');
  finish({hwnd:'123'}); await rejected;
  assert.deepEqual(screenControlStatus(chat.id,bot.id),{controlEnabled:true,inputApproval:'each_action'});
});

test('live screen prevents model-initiated handoff before approval and retains the owner', async () => {
  const {bot,chat}=await setup(); const speaker={bot};
  assert.ok(!availableTools(bot,chat.id).some(t=>t.function.name==='handoff_to_bot'));
  const handoff=createHandoffCallback({ctx:{conversationId:chat.id},speaker},{});
  await assert.rejects(handoff('researcher','Read this page'),/Screen sharing is scoped/);
  assert.equal(speaker.bot.id,bot.id); assert.equal(pendingApprovals(chat.id).length,0);
});

test('screen context reminder follows only its current owner and disappears after stop', async () => {
  const {bot,chat,temp}=await setup();
  const cfg={endpoint:resolveEndpoint('test'),model:'fixture',maxTokens:1024,contextTokens:32768,temperature:0,enableThinking:false};
  const render=async actor=>JSON.stringify((await prepareMessages(chat.id,1,cfg,temp.path,undefined,undefined,1,actor)).messages);
  const own=await render(bot);
  assert.match(own,/shared source as the default context/);
  assert.match(own,/call view_shared_screen before asking for an attachment, choosing a website or searching/);
  assert.match(own,/Explicitly supplied material takes precedence/);
  assert.doesNotMatch(await render(getBot('researcher')),/The user is sharing a screen/);
  stopSharedScreen();assert.doesNotMatch(await render(bot),/The user is sharing a screen/);
});

test('a slow model keeps control through slow rounds, but one that is always too slow stops after three in a row', async t => {
  // 2026-10-20: two slow model rounds ([expired]) revoked control of a page that never changed. Expired observations no
  // longer count toward the two-strike pause for a changing window; they have their own bound of three in a row, so
  // a model that can never answer within the limit stops with a true explanation instead of looping. The 60 s limit
  // for scroll-bound Chrome observations is tested through the real capture route in chrome-screen-routing.
  const { bot, chat, id, data, calls } = await setup();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await setScreenControl(id, chat.id, bot.id, true, 'session');
  const slowClick = async () => {
    const frame = await readSharedScreen(chat.id, undefined, bot.id);
    globalThis.__sparkScreenShare.observed.capturedAt -= 15_001;
    updateSharedScreen(id, chat.id, data, bot.id);
    let message = '';
    assert.throws(() => prepareScreenAction(chat.id, bot.id, { action: 'click', x: 500, y: 500, frame_id: frame.result.frame_id }),
      error => { message = error.message; return /\[expired\]/.test(message); });
    return message;
  };
  for (let round = 0; round < 2; round++) assert.doesNotMatch(await slowClick(), /paused/);
  // A timely action in between resets the count: only consecutive slow rounds stop control.
  const frame = await readSharedScreen(chat.id, undefined, bot.id);
  const action = prepareScreenAction(chat.id, bot.id, { action: 'click', x: 500, y: 500, frame_id: frame.result.frame_id });
  await action.execute(); action.release(); assert.equal(calls.length, 1);
  updateSharedScreen(id, chat.id, data, bot.id); updateSharedScreen(id, chat.id, data, bot.id);
  for (let round = 0; round < 2; round++) assert.doesNotMatch(await slowClick(), /paused/);
  assert.equal(hasScreenControl(chat.id, bot.id), true, 'slow rounds alone never revoke control as a changing window would');
  const third = await slowClick();
  assert.match(third, /paused after three expired observations/);
  assert.doesNotMatch(third, /stabilize the window/, 'a slow model is not told the window was unstable');
  assert.equal(hasScreenControl(chat.id, bot.id), false);
  assert.equal(calls.length, 1, 'no expired observation ever sent input');
});
