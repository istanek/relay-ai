import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { activeBot, backToChat, openAgents, openBotMenu } from "./bot-menu-driver.mjs";

/**
 * The page of all agents (the owner's decision of 2026-12-25). "Agents" in the sidebar opened the header's menu, and an
 * agent's settings had three ways to them on one screen. Now the sidebar opens a page with every agent's model, access
 * and status, its settings and New agent; the header's menu only chooses; Chat options hold what belongs to the chat.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node scripts/ui-agents-page.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const output = join(root, "tests/.tmp/ui-agents-page"), errors = [];
let app, release;
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "fixture-model" }, { id: "second-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Agents fixture" }, finish_reason: "stop" }] }));
  release = () => reply(response, { content: "Fixture answer." });
}, { metadata: true });

try {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-preview"), SPARK_CHAT_PROFILE: join(temp.path, "profile"), SPARK_DEFAULT_TEAM: "bundled",
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18101", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "fixture-model", LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "1024" });
  delete env.ELECTRON_RUN_AS_NODE;
  const launcher = join(temp.path, "launch.cjs");
  writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  const message = page.getByRole("textbox", { name: "Message", exact: true }); await message.waitFor();
  const size = (width, height) => app.evaluate(({ BrowserWindow }, [width, height]) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(0, 0); window.setContentSize(width, height); }, [width, height]);
  mkdirSync(output, { recursive: true });
  const picture = () => app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
  const capture = async name => { await picture(); await page.waitForTimeout(350); writeFileSync(join(output, name), Buffer.from(await picture(), "base64")); };
  const overflow = async what => {
    const wide = await agents.evaluate(node => ({ page: node.scrollWidth - node.clientWidth, rows: [...node.querySelectorAll(".sp-task-card .sp-task-columns")].map(row => row.scrollWidth - row.clientWidth),
      cut: [...node.querySelectorAll(".sp-task-actions button")].filter(button => button.scrollWidth > button.clientWidth + 1 || button.getBoundingClientRect().right > node.getBoundingClientRect().right).length }));
    assert.ok(wide.page <= 1 && wide.rows.every(extra => extra <= 1) && !wide.cut, `${what}: ${JSON.stringify(wide)}`);
  };
  await size(1440, 900);
  const sidebar = name => page.locator(".sp-rail > .sp-rail-item").filter({ hasText: name }), agents = page.getByRole("region", { name: "All agents", exact: true });
  const row = name => agents.getByRole("article", { name, exact: true }), dialog = page.getByRole("dialog", { name: "Bot settings", exact: true });
  const profiles = async () => (await page.evaluate(async () => (await fetch("/api/bots")).json())).bots;
  const team = (await profiles()).map(bot => bot.name);
  const surface = locator => locator.evaluate(node => {
    const style = getComputedStyle(node);
    return [style.backgroundImage, style.borderRadius, style.boxShadow];
  });
  await message.blur();
  const composer = await surface(page.locator(".sp-composer"));

  // The sidebar opens the page in the chat's place and says where the user is; the draft waits in the chat.
  await message.fill("Keep this unsent draft.");
  await sidebar("Agents").click(); await agents.waitFor();
  assert.deepEqual(await surface(row("Spark")), composer, "agent cards share the floating chat surface");
  assert.equal(await sidebar("Agents").getAttribute("aria-current"), "page");
  assert.equal(await message.isVisible(), false);
  assert.equal(await page.locator(".sp-header-context").innerText(), "Agents");
  assert.equal(await page.getByRole("button", { name: /^Choose bot:/ }).count(), 0, "the page lists the agents, so the header's menu is not shown beside it");
  assert.deepEqual(await agents.getByRole("heading", { level: 3 }).allTextContents(), team);
  assert.match(await row("Spark").innerText(), /App default\s+fixture-model\s+All tools\s+Works with \d agents\s+Ready/);
  assert.match(await row("Fixer").innerText(), /Computer access\s+Commands off/);
  await overflow("wide window"); await capture("agents.png");
  const search = agents.getByRole("searchbox", { name: "Search agents" });
  await search.fill("  mIa ");
  assert.deepEqual(await agents.getByRole("heading", { level: 3 }).allTextContents(), ["Mia"]);
  await search.fill("no-such-agent");
  await agents.getByText("No matching agents.").waitFor();
  await search.fill("");
  assert.deepEqual(await agents.getByRole("heading", { level: 3 }).allTextContents(), team);

  // Settings of a row: the editor of today over the page, and the row says what was saved.
  await row("Mia").getByRole("button", { name: "Settings · Mia", exact: true }).click(); await dialog.waitFor();
  await dialog.getByRole("heading", { name: "Mia settings", exact: true }).waitFor(); await capture("agent-settings.png");
  // Pairing belongs to a saved agent now. Opening its tab must query that profile alone.
  const agentId = (await profiles()).find(bot => bot.name === "Mia").id;
  const statusRequest = page.waitForRequest(request => request.url().endsWith("/api/integrations")
    && request.method() === "POST" && request.postDataJSON()?.action === "telegram");
  await dialog.getByRole("tab", { name: "Telegram", exact: true }).click();
  const status = (await statusRequest).postDataJSON();
  assert.equal(status.operation, "status");
  assert.equal(status.agentId, agentId);
  await dialog.getByText("Not connected", { exact: true }).waitFor();
  const token = dialog.getByLabel("Bot token");
  assert.equal(await token.getAttribute("type"), "password");
  assert.equal(await token.inputValue(), "");
  await dialog.getByRole("tab", { name: "Model", exact: true }).click();
  await dialog.getByLabel("Connection", { exact: true }).selectOption("test");
  await dialog.getByRole("combobox", { name: "Model", exact: true }).selectOption("second-model");
  await dialog.getByRole("button", { name: "Save bot", exact: true }).click(); await dialog.waitFor({ state: "hidden" });
  await agents.waitFor(); assert.match(await row("Mia").innerText(), /second-model\s+Fixture/);
  await search.fill("second-model");
  assert.deepEqual(await agents.getByRole("heading", { level: 3 }).allTextContents(), ["Mia"]);
  await search.fill("");
  assert.equal((await profiles()).find(bot => bot.name === "Mia").model, "second-model");

  // Tasks and Agents take turns in the same place.
  await sidebar("Tasks").click(); await page.getByRole("region", { name: "Autonomous tasks", exact: true }).waitFor();
  assert.equal(await agents.count(), 0); assert.equal(await sidebar("Agents").getAttribute("aria-current"), null);
  await page.getByRole("button", { name: /^Choose bot:/ }).waitFor();
  await sidebar("Agents").click(); await agents.waitFor(); await backToChat(page);
  assert.equal(await message.inputValue(), "Keep this unsent draft.");

  // The header's menu chooses, and leads to the page; Chat options hold what belongs to the chat.
  await openBotMenu(page);
  const menu = page.getByRole("region", { name: "Agents", exact: true });
  assert.deepEqual(await menu.getByRole("button").evaluateAll(buttons => buttons.map(button => button.getAttribute("aria-label") ?? button.textContent)), ["Close team menu", ...team, "Manage agents"]);
  await capture("agent-menu.png");
  await page.keyboard.press("End"); await page.keyboard.press("Enter"); await agents.waitFor();
  assert.equal(await agents.getByRole("heading", { name: "Agents", exact: true }).evaluate(node => node === document.activeElement), true, "the keyboard goes on from the page");
  await backToChat(page);
  await page.getByLabel("Chat options", { exact: true }).click();
  assert.deepEqual(await page.locator(".rs-options button").allTextContents(), ["Hide session panel"]);
  await capture("chat-options.png"); await page.keyboard.press("Escape");

  // A task that runs is said in its agent's row, also when it was started in another chat.
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByRole("button", { name: "Stop agent", exact: true }).waitFor();
  for (let wait = 0; !release && wait < 200; wait++) await page.waitForTimeout(50);
  await sidebar("Agents").click(); await row("Spark").getByText("Working", { exact: true }).waitFor();
  await row("Spark").getByText("1 task running", { exact: true }).waitFor(); await capture("agent-working.png");
  release(); await row("Spark").getByText("Ready", { exact: true }).waitFor();
  assert.equal(await row("Spark").getByText("1 task running", { exact: true }).count(), 0);

  // Open chat goes to that agent's chat; New agent makes one and opens a chat with it.
  await row("Elon").getByRole("button", { name: "Open chat · Elon", exact: true }).click();
  await activeBot(page, "Elon").waitFor(); await message.waitFor(); assert.equal(await agents.count(), 0);
  await (await openAgents(page)).getByRole("button", { name: "New agent", exact: true }).click();
  const create = page.getByRole("dialog", { name: "New bot", exact: true });
  await create.waitFor();
  assert.equal(await create.getByRole("tab", { name: "Telegram", exact: true }).count(), 0, "Save the agent before pairing");
  await create.getByLabel("Name", { exact: true }).fill("Planner with a rather long name for rows"); await create.getByLabel("Specialty", { exact: true }).fill("Planning projects of every size and saying what each of their steps needs before it can begin.");
  await create.getByRole("tab", { name: "Instructions", exact: true }).click(); await create.getByLabel("Personality and instructions", { exact: true }).fill("Plan.");
  await create.getByRole("button", { name: "Save bot", exact: true }).click(); await activeBot(page, "Planner with a rather long name for rows").waitFor();

  // Every width shows the page whole: the sidebar's drawer below 900 px, one column of rows below 490.
  for (const theme of ["light", "black"]) {
    await page.evaluate(theme => fetch("/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme }) }), theme);
    await page.reload(); await message.waitFor();
    await openAgents(page); await size(1440, 900); await page.waitForTimeout(200); await overflow(`${theme}, wide`); await capture(`agents-${theme}.png`);
    for (const [width, height] of [[1000, 760], [760, 700], [420, 800]]) { await size(width, height); await page.waitForTimeout(200); await overflow(`${theme}, ${width} px`); await capture(`agents-${theme}-${width}.png`); }
    await size(1440, 900);
  }
  // The button that opens the chat list in a narrow window lies over the page: neither page's heading is under it.
  const covered = async name => page.evaluate(name => {
    const heading = [...document.querySelectorAll(".sp-tasks > header h1")].find(node => node.textContent === name), range = document.createRange();
    range.selectNodeContents(heading); const text = range.getBoundingClientRect(), button = document.querySelector(".sp-mobile-navigation").getBoundingClientRect();
    return button.width > 0 && text.left < button.right && text.right > button.left && text.top < button.bottom && text.bottom > button.top;
  }, name);
  for (const width of [860, 420]) { await size(width, 800); await page.waitForTimeout(200); assert.equal(await covered("Agents"), false, `Agents at ${width} px`); }
  await size(1440, 900); await sidebar("Tasks").click(); await page.getByRole("region", { name: "Autonomous tasks", exact: true }).waitFor();
  for (const width of [860, 420]) { await size(width, 800); await page.waitForTimeout(200); assert.equal(await covered("Tasks"), false, `Tasks at ${width} px`); await capture(`tasks-${width}.png`); }
  assert.deepEqual(errors, []);
  console.log("PASS: the sidebar opens every agent's model, access, status and settings; the header's menu only chooses; Chat options hold the chat's own items; every width and theme.");
} catch (error) {
  if (app) { const page = await app.firstWindow().catch(() => null); if (page) console.error((await page.locator("body").innerText().catch(() => "")).slice(-3000)); console.error(errors); }
  throw error;
} finally {
  if (app) await app.close().catch(() => {});
  await provider.close(); temp.cleanup();
}
