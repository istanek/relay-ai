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
  const team=page.getByRole('region',{name:'Your team',exact:true});
  const openTeam=async()=>{if(!await team.isVisible())await page.getByRole('button',{name:/^Choose bot:/}).click();};
  const selectBot=async name=>{await openTeam();await team.getByRole('button',{name,exact:true}).click();};
  const configure=async name=>{
    if(await page.getByRole('button',{name:'Choose bot: '+name,exact:true}).count()) await page.getByRole('button',{name:'Bot settings',exact:true}).click();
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
  const titleCentered = async () => {
    const header = await page.locator('.sp-topbar').boundingBox(), title = await page.locator('.sp-header-context').boundingBox();
    assert.ok(Math.abs(header.x + header.width / 2 - title.x - title.width / 2) < 2, 'Chat title and activity are centered together in the header');
  };
  await titleCentered();
  await openTeam();
  assert.equal(await team.getByRole('button', {name:'Bot settings',exact:true}).count(), 0, 'Active bot settings moved out of the team menu footer');
  await page.keyboard.press('Escape');
  const sidebarHandle = page.getByRole('separator', { name: 'Conversation sidebar width' });
  for (const [key, width] of [['End', 360], ['Home', 224]]) {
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
  assert.deepEqual(searchLayout, { labelFits: true, shortcut: 'Ctrl+K', nowrap: 'nowrap', contained: true });
  await capture('sidebar-minimum');
  const handleBounds = await sidebarHandle.boundingBox();
  await page.mouse.move(handleBounds.x + handleBounds.width / 2, 250); await page.mouse.down();
  await page.mouse.move(1, 250, { steps: 8 });
  assert.equal(Math.round((await page.locator('.sp-sidebar').boundingBox()).width), 224);
  await page.mouse.move(1300, 250, { steps: 8 });
  assert.equal(Math.round((await page.locator('.sp-sidebar').boundingBox()).width), 360);
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('[aria-label="Conversation sidebar width"]').getAttribute('aria-disabled') === 'false');
  await sidebarHandle.focus(); await page.keyboard.press('Home');
  await page.waitForFunction(() => document.querySelector('[aria-label="Conversation sidebar width"]').getAttribute('aria-valuenow') === '224');
  await page.getByRole('button',{name:'New chat',exact:true}).click();
  check(await page.locator('.sp-bot-bar, .sp-bot-tasks').count()===0,'No permanent bot/task rails');
  await capture('chat-dark');
  const intro=await page.locator('.sp-intro').boundingBox(),composer=await page.locator('.sp-composer').boundingBox();
  check(composer.y-intro.y-intro.height<40,'Greeting and composer are one group');
  await page.getByRole('button',{name:'Explore a topic',exact:true}).click();
  assert.equal(await message.inputValue(),'Help me research ');
  assert.equal(inferenceCalls,0,'Suggestions fill the draft without sending');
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
  await settings.locator('summary').filter({hasText: /^Portable Fixer$/}).click();
  await checkFocusRing(settings.getByLabel('Export password', {exact:true}), 'Export password');
  await checkFocusRing(settings.getByLabel('Confirm export password', {exact:true}), 'Confirm export password');
  await capture('export-focus-ring');
  assert.doesNotMatch(await settings.locator('.sp-connections-list').innerText(), /[▣◈]/);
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
  assert.deepEqual(await getBots(),originalBots,'Cancel does not persist changes');
  await configure('Spark');
  await editor.getByLabel('Specialty',{exact:true}).fill('Plan, make and review work with your team.');
  await editor.getByRole('tab',{name:'Model',exact:true}).focus();await page.keyboard.press('ArrowRight');
  assert.equal(await editor.getByRole('tab',{name:'Collaboration',exact:true}).getAttribute('aria-selected'),'true');
  await editor.getByRole('button',{name:'Save bot',exact:true}).click();await editor.waitFor({state:'hidden'});
  const savedBot=(await getBots()).find(b=>b.id==='spark');
  assert.equal(savedBot.description,'Plan, make and review work with your team.');
  assert.equal(savedBot.avatarImage,originalBots.find(b=>b.id==='spark').avatarImage,'Generated avatar preserved');

  await openSettings();await capture('connections-dark');
  const connection=settings.getByRole('region',{name:'Fixture provider',exact:true});
  check((await connection.innerText()).includes('Selected')&&(await connection.innerText()).includes('Available'),'Selection and health are separate');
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
  await settings.getByRole('button',{name:'Connections',exact:true}).click();
  assert.equal(await settings.getByRole('region',{name:'Focused fixture',exact:true}).getByLabel('Name',{exact:true}).inputValue(),'Focused fixture');
  await settings.getByRole('button',{name:'Save settings',exact:true}).click();await settings.waitFor({state:'hidden'});
  const config=await (await authenticatedFetch('/api/agent-settings')).json();
  assert.equal(config.connections.endpoints.find(e=>e.id==='test').label,'Focused fixture');
  await openSettings();
  await settings.getByRole('combobox',{name:'Add connection',exact:true}).selectOption('custom');
  const custom=settings.getByRole('region',{name:'Custom server',exact:true});
  check((await custom.innerText()).includes('Not checked'),'New unsaved connection not shown as available');
  await closeSettings();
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
  // Real export with a long filename: feedback stays within the header and details remain accessible.
  const vault = join(temp.path, 'vault'); mkdirSync(vault);
  const savedVault = await authenticatedFetch('/api/obsidian', { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify({action:'save',vault,automaticBackup:false}) });
  assert.ok(savedVault.ok);
  const headerHeight = await page.locator('.sp-topbar').evaluate(el=>el.getBoundingClientRect().height);
  await page.getByRole('button',{name:'Export chat',exact:true}).click();
  const exported=page.locator('.sp-export-result > summary');await exported.waitFor();
  assert.equal(await exported.textContent(),'Exported');
  assert.equal(await page.locator('.sp-topbar').evaluate(el=>el.getBoundingClientRect().height),headerHeight);
  const exportBox=await page.locator('.sp-header-actions > .sp-obsidian-export').boundingBox(), headerBox=await page.locator('.sp-topbar').boundingBox();
  check(exportBox.y+exportBox.height<=headerBox.y+headerBox.height,'Export confirmation fits inside the header');
  await exported.click();check(await page.locator('.sp-export-result > span').isVisible(),'Export path can be expanded');
  await capture('export-details');await exported.click();
  await selectBot('Spark');await page.getByRole('button',{name:'New chat',exact:true}).click();
  await message.fill('STREAM_UI Please explain this fixture.');await page.getByRole('button',{name:'Send message',exact:true}).click();
  await page.getByText('First sentence from the streaming fixture.',{exact:false}).first().waitFor();
  await message.fill('Unsent during stream');
  await openSettings();await closeSettings();
  assert.equal(await message.inputValue(),'Unsent during stream');
  check(await page.getByRole('button',{name:'Stop agent',exact:true}).isVisible(),'Stop remains accessible during stream');
  await page.getByRole('button',{name:/Team activity: 1 working/}).waitFor();
  await selectBot(fixtures.names.researcher);
  releaseStream();
  const activity=page.getByRole('button',{name:/Team activity: 0 working, 1 new results/});await activity.waitFor();
  await activity.click();
  const activityPanel=page.getByRole('region',{name:'Team activity',exact:true});
  await capture('team-new-result');
  await activityPanel.locator('.sp-activity-row').click();
  await page.getByRole('button',{name:/Team activity: 0 working, 0 new results/}).waitFor();
  await page.getByRole('button',{name:'Send message',exact:true}).waitFor();
  await capture('stream-complete');
  await page.getByRole('button',{name:'Approvals: auto',exact:true}).click();
  await page.getByRole('button',{name:'Approvals: ask',exact:true}).waitFor();
  await message.fill('APPROVAL_UI Save the fixture file.');await page.getByRole('button',{name:'Send message',exact:true}).click();
  const approval=page.getByRole('region',{name:'Approval required',exact:true});await approval.waitFor();
  await page.getByRole('button',{name:/Team activity: 0 working, 0 new results, 1 need attention/}).waitFor();
  await capture('approval');
  await approval.getByRole('button',{name:'Approve once',exact:true}).click();
  await page.getByRole('button',{name:'Send message',exact:true}).waitFor();

  await page.getByRole('button',{name:'New chat',exact:true}).click();await message.fill('');
  for(const theme of ['light','dark','black']) {
    await openSettings();await settings.getByRole('button',{name:'Appearance',exact:true}).click();
    await settings.getByRole('button',{name:new RegExp('^'+theme,'i')}).click();
    await page.waitForFunction(theme=>document.documentElement.dataset.theme===theme,theme);
    await closeSettings();await capture('chat-'+theme);
    await openSettings();await capture('connections-'+theme);
    await settings.locator('summary').filter({hasText: /^Portable Fixer$/}).click();
    await checkFocusRing(settings.getByLabel('Confirm export password', {exact:true}), 'Export focus in '+theme);
    await capture('export-focus-'+theme);
    await settings.getByRole('button',{name:'Local models',exact:true}).click();await page.getByRole('tab',{name:/Installed/}).click();await capture('models-'+theme);await closeSettings();
    await configure('Spark');await capture('bot-'+theme);await editor.getByRole('button',{name:'Cancel',exact:true}).click();
  }
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(390,844));
  await page.waitForTimeout(200);await capture('chat-narrow');
  await titleCentered();
  const narrowBot = await page.locator('.sp-bot-menu').boundingBox(), narrowModel = await page.locator('.sp-header-actions').boundingBox();
  assert.ok(narrowBot.x + narrowBot.width <= narrowModel.x, 'Bot/settings and model controls do not overlap');
  check(await page.getByRole('button',{name:'Open navigation',exact:true}).isVisible(),'Mobile navigation is accessible');
  await page.getByRole('button',{name:'Open navigation',exact:true}).click();
  await openSettings();await capture('connections-narrow');
  await settings.locator('summary').filter({hasText: /^Portable Fixer$/}).click();
  await checkFocusRing(settings.getByLabel('Confirm export password', {exact:true}), 'Narrow export focus');
  await capture('export-focus-narrow');await closeSettings();
  await configure('Spark');await capture('bot-narrow');
  const extent=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));
  check(extent.scroll<=extent.width+1,'No horizontal overflow on a narrow window');
  await editor.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.deepEqual(errors,[]);
  writeFileSync(join(output,'proof.json'),JSON.stringify({passed:true,buildDirectory:build,isolatedData:true,mockProviders:true,checks:['sidebar keyboard and pointer bounds','search shortcut fits at minimum width','connection SVG icons','focused empty chat','suggestions never send','draft survives bots/settings/tasks','avatar retained','bot tabs keyboard/cancel/save/validation','connection settings save','selected/available/offline/unverified connection status','late connection result discarded','manual local loading','long history','stream and Stop','tool approval','light/dark','narrow navigation']},null,2));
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
