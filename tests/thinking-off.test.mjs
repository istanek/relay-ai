import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { completeText, streamTurn } from '../lib/models/provider.ts';
import { inferenceAdmissionSnapshot } from '../lib/models/inferenceAdmission.ts';
import { clearModelContextCache } from '../lib/models/modelContext.ts';
import { offWithEffort, rememberTemplate } from '../lib/models/reasoning.ts';
import { templateReasoning } from '../lib/models/templateReasoning.ts';
import { closeDb, createConversation, finishRun } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { taskContext } from '../lib/team/taskCoordinator.ts';
import { withTaskUsageContext, withTaskUsagePhase } from '../lib/team/taskUsageContext.ts';
import { QWEN38_TEMPLATE } from './fixtures/chat-templates.mjs';
import { fakeProvider, reply, tempWorkspace, useProvider } from './helpers.mjs';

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

/**
 * A server that streams and goes on thinking with the switch off unless the effort is "low", to the response limit and
 * with nothing said, as the brief of 2026-12-20 measured the owner's vLLM. `pieces` of thought go out one by one, so
 * `left()` says whether the app ended a response before the server had sent all of it. `rejectsEffort`: it answers
 * `status` to any effort, as a template that names none.
 */
async function streamingThinker({ pieces = 60, rejectsEffort = false, status = 400, answer = { content: 'ok' } } = {}) {
  const leftEarly = [];
  const server = await fakeProvider(async (body, response) => {
    if (rejectsEffort && body.reasoning_effort !== undefined) {
      response.writeHead(status, { 'content-type': 'application/json' });
      // 'silently': the refusal does not name the field, so no fallback of request() knows what to take away.
      return response.end(JSON.stringify({ error: { message: rejectsEffort === 'silently' ? 'invalid request' : 'reasoning_effort is not supported by this model' } }));
    }
    if (body.reasoning_effort === 'low' || body.chat_template_kwargs?.enable_thinking !== false) {
      if (body.stream) return reply(response, answer);
      return response.end(JSON.stringify({ choices: [{ message: { content: answer.content }, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 2 } }));
    }
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    let closed = false, sent = 0;
    response.on('close', () => { closed = true; });
    for (; sent < pieces && !closed; sent++) {
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'Weighing it. ' } }] })}\n\n`);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    leftEarly.push(sent < pieces);
    if (!closed) response.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'length' }], usage: { prompt_tokens: 9, completion_tokens: body.max_tokens } })}\n\ndata: [DONE]`);
  });
  cleanup.push(() => server.close());
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  process.env.SPARK_LOG_DIR = join(temp.path, 'logs');
  delete process.env.SPARK_LOG_LEVEL;
  const events = name => { try { return readFileSync(join(temp.path, 'logs', 'spark-chat.log'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => row.event === name); } catch { return []; } };
  // The server notices a closed connection at its next piece, which may be after the app has its second answer.
  const left = async () => { for (let i = 0; i < 400 && !leftEarly.length; i++) await new Promise(resolve => setTimeout(resolve, 5)); return leftEarly; };
  return { server, events, left, endpoint: { id: 'vllm', label: 'vLLM', baseUrl: server.url, type: 'openai', apiKey: 'not-needed' } };
}
const stream = (turn, thoughts = []) => streamTurn([{ role: 'user', content: 'Hi.' }], turn, { onDelta() {}, onThinking: text => thoughts.push(text), useTools: false });

// Terminal-Bench, 2026-12-20 (GLM-5.3-Flash behind vLLM as an "openai" connection): the output-limit recovery switched
// thinking off, the server thought another 16,380 tokens, and the run ended budget_exhausted. Nothing but a title or a
// lesson (completeText above) had ever found out that this server ignores the switch, and that run had asked for neither.
test('a streamed request with the switch off to a model that thinks anyway is ended at its first thought and asked once more with the lowest effort', async () => {
  const { server, events, left, endpoint } = await streamingThinker();
  const turn = { endpoint, model: 'glm', maxTokens: 64, temperature: 0, enableThinking: false, reasoningChoice: 'off', reasoningSource: 'bot' };
  const thoughts = [], result = await stream(turn, thoughts);
  assert.equal(result.content, 'ok'); assert.equal(result.finishReason, 'stop');
  assert.deepEqual(server.requests.map(sent), [[false, undefined], [false, 'low']], 'the switch stays off; the lowest effort goes with it');
  assert.deepEqual(await left(), [true], 'the first response was left while the server was still thinking');
  assert.equal(result.reasoning, '', 'the answer is the second request\'s own');
  assert.ok(thoughts.join('').length < 200, 'only the first words of thought were passed on');
  assert.deepEqual(events('provider.off_ignored').map(row => [row.model, row.streamed]), [['glm', true]]);
  assert.equal(result.telemetry.attempts, 2);
  // The model is remembered: its next streamed request and its next title go out in that shape at once.
  assert.equal((await stream(turn)).content, 'ok');
  assert.equal(await completeText(endpoint, 'glm', 'Name the chat.', 'A chat about tea.'), 'ok');
  assert.deepEqual(server.requests.slice(2).map(sent), [[false, 'low'], [false, 'low']]);
  assert.equal(events('provider.off_ignored').length, 1, 'said once for a model');
  // Another model on that server is found out by itself, and a request that thinks is not watched.
  assert.equal((await stream({ ...turn, model: 'glm-large' })).content, 'ok');
  assert.deepEqual(server.requests.slice(-2).map(body => [body.model, ...sent(body)]), [['glm-large', false, undefined], ['glm-large', false, 'low']]);
  assert.equal((await stream({ ...turn, enableThinking: true, reasoningChoice: 'on' })).content, 'ok');
  assert.deepEqual(sent(server.requests.at(-1)), [true, undefined]);
});

test('a streamed answer with the switch off that does not think, thinks a few words or thinks after it began to answer is read to its end', async () => {
  for (const answer of [{ content: 'ok' }, { content: 'ok', thinking: 'A short note. ' }, { content: 'ok', thinking: 'Thinking once the answer has begun. '.repeat(20) },
    { calls: [{ name: 'list_files', args: { path: '.' } }], thinking: 'Thinking beside a call. '.repeat(20) }]) {
    // This server honours the switch: it never reaches its thinking branch, and what it answers is `answer`.
    const server = await fakeProvider((body, response) => reply(response, answer));
    cleanup.push(() => server.close());
    const endpoint = { id: 'quiet', label: 'Quiet', baseUrl: server.url, type: 'openai', apiKey: 'not-needed' };
    const turn = { endpoint, model: 'quiet', maxTokens: 64, temperature: 0, enableThinking: false, reasoningChoice: 'off', reasoningSource: 'bot' };
    const result = await stream(turn);
    assert.equal(result.reasoning, answer.thinking ?? '');
    assert.deepEqual(server.requests.map(sent), [[false, undefined]], JSON.stringify(answer).slice(0, 60));
    assert.equal((await stream(turn)).reasoning, answer.thinking ?? '');
    assert.deepEqual(server.requests.map(sent), [[false, undefined], [false, undefined]]);
  }
});

test('a server that thinks with the switch off and rejects every effort is asked three times, not for ever', async () => {
  const { server, events, endpoint } = await streamingThinker({ pieces: 12, rejectsEffort: true });
  const turn = { endpoint, model: 'stubborn', maxTokens: 64, temperature: 0, enableThinking: false, reasoningChoice: 'off', reasoningSource: 'bot' };
  const result = await stream(turn);
  assert.equal(result.finishReason, 'length'); assert.equal(result.content, '');
  assert.deepEqual(server.requests.map(sent), [[false, undefined], [false, 'low'], [false, undefined]], 'Off alone, Off with an effort, the effort taken away again');
  assert.deepEqual(events('provider.fallback').map(row => row.kind), ['reasoningEffort']);
  assert.equal(result.reasoning, 'Weighing it. '.repeat(12), 'the third answer is read whole, as before');
});

// The independent readings of 2026-12-20: asking again costs requests of the task's allowance, two when the server
// refuses the effort. With fewer left, a request was refused after the response had been ended, and the run ended with
// nothing, where the same response read to its end may still have answered.
test('a watched request is ended and asked again only while the task has two requests to spare beyond its closing turn', async () => {
  const { server, events, endpoint } = await streamingThinker({ pieces: 12 });
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  const run = cap => {
    useProvider(server.url, { SPARK_TASK_MAX_ROUNDS: String(cap), AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent') });
    const entry = beginRun(createConversation(`Allowance of ${cap}`, 'spark').id, temp.path, 'test', 'test-model');
    cleanup.push(() => { finishRun(entry.run.id, 'stopped'); entry.dispose(); });
    return entry.run.id;
  };
  const turn = model => ({ endpoint, model, maxTokens: 64, temperature: 0, enableThinking: false, reasoningChoice: 'off', reasoningSource: 'bot' });
  // Two requests: the working one and the one the closing turn needs. The response is read to its end.
  const tight = run(2);
  const read = await withTaskUsageContext(tight, () => stream(turn('tight')), true);
  assert.equal(read.finishReason, 'length'); assert.equal(read.reasoning, 'Weighing it. '.repeat(12));
  assert.deepEqual(server.requests.map(sent), [[false, undefined]]);
  assert.equal(taskContext(tight).roundsRemaining, 1, 'the closing turn still has its request');
  assert.deepEqual(events('provider.off_ignored').map(row => [row.model, row.askedAgain]), [['tight', false]]);
  // The model is not remembered by a response that was not asked again: the closing turn goes out as before the watch
  // and is read to its end too, so a server that refuses the effort is never sent one by a turn with no request to lose.
  const closing = await withTaskUsageContext(tight, () => withTaskUsagePhase('closing_summary', () => stream(turn('tight'))), true);
  assert.equal(closing.finishReason, 'length'); assert.deepEqual(sent(server.requests.at(-1)), [false, undefined]);
  assert.equal(taskContext(tight).roundsRemaining, 0);
  // Three requests: one to spare is not enough, since a refused effort would cost a second.
  const short = run(3);
  const whole = await withTaskUsageContext(short, () => stream(turn('tight')), true);
  assert.equal(whole.finishReason, 'length'); assert.deepEqual(sent(server.requests.at(-1)), [false, undefined]);
  assert.equal(taskContext(short).roundsRemaining, 2);
  assert.deepEqual(events('provider.off_ignored').map(row => row.askedAgain), [false, false, false]);
  // Four requests: the request is ended and asked again, and the closing turn keeps its own. A request with room
  // finds out the model that the ones above left as it was.
  const spare = run(4);
  const asked = await withTaskUsageContext(spare, () => stream(turn('tight')), true);
  assert.equal(asked.content, 'ok');
  assert.deepEqual(server.requests.slice(-2).map(sent), [[false, undefined], [false, 'low']]);
  assert.equal(taskContext(spare).roundsRemaining, 2);
  assert.deepEqual(events('provider.off_ignored').at(-1).askedAgain, true);
  // A closing turn with nothing after it is not ended either: its one request is the answer.
  const last = run(1);
  const only = await withTaskUsageContext(last, () => withTaskUsagePhase('closing_summary', () => stream(turn('last'))), true);
  assert.equal(only.finishReason, 'length'); assert.deepEqual(server.requests.at(-1).model, 'last');
  assert.equal(server.requests.filter(body => body.model === 'last').length, 1);
});

// The second reading of 2026-12-20: with four requests the run below keeps its closing turn whichever way the server
// refuses the effort. With three it was refused its third request after the response had been ended.
test('a server that refuses the effort leaves the task its closing turn, whether it names the field or not', async () => {
  for (const rejectsEffort of [true, 'silently']) {
    const { server, endpoint } = await streamingThinker({ pieces: 12, rejectsEffort });
    const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
    useProvider(server.url, { SPARK_TASK_MAX_ROUNDS: '4', AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent') });
    const entry = beginRun(createConversation(`Refused ${rejectsEffort}`, 'spark').id, temp.path, 'test', 'test-model');
    cleanup.push(() => { finishRun(entry.run.id, 'stopped'); entry.dispose(); });
    const turn = { endpoint, model: `refuses-${rejectsEffort}`, maxTokens: 64, temperature: 0, enableThinking: false, reasoningChoice: 'off', reasoningSource: 'bot' };
    const result = await withTaskUsageContext(entry.run.id, () => stream(turn), true);
    assert.equal(result.finishReason, 'length'); assert.equal(result.reasoning, 'Weighing it. '.repeat(12));
    assert.deepEqual(server.requests.map(sent), [[false, undefined], [false, 'low'], [false, undefined]]);
    assert.equal(taskContext(entry.run.id).roundsRemaining, 1, 'the closing turn still has its request');
    for (const close of cleanup.splice(0).reverse()) await close();
    closeDb();
  }
});

test('a server that refuses the effort beside the switch without saying why is asked a third time with the switch alone, and so from then on', async () => {
  for (const status of [400, 422, 500]) {
    const { server, events, endpoint } = await streamingThinker({ pieces: 12, rejectsEffort: 'silently', status });
    const turn = { endpoint, model: `opaque-${status}`, maxTokens: 64, temperature: 0, enableThinking: false, reasoningChoice: 'off', reasoningSource: 'bot' };
    const result = await stream(turn);
    assert.equal(result.finishReason, 'length'); assert.equal(result.reasoning, 'Weighing it. '.repeat(12), 'the third answer is read whole');
    assert.deepEqual(server.requests.map(sent), [[false, undefined], [false, 'low'], [false, undefined]], String(status));
    assert.deepEqual(events('provider.fallback').map(row => row.kind), ['offWithEffortRefused']);
    // Not the model's shape for the life of the process: the next request is read to its end, as before the watch.
    const next = await stream(turn);
    assert.equal(next.finishReason, 'length'); assert.equal(next.reasoning, 'Weighing it. '.repeat(12));
    assert.deepEqual(server.requests.slice(3).map(sent), [[false, undefined]]);
    assert.equal(events('provider.off_ignored').length, 1);
  }
});

// A refusal that is not about the request's shape says nothing about the effort. Taken as one, a single refused
// credential or rate limit took the effort from every request of the model until the app was started again.
test('a refusal of the request asked again that is not about its shape stands as the error and teaches nothing about the effort', async () => {
  const { server, events, endpoint } = await streamingThinker({ pieces: 12, rejectsEffort: 'silently', status: 401 });
  const turn = { endpoint, model: 'unauthorised', maxTokens: 64, temperature: 0, enableThinking: false, reasoningChoice: 'off', reasoningSource: 'bot' };
  await assert.rejects(stream(turn), /returned 401\. /);
  assert.deepEqual(server.requests.map(sent), [[false, undefined], [false, 'low']]);
  assert.deepEqual(events('provider.fallback'), []);
  // The model is still one that needs the effort beside the switch: its next request goes out so.
  await assert.rejects(stream(turn), /returned 401\. /);
  assert.deepEqual(sent(server.requests.at(-1)), [false, 'low']);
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
