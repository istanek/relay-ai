import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { addMessage, closeDb, createConversation, db, finishRun } from '../lib/storage/db.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { getBot } from '../lib/team/bots.ts';
import { availableTools } from '../lib/tools/tools.ts';
import { asWorker, asCodingWorker } from '../lib/team/workerPolicy.ts';
import { blockChromeReadAfterInput, canReadChromeTab, chromeReadRequested, completeChromeRead, readChromeTab, refersToCurrentChrome, shouldSelectCurrentChromeTab } from '../lib/integrations/chromeAuto.ts';
import { screenRequest } from '../lib/integrations/screenRoute.ts';
import { startSharedScreen, stopSharedScreen, updateSharedScreen, hasScreenControl, setScreenControl, readSharedScreen, hasSelectedSharedScreen } from '../lib/integrations/sharedScreen.ts';
import { tempWorkspace, useProvider } from './helpers.mjs';

const env = { ...process.env }, cleanups = [];
afterEach(() => {
  stopSharedScreen();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  closeDb();
  for (const key of ['__sparkChromeTabs', '__sparkChromePairState', '__sparkChromeReadPending', '__sparkChromeReadChecking', '__sparkChromeReadBlocked', '__sparkChromeReadSelections', '__sparkChromeRequestTab', '__sparkChromeCancelRequest', '__sparkScreenPicker', '__sparkWindowInput', '__sparkBrowserTargets']) delete globalThis[key];
  for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
  Object.assign(process.env, env);
});
async function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  useProvider('http://127.0.0.1:1/v1', { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent') });
  const bot = getBot('spark'), chat = createConversation('Read current tab', bot.id);
  addMessage(chat.id, 'user', 'Shrn tuhle stranku.');
  const entry = beginRun(chat.id, temp.path, 'test', 'test-model');
  cleanups.push(() => { finishRun(entry.run.id, 'stopped'); entry.dispose(); });
  const source = { id: 'chrome:fixture-tab', name: 'Synthetic article' }, calls = [], canceled = [];
  let state = 'idle';
  const data = `data:image/jpeg;base64,${(await sharp({ create: { width: 40, height: 30, channels: 3, background: '#a7c368' } }).jpeg().toBuffer()).toString('base64')}`;
  const bridge = globalThis.__sparkChromeTabs = {
    hasRemembered: () => true,
    begin: async options => { calls.push(options); state = 'pairing'; return { code: 'fixture', expiresAt: Date.now() + 120000, remembered: true }; },
    status: () => ({ state, ...(state === 'connected' ? { source } : {}) }),
    reset: () => { state = 'idle'; globalThis.__sparkScreenStop?.(); }, active: () => state === 'connected', target: () => state === 'connected' ? source : null,
    capture: async () => ({ data, target: { sourceId: source.id, binding: 'fixture-document' } }),
  };
  globalThis.__sparkScreenPicker = { active: bridge.active, target: bridge.target, reset: bridge.reset, availability: async () => ({ available: state === 'connected' }) };
  globalThis.__sparkChromeRequestTab = request => calls.push(request);
  globalThis.__sparkChromeCancelRequest = request => canceled.push(request);
  const context = { conversationId: chat.id, botId: bot.id, runId: entry.run.id, signal: entry.controller.signal };
  const pair = async request => {
    const scope = { conversationId: request.conversationId, botId: request.botId, pairingId: request.requestId };
    assert.equal((await api({ ...scope, action: 'chromePair', automatic: true })).status, 200);
    state = 'connected';
    const started = await api({ ...scope, action: 'start', source: source.name }); const { id } = await started.json();
    assert.equal((await api({ ...scope, action: 'chromeCapture', id })).status, 200);
    return { id, scope };
  };
  return { bot, chat, entry, source, data, bridge, context, calls, canceled, pair, connect: () => { state = 'connected'; } };
}
function api(body) {
  return screenRequest(new Request('http://localhost:3210/api/screen', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:3210' }, body: JSON.stringify(body) }));
}

test('automatic read waits for the scoped renderer to attach a fresh Chrome frame and starts read-only', async () => {
  const f = await setup();
  const pending = readChromeTab(f.context), request = f.calls[0];
  assert.equal(request.conversationId, f.chat.id); assert.equal(request.botId, f.bot.id);
  assert.equal(completeChromeRead(request.requestId, 'other-chat', f.bot.id, 'other-share'), false);
  assert.equal(completeChromeRead(request.requestId, f.chat.id, 'mia', 'other-share'), false);
  const { id } = await f.pair(request);
  const completed = await api({ action: 'chromeAutoResult', ...request, id });
  assert.equal((await completed.json()).accepted, true);
  const result = await pending;
  assert.equal(result.images.length, 1); assert.equal(result.result.source, f.source.name);
  assert.equal(hasScreenControl(f.chat.id, f.bot.id), false);
  assert.equal(f.calls[1].automatic, true);
  assert.notEqual(f.calls[1].browserOnly, true, 'an automatic read attaches a scoped tab; it is not browser-only pairing');
  assert.equal(completeChromeRead(request.requestId, f.chat.id, f.bot.id, id), false, 'Late acknowledgements never create another share.');
});

test('canceling a read revokes its invitation, rejects late adoption, and permits a later user request', async () => {
  const f = await setup(), cancel = new AbortController();
  const pending = readChromeTab({ ...f.context, signal: cancel.signal });
  const rejection = assert.rejects(pending, /canceled by fixture/), request = f.calls[0];
  await api({ action: 'chromePair', pairingId: request.requestId, ...f.context, automatic: true });
  cancel.abort(new Error('canceled by fixture')); await rejection;
  assert.equal(f.canceled.length, 1); assert.equal(f.bridge.status().state, 'idle');
  assert.equal(completeChromeRead(request.requestId, f.chat.id, f.bot.id, 'late-share'), false);
  assert.equal(canReadChromeTab(f.chat.id, f.bot.id), false, 'No repeated automatic connection in the same user turn.');
  addMessage(f.chat.id, 'user', 'Try reading my current page again.');
  assert.equal(canReadChromeTab(f.chat.id, f.bot.id), true);
});

test('old extension or disabled automatic option gets one explicit manual fallback without retry', async () => {
  const f = await setup(); const pending = readChromeTab(f.context);
  const request = f.calls[0];
  assert.equal(completeChromeRead(request.requestId, f.chat.id, f.bot.id, undefined, 'unavailable'), true);
  await assert.rejects(pending, /automatic tab reading is enabled.*no per-tab Connect or Share action.*Do not retry automatically/);
  assert.equal(canReadChromeTab(f.chat.id, f.bot.id), false);
  await assert.rejects(readChromeTab(f.context), /active interactive bot chat/);
  assert.equal(f.calls.length, 1);
});

test('an unanswered renderer request times out and revokes the exact pending invitation', async t => {
  const f = await setup();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  try {
    const pending = readChromeTab(f.context), request = f.calls[0];
    const rejected = assert.rejects(pending, /Could not read the active Chrome tab/);
    await api({ action: 'chromePair', pairingId: request.requestId, ...f.context, automatic: true });
    assert.equal(f.bridge.status().state, 'pairing');
    t.mock.timers.tick(40001); await rejected;
    assert.equal(f.bridge.status().state, 'idle'); assert.equal(f.canceled[0].requestId, request.requestId);
    assert.equal(canReadChromeTab(f.chat.id, f.bot.id), false);
    assert.equal(completeChromeRead(request.requestId, f.chat.id, f.bot.id, 'late-frame'), false);
  } finally { t.mock.timers.reset(); }
});

test('workers, scheduled chats, other bots, missing pairing and known text-only models do not get automatic read', async () => {
  const f = await setup();
  const offered = supportsImages => availableTools(f.bot, f.chat.id, supportsImages).some(tool => tool.function.name === 'read_chrome_tab');
  assert.equal(offered(true), true); assert.equal(offered(false), false);
  assert.equal(canReadChromeTab(f.chat.id, 'mia'), false);
  await asWorker(async () => assert.equal(offered(true), false));
  await asCodingWorker(async () => assert.equal(offered(true), false));
  f.bridge.hasRemembered = () => false; assert.equal(offered(true), false); f.bridge.hasRemembered = () => true;
  db().prepare("INSERT INTO scheduled_tasks(id,name,prompt,workspace,endpoint,model,next_run,created) VALUES('fixture-schedule','Fixture','Read page','fixture','test','test-model',1,1)").run();
  db().prepare('INSERT INTO scheduled_task_runs VALUES(?,?)').run('fixture-schedule', f.entry.run.id);
  assert.equal(offered(true), false); await assert.rejects(readChromeTab(f.context), /active interactive bot chat/);
  assert.equal(f.calls.length, 0);
});

test('another live source is never replaced, and uncertain input blocks automatic connection for this user turn', async () => {
  const f = await setup(); f.connect();
  const id = startSharedScreen('another-chat', 'Other selected source', f.bot.id);
  updateSharedScreen(id, 'another-chat', f.data, f.bot.id);
  await assert.rejects(readChromeTab(f.context), /No source was replaced/);
  assert.equal(globalThis.__sparkScreenShare.id, id); assert.equal(f.calls.length, 0);
  stopSharedScreen(); blockChromeReadAfterInput(f.chat.id);
  assert.equal(canReadChromeTab(f.chat.id, f.bot.id), false);
});

test('current-page routing recognizes Czech and English references without starting a connection', async () => {
  const f = await setup();
  for (const message of ['Shrň tuhle stránku', 'Přečti tenhle web', 'Shrň tenhle článek', 'Shrň tento článek', 'Projeď ten web', 'Review this page', 'Read the current tab', 'What is open in Chrome?']) {
    assert.equal(refersToCurrentChrome(message), true, message);
    assert.equal(chromeReadRequested(message, f.chat.id, f.bot.id), true, message);
  }
  for (const message of ['Oprav to', 'Research Windows ARM64', 'Create a website', 'What is Chrome?']) assert.equal(refersToCurrentChrome(message), false, message);
  assert.equal(f.calls.length, 0);
});

test('ordinary page and form tasks use the paired browser hint, while research and implementation stay ordinary tasks', async () => {
  const f = await setup();
  for (const message of ['Projdi web banky a popis nabizene pujcky.', 'Spocitej ve formulari fiktivni pujcku.', 'Review the website', 'Fill the amount in the form']) {
    assert.equal(chromeReadRequested(message, f.chat.id, f.bot.id), true, message);
  }
  for (const message of ['Najdi srovnani bankovnich pujcek', 'Spocitej splatku pujcky z castky a uroku', 'Vytvor web banky s formularem', 'Research bank websites']) {
    assert.equal(chromeReadRequested(message, f.chat.id, f.bot.id), false, message);
  }
  f.bridge.hasRemembered = () => false;
  assert.equal(chromeReadRequested('Projdi web banky.', f.chat.id, f.bot.id), false, 'a browser-shaped request does not create pairing permission');
  assert.equal(f.calls.length, 0);
});

test('a new current-page request selects the active paired tab once without carrying its old input grant', async () => {
  const f = await setup(); f.connect();
  const original = startSharedScreen(f.chat.id, f.source.name, f.bot.id);
  updateSharedScreen(original, f.chat.id, f.data, f.bot.id);
  globalThis.__sparkWindowInput = { inspect: async sourceId => ({ sourceId }), execute: async () => ({ executed: true }) };
  await setScreenControl(original, f.chat.id, f.bot.id, true, 'session');
  assert.equal(hasScreenControl(f.chat.id, f.bot.id), true);
  assert.equal(shouldSelectCurrentChromeTab(f.chat.id, f.bot.id), true);
  assert.equal(availableTools(f.bot, f.chat.id, true).some(tool => tool.function.name === 'read_chrome_tab'), true);
  const pending = readChromeTab(f.context), request = f.calls[0];
  assert.equal(request.replaceSourceId, f.source.id);
  assert.equal(shouldSelectCurrentChromeTab(f.chat.id, f.bot.id), false, 'one selection per explicit user turn');
  await assert.rejects(readChromeTab(f.context), /being prepared/, 'parallel tool calls cannot select a second tab');
  // The renderer checks this exact source before stopping it and starting the
  // ordinary scoped automatic handshake. The replacement is a new read-only share.
  stopSharedScreen(original); f.source.id = 'chrome:second-fixture-tab';
  const { id } = await f.pair(request);
  assert.equal(completeChromeRead(request.requestId, f.chat.id, f.bot.id, id), true);
  await pending;
  assert.equal(hasScreenControl(f.chat.id, f.bot.id), false);
  const events = f.calls.length;
  await readChromeTab(f.context);
  assert.equal(f.calls.length, events, 'same turn keeps selected tab');
  assert.equal(availableTools(f.bot, f.chat.id, true).some(tool => tool.function.name === 'read_chrome_tab'), false);
  await setScreenControl(id, f.chat.id, f.bot.id, true, 'session');
  let identityChecks = 0;
  f.bridge.currentTab = async () => { identityChecks++; return true; };
  addMessage(f.chat.id, 'user', 'Change the amount to 450000.');
  assert.equal(shouldSelectCurrentChromeTab(f.chat.id, f.bot.id), true, 'a new turn checks the active Chrome tab without particular words');
  await readChromeTab(f.context);
  assert.equal(identityChecks, 1);
  assert.equal(f.calls.length, events, 'the same active tab needs no renderer reset or popup');
  assert.equal(hasScreenControl(f.chat.id, f.bot.id), true);
  addMessage(f.chat.id, 'user', 'Summarize the current page.');
  assert.equal(shouldSelectCurrentChromeTab(f.chat.id, f.bot.id), true);
  blockChromeReadAfterInput(f.chat.id);
  assert.equal(shouldSelectCurrentChromeTab(f.chat.id, f.bot.id), false, 'uncertain input forbids selection in that user turn');
});

test('a current-page request never replaces native sources or shares belonging to another bot or chat', async () => {
  const f = await setup(); f.connect(); f.source.id = 'window:fixture';
  const own = startSharedScreen(f.chat.id, 'Native fixture', f.bot.id);
  updateSharedScreen(own, f.chat.id, f.data, f.bot.id);
  assert.equal(shouldSelectCurrentChromeTab(f.chat.id, f.bot.id), false);
  await readChromeTab(f.context);
  assert.equal(f.calls.length, 0);
  stopSharedScreen(); f.connect(); f.source.id = 'chrome:fixture';
  const other = startSharedScreen('another-chat', 'Other fixture', f.bot.id);
  updateSharedScreen(other, 'another-chat', f.data, f.bot.id);
  assert.equal(shouldSelectCurrentChromeTab(f.chat.id, f.bot.id), false);
  await assert.rejects(readChromeTab(f.context), /No source was replaced/);
  assert.equal(shouldSelectCurrentChromeTab(f.chat.id, 'mia'), false);
  assert.equal(f.calls.length, 0);
});

test('successful selection cannot silently reconnect after disconnect until a new current-page request', async () => {
  const f = await setup();
  const pending = readChromeTab(f.context), request = f.calls[0], { id } = await f.pair(request);
  assert.equal(completeChromeRead(request.requestId, f.chat.id, f.bot.id, id), true);
  await pending; stopSharedScreen();
  const events = f.calls.length;
  assert.equal(shouldSelectCurrentChromeTab(f.chat.id, f.bot.id), false);
  await assert.rejects(readChromeTab(f.context), /once for an explicit new user request/);
  assert.equal(f.calls.length, events);
  addMessage(f.chat.id, 'user', 'Read the current tab.');
  assert.equal(shouldSelectCurrentChromeTab(f.chat.id, f.bot.id), true);
});

test('an initial semantic Chrome tool request does not require literal current-page words', async () => {
  const f = await setup();
  addMessage(f.chat.id, 'user', 'V prohlizeci jsem si pripravil kalkulacku, podivej se na ni.');
  assert.equal(shouldSelectCurrentChromeTab(f.chat.id, f.bot.id), false, 'the lexical preflight remains narrow');
  assert.equal(availableTools(f.bot, f.chat.id, true).some(tool => tool.function.name === 'read_chrome_tab'), true);
  const pending = readChromeTab(f.context), request = f.calls[0];
  assert.equal(request.replaceSourceId, undefined);
  const { id } = await f.pair(request);
  assert.equal(completeChromeRead(request.requestId, f.chat.id, f.bot.id, id), true);
  await pending;
  assert.equal(availableTools(f.bot, f.chat.id, true).some(tool => tool.function.name === 'read_chrome_tab'), false);
});

test('ordinary Czech tasks select two active tabs without extension popups and never transfer a control grant', async () => {
  const f = await setup();
  addMessage(f.chat.id, 'user', 'Projdi web banky a popis nabizene pujcky.');
  assert.equal(refersToCurrentChrome('Projdi web banky a popis nabizene pujcky.'), true);
  const first = readChromeTab(f.context), firstRequest = f.calls[0];
  const { id: firstId } = await f.pair(firstRequest);
  assert.equal(completeChromeRead(firstRequest.requestId, f.chat.id, f.bot.id, firstId), true);
  await first;
  globalThis.__sparkWindowInput = { inspect: async sourceId => ({ sourceId }), execute: async () => ({ executed: true }) };
  await setScreenControl(firstId, f.chat.id, f.bot.id, true, 'session');
  let identityChecks = 0;
  f.bridge.currentTab = async () => { identityChecks++; return false; };
  addMessage(f.chat.id, 'user', 'Spocitej ve formulari fiktivni pujcku 600000 Kc.');
  assert.equal(shouldSelectCurrentChromeTab(f.chat.id, f.bot.id), true);
  assert.equal(availableTools(f.bot, f.chat.id, true).some(tool => tool.function.name === 'read_chrome_tab'), true);
  const before = f.calls.length, second = readChromeTab(f.context);
  await Promise.resolve();
  const secondRequest = f.calls[before];
  assert.equal(identityChecks, 1);
  assert.equal(secondRequest.replaceSourceId, f.source.id);
  stopSharedScreen(firstId); f.source.id = 'chrome:bank-calculator'; f.source.name = 'Calculator fixture';
  const { id: secondId } = await f.pair(secondRequest);
  assert.equal(completeChromeRead(secondRequest.requestId, f.chat.id, f.bot.id, secondId), true);
  const result = await second;
  assert.equal(result.result.source, 'Calculator fixture');
  assert.equal(hasScreenControl(f.chat.id, f.bot.id), false);
  const after = f.calls.length;
  f.bridge.currentTab = async () => { identityChecks++; return false; };
  await readChromeTab(f.context);
  assert.equal(identityChecks, 1, 'a browser tab switch cannot redirect the ongoing task');
  assert.equal(f.calls.length, after);
});

test('a pending active-tab identity read is scoped, bounded by cancellation and blocks duplicate selection', async () => {
  const f = await setup(); f.connect();
  const id = startSharedScreen(f.chat.id, f.source.name, f.bot.id);
  updateSharedScreen(id, f.chat.id, f.data, f.bot.id);
  let resolve;
  f.bridge.currentTab = () => new Promise(done => { resolve = done; });
  const abort = new AbortController(), pending = readChromeTab({ ...f.context, signal: abort.signal });
  await assert.rejects(readChromeTab(f.context), /being prepared/);
  abort.abort(new Error('fixture canceled identity read')); resolve(true);
  await assert.rejects(pending, /fixture canceled identity read/);
  assert.equal(f.calls.length, 0);
  assert.equal(canReadChromeTab(f.chat.id, f.bot.id), false);
  assert.equal(globalThis.__sparkChromeReadChecking, undefined);
  addMessage(f.chat.id, 'user', 'Prohledni formular.');
  assert.equal(availableTools(f.bot, f.chat.id, true).some(tool => tool.function.name === 'read_chrome_tab'), true, 'the model can select a new tab for the later request without a special phrase');
});

test('a source or user change during active-tab lookup cannot replace another selection', async () => {
  for (const change of ['source', 'user']) {
    const f = await setup(); f.connect();
    const id = startSharedScreen(f.chat.id, f.source.name, f.bot.id);
    updateSharedScreen(id, f.chat.id, f.data, f.bot.id);
    let resolve;
    f.bridge.currentTab = () => new Promise(done => { resolve = done; });
    const pending = readChromeTab(f.context);
    if (change === 'source') { stopSharedScreen(); f.connect(); f.source.id = 'chrome:other-selection'; }
    else addMessage(f.chat.id, 'user', 'Novy dotaz behem nacitani.');
    resolve(false);
    await assert.rejects(pending, /source or user request changed/);
    assert.equal(f.calls.length, 0);
    if (change === 'user') assert.equal(canReadChromeTab(f.chat.id, f.bot.id), true, 'an old failed read does not block the new user turn');
    stopSharedScreen();
  }
});

test('an active-tab identity failure clears only its old owned pixels and input grant before the model can use them', async () => {
  const f = await setup(); f.connect();
  const id = startSharedScreen(f.chat.id, f.source.name, f.bot.id);
  updateSharedScreen(id, f.chat.id, f.data, f.bot.id);
  globalThis.__sparkWindowInput = { inspect: async sourceId => ({ sourceId }), execute: async () => { throw new Error('input must never be called'); } };
  await setScreenControl(id, f.chat.id, f.bot.id, true, 'session');
  f.bridge.currentTab = async () => { throw new Error('Active tab identity timed out'); };
  await assert.rejects(readChromeTab(f.context), /identity timed out/);
  assert.equal(hasSelectedSharedScreen(f.chat.id, f.bot.id), false);
  assert.equal(hasScreenControl(f.chat.id, f.bot.id), false);
  await assert.rejects(readSharedScreen(f.chat.id, f.context.signal, f.bot.id));
  const tools = availableTools(f.bot, f.chat.id, true).map(tool => tool.function.name);
  for (const name of ['read_chrome_tab', 'view_shared_screen', 'control_shared_window', 'browser']) assert.equal(tools.includes(name), false, name);
  assert.equal(f.calls.length, 0, 'a failed identity check must not silently select a substitute');
  assert.equal(f.bridge.hasRemembered(), true, 'ending this uncertain selection does not forget browser pairing');
  addMessage(f.chat.id, 'user', 'Projdi web banky.');
  assert.equal(shouldSelectCurrentChromeTab(f.chat.id, f.bot.id), true, 'a later request can select the active paired tab again');
});

test('an old failed renderer handshake does not block a newer user request', async () => {
  const f = await setup();
  const pending = readChromeTab(f.context), request = f.calls[0];
  addMessage(f.chat.id, 'user', 'Projdi web banky.');
  assert.equal(completeChromeRead(request.requestId, f.chat.id, f.bot.id, undefined, 'unavailable'), true);
  await assert.rejects(pending, /Could not read the active Chrome tab/);
  assert.equal(shouldSelectCurrentChromeTab(f.chat.id, f.bot.id), true);
});

test('a read that did not complete reports its real cause, and never blames a chat, bot or model change it did not see', async () => {
  // 2026-10-20: sharing ended with operation_failed and the model was told "the selected chat, bot or model changed".
  // Each case is a fresh read: a failed read blocks a second read for the same user turn.
  const { chromeReadFailure } = await import('../lib/integrations/chromeReadEnd.ts');
  for (const [reason, code, expected] of [
    ['sharing_ended', 'operation_failed', /because a browser operation in the shared Chrome tab failed.*\[operation_failed\]/],
    ['sharing_ended', 'extension_disconnected', /because the Relay Tab extension disconnected from Relay \[extension_disconnected\]/],
    ['sharing_ended', 'credential_forgotten', /pairing was removed.*Pair the browser again/],
    ['sharing_ended', 'not-a-real-code', /^Chrome tab sharing ended before the page could be read\. Browser pairing is still saved/],
    ['chat_changed', undefined, /user switched Relay to another chat or bot/],
    ['model_changed', undefined, /user changed the model in Relay/],
    ['capture_failed', undefined, /did not return its first page image/],
    // app/ScreenShare.tsx sends this when the saved pairing cannot be used (none, or a changed port). It used to fall
    // back to the generic text, which tells the model pairing is remembered while the banner asks to pair again.
    ['not_paired', undefined, /saved Chrome pairing could not be used.*Pair Chrome browser again/],
  ]) {
    cleanups.splice(0).reverse().forEach(cleanup => cleanup()); closeDb();
    const f = await setup();
    const pending = readChromeTab(f.context), request = f.calls[0];
    assert.equal(completeChromeRead(request.requestId, f.chat.id, f.bot.id, undefined, reason, code), true);
    const error = await pending.then(() => assert.fail('the read must not succeed'), failure => failure);
    assert.match(error.message, expected, `${reason}/${code}`);
    assert.doesNotMatch(error.message, /selected chat, bot or model changed/, 'the old untrue sentence is gone');
    assert.match(error.message, /do not open the private browser tool/, 'every cause ends with the same refusal to substitute');
    assert.equal(error.message, chromeReadFailure(reason, code), 'the page and the server word one cause one way');
  }
});

test('when the bridge ends the session itself, the pending read gets the bridge code before the page reports anything', async () => {
  const f = await setup();
  const pending = readChromeTab(f.context), request = f.calls[0];
  // electron/main.js calls this the moment chrome.sharing.ended is logged.
  globalThis.__sparkChromeSharingEnded({ sourceId: 'chrome:fixture-tab', reason: 'operation_failed' });
  await assert.rejects(pending, /a browser operation in the shared Chrome tab failed.*\[operation_failed\]/);
  // The page's own generic report arrives afterwards and finds nothing left to settle.
  assert.equal(completeChromeRead(request.requestId, f.chat.id, f.bot.id, undefined, 'user_stopped'), false);
  // Settling the read queues 'relay-chrome-request-cancel' to the page. The disconnect event must be queued before it,
  // or the cancel stops the page's session silently and the user never sees the cause banner (review, 2026-10-20).
  const main = readFileSync(new URL('../electron/main.js', import.meta.url), 'utf8');
  const onStop = main.slice(main.indexOf('onStop: ({ sourceId, reason, op, detail, ageMs, extensionVersion }) => {'));
  assert.ok(onStop.length < main.length, 'the bridge stop handler is where this test expects it');
  const disconnected = onStop.indexOf("'relay-chrome-disconnected'"), settled = onStop.indexOf('__sparkChromeSharingEnded');
  assert.ok(disconnected > 0 && settled > 0 && disconnected < settled, 'the page hears about the disconnect before the read is settled');
});

test('the page reports the causes it alone can see: an unusable pairing, and a session that ended while still connecting', () => {
  // app/ScreenShare.tsx has no component harness here, so these pin its wiring at the source; the server side of each
  // cause is tested above. Review, 2026-10-20: the not_paired cause existed but nothing sent it, and a session that
  // ended before the page's status poll saw it stopped with no banner.
  const page = readFileSync(new URL('../app/ScreenShare.tsx', import.meta.url), 'utf8');
  assert.match(page, /if \(automatic && !paired\.remembered\) \{\s*failure = "not_paired";\s*throw new Error/, 'an unusable pairing names itself');
  assert.match(page, /await stop\(\{ reason: failure \}\)/, 'and the catch reports that cause, not a fixed "unavailable"');
  const disconnected = page.slice(page.indexOf('const disconnected = (event: Event) => {'), page.indexOf('window.addEventListener("relay-chrome-disconnected", disconnected);'));
  assert.match(disconnected, /const connecting = !session\.current && Boolean\(chromePairing\.current\?\.automatic\);/);
  assert.match(disconnected, /if \(!connecting && \(/, 'a pending automatic request is handled even before its session exists');
  assert.match(disconnected, /onError\(.*chromeEndBanner\(reason\)\)/s, 'and the user sees the cause');
});

test('a page request no tab answered says what the extension did, not that pairing is remembered', async t => {
  // After Forget in the extension, or with that Chrome paired to Fixer, every automatic read waited and then said
  // "browser pairing is remembered", sending the user the wrong way (audit, 2026-10-21).
  const cases = [['rejected', /answered with a pairing this Relay does not know: it was removed, or that Chrome is paired with another Relay or Fixer\. Pair the browser again/],
    ['none', /never contacted Relay during the page request.*may be paired with another Relay or Fixer, or its pairing was removed/],
    ['accepted', /one-time Chrome connection request ended before the tab connected/]];
  for (const [proof, expected] of cases) {
    const f = await setup();
    f.bridge.invitation = () => ({ proof });
    const pending = readChromeTab(f.context), request = f.calls[0];
    const rejected = pending.then(() => assert.fail('no tab connected'), error => error);
    assert.equal((await api({ conversationId: request.conversationId, botId: request.botId, pairingId: request.requestId, action: 'chromePair', automatic: true })).status, 200);
    // The page's own 40 s limit reports pairing_ended.
    assert.equal(completeChromeRead(request.requestId, f.chat.id, f.bot.id, undefined, 'pairing_ended'), true);
    const error = await rejected;
    assert.match(error.message, expected, proof);
    if (proof !== 'accepted') assert.doesNotMatch(error.message, /pairing is (remembered|still saved)/, proof);
  }
  // The server's own 40 s timer words it the same way.
  const f = await setup();
  f.bridge.invitation = () => ({ proof: 'rejected' });
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  try {
    const pending = readChromeTab(f.context), request = f.calls[0];
    const rejected = pending.then(() => assert.fail('no tab connected'), error => error);
    assert.equal((await api({ conversationId: request.conversationId, botId: request.botId, pairingId: request.requestId, action: 'chromePair', automatic: true })).status, 200);
    t.mock.timers.tick(40_000);
    assert.match((await rejected).message, /a pairing this Relay does not know/);
  } finally { t.mock.timers.reset(); }
  // A record from another request's invitation is never used.
  const other = await setup();
  other.bridge.invitation = () => ({ proof: 'rejected' });
  const pending = readChromeTab(other.context), request = other.calls[0];
  const rejected = pending.then(() => assert.fail('no tab connected'), error => error);
  assert.equal(completeChromeRead(request.requestId, other.chat.id, other.bot.id, undefined, 'pairing_ended'), true);
  assert.match((await rejected).message, /one-time Chrome connection request ended/, 'this request never began an invitation');
  assert.doesNotMatch(readFileSync(new URL('../lib/integrations/chromeAuto.ts', import.meta.url), 'utf8'), /Browser pairing is remembered/);
});

test('the route forwards a whitelisted end code, and an unknown one never reaches the model as text', async () => {
  const { chromeReadFailure } = await import('../lib/integrations/chromeReadEnd.ts');
  for (const [code, expected] of [['tab_closed', /the shared tab was closed \[tab_closed\]/], ['https://private.invalid/?q=secret', undefined]]) {
    // A failed read blocks a second read for the same user turn, so each case gets a fresh chat.
    cleanups.splice(0).reverse().forEach(cleanup => cleanup()); closeDb();
    const f = await setup();
    const pending = readChromeTab(f.context), request = f.calls[0];
    const reply = await api({ action: 'chromeAutoResult', ...request, reason: 'sharing_ended', code });
    assert.equal((await reply.json()).accepted, true);
    const error = await pending.then(() => assert.fail('the read must not succeed'), failure => failure);
    if (expected) { assert.match(error.message, expected); continue; }
    // The page is not trusted to name a code: an unknown one is dropped, not echoed.
    assert.equal(error.message, chromeReadFailure('sharing_ended'));
    assert.doesNotMatch(error.message, /private\.invalid|secret|\[/);
  }
});
