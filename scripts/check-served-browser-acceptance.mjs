// Actual isolated Electron with an owned loopback server; no app/model profile.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import { launchFolder, tempWorkspace } from '../tests/helpers.mjs';
const root = resolve(fileURLToPath(new URL('..', import.meta.url))), require = createRequire(import.meta.url);
const owned = tempWorkspace(), profile = join(owned.path, 'profile'), workspace = join(owned.path, 'workspace');
mkdirSync(workspace); mkdirSync(profile);
const files = {
  'index.html': '<!doctype html><link rel="icon" href="data:,"><h1>Dashboard</h1><div id="summary"></div><script type="module" src="./app.js"></script>',
  'app.js': 'import { total } from "./metrics.mjs"; document.querySelector("#summary").textContent = `Tasks: ${total}`;',
  'metrics.mjs': 'export const total = 6;',
};
for (const [file, contents] of Object.entries(files)) writeFileSync(join(workspace, file), contents);
const hashes = () => Object.fromEntries(Object.keys(files).map(file => [file, createHash('sha256').update(readFileSync(join(workspace, file))).digest('hex')]));
const initialHashes = hashes(), hits = [];
let serveModule = false, redirectModule = false, mutatePage = false;
const server = createServer((request, response) => {
  hits.push({ method: request.method, path: request.url });
  const file = request.url === '/' ? 'index.html' : request.url.slice(1);
  if (file === 'metrics.mjs' && redirectModule) { response.writeHead(302, { location: '/redirected-module.mjs' }); response.end(); return; }
  if (file === 'metrics.mjs' && !serveModule || !Object.hasOwn(files, file)) { response.writeHead(404, { 'Content-Type': 'text/plain' }); response.end('Not found'); return; }
  response.writeHead(200, { 'Content-Type': file.endsWith('.html') ? 'text/html' : 'text/javascript' });
  response.end(files[file] + (file === 'index.html' && mutatePage ? '<script>fetch("/write",{method:"POST",body:"must-not-send"}).catch(()=>{});</script>' : ''));
});
const proofPath = resolve(process.argv.find(value => value.startsWith('--proof='))?.slice(8) || join(root, 'tests/.tmp/served-browser-acceptance-proof.json'));
const proof = { scope: 'Isolated Electron and owned loopback fixture; no user app, model or generated artifact changes', fixtureHashes: initialHashes, checks: {}, passed: false };
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(?:PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP)$/i.test(key)));
env.SPARK_BROWSER_ACCEPTANCE_PROFILE = profile;
let app;
try {
  await new Promise((done, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', done); });
  const url = `http://127.0.0.1:${server.address().port}/`; proof.url = url;
  app = await _electron.launch({ executablePath: require('electron'), args: [join(root, 'scripts/browser-acceptance-shell.cjs')], cwd: launchFolder(profile), env, timeout: 30000 });
  await app.firstWindow();
  proof.runtime = await app.evaluate(() => ({ electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node }));
  const assertions = [{ assertion: 'visible', selector: '#summary' }];
  const verify = target => app.evaluate(async (_electron, input) => globalThis.__sparkChatVerifyHtml(input), { root: workspace, assertions, ...target });
  proof.checks.filePreview = await verify({ file: 'index.html' });
  assert.equal(proof.checks.filePreview.passed, true, JSON.stringify(proof.checks.filePreview));
  proof.checks.missingServedModule = await verify({ url, blockedOrigins: [] });
  assert.equal(proof.checks.missingServedModule.pagePassed, false);
  assert.equal(proof.checks.missingServedModule.passed, false);
  assert.ok(proof.checks.missingServedModule.errors.some(error => /metrics\.mjs.*HTTP 404/.test(error)), JSON.stringify(proof.checks.missingServedModule));
  serveModule = true;
  proof.checks.fixedServerRoute = await verify({ url, blockedOrigins: [] });
  assert.equal(proof.checks.fixedServerRoute.passed, true, JSON.stringify(proof.checks.fixedServerRoute));
  redirectModule = true;
  proof.checks.redirectRefused = await verify({ url, blockedOrigins: [] });
  assert.equal(proof.checks.redirectRefused.passed, false);
  assert.ok(proof.checks.redirectRefused.errors.some(error => /redirect/.test(error)));
  assert.equal(hits.some(hit => hit.path === '/redirected-module.mjs'), false, 'no redirect request reached server');
  redirectModule = false; mutatePage = true;
  proof.checks.postRefused = await verify({ url, blockedOrigins: [] });
  assert.equal(proof.checks.postRefused.passed, false);
  assert.equal(hits.some(hit => hit.method !== 'GET'), false, 'no non-GET request reached server');
  mutatePage = false;
  proof.checks.main404 = await verify({ url: `${url}missing`, blockedOrigins: [] });
  assert.equal(proof.checks.main404.pagePassed, false);
  const before = hits.length;
  await assert.rejects(verify({ url, blockedOrigins: [url] }), /app or a model server/);
  await assert.rejects(verify({ url }), /current app\/model origin policy/);
  assert.equal(hits.length, before, 'blocked target never reaches server');
  assert.deepEqual(hashes(), initialHashes, 'the file preview and HTTP app use identical unchanged source files');
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, 'verification windows cleaned up');
  proof.hits = hits; proof.passed = true;
} catch (error) { proof.error = error.stack || String(error); process.exitCode = 1; }
finally {
  await app?.close();
  await new Promise(done => server.close(done)); server.closeAllConnections();
  mkdirSync(resolve(proofPath, '..'), { recursive: true }); writeFileSync(proofPath, JSON.stringify(proof, null, 2) + '\n');
}
console.log(JSON.stringify({ passed: proof.passed, proof: proofPath, error: proof.error, checks: Object.keys(proof.checks) }));
