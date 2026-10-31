import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { closeDb, createConversation, finishRun, getAgentState } from '../lib/db.ts';
import { beginRun } from '../lib/runs.ts';
import { executeTool } from '../lib/tools.ts';
import { verifyTask } from '../lib/verification.ts';
import { browserAssertion, validateBrowserChecks } from '../lib/browserAcceptance.ts';
import { validateBrowserFlow } from '../electron/browser-flow.js';
import { tempWorkspace, useProvider } from './helpers.mjs';

const initial = { ...process.env }, cleanups = [];
afterEach(() => {
  delete globalThis.__sparkChatVerifyHtml;
  for (const cleanup of cleanups.splice(0).reverse()) cleanup(); closeDb();
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});
const expect = { action: 'expect_text', selector: '#total', value: 'Tasks: 1' };
const flow = steps => ({ kind: 'browser', target: 'http://127.0.0.1:43210/', description: 'Add and retain a task', assertion: 'flow', steps });
test('flows are bounded structured steps, require a final observation and reject scripts and extra permissions', () => {
  const steps = [{ action: 'fill', selector: '#name', value: 'Hello' }, { action: 'click', selector: '#add' }, { action: 'reload' }, expect];
  assert.deepEqual(browserAssertion(flow(steps)), { assertion: 'flow', steps });
  for (const bad of [[], Array(13).fill(expect), [{ action: 'click', selector: '#add' }], [expect, { action: 'reload' }],
    [{ action: 'evaluate', value: 'return true' }, expect], [{ ...expect, script: 'return true' }], [{ ...expect, selector: '' }],
    [{ ...expect, value: 'x'.repeat(1001) }], [{ action: 'reload', url: 'https://example.com' }, expect],
    [{ action: 'expect_count', selector: '.task', count: -1 }], [{ action: 'expect_count', selector: '.task', count: 1.5 }],
    [{ ...expect, timeout: 999999 }], [{ ...expect, value: true }], [{ action: 'fill', selector: '#name' }, expect]]) assert.throws(() => validateBrowserFlow(bad));
  for (const target of ['index.html', 'https://example.com/', 'http://user:password@localhost:43210/', 'http://localhost:43210/?key=secret']) assert.throws(() => browserAssertion({ ...flow(steps), target }));
  assert.throws(() => browserAssertion({ ...flow(steps), selector: '#total' }));
  assert.throws(() => browserAssertion({ ...flow(steps), assertion: 'visible', selector: '#total' }));
  assert.throws(() => validateBrowserChecks([{ kind: 'file_exists', target: 'index.html', description: 'File', steps }]));
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider('http://127.0.0.1:1/v1', { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent') });
  process.env.SPARK_CHAT_CONFIG_FILE = join(temp.path, 'config.env');
  const conversation = createConversation('Browser flow fixture'), entry = beginRun(conversation.id, temp.path, 'test', 'test-model');
  cleanups.push(() => { finishRun(entry.run.id, 'stopped'); entry.dispose(); });
  return { root: temp.path, context: { conversationId: conversation.id, runId: entry.run.id, workspace: temp.path } };
}
test('the contract saves exact flow steps and verification isolates scenarios on the same URL', async () => {
  const { root, context } = setup();
  const checks = [flow([{ action: 'click', selector: '#add' }, expect]), flow([{ action: 'expect_count', selector: '.task', count: 0 }]),
    { kind: 'browser', target: flow([]).target, assertion: 'visible', selector: 'h1', description: 'Heading visible' }];
  const contract = { objective: 'Build a task list', scope: [], constraints: [], acceptance: ['UI and persistence work'], checks, decisions: [], risks: [] };
  await executeTool('set_task_contract', contract, context);
  assert.deepEqual(getAgentState(context.conversationId).contract.checks, checks);
  const calls = [];
  globalThis.__sparkChatVerifyHtml = async input => {
    calls.push(input);
    return { passed: true, pagePassed: true, errors: [], assertions: input.assertions.map(assertion => ({ assertion,
      passed: assertion.steps?.[0]?.action !== 'click', matched: 1, detail: 'Fixture evidence', elements: [] })) };
  };
  const result = await verifyTask(context.conversationId, root, undefined, undefined, context.runId);
  assert.equal(calls.length, 3); assert.ok(calls.every(call => call.assertions.length === 1));
  assert.deepEqual(result.results.slice(0, 3).map(row => row.passed), [false, true, true]);
  assert.equal(result.passed, false, 'a passed later scenario cannot conceal a failed earlier one');
  assert.deepEqual(result.results[0].evidence.assertion.assertion.steps, checks[0].steps);
});
test('an unavailable browser never turns a functional check into a syntax pass', async () => {
  const { root, context } = setup();
  await executeTool('set_task_contract', { objective: 'Check behavior', scope: [], constraints: [], acceptance: ['Behavior works'],
    checks: [flow([expect])], decisions: [], risks: [] }, context);
  const result = await verifyTask(context.conversationId, root, undefined, undefined, context.runId);
  assert.equal(result.passed, false); assert.match(result.results[0].detail, /desktop browser verifier/);
});
