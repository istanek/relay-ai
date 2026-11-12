import assert from 'node:assert/strict';
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electron from 'electron';
import { _electron } from 'playwright';
import '../tests/register.mjs';
import { launchFolder } from '../tests/helpers.mjs';
import { addMessage, closeDb, createConversation, db, finishRun, getAgentState, getRun } from '../lib/storage/db.ts';
import { beginRun, stopRun } from '../lib/agent/runs.ts';
import { executeTool } from '../lib/tools/tools.ts';
import { saveHarnessSettings } from '../lib/storage/harnessSettings.ts';

// Real Chromium verifier, production executeTool/operation journal and normal
// Stop/new-attempt entry points. No model, recorded result or account is used.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const output = join(root, 'tests/.tmp', `native-verification-stop-${Date.now()}`), profile = join(output, 'profile');
mkdirSync(profile, { recursive: true });
Object.assign(process.env, { SPARK_CHAT_DB: join(output, 'fixture.sqlite'), SPARK_CHAT_CONFIG_FILE: join(output, 'config.env'), SPARK_AGENT_HOME: join(output, 'agent'),
  SPARK_MCP_HIDDEN: '*', SPARK_DEFAULT_TEAM: 'presets', TYPESAFE_ENABLED: 'false', AGENT_AUTO_LEARN: 'false' });
const launcher = join(output, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.setPath('userData',${JSON.stringify(profile)});app.on('window-all-closed',()=>{});app.whenReady().then(async()=>{globalThis.verify=(await import(${JSON.stringify(pathToFileURL(join(root,'electron/html-verifier.js')).href)})).verifyHtml;globalThis.controllers=new Map();});`);
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|AGENT_|TYPESAFE_)/i.test(key)) delete env[key];
const app = await _electron.launch({ executablePath: electron, args: [launcher], cwd: launchFolder(profile), env, timeout: 30000 });
await app.evaluate(async () => { while (!globalThis.verify) await new Promise(done => setTimeout(done, 10)); });
let sequence = 0;
const calls = [];
globalThis.__sparkChatVerifyHtml = async (request, signal) => {
  const id = ++sequence; calls.push(request);
  const pending = app.evaluate(async (_, { id, request }) => {
    const controller = new AbortController(); globalThis.controllers.set(id, controller);
    try { return { result: await globalThis.verify(request, controller.signal) }; }
    catch (error) { return { error: { name: error.name, message: error.message } }; }
    finally { globalThis.controllers.delete(id); }
  }, { id, request });
  const abort = () => { void app.evaluate((_, id) => globalThis.controllers.get(id)?.abort(new DOMException('Native verification Stop', 'AbortError')), id); };
  signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
  try { const reply = await pending; if (reply.error) throw Object.assign(new Error(reply.error.message), reply.error); return reply.result; }
  finally { signal?.removeEventListener('abort', abort); }
};
const proof = { actualElectron: true, nativeStop: true, modelCalls: 0, cases: [], passed: false };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const quote = value => `'${value.replaceAll("'", process.platform === 'win32' ? "''" : `'"'"'`)}'`;
let active, pending;
try {
  for (const mode of ['acceptance', 'independent', 'cleanup-failure']) {
    const workspace = join(output, mode); mkdirSync(workspace);
    writeFileSync(join(workspace, 'page.html'), '<!doctype html><title>Native verification</title><p>Actual output</p>');
    writeFileSync(join(workspace, 'second.html'), '<!doctype html><p>Second artifact must not start after Stop</p>');
    const marker = join(workspace, 'later.cjs'); writeFileSync(marker, "require('node:fs').writeFileSync('later-check-started.txt','bad')");
    const command = filename => `${process.platform === 'win32' ? '& ' : ''}${quote(process.execPath)} ${quote(filename)}`;
    const chat = createConversation(`Native browser verification ${mode}`);
    active = beginRun(chat.id, workspace, 'fixture', 'unused');
    const originalId = active.run.id;
    addMessage(chat.id, 'user', 'Verify the existing pages; explicitly continue only after Stop.', { runId: originalId });
    saveHarnessSettings({ approvalMode: 'auto' });
    const ctx = { conversationId: chat.id, runId: originalId, workspace, signal: active.controller.signal };
    const initial = { kind: 'file_exists', target: 'page.html', description: 'Output exists' };
    await executeTool('set_task_contract', { objective: 'Check the existing pages', scope: ['page.html', 'second.html'], constraints: [], acceptance: ['Output exists'],
      checks: [initial, { kind: 'command', target: 'echo verification-before-browser', description: 'Completed preceding command' },
        ...(mode === 'acceptance' ? [{ kind: 'browser', target: 'page.html', assertion: 'visible', selector: 'p', steps: Array.from({ length: 4 }, () => ({ action: 'reload' })), description: 'Native browser observation' },
          { kind: 'command', target: command(marker), description: 'No later command on Stop' }] : [])], decisions: [], risks: [],
      coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'artifact', checkIndexes: [0] }] }, ctx);
    const args = { outputs: ['page.html', 'second.html'] }, startCalls = calls.length;
    pending = executeTool('verify_task', args, ctx).then(value => ({ value }), error => ({ error: { name: error.name, message: error.message } }));
    const deadline = Date.now() + 10000;
    for (;;) {
      const ready = await app.evaluate(({ BrowserWindow }, failCleanup) => {
        const view = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('file:'));
        if (view && failCleanup) {
          globalThis.cleanupSession = view.webContents.session; globalThis.originalCleanup = globalThis.cleanupSession.closeAllConnections;
          globalThis.cleanupSession.closeAllConnections = async () => { throw new Error('Fixture: cleanup confirmation lost'); };
        }
        return Boolean(view);
      }, mode === 'cleanup-failure');
      if (ready) break;
      if (Date.now() >= deadline) throw new Error('Actual verifier window did not load');
      await pause(10);
    }
    stopRun(originalId); const outcome = await pending; pending = undefined;
    finishRun(originalId, 'stopped'); active.dispose(); active = undefined;
    const operation = db().prepare("SELECT * FROM tool_operations WHERE run_id=? AND tool='verify_task'").get(originalId);
    const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    assert.equal(windows, 0); assert.equal(calls.length, startCalls + 1, 'No subsequent artifact verifier starts');
    assert.equal(existsSync(join(workspace, 'later-check-started.txt')), false);
    const entry = { mode, operation, windows, outcome }; proof.cases.push(entry);
    if (mode === 'cleanup-failure') {
      assert.ok(outcome.error, 'Failed native cleanup must not become a settled result');
      assert.equal(operation.state, 'outcome_unknown'); assert.equal(operation.local_settled, 0);
      await app.evaluate(() => { globalThis.cleanupSession.closeAllConnections = globalThis.originalCleanup; });
      continue;
    }
    assert.equal(outcome.value?.result.cancelled, true, 'Returned native teardown preserves cancellation evidence');
    assert.equal(outcome.value.result.passed, false);
    const verification = getAgentState(chat.id).verification;
    assert.equal(verification.cancelled, true); assert.equal(verification.checksPassed, false); assert.deepEqual(verification.artifacts, []);
    const browser = verification.results.find(result => result.evidence?.terminationProof?.kind === 'isolated-browser' || result.evidence?.runtime?.terminationProof?.kind === 'isolated-browser');
    assert.ok(browser, 'Canonical verification retains actual isolated-browser teardown proof');
    assert.equal(browser.passed, false);
    assert.equal(operation.state, 'completed'); assert.equal(operation.local_settled, 1);
    closeDb();
    assert.deepEqual(db().prepare('SELECT * FROM tool_operations WHERE id=?').get(operation.id), operation);
    active = beginRun(chat.id, workspace, 'fixture', 'unused', undefined, undefined, { resume: true });
    addMessage(chat.id, 'user', 'Continue and check the same pages now.', { runId: active.run.id });
    const result = await executeTool('verify_task', args, { ...ctx, runId: active.run.id, signal: active.controller.signal });
    assert.equal(result.result.passed, true, JSON.stringify(result.result));
    const next = db().prepare("SELECT * FROM tool_operations WHERE run_id=? AND tool='verify_task'").get(active.run.id);
    assert.equal(next.input_hash, operation.input_hash); assert.equal(next.state, 'completed'); assert.equal(next.local_settled, 1);
    finishRun(active.run.id, 'completed'); active.dispose(); active = undefined;
    assert.equal(getRun(originalId).status, 'stopped'); assert.deepEqual(db().prepare('SELECT * FROM tool_operations WHERE id=?').get(operation.id), operation);
    entry.next = next; entry.verification = verification;
  }
  proof.passed = true;
} catch (error) { proof.error = String(error); throw error; }
finally {
  if (active) { stopRun(active.run.id); if (pending) await pending; finishRun(active.run.id, 'stopped'); active.dispose(); }
  delete globalThis.__sparkChatVerifyHtml; closeDb(); await app.close();
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
  console.log(JSON.stringify({ proof: join(output, 'proof.json'), passed: proof.passed, cases: proof.cases.length }));
}
