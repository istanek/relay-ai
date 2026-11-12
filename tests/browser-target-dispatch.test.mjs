import test, { afterEach } from 'node:test';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { contractInput, tempWorkspace, useProvider } from './helpers.mjs';
import { installFakeBrowser } from './fakeBrowser.mjs';
import { addMessage, closeDb, createConversation, finishRun } from '../lib/storage/db.ts';
import { getBot } from '../lib/team/bots.ts';
import { beginRun } from '../lib/agent/runs.ts';
import { availableTools, executeTool } from '../lib/tools/tools.ts';
import { pendingApprovals } from '../lib/tools/toolApprovals.ts';
import { prepareMessages } from '../lib/prompt/assembly.ts';
import { resolveEndpoint } from '../lib/models/provider.ts';
import { startSharedScreen, stopSharedScreen, updateSharedScreen } from '../lib/integrations/sharedScreen.ts';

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
  return { temp, browser, bot, chat, context, offered, entry };
}

test('production catalog and dispatcher reject the private browser before bridge dispatch or approval for a selected Chrome turn', async () => {
  const f = setup();
  assert.equal(f.offered().includes('browser'), false);
  assert.equal(f.offered().includes('view_shared_screen'), true);
  for (const args of [{ action: 'open', url: 'https://fixture.example/calculator' }, { action: 'fill', ref: 'e1', value: '12500' }]) {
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

test('incident 2026-10-20: a Chrome read that failed before any tab was selected still withholds the private browser and handoff for that turn', async () => {
  // The preflight read_chrome_tab failed 3 s after the tab connected (operation_failed), so no tab was ever selected
  // and nothing pinned the turn. The run then spent ten rounds driving the private browser on an old workspace page.
  // stopSharedScreen first: the setup's selected source must not create a live pin, or this would test the old path.
  const f = setup();
  stopSharedScreen();
  assert.equal(f.offered().includes('browser'), true, 'with no Chrome read in the turn, the private browser is available as before');

  addMessage(f.chat.id, 'tool', JSON.stringify({ error: 'Chrome tab sharing ended before the page could be read.' }),
    { name: 'read_chrome_tab', state: 'error', toolCallId: 'screen_context_fixture', runId: f.context.runId });

  const offered = f.offered();
  assert.equal(offered.includes('browser'), false, 'a failed Chrome read withholds the private browser');
  assert.equal(offered.includes('handoff_to_bot'), false, 'and handing the task to another bot, which would escape the pin');
  for (const args of [{ action: 'open', url: 'https://fixture.example/calculator' }, { action: 'screenshot' }]) {
    await assert.rejects(executeTool('browser', args, f.context), error => error.code === 'browser_target_selected'
      && /does not authorize a replacement/.test(error.message) && /no other tab or browser was opened/.test(error.message));
  }
  assert.equal(f.browser.calls.length, 0, 'a stale browser call is refused before it reaches the bridge');
  assert.equal(pendingApprovals(f.chat.id).length, 0, 'and before it asks the user for anything');

  // A new user message is a new request: the choice is released, exactly as "Stop sharing, then ask again" documents.
  addMessage(f.chat.id, 'user', 'Open index.html in the built-in browser.');
  assert.equal(f.offered().includes('browser'), true, 'the next user turn may use the private browser again');
});

test('Continue task keeps the failed Chrome read pinned; a message typed during the resumed run is a new turn', async () => {
  // Review, 2026-10-20: Continue is stored as a user message, and the pin followed the newest user message, so one
  // click on Continue offered the private browser again - the incident's substitution through a button.
  const f = setup();
  stopSharedScreen();
  addMessage(f.chat.id, 'tool', JSON.stringify({ error: 'Chrome tab sharing ended before the page could be read.' }),
    { name: 'read_chrome_tab', state: 'error', toolCallId: 'screen_context_fixture', runId: f.context.runId });
  assert.equal(f.offered().includes('browser'), false);
  // What app/api/chat/route.ts does for Continue: a run started with resume, then its user message.
  finishRun(f.context.runId, 'stopped'); f.entry.dispose();
  const resumed = beginRun(f.chat.id, f.temp.path, 'test', 'test-model', undefined, { resume: true, botId: f.bot.id });
  cleanup.push(() => { finishRun(resumed.run.id, 'stopped'); resumed.dispose(); });
  addMessage(f.chat.id, 'user', 'Continue the previous task from its current state and finish the remaining work.', { runId: resumed.run.id });
  const context = { ...f.context, runId: resumed.run.id, signal: resumed.controller.signal };
  assert.equal(f.offered().includes('browser'), false, 'Continue resumes the turn; it does not release the pin');
  await assert.rejects(executeTool('browser', { action: 'open', url: 'https://fixture.example/calculator' }, context), { code: 'browser_target_selected' });
  assert.equal(f.browser.calls.length, 0);
  // A message the user types while that run works is their own new request, as before.
  addMessage(f.chat.id, 'user', 'Never mind Chrome, open the calculator in the built-in browser.', { runId: resumed.run.id });
  assert.equal(f.offered().includes('browser'), true, 'a typed message still opens a new turn');
});

test('the pin tells the model the truth about retrying: no retry after a real read, one plain retry when none started', async () => {
  // Review, 2026-10-20: a read_chrome_tab call rejected for its arguments never reached Chrome, yet the note said
  // "the read failed, do not retry" while the tool was still offered. The private browser stays withheld either way.
  const f = setup();
  stopSharedScreen();
  const cfg = { endpoint: resolveEndpoint('test'), model: 'test-model', maxTokens: 1024, contextTokens: 32768, temperature: 0, enableThinking: false, supportsImages: true };
  const render = async () => (await prepareMessages(f.chat.id, 1, cfg, f.temp.path, undefined, undefined, 1, f.bot)).messages
    .filter(message => message.role === 'system').map(message => message.content).join('\n');
  addMessage(f.chat.id, 'tool', JSON.stringify({ error: 'read_chrome_tab.url is unknown. Allowed: .' }),
    { name: 'read_chrome_tab', state: 'error', toolCallId: 'bad_arguments_fixture', runId: f.context.runId });
  // A paired browser whose read can still start for this turn (lib/integrations/chromeAuto.ts canStartChromeRead).
  globalThis.__sparkChromeTabs = { hasRemembered: () => true, active: () => false, target: () => null };
  globalThis.__sparkChromeRequestTab = () => {};
  globalThis.__sparkScreenPicker = { active: () => false, reset() {}, target: () => null };
  cleanup.push(() => { delete globalThis.__sparkChromeTabs; delete globalThis.__sparkChromeRequestTab; delete globalThis.__sparkChromeReadBlocked; });
  assert.equal(f.offered().includes('read_chrome_tab'), true);
  assert.equal(f.offered().includes('browser'), false, 'the private browser stays withheld');
  const retry = await render();
  assert.match(retry, /read_chrome_tab may be tried once more: if it is among the tools offered to you now and the task still needs the page, call it with no arguments/);
  assert.doesNotMatch(retry, /do not retry the Chrome read/);
  await assert.rejects(executeTool('browser', { action: 'open', url: 'https://fixture.example/calculator' }, f.context),
    error => error.code === 'browser_target_selected' && /may be tried once more/.test(error.message));
  // Once a read has really been attempted in this turn, it may not be repeated.
  const { blockChromeReadAfterInput } = await import('../lib/integrations/chromeAuto.ts');
  blockChromeReadAfterInput(f.chat.id);
  assert.equal(f.offered().includes('read_chrome_tab'), false);
  const final = await render();
  assert.match(final, /do not retry the Chrome read in this turn/);
  assert.doesNotMatch(final, /may be tried once more/);
  assert.equal(f.browser.calls.length, 0);
});

test('the pin also refuses a browser opened through run_command, before any approval or execution', async () => {
  // Audit 2026-10-21: commandSafety lets `start index.html` or `Start-Process https://...` run unprompted in Auto mode,
  // so a model ignoring the note could still open another browser or an old workspace page through the shell.
  const { browserLaunch } = await import('../lib/integrations/browserTarget.ts');
  const launches = ['Start-Process "https://fixture.example/calculator"', 'start chrome https://fixture.example', 'start index.html',
    'npx playwright open https://fixture.example', '& "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --app=http://localhost:3000',
    'explorer.exe C:\\work\\out\\report.html', 'Invoke-Item .\\dist\\index.html', 'cmd /c start "" "https://fixture.example"',
    'npm run build && start dist\\index.html', 'saps msedge', 'rundll32 url.dll,FileProtocolHandler https://fixture.example',
    '[System.Diagnostics.Process]::Start("https://fixture.example")', 'python -m webbrowser https://fixture.example', 'xdg-open page.htm'];
  for (const command of launches) assert.ok(browserLaunch(command), command);
  for (const command of ['npm test', 'npx playwright test', 'git log --grep chrome', 'curl https://fixture.example', 'Get-Content index.html',
    'echo "<html>" > out.html', 'git commit -m "start fixing index.html"', 'npm run open-report', 'node scripts/check-chrome.mjs'])
    assert.equal(browserLaunch(command), null, command);
  const f = setup();
  for (const command of launches.slice(0, 4)) {
    await assert.rejects(executeTool('run_command', { command }, f.context), error => error.code === 'browser_target_selected'
      && /^Not run: .+ would open another browser, a web address or an HTML file\. The user selected a Chrome tab for this turn\./.test(error.message), command);
  }
  stopSharedScreen();
  await assert.rejects(executeTool('run_command', { command: 'start index.html', background: true }, f.context), { code: 'browser_target_selected' }, 'a disconnect does not release it');
  assert.equal(pendingApprovals(f.chat.id).length, 0, 'refused before anyone was asked');
  assert.equal((await executeTool('run_command', { command: 'echo pinned-turn-still-runs-commands' }, f.context)).result.exitCode, 0, 'other commands still run');
});

test('browser launches are recognised in blocks, assignments, cmd /c and -Command bodies, and a page run as a command', async () => {
  // Review 2026-10-21: PowerShell opens `.\dist\index.html` in the default browser - the old workspace page substitution -
  // and these forms all passed, while naming chrome.exe in a diagnostic command, or agent-browser in a file name, was refused.
  const { browserLaunch } = await import('../lib/integrations/browserTarget.ts');
  for (const [command, launch] of [['.\\index.html', '.\\index.html'], ['& .\\dist\\index.html', '.\\dist\\index.html'], ['& "C:\\out\\report.html"', '"C:\\out\\report.html"'],
    ['npm run build && .\\dist\\index.html', '.\\dist\\index.html'], ['cmd /c index.html', 'index.html'], ['cmd /c "start https://fixture.example"', 'start https://fixture.example'],
    ['cmd.exe /d /c start https://fixture.example', 'start https://fixture.example'], ['& { Start-Process https://fixture.example }', 'Start-Process https://fixture.example'],
    ['if ($ok) { Start-Process https://fixture.example }', 'Start-Process https://fixture.example'], ['$p = Start-Process https://fixture.example -PassThru', 'Start-Process https://fixture.example'],
    ['powershell -NoProfile -Command "Start-Process https://fixture.example"', 'Start-Process https://fixture.example'], ['iex "start https://fixture.example"', 'start https://fixture.example'],
    ['start shortcut.url', 'start shortcut.url'], ['npx vite --open', 'npx vite --open'], ['npm run dev -- --open', 'npm run dev -- --open'], ['npx http-server -o', 'http-server -o'],
    ['ng serve -o', 'ng serve -o'], ['chrome --app=http://localhost:3000', 'chrome'], ['Start-Process -FilePath "msedge.exe"', 'Start-Process -FilePath "msedge.exe"'],
    ['start "" "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"', 'start "" "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"'],
    ['npx -y agent-browser open https://fixture.example', 'npx -y agent-browser']])
    assert.equal(browserLaunch(command), launch, command);
  for (const command of ['tasklist /FI "IMAGENAME eq chrome.exe"', 'Get-Item "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" | Select VersionInfo',
    'Test-Path "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"', 'taskkill /IM chrome.exe', 'Get-Process chrome | Select-Object Id',
    'Get-Process | Where-Object { $_.Name -eq "chrome" }', '$browser = "msedge"', 'Get-Content docs\\agent-browser.md', 'npm ls agent-browser',
    'Join-Path $root ("dist\\index.html")', 'git add .\\index.html', 'npx playwright test --project=chrome', 'code --open-url x'])
    assert.equal(browserLaunch(command), null, command);
});

test('in a pinned turn an acceptance check that opens a browser is refused when saved and when verify_task would run it', async () => {
  // Review 2026-10-21: verify_task runs command checks through the same shell, without the run_command refusal.
  const { saveContract } = await import('../lib/storage/db.ts');
  const f = setup();
  const contract = check => ({ objective: 'Check the form', scope: ['form'], constraints: [], acceptance: ['The form test command succeeds', 'The requested page is opened'], decisions: [], risks: [],
    coverageVersion: 1, coverage: [{ acceptanceIndex: 0, kind: 'behavior', checkIndexes: [0] }, { acceptanceIndex: 1, kind: 'behavior', checkIndexes: [1] }],
    checks: [{ kind: 'command', target: 'npm test', description: 'Tests pass' }, { kind: 'command', target: check, description: 'Shows the page' }] });
  await assert.rejects(executeTool('set_task_contract', contractInput(contract('& .\\dist\\index.html')), f.context), error => error.code === 'browser_target_selected'
    && /^Not run: the acceptance check \.\\dist\\index\.html would open another browser, a web address or an HTML file\. The user selected a Chrome tab/.test(error.message));
  // One saved before this turn was pinned.
  saveContract(f.chat.id, { ...contract('cmd /c "start https://fixture.example"'), proposedBy: 'agent', runId: '' });
  await assert.rejects(executeTool('verify_task', {}, f.context), error => error.code === 'browser_target_selected'
    && /^Not run: the acceptance check start https:\/\/fixture\.example would open/.test(error.message));
  assert.equal(pendingApprovals(f.chat.id).length, 0, 'refused before anyone was asked');
});

test('a coding worker inherits its parent turn\'s pin: no private browser, no browser launch through its shell', async () => {
  const { db } = await import('../lib/storage/db.ts');
  const { asCodingWorker } = await import('../lib/team/workerPolicy.ts');
  const f = setup();
  const worker = createConversation('Coding worker: fixture', f.bot.id);
  const child = beginRun(worker.id, f.temp.path, 'test', 'test-model', 300, { parentRunId: f.entry.run.id, botId: f.bot.id });
  cleanup.push(() => { finishRun(child.run.id, 'stopped'); child.dispose(); });
  db().prepare('INSERT INTO delegated_runs VALUES (?,?,?)').run(child.run.id, f.entry.run.id, 'fixture');
  addMessage(worker.id, 'user', 'Implement the form and check it in a browser.', { runId: child.run.id });
  const context = { ...f.context, conversationId: worker.id, runId: child.run.id, signal: child.controller.signal };
  await asCodingWorker(async () => {
    assert.equal(availableTools(f.bot, worker.id, true).some(tool => tool.function.name === 'browser'), false, 'the catalog withholds it');
    await assert.rejects(executeTool('browser', { action: 'open', url: 'https://fixture.example/calculator' }, context),
      error => error.code === 'browser_target_selected' && /As a worker you cannot see or control it/.test(error.message));
    await assert.rejects(executeTool('run_command', { command: 'start index.html' }, context), { code: 'browser_target_selected' });
  });
  assert.equal(f.browser.calls.length, 0);
  // A new user turn in the parent with nothing selected releases the worker too.
  stopSharedScreen(); addMessage(f.chat.id, 'user', 'Now open the calculator in the private browser.');
  await asCodingWorker(async () => assert.equal(availableTools(f.bot, worker.id, true).some(tool => tool.function.name === 'browser'), true));
});

test('in a pinned turn fetch_page is labelled as a separate logged-out copy, and a browser-driving MCP server is refused', async t => {
  const f = setup();
  // A local page the user's own message names: fetch_page reaches loopback only then (lib/tools/pageFetch.ts). The label is
  // under test here, not the network boundary.
  const server = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'text/plain' }); response.end('Plain fixture text'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/page.txt`;
  // A new user turn while the Chrome tab is still selected keeps the turn pinned.
  addMessage(f.chat.id, 'user', `Compare it with ${url}.`);
  const pinned = await executeTool('fetch_page', { url }, f.context);
  assert.match(pinned.result.note, /separate, logged-out copy, not the user's selected Chrome tab or window/);
  const other = createConversation('Research elsewhere', f.bot.id); addMessage(other.id, 'user', `Read ${url}.`);
  const plain = await executeTool('fetch_page', { url }, { ...f.context, conversationId: other.id, runId: undefined, signal: undefined });
  assert.equal(plain.result.note, undefined, 'only a pinned turn gets the label');
  const { browserDriverServer } = await import('../lib/integrations/browserTarget.ts');
  assert.equal(browserDriverServer({ id: 'playwright', name: 'Playwright', command: 'npx', args: ['@playwright/mcp@0.0.41'] }), true);
  assert.equal(browserDriverServer({ id: 'chrome-devtools', name: 'Chrome DevTools', command: 'npx', args: ['chrome-devtools-mcp'] }), true);
  assert.equal(browserDriverServer({ id: 'comfyui', name: 'ComfyUI', command: 'uvx', args: ['hh-mcp-comfyui==2025.7.1.1'] }), false);
  process.env.SPARK_CHAT_CONFIG_FILE = join(f.temp.path, 'config.env');
  const { saveMcpServer } = await import('../lib/integrations/mcpServers.ts');
  await saveMcpServer({ id: 'playwright', name: 'Playwright', transport: 'stdio', command: 'npx', args: ['@playwright/mcp@0.0.41'], enabled: true });
  await assert.rejects(executeTool('mcp_call', { server: 'playwright', tool: 'browser_navigate', arguments: '{"url":"https://fixture.example"}' }, f.context),
    error => error.code === 'browser_target_selected' && /^Not run: the MCP server Playwright would open another browser/.test(error.message));
  assert.equal(pendingApprovals(f.chat.id).length, 0, 'refused before the server was started or anyone was asked');
});
