import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import electronPath from 'electron';
import { _electron } from 'playwright';
import { appWindow, tempWorkspace, launchFolder, fakeProvider, reply } from './helpers.mjs';

// Real desktop + local fake model. The multi-agent layout uses a synthetic API snapshot;
// backend provenance and per-attempt isolation are covered by team-collaboration.test.mjs.
const root = dirname(dirname(fileURLToPath(import.meta.url))), build = process.env.SPARK_BUILD_DIR;
if (!build) throw new Error('Set SPARK_BUILD_DIR to the production build to verify.');
const temp = tempWorkspace(), output = join(root, 'tests/.tmp/ui-team-panel');
mkdirSync(output, { recursive: true });
let stream;
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === 'GET') return response.end(JSON.stringify({ data: [{ id: 'fixture' }] }));
  if (body.stream) { stream = response; return; }
  response.end(JSON.stringify({ choices: [{ message: { content: 'Health fixture' }, finish_reason: 'stop' }] }));
}, { metadata: true });
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: 'production', SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: join(temp.path, 'profile'), SPARK_CHAT_DB: join(temp.path, 'test.db'),
  SPARK_CHAT_CONFIG_FILE: join(temp.path, 'config.env'), SPARK_AGENT_HOME: join(temp.path, 'agent'), SPARK_LOG_DIR: join(temp.path, 'logs'), AGENT_WORKSPACE: join(temp.path, 'workspace'),
  OLLAMA_LAN_DISCOVERY: 'false', LLAMA_MODEL_DIRS: join(temp.path, 'no-models'), LLM_ENDPOINTS: 'fixture', LLM_FIXTURE_URL: provider.url, LLM_FIXTURE_TYPE: 'openai', LLM_MODEL: 'fixture',
  SPARK_TEAM_VIEW_ON_TASK: 'open', AGENT_AUTO_LEARN: 'false', TYPESAFE_ENABLED: 'false', SPARK_MCP_HIDDEN: '*', SPARK_MCP_SERVERS: '' });
const launcher = join(temp.path, 'launch.cjs');
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);});import(${JSON.stringify(pathToFileURL(join(root, 'electron/main.js')).href)});`);
let app;
const errors = [], checks = [];
try {
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const resize = (width, height) => app.evaluate(({ BrowserWindow }, size) => { const win = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http')); win.setMinimumSize(320, 500); win.setContentSize(size.width, size.height); }, { width, height });
  const capture = async name => {
    // Prime the hidden Electron surface so a resize or tab switch has actually been painted in the proof.
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const { webContents } = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith('http'));
      const frame = () => webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
      await frame();
      await new Promise(resolve => setTimeout(resolve, 350));
      return (await frame()).toPNG().toString('base64');
    });
    writeFileSync(join(output, name + '.png'), Buffer.from(png, 'base64'));
  };
  const details = page.getByRole('region', { name: 'Selected agent details' });
  const assertSelectedVisible = async name => {
    await details.getByRole('heading', { name, exact: true }).waitFor();
    assert.ok(await details.evaluate(element => {
      const header = element.querySelector('header'), rect = header.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return rect.top >= 0 && rect.bottom <= innerHeight && header.contains(hit);
    }), `${name}'s details are visible without scrolling after selection`);
    assert.equal(await page.getByRole('tab', { name: 'Team', exact: true }).getAttribute('aria-selected'), 'true');
  };
  await page.getByRole('button', { name: 'New chat', exact: true }).waitFor();
  await page.evaluate(() => fetch('/api/ui-preferences', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ theme: 'black' }) }));
  await page.evaluate(() => localStorage.setItem('spark-chat.choice', JSON.stringify({ endpoint: 'fixture', model: 'fixture' })));
  await page.reload(); await resize(1680, 1100);
  const sessionToken = await app.evaluate(() => globalThis.__sparkChatHttpSession.token);
  let mode = 'real', polls = 0;
  const transfers = [];
  // What the synthetic agents run on. Picaso's name fits a card and Mia's is longer than any card, so it must be cut.
  // Einstein is a retrieved source, no run, and has no model. The task's own run keeps what the app recorded for it
  // (`recorded`), and so does a synthetic run that is added later. The label is the one of teamModelLabel
  // (lib/client/teamActivityPresentation.ts), which the card of the map, its details and the Session panel all use.
  const models = { picaso: { model: 'glm-5.3-flash', connection: 'GB300' },
    mia: { model: 'nvidia/nemotron-3-super-120b-a12b-instruct-q8_0', connection: 'Local llama.cpp on this computer' } };
  const modelLabel = run => [run.model, run.connection].filter(Boolean).join(' · ');
  let recorded = '';
  await page.route('**/api/runs/*/activity', async route => {
    polls++;
    if (mode === 'error') return route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } });
    const response = await route.fetch({ headers: { ...route.request().headers(), 'x-spark-desktop-session': sessionToken } });
    const data = await response.json();
    if (data.nodes?.[0]) recorded = modelLabel(data.nodes[0]);
    if (mode === 'return' && data.nodes) {
      const spark = { id: 'spark', name: 'Spark', avatar: 'S', color: '#8bceb3' };
      const mia = { id: 'mia', name: 'Mia', avatar: 'M', color: '#aa88ff' };
      Object.assign(data.nodes[0], { bot: spark, transferredFrom: mia, transferredAt: 200, handoffs: [
        { id: 'out', from: spark, to: mia, at: 100 }, { id: 'back', from: mia, to: spark, at: 200 },
      ] });
      data.running = false;
    }
    if (['team', 'large', 'retry', 'nested', 'recorded'].includes(mode) && data.nodes) {
      const rootNode = data.nodes[0];
      rootNode.bot = { id: 'spark', name: 'Spark', avatar: '♧', color: '#8bceb3' }; rootNode.role = 'Orchestrator'; rootNode.status = 'Coordinating';
      const worker = (id, name, role, status, state, avatar, color) => ({ ...rootNode, id, runId: id, bot: { id, name, avatar, color }, role, status, state, detail: id === 'mia' ? 'Connecting tasks, filters, and storage. Working from the shared design and storage guidance.' : 'Recorded activity for the layout fixture.', task: 'Build a simple task list app.' });
      data.title = 'Task list · build'; data.phase = 'work';
      data.nodes = [rootNode, worker('picaso', 'Picaso', 'UI design', 'Design shared', 'completed', '♧', '#d9b058'), worker('mia', 'Mia', 'Implementation', 'Building app', 'working', 'M', '#b49af9'), worker('einstein', 'Einstein', 'From another chat', 'Context retrieved', 'source', 'E', '#9b9ba6')];
      Object.assign(data.nodes[1], models.picaso); Object.assign(data.nodes[2], models.mia);
      delete data.nodes[3].model; delete data.nodes[3].connection;
      data.edges = [{ id: 'a', from: data.runId, to: 'picaso', kind: 'assignment', label: 'Assigned task' }, { id: 'b', from: data.runId, to: 'mia', kind: 'assignment', label: 'Assigned task' }, { id: 'c', from: 'picaso', to: 'mia', kind: 'context', label: 'Context retrieved' }, { id: 'd', from: 'einstein', to: 'mia', kind: 'context', label: 'Context retrieved' }];
      data.edges[2].signals = transfers;
      if (mode === 'recorded') {
        data.running = false; data.ended = Date.now();
        data.edges[0].signals = [{ id: 'assignment-a', at: transfers[0].at - 1 }];
        data.edges[2].signals = transfers.slice(0, 1);
      }
      if (mode === 'retry') {
        Object.assign(data.nodes[1], { status: 'Limit reached', state: 'attention', ended: Date.now() - 1000 });
        data.nodes.push({ ...worker('picaso-retry', 'Picaso', 'UI design', 'Responding', 'working', '♧', '#d9b058'),
          bot: data.nodes[1].bot, started: Date.now(), ended: null });
        data.edges.push({ id: 'retry', from: data.runId, to: 'picaso-retry', kind: 'assignment', label: 'Assigned task' });
      }
      if (mode === 'nested') {
        // The same Mia contributes directly to Spark and as a reader for Picaso. An unrelated working
        // Picaso comes first, so losing the user's selection cannot accidentally select Mia by default.
        Object.assign(data.nodes[1], { work: 'read', state: 'working', status: 'Reviewing design', ended: null });
        data.nodes.push({ ...worker('mia-research', 'Mia', 'Reader', 'Notes shared', 'completed', 'M', '#b49af9'),
          bot: data.nodes[2].bot, work: 'read', task: 'Review the filter design.', ended: transfers[2].at });
        data.edges.push(
          { id: 'read', from: 'picaso', to: 'mia-research', kind: 'assignment', label: 'Assigned task' },
          { id: 'notes', from: 'picaso', to: 'mia-research', kind: 'context', label: 'Context retrieved', signals: [{ id: 'notes-v1', at: transfers[1].at }] },
          { id: 'result', from: 'mia-research', to: 'picaso', kind: 'context', label: 'Result delivered', signals: [{ id: 'result-v1', at: transfers[2].at }] },
        );
      }
      if (mode === 'large') {
        data.nodes.push(worker('fixer', 'Fixer', 'Verification', 'Review completed', 'completed', 'F', '#8bceb3'), worker('mia-followup', 'Mia', 'Implementation', 'Applying review', 'working', 'M', '#b49af9'));
        data.edges.push({ id: 'e', from: 'mia', to: 'fixer', kind: 'assignment', label: 'Assigned task' }, { id: 'f', from: 'fixer', to: 'mia-followup', kind: 'assignment', label: 'Assigned task' });
      }
    }
    return route.fulfill({ response, json: data });
  });
  const input = page.getByRole('textbox', { name: 'Message', exact: true });
  await input.fill('Create a file named panel-fixture.txt with a short greeting.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  // This check's own profile opens Team with a task (SPARK_TEAM_VIEW_ON_TASK above); as a user gets the app, Team stays
  // closed until its button is pressed (scripts/ui-team-view-default.mjs). Files now contains both the folder and the document.
  const team = page.getByRole('tab', { name: 'Team', exact: true }), browser = page.getByRole('tab', { name: 'Browser' }), code = page.getByRole('tab', { name: /^Files\b/ });
  await team.waitFor(); assert.equal(await team.getAttribute('aria-selected'), 'true');
  const map = page.locator('.sp-team-view[data-graph="true"] .sp-team-map');
  const byTask = page.getByRole('button', { name: 'By task', exact: true });
  const byAgent = page.getByRole('button', { name: 'By agent', exact: true });
  const assertGrouping = async grouped => {
    assert.equal(await byTask.getAttribute('aria-pressed'), String(!grouped));
    assert.equal(await byAgent.getAttribute('aria-pressed'), String(grouped));
  };
  // A card of the map names the model its agent runs on, on the card itself (owner's word of 2026-12-19; before the
  // redesign the card had the line, the redesign kept it only in the details of the selected card). The line is cut
  // where the card ends: no tooltip holds the rest, the details and the Session panel have the whole name.
  const card = bot => map.locator(`.sp-team-node[data-bot-id="${bot}"]`);
  const modelOf = bot => card(bot).locator('.sp-team-model');
  const modelLine = bot => modelOf(bot).evaluate(line => {
    const box = line.getBoundingClientRect(), own = line.closest('.sp-team-node').getBoundingClientRect();
    return { cut: line.scrollWidth > line.clientWidth, overflow: getComputedStyle(line).textOverflow,
      inside: box.left >= own.left - 1 && box.right <= own.right + 1, tooltip: !!line.closest('[title]') };
  });
  await map.locator('.sp-team-node').first().waitFor();
  await assertGrouping(false);
  assert.equal(await map.locator('.sp-team-node').count(), 1); checks.push('send opens Team with the real single owner');
  assert.ok(recorded, 'the real run recorded the model it was started with');
  assert.equal(await map.locator('.sp-team-node .sp-team-model').innerText(), recorded, 'the single owner\'s card names the model of its run');
  await browser.click(); await page.getByText('When the agent opens a page, its live view will appear here.').waitFor();
  await browser.press('ArrowRight'); assert.equal(await code.getAttribute('aria-selected'), 'true'); await code.press('Home'); assert.equal(await team.getAttribute('aria-selected'), 'true'); checks.push('keyboard tab navigation');
  // Observe insertions so a short animation cannot disappear between two Playwright reads.
  await map.locator('.sp-team-node').waitFor();
  const watchTransfers = () => page.locator('.sp-team-view').evaluateHandle(element => {
    const ids = [], selector = '.sp-team-signal[data-link]';
    const observer = new MutationObserver(records => {
      for (const record of records) for (const added of record.addedNodes) {
        if (!(added instanceof Element)) continue;
        if (added.matches(selector)) ids.push(added.dataset.link);
        for (const child of added.querySelectorAll(selector)) ids.push(child.dataset.link);
      }
    });
    observer.observe(element, { childList: true, subtree: true });
    return { ids, observer };
  });
  const watcher = await watchTransfers();
  const seen = () => watcher.evaluate(({ ids }) => ids);
  const signals = map.locator('.sp-team-signal[data-link]');
  const pollOnce = async () => {
    // The following request is scheduled only after the preceding snapshot has been read.
    await page.waitForResponse('**/api/runs/*/activity');
    await page.waitForRequest('**/api/runs/*/activity');
  };
  transfers.push({ id: 'design-v1', at: Date.now() });
  mode = 'team'; await page.locator('[data-agent-id="agent:mia"]').waitFor();
  await page.locator('[data-agent-id="agent:mia"]').click();
  const miaDetail = details.getByText(/Connecting tasks/);
  await miaDetail.waitFor();
  const links = map.locator('.sp-team-connections > path');
  await links.nth(3).waitFor({ state: 'attached' });
  assert.equal(await links.count(), 4);
  assert.ok(await links.evaluateAll(paths => paths.every(path => path.getTotalLength() > 0)), 'each recorded relationship draws a connecting line');
  assert.equal(await map.locator('.sp-team-connections > path[data-related="true"]').count(), 3, 'selecting Mia highlights one assignment and two sources');
  const connections = details.getByRole('group', { name: 'Connections for Mia' });
  assert.equal(await connections.getByRole('button').count(), 3);
  assert.equal(await card('picaso').getAttribute('aria-pressed'), 'false');
  assert.equal(await modelOf('picaso').innerText(), modelLabel(models.picaso), 'a card that is not selected names its model');
  assert.equal(await modelOf('mia').innerText(), modelLabel(models.mia));
  assert.equal(await modelOf('spark').innerText(), recorded, 'the task\'s own card names the model its run recorded');
  assert.equal(await modelOf('einstein').count(), 0, 'a retrieved source is no run: its card has no line for a model and no placeholder');
  assert.equal(await card('picaso').getAttribute('aria-label'), `Picaso, UI design, Design shared, ${modelLabel(models.picaso)}`, 'the card\'s name for a screen reader ends with its model');
  assert.equal(await card('einstein').getAttribute('aria-label'), 'Einstein, From another chat, Context retrieved');
  assert.deepEqual(await modelLine('mia'), { cut: true, overflow: 'ellipsis', inside: true, tooltip: false }, 'a model name longer than the card is cut with an ellipsis inside the card');
  assert.equal((await modelLine('picaso')).cut, false, 'a name that fits is shown whole');
  assert.equal(await details.locator('[data-team-model]').innerText(), `Model: ${modelLabel(models.mia)}`, 'the details of the selected card keep the whole name');
  await capture('team-wide'); checks.push('synthetic collaboration map and selected context sources', 'each card names its model, a long name is cut, a source has none');
  const initial = await seen();
  assert.equal(initial.filter(id => id === 'c').length, 1, 'Picaso sharing the design with Mia animates the new connection once');
  await signals.first().waitFor({ state: 'detached' });
  await pollOnce();
  assert.deepEqual(await seen(), initial, 'polling unchanged transfers must not replay them');
  transfers.push({ id: 'design-v2', at: Date.now() });
  await page.waitForFunction(({ ids }) => ids.filter(id => id === 'c').length >= 2, watcher);
  await signals.first().waitFor({ state: 'detached' });
  assert.deepEqual(await seen(), [...initial, 'c'], 'a new transfer animates only its existing route');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  transfers.push({ id: 'design-v3', at: Date.now() });
  await pollOnce();
  assert.deepEqual(await seen(), [...initial, 'c'], 'reduced motion suppresses live signals');
  await watcher.evaluate(({ observer }) => observer.disconnect());
  await watcher.dispose();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  checks.push('live transfers animate once per event, including repeated use of one route, and respect reduced motion');
  // Reopen on a finished snapshot. The user controls playback, and undated legacy arrows remain static.
  await browser.click(); mode = 'recorded'; await team.click();
  const replay = page.getByRole('button', { name: 'Replay', exact: true });
  await replay.waitFor();
  assert.equal(await signals.count(), 0, 'archived activity must not masquerade as fresh messages');
  await replay.click();
  await map.locator('.sp-team-signal[data-link="a"]').waitFor({ state: 'attached' });
  assert.match(await page.locator('.sp-team-current').innerText(), /Spark → Picaso/);
  assert.equal(await map.locator('.sp-team-model').count(), 3, 'the three agents\' cards keep their model lines while the transfers replay');
  await map.locator('.sp-team-signal[data-link="c"]').waitFor({ state: 'attached' });
  await page.getByRole('button', { name: 'Stop replay' }).click();
  assert.equal(await signals.count(), 0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: 'Step through' }).click();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  assert.match(await page.locator('.sp-team-current').innerText(), /Picaso → Mia/);
  assert.equal(await signals.count(), 0, 'stepping shows the selected route without animation');
  assert.deepEqual(await map.locator('.sp-team-model').allInnerTexts(), [recorded, modelLabel(models.picaso), modelLabel(models.mia)], 'and while they are stepped through');
  await capture('team-step-through');
  await page.getByRole('button', { name: 'Finish', exact: true }).click();
  await browser.click(); mode = 'return'; await team.click();
  await map.locator('.sp-map-before').waitFor();
  assert.equal(await map.locator('.sp-map-before').count(), 1);
  assert.equal(await map.locator('.sp-team-connections > path.handoff').count(), 2);
  await page.getByRole('button', { name: 'Step through' }).click();
  assert.match(await page.locator('.sp-team-current').innerText(), /Spark → Mia/);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  assert.match(await page.locator('.sp-team-current').innerText(), /Mia → Spark/);
  await page.getByRole('button', { name: 'Finish', exact: true }).click();
  checks.push('both legs of a handoff back to the original owner replay in sequence');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await browser.click(); mode = 'team'; await team.click();
  await page.locator('[data-agent-id="agent:mia"]').click();
  checks.push('recorded transfers replay in time order, stop immediately, and allow static steps');
  await resize(1800, 1250);
  await capture('team-tall');
  const fill = await map.evaluate(element => element.clientHeight / element.closest('.sp-team-overview').clientHeight);
  assert.ok(fill >= 0.8, `three-row map occupies at least 80% of the overview at 1800×1250, got ${Math.round(fill * 100)}%`);
  checks.push(`three-row map occupies ${Math.round(fill * 100)}% of the tall overview`);
  await resize(1680, 1100);
  await details.getByRole('button', { name: 'Hide details', exact: true }).click();
  await miaDetail.waitFor({ state: 'hidden' });
  await details.getByRole('button', { name: 'Show details', exact: true }).click();
  await miaDetail.waitFor();
  checks.push('details collapse and expand independently of the map');
  await page.getByRole('button', { name: 'Show timeline', exact: true }).click();
  const timeline = page.getByRole('list', { name: 'Activity timeline', exact: true });
  await timeline.getByText('Task owner', { exact: true }).waitFor();
  assert.equal(await timeline.getByRole('listitem').count(), 3, 'two assignees and the owner, with source history separate');
  await page.getByRole('button', { name: 'Show map', exact: true }).click();
  await map.waitFor();
  await assertSelectedVisible('Mia');
  checks.push('the optional timeline and the map keep the selected agent');
  await page.locator('[data-agent-id="agent:picaso"]').click();
  mode = 'retry'; await details.locator('header').getByText('Responding', { exact: true }).waitFor();
  assert.equal(await page.locator('.sp-team-node').count(), 4, 'limit recovery reuses the existing agent card');
  assert.equal(await page.locator('[data-agent-id="agent:picaso-retry"]').count(), 0);
  assert.equal(await page.locator('[data-agent-id="agent:picaso"]').getAttribute('aria-pressed'), 'true', 'selection survives recovery');
  // The run that hit the limit ran on Picaso's model; its recovery runs on the model the task's own run recorded.
  // The bot's one card names the model of the run that works now.
  assert.notEqual(recorded, modelLabel(models.picaso));
  assert.equal(await modelOf('picaso').innerText(), recorded, 'a card of several runs names the model of the run it shows');
  // Both runs of the bot stay inspectable as assignments of its one card: the one that hit the limit and its recovery.
  const assignments = details.locator('.sp-team-assignments[aria-label="Assignments for Picaso"]');
  await assignments.getByRole('heading', { name: 'Assignments (2)', exact: true }).waitFor();
  await assignments.locator('summary').filter({ hasText: 'Limit reached' }).waitFor();
  await assignments.locator('summary').filter({ hasText: 'Responding' }).waitFor();
  await capture('team-retry'); checks.push('limit recovery keeps one card per bot, preserves selection and lists both assignments');
  mode = 'team'; await assignments.waitFor({ state: 'hidden' });
  mode = 'nested';
  const miaNodes = map.locator('.sp-team-node[data-bot-id="mia"]');
  await miaNodes.filter({ hasText: 'Notes shared' }).click();
  const assertNested = async grouped => {
    await assertGrouping(grouped);
    await assertSelectedVisible('Mia');
    assert.equal(await map.locator('.sp-team-node[aria-pressed="true"]').getAttribute('data-bot-id'), 'mia');
    assert.equal(await miaNodes.count(), grouped ? 1 : 2);
    const nodes = map.locator('.sp-team-node');
    assert.equal(await nodes.count(), grouped ? 4 : 5);
    const boxes = await nodes.evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()));
    assert.ok(boxes.every((box, i) => boxes.slice(i + 1).every(other =>
      box.right <= other.left || other.right <= box.left || box.bottom <= other.top || other.bottom <= box.top)), 'agent cards must not overlap');
    // In either grouping each agent's card names its model and the source's card has none. By task Mia has two cards,
    // each with the model of its own run; By agent her one card names the model of the run that still works.
    assert.equal(await map.locator('.sp-team-node:not(.source) .sp-team-model').count(), grouped ? 3 : 4);
    assert.equal(await map.locator('.sp-team-node.source .sp-team-model').count(), 0);
    assert.deepEqual((await miaNodes.locator('.sp-team-model').allInnerTexts()).sort(),
      (grouped ? [modelLabel(models.mia)] : [recorded, modelLabel(models.mia)]).sort());
    const curves = await links.evaluateAll(paths => paths.map(path => path.getAttribute('d')));
    assert.equal(curves.length, grouped ? 6 : 7, 'only the two equivalent context routes merge');
    assert.equal(new Set(curves).size, curves.length, 'every distinct transfer has its own curve');
  };
  await assertNested(false);
  const levels = await miaNodes.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
  assert.notEqual(levels[0], levels[1], 'Mia works on separate levels of the task tree');
  await pollOnce();
  await signals.first().waitFor({ state: 'detached' });
  const groupingWatch = await watchTransfers();
  await capture('team-by-task');
  await byAgent.click(); await assertNested(true);
  const miaAssignments = details.locator('.sp-team-assignments[aria-label="Assignments for Mia"]');
  assert.deepEqual(await miaAssignments.locator('[data-assignment-run]').evaluateAll(items => items.map(item => item.dataset.assignmentRun).sort()), ['mia', 'mia-research']);
  await capture('team-by-agent');
  await page.getByRole('button', { name: 'Show timeline', exact: true }).click();
  await timeline.waitFor();
  assert.equal(await timeline.getByRole('listitem').count(), 4, 'the timeline keeps Mia’s two assignments separate');
  await page.getByRole('button', { name: 'Show map', exact: true }).click();
  await map.waitFor(); await assertNested(true);
  await byTask.click(); await assertNested(false);
  await pollOnce(); await assertNested(false);
  assert.deepEqual(await groupingWatch.evaluate(({ ids }) => ids), [], 'regrouping and returning from the timeline must not cause transfers to replay');
  await groupingWatch.evaluate(({ observer }) => observer.disconnect());
  await groupingWatch.dispose();
  checks.push('grouping keeps both Mia assignments, selection and distinct routes without replaying transfers');
  await resize(1680, 900); mode = 'large'; await page.locator('[data-agent-id="agent:mia-followup"]').waitFor();
  const overview = page.locator('.sp-team-overview');
  assert.ok(await overview.evaluate(node => node.scrollHeight > node.clientHeight), 'deep team map needs scrolling');
  await page.locator('[data-agent-id="agent:picaso"]').click(); await assertSelectedVisible('Picaso');
  await page.locator('[data-agent-id="agent:mia"]').focus(); await page.locator('[data-agent-id="agent:mia"]').press('Enter'); await assertSelectedVisible('Mia');
  await details.getByRole('button', { name: /Einstein/ }).click(); await assertSelectedVisible('Einstein');
  await details.getByRole('button', { name: 'Open source chat' }).waitFor();
  await page.locator('[data-agent-id="agent:mia-followup"]').click(); await assertSelectedVisible('Mia');
  await details.getByText('Applying review', { exact: true }).waitFor();
  const scrollBefore = await overview.evaluate(node => node.scrollTop);
  await page.waitForTimeout(2400); await assertSelectedVisible('Mia');
  assert.ok(Math.abs(await overview.evaluate(node => node.scrollTop) - scrollBefore) < 2, 'polling preserves map scroll and selection');
  await capture('team-deep-selected'); checks.push('deep map keeps clicked, keyboard-selected and context-source details visible; polling preserves selection');
  mode = 'team'; await page.locator('[data-agent-id="agent:mia-followup"]').waitFor({ state: 'detached' });
  mode = 'error'; await page.getByText(/Updates unavailable/).waitFor();
  // Keep the failure active through the click: background polling must not remove Retry before it can be used.
  const retryRequest = page.waitForRequest('**/api/runs/*/activity');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await retryRequest;
  mode = 'team';
  await page.getByText(/Updates unavailable/).waitFor({ state: 'hidden' }); checks.push('stale state and retry');
  await resize(390, 844); await page.waitForTimeout(300);
  assert.ok(await page.locator('.sp-team-view').evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'map fits 390px');
  await page.locator('[data-agent-id="agent:picaso"]').click(); await assertSelectedVisible('Picaso');
  await page.locator('[data-agent-id="agent:mia"]').click(); await assertSelectedVisible('Mia');
  assert.ok(await overview.evaluate(node => node.scrollWidth <= node.clientWidth + 1), 'scrolling map fits 390px');
  assert.deepEqual(await modelLine('mia'), { cut: true, overflow: 'ellipsis', inside: true, tooltip: false }, 'the long model name is cut inside its narrower card at 390px');
  assert.equal(await modelOf('picaso').innerText(), modelLabel(models.picaso));
  await capture('team-narrow'); checks.push('390px layout');
  await resize(1680, 1100); mode = 'real'; await browser.click();
  assert.ok(stream, 'real fake model request arrived');
  const first = stream; stream = null;
  reply(first, { calls: [{ name: 'write_file', args: { path: 'panel-fixture.txt', content: 'Hello from the team panel.\n' } }] });
  await page.waitForFunction(() => !!document.querySelector('[role="tab"][id$="-code"] i'));
  assert.equal(await browser.getAttribute('aria-selected'), 'true', 'automatic file preview does not steal Browser tab');
  await code.click(); await page.getByRole('region', { name: 'Code content' }).getByText('Hello from the team panel.', { exact: false }).waitFor(); checks.push('real file preview cached without stealing the selected tab');
  await team.click(); await code.click(); await page.getByRole('region', { name: 'Code content' }).waitFor(); checks.push('file survives switching to Team and back');
  await page.getByRole('button', { name: 'Edit file', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Edit panel-fixture.txt', exact: true }); await editor.fill('Unsaved fixture edit');
  await team.click(); assert.equal(await code.getAttribute('aria-selected'), 'true'); await page.getByText(/Save or cancel editing before/).waitFor();
  await page.getByRole('button', { name: 'Close task panel', exact: true }).click(); assert.equal(await editor.inputValue(), 'Unsaved fixture edit'); checks.push('dirty editor protected from tab switch and close');
  await page.getByRole('button', { name: 'Cancel edit', exact: true }).click(); await page.getByRole('button', { name: 'Discard edits', exact: true }).click(); await editor.waitFor({ state: 'hidden' });
  await team.click(); await page.locator('.sp-team-node').first().waitFor();
  await page.getByRole('button', { name: 'Close task panel', exact: true }).click(); await team.waitFor({ state: 'hidden' });
  // 2026-12-19: Session stands beside the chat whenever the task panel is closed (sessionShown in
  // lib/client/taskPanelState.ts) and reads the same activity while the task works (app/SessionPanel.tsx), so the place
  // of the closed panel is silent only once Session is hidden too. Its own control hides it for this chat, the next
  // tasks included; the closed Team view must then leave nothing behind that still asks for the activity.
  const session = page.getByRole('complementary', { name: 'Session', exact: true });
  await session.waitFor();
  // Session lists the task's teammates, each with its model. Its next reading gets the synthetic team once more, only
  // while it is looked at here: its line of a teammate names the model as that teammate's card on the map did.
  mode = 'team';
  for (const bot of ['picaso', 'mia']) {
    assert.equal(await session.locator(`.sp-session-mate[data-bot-id="${bot}"] em`).innerText(), modelLabel(models[bot]), 'Session names a teammate\'s model as its card on the map does');
  }
  await capture('session-team-models'); checks.push('Session and the map name the same model for a teammate');
  mode = 'real';
  await session.getByRole('button', { name: 'Hide session panel', exact: true }).click(); await session.waitFor({ state: 'detached' });
  await page.waitForTimeout(400); const before = polls; await page.waitForTimeout(2400); assert.equal(polls, before); checks.push('manual close stays closed and stops polling');
  await page.getByRole('button', { name: 'Team', exact: true }).click(); await team.waitFor();
  await page.getByRole('button', { name: 'Stop agent', exact: true }).click(); await page.locator('.sp-team-node .sp-team-status').filter({ hasText: 'Stopped' }).waitFor(); checks.push('real Stop stays available and updates graph');
  await code.click(); await page.getByRole('button', { name: 'Edit file', exact: true }).click(); await editor.fill('Saved fixture edit'); await page.getByRole('button', { name: 'Save file', exact: true }).click(); await editor.waitFor({ state: 'hidden' }); checks.push('file saves after the agent stops');
  await team.click(); await byAgent.click(); await assertGrouping(true);
  await page.getByRole('button', { name: 'Close task panel', exact: true }).click();
  await input.fill('Say hello again.'); await page.getByRole('button', { name: 'Send message', exact: true }).click(); await team.waitFor(); assert.equal(await team.getAttribute('aria-selected'), 'true'); checks.push('next task reopens Team');
  await map.locator('.sp-team-node').waitFor(); await assertGrouping(false); checks.push('a new task starts on By task');
  await page.getByRole('button', { name: 'Stop agent', exact: true }).click();
  await capture('single-owner');
  assert.deepEqual(errors, []);
  writeFileSync(join(output, 'proof.json'), JSON.stringify({ passed: true, checks, errors, personalProfileUsed: false, model: 'local mock', syntheticViews: ['multi-agent layout', 'poll error'] }, null, 2));
  console.log('PASS ' + checks.join(', '));
} catch (error) {
  if (app) { const page = await appWindow(app); writeFileSync(join(output, 'failure.txt'), await page.locator('body').innerText()); }
  throw error;
} finally { if (app) await app.close(); await provider.close(); temp.cleanup(); }
