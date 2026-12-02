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
