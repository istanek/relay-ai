import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { servedVerificationUrl, servedSubresourceAllowed } from '../electron/browser-policy.js';
import { browserAssertion } from '../lib/browserAcceptance.ts';
import { browserBlockedOrigins } from '../lib/browserOrigins.ts';
import { codingContractRequirement } from '../lib/codingContract.ts';
import { artifactPaths } from '../lib/artifactVerification.ts';
import { closeDb, createConversation, finishRun } from '../lib/db.ts';
import { beginRun } from '../lib/runs.ts';
import { executeTool } from '../lib/tools.ts';
import { releaseWorkspaceWriter } from '../lib/toolOperations.ts';
import { prepareVerificationPlan, verifyTask } from '../lib/verification.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const cleanups = [];
afterEach(() => { delete globalThis.__sparkChatVerifyHtml; for (const cleanup of cleanups.splice(0).reverse()) cleanup(); closeDb(); });
const check = target => ({ kind: 'browser', target, assertion: 'visible', selector: '#summary', description: 'Summary is visible' });
const contract = checks => ({ objective: 'Build a served dashboard', scope: ['index.html'], constraints: [], acceptance: ['Dashboard works over HTTP'], checks, decisions: [], risks: [] });
function setup() {
  const temp = tempWorkspace(); cleanups.push(temp.cleanup);
  useProvider('http://127.0.0.1:1/v1');
  const conversation = createConversation('Served browser acceptance fixture');
  const entry = beginRun(conversation.id, temp.path, 'test', 'unused');
  cleanups.push(() => { finishRun(entry.run.id, 'stopped'); releaseWorkspaceWriter(entry.run.id); entry.dispose(); });
  writeFileSync(join(temp.path, 'index.html'), '<!doctype html><p id="summary">Dashboard</p>');
  return { root: temp.path, context: { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path, signal: entry.controller.signal } };
}

test('served browser targets are explicit loopback URLs and preserve app/model exclusions across aliases', () => {
  for (const url of ['http://127.0.0.1:8741', 'https://localhost:8741/', 'http://[::1]:8741/']) assert.doesNotThrow(() => browserAssertion(check(url)));
  assert.equal(servedVerificationUrl('http://127.0.0.1:8741'), 'http://127.0.0.1:8741/');
  for (const url of ['https://example.com/', 'http://192.168.1.20:8741/', 'http://localhost.evil.test/', 'http://127.0.0.1.evil.test/',
    'file:///index.html', 'http://user:secret@localhost:8741/', 'http://localhost:8741/?token=secret', 'http://localhost:8741/#page']) assert.throws(() => browserAssertion(check(url)), undefined, url);
  for (const url of ['http://localhost:8741/', 'https://127.0.0.1:8741/', 'http://[::1]:8741/']) assert.throws(() => servedVerificationUrl(url, ['http://127.0.0.1:8741']), /app or a model server/);
});

test('the owned model address is excluded across aliases without loading model-management code', () => {
  const previous = process.env.LLAMA_PORT, previousProcess = globalThis.sparkChatLlama;
  try {
    process.env.LLAMA_PORT = '48723';
    globalThis.sparkChatLlama = { pid: process.pid, generation: 3 };
    const blocked = browserBlockedOrigins();
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) assert.throws(() => servedVerificationUrl(`http://${host}:48723/`, blocked), /app or a model server/);
    assert.doesNotThrow(() => servedVerificationUrl('http://127.0.0.1:48724/', blocked));
  } finally {
    if (previous === undefined) delete process.env.LLAMA_PORT; else process.env.LLAMA_PORT = previous;
    if (previousProcess === undefined) delete globalThis.sparkChatLlama; else globalThis.sparkChatLlama = previousProcess;
  }
});

test('served resources allow same-origin GET but deny files, other origins, methods, frames and sockets', () => {
  const context = { target: 'http://127.0.0.1:8741/', blockedOrigins: ['http://127.0.0.1:11434'] };
  const request = extra => ({ url: 'http://127.0.0.1:8741/metrics.mjs', method: 'GET', resourceType: 'script', ...extra });
  assert.equal(servedSubresourceAllowed(request(), context).allowed, true);
  for (const extra of [{ method: 'POST' }, { method: 'HEAD' }, { resourceType: 'subFrame' }, { resourceType: 'mainFrame' }, { resourceType: 'webSocket' },
    { url: 'http://localhost:8741/metrics.mjs' }, { url: 'http://127.0.0.1:8742/metrics.mjs' }, { url: 'http://127.0.0.1:11434/api/tags' },
    { url: 'https://example.com/code.js' }, { url: 'file:///C:/secret.txt' }, { url: 'blob:http://localhost:8741/fake' }, { url: 'http://user@127.0.0.1:8741/' }]) {
    assert.equal(servedSubresourceAllowed(request(extra), context).allowed, false, JSON.stringify(extra));
  }
});

test('a served URL is never normalized as an artifact or accepted as the coding output file', async () => {
  const { context, root } = setup(), checks = [check('http://127.0.0.1:8741/')];
  assert.match(codingContractRequirement(contract(checks)), /output file/);
  assert.equal(codingContractRequirement(contract([...checks, { kind: 'file_exists', target: 'index.html' }])), null);
  await executeTool('set_task_contract', contract(checks), context);
  assert.deepEqual(artifactPaths(context.conversationId, context.runId), []);
  assert.deepEqual(prepareVerificationPlan(context.conversationId, root, context.runId).paths, []);
});

test('passing file preview cannot mask a failed served module load; evidence and page caches stay separate', async () => {
  const { context, root } = setup(), calls = [];
  globalThis.__sparkChatVerifyHtml = async input => {
    calls.push(input); const passed = !input.url;
    if (input.url) { assert.ok(input.blockedOrigins.includes('http://127.0.0.1:1')); assert.ok(input.blockedOrigins.includes('http://127.0.0.1:11434')); assert.equal(input.file, undefined); }
    return { passed, pagePassed: passed, errors: passed ? [] : ['failed to load http://127.0.0.1:8741/metrics.mjs (HTTP 404)'],
      assertions: input.assertions.map(assertion => ({ assertion, passed: true, matched: 1, detail: 'Visible shell', elements: [] })) };
  };
  await executeTool('set_task_contract', contract([check('index.html'), check('http://127.0.0.1:8741/')]), context);
  const result = await verifyTask(context.conversationId, root, context.signal, undefined, context.runId);
  assert.equal(calls.length, 2); assert.equal(result.passed, false);
  assert.equal(result.results[0].passed, true); assert.equal(result.results[0].evidence.coverage, 'file-preview');
  assert.equal(result.results[1].passed, false); assert.equal(result.results[1].evidence.coverage, 'served-url');
  assert.equal(result.results[1].evidence.url, 'http://127.0.0.1:8741/'); assert.equal(result.results[1].evidence.path, undefined);
  assert.match(result.results[1].detail, /metrics\.mjs.*HTTP 404/);
  assert.deepEqual(result.artifacts.map(artifact => artifact.path), ['index.html']);
});

test('configured and known local model URLs are refused before invoking the verifier', async () => {
  const { context, root } = setup(); let calls = 0;
  globalThis.__sparkChatVerifyHtml = async () => { calls++; throw new Error('Must not run'); };
  await executeTool('set_task_contract', contract([check('http://localhost:1/'), check('http://localhost:11434/')]), context);
  const result = await verifyTask(context.conversationId, root, context.signal, undefined, context.runId);
  assert.equal(calls, 0); assert.equal(result.passed, false);
  assert.ok(result.results.every(result => /app or a model server/.test(result.detail)));
});
