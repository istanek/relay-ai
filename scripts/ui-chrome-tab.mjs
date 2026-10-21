import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { _electron } from 'playwright';
import { createChromeTabBridge } from '../electron/chrome-tab-bridge.js';
import { createRelayTabClient } from '../extensions/relay-tab/client.js';

// Real CDP input is confined to this process's isolated fixture WebContents.
// The extension API is an adapter, not a real user Chrome profile. Images come
// only from this app's own webContents.capturePage(); no desktop/native input.
const output = resolve('tests/.tmp/ui-chrome-tab');
mkdirSync(output, { recursive: true });
const origin = 'chrome-extension://' + 'a'.repeat(32);
const pageUrl = 'https://fixture.example/relay-form';
const html = `<!doctype html><meta charset="utf-8"><title>Relay isolated Chrome tab fixture</title>
<style>body{margin:0;background:#182330;color:#fff;font:18px system-ui}header{position:sticky;top:0;padding:16px;background:#213c50;z-index:1}label{display:inline-block;margin-right:20px}input{display:block;width:220px;padding:8px;font:20px system-ui}section{height:280px;padding:20px;border-bottom:1px solid #678}#precision{position:fixed;right:24px;top:170px;width:10px;height:24px;padding:0;z-index:2}#calculator{position:relative;margin-top:12px;border-top:1px solid #678;padding-top:12px}#cookieOverlay{position:absolute;inset:0;z-index:3;background:#263038;display:grid;place-content:center}#cookieOverlay[hidden]{display:none}button{font:inherit;padding:8px}output{display:block;padding-top:8px}</style>
<header><strong>Isolated signed-in fixture</strong><div id="legacyFields"><label>Amount<input id="amount" type="number" value="12"></label><label>Note<input id="note" value="Existing note"></label></div>
<form id="calculator"><label>Fictitious loan amount<input id="loanAmount" inputmode="numeric" maxlength="12" value="250 000"></label><label>Months<input id="months" type="number" value="60"></label><button id="submitLoan">Submit fixture</button><output id="monthly">4 167 Kč / month</output><div id="cookieOverlay" hidden>Fixture cookie notice<button id="acceptCookies" type="button">Accept fixture notice</button></div></form></header>
<div id="embedded" hidden style="position:fixed;left:40px;top:65px;z-index:4"><iframe id="loanFrame" src="IFRAME_SOURCE_URL" style="width:650px;height:290px;border:7px solid #91baff"></iframe></div>
<button id="precision" aria-label="Small right edge target" onclick="this.dataset.clicked='yes'">.</button>
${Array.from({ length: 20 }, (_, i) => `<section>Fixture section ${i + 1}</section>`).join('')}
<script>
window.fixtureEvents={wheel:0,click:0,input:0,key:0,loanInputs:0,loanChanges:0,recalculations:0,submissions:0};
for(const [type,key] of [['wheel','wheel'],['click','click'],['input','input'],['keydown','key']])addEventListener(type,()=>fixtureEvents[key]++);
const loan=document.getElementById('loanAmount'),months=document.getElementById('months'),monthly=document.getElementById('monthly');
const format=n=>String(n).replace(/\\B(?=(\\d{3})+(?!\\d))/g,' ');
let amount=250000,recalculation;
loan.addEventListener('input',()=>{fixtureEvents.loanInputs++;amount=Number(loan.value.replace(/\\D/g,''));loan.value=format(amount);monthly.textContent='Waiting for field confirmation';});
loan.addEventListener('change',()=>{fixtureEvents.loanChanges++;monthly.textContent='Calculating…';clearTimeout(recalculation);recalculation=setTimeout(()=>{fixtureEvents.recalculations++;monthly.textContent=format(Math.round(amount/Number(months.value)))+' Kč / month';},200);});
document.getElementById('calculator').addEventListener('submit',event=>{event.preventDefault();fixtureEvents.submissions++;});
document.getElementById('acceptCookies').addEventListener('click',()=>document.getElementById('cookieOverlay').hidden=true);
</script>`;
const childHtml = `<!doctype html><meta charset="utf-8"><style>body{font:18px system-ui;margin:18px;background:#224154;color:#fff}input{font:22px system-ui;width:230px;padding:8px;display:block}label{display:inline-block;margin:8px}output{display:block;margin:12px}</style><form id="form"><label>Embedded fictitious amount<input id="amount" type="tel" value="250 000"></label><label>Months<input id="months" type="tel" value="60"></label><output id="result">4 167 Kč / month</output><button>Submit fixture</button></form><script>
window.state={input:0,change:0,submit:0};const amount=document.getElementById('amount'),result=document.getElementById('result');let calculation;
const format=n=>String(n).replace(/\\B(?=(\\d{3})+(?!\\d))/g,' ');
amount.addEventListener('input',()=>{state.input++;amount.value=format(Number(amount.value.replace(/\\D/g,'')));result.textContent='Waiting for confirmation';});
amount.addEventListener('change',()=>{state.change++;result.textContent='Calculating…';clearTimeout(calculation);calculation=setTimeout(()=>result.textContent=format(Math.round(Number(amount.value.replace(/\\D/g,''))/60))+' Kč / month',200);});
document.getElementById('form').addEventListener('submit',event=>{event.preventDefault();state.submit++;});</script>`;
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://fixture').pathname;
  if (!['/fixture', '/fixture/loans', '/child'].includes(pathname)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'relay_fixture_login=fixture-session; Path=/; SameSite=Strict', 'cache-control': 'no-store' });
  res.end(pathname === '/child' ? childHtml : html.replace('IFRAME_SOURCE_URL', childFixtureUrl));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const fixtureUrl = `http://top.relay-fixture.test:${server.address().port}/fixture`;
const childFixtureUrl = `http://loan.relay-fixture.test:${server.address().port}/child`;
const main = join(output, `fixture-${Date.now()}.cjs`);
writeFileSync(main, `
const { app, BrowserWindow, session } = require('electron');
app.setPath('userData', ${JSON.stringify(join(output, `profile-${Date.now()}`))});
app.commandLine.appendSwitch('host-resolver-rules','MAP *.relay-fixture.test 127.0.0.1');
app.commandLine.appendSwitch('no-proxy-server');
app.whenReady().then(async () => {
  const isolated = session.fromPartition(${JSON.stringify('relay-chrome-fixture-' + randomUUID())});
  isolated.webRequest.onBeforeRequest((details, callback) => callback({ cancel: ![${JSON.stringify(fixtureUrl)}, ${JSON.stringify(fixtureUrl + '/loans')}, ${JSON.stringify(childFixtureUrl)}].includes(details.url.split(/[?#]/)[0]) }));
  const target = new BrowserWindow({ width:900,height:680,useContentSize:true,show:false,title:'Relay isolated Chrome fixture',webPreferences:{session:isolated,offscreen:true,backgroundThrottling:false,nodeIntegration:false,contextIsolation:true,sandbox:true} });
  const foreground = new BrowserWindow({ width:520,height:240,show:false,title:'Relay isolated bridge test',webPreferences:{backgroundThrottling:false,nodeIntegration:false,contextIsolation:true,sandbox:true} });
  const fixture = globalThis.fixture = { target, foreground, events:[], targetFocus:0, targetShows:0, foregroundBlurs:0, captureCount:0, methods:[] };
  target.on('focus',()=>fixture.targetFocus++);target.on('show',()=>fixture.targetShows++);foreground.on('blur',()=>fixture.foregroundBlurs++);
  target.webContents.debugger.on('message',(_event,method,params)=>{ if(['Page.frameNavigated','Page.navigatedWithinDocument','Page.javascriptDialogOpening','Page.fileChooserOpened'].includes(method)) fixture.events.push({method,params}); });
  target.webContents.debugger.on('detach',()=>fixture.events.push({detach:true}));
  await target.loadURL(${JSON.stringify(fixtureUrl)});
  await foreground.loadURL('data:text/html,'+encodeURIComponent('<!doctype html><title>Relay isolated bridge test</title><style>body{font:20px system-ui;background:#17232d;color:white;padding:24px}</style>Testing an isolated tab in the background. No user browser or desktop is captured.'));
  foreground.show(); foreground.focus(); fixture.ready=true;
});
app.on('window-all-closed',()=>app.quit());
`);

function listeners() {
  const all = new Set();
  return { addListener: fn => all.add(fn), removeListener: fn => all.delete(fn), emit: (...args) => { for (const fn of [...all]) fn(...args); } };
}
let app, client, bridge, eventTimer, pumping = false;
const onEvent = listeners(), onDetach = listeners(), onRemoved = listeners(), onUpdated = listeners();
const diagnostics = { actions: [], screenshots: 0, focusUnchanged: false, existingSessionPreserved: false, sameOriginNavigationContinued: false, staleNavigationInputBlocked: false, crossOriginNavigationContinued: false, protectedNavigationDisconnected: false, formReplacedTwice: false, overlayBlocked: false, noFormSubmitted: false, embeddedFormReplacedTwice: false, staleChildNavigationBlocked: false };
async function fixtureState() {
  return app.evaluate(async ({ BrowserWindow }) => {
    const f = globalThis.fixture;
    return { ...(await f.target.webContents.executeJavaScript('({y:scrollY,amount:document.querySelector("#amount").value,note:document.querySelector("#note").value,loanAmount:document.querySelector("#loanAmount").value,monthly:document.querySelector("#monthly").textContent,precision:document.querySelector("#precision").dataset.clicked,cookie:document.cookie,active:document.activeElement?.id,...fixtureEvents})')),
      focused: BrowserWindow.getFocusedWindow()?.id ?? null, foregroundId: f.foreground.id, targetVisible: f.target.isVisible(), targetFocus: f.targetFocus, targetShows: f.targetShows, foregroundBlurs: f.foregroundBlurs, captureCount: f.captureCount };
  });
}
async function capture() {
  const frame = await bridge.capture(AbortSignal.timeout(12_000));
  assert.match(frame.data, /^data:image\/jpeg;base64,/);
  assert.ok(frame.data.length > 1000, 'Own fixture image must contain rendered content');
  diagnostics.screenshots++;
  return frame;
}
async function action(value) {
  const { target } = await capture();
  assert.equal((await bridge.execute(target, value, AbortSignal.timeout(12_000))).executed, true);
  await capture();
  diagnostics.actions.push(value.action);
}
async function fieldPoint(id) {
  return app.evaluate(async (_electron, id) => {
    const f=globalThis.fixture, point=await f.target.webContents.executeJavaScript(`(() => { const rect=document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();return {x:rect.left+rect.width/2,y:rect.top+rect.height/2}; })()`);
    const zoom=f.target.webContents.getZoomFactor();
    return {x:point.x*zoom/(f.lastCapture.width-1)*1000,y:point.y*zoom/(f.lastCapture.height-1)*1000};
  }, id);
}
async function childState() {
  return app.evaluate(async (_electron, url) => {
    const frame = globalThis.fixture.target.webContents.mainFrame.frames.find(frame => frame.url.startsWith(url));
    return frame.executeJavaScript('({amount:document.getElementById("amount").value,result:document.getElementById("result").textContent,cookie:document.cookie,...state})');
  }, childFixtureUrl);
}
async function childFieldPoint() {
  return app.evaluate(async (_electron, url) => {
    const f = globalThis.fixture, frame=f.target.webContents.mainFrame.frames.find(frame=>frame.url.startsWith(url));
    const point=await frame.executeJavaScript('(() => {const rect=document.getElementById("amount").getBoundingClientRect();return {x:rect.left+rect.width/2,y:rect.top+rect.height/2};})()');
    const owner=await f.target.webContents.executeJavaScript('(() => {const frame=document.getElementById("loanFrame"),rect=frame.getBoundingClientRect();return {x:rect.left+frame.clientLeft,y:rect.top+frame.clientTop};})()');
    const zoom=f.target.webContents.getZoomFactor();
    return {x:(owner.x+point.x)*zoom/(f.lastCapture.width-1)*1000,y:(owner.y+point.y)*zoom/(f.lastCapture.height-1)*1000};
  }, childFixtureUrl);
}
async function until(predicate, message, timeout = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeout) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 40)); }
  assert.fail(message);
}
try {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ args: [main], cwd: output, env });
  await until(() => app.evaluate(() => Boolean(globalThis.fixture?.ready)), 'Fixture did not load', 15_000);
  const before = await fixtureState();
  assert.equal(before.targetVisible, false, 'CDP target must remain hidden');
  assert.equal(before.focused, before.foregroundId, 'Own foreground fixture must have focus initially');
  assert.equal(before.cookie, 'relay_fixture_login=fixture-session');
  assert.equal(before.note, 'Existing note');
  const tabInfo = async () => {
    const { url, ...size }=await app.evaluate(() => { const {width,height}=globalThis.fixture.target.getContentBounds();return {width,height,url:globalThis.fixture.target.webContents.getURL()}; });
    return { id:1, url:pageUrl + url.slice(fixtureUrl.length), title:'Relay isolated signed-in fixture', ...size };
  };
  const chromeApi = {
    tabs: {
      query: async () => [await tabInfo()],
      get: async id => { assert.equal(id, 1); return tabInfo(); }, onRemoved, onUpdated,
    },
    debugger: {
      onEvent, onDetach,
      attach: async ({ tabId }, version) => { assert.equal(tabId, 1); await app.evaluate((_electron, version) => globalThis.fixture.target.webContents.debugger.attach(version), version); },
      detach: async ({ tabId }) => { assert.equal(tabId, 1); await app.evaluate(() => { const d=globalThis.fixture.target.webContents.debugger;if(d.isAttached())d.detach(); }); },
      sendCommand: async ({ tabId }, method, params) => {
        assert.equal(tabId, 1, 'Only the synthetic tab is addressable');
        assert.ok(['Page.enable', 'Page.getFrameTree', 'Page.getLayoutMetrics', 'Page.captureScreenshot', 'Page.createIsolatedWorld', 'DOM.describeNode', 'Runtime.evaluate', 'Runtime.callFunctionOn', 'Runtime.releaseObjectGroup', 'Input.dispatchMouseEvent', 'Input.insertText', 'Input.dispatchKeyEvent'].includes(method));
        return app.evaluate(async (_electron, { method, params, pageUrl, fixtureUrl }) => {
          const f = globalThis.fixture; f.methods.push(method);
          if (method === 'Page.captureScreenshot') {
            f.captureCount++;
            const image = await f.target.webContents.capturePage();
            if (image.isEmpty()) throw new Error('Own fixture capture was empty');
            f.lastCapture=image.getSize();
            return { data: image.toJPEG(65).toString('base64') };
          }
          const result = await f.target.webContents.debugger.sendCommand(method, params);
          if (method === 'Page.getFrameTree') result.frameTree.frame.url = pageUrl + result.frameTree.frame.url.slice(fixtureUrl.length);
          return result;
        }, { method, params, pageUrl, fixtureUrl });
      },
    },
  };
  bridge = createChromeTabBridge({ commandTimeoutMs: 12_000 });
  const pair = await bridge.begin();
  let endpoint = `http://127.0.0.1:${pair.code.split('.')[0]}`;
  client = createRelayTabClient({ chromeApi, fetchImpl: (url, options) => {
    assert.equal(new URL(url).origin, endpoint, 'Only this isolated bridge endpoint is allowed');
    return fetch(url, { ...options, headers: { ...options.headers, Origin: origin } });
  } });
  eventTimer = setInterval(async () => {
    if (pumping) return; pumping = true;
    try {
      const events = await app.evaluate(() => globalThis.fixture.events.splice(0));
      for (const event of events) {
        if (event.detach) onDetach.emit({ tabId: 1 });
        else {
          if (event.params?.url?.startsWith(fixtureUrl)) event.params.url = pageUrl + event.params.url.slice(fixtureUrl.length);
          if (event.params?.frame?.url?.startsWith(fixtureUrl)) event.params.frame.url = pageUrl + event.params.frame.url.slice(fixtureUrl.length);
          onEvent.emit({ tabId: 1 }, event.method, event.params);
        }
      }
    } catch { /* The fixture can close during final cleanup. */ }
    finally { pumping = false; }
  }, 30);
  await client.connect(pair.code);
  assert.equal(client.status().state, 'connected');
  assert.equal(bridge.status().state, 'connected');
  await capture();
  const connected = await fixtureState();
  assert.equal(connected.cookie, before.cookie);
  assert.equal(connected.note, before.note);
  diagnostics.existingSessionPreserved = true;

  await action({ action: 'scroll', x: 700, y: 800, steps: -2 });
  await until(async () => (await fixtureState()).y > 0, 'First real CDP wheel did not scroll the fixture');
  const firstScroll = (await fixtureState()).y;
  await action({ action: 'scroll', x: 700, y: 800, steps: -2 });
  await until(async () => (await fixtureState()).y > firstScroll, 'Second real CDP wheel did not scroll the fixture');
  await action({ action: 'click', ...await fieldPoint('precision') });
  assert.equal((await fixtureState()).precision, 'yes', 'Image-derived coordinates must hit a small right-edge target beside a scrollbar');

  await action({ action: 'click', ...await fieldPoint('amount') });
  assert.equal((await fixtureState()).active, 'amount', 'CDP click must focus the amount field');
  await action({ action: 'key', key: 'Home' });
  await action({ action: 'key', key: 'Delete' });
  await action({ action: 'key', key: 'Delete' });
  await action({ action: 'type', text: '345' });
  assert.equal((await fixtureState()).amount, '345', 'Real CDP typing must update the amount field');
  await action({ action: 'key', key: 'Tab' });
  assert.equal((await fixtureState()).active, 'note', 'CDP Tab must focus the second field');
  await action({ action: 'key', key: 'End' });
  await action({ action: 'type', text: ' plus fixture' });
  assert.equal((await fixtureState()).note, 'Existing note plus fixture');
  await action({ action: 'click', ...await fieldPoint('amount') });
  await action({ action: 'key', key: 'End' });
  await action({ action: 'type', text: '6' });
  assert.equal((await fixtureState()).amount, '3456', 'A second click/type sequence must also work');

  await app.evaluate(async () => {
    const f=globalThis.fixture;f.target.webContents.setZoomFactor(1.25);
    await f.target.webContents.executeJavaScript('delete document.querySelector("#precision").dataset.clicked');
  });
  await capture();
  await action({ action: 'click', ...await fieldPoint('precision') });
  assert.equal((await fixtureState()).precision, 'yes', 'Image-derived coordinates must hit the right-edge target at125% zoom');
  await action({ action: 'click', ...await fieldPoint('amount') });
  await action({ action: 'key', key: 'End' });
  await action({ action: 'type', text: '7' });
  const after = await fixtureState();
  assert.equal(after.amount, '34567', 'Image-derived coordinates and typing must work at125% zoom');
  assert.equal(after.cookie, before.cookie, 'Existing fixture session must be preserved');
  assert.equal(after.targetVisible, false);
  assert.equal(after.targetFocus, before.targetFocus);
  assert.equal(after.targetShows, before.targetShows);
  assert.equal(after.foregroundBlurs, before.foregroundBlurs, 'CDP operations must not move focus away from the own foreground window');
  assert.equal(after.focused, before.foregroundId);
  diagnostics.focusUnchanged = true;

  // Exercise complete field replacement, not a known-length Home/Delete trick.
  // The page formats input and recalculates only after a trusted change/blur.
  await app.evaluate(() => globalThis.fixture.target.webContents.executeJavaScript('document.getElementById("cookieOverlay").hidden=false'));
  const covered = await capture(), loanPoint = await fieldPoint('loanAmount'), beforeCovered = await fixtureState();
  await assert.rejects(bridge.execute(covered.target, { action: 'fill', ...loanPoint, text: '600000' }), { code: 'chrome_field_not_editable' });
  const afterCovered = await fixtureState();
  assert.equal(afterCovered.loanAmount, '250 000'); assert.equal(afterCovered.click, beforeCovered.click);
  assert.equal(bridge.active(), true, 'Blocked fields must not lose the selected tab');
  diagnostics.overlayBlocked = true;
  await action({ action: 'click', ...await fieldPoint('acceptCookies') });
  await action({ action: 'fill', ...await fieldPoint('loanAmount'), text: '600000' });
  assert.equal((await fixtureState()).loanAmount, '600 000', 'Fill must replace the original formatted amount once');
  await action({ action: 'key', key: 'Tab' });
  await until(async () => (await fixtureState()).monthly === '10 000 Kč / month', 'Blur/change must complete the first delayed recalculation');
  await capture();
  await action({ action: 'fill', ...await fieldPoint('loanAmount'), text: '450000' });
  await action({ action: 'key', key: 'Tab' });
  await until(async () => (await fixtureState()).monthly === '7 500 Kč / month', 'Second fill must trigger a fresh recalculation');
  await capture();
  const formResult = await fixtureState();
  assert.equal(formResult.loanAmount, '450 000'); assert.equal(formResult.loanInputs, 2);
  assert.equal(formResult.loanChanges, 2); assert.equal(formResult.recalculations, 2);
  assert.equal(formResult.note, after.note, 'Unrelated fields must stay untouched');
  assert.equal(formResult.submissions, 0); assert.equal(formResult.cookie, before.cookie);
  assert.equal(formResult.targetFocus, before.targetFocus); assert.equal(formResult.foregroundBlurs, before.foregroundBlurs);
  assert.equal(formResult.targetVisible, false); assert.equal(formResult.focused, before.foregroundId);
  diagnostics.formReplacedTwice = true; diagnostics.noFormSubmitted = true;
  await action({ action: 'fill', ...await fieldPoint('amount'), text: '600000' });
  assert.equal((await fixtureState()).amount, '600000', 'The fixed selectAll editing command must also replace a numeric input');
  await action({ action: 'fill', ...await fieldPoint('amount'), text: '450000' });
  assert.equal((await fixtureState()).amount, '450000', 'A numeric field must be replaceable again without appending digits');
  for (const restriction of ['readOnly', 'disabled', 'password']) {
    await app.evaluate((_electron, restriction) => globalThis.fixture.target.webContents.executeJavaScript(
      `(() => {const field=document.getElementById('loanAmount');${restriction === 'password' ? "field.type='password'" : `field.${restriction}=true`};})()`), restriction);
    const restrictedFrame = await capture(), point = await fieldPoint('loanAmount'), beforeBlocked = await fixtureState();
    await assert.rejects(bridge.execute(restrictedFrame.target, { action: 'fill', ...point, text: '999999' }), { code: 'chrome_field_not_editable' });
    const afterBlocked = await fixtureState();
    assert.equal(afterBlocked.loanInputs, beforeBlocked.loanInputs); assert.equal(afterBlocked.click, beforeBlocked.click);
    await app.evaluate(() => globalThis.fixture.target.webContents.executeJavaScript("(() => {const field=document.getElementById('loanAmount');field.type='text';field.readOnly=false;field.disabled=false;})()"));
  }
  // The bank-style calculator lives on a different same-site origin. The
  // production extension must follow its visible iframe, not open another tab.
  await app.evaluate(() => { const f=globalThis.fixture; f.target.webContents.setZoomFactor(1.25);
    return f.target.webContents.executeJavaScript("document.getElementById('embedded').hidden=false"); });
  await capture();
  assert.equal((await childState()).amount, '250 000');
  await action({ action: 'fill', ...await childFieldPoint(), text: '600000' });
  await action({ action: 'key', key: 'Tab' });
  await until(async () => (await childState()).result === '10 000 Kč / month', 'Embedded calculator did not recalculate600000');
  await action({ action: 'fill', ...await childFieldPoint(), text: '450000' });
  await action({ action: 'key', key: 'Tab' });
  await until(async () => (await childState()).result === '7 500 Kč / month', 'Embedded calculator did not recalculate450000');
  const embedded = await childState(); assert.equal(embedded.amount, '450 000');
  assert.equal(embedded.input, 2); assert.equal(embedded.change, 2); assert.equal(embedded.submit, 0);
  assert.equal(embedded.cookie, before.cookie); diagnostics.embeddedFormReplacedTwice = true;
  const childBeforeNavigation = await capture(), childPoint = await childFieldPoint();
  await app.evaluate((_electron, url) => globalThis.fixture.target.webContents.executeJavaScript(`new Promise(resolve=>{const frame=document.getElementById('loanFrame');frame.addEventListener('load',()=>resolve(),{once:true});frame.src=${JSON.stringify(url+'?refresh=1')};})`), childFixtureUrl);
  await assert.rejects(bridge.execute(childBeforeNavigation.target, { action: 'fill', ...childPoint, text: '999999' }), { code: 'chrome_target_changed' });
  assert.equal((await childState()).amount, '250 000'); diagnostics.staleChildNavigationBlocked = true;
  await action({ action: 'fill', ...await childFieldPoint(), text: '450000' });
  assert.equal((await childState()).amount, '450 000', 'A fresh child observation can continue after its navigation');
  const ownImage = await app.evaluate(async () => (await globalThis.fixture.target.webContents.capturePage()).toPNG().toString('base64'));
  writeFileSync(join(output, 'fixture-result.png'), Buffer.from(ownImage, 'base64'));

  // Both same-document and full same-origin navigation retain this exact tab.
  // Old image bindings can never send coordinates to the replacement document.
  const sourceId = bridge.target().id, beforeNavigation = await capture();
  await app.evaluate(() => globalThis.fixture.target.webContents.executeJavaScript('location.hash="fixture-navigation"'));
  await capture();
  await app.evaluate(async (_electron, url) => globalThis.fixture.target.loadURL(url), fixtureUrl + '/loans');
  await assert.rejects(bridge.execute(beforeNavigation.target, { action: 'click', x:500, y:500 }), { code:'chrome_target_changed' });
  diagnostics.staleNavigationInputBlocked = true;
  assert.equal(bridge.target().id, sourceId);
  await action({ action:'click', ...await fieldPoint('amount') });
  await action({ action:'key', key:'End' });
  await action({ action:'type', text:'3' });
  const navigated = await fixtureState();
  assert.equal(navigated.amount, '123');
  assert.equal(navigated.cookie, before.cookie);
  assert.equal(navigated.targetFocus, before.targetFocus);
  diagnostics.sameOriginNavigationContinued = true;
  // Page key handlers can cancel a trusted selectAll command. The extension
  // must detect that and stop before insertion, never append a second amount.
  for (const type of ['text', 'number']) {
    await app.evaluate((_electron, type) => globalThis.fixture.target.webContents.executeJavaScript(`(() => {const field=document.getElementById('amount');field.type=${JSON.stringify(type)};field.value='250000';field.addEventListener('keydown',event=>{if(event.key==='a')event.preventDefault()});})()`), type);
    const blockedSelection = await capture(), blockedPoint = await fieldPoint('amount');
    await assert.rejects(bridge.execute(blockedSelection.target, { action: 'fill', ...blockedPoint, text: '600000' }));
    assert.equal((await fixtureState()).amount, '250000', `A canceled selectAll must not append the new ${type} amount`);
    await until(() => client.status().state === 'idle' && bridge.status().state === 'idle', 'Uncertain partial input must end control without retrying');
    // This adapter batches Electron debugger events every30ms. Drain the old
    // detach before simulating a fresh user connect, as an event has no token.
    await until(async () => !pumping && await app.evaluate(() => !globalThis.fixture.target.webContents.debugger.isAttached() && globalThis.fixture.events.length === 0), 'The isolated debugger detach did not settle');
    const reconnect = await bridge.begin(); endpoint = `http://127.0.0.1:${reconnect.code.split('.')[0]}`;
    await client.connect(reconnect.code);
  }
  // Ordinary same-tab navigation retains sharing. The real MV3 lifecycle
  // fixture separately navigates between two local test origins. Here event
  // handling must also retain this own surface without contacting outside sites.
  onEvent.emit({ tabId:1 }, 'Page.frameNavigated', { frame:{id:'foreign',loaderId:'foreign',url:'https://outside.example/'} });
  assert.equal(client.status().state, 'connected'); await capture();
  diagnostics.crossOriginNavigationContinued = true;
  onEvent.emit({ tabId:1 }, 'Page.frameNavigated', { frame:{id:'protected',loaderId:'protected',url:'chrome://settings/'} });
  await until(() => client.status().state === 'idle' && bridge.status().state === 'idle', 'A protected page must end sharing');
  diagnostics.protectedNavigationDisconnected = true;
  writeFileSync(join(output, 'result.json'), JSON.stringify(diagnostics, null, 2));
  console.log(JSON.stringify(diagnostics));
} catch (error) {
  // Only method names and synthetic fixture state; never a user browser/page.
  console.error(JSON.stringify({ actions: diagnostics.actions, lastMethods: app ? await app.evaluate(() => globalThis.fixture?.methods.slice(-12)).catch(() => []) : [] }));
  throw error;
} finally {
  clearInterval(eventTimer);
  await client?.dispose().catch(() => {}); bridge?.dispose();
  if (app) await app.close();
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
