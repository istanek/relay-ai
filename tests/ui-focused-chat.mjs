import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";

// Real navigation against disposable history and a local mock model. No user profile access.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const output = join(root, "tests/.tmp/ui-focused-chat"), errors = [];
mkdirSync(output, { recursive: true });
let app, server, log = "", releaseSlow;
let releaseStream, inferenceCalls = 0, approvalCalls = 0;
const provider = await fakeProvider((body, response, _n, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  inferenceCalls++;
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Fixture chat" }, finish_reason: "stop" }] }));
  if (JSON.stringify(body.messages).includes("APPROVAL_UI") && !approvalCalls++) return reply(response, { calls: [{name:"write_file",args:{path:"focused-ui.txt",content:"approved fixture"}}] });
  if (JSON.stringify(body.messages).includes("APPROVAL_UI")) return reply(response, {content:"The approved fixture file was saved."});
  response.writeHead(200, {"content-type":"text/event-stream"});
  response.write('data: '+JSON.stringify({choices:[{delta:{content:"First sentence from the streaming fixture. "}}]})+'\n\n');
  releaseStream=()=>response.end('data: '+JSON.stringify({choices:[{delta:{content:"The response is complete."},finish_reason:"stop"}]})+'\n\ndata: [DONE]\n\n');
}, {metadata:true});
try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`, env = { ...process.env }, token = randomBytes(32).toString("hex");
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  Object.assign(env, {
    SPARK_DEFAULT_TEAM: "bundled", NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_HTTP_TOKEN: token, SPARK_HTTP_ORIGIN: base,
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", LLM_ENDPOINTS: "test,offline",
    LLM_OFFLINE_URL: "http://127.0.0.1:1/v1", LLM_OFFLINE_TYPE: "openai", LLM_OFFLINE_LABEL: "Offline fixture", LLM_OFFLINE_MODEL: "unavailable-model",
    LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Fixture provider", LLM_MODEL: "test-model", LLAMA_MODEL_DIRS: join(temp.path, "no-models"),
  });
  // Use the same schema and snapshots as persisted chats, without generating runs.
  const seed = `
    import { db, createConversation, addMessage, deleteConversation } from ${JSON.stringify(pathToFileURL(join(root, "lib/storage/db.ts")).href)};
    import { bots } from ${JSON.stringify(pathToFileURL(join(root, "lib/team/bots.ts")).href)};
    const profiles = bots(), snapshot = id => JSON.stringify(profiles.find(bot => bot.id === id));
    const title = createConversation("Nebula project overview", "spark");
    addMessage(title.id, "user", "Keep these planning notes.");
    addMessage(title.id, "assistant", "These are the saved planning notes.", { botSnapshot: snapshot("spark") });
    const research = createConversation("Archive of telescope observations", "researcher");
    addMessage(research.id, "assistant", "hidden-only-token private preamble");
    let answer, prompt;
    for (let index = 0; index < 28; index++) {
      const question = addMessage(research.id, "user", index === 3 ? "Vysvětli příliš žluťoučký vzorek." : "Observation request number " + index);
      const reply = addMessage(research.id, "assistant", index === 3 ? "Nebula constellationneedle: the archived result is safe text <img src=x onerror=alert(1)> and includes its original evidence." : "Observation " + index + ": " + "Saved text for scrolling through this archive. ".repeat(8), { botSnapshot: snapshot("researcher") });
      if (index === 3) {
        answer = reply.id; prompt = question.id;
        addMessage(research.id, "assistant", "The observation has been summarized.", { botSnapshot: snapshot("researcher") });
      }
    }
    addMessage(research.id, "assistant", "hidden-only-token withdrawn response", { state: "rejected", botSnapshot: snapshot("researcher") });
    addMessage(research.id, "tool", "hidden-only-token tool output");
    addMessage(research.id, "assistant", "Public closing note.", { reasoning: "hidden-only-token private reasoning", botSnapshot: snapshot("researcher") });
    const deleted = createConversation("Nebula removed archive", "coder");
    addMessage(deleted.id, "user", "Nebula deletionneedle"); deleteConversation(deleted.id);
    const removable = createConversation("Disposable click result", "coder");
    addMessage(removable.id, "user", "vanishingneedle");
    console.log(JSON.stringify({ title: title.id, research: research.id, answer, prompt, removable: removable.id, names: Object.fromEntries(profiles.map(bot => [bot.id, bot.name])) }));
    db().close();
  `;
  const fixtures = JSON.parse(execFileSync(process.execPath, ["--experimental-strip-types", "--import", pathToFileURL(join(root, "tests/register.mjs")).href, "--input-type=module", "-e", seed], { cwd: temp.path, env, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  const authenticatedFetch = (path, init = {}) => globalThis.fetch(base + path, { ...init, headers: { ...init.headers, "x-spark-desktop-session": token } });
  const build = buildDirectory(root, ".next-focused");
  server = spawn(process.execPath, [join(root, build, "standalone/server.js")], { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", data => log += data); server.stderr.on("data", data => log += data);
  let ready = false;
  for (let index = 0; index < 150; index++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await authenticatedFetch("/")).ok) { ready = true; break; } } catch { /* Startup. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready, "Isolated production server must start");
  const theme = await authenticatedFetch("/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "dark" }) });
  assert.ok(theme.ok, "Use the user's usual dark theme for visual checks");
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  const page = await app.firstWindow(); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  const capture = async name => {
    await app.evaluate(async ({BrowserWindow}) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); });
    await page.waitForTimeout(180);
    const png=await app.evaluate(async ({BrowserWindow}) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
    writeFileSync(join(output,name+'.png'),Buffer.from(png,'base64'));
  };
  const check = (value, message) => assert.ok(value,message);
  const message=page.getByRole('textbox',{name:'Message',exact:true});
  // 2026-12-19, the redesign of 3.3.0: the bot menu's region is named "Agents" (app/BotMenu.tsx:37). It was "Your team".
  const team=page.getByRole('region',{name:'Agents',exact:true});
  const openTeam=async()=>{if(!await team.isVisible())await page.getByRole('button',{name:/^Choose bot:/}).click();};
  const selectBot=async name=>{await openTeam();await team.getByRole('button',{name,exact:true}).click();};
  // 2026-12-19: the header has no "Bot settings" button beside "Choose bot" any more (0e29acb:app/BotMenu.tsx:37). The
  // active agent's settings open from the header's Chat options (•••) > "Agent settings" (app/ChatStart.tsx:28 and
  // 33-35, app/page.tsx:1554-1555); another agent's still open from its row of the menu (app/BotMenu.tsx:47).
  const configure=async name=>{
    if(await page.getByRole('button',{name:'Choose bot: '+name,exact:true}).count()) { await page.getByLabel('Chat options',{exact:true}).click(); await page.getByRole('button',{name:'Agent settings',exact:true}).click(); }
    else { await openTeam(); await team.getByRole('button',{name:'Configure '+name,exact:true}).click(); }
  };
  const settings=page.getByRole('region',{name:'Settings',exact:true});
  const openSettings=async()=>{await page.getByRole('button',{name:'Settings',exact:true}).click();await settings.getByRole('heading',{name:'Connections',exact:true}).waitFor();};
  const closeSettings=async()=>settings.getByRole('button',{name:'Close settings',exact:true}).click();
  const getBots=async()=> (await (await authenticatedFetch('/api/bots')).json()).bots;
  const originalBots=await getBots();
  const checkFocusRing = async (field, name) => {
    // Click retries if asynchronous connection loading replaces the field.
    await field.click();
    const clipped = await field.evaluate(element => {
      const css = getComputedStyle(element), box = element.getBoundingClientRect();
      const extent = Math.max(0, parseFloat(css.outlineWidth) + parseFloat(css.outlineOffset));
      const failures = [];
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent), bounds = parent.getBoundingClientRect();
        if (/(auto|scroll|hidden|clip)/.test(style.overflowX) &&
            (box.left - extent < bounds.left + parent.clientLeft - .5 || box.right + extent > bounds.left + parent.clientLeft + parent.clientWidth + .5)) failures.push(parent.className);
      }
      return { visible: element.matches(':focus-visible') && css.outlineStyle !== 'none', failures };
    });
    assert.ok(clipped.visible, name + ' has visible keyboard focus');
    assert.deepEqual(clipped.failures, [], name + ' outline fits its clipping ancestors');
  };
  await message.waitFor();
  // 2026-12-19: the redesigned header is a row with the working folder and the chat's name at its left and the actions
  // (Team, the agent, the model, Chat options) at its right (app/page.tsx:1532-1561, app/relay.css:66-69). Until then
  // the title stood centred between the bot menu and the actions (0e29acb:app/focusedChat.css:34 and 50), and this
  // asserted the centre. It now asserts where the title's group stands: at the header's left edge, clear of the actions.
  // Under 661 px the two are rows, the actions above the title (app/relay.css:128-132).
  const titleBesideActions = async () => {
    const bar = await page.locator('.sp-topbar').evaluate(header => {
      const style = getComputedStyle(header), edges = selector => { const { left, right, top, bottom } = header.querySelector(selector).getBoundingClientRect(); return { left, right, top, bottom }; };
      return { left: header.getBoundingClientRect().left + parseFloat(style.paddingLeft), rows: style.flexDirection === 'column-reverse', title: edges('.sp-header-context'), actions: edges('.sp-header-actions') };
    });
    assert.ok(Math.abs(bar.title.left - bar.left) < 2, 'Working folder and chat title start at the left edge of the header');
    assert.ok(bar.rows ? bar.actions.bottom <= bar.title.top + .5 : bar.title.right <= bar.actions.left + .5, 'Chat title and header actions do not overlap');
  };
  await titleBesideActions();
  await openTeam();
  // The active agent's settings are named "Agent settings" now (app/ChatStart.tsx:35): neither name may be in the menu.
  assert.equal(await team.getByRole('button', {name:/^(?:Bot|Agent) settings$/}).count(), 0, 'Active bot settings moved out of the team menu footer');
  await page.keyboard.press('Escape');
  const sidebarHandle = page.getByRole('separator', { name: 'Conversation sidebar width' });
  // 2026-12-19: the redesigned history is 222 px at its narrowest (SIDEBAR_WIDTH.min, lib/storage/uiPreferenceTypes.ts:4).
  // It was 224, here and in the two places below.
  for (const [key, width] of [['End', 360], ['Home', 222]]) {
    await sidebarHandle.focus(); await page.keyboard.press(key);
    await page.waitForFunction(expected => document.querySelector('[aria-label="Conversation sidebar width"]').getAttribute('aria-valuenow') === String(expected), width);
    assert.equal(Math.round((await page.locator('.sp-sidebar').boundingBox()).width), width);
    await page.waitForFunction(() => document.querySelector('[aria-label="Conversation sidebar width"]').getAttribute('aria-disabled') === 'false');
  }
  const searchLayout = await page.locator('.sp-search-chats').evaluate(element => {
    const label = element.querySelector('span'), shortcut = element.querySelector('kbd');
    return { labelFits: label.scrollWidth <= label.clientWidth, shortcut: shortcut.textContent, nowrap: getComputedStyle(shortcut).whiteSpace,
      contained: shortcut.getBoundingClientRect().right <= element.getBoundingClientRect().right };
  });
  // 2026-12-19: the row reads "Search" and its shortcut "Ctrl K" (app/ChatHistory.tsx:107-108); it read "Search chats"
  // and "Ctrl+K". The shortcut still has to be kept on one line: "Ctrl K" has a space to break at, and the rule that
  // gave it white-space: nowrap (0e29acb:app/focusedChat.css:43) has no successor in app/relay.css:45.
  assert.deepEqual(searchLayout, { labelFits: true, shortcut: 'Ctrl K', nowrap: 'nowrap', contained: true });
  await capture('sidebar-minimum');
  const handleBounds = await sidebarHandle.boundingBox();
  await page.mouse.move(handleBounds.x + handleBounds.width / 2, 250); await page.mouse.down();
  await page.mouse.move(1, 250, { steps: 8 });
  assert.equal(Math.round((await page.locator('.sp-sidebar').boundingBox()).width), 222);
  await page.mouse.move(1300, 250, { steps: 8 });
  assert.equal(Math.round((await page.locator('.sp-sidebar').boundingBox()).width), 360);
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('[aria-label="Conversation sidebar width"]').getAttribute('aria-disabled') === 'false');
  await sidebarHandle.focus(); await page.keyboard.press('Home');
  await page.waitForFunction(() => document.querySelector('[aria-label="Conversation sidebar width"]').getAttribute('aria-valuenow') === '222');
  await page.getByRole('button',{name:'New chat',exact:true}).click();
  check(await page.locator('.sp-bot-bar, .sp-bot-tasks').count()===0,'No permanent bot/task rails');
  await capture('chat-dark');
  // 2026-12-19: an empty chat greets with "What would you like to prepare?" in .rs-start, which stands in the message
  // box's own group, right above it (app/ChatStart.tsx:51, app/page.tsx:1630-1636, app/relay.css:159). The greeting was
  // .sp-intro, "What shall we work on?" (0e29acb:app/page.tsx:1650-1651).
  await page.locator('.sp-chat-empty').getByRole('heading',{name:'What would you like to prepare?',exact:true}).waitFor();
  const intro=await page.locator('.rs-start').boundingBox(),composer=await page.locator('.sp-composer').boundingBox();
  check(composer.y-intro.y-intro.height<40,'Greeting and composer are one group');
  // 2026-12-19: the redesign took the start suggestions away ("Explore a topic", "Build something", "Work with a file",
  // 0e29acb:app/page.tsx:1710-1711), and the step that pressed one went with them. The owner had them brought back
  // beside what the redesign shows on an empty chat: they stand in the message box's group, under the box and the line
  // of its hint, above the recent work (app/StartSuggestions.tsx, app/page.tsx:1689, app/focusedChat.css:45-55), and
  // do what they did: a press writes the opening words into the box, puts the cursor behind them and sends nothing.
  const starters=page.getByRole('group',{name:'Start a conversation',exact:true});
  assert.deepEqual(await starters.getByRole('button').allTextContents(),['Explore a topic','Build something','Work with a file']);
  const startersBox=await starters.boundingBox(),startersGap=startersBox.y-composer.y-composer.height;
  check(startersGap>=0&&startersGap<60,'Start suggestions stand right under the message box');
  await capture('start-suggestions');
  await starters.getByRole('button',{name:'Explore a topic',exact:true}).click();
  assert.equal(await message.inputValue(),'Help me research ');
  check(await message.evaluate(element=>element===document.activeElement&&element.selectionStart===element.value.length),'A suggestion leaves the cursor behind its words in the message box');
  await starters.waitFor({state:'hidden'});
  assert.equal(inferenceCalls,0,'Suggestions fill the draft without sending');
  // Keyboard only: with the box empty they are back, and Enter on one fills the box as a click does.
  await message.fill('');
  await starters.getByRole('button',{name:'Work with a file',exact:true}).focus();await page.keyboard.press('Enter');
  assert.equal(await message.inputValue(),'Help me work with this file: ');
  check(await message.evaluate(element=>element===document.activeElement),'Enter on a suggestion moves the cursor to the message box');
  assert.equal(inferenceCalls,0,'An empty chat sends nothing before the first message');
  await message.fill('Unsent Spark draft');
  await page.getByRole('button',{name:'Tasks',exact:true}).click();
  check(await page.getByRole('heading',{name:/Tasks/}).count()>0,'Task planning remains available');
  await page.getByRole('button',{name:'Back to chat',exact:true}).click();
  assert.equal(await message.inputValue(),'Unsent Spark draft');
  await selectBot(fixtures.names.researcher);
  await selectBot('Spark');
  // Returning to Spark may open its saved chat, then New chat recovers its independent draft.
  await page.getByRole('button',{name:'New chat',exact:true}).click();
  assert.equal(await message.inputValue(),'Unsent Spark draft');
  await openSettings();await closeSettings();assert.equal(await message.inputValue(),'Unsent Spark draft');
  await openSettings();
  assert.equal(await settings.locator('.sp-connection-symbol svg').count(), await settings.locator('.sp-connection-symbol').count());
  // Read here, while Connections is the section shown: the export below is in another section now.
  assert.doesNotMatch(await settings.locator('.sp-connections-list').innerText(), /[▣◈]/);
  // 2026-12-19: the Portable Fixer export left Connections for the section "Import & export" (app/AgentSettings.tsx:
  // 388-394, app/SettingsNavigation.tsx:25), which is not rendered until it is opened (SettingsPane, :84-88).
  await settings.getByRole('button',{name:'Import & export',exact:true}).click();
  await settings.locator('summary').filter({hasText: /^Portable Fixer$/}).click();
  await checkFocusRing(settings.getByLabel('Export password', {exact:true}), 'Export password');
  await checkFocusRing(settings.getByLabel('Confirm export password', {exact:true}), 'Confirm export password');
  await capture('export-focus-ring');
  await closeSettings();
  await openTeam();await page.keyboard.press('End');await page.keyboard.press('Escape');
  check(await page.getByRole('button',{name:/^Choose bot:/}).evaluate(element=>element===document.activeElement),'Team menu restores keyboard focus');

  // Tabs share one draft and do not fetch or regenerate an avatar unless opened explicitly.
  let iconRequests=0;page.on('request',r=>{if(new URL(r.url()).pathname==='/api/bots/icon')iconRequests++;});
  await configure('Spark');
  const editor=page.getByRole('dialog',{name:'Bot settings',exact:true});
  await editor.getByLabel('Name',{exact:true}).fill('');
  await editor.getByRole('tab',{name:'Instructions',exact:true}).click();
  await editor.getByRole('button',{name:'Save bot',exact:true}).click();
  assert.equal(await editor.getByRole('tab',{name:'Profile',exact:true}).getAttribute('aria-selected'),'true','Invalid hidden field opens its tab');
  await editor.getByLabel('Name',{exact:true}).fill('Spark');
  await checkFocusRing(editor.getByLabel('Name',{exact:true}), 'Bot name');
  await capture('bot-dark');
  assert.equal(iconRequests,0);
  await editor.getByLabel('Name',{exact:true}).fill('Spark preview');
  await editor.getByRole('tab',{name:'Instructions',exact:true}).click();
  await editor.getByLabel('Personality and instructions',{exact:true}).fill('Keep the user informed and preserve their files.');
  await editor.getByRole('tab',{name:'Model',exact:true}).click();
  await editor.getByLabel('Connection',{exact:true}).selectOption('test');
  await editor.getByRole('combobox',{name:'Model',exact:true}).selectOption('test-model');
  await editor.getByRole('tab',{name:'Collaboration',exact:true}).click();
  await editor.getByRole('tab',{name:'Tools & access',exact:true}).click();
  await editor.getByRole('tab',{name:'Profile',exact:true}).click();
  assert.equal(await editor.getByLabel('Name',{exact:true}).inputValue(),'Spark preview');
  await editor.getByRole('button',{name:'Cancel',exact:true}).click();
  // 2026-12-19: Cancel over an edited bot no longer closes the editor at once. It asks "Save changes to the bot?" with
  // Save changes, Discard changes and Keep editing (app/BotSettings.tsx:29-33 and 175-181); Discard changes closes it.
  const unsavedBot=editor.getByRole('group',{name:'Unsaved changes',exact:true});
  assert.equal(await unsavedBot.getByRole('alert').textContent(),'Save changes to the bot?');
  await unsavedBot.getByRole('button',{name:'Discard changes',exact:true}).click();await editor.waitFor({state:'hidden'});
  assert.deepEqual(await getBots(),originalBots,'Cancel does not persist changes');
  await configure('Spark');
  await editor.getByLabel('Specialty',{exact:true}).fill('Plan, make and review work with your team.');
  // 2026-12-19: the tabs are Profile, Instructions, Memory, Collaboration, Model, Tools & access, Versions
  // (app/BotSettings.tsx:25-28), so the tab to the right of Model is Tools & access. It was Collaboration.
  await editor.getByRole('tab',{name:'Model',exact:true}).focus();await page.keyboard.press('ArrowRight');
  assert.equal(await editor.getByRole('tab',{name:'Tools & access',exact:true}).getAttribute('aria-selected'),'true');
  await editor.getByRole('button',{name:'Save bot',exact:true}).click();await editor.waitFor({state:'hidden'});
  const savedBot=(await getBots()).find(b=>b.id==='spark');
  assert.equal(savedBot.description,'Plan, make and review work with your team.');
  assert.equal(savedBot.avatarImage,originalBots.find(b=>b.id==='spark').avatarImage,'Generated avatar preserved');

  await openSettings();await capture('connections-dark');
  const connection=settings.getByRole('region',{name:'Fixture provider',exact:true});
  // 2026-12-19: a saved connection that lists its models reads "Server online" (app/AgentSettings.tsx:467). It read "Available".
  check((await connection.innerText()).includes('Selected')&&(await connection.innerText()).includes('Server online'),'Selection and health are separate');
  check((await settings.getByRole('region',{name:'Offline fixture',exact:true}).innerText()).includes('Offline'),'An unavailable saved model is not shown as online');
  await connection.getByRole('button',{name:/Fixture provider/}).click();
  await connection.locator('summary').filter({hasText:'Advanced options'}).click();
  await checkFocusRing(connection.getByLabel('Base URL',{exact:true}), 'Connection URL');
  const oldUrl=await connection.getByLabel('Base URL',{exact:true}).inputValue();
  await connection.getByLabel('Base URL',{exact:true}).fill(oldUrl+'/draft');
  check((await connection.innerText()).includes('Not checked')&&(await connection.innerText()).includes('Selected'),'Edited selected connection is unverified');
  let testArrived;
  const arrived=new Promise(resolve=>{testArrived=resolve;});
  let finishTest;
  const finish=new Promise(resolve=>{finishTest=resolve;});
  await page.route('**/api/agent-settings/test',async route=>{testArrived();await finish;await route.fulfill({json:{models:['test-model'],error:null}}).catch(()=>{});});
  await connection.getByRole('button',{name:'Test connection',exact:true}).click();await arrived;
  await connection.getByLabel('Base URL',{exact:true}).fill(oldUrl+'/changed');finishTest();
  await page.waitForTimeout(200);
  check((await connection.innerText()).includes('Not checked'),'Late connection result cannot mark a different draft available');
  await page.unroute('**/api/agent-settings/test');
  await connection.getByLabel('Base URL',{exact:true}).fill(oldUrl);
  await connection.getByLabel('Name',{exact:true}).fill('Focused fixture');
  await settings.getByRole('button',{name:'Agent',exact:true}).click();
  // A section that holds unsaved edits says so in its name (app/SettingsNavigation.tsx:71-75, since 2026-10-21), and the
  // renamed connection is such an edit of Connections (lib/client/settingsDraft.ts:14 and 30).
  await settings.getByRole('button',{name:'Connections (unsaved changes)',exact:true}).click();
  assert.equal(await settings.getByRole('region',{name:'Focused fixture',exact:true}).getByLabel('Name',{exact:true}).inputValue(),'Focused fixture');
  // 2026-12-19: Save settings saves and keeps Settings open, saying "Settings saved." (app/AgentSettings.tsx:211-267 and
  // 592-594); with nothing unsaved the footer's button is Done, which closes Settings (:601-603). Every save closed it before.
  await settings.getByRole('button',{name:'Save settings',exact:true}).click();
  await settings.getByRole('status').filter({hasText:'Settings saved.'}).waitFor();
  await settings.getByRole('button',{name:'Done',exact:true}).click();await settings.waitFor({state:'hidden'});
  const config=await (await authenticatedFetch('/api/agent-settings')).json();
  assert.equal(config.connections.endpoints.find(e=>e.id==='test').label,'Focused fixture');
  await openSettings();
  await settings.getByRole('combobox',{name:'Add connection',exact:true}).selectOption('custom');
  const custom=settings.getByRole('region',{name:'Custom server',exact:true});
  check((await custom.innerText()).includes('Not checked'),'New unsaved connection not shown as available');
  await closeSettings();
  // Settings does not close over an unsaved edit: it asks to save or discard it first (app/AgentSettings.tsx:194 and
  // 582-590, since 2026-10-21). The connection added only to look at its status is discarded, and Settings closes.
  const unsavedSettings=settings.getByRole('group',{name:'Unsaved changes',exact:true});
  assert.equal(await unsavedSettings.getByRole('alert').textContent(),'Unsaved changes in Connections. Save before leaving?');
  await unsavedSettings.getByRole('button',{name:'Discard changes',exact:true}).click();await settings.waitFor({state:'hidden'});
  // Model rows are UI fixtures; do not download or load a real model.
  await page.route(url=>url.pathname==='/api/local-models'&&!url.search,async route=>{
    if(route.request().method()!=='GET')return route.continue();
    await route.fulfill({json:{models:[{name:'Qwen3.6-35B-A3B-Q4_K_M',file:join(temp.path,'fixture.gguf'),bytes:20.8*1024**3,format:'gguf',architecture:'qwen35moe',quantization:'Q4_K_M',trainedContext:262144,loaded:false,deleteDirectory:temp.path}],server:{running:false,ours:false,pid:null,port:8080,model:null,baseUrl:'http://127.0.0.1:8080/v1',loading:null,error:null}}});
  });
  await openSettings();await settings.getByRole('button',{name:'Local models',exact:true}).click();
  await page.getByRole('tab',{name:/Installed/}).click();
  await page.getByText('Qwen3.6-35B-A3B-Q4_K_M',{exact:true}).waitFor();
  check(await page.getByRole('combobox',{name:'Server context window',exact:true}).isVisible(),'The context window is on the card without opening anything');
  await capture('models-dark');
  assert.equal(await page.getByRole('checkbox',{name:'Load the last local model when Relay AI starts',exact:true}).isChecked(),false);
  check(await page.getByText('No model running',{exact:true}).isVisible(),'Idle status is prominent');
  await closeSettings();
  // Long persisted history still scrolls naturally, then composer stays at the bottom.
  await page.locator(`[data-conversation-id="${fixtures.title}"] .sp-rail-item`).click();
  await selectBot(fixtures.names.researcher);await page.locator(`[data-conversation-id="${fixtures.research}"] .sp-rail-item`).click();
  await page.waitForFunction(()=>document.querySelector('.sp-stream').scrollHeight>document.querySelector('.sp-stream').clientHeight);
  await capture('conversation-dark');
  // Real export with a long filename: the header keeps its height and the saved path stays readable.
  // 2026-12-19: the header's own "Export chat" button, with a compact "Exported" under it that opened the path
  // (0e29acb:app/page.tsx:1534, .sp-export-result), is the item "Export chat to Obsidian" of the header's Chat options
  // (app/ChatStart.tsx:28 and 36). It answers in the menu, under the item, with "Saved: <path>" (app/ObsidianSettings.tsx:
  // 13-15, not compact); the menu hangs under the header (app/relay.css:75-78 and 98), so what has to fit is the path
  // inside the menu (app/relay.css:99, app/interface.css:641) and the menu inside the window.
  const vault = join(temp.path, 'vault'); mkdirSync(vault);
  const savedVault = await authenticatedFetch('/api/obsidian', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({action:'save',vault,automaticBackup:false}) });
  assert.ok(savedVault.ok);
  const headerHeight = await page.locator('.sp-topbar').evaluate(el=>el.getBoundingClientRect().height);
  const chatOptions=page.locator('.sp-topbar .rs-options');
  await chatOptions.getByLabel('Chat options',{exact:true}).click();
  await chatOptions.getByRole('button',{name:'Export chat to Obsidian',exact:true}).click();
  const exported=chatOptions.locator('.sp-obsidian-export > small');await exported.waitFor();
  // A failed export answers in the same place with its reason, as an alert (app/ObsidianSettings.tsx:14-15).
  assert.equal(await exported.getAttribute('role'),'status');
  assert.match(await exported.textContent(),/^Saved: Agents\/[^/]+\/Chats\/\d{4}-\d{2}-\d{2} Archive of telescope observations\.md$/);
  assert.equal(await page.locator('.sp-topbar').evaluate(el=>el.getBoundingClientRect().height),headerHeight);
  const exportBox=await exported.boundingBox(), menuBox=await page.locator('.sp-topbar .rs-options > div').boundingBox(), windowBox=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
  check(exportBox.x>=menuBox.x&&exportBox.x+exportBox.width<=menuBox.x+menuBox.width&&exportBox.y+exportBox.height<=menuBox.y+menuBox.height,'Export confirmation fits inside the Chat options menu');
  check(menuBox.x>=0&&menuBox.x+menuBox.width<=windowBox.width&&menuBox.y+menuBox.height<=windowBox.height,'Chat options menu with the confirmation fits inside the window');
  check(await exported.isVisible(),'Export path is shown without opening anything further');
  await capture('export-details');await chatOptions.locator('summary').press('Escape');
  await selectBot('Spark');await page.getByRole('button',{name:'New chat',exact:true}).click();
  await message.fill('STREAM_UI Please explain this fixture.');await page.getByRole('button',{name:'Send message',exact:true}).click();
  await page.getByText('First sentence from the streaming fixture.',{exact:false}).first().waitFor();
  await message.fill('Unsent during stream');
  await openSettings();await closeSettings();
  assert.equal(await message.inputValue(),'Unsent during stream');
  check(await page.getByRole('button',{name:'Stop agent',exact:true}).isVisible(),'Stop remains accessible during stream');
  releaseStream();
  await page.getByRole('button',{name:'Send message',exact:true}).waitFor();
  await capture('stream-complete');
  await page.getByRole('button',{name:'Approvals: auto',exact:true}).click();
  await page.getByRole('button',{name:'Approvals: ask',exact:true}).waitFor();
  await message.fill('APPROVAL_UI Save the fixture file.');await page.getByRole('button',{name:'Send message',exact:true}).click();
  const approval=page.getByRole('region',{name:'Approval required',exact:true});await approval.waitFor();
  // 2026-12-19, the owner's word: a waiting approval card stands between the conversation and the message box again
  // (app/relay.css); the redesign of 3.3.0 had given it the whole chat panel. The request stays on screen above the
  // card, and the message box under it can still queue a message or stop the task.
  check(await page.locator('.sp-stream .sp-said').filter({hasText:'APPROVAL_UI Save the fixture file.'}).first().isVisible(),'The request stays on screen while its approval card waits');
  check(await message.isVisible()&&await message.isEditable(),'The message box stays on screen and usable while an approval card waits');
  check(await page.getByRole('button',{name:'Stop agent',exact:true}).isVisible(),'The message box keeps its Stop while an approval card waits');
  await capture('approval');
  await approval.getByRole('button',{name:'Approve once',exact:true}).click();
  await page.getByRole('button',{name:'Send message',exact:true}).waitFor();

  await page.getByRole('button',{name:'New chat',exact:true}).click();await message.fill('');
  // 2026-12-19: Spark's chat above ran a task, so a new chat lists it under "Pick up where you left off"
  // (app/ChatStart.tsx:68-83). The start suggestions stand with it, between the message box and that list, and neither
  // pushes the other out of a low window. The app's window is 520 px high at its least (electron/main.js:401), which
  // leaves the page about 480: there the greeting, the box, the suggestions and the list are all on screen and the
  // empty chat does not scroll (app/focusedChat.css:45-55, app/relay.css:263-270 and 353-358).
  const recent=page.getByRole('region',{name:'Recent work',exact:true});
  await recent.getByRole('heading',{name:'Pick up where you left off',exact:true}).waitFor();
  const emptyChat=()=>page.locator('.sp-chat-empty').evaluate(panel=>{
    const edges=element=>{const {top,bottom}=element.getBoundingClientRect();return {top,bottom};},part=selector=>edges(panel.querySelector(selector));
    return {greeting:part('.rs-start'),composer:part('.sp-composer'),starters:part('.sp-start-suggestions'),recent:part('.rs-resume'),
      panel:edges(panel),scrolls:panel.scrollHeight>panel.clientHeight+1};
  });
  const stacked=chat=>chat.greeting.bottom<=chat.composer.top&&chat.composer.bottom<=chat.starters.top&&chat.starters.bottom<=chat.recent.top;
  check(stacked(await emptyChat()),'Start suggestions stand between the message box and the recent work');
  await capture('start-suggestions-recent');
  const fullSize=await page.evaluate(()=>({width:innerWidth,height:innerHeight}));
  await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setContentSize(width,480),fullSize.width);
  // Display scaling can round a content size by one CSS pixel (tests/sidebar-resize.mjs:9).
  await page.waitForFunction(()=>innerHeight<=481);
  const low=await emptyChat();
  check(stacked(low)&&low.greeting.top>=low.panel.top&&low.recent.bottom<=low.panel.bottom&&!low.scrolls,'A low window shows the greeting, the suggestions and the recent work without scrolling');
  await capture('start-suggestions-low');
  await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(size.width,size.height),fullSize);
  await page.waitForFunction(height=>innerHeight>=height-1,fullSize.height);
  for(const theme of ['light','dark','black']) {
    await openSettings();await settings.getByRole('button',{name:'Appearance',exact:true}).click();
    await settings.getByRole('button',{name:new RegExp('^'+theme,'i')}).click();
    await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
    await closeSettings();await capture('chat-'+theme);
    await openSettings();await capture('connections-'+theme);
    // Portable Fixer is in Import & export, as above.
    await settings.getByRole('button',{name:'Import & export',exact:true}).click();
    await settings.locator('summary').filter({hasText: /^Portable Fixer$/}).click();
    await checkFocusRing(settings.getByLabel('Confirm export password', {exact:true}), 'Export focus in '+theme);
    await capture('export-focus-'+theme);
    await settings.getByRole('button',{name:'Local models',exact:true}).click();await page.getByRole('tab',{name:/Installed/}).click();await capture('models-'+theme);await closeSettings();
    await configure('Spark');await capture('bot-'+theme);await editor.getByRole('button',{name:'Cancel',exact:true}).click();
  }
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(390,844));
  await page.waitForTimeout(200);await capture('chat-narrow');
  // The new chat is still empty: its start suggestions wrap to the width they have (app/focusedChat.css:46). All three
  // have to be drawn there: a row that is in the page and hidden measures nothing, and nothing is inside any window.
  check(await starters.evaluate(row=>{const buttons=[...row.querySelectorAll('button')];return buttons.length===3&&buttons.every(button=>{const {left,right}=button.getBoundingClientRect();return right>left&&left>=0&&right<=innerWidth;});}),'Start suggestions are drawn and stay inside a narrow window');
  await titleBesideActions();
  // 2026-12-19: the bot menu is one of the header actions now, followed by the model and by Chat options, which took the
  // bot's settings (app/page.tsx:1541-1560). It stood left of the actions, with its settings button, and had to end before
  // them; the three controls of the one row have to follow each other without overlapping (app/BotMenu.tsx:23,
  // app/ModelPicker.tsx:108, app/ChatStart.tsx:19).
  const narrowBot = await page.locator('.sp-bot-menu').boundingBox(), narrowModel = await page.locator('.sp-topbar .sp-model-control').boundingBox(), narrowOptions = await page.locator('.sp-topbar .rs-options').boundingBox();
  assert.ok(narrowBot.x + narrowBot.width <= narrowModel.x && narrowModel.x + narrowModel.width <= narrowOptions.x, 'Bot, model and settings controls do not overlap');
  check(await page.getByRole('button',{name:'Open navigation',exact:true}).isVisible(),'Mobile navigation is accessible');
  await page.getByRole('button',{name:'Open navigation',exact:true}).click();
  await openSettings();await capture('connections-narrow');
  // Under 861 px the sections are a picker in place of the row of buttons (app/SettingsNavigation.tsx:62-67,
  // app/settingsDesign.css:259-273).
  await settings.getByRole('combobox',{name:'Settings section',exact:true}).selectOption({label:'Import & export'});
  await settings.locator('summary').filter({hasText: /^Portable Fixer$/}).click();
  await checkFocusRing(settings.getByLabel('Confirm export password', {exact:true}), 'Narrow export focus');
  await capture('export-focus-narrow');await closeSettings();
  await configure('Spark');await capture('bot-narrow');
  const extent=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));
  check(extent.scroll<=extent.width+1,'No horizontal overflow on a narrow window');
  await editor.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.deepEqual(errors,[]);
  writeFileSync(join(output,'proof.json'),JSON.stringify({passed:true,buildDirectory:build,isolatedData:true,mockProviders:true,checks:['sidebar keyboard and pointer bounds','search shortcut fits at minimum width','connection SVG icons','focused empty chat','start suggestions fill the box and never send','start suggestions beside recent work in a low window','draft survives bots/settings/tasks','avatar retained','bot tabs keyboard/cancel/save/validation','connection settings save','selected/available/offline/unverified connection status','late connection result discarded','manual local loading','long history','stream and Stop','tool approval','light/dark','narrow navigation']},null,2));
  console.log('PASS: Focused UI, isolated settings, streaming, approval and theme checks. '+output);
} catch(error) {
  console.error(log.slice(-2000));
  if(app){const page=await app.firstWindow();console.error((await page.locator('body').innerText()).slice(-5000));console.error(await page.locator('[aria-label="Conversation sidebar width"]').evaluate(element => element.outerHTML));console.error(errors);}
  throw error;
} finally {
  releaseStream?.();releaseSlow?.();
  if(app)await app.close();
  if(server&&server.exitCode===null){const exited=once(server,'exit');server.kill();await exited;}
  await provider.close();temp.cleanup();
}
