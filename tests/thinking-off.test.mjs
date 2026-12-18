import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { completeText, streamTurn } from '../lib/models/provider.ts';
import { inferenceAdmissionSnapshot } from '../lib/models/inferenceAdmission.ts';
import { clearModelContextCache } from '../lib/models/modelContext.ts';
import { offWithEffort, rememberTemplate } from '../lib/models/reasoning.ts';
import { templateReasoning } from '../lib/models/templateReasoning.ts';
import { closeDb } from '../lib/storage/db.ts';
import { QWEN38_TEMPLATE } from './fixtures/chat-templates.mjs';
import { fakeProvider, reply, tempWorkspace } from './helpers.mjs';

// What llama-server (b12774) answered for Inkling 2 under NVIDIA PAIR on 2026-12-02 when thinking was switched off and no
// effort named, and when the effort was one the server itself refuses. Asked of /apply-template; nothing was generated.
const NO_EFFORT = { error: { code: 500, type: 'server_error', message: '------------\nWhile executing CallExpression at line 3428, column 28 in source:\n'
  + "...ason_mods %}\n        {{- raise_exception('Unexpected reasoning effort ' ~ reason...\n                           ^\n"
  + 'Error: Jinja Exception: Unexpected reasoning effort . Supported types are .' } };

const cleanup = [], env = { ...process.env };
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  clearModelContextCache(); closeDb();
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
  assert.deepEqual(inferenceAdmissionSnapshot(), [], 'Every request releases its permit');
});

/** A model whose template takes Off only with an effort from `accepts`; `accepts` empty: it cannot be switched off at all. */
async function inkling(accepts = ['off', 'low', 'medium', 'high', 'xhigh']) {
  const server = await fakeProvider((body, response) => {
    const off = body.chat_template_kwargs?.enable_thinking === false || body.reasoning_effort === 'none';
    if (off && !accepts.includes(body.reasoning_effort)) { response.writeHead(500, { 'content-type': 'application/json' }); return response.end(JSON.stringify(NO_EFFORT)); }
    if (body.stream) return reply(response, { content: 'ok' });
    response.end(JSON.stringify({ choices: [{ message: { content: 'A title' }, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 2 } }));
  });
  cleanup.push(() => server.close());
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  process.env.SPARK_LOG_DIR = join(temp.path, 'logs');
  delete process.env.SPARK_LOG_LEVEL;
  const events = name => readFileSync(join(temp.path, 'logs', 'spark-chat.log'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => row.event === name);
  return { server, events, endpoint: { id: 'pair', label: 'NVIDIA PAIR', baseUrl: server.url, type: 'openai', apiKey: 'not-needed' } };
}
const sent = body => [body.chat_template_kwargs?.enable_thinking, body.reasoning_effort];

test('a template that takes Off only with an effort gets the request again with the lowest one, and remembers it for the model', async () => {
  const { server, events, endpoint } = await inkling();
  // A title, a lesson, a task-routing question: completeText switches thinking off.
  assert.equal(await completeText(endpoint, 'inkling', 'Name the chat.', 'A chat about tea.'), 'A title');
  assert.deepEqual(server.requests.map(sent), [[false, undefined], [false, 'low']], 'the switch stays off; the effort is added');
  assert.deepEqual(events('provider.rejected').map(row => [row.status, row.kind]), [[500, 'thinkingOff']]);
  assert.match(events('provider.rejected')[0].said, /Unexpected reasoning effort/);
  assert.deepEqual(events('provider.fallback').map(row => row.kind), ['thinkingOff']);
  // The next request to this model is right the first time, a run with Reasoning off included.
  assert.equal(await completeText(endpoint, 'inkling', 'Name the chat.', 'A chat about coffee.'), 'A title');
  const turn = { endpoint, model: 'inkling', maxTokens: 64, temperature: 0, enableThinking: false, reasoningChoice: 'off', reasoningSource: 'bot' };
  assert.equal((await streamTurn([{ role: 'user', content: 'Hi.' }], turn, { onDelta() {}, onThinking() {}, useTools: false })).content, 'ok');
  assert.deepEqual(server.requests.slice(2).map(sent), [[false, 'low'], [false, 'low']]);
  // Another model on the same server is not assumed to need it, and a request that thinks is unchanged.
  assert.equal(await completeText(endpoint, 'other-model', 'Name the chat.', 'A chat about milk.'), 'A title');
  assert.deepEqual(sent(server.requests.at(-1)), [false, 'low'], 'this fixture rejects every model alike, so the other one learned it by itself');
  assert.equal(events('provider.fallback').length, 2);
  assert.equal((await streamTurn([{ role: 'user', content: 'Hi.' }], { ...turn, enableThinking: true, reasoningChoice: 'on' }, { onDelta() {}, onThinking() {}, useTools: false })).content, 'ok');
  assert.deepEqual(sent(server.requests.at(-1)), [true, undefined]);
});

/** A server that goes on thinking with the switch off unless an effort is named: `thinks` tokens, and nothing said when they fill the limit. */
async function thinker(thinks = 240) {
  const server = await fakeProvider((body, response) => {
    const low = body.reasoning_effort === 'low', spent = low ? 20 : thinks, cut = !low && spent >= body.max_tokens;
    response.end(JSON.stringify({ choices: [{ message: { content: cut ? '' : 'A title' }, finish_reason: cut ? 'length' : 'stop' }],
      usage: { prompt_tokens: 9, completion_tokens: cut ? body.max_tokens : spent + 2, completion_tokens_details: { reasoning_tokens: cut ? body.max_tokens : spent } } }));
  });
  cleanup.push(() => server.close());
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  process.env.SPARK_LOG_DIR = join(temp.path, 'logs');
  delete process.env.SPARK_LOG_LEVEL;
  const events = name => readFileSync(join(temp.path, 'logs', 'spark-chat.log'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => row.event === name);
  return { server, events, endpoint: { id: 'vllm', label: 'vLLM', baseUrl: server.url, type: 'openai', apiKey: 'not-needed' } };
}

// The owner's connection "cloud" on 2026-12-18 (GLM-5.3-Flash behind vLLM): with thinking switched off the model thought
// anyway, and the lesson request after a run was cut at its limit with nothing said eleven times of twelve.
test('a model that thinks with the switch off is asked with the lowest effort from then on; an answer that was cut with nothing said is asked for once more', async () => {
  const { server, events, endpoint } = await thinker();
  // An answer that came whole is kept: no second request, but the model is remembered.
  assert.equal(await completeText(endpoint, 'glm', 'Name the chat.', 'A chat about tea.'), 'A title');
  assert.deepEqual(server.requests.map(sent), [[false, undefined]]);
  assert.deepEqual(events('provider.off_ignored').map(row => [row.model, row.thinkingTokens]), [['glm', 240]]);
  assert.equal(await completeText(endpoint, 'glm', 'Name the chat.', 'A chat about coffee.'), 'A title');
  assert.deepEqual(sent(server.requests.at(-1)), [false, 'low'], 'the switch stays off; the lowest effort goes with it');
  assert.equal(events('provider.off_ignored').length, 1, 'said once for a model');
  // A run with Reasoning off for that model goes out in the same shape, and a request that thinks is unchanged.
  const turn = { endpoint, model: 'glm', maxTokens: 64, temperature: 0, enableThinking: false, reasoningChoice: 'off', reasoningSource: 'bot' };
  await streamTurn([{ role: 'user', content: 'Hi.' }], turn, { onDelta() {}, onThinking() {}, useTools: false }).catch(() => {});
  assert.deepEqual(sent(server.requests.at(-1)), [false, 'low']);
  // Another model's first answer is cut with nothing said: it is asked for once more, with the effort, and that answer is used.
  assert.equal(await completeText(endpoint, 'glm-large', 'Extract the lessons.', 'Evidence.', undefined, 200), 'A title');
  assert.deepEqual(server.requests.slice(-2).map(body => [body.model, ...sent(body)]), [['glm-large', false, undefined], ['glm-large', false, 'low']]);
});

test('a model that does not think with the switch off, or reports no thinking tokens, is asked as before', async () => {
  const { server, events, endpoint } = await thinker(0);
  assert.equal(await completeText(endpoint, 'quiet', 'Name the chat.', 'A chat about tea.'), 'A title');
  assert.equal(await completeText(endpoint, 'quiet', 'Name the chat.', 'A chat about coffee.'), 'A title');
  assert.deepEqual(server.requests.map(sent), [[false, undefined], [false, undefined]]);
  // A handful of tokens is a template's closing tag, not a thought.
  const few = await thinker(8);
  assert.equal(await completeText(few.endpoint, 'brief', 'Name the chat.', 'A chat about tea.'), 'A title');
  assert.equal(await completeText(few.endpoint, 'brief', 'Name the chat.', 'A chat about milk.'), 'A title');
  assert.deepEqual(few.server.requests.map(sent), [[false, undefined], [false, undefined]]);
  // Nothing was reported for either model (the log may not exist at all).
  const reported = () => { try { return events('provider.off_ignored'); } catch { return []; } };
  assert.deepEqual(reported(), []);
});

test('the effort that goes with Off is the lowest one the template names, when the template was read', () => {
  const endpoint = { id: 'pair', label: 'NVIDIA PAIR', baseUrl: 'http://127.0.0.1:1/v1', type: 'openai', apiKey: 'not-needed' };
  const off = { kind: 'template', enable: false };
  assert.deepEqual(offWithEffort(off, { endpoint, model: 'unread' }), { kind: 'template', enable: false, effort: 'low' });
  const named = templateReasoning("{%- if reasoning_effort not in ('xhigh', 'medium', 'high') %}{{ raise_exception('x') }}{%- endif %}{%- if enable_thinking is false %}{%- endif %}");
  assert.deepEqual(offWithEffort(off, { endpoint, model: 'read', template: named }), { kind: 'template', enable: false, effort: 'medium' });
  rememberTemplate(endpoint, 'seen', templateReasoning(QWEN38_TEMPLATE));
  assert.deepEqual(offWithEffort(off, { endpoint, model: 'seen' }), { kind: 'template', enable: false, effort: 'low' });
  rememberTemplate(endpoint, 'seen', undefined);
  // Only Off without an effort is changed.
  for (const wire of [{ kind: 'template', enable: true }, { kind: 'template', enable: false, effort: 'medium' }, { kind: 'effort', value: 'none' }, { kind: 'default' }]) {
    assert.deepEqual(offWithEffort(wire, { endpoint, model: 'unread' }), wire);
  }
});

test('a template that rejects Off with every effort fails after three requests, with the server\'s words', async () => {
  const { server, events, endpoint } = await inkling([]);
  await assert.rejects(completeText(endpoint, 'stubborn', 'Name the chat.', 'A chat about tea.'), /returned 500\.[\s\S]*Unexpected reasoning effort/);
  assert.deepEqual(server.requests.map(sent), [[false, undefined], [false, 'low'], [false, undefined]], 'Off alone, Off with an effort, the effort taken away again');
  assert.deepEqual(events('provider.fallback').map(row => row.kind), ['thinkingOff', 'reasoningEffort']);
});
