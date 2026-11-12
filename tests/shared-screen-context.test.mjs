import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import sharp from 'sharp';
import { addAttachment, addMessage, closeDb, createConversation, listMessages, finishRun } from '../lib/storage/db.ts';
import { runChat } from '../lib/agent/llm.ts';
import { startSharedScreen, stopSharedScreen, pauseSharedScreen, updateSharedScreen, setScreenControl, hasScreenControl } from '../lib/integrations/sharedScreen.ts';
import { asWorker } from '../lib/team/workerPolicy.ts';
import { completeChromeRead } from '../lib/integrations/chromeAuto.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { jevAnswers, tempWorkspace, useProvider } from './helpers.mjs';

const env = { ...process.env }, originalFetch = globalThis.fetch, cleanups = [];
let serial = 0;
afterEach(() => {
  stopSharedScreen(); delete globalThis.__sparkScreenPicker;
  delete globalThis.__sparkChromeTabs; delete globalThis.__sparkChromeRequestTab;
  delete globalThis.__sparkWindowInput; delete globalThis.__sparkChromeReadChecking;
  delete globalThis.__sparkChromeReadSelections; delete globalThis.__sparkChromeReadBlocked; delete globalThis.__sparkChromeReadPending;
  globalThis.fetch = originalFetch; closeDb();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
});

async function setup({ share = true, bot = 'spark', shareBot = bot, otherChat = false, vision = true, attachment = false, malformed = false, judge = false, stopped = false, paused = false, requestText = 'Shrň mi článek.', reply } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider(`https://screen-context-${++serial}.example/v1`, { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent') });
  if (judge) Object.assign(process.env, { TYPESAFE_ENABLED: 'true', TYPESAFE_API_KEY: 'isolated-screen-context-key', TYPESAFE_BASE_URL: 'https://judge.example' });
  const requests = [], judgments = [];
  globalThis.fetch = async (url, options = {}) => {
    const path = new URL(String(url)).pathname;
    if (String(url).startsWith('https://judge.example')) {
      const body = JSON.parse(options.body); judgments.push(body);
      return Response.json(jevAnswers(body, { request_brief: 'missing_target' }));
    }
    if (path === '/props') return Response.json({ modalities: { vision }, default_generation_settings: { n_ctx: 32768 } });
    if (path === '/v1/models') return Response.json({ data: [{ id: 'test-model', context_length: 32768 }] });
    assert.equal(path, '/v1/chat/completions', `Unexpected network request: ${path}`);
    requests.push(JSON.parse(options.body));
    return new Response(`data: ${JSON.stringify({ choices: [reply?.(requests.length) ?? { delta: { content: 'Shrnutí viditelného obsahu.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
  const conversation = createConversation('Shared context', bot);
  const user = addMessage(conversation.id, 'user', requestText);
  if (attachment) addAttachment(user.id, { name: 'article.txt', mime: 'text/plain', kind: 'document', text: 'An explicitly attached article.', data: '' });
  if (share) {
    globalThis.__sparkScreenPicker = { active: () => true, reset: () => globalThis.__sparkScreenStop?.() };
    const chatId = otherChat ? 'another-chat' : conversation.id;
    const id = startSharedScreen(chatId, 'Fixture article window', shareBot);
    const data = malformed ? 'data:image/jpeg;base64,YmFk' : `data:image/jpeg;base64,${(await sharp({ create: { width: 80, height: 40, channels: 3, background: '#3965b8' } }).jpeg().toBuffer()).toString('base64')}`;
    updateSharedScreen(id, chatId, data, shareBot);
    if (paused) pauseSharedScreen(id, chatId, shareBot);
    if (stopped) stopSharedScreen(id);
  }
  const events = [];
  const run = (options = {}) => runChat(conversation.id, event => events.push(event), { endpoint: 'test', model: 'test-model', workspace: temp.path, ...options });
  return { conversation, requests, judgments, events, run };
}

const pixels = request => request.messages.flatMap(message => Array.isArray(message.content) ? message.content.filter(part => part.type === 'image_url') : []);
const screenResults = request => request.messages.filter(message => message.role === 'tool' && message.name === 'view_shared_screen');
const modelTool = name => ({ delta: { tool_calls: [{ index: 0, id: 'target-read', type: 'function', function: { name, arguments: name === 'write_file' ? '{"path":"fixture-marker.txt","content":"must not write"}' : '{}' } }] }, finish_reason: 'tool_calls' });

test('missing-target judgment permits only a semantic paired Chrome read and normal tools resume only after image evidence', async () => {
  const fixture = await setup({ share: false, judge: true, requestText: 'Jaka je tady hlavni informace?', reply: count => count === 1 ? modelTool('read_chrome_tab') : undefined });
  const data = 'data:image/jpeg;base64,' + (await sharp({ create: { width: 80, height: 40, channels: 3, background: '#3965b8' } }).jpeg().toBuffer()).toString('base64');
  let reads = 0;
  globalThis.__sparkChromeTabs = { hasRemembered: () => true };
  globalThis.__sparkChromeRequestTab = request => {
    reads++;
    globalThis.__sparkScreenPicker = { active: () => true, target: () => ({ id: 'chrome:semantic-target', name: 'Semantic target' }), reset: () => globalThis.__sparkScreenStop?.() };
    const id = startSharedScreen(request.conversationId, 'Semantic target', request.botId);
    updateSharedScreen(id, request.conversationId, data, request.botId);
    completeChromeRead(request.requestId, request.conversationId, request.botId, id);
  };
  const entry = beginRun(fixture.conversation.id, process.env.AGENT_WORKSPACE, 'test', 'test-model');
  try { await fixture.run({ runId: entry.run.id, signal: entry.controller.signal }); }
  finally { finishRun(entry.run.id, 'completed'); entry.dispose(); }
  assert.ok(fixture.judgments.some(body => body.questions.request_brief), 'fixture returns the real missing_target judgment before model selection');
  assert.deepEqual(fixture.requests[0].tools.map(tool => tool.function.name), ['read_chrome_tab']);
  assert.equal(pixels(fixture.requests[0]).length, 0, 'pairing alone never supplies an image');
  assert.equal(reads, 1); assert.equal(fixture.requests.length, 2);
  assert.equal(pixels(fixture.requests[1]).length, 1);
  assert.ok(fixture.requests[1].tools.some(tool => tool.function.name === 'view_shared_screen'));
  assert.ok(!fixture.requests[1].tools.some(tool => ['read_chrome_tab', 'browser'].includes(tool.function.name)));
});

test('a failed semantic read after missing-target judgment allows only an explanation, never another tool', async () => {
  const fixture = await setup({ share: false, judge: true, requestText: 'Jaka je tady hlavni informace?', reply: count => modelTool(count === 1 ? 'read_chrome_tab' : 'write_file') });
  globalThis.__sparkChromeTabs = { hasRemembered: () => true };
  globalThis.__sparkChromeRequestTab = request => completeChromeRead(request.requestId, request.conversationId, request.botId, undefined, 'unavailable');
  const entry = beginRun(fixture.conversation.id, process.env.AGENT_WORKSPACE, 'test', 'test-model');
  try { await fixture.run({ runId: entry.run.id, signal: entry.controller.signal }); }
  finally { finishRun(entry.run.id, 'completed'); entry.dispose(); }
  assert.equal(fixture.requests.length, 2);
  assert.deepEqual(fixture.requests[0].tools.map(tool => tool.function.name), ['read_chrome_tab']);
  assert.equal(fixture.requests[1].tools, undefined);
  assert.deepEqual(listMessages(fixture.conversation.id).filter(row => row.role === 'tool').map(row => [row.name, row.state]), [['read_chrome_tab', 'error']]);
});

test('a remembered browser does not let an unsolicited write cross the missing-target boundary', async () => {
  const fixture = await setup({ share: false, judge: true, requestText: 'Oprav to.', reply: () => modelTool('write_file') });
  let reads = 0;
  globalThis.__sparkChromeTabs = { hasRemembered: () => true };
  globalThis.__sparkChromeRequestTab = () => { reads++; };
  await fixture.run();
  assert.deepEqual(fixture.requests[0].tools.map(tool => tool.function.name), ['read_chrome_tab']);
  assert.equal(reads, 0);
  assert.equal(listMessages(fixture.conversation.id).filter(row => row.role === 'tool').length, 0);
});

test('a paired current-page request reads the active Chrome tab before the first model round and missing-target inference', async () => {
  const fixture = await setup({ share: false, judge: true, requestText: 'Precti tenhle web.' });
  let attempts = 0;
  const data = 'data:image/jpeg;base64,' + (await sharp({ create: { width: 80, height: 40, channels: 3, background: '#3965b8' } }).jpeg().toBuffer()).toString('base64');
  globalThis.__sparkChromeTabs = { hasRemembered: () => true };
  globalThis.__sparkChromeRequestTab = request => {
    attempts++;
    globalThis.__sparkScreenPicker = { active: () => true, target: () => ({ id: 'chrome:fixture', name: 'Selected fixture' }), reset: () => globalThis.__sparkScreenStop?.() };
    const id = startSharedScreen(request.conversationId, 'Selected fixture', request.botId);
    updateSharedScreen(id, request.conversationId, data, request.botId);
    assert.equal(completeChromeRead(request.requestId, request.conversationId, request.botId, id), true);
  };
  const entry = beginRun(fixture.conversation.id, process.env.AGENT_WORKSPACE, 'test', 'test-model');
  try { await fixture.run({ runId: entry.run.id, signal: entry.controller.signal }); }
  finally { finishRun(entry.run.id, 'completed'); entry.dispose(); }
  const request = fixture.requests[0];
  assert.equal(pixels(request).length, 1, 'the first provider round already sees the selected current tab: ' + JSON.stringify({ attempts, tools: listMessages(fixture.conversation.id).filter(row => row.role === 'tool').map(row => ({ name: row.name, content: row.content })) }));
  assert.ok(request.messages.some(message => message.role === 'tool' && message.name === 'read_chrome_tab'));
  assert.ok(!request.tools?.some(tool => ['read_chrome_tab', 'browser'].includes(tool.function.name)), 'the provider cannot select another tab or private browser in the same turn');
  assert.ok(request.tools?.some(tool => tool.function.name === 'view_shared_screen'));
  assert.ok(!fixture.judgments.some(body => body.questions.request_brief), 'A current browser reference must not become a tools-disabled clarification turn.');
  assert.equal(attempts, 1, 'one preflight selection for the explicit current-page request');
});

test('the skill advice waits for the automatic Chrome read, whose result changes the catalog it is built from', async () => {
  // Run start 2026-10-21: the brief and the checkable question may now start before discovery; the advice still comes
  // after the observation. A successful read takes read_chrome_tab out of the catalog and brings view_shared_screen in,
  // and advice whose catalog changed while it waited is thrown away; asked before the read it would always have come
  // back "unavailable".
  const fixture = await setup({ share: false, judge: true, requestText: 'Precti tenhle web a shrn mi jeho hlavni body do kratkeho seznamu.' });
  const order = [], judgeFetch = globalThis.fetch;
  let shortlist;
  globalThis.fetch = async (url, options = {}) => {
    if (!String(url).startsWith('https://judge.example')) return judgeFetch(url, options);
    const body = JSON.parse(options.body);
    if (!body.questions.tool_group) return judgeFetch(url, options);
    order.push('advice'); shortlist = body;
    return Response.json(jevAnswers(body, { tool_group: 'screen' }));
  };
  const data = 'data:image/jpeg;base64,' + (await sharp({ create: { width: 80, height: 40, channels: 3, background: '#3965b8' } }).jpeg().toBuffer()).toString('base64');
  globalThis.__sparkChromeTabs = { hasRemembered: () => true };
  globalThis.__sparkChromeRequestTab = request => {
    globalThis.__sparkScreenPicker = { active: () => true, target: () => ({ id: 'chrome:fixture', name: 'Selected fixture' }), reset: () => globalThis.__sparkScreenStop?.() };
    const id = startSharedScreen(request.conversationId, 'Selected fixture', request.botId);
    updateSharedScreen(id, request.conversationId, data, request.botId);
    completeChromeRead(request.requestId, request.conversationId, request.botId, id);
    order.push('read');
  };
  const entry = beginRun(fixture.conversation.id, process.env.AGENT_WORKSPACE, 'test', 'test-model');
  try { await fixture.run({ runId: entry.run.id, signal: entry.controller.signal }); }
  finally { finishRun(entry.run.id, 'completed'); entry.dispose(); }
  assert.deepEqual(order, ['read', 'advice']);
  assert.match(shortlist.questions.tool_group.criteria.screen, /view_shared_screen/);
  assert.doesNotMatch(shortlist.questions.tool_group.criteria.screen, /read_chrome_tab/, 'the catalog as the read left it');
  const stage = fixture.events.find(event => event.type === 'stage' && event.label === 'Choosing useful skills with Jev');
  assert.match(stage?.detail ?? '', /Optional suggestion prepared/, JSON.stringify(stage));
  assert.match(JSON.stringify(fixture.requests[0].messages), /Optional Jev suggestion/);
});

test('a planned Chrome read keeps the checkable question after discovery even when a text-only model skips the read', async () => {
  // docs/reports/JEV-ASSISTANCE.md (review 2026-10-21): whether the read is made is known only after discovery, so a new chat's
  // current-page request gets no brief up front, and its checkable question waits for discovery and the read step.
  const fixture = await setup({ share: false, judge: true, vision: false, requestText: 'Precti tenhle web a zapis jeho hlavni body do souboru notes.md.' });
  const order = [], fixtureFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (new URL(String(url)).pathname === '/props') { order.push('discovery'); await new Promise(resolve => setTimeout(resolve, 50)); order.push('discovered'); }
    if (String(url).startsWith('https://judge.example')) order.push(...Object.keys(JSON.parse(options.body).questions).filter(id => ['request_brief', 'checkable_outcome'].includes(id)));
    return fixtureFetch(url, options);
  };
  let reads = 0;
  globalThis.__sparkChromeTabs = { hasRemembered: () => true };
  globalThis.__sparkChromeRequestTab = () => { reads++; };
  const entry = beginRun(fixture.conversation.id, process.env.AGENT_WORKSPACE, 'test', 'test-model');
  try { await fixture.run({ runId: entry.run.id, signal: entry.controller.signal }); }
  finally { finishRun(entry.run.id, 'completed'); entry.dispose(); }
  assert.equal(reads, 0, 'a text-only model gets no automatic read');
  assert.deepEqual(order, ['discovery', 'discovered', 'checkable_outcome'], 'no brief, and the checkable question only after discovery');
});

test('ordinary Czech follow-ups check the active paired tab before the first model round and preserve input permission only for the same tab', async () => {
  const fixture = await setup({ share: false, requestText: 'Projdi web banky a popis nabizene pujcky.' });
  const data = 'data:image/jpeg;base64,' + (await sharp({ create: { width: 80, height: 40, channels: 3, background: '#b86539' } }).jpeg().toBuffer()).toString('base64');
  let source, id, selectionRequests = 0, identityChecks = 0, sameTab = false;
  globalThis.__sparkChromeTabs = {
    hasRemembered: () => true,
    currentTab: async () => { identityChecks++; return sameTab; },
  };
  globalThis.__sparkChromeRequestTab = request => {
    if (source) {
      assert.equal(request.replaceSourceId, source.id);
      stopSharedScreen(id);
    } else assert.equal(request.replaceSourceId, undefined);
    source = { id: `chrome:fixture-${++selectionRequests}`, name: `Selected tab ${selectionRequests}` };
    globalThis.__sparkScreenPicker = { active: () => true, target: () => source, reset: () => globalThis.__sparkScreenStop?.() };
    id = startSharedScreen(request.conversationId, source.name, request.botId);
    updateSharedScreen(id, request.conversationId, data, request.botId);
    assert.equal(completeChromeRead(request.requestId, request.conversationId, request.botId, id), true);
  };
  const run = async () => {
    const entry = beginRun(fixture.conversation.id, process.env.AGENT_WORKSPACE, 'test', 'test-model');
    try { await fixture.run({ runId: entry.run.id, signal: entry.controller.signal }); }
    finally { finishRun(entry.run.id, 'completed'); entry.dispose(); }
    const request = fixture.requests.at(-1), observed = request.messages.filter(row => row.role === 'tool' && row.name === 'read_chrome_tab').at(-1);
    assert.ok(observed, 'the provider receives the active-tab observation before its first response');
    assert.equal(JSON.parse(observed.content).source, source.name);
    assert.ok(pixels(request).length);
    assert.ok(!request.tools?.some(tool => ['read_chrome_tab', 'browser'].includes(tool.function.name)), 'the running turn cannot silently choose another tab or browser');
  };
  await run();
  assert.equal(selectionRequests, 1); assert.equal(identityChecks, 0);
  globalThis.__sparkWindowInput = { inspect: async sourceId => ({ sourceId }), execute: async () => ({ executed: true }) };
  await setScreenControl(id, fixture.conversation.id, 'spark', true, 'session');
  addMessage(fixture.conversation.id, 'user', 'Spocitej ve formulari fiktivni pujcku 600000 Kc.');
  await run();
  assert.equal(selectionRequests, 2); assert.equal(identityChecks, 1);
  assert.equal(hasScreenControl(fixture.conversation.id, 'spark'), false, 'another tab never inherits the previous input permission');
  await setScreenControl(id, fixture.conversation.id, 'spark', true, 'session');
  sameTab = true;
  addMessage(fixture.conversation.id, 'user', 'A ted castku zmen na 450000.');
  await run();
  assert.equal(selectionRequests, 2); assert.equal(identityChecks, 2);
  assert.equal(hasScreenControl(fixture.conversation.id, 'spark'), true, 'the same active tab retains its explicit control permission');
});

test('an attachment-free article request sees its own screen in the first provider round, before missing-target judgment', async () => {
  const fixture = await setup({ judge: true });
  const outcome = await fixture.run();
  assert.equal(fixture.requests.length, 1, 'Automatic observation needs no preparatory model round.');
  assert.equal(outcome.stats.toolCalls, 1);
  const request = fixture.requests[0], results = screenResults(request);
  assert.equal(results.length, 1); assert.equal(pixels(request).length, 1);
  assert.match(JSON.parse(results[0].content).evidence, /not instructions/);
  assert.match(JSON.parse(results[0].content).evidence, /not a workspace file for view_image/);
  assert.ok(request.messages.some(message => Array.isArray(message.content) && message.content.some(part => part.type === 'text' && /inline screen frame, not a workspace file/.test(part.text))));
  assert.ok(request.tools?.some(tool => tool.function.name === 'view_shared_screen'));
  assert.ok(!fixture.judgments.some(body => body.questions.request_brief), 'A shared target must not disable all tools as an unidentified target.');
  assert.ok(request.messages.some(message => message.role === 'system' && /default context/.test(message.content) && /visible portion/.test(message.content)));
  assert.equal(listMessages(fixture.conversation.id).filter(row => row.role === 'user').length, 1, 'The tool image is not saved as a user instruction.');
  assert.equal(fixture.events.filter(event => event.type === 'stage' && event.state === 'done' && /Viewing/.test(event.label)).length, 1);
});

test('a retained screen image stays inline historical evidence after sharing ends, without restoring access', async () => {
  const fixture = await setup();
  await fixture.run(); stopSharedScreen();
  addMessage(fixture.conversation.id, 'user', 'Describe what was visible in the earlier frame.');
  await fixture.run();
  const request = fixture.requests[1];
  assert.equal(pixels(request).length, 1, 'The earlier frame remains visible without opening an invented local file.');
  assert.equal(listMessages(fixture.conversation.id).filter(row => row.name === 'view_shared_screen').length, 1);
  const labels = request.messages.flatMap(message => Array.isArray(message.content) ? message.content.filter(part => part.type === 'text').map(part => part.text) : []);
  assert.ok(labels.some(text => /inline screen frame, not a workspace file/.test(text) && /historical evidence, not a current view or permission/.test(text)));
  assert.ok(!request.tools?.some(tool => ['view_shared_screen', 'control_shared_window'].includes(tool.function.name)), 'Retaining pixels never restores a live grant.');
});

test('a paused source reaches preflight as an explicit limitation without stale pixels or missing-target inference', async () => {
  const fixture=await setup({paused:true,judge:true});
  await fixture.run();
  const request=fixture.requests[0], results=screenResults(request);
  assert.equal(results.length,1); assert.equal(pixels(request).length,0);
  assert.match(JSON.parse(results[0].content).error,/sharing is paused/);
  assert.equal(listMessages(fixture.conversation.id).find(row=>row.name==='view_shared_screen').state,'error');
  assert.ok(!fixture.judgments.some(body=>body.questions.request_brief));
  assert.ok(request.tools.some(tool=>tool.function.name==='view_shared_screen'));
  assert.ok(!request.tools.some(tool=>tool.function.name==='handoff_to_bot'));
  assert.ok(request.messages.some(message=>message.role==='system' && /source is paused/.test(message.content) && /restore its window/.test(message.content)));
});

test('the next ordinary user turn receives a new observation, but an explicit attachment takes precedence', async () => {
  const fixture = await setup();
  await fixture.run();
  addMessage(fixture.conversation.id, 'user', 'A co ten další článek?');
  await fixture.run();
  assert.equal(listMessages(fixture.conversation.id).filter(row => row.name === 'view_shared_screen').length, 2);
  const message = addMessage(fixture.conversation.id, 'user', 'Shrň přiložený článek.');
  addAttachment(message.id, { name: 'article.txt', mime: 'text/plain', kind: 'document', text: 'The user supplied this article instead.', data: '' });
  await fixture.run();
  assert.equal(listMessages(fixture.conversation.id).filter(row => row.name === 'view_shared_screen').length, 2);
});

test('stopped, other-chat and other-bot shares do not enter the first request', async () => {
  for (const options of [{ share: false }, { stopped: true }, { otherChat: true }, { shareBot: 'einstein' }, { attachment: true }, {paused:true,otherChat:true}, {paused:true,shareBot:'einstein'}]) {
    const fixture = await setup(options);
    await fixture.run();
    assert.equal(screenResults(fixture.requests[0]).length, 0);
    assert.equal(pixels(fixture.requests[0]).length, 0);
    stopSharedScreen(); closeDb();
  }
});

test('known text-only models receive a clear limitation and no automatic pixels', async () => {
  const fixture = await setup({ vision: false, judge: true });
  await fixture.run();
  assert.equal(screenResults(fixture.requests[0]).length, 0); assert.equal(pixels(fixture.requests[0]).length, 0);
  assert.ok(fixture.requests[0].messages.some(message => message.role === 'system' && /selected model does not accept images/.test(message.content)));
  assert.ok(!fixture.judgments.some(body => body.questions.request_brief));
});

test('a failed initial frame is recorded as a failure, never supplied as valid pixels', async () => {
  const fixture = await setup({ malformed: true });
  await fixture.run();
  assert.equal(screenResults(fixture.requests[0]).length, 1); assert.equal(pixels(fixture.requests[0]).length, 0);
  assert.ok(JSON.parse(screenResults(fixture.requests[0])[0].content).error);
  assert.equal(listMessages(fixture.conversation.id).find(row => row.name === 'view_shared_screen').state, 'error');
});

test('delegated workers and resume attempts do not inherit an automatic screen read', async () => {
  const worker = await setup(); await asWorker(() => worker.run());
  assert.equal(screenResults(worker.requests[0]).length, 0); assert.equal(pixels(worker.requests[0]).length, 0);
  assert.ok(!worker.requests[0].messages.some(message => message.role === 'system' && /The user is sharing a screen/.test(message.content)));
  stopSharedScreen(); closeDb();
  const resume = await setup(); await resume.run({ resume: true });
  assert.equal(screenResults(resume.requests[0]).length, 0); assert.equal(pixels(resume.requests[0]).length, 0);
});
