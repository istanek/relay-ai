import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import electronPath from "electron";

/**
 * Settings > Appearance offers Black: choosing it saves the preference and turns
 * the app background pure black with neutral surfaces.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node scripts/ui-black-theme.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app, page;
const errors = [], output = join(root, "tests/.tmp/ui-black-theme");
try {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-preview"), SPARK_CHAT_PROFILE: join(temp.path, "profile"),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18093", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test", LLM_TEST_URL: "http://127.0.0.1:9/v1", LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "fixture-model" });
  delete env.ELECTRON_RUN_AS_NODE;
  const launcher = join(temp.path, "launch.cjs");
  writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("region", { name: "Settings", exact: true }).getByRole("button", { name: "Appearance", exact: true }).click();
  const black = page.getByRole("group", { name: "Color theme", exact: true }).getByRole("button", { name: "Black", exact: true });
  await black.click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "black");
  const colors = await page.evaluate(() => { const style = getComputedStyle(document.documentElement); return { bg: style.getPropertyValue("--sp-bg").trim(), surface: style.getPropertyValue("--sp-surface").trim(), body: getComputedStyle(document.body).backgroundColor }; });
  // The production CSS minifier shortens #000000 to #000; the painted colour is what matters.
  // The redesigned black theme's surface: --sp-surface under :root[data-theme="black"] in app/interface.css.
  assert.ok(["#000", "#000000"].includes(colors.bg), colors.bg); assert.equal(colors.surface, "#0e0e0e");
  assert.equal(await black.getAttribute("aria-pressed"), "true");
  const saved = await page.evaluate(async () => (await fetch("/api/ui-preferences")).json());
  assert.equal(saved.preferences.theme, "black", "the choice is saved");
  mkdirSync(output, { recursive: true });
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.getByRole("button", { name: "Connections", exact: true }).click();
  assert.match(await settings.getByRole("region", { name: "Fixture", exact: true }).innerText(), /OpenAI-compatible · This computer/);
  await settings.getByRole("button", { name: "Agent", exact: true }).click();
  await settings.getByText("Advanced settings", { exact: true }).click();
  await settings.getByLabel("Model requests per task (0 = no limit)", { exact: true }).fill("159");
  await page.route("**/api/agent-settings", route => route.request().method() === "POST"
    ? route.fulfill({ status: 409, json: { error: "Stop active runs before changing agent settings." } }) : route.fallback());
  await settings.getByRole("button", { name: "Save settings", exact: true }).click();
  const reload = settings.getByRole("button", { name: "Reload saved values (discard this draft)", exact: true });
  await reload.waitFor();
  const control = await reload.evaluate(element => { const style = getComputedStyle(element); return { bg: style.backgroundColor, ink: style.color, width: element.getBoundingClientRect().width, parentWidth: element.parentElement.getBoundingClientRect().width }; });
  assert.ok(control.bg.match(/\d+/g).slice(0, 3).every(value => Number(value) < 80), `conflict action has a dark background: ${control.bg}`);
  assert.ok(control.ink.match(/\d+/g).slice(0, 3).every(value => Number(value) > 180), `conflict action has readable text: ${control.ink}`);
  assert.ok(control.width < control.parentWidth * .9, "the conflict action does not stretch into a full-width bar");
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const conflictShot = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, "settings-conflict.png"), Buffer.from(conflictShot, "base64"));
  await reload.click(); await reload.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Close settings", exact: true }).click();
  // The black theme deliberately separates the sidebar from the black canvas (--sp-pane-side in app/interface.css).
  // Settings owns the window while it is open and hides the sidebar (app/relay.css), so its colour is read once it shows again.
  const sidebar = page.locator(".sp-sidebar");
  await sidebar.waitFor();
  assert.equal(await sidebar.evaluate(element => getComputedStyle(element).backgroundColor), "rgb(8, 8, 8)", "the sidebar keeps a neutral surface apart from the black canvas");
  await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
  await page.waitForTimeout(350);
  const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
  writeFileSync(join(output, "black.png"), Buffer.from(data, "base64"));
  await page.reload(); await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "black", "the saved theme survives a reload");
  assert.deepEqual(errors, []);
  console.log(`Black theme UI passed: saved, applied (${colors.bg} background), readable conflict action, local service labels and kept after reload.`);
} catch (error) {
  mkdirSync(output, { recursive: true });
  if (page) writeFileSync(join(output, "failure.txt"), await page.locator("body").innerText().catch(() => ""));
  throw error;
} finally {
  await app?.close().catch(() => {});
  temp.cleanup();
}
