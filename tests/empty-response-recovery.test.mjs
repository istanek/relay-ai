import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, listMessages } from '../lib/db.ts';
import { runChat } from '../lib/llm.ts';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  closeDb(); for (const fn of cleanup.splice(0).reverse()) await fn();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
async function setup(handler) {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  const provider = await fakeProvider(handler); cleanup.push(() => provider.close());
  useProvider(provider.url, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent'),
    LLM_MAX_TOKENS: '4096', LLM_ENABLE_THINKING: 'true', LLM_CHAT_TEMPLATE_KWARGS: '1' });
  const conversation = createConversation('Empty response recovery');
  addMessage(conversation.id, 'user', 'Save sample.txt with the word saved, read it back, then report the result.');
  return { temp, provider, conversation, run: emit => runChat(conversation.id, emit || (() => {}), { endpoint:'test', model:'test-model', workspace:temp.path }) };
}

test('a normal stop with reasoning but no answer recovers from completed work without replaying writes', async () => {
  const f = await setup((body, response, count) => {
    if (count === 1) return reply(response, { calls:[{name:'write_file',args:{path:'sample.txt',content:'saved',expected_hash:''}}] });
    if (count === 2 || count === 4) return reply(response, { thinking:'Reasoning without a committed answer.', finish:'stop' });
    assert.equal(body.chat_template_kwargs.enable_thinking, false, 'Run-local reasoning recovery avoids another reasoning-only response.');
    assert.ok(body.messages.some(row => row.role === 'tool' && row.name === 'write_file'), 'Completed writes remain in context.');
    if (count === 3) return reply(response, { calls:[{name:'read_file',args:{path:'sample.txt'}}] });
    reply(response, {content:'Saved sample.txt and read back saved.'});
  });
  const result = await f.run();
  assert.equal(result.status, 'completed'); assert.equal(f.provider.requests.length, 5);
  assert.equal(readFileSync(join(f.temp.path, 'sample.txt'), 'utf8'), 'saved');
  const rows = listMessages(f.conversation.id);
  assert.equal(rows.filter(row => row.name === 'write_file').length, 1);
  assert.equal(rows.filter(row => row.name === 'read_file').length, 1);
  const recoveries = rows.filter(row => row.name === 'recover_stream');
  assert.equal(recoveries.length, 2, 'Actual intervening tool progress renews the existing allowance.');
  for (const row of recoveries) {
    const value = JSON.parse(row.content);
    assert.equal(value.empty, true); assert.equal(value.interrupted, false);
    assert.equal(value.incompleteCallsExecuted, false);
    assert.match(value.instruction, /Do not repeat completed actions/);
  }
  assert.equal(rows.filter(row => row.role === 'assistant' && row.state === 'rejected').length, 2);
  assert.equal(process.env.LLM_ENABLE_THINKING, 'true', 'The saved/user configuration is unchanged.');
});

test('consecutive empty normal stops share the existing bounded recovery allowance', async () => {
  const f = await setup((_body, response) => reply(response, { content:' \n', finish:'stop' }));
  await assert.rejects(f.run(), /ended its response without an answer or a tool call/);
  assert.equal(f.provider.requests.length, 2);
  assert.equal(listMessages(f.conversation.id).filter(row => row.name === 'recover_stream').length, 1);
});

test('empty provider filtering is not converted to a retry', async () => {
  const f = await setup((_body, response) => reply(response, {finish:'content_filter'}));
  await assert.rejects(f.run(), /model returned no answer/);
  assert.equal(f.provider.requests.length, 1);
  assert.equal(listMessages(f.conversation.id).some(row => row.name === 'recover_stream'), false);
});

test('Stop during empty-response recovery prevents the next request', async () => {
  const controller = new AbortController();
  const f = await setup((_body, response) => reply(response, {thinking:'No answer.',finish:'stop'}));
  await assert.rejects(runChat(f.conversation.id, event => {
    if (event.type === 'stage' && event.label === 'Recovering empty response') controller.abort(new Error('Stopped by test'));
  }, {endpoint:'test',model:'test-model',workspace:f.temp.path,signal:controller.signal}), /Stopped by test/);
  assert.equal(f.provider.requests.length, 1);
});

test('a response that is only a tool call written as text ran nothing: the model is told once to call the tool itself', async () => {
  const textCall = '<tool_call>\n<function=write_file>\n<parameter=path>sample.txt</parameter>\n</function>\n</tool_call>';
  const f = await setup((body, response, count) => {
    if (count === 1) return reply(response, { content: textCall, finish: 'stop' });
    const recovery = body.messages.find(row => row.role === 'tool' && row.name === 'recover_stream');
    assert.ok(recovery, 'the next request carries the correction');
    if (count === 2) return reply(response, { calls: [{ name: 'write_file', args: { path: 'sample.txt', content: 'saved', expected_hash: '' } }] });
    reply(response, { content: 'Saved sample.txt.' });
  });
  const result = await f.run();
  assert.equal(result.status, 'completed'); assert.equal(f.provider.requests.length, 3);
  assert.equal(readFileSync(join(f.temp.path, 'sample.txt'), 'utf8'), 'saved');
  const rows = listMessages(f.conversation.id);
  const [recovery] = rows.filter(row => row.name === 'recover_stream');
  const value = JSON.parse(recovery.content);
  assert.deepEqual([value.interrupted, value.textToolCall, value.incompleteCallsExecuted], [false, true, false]);
  assert.match(value.instruction, /wrote a tool call as text \(<tool_call>\), so nothing ran\. Call the tool itself/);
  const rejected = rows.filter(row => row.role === 'assistant' && row.state === 'rejected');
  assert.equal(rejected.length, 1); assert.equal(rejected[0].content, textCall, 'the stored message keeps every byte');
});

test('a second text tool call in a row is not recovered again: it stands as the answer, and the run does not fail', async () => {
  const textCall = '<tool_call>{"name":"read_file","arguments":{"path":"sample.txt"}}</tool_call>';
  const f = await setup((_body, response) => reply(response, { content: textCall, finish: 'stop' }));
  const result = await f.run();
  assert.equal(result.status, 'completed'); assert.equal(f.provider.requests.length, 2);
  assert.equal(listMessages(f.conversation.id).filter(row => row.name === 'recover_stream').length, 1);
});

test('prose beside a text tool call is an answer, not an unusable response', async () => {
  const f = await setup((_body, response) => reply(response, { content: 'The file is saved.\n<tool_call>{"name":"read_file"}</tool_call>', finish: 'stop' }));
  const result = await f.run();
  assert.equal(result.status, 'completed'); assert.equal(f.provider.requests.length, 1);
});
