// Owned Chrome profile + real MV3 service worker, popup and debugger protocol.
// Only Page.captureScreenshot is synthetic. No user profile, desktop capture
// or Input.* command is permitted, including when the fixture fails.
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, copyFile, unlink } from 'node:fs/promises';
import path from 'node:path';

export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function waitFor(probe, ms = 10_000, label = 'fixture condition') {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) { const value = await probe(); if (value) return value; await delay(100); }
  throw new Error(`Timed out waiting for ${label}`);
}

function protocol(socket) {
  let sequence = 0; const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data), request = pending.get(message.id); if (!request) return;
    pending.delete(message.id); clearTimeout(request.timer);
    if (message.error) request.reject(new Error(`${request.method}: ${message.error.message}`)); else request.resolve(message.result);
  });
  socket.addEventListener('close', () => {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('Fixture CDP closed')); }
    pending.clear();
  });
  return (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Fixture CDP timeout: ${method}`)); }, 25_000);
    pending.set(id, { method, resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
}

export async function createChromeFixture({
  root, source = process.cwd(), image = '/9j/2Q==',
  executablePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe',
}) {
  const start = Date.now(), events = [];
  const extensionPath = path.join(root, 'extension'), profile = path.join(root, 'profile');
  await mkdir(extensionPath, { recursive: true }); await mkdir(profile, { recursive: true });
  let captureMode = {}, browser, socket, cdp, browserVersion, extensionId;
  const server = http.createServer(async (request, response) => {
    if (request.method === 'GET' && request.url === '/capture-mode') {
      const mode = captureMode; if (!mode.persistent) captureMode = {};
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(mode)); return;
    }
    if (request.method === 'POST' && request.url === '/diagnostic') {
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      // Instrumentation emits fixed categories, numeric HTTP status and a
      // random worker identity, never tokens, bodies or observed page data.
      events.push({ elapsed: Date.now() - start, ...JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{}'); return;
    }
    response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    response.end('<!doctype html><title>Relay MV3 owned fixture</title><body><h1>Owned lifecycle fixture</h1><p>No personal data or input.</p><div style="height:2000px"></div></body>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port, diagnostic = `http://127.0.0.1:${port}/diagnostic`;
  const extensionSource = path.join(source, 'extensions/relay-tab');
  for (const file of ['manifest.json', 'client.js', 'watcher.js', 'popup.html', 'popup.js', 'popup.css']) {
    await copyFile(path.join(extensionSource, file), path.join(extensionPath, file));
  }
  const manifest = JSON.parse(await readFile(path.join(extensionSource, 'manifest.json'), 'utf8'));
  const background = await readFile(path.join(extensionSource, 'background.js'), 'utf8');
  const sourceFiles = ['extensions/relay-tab/client.js', 'extensions/relay-tab/watcher.js', 'extensions/relay-tab/background.js',
    'extensions/relay-tab/popup.js', 'extensions/relay-tab/popup.html', 'electron/chrome-tab-bridge.js'];
  const sources = Object.fromEntries(await Promise.all(sourceFiles.map(async file =>
    [file, createHash('sha256').update(await readFile(path.join(source, file))).digest('hex')])));
  assert.ok(background.includes('chromeApi: chrome'), 'fixture must retain the production background handler');
  await writeFile(path.join(extensionPath, 'background.js'), `
const fixtureWorker = crypto.randomUUID();
const fixtureReport = value => { void fetch(${JSON.stringify(diagnostic)}, {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({worker:fixtureWorker,...value})}).catch(()=>{}); };
fixtureReport({event:'worker_started'});
const fixtureChrome = new Proxy(chrome, {get(target,key) {
  if (key === 'tabs') return new Proxy(chrome.tabs, {get(tabsApi,method) {
    if (!['query','get'].includes(method)) return tabsApi[method];
    return async (...args) => { fixtureReport({event:'tab_access',method}); return tabsApi[method](...args); };
  }});
  if (key !== 'debugger') return target[key];
  return new Proxy(chrome.debugger, {get(debuggerApi,method) {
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
    return async (target,command,parameters) => {
      if (command === 'Page.captureScreenshot') {
        fixtureReport({event:'synthetic_capture'});
        const mode=await (await fetch(${JSON.stringify(`http://127.0.0.1:${port}/capture-mode`)})).json();
        if (mode.delayMs) await new Promise(resolve=>setTimeout(resolve,mode.delayMs));
        if (mode.fail) throw Object.assign(new Error('Synthetic read unavailable'),{code:'operation_timeout'});
        return {data:${JSON.stringify(image)}};
      }
      if (command.startsWith('Input.')) { fixtureReport({event:'prohibited_input'}); throw new Error('Input prohibited in lifecycle fixture'); }
      return chrome.debugger.sendCommand(target,command,parameters);
    };
  }});
}});
const fixtureFetch = async (url,options) => {
  const route=new URL(url).pathname;
  try { const response=await fetch(url,options); fixtureReport({event:'http',route,status:response.status}); return response; }
  catch(cause) { fixtureReport({event:'http_failed',route,reason:cause?.name==='AbortError'?'aborted':'network'}); throw cause; }
};
chrome.debugger.onDetach.addListener((_source,reason)=>fixtureReport({event:'debugger_detached',reason}));
${background.replace('chromeApi: chrome', 'chromeApi: fixtureChrome, fetchImpl: fixtureFetch')}`);

  async function launch() {
    await unlink(path.join(profile, 'DevToolsActivePort')).catch(() => {});
    browser = spawn(executablePath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
      '--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check', '--no-proxy-server',
      '--disable-background-networking', '--disable-component-update', '--disable-default-apps',
      '--host-resolver-rules=MAP relay-mv3-fixture.test 127.0.0.1, MAP other-relay-mv3-fixture.test 127.0.0.1',
      'about:blank'], { windowsHide: true, stdio: 'ignore' });
    const portInfo = await waitFor(async () => { try { return await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8'); } catch { return false; } }, 20_000, 'isolated Chrome startup');
    const [debugPort, endpoint] = portInfo.trim().split(/\r?\n/);
    socket = new WebSocket(`ws://127.0.0.1:${debugPort}${endpoint}`);
    await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
    cdp = protocol(socket); browserVersion = (await cdp('Browser.getVersion')).product;
    const installed = (await cdp('Extensions.getExtensions')).extensions;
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
    await waitFor(() => evaluate(targetId, `document.readyState === "complete" && location.href === ${JSON.stringify(url)}`), 10_000, 'owned page load at requested URL');
    await cdp('Target.activateTarget', { targetId });
    await waitFor(() => evaluate(targetId, 'document.visibilityState === "visible"'), 10_000, 'owned active tab');
    return targetId;
  }
  async function navigate(targetId, url) {
    await attached(targetId, send => send('Page.navigate', { url }));
    await waitFor(() => evaluate(targetId, `document.readyState === 'complete' && location.href === ${JSON.stringify(url)}`), 10_000, 'owned navigation');
  }
  async function openPopup(pageId) {
    await cdp('Target.activateTarget', { targetId: pageId });
    const url = await evaluate(pageId, 'location.href');
    const tabTarget = (await cdp('Target.getTargets', { filter: [{ type: 'tab' }] })).targetInfos.find(value => value.url === url);
    assert.ok(tabTarget, 'owned browser tab target exists');
    await cdp('Extensions.triggerAction', { id: extensionId, targetId: tabTarget.targetId });
    return (await waitFor(async () => (await cdp('Target.getTargets')).targetInfos.find(value =>
      value.url === `chrome-extension://${extensionId}/popup.html`), 10_000, 'actual extension popup')).targetId;
  }
  async function pairFromPopup(popup, code) {
    await waitFor(() => evaluate(popup, 'Boolean(document.querySelector("#status")?.textContent) && document.querySelector("#pair")?.disabled === false'), 10_000, 'browser pairing popup ready');
    assert.equal(await evaluate(popup, 'Boolean(document.querySelector("#connect, #disconnect"))'), false, 'Popup must not ask to connect a tab');
    const before = events.length;
    await evaluate(popup, `document.querySelector('#code').value=${JSON.stringify(code)}; document.querySelector('#pair').click(); true`);
    await waitFor(() => events.slice(before).some(event => event.event === 'http' && event.route === '/pair-browser' && event.status === 200), 15_000, 'browser pairing receipt');
  }
  async function closeBrowser() {
    if (!browser) return;
    await cdp?.('Browser.close').catch(() => {}); socket?.close();
    const owned = browser; browser = undefined;
    if (owned.exitCode === null) await Promise.race([new Promise(resolve => owned.once('exit', resolve)), delay(5000)]);
    if (owned.exitCode === null) owned.kill();
  }
  return {
    root, sources, events, launch, closeBrowser, evaluate, tab, navigate, openPopup, pairFromPopup,
    url: (route, other = false) => `http://${other ? 'other-' : ''}relay-mv3-fixture.test:${port}/${route}`,
    activate: targetId => cdp('Target.activateTarget', { targetId }),
    closeTarget: targetId => cdp('Target.closeTarget', { targetId }),
    setCaptureMode: value => { captureMode = value; },
    get version() { return browserVersion; },
    async restartWorker() {
      const worker = (await cdp('Target.getTargets')).targetInfos.find(value => value.type === 'service_worker' && value.url === `chrome-extension://${extensionId}/background.js`);
      assert.ok(worker, 'real MV3 worker exists'); await cdp('Target.closeTarget', { targetId: worker.targetId });
    },
    async dispose() { await closeBrowser(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); },
  };
}
