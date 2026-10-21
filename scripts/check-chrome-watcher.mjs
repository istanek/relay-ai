// Exercise the production watcher in an isolated real MV3 worker. The fixture
// client only reports readiness; it cannot read tabs, capture or send input.
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';

const executablePath = path.resolve(process.argv[2] || 'C:/Program Files/Google/Chrome/Application/chrome.exe');
await mkdir('tests/.tmp', { recursive: true });
const root = await mkdtemp(path.resolve('tests/.tmp/chrome-watcher-'));
const extensionPath = path.join(root, 'extension'); await mkdir(extensionPath);
const workers = new Set(); let probes = 0;
const server = http.createServer(async (req, res) => {
  const chunks = []; for await (const part of req) chunks.push(part);
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (req.method === 'POST' && req.url === '/fixture-ready' && typeof value.worker === 'string') { workers.add(value.worker); probes++; }
  res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${server.address().port}/fixture-ready`;
await writeFile(path.join(extensionPath, 'manifest.json'), JSON.stringify({ manifest_version: 3,
  name: 'Relay isolated automatic watcher fixture', version: '1.0.0', minimum_chrome_version: '120',
  permissions: ['storage', 'alarms'], host_permissions: ['http://127.0.0.1/*'],
  background: { service_worker: 'worker.js', type: 'module' } }));
await writeFile(path.join(extensionPath, 'watcher.js'), await readFile('extensions/relay-tab/watcher.js'));
await writeFile(path.join(extensionPath, 'worker.js'), `import { createAutomaticTabWatcher } from './watcher.js';
const worker = crypto.randomUUID();
const client = { ready: async () => {}, status: () => ({ state:'idle', remembered:true, automatic:true }),
  tryAutomaticConnect: async () => { await fetch(${JSON.stringify(endpoint)}, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({worker}) }); } };
const watcher = createAutomaticTabWatcher({ chromeApi:chrome, client }); watcher.start();`);
let context;
const waitFor = async (predicate, ms) => {
  const deadline = Date.now() + ms;
  while (!predicate()) { if (Date.now() >= deadline) throw new Error('The isolated automatic watcher did not recover in time.'); await new Promise(resolve => setTimeout(resolve, 100)); }
};
// Chrome inherits the working folder and leaves per-user data there when it cannot reach %APPDATA%; every path
// from here on is absolute, so this run's folder can be it rather than the repository root.
process.chdir(root);
try {
  context = await chromium.launchPersistentContext(path.join(root, 'profile'), { executablePath, headless: true,
    timeout: 20000, ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check'] });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: extensionPath });
  await waitFor(() => probes >= 2, 10000);
  assert.equal(workers.size, 1);
  const { targetInfos } = await cdp.send('Target.getTargets');
  const target = targetInfos.find(value => value.type === 'service_worker' && value.url === `chrome-extension://${id}/worker.js`);
  assert.ok(target, 'the watcher is running in an actual extension worker');
  await cdp.send('Target.closeTarget', { targetId: target.targetId });
  await waitFor(() => workers.size > 1, 40000);
  const result = { chromeVersion: context.browser().version(), probes, workerInstances: workers.size,
    workerRestartRecovered: true, userTabAccess: false, capture: false, input: false };
  await writeFile(path.join(root, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
} finally {
  await context?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  // Profiles piled up in tests/.tmp (audit 2026-10-21, item 23); result.json is the evidence and stays.
  await rm(path.join(root, 'profile'), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
}
