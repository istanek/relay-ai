import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { LAGUNA_TEMPLATE } from "../tests/fixtures/chat-templates.mjs";

/**
 * The model menu's Reasoning control (app/ModelPicker.tsx). For a model on the app's local llama.cpp connection it
 * offers Connection setting, On and Off: Off is saved with the UI preferences, the collapsed menu says "thinking off",
 * and the next request asks the template for enable_thinking false; back to Connection setting, it thinks again. A
 * change while a task runs applies from the next message. Tab reaches the control, arrow keys still move among the
 * models, Escape closes the menu. The marker says what the model really gets: when the server's chat template thinks only
 * when asked (Laguna-XS-2.1), Auto keeps thinking off and the menu says so, and On asks it to think. Once the server is a
 * llama-server that caps thinking per request (b10360), the menu offers Off, Low, Medium and High: Low sends the thinking
 * budget with its closing message, the marker names the level and the note the budget, High sends none. While its /props
 * does not answer, the menu and the next run keep the build it named last, so Low still caps. An Ollama connection
 * offers levels; glm-5.3-flash cannot turn thinking off, so Off shows its lowest level with the Settings note. Claude is
 * disabled with the Settings note.
 * Light and dark captures. Mock providers, its own temporary profile and workspace; no real model or key.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node scripts/ui-model-reasoning.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const LOCAL = "qwen-thinking-fixture", QWEN3_LIKE = "{% if enable_thinking is defined and enable_thinking is false %}<think></think>{% endif %}";
// The chat template and build the fake llama-server reports; switched to Laguna's to check what Auto then means, and to
// b10360, which caps thinking per request, to check the thinking budgets. busy: /props does not answer (503).
let template = QWEN3_LIKE, build = "", busy = false;
let app, release = () => {};
const errors = [], chats = [], output = join(root, "tests/.tmp/ui-model-reasoning");

/** The newest request the user typed: run blocks and notes from the app are user-role envelopes that start with "[". */
const typed = body => body.messages.filter(message => message.role === "user" && typeof message.content === "string" && !message.content.startsWith("[")).at(-1)?.content ?? "";
// The app's llama-server: LLAMA_PORT points here, so this connection is the local one. Its /props names a chat template.
const llama = await fakeProvider(async (body, response, _count, request) => {
  if (request.url === "/props" && busy) { response.writeHead(503); return response.end("Busy"); }
  if (request.url === "/props") return response.end(JSON.stringify({ chat_template: template, default_generation_settings: { n_ctx: 32768 }, total_slots: 4, model_alias: LOCAL, ...(build ? { build_info: build } : {}) }));
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: LOCAL }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Reasoning fixture" }, finish_reason: "stop" }] }));
  const text = typed(body), round = chats.filter(item => item.text === text).length + 1;
  chats.push({ text, round, enable: body.chat_template_kwargs?.enable_thinking, think: body.think, effort: body.reasoning_effort, budget: body.reasoning_budget_tokens, message: body.reasoning_budget_message });
  // The slow task's first round waits for the check, then asks for one tool, so the task has a second round.
  if (text === "Slow task" && round === 1) {
    await new Promise(resolve => { release = resolve; });
    return reply(response, { content: "Looking first.", calls: [{ name: "list_files", args: {} }] });
  }
  reply(response, { content: `${text} Done.` });
}, { metadata: true });
// An Ollama connection (levels) and a Claude connection (disabled); neither gets a chat request here.
const ollama = await fakeProvider(async (_body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "cloud-fixture" }, { id: "glm-5.3-flash" }] }));
  response.writeHead(404); response.end("No inference in this check.");
}, { metadata: true });
const claude = await fakeProvider(async (_body, response, _count, request) => {
  if (request.method === "GET" && request.url.startsWith("/v1/models")) return response.end(JSON.stringify({ data: [{ id: "claude-fixture" }], has_more: false }));
  response.writeHead(404); response.end("No inference in this check.");
}, { metadata: true });
try {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-preview"), SPARK_CHAT_PROFILE: join(temp.path, "profile"), SPARK_DEFAULT_TEAM: "presets",
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: new URL(llama.url).port, OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "local,cloud,claude", LLM_MODEL: LOCAL, LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "1024",
    LLM_LOCAL_URL: llama.url, LLM_LOCAL_TYPE: "openai", LLM_LOCAL_LABEL: "Local · llama.cpp",
    LLM_CLOUD_URL: ollama.url, LLM_CLOUD_TYPE: "ollama", LLM_CLOUD_LABEL: "Fixture Ollama", LLM_CLOUD_REASONING: "high",
    LLM_CLAUDE_URL: claude.url, LLM_CLAUDE_TYPE: "anthropic", LLM_CLAUDE_LABEL: "Fixture Claude", LLM_CLAUDE_KEY: "fixture-anthropic-1234567890" });
  delete env.ELECTRON_RUN_AS_NODE;
  const launcher = join(temp.path, "launch.cjs");
  writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.waitFor();
  mkdirSync(output, { recursive: true });
  const capture = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
    await page.waitForTimeout(350);
    const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(data, "base64"));
  };
  const trigger = page.getByRole("button", { name: "Model", exact: true }), menu = page.getByRole("dialog", { name: "Choose model", exact: true });
  const reasoning = menu.getByRole("combobox", { name: "Reasoning", exact: true }), marker = page.locator(".sp-model-trigger .sp-model-reasoning-mark");
  const openMenu = async () => { if (!(await menu.isVisible())) await trigger.click(); await menu.waitFor(); };
  const closeMenu = async () => { if (await menu.isVisible()) { await page.getByLabel("Search models", { exact: true }).press("Escape"); await menu.waitFor({ state: "hidden" }); } };
  const saved = () => page.evaluate(async () => (await (await fetch("/api/ui-preferences")).json()).preferences.modelReasoning);
  const choose = async value => {
    await openMenu();
    const patched = page.waitForResponse(response => response.url().endsWith("/api/ui-preferences") && response.request().method() === "PATCH");
    await reasoning.selectOption(value);
    assert.equal((await patched).status(), 200);
  };
  const send = async text => {
    const before = chats.length;
    await box.fill(text);
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await page.getByText(`${text} Done.`, { exact: true }).waitFor();
    await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
    return chats.slice(before);
  };
  const pick = async model => {
    await openMenu();
    await page.getByLabel("Search models", { exact: true }).fill(model);
    const bot = page.waitForResponse(response => response.url().endsWith("/api/bots") && response.request().method() === "POST");
    await menu.getByRole("option", { name: model, exact: true }).click();
    assert.equal((await bot).status(), 200);
    await page.waitForFunction(name => document.querySelector(".sp-model-current strong")?.textContent === name, model);
  };
  /** WCAG contrast of an element's text against its own background. */
  const contrast = locator => locator.evaluate(element => {
    const channels = value => value.match(/[\d.]+/g).slice(0, 3).map(Number);
    const luminance = rgb => rgb.map(c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const style = getComputedStyle(element), a = luminance(channels(style.color)), b = luminance(channels(style.backgroundColor));
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  await page.waitForFunction(name => document.querySelector(".sp-model-current strong")?.textContent === name, LOCAL);

  // The local model: Connection setting (Auto), On, Off; nothing marked while it thinks at its default depth.
  assert.equal(await marker.count(), 0);
  await openMenu();
  assert.deepEqual(await reasoning.locator("option").allTextContents(), ["Connection setting (Auto)", "On", "Off"]);
  assert.equal(await reasoning.inputValue(), "");
  assert.equal(await menu.locator(".sp-model-reasoning-target").innerText(), LOCAL);
  // Keyboard: Tab from the search reaches the control; arrow keys still move among the models; Escape closes the menu.
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Search models");
  // Connection controls, model rows and pins come before Reasoning in the visual and keyboard order.
  const steps = 1 + await menu.locator(".sp-model-options button:enabled:visible").count();
  for (let i = 0; i < steps; i++) await page.keyboard.press("Tab");
  assert.equal(await reasoning.evaluate(element => element === document.activeElement), true, "Tab reaches the Reasoning control");
  for (let i = 0; i < steps; i++) await page.keyboard.press("Shift+Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Search models");
  await page.keyboard.type("fixture");
  await menu.getByRole("option", { name: "cloud-fixture", exact: true }).waitFor();
  await page.keyboard.press("ArrowDown");
  const focusedOption = () => page.evaluate(() => document.activeElement?.getAttribute("role") === "option" ? document.activeElement.getAttribute("aria-label") : null);
  const first = await focusedOption();
  await page.keyboard.press("ArrowDown");
  const second = await focusedOption();
  assert.ok(first && second && first !== second, `arrow keys move among the models (${first} -> ${second})`);
  await page.keyboard.press("ArrowUp");
  assert.equal(await focusedOption(), first);
  await reasoning.focus();
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert.equal(await trigger.evaluate(element => element === document.activeElement), true, "Escape on the control closes the menu and returns to the trigger");

  // Off: saved, shown on the collapsed menu, sent as enable_thinking false, and still there after a reload.
  await choose("off");
  assert.deepEqual(await saved(), [{ endpoint: "local", model: LOCAL, reasoning: "off" }]);
  await menu.locator(".sp-model-reasoning").scrollIntoViewIfNeeded();
  await capture("menu-off-light.png");
  assert.ok(await contrast(reasoning) >= 4.5, "the control reads in the light appearance");
  await closeMenu();
  // The marker is on the trigger itself; there is no tooltip repeating it.
  assert.equal((await marker.innerText()).trim(), "· thinking off");
  await capture("trigger-off-light.png");
  let requests = await send("Quick question.");
  assert.deepEqual(requests.map(item => [item.enable, item.think, item.effort]), [[false, false, undefined]], "the next request switches the template's thinking off");
  await page.reload();
  await page.waitForFunction(name => document.querySelector(".sp-model-current strong")?.textContent === name, LOCAL);
  assert.equal((await marker.innerText()).trim(), "· thinking off", "the choice survives a reload");
  await openMenu(); assert.equal(await reasoning.inputValue(), "off"); await closeMenu();

  // Back to the connection's setting by keyboard: on Windows each arrow key on the closed select is a change, and the
  // latest one is saved even when it comes while the previous one is still saving. The marker goes; the model thinks again.
  await openMenu();
  await reasoning.focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  for (let i = 0; i < 200 && ((await saved()).length || await reasoning.inputValue() !== ""); i++) await page.waitForTimeout(25);
  assert.deepEqual(await saved(), [], "Off -> On -> Connection setting: the last choice is the saved one");
  assert.equal(await reasoning.inputValue(), "");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert.equal(await marker.count(), 0);
  requests = await send("Thinking again.");
  assert.deepEqual(requests.map(item => item.enable), [true]);

  // While a task runs: the menu opens, models stay put, and a change applies from the next message. The change is made
  // once the task's first request is at the server, so the task has certainly resolved its choice.
  await box.fill("Slow task");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByRole("button", { name: "Stop agent", exact: true }).waitFor();
  for (let i = 0; i < 400 && !chats.some(item => item.text === "Slow task"); i++) await page.waitForTimeout(25);
  assert.ok(chats.some(item => item.text === "Slow task"), "the slow task's first request reached the server");
  await page.waitForFunction(() => document.querySelector(".sp-model-trigger")?.disabled === false);
  await openMenu();
  await menu.getByText("A task is running: this applies from the next message.", { exact: true }).waitFor();
  await page.getByLabel("Search models", { exact: true }).fill("fixture");
  assert.equal(await menu.getByRole("option", { name: LOCAL, exact: true }).isDisabled(), true, "the running task keeps its model");
  await choose("off");
  await capture("menu-running-light.png");
  await closeMenu();
  release();
  await page.getByText("Slow task Done.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  assert.deepEqual(chats.filter(item => item.text === "Slow task").map(item => [item.round, item.enable]), [[1, true], [2, true]], "the running task kept the choice it started with");
  requests = await send("After the change.");
  assert.deepEqual(requests.map(item => item.enable), [false], "the next message uses the new choice");
  await choose("on");
  await closeMenu();
  assert.equal(await marker.count(), 0, "On is the model's default depth");
  requests = await send("With On.");
  assert.deepEqual(requests.map(item => [item.enable, item.effort]), [[true, undefined]]);

  // The server now serves a template that thinks only when asked (Laguna-XS-2.1). After a refresh the menu reads it: under
  // the connection's Auto the model is not asked to think, and the marker and a note say so; On asks it to think.
  template = LAGUNA_TEMPLATE;
  await choose("");
  const refreshed = page.waitForResponse(response => response.url().endsWith("/api/models"));
  await menu.getByRole("button", { name: "Refresh", exact: true }).click();
  await refreshed;
  const lagunaNote = "This model thinks only when asked, so Auto keeps thinking off. Choose On to think.";
  await menu.getByText(lagunaNote, { exact: true }).waitFor();
  await menu.locator(".sp-model-reasoning").scrollIntoViewIfNeeded();
  await capture("menu-laguna-auto-light.png");
  await closeMenu();
  assert.equal((await marker.innerText()).trim(), "· thinking off", "Auto keeps the template's own default");
  requests = await send("Laguna by default.");
  assert.deepEqual(requests.map(item => [item.enable, item.think]), [[false, false]], "not forced to think");
  await choose("on");
  await closeMenu();
  assert.equal((await marker.innerText()).trim(), "· thinking on");
  requests = await send("Laguna asked.");
  assert.deepEqual(requests.map(item => item.enable), [true]);

  // The server is now b10360, which caps thinking per request. After a refresh the menu offers Off, Low, Medium and High
  // for Laguna (the saved On stays visible until replaced); Low sends the 1,024-token budget with its closing message, the
  // marker names the level and the note the budget; High sends no budget.
  build = "b10360-48d22e295";
  await openMenu();
  const capping = page.waitForResponse(response => response.url().endsWith("/api/models"));
  await menu.getByRole("button", { name: "Refresh", exact: true }).click();
  await capping;
  await page.waitForFunction(() => [...document.querySelectorAll(".sp-model-reasoning select option")].some(option => option.textContent === "Medium"));
  assert.deepEqual(await reasoning.locator("option").allTextContents(), ["Connection setting (Auto)", "Off (fastest)", "Low", "Medium", "High", "On"]);
  await choose("low");
  const lowNote = "Thinking stops after 1,024 tokens, then the model answers.";
  await menu.getByText(lowNote, { exact: true }).waitFor();
  assert.deepEqual(await reasoning.locator("option").allTextContents(), ["Connection setting (Auto)", "Off (fastest)", "Low", "Medium", "High"]);
  await menu.locator(".sp-model-reasoning").scrollIntoViewIfNeeded();
  await capture("menu-laguna-low-light.png");
  await closeMenu();
  assert.equal((await marker.innerText()).trim(), "· low reasoning");
  requests = await send("Laguna low.");
  assert.deepEqual(requests.map(item => [item.enable, item.budget, typeof item.message, item.effort]), [[true, 1024, "string", undefined]], "the budget, and no effort Laguna would ignore");
  // A busy server whose /props does not answer: the menu keeps the levels and the next run the cap, from the build it named last.
  busy = true;
  await openMenu();
  const unanswered = page.waitForResponse(response => response.url().endsWith("/api/models"));
  await menu.getByRole("button", { name: "Refresh", exact: true }).click();
  await unanswered;
  assert.deepEqual(await reasoning.locator("option").allTextContents(), ["Connection setting (Auto)", "Off (fastest)", "Low", "Medium", "High"], "the levels stay");
  await menu.getByText(lowNote, { exact: true }).waitFor();
  await closeMenu();
  requests = await send("Laguna low, server busy.");
  assert.deepEqual(requests.map(item => [item.enable, item.budget]), [[true, 1024]], "the run still caps Low");
  busy = false;
  await choose("medium");
  await menu.getByText("Thinking stops after 2,048 tokens, then the model answers.", { exact: true }).waitFor();
  await choose("high");
  await closeMenu();
  assert.equal((await marker.innerText()).trim(), "· high reasoning");
  requests = await send("Laguna high.");
  assert.deepEqual(requests.map(item => [item.enable, item.budget, item.message]), [[true, undefined, undefined]], "High thinks without a cap");
  build = "";
  template = QWEN3_LIKE;
  await openMenu();
  const restored = page.waitForResponse(response => response.url().endsWith("/api/models"));
  await menu.getByRole("button", { name: "Refresh", exact: true }).click();
  await restored;
  await choose("off");
  await closeMenu();

  // An Ollama connection offers levels; its connection's High shows until the model chooses Auto.
  await pick("cloud-fixture");
  assert.equal((await marker.innerText()).trim(), "· high reasoning");
  await openMenu();
  assert.deepEqual(await reasoning.locator("option").allTextContents(), ["Connection setting (High)", "Auto", "Off (fastest)", "Low", "Medium", "High", "Max (slowest)"]);
  await choose("auto");
  await closeMenu();
  assert.equal(await marker.count(), 0);
  assert.deepEqual((await saved()).map(item => [item.model, item.reasoning]), [[LOCAL, "off"], ["cloud-fixture", "auto"]], "each model keeps its own choice");

  // glm-5.3-flash cannot turn thinking off: Off is its lowest level, and the menu says so, as Settings does.
  await pick("glm-5.3-flash");
  assert.equal((await marker.innerText()).trim(), "· high reasoning", "the connection's High");
  await choose("off");
  await menu.getByText("This model cannot turn thinking off; Off uses its lowest level, low.", { exact: true }).waitFor();
  await menu.locator(".sp-model-reasoning").scrollIntoViewIfNeeded();
  await capture("menu-glm-off-light.png");
  await closeMenu();
  assert.equal((await marker.innerText()).trim(), "· low reasoning", "what glm really gets, not \"thinking off\"");

  // Claude: disabled, with the note Settings shows.
  await pick("claude-fixture");
  await openMenu();
  assert.equal(await reasoning.isDisabled(), true);
  await menu.getByText("Extended thinking for Claude is not supported in this app yet.", { exact: true }).waitFor();
  assert.equal(await marker.count(), 0);
  await capture("menu-claude-light.png");
  await closeMenu();

  // Dark: the same control and marker, readable.
  const themed = await page.evaluate(async () => (await fetch("/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "dark" }) })).status);
  assert.equal(themed, 200);
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await pick(LOCAL);
  await closeMenu();
  assert.equal((await marker.innerText()).trim(), "· thinking off");
  await capture("trigger-off-dark.png");
  await openMenu();
  assert.equal(await reasoning.inputValue(), "off");
  assert.ok(await contrast(reasoning) >= 4.5, "the control reads in the dark appearance");
  await capture("menu-off-dark.png");
  await closeMenu();
  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ localOptions: ["Connection setting (Auto)", "On", "Off"], offSaved: true, marker: "thinking off", offWire: false,
    reloaded: true, backToConnection: true, runKeptChoice: true, nextMessageChanged: true, onWire: true, lagunaAuto: { marker: "thinking off", wire: false, note: lagunaNote }, lagunaOn: { marker: "thinking on", wire: true },
    budgetOptions: ["Connection setting (Auto)", "Off (fastest)", "Low", "Medium", "High"], lagunaLow: { marker: "low reasoning", budget: 1024, note: lowNote }, lagunaHigh: { marker: "high reasoning", budget: null },
    busyServerKeepsBudget: true,
    glmOff: { marker: "low reasoning", note: true }, ollamaLevels: true, claudeDisabled: true, keyboard: true, darkTheme: true, errors }, null, 2));
  console.log("Model reasoning UI passed: On/Off for the local llama.cpp model, Off saved, marked and sent as enable_thinking false, reload, back to the connection's setting, a change during a run applies from the next message, keyboard, Laguna's template kept off under Auto with the note and asked to think by On, Off/Low/Medium/High on a server that caps thinking with Low's 1,024-token budget on the wire and High without one, kept while /props does not answer, Ollama levels, glm Off shown as low reasoning with the note, Claude disabled, light and dark.");
} finally {
  release();
  await app?.close().catch(() => {});
  await Promise.all([llama.close(), ollama.close(), claude.close()]);
  temp.cleanup();
}
