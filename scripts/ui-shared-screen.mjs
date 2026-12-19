import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { _electron } from 'playwright';
import { appWindow, fakeProvider, fixerRuntime, reply, tempWorkspace } from '../tests/helpers.mjs';

// All images are synthetic fixtures, all input uses a fake bridge. Never capture
// the desktop or send native input to the user's applications.
const stage=resolve(process.argv[2] || '.release/shared-screen-build');
const buildDir=process.env.SPARK_BUILD_DIR || '.next-release';
const chromeOnly=process.argv.includes('--chrome-only');
const chromeTaskOnly=process.argv.includes('--chrome-task-only');
const temp=tempWorkspace(), output=resolve('tests/.tmp/ui-shared-screen'); mkdirSync(output,{recursive:true});
assert.ok(existsSync(join(stage,buildDir,'standalone')),`Missing prepared build: ${buildDir}`);
let lastPrompt='',mode='snapshot',approvalMode='auto',errors=[],app,page,fixtureCall=0;
let providerRun={step:0,completedAt:0};
// The shared reply helper intentionally reuses call_0. This multi-step fixture
// needs distinct IDs, just as a real provider supplies, plus per-prompt progress
// that does not depend on old tool results surviving context reduction.
function toolReply(response,name,args) {
  response.writeHead(200,{'content-type':'text/event-stream'});
  response.write(`data: ${JSON.stringify({model:'screen-fixture',choices:[{delta:{tool_calls:[{index:0,id:`screen_${++fixtureCall}`,type:'function',function:{name,arguments:JSON.stringify(args)}}]}}]})}\r\n\r\n`);
  response.end(`data: ${JSON.stringify({choices:[{delta:{},finish_reason:'tool_calls'}],usage:{prompt_tokens:100,completion_tokens:20}})}\r\n\r\ndata: [DONE]`);
}
const provider=await fakeProvider(async(body,response,_count,request)=>{
  if(request.method==='GET') return response.end(JSON.stringify(request.url.endsWith('/props') ? {modalities:{vision:true}} : {data:[{id:'screen-fixture'}]}));
  if(!body.stream) return response.end(JSON.stringify({choices:[{message:{content:'Screen fixture'},finish_reason:'stop'}]}));
  const last=body.messages.findLastIndex(m=>m.role==='user' && (m.content===lastPrompt || mode==='snapshot'));
  if(mode==='snapshot') { assert.ok(body.messages[last].content.some(p=>p.type==='image_url')); return reply(response,{content:'Fixture screenshot received.'}); }
  const result=body.messages.slice(last+1).findLast(m=>m.role==='tool');
  if(!result) return toolReply(response,['chrome-auto','chrome-form-start'].includes(mode)?'read_chrome_tab':'view_shared_screen',{});
  const step=providerRun.step++;
  assert.ok(result,`Fixture ${mode} step ${step} must receive a tool result`);
  const data=JSON.parse(result.content);
  if(mode==='chrome-auto') {
    assert.equal(result.name,'read_chrome_tab');assert.equal(data.controlEnabled,false);
    assert.equal(typeof data.frame_id,'string');assert.equal(data.source,'Automatic Chrome fixture');
    assert.ok(body.messages.slice(last+1).some(message=>Array.isArray(message.content)&&message.content.some(part=>part.type==='image_url')),'Automatic tool must return actual synthetic pixels to the provider');
    return reply(response,{content:'Fixture automatic Chrome page received without opening the sharing menu.'});
  }
  if(mode==='chrome-form-start') {
    assert.equal(result.name,'read_chrome_tab');assert.equal(data.controlEnabled,false);
    assert.equal(data.source,'Signed-in form fixture');assert.equal(typeof data.frame_id,'string');
    return reply(response,{content:'Fixture paired browser form is ready.'});
  }
  if(mode==='chrome-form-first' || mode==='chrome-form-second') {
    const first=mode==='chrome-form-first';
    const pictures=()=>body.messages.slice(last+1).some(message=>Array.isArray(message.content)&&message.content.some(part=>part.type==='image_url'));
    if(step===0) {
      assert.ok(['view_shared_screen','read_chrome_tab'].includes(result.name),'Every Chrome user turn must start with its real server-side observation');
      assert.equal(data.source,'Signed-in form fixture');assert.equal(typeof data.frame_id,'string');assert.ok(pictures());
      assert.equal(data.sourceKind,'chrome_tab');assert.ok(data.supportedActions.includes('fill'),'Connected Chrome evidence must name its available form action');
      assert.equal(data.controlEnabled,true);assert.equal(data.inputApproval,first?'each_action':'session');
      assert.ok(body.messages.some(message=>message.role==='system' && /sharing|shared source|connected Chrome/i.test(message.content)),'The task must carry the selected source context');
      const state=await app.evaluate(()=>({amount:globalThis.__manualChromeFixture.amount,firstResultHash:globalThis.__manualChromeFixture.firstResultHash}));
      assert.equal(state.amount,first?'250000':'600000','Second task must retain the same form and its prior value');
      if(!first) assert.equal(data.sha256,state.firstResultHash,'The second preflight must observe the form left by the first task');
      // A deliberately wrong model choice must be refused before the separate
      // browser bridge is invoked, even when the catalog did not offer it.
      if(first) return toolReply(response,'browser',{action:'open',url:'https://bank-fixture.example/loan'});
      return toolReply(response,'control_shared_window',{action:'fill',frame_id:data.frame_id,x:500,y:500,text:'450000'});
    }
    if(first && step===1) {
      assert.equal(result.name,'browser');assert.equal(typeof data.error,'string');
      assert.match(data.error,/selected|shared|connected/i,'Browser refusal must identify the existing shared target');
      assert.equal(await app.evaluate(()=>globalThis.__manualChromeFixture.privateCalls.length),0);
      return toolReply(response,'view_shared_screen',{});
    }
    if(first && step===2) {
      assert.equal(result.name,'view_shared_screen');assert.equal(data.source,'Signed-in form fixture');
      assert.equal(data.controlEnabled,true);assert.equal(data.inputApproval,'each_action');assert.ok(pictures());
      return toolReply(response,'control_shared_window',{action:'fill',frame_id:data.frame_id,x:500,y:500,text:'600000'});
    }
    assert.equal(step,first?3:1,'The form task must not retry input or enter a second browser');
    assert.equal(result.name,'control_shared_window');assert.equal(data.sent,true);
    assert.ok(data.postActionScreen,'Input must return a new screenshot for verification');assert.ok(pictures());
    assert.equal(data.postActionScreen.source,'Signed-in form fixture');
    assert.equal(typeof data.postActionScreen.frame_id,'string');
    if(!first) assert.notEqual(data.postActionScreen.sha256,await app.evaluate(()=>globalThis.__manualChromeFixture.firstResultHash),'Replacing the amount must produce changed post-input pixels');
    if(first) await app.evaluate((_electron,hash)=>{globalThis.__manualChromeFixture.firstResultHash=hash;},data.postActionScreen.sha256);
    return reply(response,{content:first?'Fixture connected form amount is 600000; no private browser opened.':'Fixture same connected form amount is 450000; session permission reused.'});
  }
  if(mode==='scroll') {
    assert.ok(step<=2,`Fixture scroll sequence must finish after two actions, got step ${step}`);
    let observed=data;
    if(step>0) {
      assert.equal(data.sent,true,'Mock native scroll must succeed before verification');
      assert.equal(typeof data.completedAt,'number');
      assert.ok(data.postActionScreen,'The action itself must return a fresh frame, without another model/tool round');
      observed=data.postActionScreen;
      assert.ok(observed.capturedAt>data.completedAt,'Post-input verification must receive a newly uploaded frame');
    }
    assert.equal(typeof observed.frame_id,'string');
    if(step<2) return toolReply(response,'control_shared_window',{action:'scroll',frame_id:observed.frame_id,x:500,y:500,steps:step===0?-2:-1});
    return reply(response,{content:`Fixture repeated scroll completed in ${approvalMode} mode.`});
  }
  if(mode==='session-input') {
    assert.ok(step<=3,`Session input must finish after click, text and key, got ${step}`);
    let observed=data;
    if(step>0) {
      assert.equal(data.sent,true,'Session-consented native input must succeed');
      assert.ok(data.postActionScreen,'Each session action must return its fresh result');
      observed=data.postActionScreen;
    }
    assert.equal(observed.inputApproval,'session');
    if(step<3) {
      const oldPixels=await app.evaluate(()=>globalThis.__sparkScreenShare.data);
      await page.evaluate(()=>{
        const canvas=window.__fixtureCanvasByTrack.get(window.__tracks.at(-1)),ctx=canvas.getContext('2d');
        window.__fixtureForcedChange=(window.__fixtureForcedChange||0)+1;
        ctx.fillStyle='#142235';ctx.fillRect(200,330,300,60);ctx.fillStyle='#fff';ctx.fillText(`Input ${window.__fixtureForcedChange}`,200,370);
      });
      const requestId=`fixture-changing-input-${fixtureCall}`;
      const upload=page.waitForResponse(response=>response.url().endsWith('/api/screen') && response.request().postDataJSON()?.requestId===requestId);
      await app.evaluate((_electron,requestId)=>globalThis.__sparkScreenRequestFrame(globalThis.__sparkScreenShare.id,requestId),requestId);
      assert.equal((await upload).ok(),true);
      assert.notEqual(await app.evaluate(()=>globalThis.__sparkScreenShare.data),oldPixels,'Session input must handle actual changed pixels before each action');
    }
    if(step===0) return toolReply(response,'control_shared_window',{action:'click',frame_id:observed.frame_id,x:500,y:500});
    if(step===1) return toolReply(response,'control_shared_window',{action:'type',frame_id:observed.frame_id,text:'Relay fixture'});
    if(step===2) return toolReply(response,'control_shared_window',{action:'key',frame_id:observed.frame_id,key:'Enter'});
    return reply(response,{content:`Fixture session input completed in ${approvalMode} mode.`});
  }
  if((mode==='click' || mode==='approve-click') && step===0) return toolReply(response,'control_shared_window',{action:'click',frame_id:data.frame_id,x:500,y:500});
  if(mode==='approve-click') {assert.equal(data.sent,true);assert.ok(data.postActionScreen);return reply(response,{content:'Fixture approved click completed.'});}
  return reply(response,{content:mode==='click'?'Fixture click request finished.':'Fixture shared image received.'});
},{metadata:true});
async function api(path,body,method='POST') { return page.evaluate(async({path,body,method})=>{const response=await fetch(path,body?{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)}:undefined);const data=await response.json();if(!response.ok)throw new Error(JSON.stringify(data));return data;},{path,body,method}); }
async function mockCapture() {
  await app.evaluate(({BrowserWindow})=>{
    let active=false;
    globalThis.__fixtureInputs=[]; globalThis.__sourceLists=0; globalThis.__restored=false; globalThis.__failRestore=false; globalThis.__fixtureMinimized=false;
    globalThis.__sparkScreenPicker={sources:async()=>{globalThis.__sourceLists++;return [{id:'window:123:0',name:'Google Chrome - Isolated fixture'},...(globalThis.__restored?[{id:'window:456:0',name:'Notepad - restored fixture'}]:[])];},restorableWindows:()=>globalThis.__restored?[]:[{token:'restore-fixture',name:'Minimized fixture',application:'Notepad'}],restore:async token=>{if(token!=='restore-fixture')throw new Error('Bad restore token');if(globalThis.__failRestore)throw new Error('Fixture restore failed. Choose Refresh windows.');globalThis.__restored=true;},select:()=>{active=true;},active:()=>active,reset:()=>{active=false;globalThis.__sparkScreenStop?.();},target:()=>active?{id:'window:123:0',name:'Google Chrome - Isolated fixture'}:null};
    globalThis.__sparkScreenPicker.availability=async()=>globalThis.__fixtureMinimized?{available:false,reason:'minimized'}:{available:true};
    globalThis.__fixtureFocusReturns=0;
    globalThis.__sparkWindowInput={inspect:async()=>({hwnd:'123',pid:123}),execute:async(_target,action)=>{globalThis.__fixtureInputs.push(action);return{sent:true,completedAt:Date.now()};},restoreFocus:async()=>{globalThis.__fixtureFocusReturns++;return true;}};
    globalThis.__sparkScreenRequestFrame=(id,requestId)=>{
      const contents=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('http')).webContents;
      void contents.executeJavaScript(`window.dispatchEvent(new CustomEvent('relay-screen-frame-request',{detail:${JSON.stringify({id,requestId})}}))`);
    };
  });
  await page.evaluate(()=>{
    window.__tracks=[]; window.__fixtureCanvasByTrack=new WeakMap(); window.__fixtureGrabCount=0; window.__fixtureNoDraw=false;
    window.ImageCapture=class {
      constructor(track) { this.track=track; }
      async grabFrame() {
        const canvas=window.__fixtureCanvasByTrack.get(this.track);
        if(!canvas || this.track.readyState!=='live') throw new Error('Fixture capture is no longer live');
        window.__fixtureGrabCount++;
        return createImageBitmap(canvas);
      }
    };
    navigator.mediaDevices.getDisplayMedia=async()=>{
      const canvas=document.createElement('canvas');canvas.width=640;canvas.height=400;
      const ctx=canvas.getContext('2d');ctx.fillStyle='#142235';ctx.fillRect(0,0,640,400);ctx.fillStyle='#fff';ctx.font='24px sans-serif';ctx.fillText('ISOLATED SCREEN FIXTURE',30,80);
      let tick=0; const stream=canvas.captureStream(2), timer=setInterval(()=>{if(window.__fixtureNoDraw)return;if(!window.__screenFixtureStable)tick++;ctx.fillStyle='#142235';ctx.fillRect(10,330,140,60);ctx.fillStyle='#fff';ctx.fillText(String(tick),10,370);},500);
      stream.getTracks().forEach(track=>{const original=track.stop.bind(track);track.stop=()=>{clearInterval(timer);original();};window.__tracks.push(track);window.__fixtureCanvasByTrack.set(track,canvas);}); return stream;
    };
  });
}
// 2026-12-19, follows the redesign (840a18e8), which moved the sharing controls and left this check as it was:
// - Chrome, Screenshot and Share screen are rows of the Add source menu in the message box (app/SourceMenu.tsx:82-97),
//   no longer three buttons above it. A row that is not offered (while something is shared) is not in the menu.
// - The sharing bar says what is shared and with what access, and holds Details, Stop control while control is on, and
//   Stop sharing (app/ScreenShare.tsx:637-677). The preview, the sentence on what input is allowed, Allow window or
//   tab control and the session consent are in the Sharing details panel that Details opens (ScreenShare.tsx:646-674).
// Both are popovers: closed, their content is not displayed, and a click or focus anywhere else closes them, as does a
// button inside (SourceMenu.tsx:32, 49-59). Allow control (data-keep-open) and the consent keep the panel open. So a
// step that reads or presses something in the panel opens it first, and "the preview is gone" is its absence from the
// page, because in a closed panel it is hidden while it is still shared.
async function sourceMenu() {
  const list=page.locator('.rs-source-list');
  if(!await list.isVisible()) await page.getByRole('button',{name:'Add source',exact:true}).click();
  await list.waitFor();
}
async function chooseSource(name) { await sourceMenu(); await page.getByRole('button',{name,exact:true}).click(); }
async function details() {
  const panel=page.locator('.rs-sharing-details');
  if(!await panel.isVisible()) await page.getByRole('button',{name:'Sharing details',exact:true}).click();
  await panel.waitFor();
}
async function closeDetails() {
  const panel=page.locator('.rs-sharing-details');
  if(await panel.isVisible()) await page.getByRole('button',{name:'Close details',exact:true}).click();
  await panel.waitFor({state:'hidden'});
  // The panel is placed again when it next opens only if its ResizeObserver saw it closed (SourceMenu.tsx:23-24): a frame.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function share() {
  await chooseSource('Share screen');
  await page.getByRole('button',{name:/Isolated fixture/}).click();
  await details();
  await page.locator('.rs-screen-preview').waitFor();
  await checkSharingLayout();
}
async function waitForMain(predicate,message) {
  for(let i=0;i<100;i++) { if(await app.evaluate(predicate))return; await new Promise(resolve=>setTimeout(resolve,100)); }
  throw new Error(message);
}
/** An unchanged canvas supplies fresh bitmaps without producing another video frame. */
async function staticSourceKeepsControl() {
  await details();
  await page.getByRole('button',{name:'Allow window control',exact:true}).click();
  await page.getByRole('button',{name:'Stop control',exact:true}).waitFor();
  await page.getByRole('checkbox',{name:'Allow clicks, typing and keys without asking',exact:true}).click();
  await page.waitForFunction(()=>{const input=document.querySelector('.rs-screen-permission input');return input?.checked && !input.disabled;});
  const grant=await app.evaluate(()=>({id:globalThis.__sparkScreenShare.id,revision:globalThis.__sparkScreenShare.controlRevision}));
  const grabs=await page.evaluate(()=>{window.__fixtureNoDraw=true;return window.__fixtureGrabCount;});
  try {
    // Exceeds two former four-second decoded-frame deadlines. No video redraws
    // occur; a valid static source must keep its actual session grant.
    await new Promise(resolve=>setTimeout(resolve,8500));
    assert.equal(await page.locator('.rs-screen-live[data-paused="true"]').count(),0,'Static content must not be called a minimized or paused source');
    assert.equal(await page.getByRole('button',{name:'Stop control',exact:true}).isVisible(),true);
    await details();
    assert.equal(await page.getByRole('checkbox',{name:'Allow clicks, typing and keys without asking',exact:true}).isChecked(),true);
    assert.deepEqual(await app.evaluate(()=>({id:globalThis.__sparkScreenShare.id,revision:globalThis.__sparkScreenShare.controlRevision})),grant);
    assert.equal(await app.evaluate(()=>globalThis.__sparkScreenShare.control.inputApproval),'session');
    assert.ok(await page.evaluate(()=>window.__fixtureGrabCount)>=grabs+2,'Periodic capture must obtain fresh bitmaps even without canvas redraws');
    assert.equal(await app.evaluate(()=>Boolean(globalThis.__sparkScreenShare.data)),true);
  } finally { await page.evaluate(()=>{window.__fixtureNoDraw=false;}); }
  await page.getByRole('button',{name:'Stop control',exact:true}).click();
  await details();
  await page.getByRole('button',{name:'Allow window control',exact:true}).waitFor();
}
/** Native minimization wins even when a still-live track could return cached pixels. */
async function minimizedSourceAndResume() {
  await details();
  await page.getByRole('button',{name:'Allow window control',exact:true}).click();
  await page.getByRole('button',{name:'Stop control',exact:true}).waitFor();
  const id=await app.evaluate(()=>globalThis.__sparkScreenShare.id);
  await app.evaluate(()=>{globalThis.__fixtureMinimized=true;});
  const fixture=await page.evaluate(async()=>{
    const track=window.__tracks.at(-1),bitmap=await new ImageCapture(track).grabFrame();
    const result={width:bitmap.width,height:bitmap.height,muted:track.muted,live:track.readyState==='live'};bitmap.close();return result;
  });
  assert.deepEqual(fixture,{width:640,height:400,muted:false,live:true},'Minimized fixture intentionally retains a usable synthetic bitmap');
  await page.locator('.rs-screen-live[data-paused="true"]').waitFor();
  await waitForMain(()=>Boolean(globalThis.__sparkScreenShare && !globalThis.__sparkScreenShare.data && !globalThis.__sparkScreenShare.control),'Native minimization must clear pixels and revoke the grant');
  assert.equal(await app.evaluate(()=>globalThis.__sparkScreenShare.id),id);
  assert.equal(await page.locator('.rs-screen-preview').count(),0);
  await details();
  assert.equal(await page.getByRole('button',{name:'Allow window control',exact:true}).isDisabled(),true);
  await app.evaluate(()=>{globalThis.__fixtureMinimized=false;});
  await details();
  await page.locator('.rs-screen-live[data-paused="false"] .rs-screen-preview').waitFor({timeout:18000});
  assert.equal(await app.evaluate(()=>globalThis.__sparkScreenShare.id),id);
  assert.equal(await app.evaluate(()=>Boolean(globalThis.__sparkScreenShare.control)),false,'Restored native availability can resume viewing, never old control permission');
  assert.equal(await page.getByRole('button',{name:'Allow window control',exact:true}).isEnabled(),true);
}
async function sourceLossAndResume() {
  await details();
  await page.getByRole('button',{name:'Allow window control',exact:true}).click();
  await page.getByRole('button',{name:'Stop control',exact:true}).waitFor();
  const id=await app.evaluate(()=>globalThis.__sparkScreenShare.id);
  await page.evaluate(()=>{
    const track=window.__tracks.at(-1);
    Object.defineProperty(track,'muted',{configurable:true,get:()=>true});
    track.dispatchEvent(new Event('mute'));
  });
  await page.locator('.rs-screen-live[data-paused="true"]').waitFor();
  await page.waitForFunction(()=>!document.querySelector('.rs-screen-preview'));
  await waitForMain(()=>Boolean(globalThis.__sparkScreenShare && !globalThis.__sparkScreenShare.data && !globalThis.__sparkScreenShare.control),'Paused source state did not settle');
  assert.equal(await app.evaluate(()=>globalThis.__sparkScreenShare.id),id,'Muted sources retain only the same selected stream');
  await details();
  assert.equal(await page.getByRole('button',{name:'Allow window control',exact:true}).isDisabled(),true);
  assert.equal(await page.evaluate(()=>window.__tracks.at(-1).readyState),'live');
  await page.evaluate(()=>{
    // Unmute is not itself a fresh observation. Hold fresh bitmap requests back.
    window.__resumeFrame={grab:ImageCapture.prototype.grabFrame,pending:[]};
    ImageCapture.prototype.grabFrame=function(){return new Promise(resolve=>window.__resumeFrame.pending.push(()=>window.__resumeFrame.grab.call(this).then(resolve)));};
    delete window.__tracks.at(-1).muted;
  });
  await page.waitForFunction(()=>window.__resumeFrame.pending.length>0);
  await new Promise(r=>setTimeout(r,1000));
  assert.equal(await app.evaluate(()=>Boolean(globalThis.__sparkScreenShare.data)),false,'Unmuting must not republish pixels before a fresh bitmap is obtained');
  await page.evaluate(()=>{
    const state=window.__resumeFrame; ImageCapture.prototype.grabFrame=state.grab;
    state.pending.forEach(release=>release()); delete window.__resumeFrame;
  });
  await details();
  await page.locator('.rs-screen-live[data-paused="false"] .rs-screen-preview').waitFor({timeout:18000});
  assert.equal(await app.evaluate(()=>globalThis.__sparkScreenShare.id),id);
  assert.equal(await app.evaluate(()=>Boolean(globalThis.__sparkScreenShare.control)),false,'Resumed viewing cannot silently revive control');
  assert.equal(await page.getByRole('button',{name:'Allow window control',exact:true}).isEnabled(),true);
  // A truly ended track cannot resume: explain rather than silently disappearing.
  await page.evaluate(()=>{const track=window.__tracks.at(-1);track.stop();track.dispatchEvent(new Event('ended'));});
  await page.getByText(/The shared window stopped supplying images/).waitFor();
  // The sources are offered again: while something is shared the menu has no Screenshot row (app/SourceMenu.tsx:88-94).
  await sourceMenu();
  await page.getByRole('button',{name:'Screenshot',exact:true}).waitFor();
  assert.equal(await app.evaluate(()=>Boolean(globalThis.__sparkScreenShare)),false);
  await share();
}
// 2026-12-19, follows the redesign (840a18e8). The bar is one row: source context, then Details, Stop control while
// control is on, and Stop sharing; in a narrow bar the buttons wrap into a row of their own below the context
// (app/screenShare.css:73-91). The preview and the consent left the bar for the Sharing details panel, a popover placed
// above or below its button and inside the window (app/SourceMenu.tsx:14-24, screenShare.css:18-32, 93-105), where the
// preview now stands above the consent (app/ScreenShare.tsx:654-671). Each row this check measured is measured where
// it is now: the action row in the bar, the preview and the consent in the panel, and the panel against the action row.
async function checkSharingLayout(narrow=false) {
  await details();
  // A ResizeObserver places the panel in the frame after it opens or changes size (SourceMenu.tsx:23-24): measure after it.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const layout = await page.locator('.rs-screen-live').evaluate(element => {
    const bounds = node => { const {x,y,width,height} = node.getBoundingClientRect(); return {x,y,width,height}; };
    // The box inside an element's border and padding, across.
    const inner = node => { const box=bounds(node),style=getComputedStyle(node),size=name=>parseFloat(style[name]);
      const left=size('borderLeftWidth')+size('paddingLeft'),right=size('borderRightWidth')+size('paddingRight');
      return {x:box.x+left,width:box.width-left-right}; };
    const panel=element.querySelector('.rs-sharing-details');
    const permission=panel.querySelector('.rs-screen-permission');
    const preview=panel.querySelector('.rs-screen-preview');
    return { live: bounds(element), bar: inner(element), context: bounds(element.querySelector('.rs-screen-context')), controls:bounds(element.querySelector('.rs-screen-controls')),
      buttons: [...element.querySelectorAll('.rs-screen-controls > button')].map(button=>({label:button.textContent,...bounds(button)})),
      popover: bounds(panel.parentElement), panel: inner(panel), window: {width:innerWidth,height:innerHeight},
      preview: bounds(preview), previewInOwnRow:preview.parentElement===panel, fit:getComputedStyle(preview).objectFit,
      rows: [...panel.children].filter(node=>node!==preview).map(bounds), permission:permission?bounds(permission):null,
      panelButtons: [...panel.querySelectorAll('button')].map(bounds) };
  });
  const row=layout.buttons[0];
  assert.deepEqual(layout.buttons.map(button=>button.label), layout.permission?['Details','Stop control','Stop sharing']:['Details','Stop sharing'], 'Details, control and sharing belong to one action row');
  assert.ok(layout.buttons.every(button=>Math.abs(button.y-row.y)<1), 'Details, Stop control and Stop sharing are side by side');
  assert.ok(layout.buttons.every((button,index)=>!index || button.x>=layout.buttons[index-1].x+layout.buttons[index-1].width), 'Horizontal action buttons must not overlap');
  if(narrow) {
    assert.ok(layout.controls.y>=layout.context.y+layout.context.height,'The controls occupy a row below source context');
    assert.ok(Math.abs(layout.context.x-layout.bar.x)<1 && Math.abs(layout.context.width-layout.bar.width)<1,'Source context spans the bar');
  } else {
    assert.ok(layout.controls.x>=layout.context.x+layout.context.width && Math.abs(layout.controls.y+layout.controls.height/2-layout.context.y-layout.context.height/2)<1,'The controls stand beside source context, in its row');
    assert.ok(Math.abs(layout.context.x-layout.bar.x)<1 && Math.abs(layout.controls.x+layout.controls.width-layout.bar.x-layout.bar.width)<1,'Source context and the controls span the bar');
  }
  assert.ok(layout.popover.y>=row.y+row.height || layout.popover.y+layout.popover.height<=row.y,'The details panel opens above or below the action row, never over it');
  assert.ok(layout.popover.x>=0 && layout.popover.y>=0 && layout.popover.x+layout.popover.width<=layout.window.width+1 && layout.popover.y+layout.popover.height<=layout.window.height+1,'The details panel fits the window');
  assert.ok(layout.rows.every(other=>other.y+other.height<=layout.preview.y || other.y>=layout.preview.y+layout.preview.height),'The preview has its own row in the details panel');
  if(layout.permission) {
    assert.ok(layout.permission.y>=layout.preview.y+layout.preview.height,'The optional consent appears below the preview');
    assert.ok(layout.permission.x>=layout.panel.x-1 && layout.permission.x+layout.permission.width<=layout.panel.x+layout.panel.width+1,'Session consent fits the details panel');
  }
  assert.equal(layout.previewInOwnRow,true,'Preview must be outside the action/permission group');
  assert.ok(Math.abs(layout.preview.x-layout.panel.x)<1 && Math.abs(layout.preview.width-layout.panel.width)<1,'The preview spans the details panel instead of a narrow action column');
  assert.equal(layout.fit,'contain','The complete image must remain visible within the larger preview');
  assert.ok(layout.preview.height<=321,'Preview height is bounded without shrinking the whole control column');
  assert.ok(layout.buttons.every(button => button.x>=layout.live.x-1 && button.x + button.width <= layout.live.x + layout.live.width + 1), 'Sharing controls fit inside the bar');
  assert.ok(layout.panelButtons.every(button => button.x>=layout.panel.x-1 && button.x + button.width <= layout.panel.x + layout.panel.width + 1), 'The buttons of the details panel fit inside it');
}
async function narrowSharingLayout() {
  const actions=page.locator('.rs-screen-actions');
  const previous=await actions.getAttribute('style');
  // The panel is placed when it opens (app/SourceMenu.tsx:14-24, on its own resize): it opens over the bar being measured.
  await closeDetails();
  await actions.evaluate(el=>{el.style.width='320px';el.style.maxWidth='100%';});
  try {await checkSharingLayout(true);}
  finally {await actions.evaluate((el,style)=>{if(style===null)el.removeAttribute('style');else el.setAttribute('style',style);},previous);}
  await closeDetails();
}
async function send(text) { lastPrompt=text;providerRun={step:0,completedAt:0}; await page.getByRole('textbox',{name:'Message',exact:true}).fill(text);await page.getByRole('button',{name:/^Send message$|^Send$/}).click(); }
// 2026-12-19: the run has ended when the Stop button is gone and the Send button, which the same control becomes
// (app/page.tsx, aria-label "Stop agent" or "Send message"; app/portable/page.tsx), is back. The second wait was added
// for the redesign (840a18e8), where a waiting approval card had the chat panel to itself and hid the message box with
// its Stop button, so that right after Reject and stop a hidden Stop button did not yet say the run had ended. On the
// owner's word the card stands above the message box again and hides nothing; both waits hold as they did.
async function idle() {
  await page.getByRole('button',{name:/^Stop agent$|^Stop run$/}).waitFor({state:'hidden',timeout:45000});
  await page.getByRole('button',{name:/^Send message$|^Send$/}).waitFor({timeout:45000});
}
async function stableFixture() {
  await page.evaluate(()=>{window.__screenFixtureStable=true;});
  const uploaded=page.waitForResponse(response=>response.url().endsWith('/api/screen') && response.request().postDataJSON()?.requestId==='fixture-stable-image');
  await app.evaluate(()=>globalThis.__sparkScreenRequestFrame(globalThis.__sparkScreenShare.id,'fixture-stable-image'));
  assert.equal((await uploaded).ok(),true,'Stable fixture pixels must reach the server before positional input');
}

/** Miss one bitmap deadline while the synthetic source itself stays available. */
async function onDemandTimeoutKeepsSharing() {
  const shareId=await app.evaluate(()=>globalThis.__sparkScreenShare.id);
  await page.evaluate(()=>{
    const state=window.__frameTimeoutFixture={grab:ImageCapture.prototype.grabFrame,fetch:window.fetch,blocked:false,blockedAt:0,returned:false,tagged:[],stops:0,periodicAfterTimeout:0};
    ImageCapture.prototype.grabFrame=function() {
      if(!state.blocked) {
        state.blocked=true;state.blockedAt=performance.now();
        return new Promise((resolve,reject)=>setTimeout(()=>{state.returned=true;state.grab.call(this).then(resolve,reject);},6500));
      }
      return state.grab.call(this);
    };
    window.fetch=(...args)=>{
      let body;
      if(String(args[0]).endsWith('/api/screen') && typeof args[1]?.body==='string') {try {body=JSON.parse(args[1].body);} catch {}}
      if(body?.action==='stop') state.stops++;
      if(body?.action==='frame') {
        if(body.requestId) state.tagged.push(body.requestId);
        else if(state.blocked && performance.now()-state.blockedAt>=4000) state.periodicAfterTimeout++;
      }
      return state.fetch.apply(window,args);
    };
  });
  try {
    await app.evaluate(()=>globalThis.__sparkScreenRequestFrame(globalThis.__sparkScreenShare.id,'fixture-missed-bitmap'));
    await page.waitForFunction(()=>window.__frameTimeoutFixture.blocked);
    await page.waitForFunction(()=>window.__frameTimeoutFixture.periodicAfterTimeout>0,null,{timeout:9000});
    const state=await page.evaluate(()=>({tagged:window.__frameTimeoutFixture.tagged,stops:window.__frameTimeoutFixture.stops,live:window.__tracks.some(track=>track.readyState==='live')}));
    assert.deepEqual(state.tagged,[],'A missed bitmap deadline must not upload old pixels with the on-demand token');
    assert.equal(state.stops,0,'A live source timeout must retain the existing share');
    assert.equal(state.live,true);
    assert.equal(await app.evaluate(()=>globalThis.__sparkScreenShare?.id),shareId);
    await details();
    assert.equal(await page.locator('.rs-screen-preview').isVisible(),true);
  } finally {
    await page.evaluate(()=>{
      const state=window.__frameTimeoutFixture;
      ImageCapture.prototype.grabFrame=state.grab;
      window.fetch=state.fetch;delete window.__frameTimeoutFixture;
    });
  }
}

/** Focus fires in the select call stack, before React can render pending. */
async function focusDuringChoose() {
  const choice = page.getByRole('button', { name: /Isolated fixture/ });
  await choice.waitFor();
  const sourceLists = await app.evaluate(() => globalThis.__sourceLists);
  await page.evaluate(() => {
    const state = window.__focusChooseRace = { original: window.fetch, triggered: false };
    window.fetch = (...args) => {
      let body;
      if (String(args[0]).endsWith('/api/screen') && typeof args[1]?.body === 'string') {
        try { body = JSON.parse(args[1].body); } catch {}
      }
      if (body?.action === 'select' && !state.triggered) {
        state.triggered = true;
        window.dispatchEvent(new Event('focus'));
      }
      return state.original.apply(window, args);
    };
  });
  try {
    await choice.click();
    await page.waitForFunction(() => window.__tracks.length === 1 && window.__tracks[0].readyState === 'ended');
    assert.equal(await page.evaluate(() => window.__focusChooseRace.triggered), true);
    assert.equal(await app.evaluate(() => globalThis.__sourceLists), sourceLists, 'Focus during selection must not refresh the picker or invalidate capture');
    await page.getByRole('dialog', { name: 'Take a screenshot' }).waitFor({ state: 'hidden' });
  } finally {
    await page.evaluate(() => {
      const state = window.__focusChooseRace;
      if (!state) return;
      window.fetch = state.original;
      delete window.__focusChooseRace;
    });
  }
}

/** Hold real fixture API responses in a known order; no wall-clock race guesses. */
async function delayedFrameDuringControl(enabled, inputApproval) {
  const beforeInputs=await app.evaluate(()=>globalThis.__fixtureInputs.length);
  await page.evaluate(({enabled,inputApproval}) => {
    const state = window.__controlFrameRace = { original: window.fetch, controlEntered: false, frameCaptured: false, frameReturned: false };
    window.fetch = async (...args) => {
      let body;
      if (String(args[0]).endsWith('/api/screen') && typeof args[1]?.body === 'string') {
        try { body = JSON.parse(args[1].body); } catch {}
      }
      if (body?.action === 'control' && body.enabled === enabled && (!inputApproval || body.inputApproval===inputApproval)) {
        state.controlEntered = true;
        await new Promise(resolve => { state.releaseControl = resolve; });
        return state.original.apply(window, args);
      }
      if (body?.action === 'frame' && state.controlEntered && !state.frameCaptured) {
        const response = await state.original.apply(window, args);
        const status=await response.clone().json();state.frameControl = status.controlEnabled;state.frameInputApproval=status.inputApproval;
        state.frameCaptured = true;
        await new Promise(resolve => { state.releaseFrame = resolve; });
        state.frameReturned = true;
        return response;
      }
      return state.original.apply(window, args);
    };
  }, {enabled,inputApproval});
  try {
    // The consent and Allow window control are in the details panel; Stop control is in the bar, and its click closes the panel.
    if(inputApproval || enabled) await details();
    if(inputApproval) await page.getByRole('checkbox',{name:'Allow clicks, typing and keys without asking',exact:true}).click();
    else await page.getByRole('button', { name: enabled ? 'Allow window control' : 'Stop control', exact: true }).click();
    await page.waitForFunction(() => window.__controlFrameRace.frameCaptured);
    assert.equal(await page.evaluate(() => window.__controlFrameRace.frameControl), inputApproval ? true : !enabled, 'Held frame must contain the previous server control state');
    if(inputApproval) assert.equal(await page.evaluate(()=>window.__controlFrameRace.frameInputApproval),inputApproval==='session'?'each_action':'session');
    await page.evaluate(() => window.__controlFrameRace.releaseControl());
    const expected = page.getByRole('button', { name: enabled ? 'Stop control' : 'Allow window control', exact: true });
    await details();
    await expected.waitFor();
    if(inputApproval) assert.equal(await page.getByRole('checkbox',{name:'Allow clicks, typing and keys without asking',exact:true}).isChecked(),inputApproval==='session');
    await page.evaluate(() => window.__controlFrameRace.releaseFrame());
    await page.waitForFunction(() => window.__controlFrameRace.frameReturned);
    // Flush React's work after the stale response reaches the refresh callback.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await expected.isVisible(), true, 'A frame begun while toggling control must not overwrite the completed toggle');
    if(inputApproval) assert.equal(await page.getByRole('checkbox',{name:'Allow clicks, typing and keys without asking',exact:true}).isChecked(),inputApproval==='session','A stale frame cannot overwrite the newer explicit consent');
    assert.equal(await app.evaluate(() => Boolean(globalThis.__sparkScreenShare?.control)), enabled);
    assert.equal(await app.evaluate(() => globalThis.__fixtureInputs.length), beforeInputs);
  } finally {
    await page.evaluate(() => {
      const state = window.__controlFrameRace;
      if (!state) return;
      state.releaseControl?.(); state.releaseFrame?.(); window.fetch = state.original;
      delete window.__controlFrameRace;
    });
  }
}
/** The server changed its grant, but transport lost the response. Do not infer
 * revocation locally; reconcile only when a later authoritative frame arrives. */
async function lostControlResponse(inputApproval) {
  await details();
  const option=page.getByRole('checkbox',{name:'Allow clicks, typing and keys without asking',exact:true});
  const wasChecked=await option.isChecked(), expected=inputApproval==='session';
  assert.notEqual(wasChecked,expected);
  await page.evaluate(inputApproval=>{
    const state=window.__lostControlResponse={original:window.fetch,changed:false,heldFrames:0};
    state.gate=new Promise(resolve=>{state.release=resolve;});
    window.fetch=async(...args)=>{
      let body;
      if(String(args[0]).endsWith('/api/screen') && typeof args[1]?.body==='string') {try{body=JSON.parse(args[1].body);}catch{}}
      if(body?.action==='control' && body.enabled && body.inputApproval===inputApproval) {
        const response=await state.original.apply(window,args);
        if(!response.ok) return response;
        state.changed=true;
        throw new Error(`Fixture lost ${inputApproval} response.`);
      }
      if(body?.action==='frame' && state.changed) {
        const response=await state.original.apply(window,args);state.heldFrames++;
        await state.gate;return response;
      }
      return state.original.apply(window,args);
    };
  },inputApproval);
  try {
    await option.click();
    await page.getByText(`Fixture lost ${inputApproval} response.`,{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Stop control',exact:true}).isVisible(),true,'A lost response does not prove control was revoked');
    assert.equal(await option.isChecked(),wasChecked,'Keep the last acknowledged input permission while status is uncertain');
    assert.equal(await app.evaluate(()=>globalThis.__sparkScreenShare.control.inputApproval),inputApproval,'The fixture server must have applied the permission change');
    await app.evaluate(()=>globalThis.__sparkScreenRequestFrame(globalThis.__sparkScreenShare.id,'fixture-reconcile-lost-response'));
    await page.waitForFunction(()=>window.__lostControlResponse.heldFrames>0);
    assert.equal(await option.isChecked(),wasChecked,'A held frame must not update the consent UI early');
    await page.evaluate(()=>window.__lostControlResponse.release());
    await page.waitForFunction(expected=>{const input=document.querySelector('.rs-screen-permission input');return input?.checked===expected && !input.disabled;},expected);
    assert.equal(await option.isChecked(),expected,'Authoritative frame status must reconcile the uncertain change');
  } finally {
    await page.evaluate(()=>{const state=window.__lostControlResponse;state.release();window.fetch=state.original;delete window.__lostControlResponse;});
  }
}

/** Browser-only pairing/cancellation/layout route fixtures. Real MV3 and page
 * adoption are covered by ui-chrome-browser-pairing.mjs. */
async function chromeTabPairingFlow(portable) {
  const pairingCode=index=>`45217.${String(index).padStart(32,'0')}`;
  const nativeTracks=await page.evaluate(()=>window.__tracks.length);
  await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=640;canvas.height=400;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#162b21';ctx.fillRect(0,0,640,400);ctx.fillStyle='#fff';ctx.font='24px sans-serif';ctx.fillText('ISOLATED CHROME TAB',35,90);
    const state=window.__chromeTabFixture={fetch:window.fetch,clipboard:Object.getOwnPropertyDescriptor(navigator,'clipboard'),data:canvas.toDataURL('image/jpeg'),pairs:[],canceled:[],captures:[],sourcesRequested:0,remembered:false,connected:false,active:false,control:false,inputApproval:'each_action',unexpectedGlobalStops:0};
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{state.copied=text;}}});
    const json=body=>new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}});
    window.fetch=async(...args)=>{
      let body;
      if(String(args[0]).endsWith('/api/screen') && typeof args[1]?.body==='string'){try{body=JSON.parse(args[1].body);}catch{}}
      if(body?.action==='capabilities' || body?.action==='chromeCapabilities') {
        const response=await state.fetch.apply(window,args),data=await response.json();return json({...data,chromeTabSupported:true,chromeBrowserPaired:state.remembered});
      }
      if(body?.action==='sources') {state.sourcesRequested++;return new Response(JSON.stringify({error:'Fixture native screen permission denied.'}),{status:403,headers:{'content-type':'application/json'}});}
      if(body?.action==='chromePair') {
        state.pairs.push(body);state.pair=body;state.paired=false;state.connected=false;state.control=false;state.inputApproval='each_action';
        const code=`45217.${String(state.pairs.length).padStart(32,'0')}`;
        if(state.holdPair){state.holdPair=false;await new Promise(resolve=>{state.releasePair=resolve;});}
        return json({code,expiresAt:Date.now()+120000,remembered:state.remembered});
      }
      if(body?.action==='chromeStatus') return json({state:state.paired?'paired':'pairing'});
      if(body?.action==='chromeCancel') {
        state.canceled.push(body);
        if(body.pairingId===state.pair?.pairingId){state.connected=false;state.active=false;state.control=false;}
        if(state.holdCancel){state.holdCancel=false;await new Promise(resolve=>{state.releaseCancel=resolve;});}
        return json({canceled:true});
      }
      if(body?.action==='start' && body.pairingId) {state.active=true;state.remembered=true;return json({id:'fixture-chrome-share'});}
      if(body?.action==='chromeCapture') {state.captures.push(body);return json({updated:true,data:state.data,controlEnabled:state.control,inputApproval:state.inputApproval});}
      if(body?.action==='control' && state.active) {state.control=body.enabled;state.inputApproval=body.enabled?body.inputApproval||'each_action':'each_action';return json({controlEnabled:state.control,inputApproval:state.inputApproval});}
      if(body?.action==='stop' && body.id==='fixture-chrome-share'){state.active=false;return json({stopped:true});}
      if(body?.action==='stop' && !body.id && state.active){state.unexpectedGlobalStops++;state.active=false;return json({stopped:true});}
      return state.fetch.apply(window,args);
    };
  });
  // `shown`: what the Chrome dialog must say before its pairing button is pressed.
  const begin=async(wait=true,shown=[])=>{
    await chooseSource('Chrome');
    await page.getByRole('dialog',{name:'Chrome browser',exact:true}).waitFor();
    for(const text of shown)await page.getByText(text,{exact:true}).waitFor();
    await page.getByRole('button',{name:/^Pair Chrome browser$|^Pair another browser$/}).click();
    assert.equal(await page.evaluate(()=>window.__chromeTabFixture.sourcesRequested),0,'Chrome pairing never enumerates native windows, even when native permission would fail');
    if(wait)await page.getByRole('dialog',{name:'Pair Chrome browser',exact:true}).waitFor();
  };
  try {
    await begin();
    assert.equal(await page.locator('.rs-chrome-pair-another').count(),0,'First connection must show setup directly');
    await page.getByText(/You can do this on any Chrome tab/).waitFor();
    assert.equal(await page.getByRole('link',{name:'Download extension',exact:true}).getAttribute('href'),'/api/chrome-extension');
    await page.getByRole('button',{name:'Copy pairing code',exact:true}).click();
    assert.equal(await page.evaluate(()=>window.__chromeTabFixture.copied),pairingCode(1));
    await page.evaluate(()=>{window.__chromeTabFixture.holdCancel=true;});
    await page.getByRole('button',{name:'Cancel pairing',exact:true}).click();
    await page.waitForFunction(()=>window.__chromeTabFixture.canceled.length===1);
    assert.equal(await page.locator('.rs-screen-preview').count(),0);

    // A canceled response arriving after a new attempt must not replace its code.
    await page.evaluate(()=>{window.__chromeTabFixture.holdPair=true;});
    await begin(false);await page.waitForFunction(()=>Boolean(window.__chromeTabFixture.releasePair));
    await page.getByRole('button',{name:'Cancel screen selection',exact:true}).click();
    await page.waitForFunction(()=>window.__chromeTabFixture.canceled.length>=2);
    await begin();
    await page.getByText(pairingCode(3),{exact:true}).waitFor();
    await page.evaluate(()=>window.__chromeTabFixture.releasePair());
    await page.waitForFunction(()=>window.__chromeTabFixture.canceled.filter(item=>item.pairingId===window.__chromeTabFixture.pairs[1].pairingId).length>=2);
    assert.equal(await page.getByText(pairingCode(3),{exact:true}).isVisible(),true);
    const pairingPng=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('http')).webContents.capturePage()).toPNG().toString('base64'));
    writeFileSync(join(output,portable?'fixer-chrome-pairing.png':'relay-chrome-pairing.png'),Buffer.from(pairingPng,'base64'));
    const dialog=page.getByRole('dialog',{name:'Pair Chrome browser',exact:true});
    await dialog.evaluate(node=>{node.style.width='320px';node.style.maxWidth='100%';});
    const narrow=await dialog.evaluate(node=>{
      const code=node.querySelector('.rs-chrome-pair-code'),text=code.querySelector('code'),button=code.querySelector('button');
      const rect=element=>{const {left,right,width}=element.getBoundingClientRect();return {left,right,width};};
      return {dialog:rect(node),code:rect(code),text:rect(text),button:rect(button),dialogScroll:node.scrollWidth,dialogClient:node.clientWidth,codeScroll:code.scrollWidth,codeClient:code.clientWidth};
    });
    assert.ok(narrow.dialog.width<=320.5,'Pairing dialog must exercise a 320px layout');
    assert.ok(narrow.dialogScroll<=narrow.dialogClient+1,'Pairing dialog must not overflow horizontally');
    assert.ok(narrow.codeScroll<=narrow.codeClient+1,'Full pairing code and copy button must fit without horizontal scrolling');
    assert.ok(narrow.text.right<=narrow.button.left+1 && narrow.button.right<=narrow.code.right+1,'Pairing code and copy button must not overlap or escape their row');
    await page.getByRole('button',{name:'Copy pairing code',exact:true}).click();
    assert.equal(await page.evaluate(()=>window.__chromeTabFixture.copied),pairingCode(3),'Copy must retain the complete wrapped code');
    const narrowPng=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('http')).webContents.capturePage()).toPNG().toString('base64'));
    writeFileSync(join(output,portable?'fixer-chrome-pairing-narrow.png':'relay-chrome-pairing-narrow.png'),Buffer.from(narrowPng,'base64'));
    await dialog.evaluate(node=>{node.style.width='';node.style.maxWidth='';});

    await page.evaluate(()=>{window.__chromeTabFixture.paired=true;window.__chromeTabFixture.remembered=true;});
    await dialog.waitFor({state:'hidden'});
    // 2026-12-19, the owner's decision after the redesign (840a18e8) had dropped it: the page says by itself again that
    // the browser is paired, in the bar of the sources and with the Add source menu closed (app/ScreenShare.tsx,
    // lib/client/chromePairing.ts). Chrome in the menu says "Paired · idle" (app/SourceMenu.tsx:90), and the Chrome
    // dialog, read below before another browser is paired, says the rest. Opening that dialog ends the confirmation.
    const confirmation=page.getByText('Chrome paired. Ask about your current page in chat.',{exact:true});
    await confirmation.waitFor();
    assert.equal(await page.locator('.rs-source-list').isVisible(),false,'The page confirms the pairing with the Add source menu closed');
    const pairedPng=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('http')).webContents.capturePage()).toPNG().toString('base64'));
    writeFileSync(join(output,portable?'fixer-chrome-paired.png':'relay-chrome-paired.png'),Buffer.from(pairedPng,'base64'));
    // The sentence wraps inside a bar as narrow as the one the sharing controls are measured in (narrowSharingLayout).
    const bar=page.locator('.rs-screen-actions'),barStyle=await bar.getAttribute('style');
    await bar.evaluate(node=>{node.style.width='320px';node.style.maxWidth='100%';});
    try {
      const narrowBar=await bar.evaluate(node=>{
        const box=element=>{const {left,right}=element.getBoundingClientRect();return {left,right};};
        return {bar:box(node),line:box(node.querySelector('.rs-screen-paired')),scroll:node.scrollWidth,client:node.clientWidth};
      });
      assert.ok(narrowBar.scroll<=narrowBar.client+1,'The confirmation must not make a narrow bar scroll sideways');
      assert.ok(narrowBar.line.left>=narrowBar.bar.left-1 && narrowBar.line.right<=narrowBar.bar.right+1,'The confirmation stays inside a narrow bar');
    } finally {await bar.evaluate((node,style)=>{if(style===null)node.removeAttribute('style');else node.setAttribute('style',style);},barStyle);}
    await sourceMenu();
    await page.getByText('Paired · idle',{exact:true}).waitFor();
    assert.equal(await confirmation.isVisible(),true,'Opening the Add source menu leaves the confirmation in place');
    await page.evaluate(async()=>{window.__chromeTabFixture.releaseCancel();await new Promise(resolve=>setTimeout(resolve,50));});
    assert.equal(await page.evaluate(()=>window.__chromeTabFixture.unexpectedGlobalStops),0,'Late cancel must not globally stop a replacement pairing');
    assert.equal(await confirmation.isVisible(),true,'A cancel answered late must not take away the confirmation of a later pairing');
    assert.equal(await page.evaluate(()=>window.__tracks.length),nativeTracks,'Chrome pairing must not start native screen capture');
    assert.equal(await page.evaluate(()=>window.__chromeTabFixture.control),false);
    assert.equal(await page.locator('.rs-screen-preview').count(),0,'Browser pairing must not attach a tab or show page pixels');
    assert.equal(await page.evaluate(()=>window.__chromeTabFixture.captures.length),0);
    await begin(true,['Chrome paired · no tab shared','Ask about a page in chat. Chrome connects its active tab when automatic reading is enabled in the extension.']);
    assert.equal(await confirmation.count(),0,'A pairing is confirmed until the next source dialog is opened');
    const code=page.locator('code[aria-label="Chrome pairing code"]');
    await page.getByText(/A browser is already paired/).waitFor();
    assert.equal(await code.isVisible(),true,'Explicitly pairing another browser must show its new code');
    assert.equal(await page.evaluate(()=>window.__chromeTabFixture.active),false,'Remembering a browser must not start sharing automatically');
    const rememberedPng=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('http')).webContents.capturePage()).toPNG().toString('base64'));
    writeFileSync(join(output,portable?'fixer-chrome-remembered.png':'relay-chrome-remembered.png'),Buffer.from(rememberedPng,'base64'));
    await page.getByRole('button',{name:'Copy pairing code',exact:true}).click();
    assert.equal(await page.evaluate(()=>window.__chromeTabFixture.copied),pairingCode(4),'Explicit setup still offers a new browser pairing code');
    await page.getByRole('button',{name:'Cancel pairing',exact:true}).click();
    await page.getByRole('dialog',{name:'Pair Chrome browser',exact:true}).waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.__chromeTabFixture.remembered),true,'Canceling an invitation does not forget its paired browser');
    assert.equal(await page.locator('.rs-screen-preview').count(),0);

    await begin();
    assert.equal(await code.isVisible(),true);
    await page.getByRole('button',{name:'Cancel pairing',exact:true}).click();
    await page.getByRole('button',{name:'New chat',exact:true}).first().click();
    const state=await page.evaluate(()=>({pairs:window.__chromeTabFixture.pairs,canceled:window.__chromeTabFixture.canceled}));
    assert.ok(state.canceled.some(item=>item.pairingId===state.pairs[4].pairingId && item.botId===state.pairs[4].botId && item.conversationId===state.pairs[4].conversationId));
    assert.ok(state.pairs.every(pair=>pair.browserOnly===true && pair.automatic===false));
    await begin();
    await page.getByText(/A browser is already paired/).waitFor();
    assert.equal(await page.evaluate(()=>window.__chromeTabFixture.active),false,'Changing chat must not silently read a tab');
    await page.getByRole('button',{name:'Cancel pairing',exact:true}).click();
    await page.getByRole('dialog',{name:'Pair Chrome browser',exact:true}).waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.__tracks.length),nativeTracks);
  } finally {
    await page.evaluate(()=>{
      const state=window.__chromeTabFixture;if(!state)return;
      state.releasePair?.();state.releaseCancel?.();window.fetch=state.fetch;
      if(state.clipboard)Object.defineProperty(navigator,'clipboard',state.clipboard);else delete navigator.clipboard;
      delete window.__chromeTabFixture;
    });
  }
}

/** Real app tool -> coordinator -> renderer -> screen routes, with synthetic tab
 * bytes and a fake extension. No browser profile, desktop or native input. */
async function automaticChromeFlow(portable) {
  await page.getByRole('button',{name:'New chat',exact:true}).first().click();
  const data=await page.evaluate(()=>{
    const canvas=document.createElement('canvas');canvas.width=640;canvas.height=400;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#253b4f';ctx.fillRect(0,0,640,400);ctx.fillStyle='#fff';ctx.font='24px sans-serif';ctx.fillText('AUTOMATIC CHROME FIXTURE',35,100);
    return canvas.toDataURL('image/jpeg');
  });
  await app.evaluate(({BrowserWindow},data)=>{
    const state=globalThis.__automaticChromeFixture={requests:[],begins:[],captures:0,state:'idle',generation:0,activeTab:1,selectedTab:1};
    const source=()=>({id:`chrome:automatic-fixture-${state.selectedTab}`,name:'Automatic Chrome fixture'});
    const bridge={hasRemembered:()=>true,begin:async options=>{
      state.begins.push(options);state.state='pairing';const generation=++state.generation;
      setTimeout(()=>{if(state.generation===generation){state.selectedTab=state.activeTab;state.state='connected';}},30);
      return {code:'fixture-automatic-code',remembered:true,expiresAt:Date.now()+120000};
    },status:()=>({state:state.state,...(state.state==='connected'?{source:source()}:{})}),
      active:()=>state.state==='connected',target:()=>state.state==='connected'?source():null,
      currentTab:async()=>state.activeTab===state.selectedTab,
      reset:()=>{state.generation++;state.state='idle';globalThis.__sparkScreenStop?.();},
      capture:async()=>{state.captures++;return{data,target:{sourceId:source().id,binding:'automatic-fixture-document'}};},
    };
    globalThis.__sparkChromeTabs=bridge;
    globalThis.__sparkScreenPicker={active:bridge.active,target:bridge.target,reset:bridge.reset,availability:async()=>({available:bridge.active()})};
    globalThis.__sparkChromeRequestTab=request=>{
      state.requests.push(request);
      const contents=BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().startsWith('http')).webContents;
      void contents.executeJavaScript(`window.dispatchEvent(new CustomEvent('relay-chrome-request',{detail:${JSON.stringify(request)}}))`);
    };
    globalThis.__sparkChromeCancelRequest=request=>{
      const contents=BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().startsWith('http')).webContents;
      void contents.executeJavaScript(`window.dispatchEvent(new CustomEvent('relay-chrome-request-cancel',{detail:${JSON.stringify(request)}}))`);
    };
  },data);
  assert.equal(await app.evaluate(()=>globalThis.__automaticChromeFixture.requests.length),0);
  assert.equal(await page.locator('.rs-screen-preview').count(),0,'Saved pairing alone must not open a page');
  mode='chrome-auto';await send('Shrn tuhle stranku.');
  await page.getByText('Fixture automatic Chrome page received without opening the sharing menu.',{exact:true}).waitFor({timeout:45000});await idle();
  // The sharing bar is there by itself; its preview and Allow tab control are in the details panel, which is no dialog.
  await details();
  await page.locator('.rs-screen-preview').waitFor();
  assert.equal(await page.getByRole('dialog').count(),0,'Automatic read must not show a source picker or pairing dialog');
  await page.getByRole('button',{name:'Allow tab control',exact:true}).waitFor();
  const state=await app.evaluate(()=>({requests:globalThis.__automaticChromeFixture.requests,begins:globalThis.__automaticChromeFixture.begins,captures:globalThis.__automaticChromeFixture.captures,control:!!globalThis.__sparkScreenShare.control,botId:globalThis.__sparkScreenShare.botId,chat:globalThis.__sparkScreenShare.conversationId}));
  assert.equal(state.requests.length,1);assert.deepEqual(state.begins,[{automatic:true}]);assert.ok(state.captures>0);assert.equal(state.control,false);
  assert.equal(state.requests[0].conversationId,state.chat);assert.equal(state.requests[0].botId,state.botId);
  const png=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().startsWith('http')).webContents.capturePage()).toPNG().toString('base64'));
  writeFileSync(join(output,portable?'fixer-chrome-automatic.png':'relay-chrome-automatic.png'),Buffer.from(png,'base64'));
  await page.getByRole('button',{name:'Allow tab control',exact:true}).click();
  await page.getByRole('button',{name:'Stop control',exact:true}).waitFor();
  await page.getByRole('checkbox',{name:'Allow clicks, typing and keys without asking',exact:true}).click();
  await page.waitForFunction(()=>{const input=document.querySelector('.rs-screen-permission input');return input?.checked&&!input.disabled;});
  assert.equal(await app.evaluate(()=>globalThis.__sparkScreenShare.control?.inputApproval),'session');
  await app.evaluate(()=>{globalThis.__automaticChromeFixture.activeTab=2;});
  assert.equal(await app.evaluate(()=>globalThis.__sparkChromeTabs.target().id),'chrome:automatic-fixture-1','Merely activating another browser tab must not retarget the selected share');
  mode='chrome-auto';await send('A co je napsane tady?');
  await page.getByText('Fixture automatic Chrome page received without opening the sharing menu.',{exact:true}).nth(1).waitFor({timeout:45000});await idle();
  await details();
  await page.locator('.rs-screen-preview').waitFor();
  const replacement=await app.evaluate(()=>({requests:globalThis.__automaticChromeFixture.requests,begins:globalThis.__automaticChromeFixture.begins,target:globalThis.__sparkChromeTabs.target(),control:!!globalThis.__sparkScreenShare.control,chat:globalThis.__sparkScreenShare.conversationId}));
  assert.equal(replacement.requests.length,2);assert.deepEqual(replacement.begins,[{automatic:true},{automatic:true}]);
  assert.equal(replacement.requests[1].replaceSourceId,'chrome:automatic-fixture-1','Same-chat replacement must identify the exact old Chrome source');
  assert.equal(replacement.requests[1].conversationId,state.chat);assert.equal(replacement.chat,state.chat);
  assert.equal(replacement.target.id,'chrome:automatic-fixture-2');assert.equal(replacement.control,false,'The old session input grant must not transfer to a newly selected active tab');
  assert.equal(await page.getByRole('dialog').count(),0,'An explicit same-chat current-page request must not ask for another pairing code');
  await page.getByRole('button',{name:'New chat',exact:true}).first().click();
  await page.locator('.rs-screen-preview').waitFor({state:'detached'});
  assert.equal(await app.evaluate(()=>Boolean(globalThis.__sparkScreenShare)),false,'Changing chat revokes automatic read sharing');
  assert.equal(await app.evaluate(()=>globalThis.__automaticChromeFixture.requests.length),2,'A new chat must not reconnect without a new request');
  await app.evaluate(()=>{globalThis.__automaticChromeFixture.activeTab=3;});
  mode='chrome-auto';await send('Shrn tuhle stranku.');
  await page.getByText('Fixture automatic Chrome page received without opening the sharing menu.',{exact:true}).waitFor({timeout:45000});await idle();
  await details();
  await page.locator('.rs-screen-preview').waitFor();
  const next=await app.evaluate(()=>({requests:globalThis.__automaticChromeFixture.requests,begins:globalThis.__automaticChromeFixture.begins,target:globalThis.__sparkChromeTabs.target(),control:!!globalThis.__sparkScreenShare.control}));
  assert.equal(next.requests.length,3);assert.deepEqual(next.begins,[{automatic:true},{automatic:true},{automatic:true}]);
  assert.notEqual(next.requests[0].conversationId,next.requests[2].conversationId,'The new page request must be scoped to the new chat');
  assert.equal(next.target.id,'chrome:automatic-fixture-3','The new request connects the currently active tab');
  assert.equal(next.control,false,'A new tab request starts read-only');
  assert.equal(await page.getByRole('dialog').count(),0,'Switching the active tab between requests must not ask for another pairing code');
  await page.getByRole('button',{name:'Stop sharing',exact:true}).click();
  await page.locator('.rs-screen-preview').waitFor({state:'detached'});
}

/** Paired browser adoption uses real screen routes, then two complete model runs.
 * Only the extension/native bridges are fake; synthetic form pixels and exact
 * input records expose accidental browser substitution and lost chat scope. */
async function manualChromeTaskFlow(portable) {
  await page.getByRole('button',{name:'New chat',exact:true}).first().click();
  const images=await page.evaluate(()=>Object.fromEntries(['250000','600000','450000'].map(amount=>{
    const canvas=document.createElement('canvas');canvas.width=800;canvas.height=500;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#253b4f';ctx.fillRect(0,0,800,500);
    ctx.fillStyle='#fff';ctx.font='25px sans-serif';ctx.fillText('SIGNED-IN FORM FIXTURE',45,75);
    ctx.font='18px sans-serif';ctx.fillText('Synthetic account / no request will be submitted',45,115);
    ctx.fillText('Fictitious loan amount',180,205);ctx.fillStyle='#fff';ctx.fillRect(180,225,440,65);
    ctx.fillStyle='#142235';ctx.font='28px sans-serif';ctx.fillText(amount,205,267);
    return [amount,canvas.toDataURL('image/jpeg')];
  })));
  await app.evaluate(({BrowserWindow},images)=>{
    const original={tabs:globalThis.__sparkChromeTabs,picker:globalThis.__sparkScreenPicker,input:globalThis.__sparkWindowInput,browser:globalThis.__sparkChatBrowser,requestFrame:globalThis.__sparkScreenRequestFrame};
    const state=globalThis.__manualChromeFixture={original,begins:[],captures:[],inputs:[],privateCalls:[],state:'idle',amount:'250000',firstResultHash:null,readUnavailable:false,failedReads:0};
    const source={id:'chrome:manual-form-fixture',name:'Signed-in form fixture'};
    const bridge={hasRemembered:()=>true,begin:async options=>{
      state.begins.push(options);state.state='pairing';setTimeout(()=>{if(state.state==='pairing')state.state='connected';},30);
      return {code:'45217.abcdef0123456789abcdef0123456789',remembered:true,expiresAt:Date.now()+120000};
    },status:()=>({state:state.state,...(state.state==='connected'?{source}:{})}),
      active:()=>state.state==='connected',target:()=>state.state==='connected'?source:null,currentTab:async()=>true,
      reset:()=>{state.state='idle';globalThis.__sparkScreenStop?.();},
      capture:async()=>{
        if(state.readUnavailable){state.failedReads++;throw Object.assign(new Error('Synthetic tab frame temporarily unavailable'),{code:'chrome_read_unavailable'});}
        state.captures.push({amount:state.amount,at:Date.now()});return{data:images[state.amount],target:{sourceId:source.id,binding:'manual-form-document'}};
      },
    };
    globalThis.__sparkChromeTabs=bridge;
    globalThis.__sparkScreenPicker={sources:async()=>[],active:bridge.active,target:bridge.target,reset:bridge.reset,availability:async()=>({available:bridge.active()})};
    globalThis.__sparkWindowInput={nativeAvailable:false,
      inspect:async sourceId=>{if(sourceId!==source.id || !bridge.active())throw new Error('Wrong Chrome fixture target');return {relayTransport:'chrome',sourceId};},
      execute:async(target,action,signal)=>{
        signal.throwIfAborted();
        if(!bridge.active() || target.relayTransport!=='chrome' || target.binding?.sourceId!==source.id || target.binding?.binding!=='manual-form-document')throw new Error('Input escaped the observed Chrome document');
        if(action.action!=='fill' || action.x!==500 || action.y!==500 || !['600000','450000'].includes(action.text))throw new Error('Unexpected fixture input');
        state.inputs.push({...action});state.amount=action.text;
        return {sent:true,completedAt:Date.now()};
      },
    };
    globalThis.__sparkChatBrowser={...original.browser,version:1,act:async request=>{state.privateCalls.push(request);throw new Error('The fixture must never open a separate private browser');}};
    globalThis.__sparkScreenRequestFrame=(id,requestId)=>{
      const contents=BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().startsWith('http')).webContents;
      void contents.executeJavaScript(`window.dispatchEvent(new CustomEvent('relay-screen-frame-request',{detail:${JSON.stringify({id,requestId})}}))`);
    };
  },images);
  try {
    const nativeTracks=await page.evaluate(()=>window.__tracks.length);
    assert.equal(await app.evaluate(()=>Boolean(globalThis.__sparkScreenShare)),false,'Remembered pairing has not yet adopted a tab');
    mode='chrome-form-start';await send('Precti pripojeny uverovy formular.');
    await page.getByText('Fixture paired browser form is ready.',{exact:true}).waitFor({timeout:45000});await idle();
    await details();
    await page.locator('.rs-screen-preview').waitFor();
    assert.equal(await page.getByRole('dialog',{name:'Pair Chrome browser',exact:true}).count(),0);
    assert.equal(await page.evaluate(()=>window.__tracks.length),nativeTracks,'Chrome tab sharing must not start native capture');
    const scope=await app.evaluate(()=>({id:globalThis.__sparkScreenShare.id,conversationId:globalThis.__sparkScreenShare.conversationId,botId:globalThis.__sparkScreenShare.botId}));
    assert.deepEqual(await app.evaluate(()=>globalThis.__manualChromeFixture.begins),[{automatic:true}]);
    await page.getByRole('button',{name:'Allow tab control',exact:true}).click();
    await page.getByRole('button',{name:'Stop control',exact:true}).waitFor();
    assert.equal(await page.getByRole('checkbox',{name:'Allow clicks, typing and keys without asking',exact:true}).isChecked(),false);

    mode='chrome-form-first';await send('V pripojene karte vypln do cvicneho uveroveho formulare fiktivni castku 600000. Nic neodesilej.');
    await page.getByRole('button',{name:'Approve once',exact:true}).waitFor({timeout:45000});
    assert.equal(await app.evaluate(()=>globalThis.__manualChromeFixture.inputs.length),0,'The fill must await its exact action approval');
    assert.equal(await app.evaluate(()=>globalThis.__manualChromeFixture.privateCalls.length),0,'The wrong model tool choice must not reach a private browser');
    await page.getByRole('button',{name:'Approve once',exact:true}).click();
    await page.getByText('Fixture connected form amount is 600000; no private browser opened.',{exact:true}).waitFor({timeout:45000});await idle();
    assert.deepEqual(await app.evaluate(()=>({id:globalThis.__sparkScreenShare.id,conversationId:globalThis.__sparkScreenShare.conversationId,botId:globalThis.__sparkScreenShare.botId})),scope,'Completing the run must keep the same connected source');
    assert.deepEqual(await app.evaluate(()=>globalThis.__manualChromeFixture.inputs.map(action=>({action:action.action,text:action.text}))),[{action:'fill',text:'600000'}]);

    await details();
    await page.getByRole('checkbox',{name:'Allow clicks, typing and keys without asking',exact:true}).click();
    await page.waitForFunction(()=>{const input=document.querySelector('.rs-screen-permission input');return input?.checked && !input.disabled;});
    mode='chrome-form-second';await send('Ve stejnem formulari zmen castku na 450000. Opet nic neodesilej.');
    await page.getByText('Fixture same connected form amount is 450000; session permission reused.',{exact:true}).waitFor({timeout:45000});await idle();
    assert.equal(await page.getByRole('button',{name:'Approve once',exact:true}).count(),0,'Session consent must avoid a second fill approval');
    assert.deepEqual(await app.evaluate(()=>({id:globalThis.__sparkScreenShare.id,conversationId:globalThis.__sparkScreenShare.conversationId,botId:globalThis.__sparkScreenShare.botId})),scope);
    assert.deepEqual(await app.evaluate(()=>globalThis.__manualChromeFixture.inputs.map(action=>({action:action.action,text:action.text}))),[{action:'fill',text:'600000'},{action:'fill',text:'450000'}]);
    assert.equal(await app.evaluate(()=>globalThis.__manualChromeFixture.privateCalls.length),0);
    assert.equal(await app.evaluate(()=>globalThis.__manualChromeFixture.begins.length),1,'Two form tasks must reuse the same selected tab, not reconnect');
    const png=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().startsWith('http')).webContents.capturePage()).toPNG().toString('base64'));
    writeFileSync(join(output,portable?'fixer-chrome-form.png':'relay-chrome-form.png'),Buffer.from(png,'base64'));

    // Exercise real route/UI recovery across the former 15-second expiry. An
    // unavailable read must discard stale pixels, keep the selected tab, and
    // resume viewing without another extension handshake.
    // 2026-11-13, follows 8ad1daf (refined by 154fed5): a Chrome read pause no longer revokes tab control at
    // once ("Stale frames revoke input permission"). It drops the image and the observation, so no input can
    // follow, and keeps the grant for up to 30 s, which the page shows with Stop control still usable. A
    // longer pause ends the grant, and recovery does not bring it back.
    await app.evaluate(()=>{globalThis.__manualChromeFixture.readUnavailable=true;});
    await page.locator('.rs-screen-live[data-paused="true"]').waitFor();
    await page.locator('.rs-screen-preview').waitFor({state:'detached'});
    await page.waitForTimeout(17000);
    assert.equal(await app.evaluate(()=>globalThis.__manualChromeFixture.state),'connected','A frame gap must preserve the extension transport');
    assert.deepEqual(await app.evaluate(()=>({id:globalThis.__sparkScreenShare.id,conversationId:globalThis.__sparkScreenShare.conversationId,botId:globalThis.__sparkScreenShare.botId})),scope,'A frame gap must preserve bot/chat/source scope');
    const pausedGrant=()=>app.evaluate(()=>{
      const share=globalThis.__sparkScreenShare;
      return {control:Boolean(share.control),inputApproval:share.control?.inputApproval??null,pixels:Boolean(share.data),
        observation:Boolean(share.observed),pausedMs:Date.now()-share.pausedAt};
    });
    const {pausedMs:keptFor,...kept}=await pausedGrant();
    assert.ok(keptFor<30000,`The first reading of the grant must fall inside the 30 s bound, got ${keptFor} ms`);
    assert.deepEqual(kept,{control:true,inputApproval:'session',pixels:false,observation:false},
      'A read pause under 30 s keeps the session grant, without pixels or an observation that input could use');
    // 2026-12-19, follows the redesign (840a18e8): the bar's sentence "… Tab control stays allowed for up to 30 seconds;
    // nothing is sent until Relay has read the page again." is now this paragraph of the details panel
    // (app/ScreenShare.tsx:650-651), where the kept consent is shown too.
    await details();
    await page.getByText('Keep the tab open. Control stays allowed for up to 30 seconds. Input waits for a new image.',{exact:true}).waitFor();
    const stopControl=page.getByRole('button',{name:'Stop control',exact:true});
    assert.equal(await stopControl.isEnabled(),true,'Stop control stays usable during a read pause');
    const pausedConsent=page.getByRole('checkbox',{name:'Allow clicks, typing and keys without asking',exact:true});
    assert.deepEqual([await pausedConsent.isChecked(),await pausedConsent.isDisabled()],[true,true],
      'The kept consent is shown and cannot be changed while paused');
    assert.ok(await app.evaluate(()=>globalThis.__manualChromeFixture.failedReads)>=2,'The renderer must retry unavailable reads');
    const allowControl=page.getByRole('button',{name:'Allow tab control',exact:true});
    await allowControl.waitFor({timeout:30000});
    const ended=await pausedGrant();
    assert.equal(ended.control,false,'A read pause longer than 30 s ends the kept grant');
    assert.ok(ended.pausedMs>30000,`The grant must last the whole 30 s bound, ended within ${ended.pausedMs} ms`);
    assert.equal(await allowControl.isDisabled(),true,'Enabling control waits for a fresh image');
    assert.equal(await app.evaluate(()=>globalThis.__manualChromeFixture.state),'connected','A long frame gap must preserve the extension transport');
    await app.evaluate(()=>{globalThis.__manualChromeFixture.readUnavailable=false;});
    await page.locator('.rs-screen-live[data-paused="false"]').waitFor();
    await details();
    await page.locator('.rs-screen-preview').waitFor();
    assert.equal(await app.evaluate(()=>globalThis.__manualChromeFixture.begins.length),1,'Read recovery must not need pairing or silently select another tab');
    assert.equal(await app.evaluate(()=>globalThis.__manualChromeFixture.inputs.length),2,'Read recovery must not repeat prior input');
    assert.equal(await app.evaluate(()=>Boolean(globalThis.__sparkScreenShare.control)),false,'Recovered images must not silently restore input permission');
    await page.getByRole('button',{name:'Allow tab control',exact:true}).click();
    await page.getByRole('button',{name:'Stop control',exact:true}).waitFor();
    await page.getByRole('button',{name:'Stop control',exact:true}).click();
    await details();
    await page.getByRole('button',{name:'Allow tab control',exact:true}).waitFor();
    assert.equal(await app.evaluate(()=>Boolean(globalThis.__sparkScreenShare.control)),false);
    assert.equal(await page.locator('.rs-screen-preview').isVisible(),true,'Stopping control must preserve viewing');
    await page.getByRole('button',{name:'Stop sharing',exact:true}).click();
    await page.locator('.rs-screen-preview').waitFor({state:'detached'});
    await waitForMain(()=>!globalThis.__sparkScreenShare && globalThis.__manualChromeFixture.state==='idle','Stopping sharing must revoke its server source');
    await assert.rejects(api('/api/screen',{action:'control',...scope,enabled:true,inputApproval:'session'}),/Start sharing/,'Old share IDs cannot re-enable input');
    assert.equal(await app.evaluate(()=>globalThis.__manualChromeFixture.inputs.length),2);
  } finally {
    if(await page.getByRole('button',{name:'Stop sharing',exact:true}).count())await page.getByRole('button',{name:'Stop sharing',exact:true}).click().catch(()=>{});
    await app.evaluate(()=>{
      const state=globalThis.__manualChromeFixture;if(!state)return;
      globalThis.__sparkScreenStop?.();globalThis.__sparkChromeTabs=state.original.tabs;globalThis.__sparkScreenPicker=state.original.picker;
      globalThis.__sparkWindowInput=state.original.input;globalThis.__sparkChatBrowser=state.original.browser;
      globalThis.__sparkScreenRequestFrame=state.original.requestFrame;
      delete globalThis.__manualChromeFixture;
    });
  }
}
try {
  for(const portable of [false,true]) {
    const profile=join(temp.path,portable?'portable':'relay');mkdirSync(profile,{recursive:true});
    const env={...process.env}; for(const key of Object.keys(env)) if(/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|TYPESAFE_|SEARCH_|AGENT_|OLLAMA_|IMAGE_GENERATOR_|MCP_|NEXT_|__NEXT_)/i.test(key))delete env[key]; delete env.ELECTRON_RUN_AS_NODE;
    Object.assign(env,{SPARK_BUILD_DIR:buildDir,SPARK_CHAT_PROFILE:profile,SPARK_CHAT_CONFIG_FILE:join(profile,'config.env'),SPARK_CHAT_DB:join(profile,'chat.db'),SPARK_AGENT_HOME:join(profile,'agent'),AGENT_WORKSPACE:join(profile,'workspace'),SPARK_DEFAULT_TEAM:'presets',SPARK_MCP_HIDDEN:'*',TYPESAFE_ENABLED:'false',OLLAMA_LAN_DISCOVERY:'false',AGENT_AUTO_LEARN:'false',LLM_ENDPOINTS:'test',LLM_TEST_URL:provider.url,LLM_TEST_TYPE:'openai',LLM_TEST_LABEL:'Fixture',LLM_MODEL:'screen-fixture'});
    if(portable)Object.assign(env,{SPARK_PORTABLE_FIXER:'1',SPARK_PORTABLE_ROOT:profile});
    // 2026-11-13: Fixer starts from fixerRuntime() of tests/helpers.mjs. Portable mode takes no SPARK_* variable from
    // its launch (5c6f9ff), so the SPARK_BUILD_DIR this check passes since be2471a never reached it and it looked for
    // <stage>/.next/standalone, which a release stage does not have: "The app could not start ... ENOENT ... chdir".
    // Before be2471a this check put a .next junction into the stage itself.
    const runtime=portable?fixerRuntime(stage,buildDir,join(temp.path,'fixer-runtime')):stage;
    app=await _electron.launch({executablePath:resolve('node_modules/electron/dist/electron.exe'),args:[join(runtime,'electron/main.js')],
      cwd:profile,env,timeout:60000});
    app.process().stderr.on('data',chunk=>process.stderr.write(chunk));
    console.log('Launched '+(portable?'Fixer':'Relay'));
    try { page=await appWindow(app,45000); } catch(error) { console.log(await Promise.all(app.windows().map(p=>p.locator('body').innerText().catch(()=>p.url())))); throw error; }page.on('pageerror',e=>errors.push(String(e)));page.setDefaultTimeout(20000);
    if(portable) {
      await page.waitForURL('**/portable');
      await api('/api/portable',{action:'save',connection:{baseUrl:provider.url,model:'screen-fixture',type:'openai'},apiKey:'fixture-only',commands:'ask',readFolders:[]});
      await page.reload(); await page.getByRole('button',{name:'Settings',exact:true}).waitFor();
    } else await page.getByRole('button',{name:'Model',exact:true}).filter({hasText:'screen-fixture'}).waitFor();
    await mockCapture();
    if(chromeTaskOnly){await manualChromeTaskFlow(portable);await app.close();app=null;console.log(`PASS ${portable?'Fixer':'Relay'}: automatic Chrome adoption across two real form tasks, private-browser substitution rejected, fill approval/session consent, fresh post-input and next-turn pixels, stop-scope revocation`);continue;}
    if(chromeOnly){await chromeTabPairingFlow(portable);await automaticChromeFlow(portable);await manualChromeTaskFlow(portable);await app.close();app=null;console.log(`PASS ${portable?'Fixer':'Relay'}: browser-only pairing, complete 38-character code and 320px layout, cancellation races, native-permission independence, preview/control, automatic active-tab selection without sharing-menu clicks, form tasks with browser-substitution guard, approval/session consent and scope revocation`);continue;}
    mode='snapshot';
    await chooseSource('Screenshot');
    await page.getByRole('button',{name:/Isolated fixture/}).waitFor();
    await page.getByRole('heading',{name:'Minimized windows',exact:true}).waitFor();
    await page.getByRole('textbox',{name:'Find a window',exact:true}).fill('Chrome');
    await page.getByRole('button',{name:/Google Chrome - Isolated fixture/}).waitFor();
    await page.getByRole('region',{name:'Minimized windows',exact:true}).waitFor({state:'hidden'});
    assert.equal(await page.getByRole('button',{name:/Restore Notepad/}).count(),0,'Unrelated minimized windows must not remain in a Chrome search');
    assert.equal(await page.getByText(/These windows were minimized/).count(),0,'A minimized warning must not describe an available Chrome result');
    await page.getByRole('textbox',{name:'Find a window',exact:true}).fill('no matching fixture');
    await page.getByText('No matching windows or monitors.',{exact:true}).waitFor();
    assert.equal(await page.getByRole('region',{name:'Minimized windows',exact:true}).count(),0);
    await page.getByRole('textbox',{name:'Find a window',exact:true}).fill('fixture');
    await page.getByRole('heading',{name:'Minimized windows',exact:true}).waitFor();
    await page.getByRole('button',{name:/Restore Notepad/}).waitFor();
    const beforeFocusRefresh=await app.evaluate(()=>globalThis.__sourceLists);
    await page.getByRole('textbox',{name:'Find a window',exact:true}).fill('fixture');
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await page.getByRole('button',{name:/Isolated fixture/}).waitFor();
    assert.equal(await app.evaluate(()=>globalThis.__sourceLists),beforeFocusRefresh+1,'Returning to the picker must refresh native window state');
    assert.equal(await page.getByRole('textbox',{name:'Find a window',exact:true}).inputValue(),'fixture','Refresh must preserve the window search');
    assert.equal(await page.evaluate(()=>window.__tracks.length),0,'Refreshing window state must not capture anything');
    await app.evaluate(() => { globalThis.__failRestore = true; });
    await page.getByRole('button',{name:/Restore Notepad/}).click();
    await page.getByText('Fixture restore failed. Choose Refresh windows.', { exact: true }).waitFor();
    await page.locator('.rs-screen-picker button:not(:disabled)').filter({ hasText: 'Refresh windows' }).waitFor();
    assert.equal(await page.locator('.rs-screen-sources button').count(), 0, 'Failed restore must not leave expired source or restore choices visible');
    assert.equal(await page.evaluate(() => window.__tracks.length), 0, 'Failed restore must not start capture');
    await app.evaluate(() => { globalThis.__failRestore = false; });
    await page.getByRole('button',{name:'Refresh windows',exact:true}).click();
    await page.getByRole('button',{name:/Restore Notepad/}).waitFor();
    await page.getByRole('button',{name:/Restore Notepad/}).click();
    await page.getByRole('button',{name:/Notepad - restored fixture/}).waitFor();
    assert.equal(await page.evaluate(()=>window.__tracks.length),0,'Restoring a window must not start capture');
    const beforeRefresh=await app.evaluate(()=>globalThis.__sourceLists);
    await page.getByRole('button',{name:'Refresh windows',exact:true}).click();
    await page.getByRole('button',{name:/Isolated fixture/}).waitFor();
    assert.equal(await app.evaluate(()=>globalThis.__sourceLists),beforeRefresh+1);
    const colours=await page.locator('.rs-screen-sources button').first().evaluate(el=>({ink:getComputedStyle(el).color,fill:getComputedStyle(el).backgroundColor}));
    assert.notEqual(colours.ink,colours.fill,'Picker labels must contrast with their background');
    const pickerPng=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('http')).webContents.capturePage()).toPNG().toString('base64'));
    writeFileSync(join(output,portable?'fixer-picker.png':'relay-picker.png'),Buffer.from(pickerPng,'base64'));
    await page.getByRole('button',{name:'Cancel screen selection'}).click();
    assert.equal(await page.evaluate(()=>window.__tracks.length),0);
    await chooseSource('Screenshot');await focusDuringChoose();
    await send('Inspect this fixture screenshot.');await page.getByText('Fixture screenshot received.',{exact:true}).waitFor({timeout:45000});await idle();
    mode='live';await share();await staticSourceKeepsControl();await onDemandTimeoutKeepsSharing();await minimizedSourceAndResume();await sourceLossAndResume();
    if(!portable) {const scope=await app.evaluate(()=>({conversationId:globalThis.__sparkScreenShare.conversationId,botId:globalThis.__sparkScreenShare.botId}));const routed=await api('/api/bots/suggest',{...scope,message:'Muzes projit tuhle stranku?'});assert.equal(routed.suggestion,null);assert.equal(routed.coding,null);assert.match(routed.notice,/Screen sharing/);}
    await send('Inspect my shared fixture.');await page.getByText('Fixture shared image received.',{exact:true}).waitFor({timeout:45000});await idle();
    await delayedFrameDuringControl(true);
    await delayedFrameDuringControl(false);
    await details();
    await page.getByRole('button',{name:'Allow window control',exact:true}).click();await page.getByRole('button',{name:'Stop control',exact:true}).waitFor();
    // 2026-12-19, follows the redesign (840a18e8): the bar's sentence "Scrolling allowed; clicks, typing and keys need
    // approval." is now a paragraph of the details panel, and the bar keeps a short access label after the bot's name
    // (app/ScreenShare.tsx:624-626, 642, 655-658). The session sentence below moved the same way.
    await page.getByText('Scrolling allowed. Clicks, typing and keys need approval.',{exact:true}).waitFor();
    assert.match(await page.locator('.rs-screen-context small').textContent(),/ · Control · ask before input$/);
    const sessionOption=page.getByRole('checkbox',{name:'Allow clicks, typing and keys without asking',exact:true});
    assert.equal(await sessionOption.isChecked(),false,'Session input must start disabled');
    await checkSharingLayout();await narrowSharingLayout();
    await lostControlResponse('session');await lostControlResponse('each_action');
    // Portable exposes no global approval-mode switch and intentionally rejects
    // PATCH here. Exercise its real default; Relay covers both global modes.
    const approvalModes=portable?[(await api('/api/tool-approvals')).approvalMode]:['auto','ask'];
    if(portable) assert.deepEqual(approvalModes,['auto']);
    for(approvalMode of approvalModes) {
      if(!portable) assert.equal((await api('/api/tool-approvals',{approvalMode},'PATCH')).approvalMode,approvalMode);
      const beforeInputs=await app.evaluate(()=>globalThis.__fixtureInputs.length);
      const grantedShare=await app.evaluate(()=>({id:globalThis.__sparkScreenShare.id,revision:globalThis.__sparkScreenShare.controlRevision}));
      mode='scroll';await send(`Scroll the shared fixture down two notches, inspect it, then one more notch in ${approvalMode} mode.`);
      // No approval is submitted here. Completion requires both bounded scrolls to
      // use the explicit window grant, including in Ask, and each fresh-frame check.
      await page.getByText(`Fixture repeated scroll completed in ${approvalMode} mode.`,{exact:true}).waitFor({timeout:45000});await idle();
      assert.equal(await page.getByRole('button',{name:'Approve once',exact:true}).count(),0);
      assert.deepEqual((await app.evaluate(()=>globalThis.__fixtureInputs)).slice(beforeInputs).map(input=>({action:input.action,steps:input.steps})),[{action:'scroll',steps:-2},{action:'scroll',steps:-1}]);
      assert.deepEqual(await app.evaluate(()=>({id:globalThis.__sparkScreenShare.id,revision:globalThis.__sparkScreenShare.controlRevision})),grantedShare,'Repeated scrolls must reuse only the current window grant');

      mode='click';await send(`Request a click on the shared fixture in ${approvalMode} mode.`);
      await page.getByRole('button',{name:'Approve once',exact:true}).waitFor({timeout:45000});
      assert.equal(await app.evaluate(()=>globalThis.__fixtureInputs.length),beforeInputs+2,'A click must remain pending, including in Auto mode');
      assert.equal(await page.getByRole('button',{name:'Approve and stop asking',exact:true}).count(),0);
      // 2026-12-19, follows the redesign (840a18e8): the card's standing approval is no longer that button but
      // "Change approvals for all agents…" with "Approve and enable Auto for all" inside (app/ToolApproval.tsx:9-21, 121).
      assert.equal(await page.getByText('Change approvals for all agents…',{exact:true}).count(),0);
      assert.equal(await page.getByRole('button',{name:'Approve and enable Auto for all',exact:true,includeHidden:true}).count(),0);
      await page.getByRole('button',{name:portable?'Deny':'Reject and stop',exact:true}).click();await idle();
      assert.equal(await app.evaluate(()=>globalThis.__fixtureInputs.length),beforeInputs+2,'Rejecting a click must not send input');

      // Keep synthetic contents stable while approving positional input; the
      // canvas still decodes new frames so post-input observation is exercised.
      await stableFixture();
      mode='approve-click';await send(`Request one approved fixture click in ${approvalMode} mode.`);
      await page.getByRole('button',{name:'Approve once',exact:true}).waitFor({timeout:45000});
      assert.equal(await app.evaluate(()=>globalThis.__fixtureInputs.length),beforeInputs+2);
      await page.getByRole('button',{name:'Approve once',exact:true}).click();
      await page.getByText('Fixture approved click completed.',{exact:true}).last().waitFor({timeout:45000});await idle();
      assert.equal(await app.evaluate(()=>globalThis.__fixtureInputs.length),beforeInputs+3,'An individually approved click must execute once');

      await delayedFrameDuringControl(true,'session');
      await page.evaluate(()=>{window.__screenFixtureStable=false;});
      await page.getByText('Scrolling, clicks, typing and keys are allowed until you stop control.',{exact:true}).waitFor();
      assert.match(await page.locator('.rs-screen-context small').textContent(),/ · Control · session$/);
      await checkSharingLayout();await narrowSharingLayout();
      const sessionGrant=await app.evaluate(()=>({id:globalThis.__sparkScreenShare.id,revision:globalThis.__sparkScreenShare.controlRevision}));
      mode='session-input';await send(`Click, type and press Enter in the fixture with my session permission in ${approvalMode} mode.`);
      await page.getByText(`Fixture session input completed in ${approvalMode} mode.`,{exact:true}).waitFor({timeout:45000});await idle();
      assert.equal(await page.getByRole('button',{name:'Approve once',exact:true}).count(),0,'Explicit session consent must avoid further input prompts');
      assert.deepEqual((await app.evaluate(()=>globalThis.__fixtureInputs)).slice(beforeInputs+3).map(input=>({action:input.action,text:input.text,key:input.key})),[
        {action:'click',text:undefined,key:undefined},{action:'type',text:'Relay fixture',key:undefined},{action:'key',text:undefined,key:'Enter'},
      ]);
      assert.deepEqual(await app.evaluate(()=>({id:globalThis.__sparkScreenShare.id,revision:globalThis.__sparkScreenShare.controlRevision})),sessionGrant,'Each input must use the same explicitly opted-in grant');
      await delayedFrameDuringControl(true,'each_action');
      mode='click';await send(`Request a fixture click after withdrawing session permission in ${approvalMode} mode.`);
      await page.getByRole('button',{name:'Approve once',exact:true}).waitFor({timeout:45000});
      assert.equal(await app.evaluate(()=>globalThis.__fixtureInputs.length),beforeInputs+6,'Removing session consent must restore individual approval');
      await page.getByRole('button',{name:portable?'Deny':'Reject and stop',exact:true}).click();await idle();
    }
    await details();
    await sessionOption.click();await page.waitForFunction(()=>{const input=document.querySelector('.rs-screen-permission input');return input?.checked && !input.disabled;});
    assert.equal(await sessionOption.isChecked(),true);
    const png=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().startsWith('http')).webContents.capturePage()).toPNG().toString('base64'));
    writeFileSync(join(output,portable?'fixer.png':'relay.png'),Buffer.from(png,'base64'));
    await page.getByRole('button',{name:'New chat',exact:true}).click();await page.locator('.rs-screen-preview').waitFor({state:'detached'});
    assert.equal(await page.evaluate(()=>window.__tracks.every(t=>t.readyState==='ended')),true);
    assert.equal(await app.evaluate(()=>Boolean(globalThis.__sparkScreenShare)),false);
    await share();await page.getByRole('button',{name:'Allow window control',exact:true}).click();await page.getByRole('button',{name:'Stop control',exact:true}).waitFor();
    assert.equal(await sessionOption.isChecked(),false,'A new chat and share must not inherit session consent');
    await sessionOption.click();await page.waitForFunction(()=>{const input=document.querySelector('.rs-screen-permission input');return input?.checked && !input.disabled;});
    await page.getByRole('button',{name:'Stop control',exact:true}).click();await details();await page.getByRole('button',{name:'Allow window control',exact:true}).waitFor();
    await page.getByRole('button',{name:'Allow window control',exact:true}).click();await page.getByRole('button',{name:'Stop control',exact:true}).waitFor();
    assert.equal(await sessionOption.isChecked(),false,'Stopping control must clear session input consent');
    await page.getByRole('button',{name:'Stop sharing',exact:true}).click();
    await chromeTabPairingFlow(portable);
    await automaticChromeFlow(portable);
    await manualChromeTaskFlow(portable);
    await app.close();app=null;console.log(`PASS ${portable?'Fixer':'Relay'}: minimized search separation, restore failure/recovery, focus/choose race, snapshot, live frame/tool, static bitmap capture preserves consent, native-minimized/muted pause and read-only resume, bitmap timeout recovery, control/frame and consent/frame races, lost upgrade/downgrade response reconciliation, repeated scroll under one grant (${approvalModes.join('/')}), post-input frames, click approval/rejection, opted-in click/type/key without prompts, consent withdrawal, new-chat/control revocation, wide/narrow horizontal controls and full-width preview`);
  }
  assert.deepEqual(errors,[]);
} catch(error) { if(page) console.error((await page.locator('body').innerText().catch(()=>'' )).slice(-9000)); throw error; } finally {if(app)await app.close();await provider.close();temp.cleanup();}
