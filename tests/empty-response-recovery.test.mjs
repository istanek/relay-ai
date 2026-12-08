import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addMessage, closeDb, createConversation, listMessages } from '../lib/storage/db.ts';
import { runChat } from '../lib/agent/llm.ts';
import { fakeProvider, recoveryNote, reply, tempWorkspace, useProvider } from './helpers.mjs';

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

// Owner decision 2026-11-11 (audit B4), after a live run ended `failed` on its second empty response with its evidence
// already collected: the one recovery per episode stays, and what follows it is a closing turn, not an error.
test('consecutive empty normal stops share the one recovery; then the run closes on what is recorded instead of failing', async () => {
  const f = await setup((_body, response) => reply(response, { content:' \n', finish:'stop' }));
  const result = await f.run();
  assert.equal(result.status, 'needs_review', 'a model that says nothing three times leaves work to look at, not a crashed run');
  assert.match(result.reason, /^The model ended its response without an answer or a tool call\. No further recovery is available in this attempt, so it stopped asking the model to act and closes with a summary of what is recorded\./);
  assert.equal(f.provider.requests.length, 3, 'the response, its one recovery, and one closing turn');
  assert.equal(listMessages(f.conversation.id).filter(row => row.name === 'recover_stream').length, 1, 'still one recovery per episode');
  assert.equal(f.provider.requests[2].tools, undefined, 'the closing turn has no tools to call');
});

test('after an unusable response and its recovery, the closing turn reports the work that was done', async () => {
  const f = await setup((body, response, count) => {
    if (count === 1) return reply(response, { calls:[{name:'write_file',args:{path:'sample.txt',content:'saved',expected_hash:''}}] });
    if (count === 2 || count === 3) return reply(response, { content:'', finish:'stop' });
    assert.equal(body.tools, undefined, 'a different request than the two that got nothing: no tools, and the reason it is closing');
    assert.ok(body.messages.some(row => typeof row.content === 'string' && /No further recovery is available in this attempt.*Tool execution is now disabled for this closing answer/s.test(row.content)));
    assert.ok(body.messages.some(row => row.role === 'tool' && row.name === 'write_file'), 'the completed write is still in context');
    reply(response, { content:'I wrote sample.txt with the word saved. I did not read it back; that step is still open.' });
  });
  const result = await f.run();
  assert.equal(f.provider.requests.length, 4);
  assert.notEqual(result.status, 'failed');
  const rows = listMessages(f.conversation.id);
  assert.match(rows.filter(row => row.role === 'assistant' && row.content.trim()).at(-1).content, /I did not read it back; that step is still open/);
  assert.equal(rows.filter(row => row.name === 'write_file').length, 1, 'nothing is replayed');
  assert.equal(readFileSync(join(f.temp.path, 'sample.txt'), 'utf8'), 'saved');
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
    const recovery = recoveryNote(body.messages, 'recover_stream');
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

// 2026-12-07: a server that drops a call to a tool it was not offered (TensorFold) returns no text and no call, and its
// usage still counts the tokens of the call. The run cannot answer "Unknown tool" as it does when the call arrives, and
// a research bot asked to support its answer called write_file and execute_code, which it is not given, until the run
// closed for attention. Told what happened and which tools it has, it took a step it can take (owner's go-ahead to
// continue the plan, 2026-12-06; measured by replaying recorded requests: empty 16 of 20, then 0 of 20).
const { DISCARDED_AFTER_TEXT_FROM, DISCARDED_OUTPUT_FROM, discardedOutputHint, discardedOutputTokens: counted } = await import('../lib/agent/runLoopTurn.ts');
/** A response with no text and no call whose usage counts `tokens` generated ones. */
function silent(response, tokens, thought) {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: tokens, ...(thought === undefined ? {} : { completion_tokens_details: { reasoning_tokens: thought } }) } })}\r\n\r\ndata: [DONE]`);
}

test('a response whose generated tokens the server returned none of is told so, with the tools it is offered', async () => {
  let offered;
  const f = await setup((body, response, count) => {
    if (count === 1) { offered = body.tools.map(tool => tool.function.name); return silent(response, 226, 0); }
    reply(response, { content: 'I am not given a tool that writes files, so sample.txt is not saved.' });
  });
  await f.run();
  const [recovery] = listMessages(f.conversation.id).filter(row => row.name === 'recover_stream');
  const told = JSON.parse(recovery.content);
  assert.deepEqual(Object.keys(told), ['interrupted', 'empty', 'incompleteCallsExecuted', 'instruction']);
  assert.ok(offered.includes('read_file') && offered.length > 3, 'the request offered tools');
  assert.equal(told.instruction, 'The previous response produced output, but none of it was an answer or a call to a tool you are offered, so nothing ran. '
    + `A call to any other tool is discarded. The tools you are offered: ${offered.join(', ')}. `
    + 'If the step needs a tool you lack, give it to a teammate who has it when your role allows, or say in the answer what is missing. '
    + 'Continue the original task from completed results, with brief reasoning and one small complete next action allowed by your role, '
    + 'or a final answer if the work is verified. Do not repeat completed actions, restart the task or expand its scope.');
  assert.equal(told.instruction, discardedOutputHint(offered));
  assert.equal(recovery.detail, 'The model generated 226 tokens that the server returned neither as text nor as a call to an offered tool: '
    + 'most likely a call to a tool it is not given. Continuing once from the last completed action; earlier actions will not be replayed.');
  assert.equal(recoveryNote(f.provider.requests[1].messages, 'recover_stream'), recovery.content, 'the next request reads it');
});

test('a response with nothing in it and no tokens to speak of keeps the plain instruction', async () => {
  const f = await setup((_body, response, count) => count === 1 ? silent(response, 1, 0) : reply(response, { content: 'Nothing was saved.' }));
  await f.run();
  const [recovery] = listMessages(f.conversation.id).filter(row => row.name === 'recover_stream');
  assert.equal(JSON.parse(recovery.content).instruction, 'The previous response ended with no answer or action. '
    + 'Continue the original task from completed results, with brief reasoning and one small complete next action allowed by your role, '
    + 'or a final answer if the work is verified. Do not repeat completed actions, restart the task or expand its scope.');
  assert.match(recovery.detail, /^The model ended without an answer or tool call\./);
});

test('the tokens a server discarded are counted only where the count is known', () => {
  const turn = fields => ({ content: '', reasoning: '', toolCalls: [], promptTokens: 100, completionTokens: 0, generatedChars: 0, finishReason: 'stop', servedModel: 'm', ...fields });
  const own = { endpoint: { type: 'openai', baseUrl: 'http://127.0.0.1:8888/v1' }, model: 'GLM-5.3-Flash-EXL3' };
  const discardedOutputTokens = (result, served = own) => counted(result, served);
  // Only a server of one's own counts what its response shows: a hosted model's usage can hold thinking it never returns.
  for (const served of [{ endpoint: { type: 'anthropic', baseUrl: 'https://api.anthropic.com' }, model: 'claude' },
    { endpoint: { type: 'openai', baseUrl: 'https://api.openai.com/v1' }, model: 'gpt-5' }, { endpoint: { type: 'openai', baseUrl: 'https://ollama.com/v1' }, model: 'glm-5.3-flash' }]) {
    assert.equal(discardedOutputTokens(turn({ completionTokens: 226 }), served), 0, served.endpoint.baseUrl);
  }
  assert.equal(discardedOutputTokens(turn({ completionTokens: 226 })), 226, 'no thinking: every generated token is unaccounted for');
  assert.equal(discardedOutputTokens(turn({ completionTokens: 61, reasoning: 'Thinking.', telemetry: { source: 'openai', reasoningTokens: 56 } })), 5);
  assert.equal(discardedOutputTokens(turn({ completionTokens: 61, reasoning: 'Thinking.' })), 0, 'thinking the server did not count');
  assert.equal(discardedOutputTokens(turn({ completionTokens: 61, reasoning: 'Thinking.', telemetry: { source: 'llama.cpp', reasoningTokens: 58 } })), 0,
    "llama.cpp's thinking count is the app's estimate");
  assert.equal(discardedOutputTokens(turn({ completionTokens: 56, reasoning: 'Thinking.', telemetry: { source: 'openai', reasoningTokens: 61 } })), 0);
  // Text that came back accounts for at most one token a byte: the rest was generated and not returned.
  assert.equal(discardedOutputTokens(turn({ completionTokens: 20, content: ' \n' })), 18);
  assert.equal(discardedOutputTokens(turn({ completionTokens: 297, content: 'I will check it with a script.' })), 267);
  assert.equal(discardedOutputTokens(turn({ completionTokens: 12, content: 'Saved sample.txt and read back saved.' })), 0, 'an answer');
  assert.equal(discardedOutputTokens(turn({ completionTokens: 5, content: 'ěščřž' })), 0, 'bytes, not characters');
  assert.equal(discardedOutputTokens(turn({ completionTokens: 20, toolCalls: [{ id: 'call', type: 'function', function: { name: 'read_file', arguments: '{}' } }] })), 0);
  assert.equal(discardedOutputTokens(turn({})), 0);
  assert.equal(DISCARDED_OUTPUT_FROM, 4, 'an end marker and a line break or two are not a call');
  assert.equal(DISCARDED_AFTER_TEXT_FROM, 64);
});

/** Text, then a normal stop whose usage counts `tokens` generated ones: more than the text accounts for. */
function said(response, text, tokens) {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\r\n\r\n`);
  response.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }],
    usage: { prompt_tokens: 100, completion_tokens: tokens, completion_tokens_details: { reasoning_tokens: 0 } } })}\r\n\r\ndata: [DONE]`);
}

// The owner's chat of 2026-12-06: "I will check it with a script", then a call to a tool the bot is not given, which the
// server dropped. The sentence came back alone and read as the whole answer.
test('text followed by a call the server dropped is not the answer: the model is told once, with the tools it is offered', async () => {
  let offered;
  const f = await setup((body, response, count) => {
    if (count === 1) { offered = body.tools.map(tool => tool.function.name); return said(response, 'I will check it with a script.', 297); }
    assert.equal(JSON.parse(recoveryNote(body.messages, 'recover_stream')).instruction, discardedOutputHint(offered));
    // The model reads what it said, then that what followed did not run.
    const announced = body.messages.findIndex(message => message.role === 'assistant' && message.content === 'I will check it with a script.');
    assert.ok(announced > 0 && body.messages[announced + 1].content.endsWith(recoveryNote(body.messages, 'recover_stream')));
    reply(response, { content: 'I am not given a tool that runs a script, so the count stays unverified.' });
  });
  const result = await f.run();
  assert.equal(result.status, 'completed'); assert.equal(f.provider.requests.length, 2);
  const rows = listMessages(f.conversation.id);
  const [recovery] = rows.filter(row => row.name === 'recover_stream');
  assert.deepEqual(JSON.parse(recovery.content), { interrupted: false, discarded: true, incompleteCallsExecuted: false, instruction: discardedOutputHint(offered) });
  assert.match(recovery.detail, /^The model generated 267 tokens that the server returned neither as text nor as a call to an offered tool: /);
  const rejected = rows.find(row => row.role === 'assistant' && row.state === 'rejected');
  assert.equal(rejected.content, 'I will check it with a script.', 'the record keeps what the model said');
  assert.equal(rows.at(-1).content, 'I am not given a tool that runs a script, so the count stays unverified.');
});

test('a second such response in a row is not recovered again: its text stands as the answer', async () => {
  const f = await setup((_body, response) => said(response, 'I will check it with a script.', 297));
  const result = await f.run();
  assert.equal(result.status, 'completed'); assert.equal(f.provider.requests.length, 2);
  assert.equal(listMessages(f.conversation.id).filter(row => row.name === 'recover_stream').length, 1);
});

test('an answer whose tokens its text accounts for is an answer', async () => {
  const f = await setup((_body, response) => said(response, 'Nothing needed saving: sample.txt already holds the word saved.', 24));
  const result = await f.run();
  assert.equal(result.status, 'completed'); assert.equal(f.provider.requests.length, 1);
  assert.equal(listMessages(f.conversation.id).some(row => row.name === 'recover_stream'), false);
});
