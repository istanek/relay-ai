import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tempWorkspace, useProvider } from './helpers.mjs';
import { installFakeBrowser } from './fakeBrowser.mjs';
import { addMessage, closeDb, createConversation, finishRun } from '../lib/db.ts';
import { getBot } from '../lib/bots.ts';
import { beginRun } from '../lib/runs.ts';
import { availableTools, executeTool } from '../lib/tools.ts';
import { pendingApprovals } from '../lib/toolApprovals.ts';
import { prepareMessages } from '../lib/context.ts';
import { resolveEndpoint } from '../lib/provider.ts';
import { startSharedScreen, stopSharedScreen, updateSharedScreen } from '../lib/sharedScreen.ts';

const original = { ...process.env }, cleanup = [];
afterEach(async () => {
  stopSharedScreen(); delete globalThis.__sparkScreenPicker; delete globalThis.__sparkBrowserTargets;
  for (const fn of cleanup.splice(0).reverse()) await fn();
  closeDb(); delete globalThis.sparkToolApprovals; delete globalThis.sparkBrowserRuns;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});

function setup() {
  const temp = tempWorkspace(); cleanup.push(() => temp.cleanup());
  useProvider('http://127.0.0.1:1/v1', { AGENT_WORKSPACE: temp.path, SPARK_AGENT_HOME: join(temp.path, 'agent') });
  const browser = installFakeBrowser({ pages: { 'https://fixture.example/calculator': { title: 'Isolated calculator', text: 'Mock calculation', elements: [] } } });
  cleanup.push(() => browser.uninstall());
  const bot = getBot('spark'), chat = createConversation('Selected Chrome fixture', bot.id);
  addMessage(chat.id, 'user', 'Use the selected page to test its calculation form.');
  const entry = beginRun(chat.id, temp.path, 'test', 'test-model');
  cleanup.push(() => { finishRun(entry.run.id, 'stopped'); entry.dispose(); });
  let active = true;
  globalThis.__sparkScreenPicker = { active: () => active, reset: () => { active = false; }, target: () => ({ id: 'chrome:fixture', name: 'Private test page title' }) };
  const id = startSharedScreen(chat.id, 'Private test page title', bot.id);
  updateSharedScreen(id, chat.id, 'data:image/jpeg;base64,/9j/2Q==', bot.id);
  const context = { conversationId: chat.id, bot, runId: entry.run.id, signal: entry.controller.signal, workspace: temp.path, endpoint: 'test', model: 'test-model' };
  const offered = conversationId => availableTools(bot, conversationId ?? chat.id, true).map(tool => tool.function.name);
  return { temp, browser, bot, chat, context, offered };
}

test('production catalog and dispatcher reject the private browser before bridge dispatch or approval for a selected Chrome turn', async () => {
  const f = setup();
  assert.equal(f.offered().includes('browser'), false);
  assert.equal(f.offered().includes('view_shared_screen'), true);
  for (const args of [{ action: 'open', url: 'https://fixture.example/calculator' }, { action: 'type', ref: 'e1', text: '12500' }]) {
    await assert.rejects(executeTool('browser', args, f.context), { code: 'browser_target_selected' });
  }
  assert.equal(f.browser.calls.length, 0);
  assert.equal(pendingApprovals(f.chat.id).length, 0);
  stopSharedScreen();
  assert.equal(f.offered().includes('browser'), false, 'losing the image must not reveal a fallback browser');
  assert.equal(f.offered().includes('view_shared_screen'), false);
  await assert.rejects(executeTool('browser', { action: 'open', url: 'https://fixture.example/calculator' }, f.context), { code: 'browser_target_selected' });
  assert.equal(f.browser.calls.length, 0, 'a stale provider call after disconnect is blocked at execution');
  assert.equal(pendingApprovals(f.chat.id).length, 0);
});

test('execution enforces the selected source even when no catalog was requested first', async () => {
  const f = setup();
  await assert.rejects(executeTool('browser', { action: 'open', url: 'https://fixture.example/calculator' }, f.context), { code: 'browser_target_selected' });
  stopSharedScreen();
  await assert.rejects(executeTool('browser', { action: 'snapshot' }, f.context), { code: 'browser_target_selected' });
  assert.equal(f.browser.calls.length, 0);
});

test('another chat and a new user turn after Stop can still use the private browser', async () => {
  const f = setup(); f.offered();
  const other = createConversation('Separate browser task', f.bot.id); addMessage(other.id, 'user', 'Open the mock calculator.');
  assert.equal(f.offered(other.id).includes('browser'), true);
  await executeTool('browser', { action: 'open', url: 'https://fixture.example/calculator' }, { ...f.context, conversationId: other.id, runId: undefined, signal: undefined });
  assert.equal(f.browser.calls.filter(call => call.action === 'open').length, 1);
  stopSharedScreen();
  assert.equal(f.offered().includes('browser'), false);
  addMessage(f.chat.id, 'user', 'Now open the mock calculator in the private browser.');
  assert.equal(f.offered().includes('browser'), true);
  await executeTool('browser', { action: 'open', url: 'https://fixture.example/calculator' }, f.context);
  assert.equal(f.browser.calls.filter(call => call.action === 'open').length, 2);
});

test('production context retains fixed selected-source recovery guidance after disconnect and clears it on the next user turn', async () => {
  const f = setup();
  const cfg = { endpoint: resolveEndpoint('test'), model: 'test-model', maxTokens: 1024, contextTokens: 32768, temperature: 0, enableThinking: false, supportsImages: true };
  const render = async (chat = f.chat, bot = f.bot) => (await prepareMessages(chat.id, 1, cfg, f.temp.path, undefined, undefined, 1, bot)).messages
    .filter(message => message.role === 'system').map(message => message.content).join('\n');
  const active = await render();
  assert.match(active, /user selected a Chrome tab for this turn/);
  assert.match(active, /including when the user names a URL/);
  assert.equal(active.includes('Private test page title'), false);
  stopSharedScreen();
  assert.match(await render(), /Chrome tab selected for this user turn is no longer shared/);
  const other = createConversation('Other context', f.bot.id); addMessage(other.id, 'user', 'Unrelated work.');
  assert.doesNotMatch(await render(other), /selected for this user turn|user selected a Chrome tab/);
  assert.doesNotMatch(await render(f.chat, { ...f.bot, id: 'other-bot' }), /selected for this user turn|user selected a Chrome tab/);
  addMessage(f.chat.id, 'user', 'A new unrelated request.');
  assert.doesNotMatch(await render(), /selected for this user turn|user selected a Chrome tab/);
});
