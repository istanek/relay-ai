// Real Relay/Fixer renderer + server + Chrome MV3 extension and loopback bridge.
// Only model replies and Chrome screenshot bytes are synthetic. Native source
// enumeration is replaced with an empty fixture; no desktop/user-profile access.
// Run: node scripts/ui-chrome-browser-pairing.mjs <isolated release stage> [--jev-enabled]
// --jev-enabled deliberately returns a missing-target judgment from a local
// mock judge, then verifies that only the scoped Chrome read can resolve it.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { _electron } from 'playwright';
import { appWindow, fakeProvider, fixerRuntime, jevAnswers, reply, tempWorkspace } from '../tests/helpers.mjs';
import { createChromeFixture, waitFor, delay } from './chrome-mv3-fixture.mjs';

const stage = resolve(process.argv[2] || '.release/chrome-browser-pairing-build');
const buildDir = process.env.SPARK_BUILD_DIR || '.next-release';
const judgeEnabled = process.argv.includes('--jev-enabled');
const temp = tempWorkspace(), output = resolve('tests/.tmp/ui-chrome-browser-pairing');
mkdirSync(output, { recursive: true });
assert.ok(existsSync(join(stage, buildDir, 'standalone')), `Missing prepared build: ${buildDir}`);
let app, page, chrome, prompt = '', turn = 0, callId = 0, observed = [], judgments = [], lifecyclePhase = 'setup';
const failures = [], results = [], runtimeDiagnostics = [];
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (body.questions) {
    judgments.push(Object.keys(body.questions));
    return response.end(JSON.stringify(jevAnswers(body, { request_brief: 'missing_target' })));
  }
  if (request.method === 'GET') return response.end(JSON.stringify(request.url.endsWith('/props')
    ? { modalities: { vision: true } } : { data: [{ id: 'screen-fixture' }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: 'Chrome fixture' }, finish_reason: 'stop' }] }));
  try {
    const user = body.messages.findLastIndex(message => message.role === 'user' && message.content === prompt);
    assert.ok(user >= 0, 'The actual user task must reach the provider');
    const result = body.messages.slice(user + 1).findLast(message => message.role === 'tool');
    if (!result) {
      assert.equal(turn, 1, 'Subsequent selected-Chrome user turns must complete their current-tab preflight before the first provider request');
      assert.ok(body.tools?.some(tool => tool.function?.name === 'read_chrome_tab'), 'Paired primary bot must offer the active Chrome tool');
      if (judgments.some(keys => keys.includes('request_brief'))) assert.deepEqual(body.tools.map(tool => tool.function.name), ['read_chrome_tab'],
        'An uncertain first target may offer only the narrowly scoped Chrome read until image evidence arrives');
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(`data: ${JSON.stringify({ model: 'screen-fixture', choices: [{ delta: { tool_calls: [
        { index: 0, id: `browser_pairing_${++callId}`, type: 'function', function: { name: 'read_chrome_tab', arguments: '{}' } },
      ] } }] })}\r\n\r\n`);
      return response.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\r\n\r\ndata: [DONE]`);
    }
    assert.equal(result.name, 'read_chrome_tab');
    const data = JSON.parse(result.content);
    assert.equal(data.error, undefined, 'The first actual page request must return a frame');
    assert.equal(data.sourceKind, 'chrome_tab'); assert.equal(typeof data.frame_id, 'string');
    assert.ok(body.messages.slice(user + 1).some(message => Array.isArray(message.content)
      && message.content.some(part => part.type === 'image_url')), 'Real tool must inject synthetic screenshot pixels');
    assert.equal(data.controlEnabled, turn === 2, 'Only a same-tab continuation may retain its previously granted control');
    observed.push({ turn, controlEnabled: data.controlEnabled, sourceKind: data.sourceKind });
    reply(response, { content: `Owned browser task ${turn} completed.` });
  } catch (error) {
    failures.push(error.message);
    reply(response, { content: 'Owned browser fixture failed.' });
  }
}, { metadata: true });

async function api(path, body) {
  return page.evaluate(async ({ path, body }) => {
    const response = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
    const value = await response.json(); if (!response.ok) throw new Error(JSON.stringify(value)); return value;
  }, { path, body });
}
async function readScope() {
  return app.evaluate(() => {
    const share = globalThis.__sparkScreenShare;
    return share ? { id: share.id, sourceId: globalThis.__sparkScreenPicker.target()?.id, conversationId: share.conversationId,
      botId: share.botId, control: Boolean(share.control), inputApproval: share.control?.inputApproval ?? 'each_action' } : null;
  });
}
async function task(text, number) {
  prompt = text; turn = number; lifecyclePhase = `task-${number}`;
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  await page.getByRole('button', { name: /^Send message$|^Send$/ }).click();
  await Promise.race([
    page.getByText(`Owned browser task ${number} completed.`, { exact: true }).waitFor({ timeout: 60_000 }),
    page.getByText('Owned browser fixture failed.', { exact: true }).waitFor({ timeout: 60_000 }).then(() => { throw new Error(failures.at(-1)); }),
  ]);
  await page.getByRole('button', { name: /^Stop agent$|^Stop run$/ }).waitFor({ state: 'hidden', timeout: 45_000 });
  assert.equal(await page.getByRole('dialog', { name: 'Pair Chrome browser' }).count(), 0, 'Page requests must not open a pairing dialog');
}

try {
  for (const portable of [false, true]) {
    const label = portable ? 'Fixer' : 'Relay', profile = join(temp.path, label);
    mkdirSync(profile, { recursive: true }); observed = []; judgments = []; lifecyclePhase = 'setup';
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|TYPESAFE_|SEARCH_|AGENT_|OLLAMA_|IMAGE_GENERATOR_|MCP_|NEXT_|__NEXT_)/i.test(key)) delete env[key];
    delete env.ELECTRON_RUN_AS_NODE;
    Object.assign(env, { SPARK_BUILD_DIR: buildDir, SPARK_CHAT_PROFILE: profile, SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'),
      SPARK_CHAT_DB: join(profile, 'chat.db'), SPARK_AGENT_HOME: join(profile, 'agent'), AGENT_WORKSPACE: join(profile, 'workspace'),
      SPARK_DEFAULT_TEAM: 'presets', SPARK_MCP_HIDDEN: '*', TYPESAFE_ENABLED: 'false', OLLAMA_LAN_DISCOVERY: 'false',
      AGENT_AUTO_LEARN: 'false', LLM_ENDPOINTS: 'test', LLM_TEST_URL: provider.url, LLM_TEST_TYPE: 'openai',
      LLM_TEST_LABEL: 'Fixture', LLM_MODEL: 'screen-fixture' });
    if (judgeEnabled) Object.assign(env, { TYPESAFE_ENABLED: 'true', TYPESAFE_API_KEY: 'owned-browser-fixture-key', TYPESAFE_BASE_URL: provider.url });
    if (portable) Object.assign(env, { SPARK_PORTABLE_FIXER: '1', SPARK_PORTABLE_ROOT: profile });
    // 2026-11-13: Fixer starts from fixerRuntime() of tests/helpers.mjs. Portable mode takes no SPARK_* variable from
    // its launch (5c6f9ff), so SPARK_BUILD_DIR never reached it and it looked for <stage>/.next/standalone, which a
    // release stage does not have: "the app window did not open". Until be2471a this check put a .next junction into
    // the stage itself.
    const runtime = portable ? fixerRuntime(stage, buildDir, join(temp.path, 'fixer-runtime')) : stage;
    app = await _electron.launch({ executablePath: resolve('node_modules/electron/dist/electron.exe'),
      args: [join(runtime, 'electron/main.js')], cwd: profile, env, timeout: 60_000 });
    app.process().stderr.on('data', chunk => {
      process.stderr.write(chunk);
      if (/ECONNRESET|uncaughtException/.test(chunk.toString())) runtimeDiagnostics.push({ app: label, phase: lifecyclePhase, category: 'connection-reset' });
    });
    page = await appWindow(app, 45_000); page.setDefaultTimeout(20_000);
    page.on('pageerror', error => failures.push(error.message));
    if (portable) {
      await page.waitForURL('**/portable');
      await api('/api/portable', { action: 'save', connection: { baseUrl: provider.url, model: 'screen-fixture', type: 'openai' },
        apiKey: 'fixture-only', commands: 'ask', readFolders: [] });
      await page.reload(); await page.getByRole('button', { name: 'Settings', exact: true }).waitFor();
    } else await page.getByRole('button', { name: 'Model', exact: true }).filter({ hasText: 'screen-fixture' }).waitFor();
    await app.evaluate(() => {
      // No native sources, screenshots or input. Preserve the actual Chrome
      // transport methods and production request dispatcher unchanged.
      const picker = globalThis.__sparkScreenPicker;
      globalThis.__sparkScreenPicker = { ...picker, sources: async () => [] };
    });
    const image = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = 900; canvas.height = 560;
      const ctx = canvas.getContext('2d'); ctx.fillStyle = '#152030'; ctx.fillRect(0, 0, 900, 560);
      ctx.fillStyle = '#ffffff'; ctx.font = '30px sans-serif'; ctx.fillText('Owned browser fixture', 50, 80);
      return canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
    });
    chrome = await createChromeFixture({ root: join(profile, 'chrome'), source: stage, image });
    await chrome.launch();
    const setup = await chrome.tab('chrome://extensions/'), popup = await chrome.openPopup(setup);
    // The redesigned composer keeps the idle sources in the Add source menu (app/SourceMenu.tsx); Chrome is a row of it.
    const addSource = page.getByRole('button', { name: 'Add source', exact: true });
    const chromeSource = page.getByRole('button', { name: 'Chrome', exact: true });
    await addSource.click();
    await chromeSource.click();
    await page.getByRole('button', { name: 'Pair Chrome browser', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Pair Chrome browser', exact: true });
    await dialog.waitFor();
    const code = await dialog.getByLabel('Chrome pairing code', { exact: true }).innerText();
    assert.match(code, /^\d+\.[a-f0-9]{32}$/);
    await chrome.pairFromPopup(popup, code);
    await dialog.waitFor({ state: 'hidden' });
    // 2026-12-19, the owner's decision: the page says by itself again that the browser is paired, as it did until the
    // redesign (840a18e8), which left it behind a click: in the Chrome row of the Add source menu (app/SourceMenu.tsx)
    // and in the Chrome dialog (app/ScreenShare.tsx). The sentence stands in the bar of the sources, with the menu
    // closed (app/ScreenShare.tsx, lib/client/chromePairing.ts).
    const confirmation = page.getByText('Chrome paired. Ask about your current page in chat.', { exact: true });
    await confirmation.waitFor();
    assert.equal(await page.locator('.rs-source-list').isVisible(), false, 'The page confirms the pairing with the Add source menu closed');
    const pairedPng = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http')).webContents.capturePage()).toPNG().toString('base64'));
    writeFileSync(join(output, `${label.toLowerCase()}-paired.png`), Buffer.from(pairedPng, 'base64'));
    // The Chrome row says it too. The menu only shows what the page already knows and asks Relay nothing, so the
    // confirmation stays where it is while the menu is open.
    await addSource.click();
    await chromeSource.getByText('Paired · idle', { exact: true }).waitFor();
    assert.equal(await confirmation.isVisible(), true, 'Opening the Add source menu leaves the confirmation in place');
    await chrome.closeTarget(popup);
    await delay(500);
    assert.equal(await readScope(), null, 'Pairing a browser must not start a shared source');
    assert.equal(await app.evaluate(() => globalThis.__sparkChromeTabs.active()), false);
    assert.equal(await app.evaluate(() => globalThis.__sparkChromeTabs.hasRemembered()), true);
    assert.equal(chrome.events.filter(event => ['tab_access', 'debugger_attach_requested', 'synthetic_capture'].includes(event.event)).length, 0,
      'Opening, pairing and closing the actual popup on chrome://extensions must not access a page');
    console.log(`${label}: real popup browser pairing passed without any tab access`);
    // The dialog comes only now, from the menu left open above. Opening it and closing it each send Relay a stop
    // (open and closePicker in app/ScreenShare.tsx), which drops a shared source and resets the Chrome bridge
    // (stopSharedScreen in lib/integrations/sharedScreen.ts): before the assertions above that would have made them
    // true whatever pairing had started. The last stop is awaited, so it cannot reach Relay during the first task.
    await chromeSource.click();
    const paired = page.getByRole('dialog', { name: 'Chrome browser', exact: true });
    await paired.getByText('Chrome paired · no tab shared', { exact: true }).waitFor();
    await paired.getByText('Ask about a page in chat. Chrome connects its active tab when automatic reading is enabled in the extension.', { exact: true }).waitFor();
    await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/screen' && response.request().postDataJSON()?.action === 'stop'),
      paired.getByRole('button', { name: 'Cancel screen selection', exact: true }).click(),
    ]);
    await paired.waitFor({ state: 'hidden' });
    // Opening a source dialog was the next thing done with a source: the confirmation went with it and does not return.
    assert.equal(await confirmation.count(), 0, 'A pairing is confirmed until the next source dialog is opened');

    const first = await chrome.tab(chrome.url('first-user-task'));
    await task('Jaká je tady hlavní informace?', 1);
    // While a tab is shared the redesign leaves its name, Stop control and Stop sharing in the bar. The preview, Allow tab
    // control and the permission to act without asking are in Sharing details (app/ScreenShare.tsx), which stays open
    // across both of them and is closed by its own button.
    const details = page.getByRole('button', { name: 'Sharing details', exact: true });
    const closeDetails = page.getByRole('button', { name: 'Close details', exact: true });
    await details.click();
    await page.locator('.rs-screen-preview').waitFor();
    const firstScope = await readScope(); assert.ok(firstScope?.sourceId.startsWith('chrome:')); assert.equal(firstScope.control, false);
    await page.getByRole('button', { name: 'Allow tab control', exact: true }).click();
    await page.getByRole('button', { name: 'Stop control', exact: true }).waitFor();
    await page.getByRole('checkbox', { name: 'Allow clicks, typing and keys without asking', exact: true }).click();
    await waitFor(async () => (await readScope())?.inputApproval === 'session', 10_000, 'explicit session control');
    await closeDetails.click();
    await task('Vysvětli mi podrobněji první odstavec.', 2);
    const sameScope = await readScope();
    assert.equal(sameScope.id, firstScope.id, 'A same-tab next prompt must keep the existing source');
    assert.equal(sameScope.control, true, 'A same-tab continuation keeps explicit input permission');

    await chrome.tab(chrome.url('second-user-task', true));
    await delay(1000);
    assert.equal(await chrome.evaluate(first, 'document.visibilityState'), 'hidden', 'The former shared tab must actually be in the background');
    assert.equal((await readScope()).id, firstScope.id, 'Merely activating another tab must not retarget an active task');
    await task('A co je napsáno tady?', 3);
    const secondScope = await readScope();
    assert.equal(secondScope.conversationId, firstScope.conversationId); assert.equal(secondScope.botId, firstScope.botId);
    assert.notEqual(secondScope.sourceId, firstScope.sourceId, 'The next ordinary user prompt must choose the new active tab');
    assert.equal(secondScope.control, false); assert.equal(secondScope.inputApproval, 'each_action');
    // The new tab's share is a new bar, so its Sharing details start closed. Close details is always in them: waiting
    // for it waits for the details to be open, not for the control counted on the next line.
    await details.click(); await closeDetails.waitFor();
    assert.equal(await page.getByRole('button', { name: 'Allow tab control', exact: true }).count(), 1);
    assert.equal(chrome.events.filter(event => event.event === 'http' && event.route === '/pair-browser' && event.status === 200).length, 1,
      'All subsequent tasks must reuse the one browser pairing');
    assert.equal(chrome.events.filter(event => event.event === 'prohibited_input').length, 0);
    // Capture only the owned Electron app surface for layout evidence.
    const png = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http')).webContents.capturePage()).toPNG().toString('base64'));
    writeFileSync(join(output, `${label.toLowerCase()}.png`), Buffer.from(png, 'base64'));
    await closeDetails.click();
    lifecyclePhase = 'stop-sharing';
    await page.getByRole('button', { name: 'Stop sharing', exact: true }).click();
    await waitFor(async () => !(await readScope()), 10_000, 'explicit stop');
    assert.equal(await app.evaluate(() => globalThis.__sparkChromeTabs.hasRemembered()), true);
    results.push({ app: label, chrome: chrome.version, pairedOnce: true, tasks: observed, actualChromeCapture: false,
      desktopCapture: false, input: false, sources: chrome.sources, missingTargetJudgments: judgments.filter(keys => keys.includes('request_brief')).length });
    if (judgeEnabled && !portable) assert.ok(judgments.some(keys => keys.includes('request_brief')), 'The final fixture must exercise the actual missing-target judgment');
    writeFileSync(join(output, `${label.toLowerCase()}-events.json`), JSON.stringify(chrome.events, null, 2));
    lifecyclePhase = 'closing-isolated-chrome';
    console.log(`${label}: all task and explicit-stop assertions complete; closing isolated fixtures`);
    await chrome.dispose(); chrome = null; lifecyclePhase = 'closing-isolated-app'; await app.close(); app = null;
    console.log(`PASS ${label}: actual browser-only pairing, no tab access at setup, three real user tasks, active-tab replacement, same-tab grant retention and readonly new-tab scope`);
  }
  assert.deepEqual(failures, []);
} catch (error) {
  console.error(error.stack || error); process.exitCode = 1;
} finally {
  if (chrome) {
    writeFileSync(join(output, 'failure-events.json'), JSON.stringify(chrome.events, null, 2));
    await chrome.dispose().catch(() => {});
  }
  if (app) await app.close().catch(() => {});
  await provider.close();
  writeFileSync(join(output, 'result.json'), JSON.stringify({ results, failures, runtimeDiagnostics }, null, 2));
  temp.cleanup();
}
