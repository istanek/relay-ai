// Observe real MV3 fetch headers using an isolated Chrome profile. This opens no
// user tabs, captures no images, and never attaches a debugger to a page.
import http from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';

const executablePath = path.resolve(process.argv[2] || 'C:/Program Files/Google/Chrome/Application/chrome.exe');
await mkdir('tests/.tmp', { recursive: true });
const root = await mkdtemp(path.resolve('tests/.tmp/chrome-origin-'));
const extensionPath = path.join(root, 'extension');
await mkdir(extensionPath);
let receive;
const observed = new Promise(resolve => { receive = resolve; });
const server = http.createServer((req, res) => {
  // No body, cookies, authorization headers, or other request data are logged.
  receive({ method: req.method, origin: req.headers.origin ?? null,
    host: req.headers.host, contentType: req.headers['content-type'] ?? null });
  res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
await writeFile(path.join(extensionPath, 'manifest.json'), JSON.stringify({
  manifest_version: 3, name: 'Relay isolated origin fixture', version: '1.0.0',
  host_permissions: ['http://127.0.0.1/*'],
  background: { service_worker: 'worker.js', type: 'module' },
}));
await writeFile(path.join(extensionPath, 'worker.js'), `fetch('http://127.0.0.1:${port}/probe', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer'
}).catch(() => {});`);
let context;
// Chrome inherits the working folder and leaves per-user data there when it cannot reach %APPDATA%; every path
// from here on is absolute, so this run's folder can be it rather than the repository root.
process.chdir(root);
try {
  context = await chromium.launchPersistentContext(path.join(root, 'profile'), {
    executablePath, headless: true, timeout: 20000, ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check'],
  });
  const cdp = await context.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: extensionPath });
  let timer;
  try {
    const headers = await Promise.race([observed, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('No fixture request was received.')), 10000);
    })]);
    const result = { chromeVersion: context.browser().version(), ...headers,
      extensionOriginMatches: headers.origin === `chrome-extension://${id}` };
    await writeFile(path.join(root, 'result.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
    if (headers.method !== 'POST' || !result.extensionOriginMatches) process.exitCode = 1;
  } finally { clearTimeout(timer); }
} finally {
  await context?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  // Profiles piled up in tests/.tmp (audit 2026-10-21, item 23); result.json is the evidence and stays.
  await rm(path.join(root, 'profile'), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
}
