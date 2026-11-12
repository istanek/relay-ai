import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, finishRun, getRun, listMessages } from '../lib/storage/db.ts';
import { estimateTokens } from '../lib/prompt/assembly.ts';
import { runChat } from '../lib/agent/llm.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { taskRequestAllowance } from '../lib/team/taskCoordinator.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

async function scenario(closing) {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  writeFileSync(join(temp.path, 'source.txt'), 'The inspected source is unchanged.\n');
  const provider = await fakeProvider((body, response, count) => {
    if (count === 1) return reply(response, { calls: [{ name: 'read_file', args: { path: 'source.txt' } }] });
    assert.equal(count, 2, 'There is only the reserved closing request, never another retry or action round');
    assert.equal(body.tools, undefined);
    closing(body, response);
  });
  cleanup.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'),
    LLM_CONTEXT_TOKENS: '32768', LLM_MAX_TOKENS: '8192', LLM_ENABLE_THINKING: 'true',
    LLM_CHAT_TEMPLATE_KWARGS: '1', LLM_THINK_FIELD: '1', SPARK_TASK_MAX_ROUNDS: '2', LLM_MAX_ROUNDS: '0' });
  const conversation = createConversation('Closing summary evidence', 'spark');
  const entry = beginRun(conversation.id, temp.path, 'test', 'test-model');
  cleanup.push(() => { if (getRun(entry.run.id)?.status === 'running') finishRun(entry.run.id, 'stopped'); entry.dispose(); });
  addMessage(conversation.id, 'user', 'Read source.txt and summarize the findings. Do not edit files.', { runId: entry.run.id });
  const events = [];
  const outcome = await runChat(conversation.id, event => events.push(event),
    { runId: entry.run.id, endpoint: 'test', model: 'test-model', workspace: temp.path });
  return { outcome, events, requests: provider.requests, rows: listMessages(conversation.id),
    allowance: taskRequestAllowance(entry.run.id), root: temp.path };
}

test('the reserved closing request keeps the configured response allowance and lowered reasoning without enabling tools', async () => {
  const complete = 'Source inspection is complete. The task stopped at its configured request allowance; no files were changed.';
  const trace = await scenario((body, response) => {
    assert.equal(body.max_tokens, 8192, 'A thinking model must not lose its available answer space to a hidden 2048-token closing cap');
    assert.equal(body.chat_template_kwargs.enable_thinking, false);
    assert.equal(body.think, false);
    assert.ok(estimateTokens(body.messages) + body.max_tokens + 1024 <= 32768);
    reply(response, { content: complete });
  });
  assert.equal(trace.requests.length, 2);
  assert.equal(trace.allowance.remainingRequests, 0, 'Both requests were charged to the shared allowance');
  assert.equal(trace.outcome.status, 'budget_exhausted');
  assert.match(trace.outcome.reason, /last shared model request/);
  assert.equal(trace.outcome.stats.rounds, 2); assert.equal(trace.outcome.stats.toolCalls, 1);
  assert.equal(trace.outcome.stats.speed.cutoffs, 0);
  assert.equal(trace.rows.at(-1).content, complete); assert.equal(trace.rows.at(-1).state, 'done');
});

test('a cut-off closing summary preserves partial text, records its cutoff and never retries or executes unsolicited tools', async () => {
  const partial = 'Source review findings:\n1. **';
  const trace = await scenario((_body, response) => reply(response, { content: partial,
    thinking: 'Checking findings while the response allowance expires.', finish: 'length',
    calls: [{ name: 'write_file', args: { path: 'forbidden.txt', content: 'must never execute', expected_hash: '' } }] }));
  assert.equal(trace.requests.length, 2); assert.equal(trace.allowance.remainingRequests, 0);
  assert.equal(trace.outcome.status, 'budget_exhausted');
  assert.match(trace.outcome.reason, /last shared model request/);
  assert.match(trace.outcome.reason, /closing summary was cut off/i);
  assert.match(trace.outcome.reason, /partial/i);
  assert.equal(trace.outcome.stats.speed.cutoffs, 1);
  assert.equal(trace.outcome.stats.rounds, 2); assert.equal(trace.outcome.stats.toolCalls, 1);
  const answer = trace.rows.at(-1);
  assert.equal(answer.content, partial); assert.equal(answer.state, 'error');
  assert.match(answer.detail, /closing summary was cut off/i);
  assert.equal(answer.tool_calls, '');
  assert.equal(trace.rows.filter(row => row.role === 'tool').length, 1);
  assert.equal(existsSync(join(trace.root, 'forbidden.txt')), false);
  assert.ok(trace.events.some(event => event.type === 'error' && /closing summary was cut off/i.test(event.message)));
});
