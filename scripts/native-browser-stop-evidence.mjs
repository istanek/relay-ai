import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electron from 'electron';
import { _electron } from 'playwright';
import { launchFolder } from '../tests/helpers.mjs';
import { closeDb, createConversation, finishRun } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { saveHarnessSettings } from '../lib/storage/harnessSettings.ts';
import { runBrowser } from '../lib/integrations/browserTool.ts';
import { operationsForRun, runToolOperation, assertExternalOperationReplayAllowed } from '../lib/tools/toolOperations.ts';

// Real hidden Chromium + production browser tool + SQLite journal + actual
// loopback POST. Only the destination service is a fixture. No model or account.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const output = join(root, 'tests/.tmp', `native-browser-stop-${Date.now()}`), workspace = join(output, 'workspace'), profile = join(output, 'profile');
mkdirSync(workspace, { recursive: true }); mkdirSync(profile);
Object.assign(process.env, { SPARK_CHAT_DB: join(output, 'fixture.db'), SPARK_CHAT_CONFIG_FILE: join(output, 'config.env'), SPARK_AGENT_HOME: join(output, 'agent'), SPARK_MCP_HIDDEN: '*', SPARK_DEFAULT_TEAM: 'presets' });
const launcher = join(output, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.commandLine.appendSwitch('host-resolver-rules','MAP native.relay-test.example 127.0.0.1');app.commandLine.appendSwitch('no-proxy-server');app.setPath('userData',${JSON.stringify(profile)});app.on('window-all-closed',()=>{});app.whenReady().then(async()=>{globalThis.browser=(await import(${JSON.stringify(pathToFileURL(join(root,'electron/browser-sessions.js')).href)})).installAgentBrowser();globalThis.controllers=new Map();});`);
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|AGENT_|TYPESAFE_)/i.test(key)) delete env[key];
const app = await _electron.launch({ executablePath: electron, args: [launcher], cwd: launchFolder(profile), env, timeout: 30000 });
await app.evaluate(async () => { while (!globalThis.browser) await new Promise(done => setTimeout(done, 20)); });
const nativeReceipts = []; let sequence = 0;
globalThis.__sparkChatBrowser = {
  version: 1,
  async act(request, signal) {
    const id = ++sequence;
    const pending = app.evaluate(async (_, { id, request }) => {
      const controller = new AbortController(); globalThis.controllers.set(id, controller);
      try { return { reply: await globalThis.browser.act(request, controller.signal) }; }
      catch (error) { return { error: { message: error.message, name: error.name, acted: error.acted, keepSession: error.keepSession } }; }
      finally { globalThis.controllers.delete(id); }
    }, { id, request });
    const abort = () => { void app.evaluate((_, { id, message, keepSession }) => globalThis.controllers.get(id)?.abort(Object.assign(new Error(message), { name: 'AbortError', ...(keepSession ? { keepSession: true } : {}) })), { id, message: signal.reason?.message || 'Stopped', keepSession: signal.reason?.keepSession }); };
    signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
    try { const value = await pending; if (value.error) { nativeReceipts.push(value.error); throw Object.assign(new Error(value.error.message), value.error); } return value.reply; }
    finally { signal?.removeEventListener('abort', abort); }
  },
  close: (session, reason) => app.evaluate(async (_, { session, reason }) => globalThis.browser.close(session, reason), { session, reason }),
  hold: () => () => {},
};
const chat = createConversation('Native Stop fixture'), entry = beginRun(chat.id, workspace, 'fixture', 'unused');
saveHarnessSettings({ approvalMode: 'auto' });
const context = { runId: entry.run.id, conversationId: chat.id, signal: entry.controller.signal, workspace };
let posts = 0, abortAt = 0;
const server = createServer((request, response) => {
  if (request.method === 'POST') {
    posts++; abortAt = Date.now(); entry.controller.abort(new DOMException('Stopped by user', 'AbortError'));
    // The server really receives the effect, but deliberately never answers.
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Stop evidence</title><form method="POST" action="/commit"><button>Send fixture request</button></form>');
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
// Chromium resolves this synthetic external origin to our local fixture, so the
// production external-effect screening path is exercised without a real service.
const url = `http://native.relay-test.example:${server.address().port}/`;
const proof = { actualElectron: true, actualLoopbackPost: true, actualProductionBrowserTool: true, passed: false };
try {
  await runToolOperation('browser', { action: 'open', url }, entry.run.id, workspace, () => runBrowser({ action: 'open', url }, context, workspace), { signal: context.signal });
  const snapshot = await app.evaluate(async (_, session) => globalThis.browser.act({ session, action: 'snapshot' }), entry.run.id);
  const ref = snapshot.page.elements.find(element => element.name === 'Send fixture request')?.ref; assert.ok(ref);
  await assert.rejects(runToolOperation('browser', { action: 'click', ref }, entry.run.id, workspace, () => runBrowser({ action: 'click', ref }, context, workspace), { signal: context.signal }), /Already sent|already sent/);
  proof.stopMs = Date.now() - abortAt;
  assert.equal(posts, 1); assert.ok(proof.stopMs < 2000, `Stop took ${proof.stopMs}ms`);
  assert.equal(await app.evaluate((_, session) => globalThis.browser.view(session).active, entry.run.id), false);
  assert.equal(nativeReceipts.at(-1).acted.sent.length, 1);
  assert.equal(operationsForRun(entry.run.id)[0].state, 'remote_outcome_unknown');
  finishRun(entry.run.id, 'stopped'); closeDb();
  proof.operations = operationsForRun(entry.run.id);
  assert.match(proof.operations[0].detail, /POST.*commit/);
  assert.throws(() => assertExternalOperationReplayAllowed(workspace, 'browser', { url, action: 'click', target: ref, text: undefined, key: undefined }), /previously sent/);
  proof.posts = posts; proof.nativeReceipt = nativeReceipts.at(-1); proof.passed = true;
} finally {
  entry.dispose(); closeDb(); await app.close(); server.closeAllConnections(); await new Promise(done => server.close(done));
  proof.nativeReceipts = nativeReceipts;
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify({ proof: join(output, 'proof.json'), passed: proof.passed, stopMs: proof.stopMs, posts }));
}
