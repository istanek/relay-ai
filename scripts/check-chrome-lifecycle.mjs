// Actual MV3 lifecycle, popup and chrome.debugger integration in a new Chrome
// profile. Only the screenshot operation is replaced with synthetic bytes; no
// Chrome/desktop screenshot or input is allowed. No worker debugger stays open.
// Run: node scripts/check-chrome-lifecycle.mjs [--quick | --soak-ms=300000]
// An optional path ending in chrome.exe selects another installed Chrome.
// All test page origins resolve to the owned loopback fixture. Evidence contains
// fixed event categories and source hashes; profiles/credentials are not logged.
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile, copyFile, rm, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createChromeTabBridge } from '../electron/chrome-tab-bridge.js';
import { createChromeTabTrustStore } from '../electron/chrome-tab-trust.js';

const executablePath = path.resolve(process.argv.find(value => /chrome\.exe$/i.test(value)) || 'C:/Program Files/Google/Chrome/Application/chrome.exe');
const durationOption = process.argv.find(value => value.startsWith('--soak-ms='));
const idleMs = durationOption ? Number(durationOption.split('=')[1]) : process.argv.includes('--quick') ? 6_000 : 300_000;
const restartCycles = Number(process.argv.find(value => value.startsWith('--restart-cycles='))?.split('=')[1] || 1);
assert.ok(Number.isSafeInteger(idleMs) && idleMs >= 1000 && idleMs <= 900_000, 'Choose a bounded soak duration');
assert.ok(Number.isSafeInteger(restartCycles) && restartCycles >= 1 && restartCycles <= 12);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
await mkdir('tests/.tmp', { recursive: true });
const root = await mkdtemp(path.resolve('tests/.tmp/chrome-lifecycle-'));
const extensionPath = path.join(root, 'extension'), profile = path.join(root, 'profile');
await mkdir(extensionPath); await mkdir(profile);
const events = [], results = [], stops = [];
let captureMode = {};
const fixture = http.createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/capture-mode') {
    const mode = captureMode; if (!mode.persistent) captureMode = {};
    response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(mode)); return;
  }
  if (request.method === 'POST' && request.url === '/diagnostic') {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    // Generated instrumentation sends only fixed event names, numeric statuses
    // and a random worker identity, never tokens, request bodies or page data.
    events.push({ elapsed: Date.now() - start, ...value });
    if(value.event==='debugger_attach_failed') console.log(JSON.stringify({phase:'attach-diagnostic',...value}));
    response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{}'); return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  response.end('<!doctype html><title>Relay MV3 owned fixture</title><body><h1>Owned lifecycle fixture</h1><p>No personal data or input.</p><div style="height:2000px"></div></body>');
});
const start = Date.now();
await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
const fixturePort = fixture.address().port, diagnostic = `http://127.0.0.1:${fixturePort}/diagnostic`;
for (const file of ['manifest.json', 'client.js', 'watcher.js', 'popup.html', 'popup.js', 'popup.css']) {
  await copyFile(path.join('extensions/relay-tab', file), path.join(extensionPath, file));
}
const background = await readFile('extensions/relay-tab/background.js', 'utf8');
const sources = Object.fromEntries(await Promise.all(['extensions/relay-tab/client.js','extensions/relay-tab/watcher.js','electron/chrome-tab-bridge.js'].map(async file =>
  [file,createHash('sha256').update(await readFile(file)).digest('hex')])));
assert.ok(background.includes('chromeApi: chrome'), 'fixture must retain the production background handler');
await writeFile(path.join(extensionPath, 'background.js'), `
const fixtureWorker = crypto.randomUUID();
const fixtureReport = value => { void fetch(${JSON.stringify(diagnostic)}, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({worker:fixtureWorker,...value})}).catch(()=>{}); };
fixtureReport({event:'worker_started'});
const fixtureChrome = new Proxy(chrome, {get(target, key) {
  if (key === 'tabs') return new Proxy(chrome.tabs, {get(tabsApi, method) {
    if (!['query','get'].includes(method)) return tabsApi[method];
    return async (...args) => {
      fixtureReport({event:'tab_access',method});
      const result=await tabsApi[method](...args);
      if(method==='query')fixtureReport({event:'tab_query_result',count:result.length,tabs:result.map(tab=>({idPresent:Number.isInteger(tab.id),page:/^https?:\\/\\//.test(tab.url||'')?'http':/^about:/.test(tab.url||'')?'about':tab.url?'other':'missing',pending:Boolean(tab.pendingUrl),status:tab.status,active:tab.active}))});
      return result;
    };
  }});
  if (key !== 'debugger') return target[key];
  return new Proxy(chrome.debugger, {get(debuggerApi, method) {
    if (method === 'attach') return async (...args) => {
      fixtureReport({event:'debugger_attach_requested'});
      try { const result=await chrome.debugger.attach(...args); fixtureReport({event:'debugger_attached'}); return result; }
      catch(cause) {
        let ownSessionReadable=false;
        try { const tree=await chrome.debugger.sendCommand(args[0],'Page.getFrameTree'); ownSessionReadable=Boolean(tree?.frameTree?.frame?.id); } catch {}
        fixtureReport({event:'debugger_attach_failed',reason:/already attached|another debugger/i.test(cause?.message||'')?'already_attached':'other',ownSessionReadable}); throw cause;
      }
    };
    if (method !== 'sendCommand') return debuggerApi[method];
    return async (target, command, parameters) => {
      if (command === 'Page.captureScreenshot') {
        fixtureReport({event:'synthetic_capture'});
        const mode=await (await fetch(${JSON.stringify(`http://127.0.0.1:${fixturePort}/capture-mode`)})).json();
        if (mode.delayMs) await new Promise(resolve=>setTimeout(resolve,mode.delayMs));
        if (mode.fail) throw Object.assign(new Error('Synthetic read unavailable'),{code:'operation_timeout'});
        return {data:'/9j/2Q=='};
      }
      if (command.startsWith('Input.')) throw new Error('Input prohibited in lifecycle fixture');
      return chrome.debugger.sendCommand(target, command, parameters);
    };
  }});
}});
const fixtureFetch = async (url, options) => {
  const route = new URL(url).pathname;
  try { const response=await fetch(url, options); fixtureReport({event:'http', route, status:response.status}); return response; }
  catch (cause) { fixtureReport({event:'http_failed',route,reason:cause?.name==='AbortError'?'aborted':'network'}); throw cause; }
};
chrome.debugger.onDetach.addListener((_source,reason)=>fixtureReport({event:'debugger_detached',reason}));
${background.replace('chromeApi: chrome', 'chromeApi: fixtureChrome, fetchImpl: fixtureFetch')}`);

const trustStore = createChromeTabTrustStore({ filePath: path.join(root, 'trust', 'chrome.json') });
const bridge = createChromeTabBridge({ trustStore, onStop: value => { stops.push({ elapsed: Date.now() - start, ...value }); } });
let browser, socket, cdp, browserVersion, extensionId;
async function waitFor(probe, ms = 10_000, label = 'fixture condition') {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { const result = await probe(); if (result) return result; await delay(100); }
  throw new Error(`Timed out waiting for ${label}`);
}
function protocol(ws) {
  let sequence = 0; const pending = new Map();
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    const request = pending.get(message.id); if (!request) return;
    pending.delete(message.id); clearTimeout(request.timer);
    if (message.error) request.reject(new Error(`${request.method}: ${message.error.message}`)); else request.resolve(message.result);
  });
  ws.addEventListener('close', () => { for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('Fixture CDP closed')); } pending.clear(); });
  return (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Fixture CDP timeout: ${method}`)); }, 25_000);
    pending.set(id, { method, resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}
async function launch() {
  await unlink(path.join(profile, 'DevToolsActivePort')).catch(() => {});
  // Its own run folder as the working folder: Chrome leaves per-user data there when it cannot reach %APPDATA%.
  browser = spawn(executablePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check', '--no-proxy-server',
    '--disable-background-networking', '--disable-component-update', '--disable-default-apps',
    '--host-resolver-rules=MAP relay-mv3-fixture.test 127.0.0.1, MAP other-relay-mv3-fixture.test 127.0.0.1',
    'about:blank'], { windowsHide: true, stdio: 'ignore', cwd: root });
  const portInfo = await waitFor(async () => { try { return await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8'); } catch { return false; } }, 20_000, 'isolated Chrome startup');
  const [port, endpoint] = portInfo.trim().split(/\r?\n/);
  socket = new WebSocket(`ws://127.0.0.1:${port}${endpoint}`);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  cdp = protocol(socket); browserVersion = (await cdp('Browser.getVersion')).product;
  const installed = (await cdp('Extensions.getExtensions')).extensions;
  const manifest = JSON.parse(await readFile(path.join(extensionPath, 'manifest.json'), 'utf8'));
  extensionId = installed?.find(value => value.name === manifest.name)?.id
    ?? (await cdp('Extensions.loadUnpacked', { path: extensionPath })).id;
}
async function attached(targetId, action) {
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  try { return await action((method, params) => cdp(method, params, sessionId)); }
  finally { await cdp('Target.detachFromTarget', { sessionId }).catch(() => {}); }
}
async function evaluate(targetId, expression) {
  return attached(targetId, async send => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error('Owned fixture evaluation failed');
    return result.result?.value;
  });
}
async function tab(url) {
  const { targetId } = await cdp('Target.createTarget', { url });
  // A new target may still be the completed about:blank document. Waiting for
  // readyState alone races Chrome startup and can authorize the wrong page.
  await waitFor(() => evaluate(targetId, `document.readyState === "complete" && location.href === ${JSON.stringify(url)}`), 10_000, 'owned page load at requested URL');
  await cdp('Target.activateTarget', { targetId });
  await waitFor(() => evaluate(targetId, 'document.visibilityState === "visible"'), 10_000, 'owned active tab');
  const expectedLocation = await evaluate(targetId, `location.href === ${JSON.stringify(url)}`);
  assert.equal(expectedLocation, true, 'Only the loaded requested page may become the next explicit user task target');
  record('fixture-page-ready', { expectedLocation });
  return targetId;
}
async function navigate(targetId, url) {
  await attached(targetId, send => send('Page.navigate', { url }));
  await waitFor(() => evaluate(targetId, `document.readyState === 'complete' && location.href === ${JSON.stringify(url)}`), 10_000, 'owned navigation');
}
async function capture(label) {
  assert.equal(bridge.active(), true, `${label}: sharing must remain connected`);
  const image = await bridge.capture(); assert.equal(image.data, 'data:image/jpeg;base64,/9j/2Q==');
  assert.match(image.target.sourceId, /^chrome:/);
  return image.target;
}
function record(name, values = {}) {
  const value = { phase: name, elapsedMs: Date.now() - start, ...values }; results.push(value); console.log(JSON.stringify(value));
}
async function closeBrowser() {
  if (!browser) return;
  await cdp?.('Browser.close').catch(() => {}); socket?.close();
  const owned = browser; browser = undefined;
  if (owned.exitCode === null) await Promise.race([new Promise(resolve => owned.once('exit', resolve)), delay(5000)]);
  if (owned.exitCode === null) owned.kill();
}
try {
  await launch();
  await tab('chrome://extensions/');
  const invitation = await bridge.begin({ browserOnly: true });
  // Browser CDP distinguishes the tab target used by extension actions from
  // its page target used for DOM inspection. Tabs are excluded by default.
  const tabTarget = (await cdp('Target.getTargets', { filter: [{ type: 'tab' }] })).targetInfos
    .find(value => value.url === 'chrome://extensions/');
  assert.ok(tabTarget, 'owned browser tab target exists');
  await cdp('Extensions.triggerAction', { id: extensionId, targetId: tabTarget.targetId });
  const popup = await waitFor(async () => (await cdp('Target.getTargets')).targetInfos.find(value => value.url === `chrome-extension://${extensionId}/popup.html`), 10_000, 'actual extension popup');
  await waitFor(() => evaluate(popup.targetId, 'Boolean(document.querySelector("#status")?.textContent) && document.querySelector("#pair")?.disabled === false'), 10_000, 'popup ready');
  assert.equal(await evaluate(popup.targetId, 'Boolean(document.querySelector("#connect, #disconnect"))'), false);
  await evaluate(popup.targetId, `document.querySelector('#code').value=${JSON.stringify(invitation.code)}; document.querySelector('#pair').click(); true`);
  await waitFor(() => bridge.status().state === 'paired', 25_000, 'browser-only pairing');
  assert.equal(bridge.hasRemembered(), true);
  assert.equal(bridge.active(), false); assert.equal(bridge.target(), null);
  assert.equal(events.filter(event => ['tab_access', 'debugger_attach_requested', 'synthetic_capture'].includes(event.event)).length, 0,
    'Pairing from chrome://extensions must not inspect or attach a tab');
  await cdp('Target.closeTarget', { targetId: popup.targetId });
  await delay(1000);
  assert.equal(bridge.active(), false);
  assert.equal(events.filter(event => ['tab_access', 'debugger_attach_requested', 'synthetic_capture'].includes(event.event)).length, 0);
  record('browser-paired-without-page-access', { remembered: true, actualPopupClosed: true, setupPage: 'chrome://extensions' });

  bridge.reset();
  const page = await tab(`http://relay-mv3-fixture.test:${fixturePort}/initial`);
  await bridge.begin({ automatic: true });
  await waitFor(() => bridge.active(), 40_000, 'first page task after browser pairing');
  await capture('first task after popup closed');
  assert.equal(await bridge.currentTab(), true, 'The first selected tab is still active');
  record('first-task-connected', { pairingCodeEntered: false });

  const originalSourceId = bridge.target().id;
  const second = await tab(`http://relay-mv3-fixture.test:${fixturePort}/second`);
  assert.equal(await bridge.currentTab(), false, 'Current-tab check must report a different active tab without retargeting');
  assert.equal(bridge.target().id, originalSourceId, 'Checking another active tab must not replace the selected source');
  const visibility = await evaluate(page, 'document.visibilityState');
  assert.equal(visibility, 'hidden', 'original shared tab must actually be hidden');
  await capture('background tab');
  record('background-tab', { visibility });
  const idleStart = Date.now(); let captureCount = 0;
  while (Date.now() - idleStart < idleMs) {
    await delay(3000); await capture('background idle'); captureCount++;
    if(captureCount % 10 === 0) record('background-idle-progress',{durationMs:Date.now()-idleStart,captureCount});
  }
  record('background-idle', { durationMs: Date.now() - idleStart, captureCount });
  const quietStart=Date.now();
  await delay(process.argv.includes('--quick') ? 1000 : 46_000);
  await capture('idle without image requests');
  record('idle-without-image-requests',{durationMs:Date.now()-quietStart});
  const selectedSource = bridge.target().id;
  captureMode = { fail: true, persistent: true };
  await assert.rejects(bridge.capture(), { code: 'chrome_read_unavailable' });
  captureMode = {};
  assert.equal(bridge.target()?.id, selectedSource); await capture('transient read recovery');
  record('transient-read-recovered', { pairingCodeEntered: false });
  captureMode = { delayMs: 1000 };
  const cancel = new AbortController(), cancelling = bridge.capture(cancel.signal);
  setTimeout(() => cancel.abort(), 100);
  await assert.rejects(cancelling, { code: 'chrome_read_unavailable' });
  assert.equal(bridge.target()?.id, selectedSource); await capture('cancelled read recovery');
  record('cancelled-read-recovered', { pairingCodeEntered: false });
  await navigate(page, `http://relay-mv3-fixture.test:${fixturePort}/next`);
  await capture('same-origin navigation'); record('same-origin-navigation');

  await navigate(page, `http://other-relay-mv3-fixture.test:${fixturePort}/different-origin`);
  await capture('public cross-origin navigation'); record('public-cross-origin-navigation');
  bridge.reset();
  await cdp('Target.activateTarget', { targetId: second });
  const automatic = await bridge.begin({ automatic: true }); assert.equal(automatic.remembered, true);
  await waitFor(() => bridge.active(), 40_000, 'automatic different-tab request');
  assert.equal(await bridge.currentTab(), true);
  await capture('automatic different tab'); record('automatic-different-tab', { pairingCodeEntered: false });

  bridge.reset();
  const worker = (await cdp('Target.getTargets')).targetInfos.find(value => value.type === 'service_worker' && value.url === `chrome-extension://${extensionId}/background.js`);
  assert.ok(worker, 'real MV3 worker exists');
  await cdp('Target.closeTarget', { targetId: worker.targetId });
  await bridge.begin({ automatic: true });
  await waitFor(() => bridge.active(), 45_000, 'worker restart through alarm');
  await capture('restarted worker'); record('worker-restarted', { pairingCodeEntered: false });

  for (let cycle=0; cycle<restartCycles; cycle++) {
    bridge.reset(); await closeBrowser(); await launch();
    await tab(`http://relay-mv3-fixture.test:${fixturePort}/after-browser-restart-${cycle}`);
    const restarted = await bridge.begin({ automatic: true }); assert.equal(restarted.remembered, true);
    await waitFor(() => bridge.active(), 45_000, 'automatic connection after browser restart');
    await capture('restarted browser'); record('browser-restarted', { pairingCodeEntered: false, cycle:cycle+1 });
  }
  record('passed', { chromeVersion: browserVersion, workerInstances: new Set(events.map(event => event.worker)).size,
    actualChromeCapture: false, desktopCapture: false, input: false });
} catch (cause) {
  record('failed', { message: cause.message }); process.exitCode = 1;
} finally {
  await writeFile(path.join(root, 'result.json'), JSON.stringify({ chromeVersion: browserVersion, sources, results, stops, events }, null, 2));
  console.log(`Lifecycle evidence: ${path.relative(process.cwd(), path.join(root, 'result.json'))}`);
  await bridge.dispose(); await closeBrowser(); fixture.closeAllConnections(); await new Promise(resolve => fixture.close(resolve));
  // The profile is tens of MB per run and 31 of them had piled up in tests/.tmp (audit 2026-10-21, item 23);
  // result.json beside it is the evidence and stays.
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
}
