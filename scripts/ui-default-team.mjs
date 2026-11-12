import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { openBotMenu } from "./bot-menu-driver.mjs";

/**
 * First launch with an empty profile shows the bundled team (lib/team/defaultBots.ts):
 * every bot tab, generated avatars, and an existing profile's own bots untouched.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node scripts/ui-default-team.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const bundled = (await import(pathToFileURL(join(root, "lib/team/defaultBots.ts")).href)).default;
let app;
const errors = [], output = join(root, "tests/.tmp/ui-default-team");
try {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-preview"), SPARK_CHAT_PROFILE: join(temp.path, "profile"),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18090", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test", LLM_TEST_URL: "http://127.0.0.1:9/v1", LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "fixture-model" });
  delete env.ELECTRON_RUN_AS_NODE;
  const launcher = join(temp.path, "launch.cjs");
  writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  const get = async path => page.evaluate(async path => (await fetch(path)).json(), path);
  const { bots } = await get("/api/bots");
  assert.deepEqual(bots.map(bot => bot.id), bundled.map(bot => bot.id), "A fresh profile serves the bundled team");
  assert.deepEqual(bots.map(bot => bot.name), bundled.map(bot => bot.name));
  assert.ok(bots.every(bot => bot.endpoint === "" && bot.model === ""), "Bundled bots inherit the default connection");
  assert.ok(bots.filter(bot => bot.id !== "fixer").every(bot => typeof bot.avatarImage === "string" && bot.avatarImage.startsWith("data:image/png;base64,")), "Existing bundled bots retain their generated avatars");
  const fixer = bots.find(bot => bot.id === "fixer");
  assert.ok(fixer, "Fixer is in the fresh-profile default team");
  assert.deepEqual(fixer.computerAccess, { commands: "disabled", readFolders: [] });
  assert.equal(fixer.handoffs, false); assert.deepEqual(fixer.teammates, []);
  const tabs = await openBotMenu(page);
  for (const bot of bundled) await tabs.getByRole("button", { name: bot.name, exact: true }).waitFor();
  assert.equal(await tabs.locator("img").count(), bundled.filter(bot => bot.avatarImage).length, "Generated avatars render as images and Fixer can use its emoji fallback");
  mkdirSync(output, { recursive: true });
  await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
  await page.waitForTimeout(350);
  const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
  writeFileSync(join(output, "first-launch.png"), Buffer.from(data, "base64"));
  // Saving one bot writes the whole team into the profile; the bundle no longer decides.
  const post = async (path, body) => { const result = await page.evaluate(async ({ path, body }) => { const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { ok: response.ok, data: await response.json() }; }, { path, body }); assert.ok(result.ok, JSON.stringify(result.data)); return result.data; };
  await post("/api/bots", { ...bots[1], name: "Renamed scout" });
  const after = (await get("/api/bots")).bots;
  assert.equal(after[1].name, "Renamed scout"); assert.equal(after.length, bundled.length); assert.equal(after[0].avatarImage, bots[0].avatarImage, "Other bots keep their bundled avatars once stored");
  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ bots: bots.map(bot => ({ id: bot.id, name: bot.name, avatarBytes: Math.round((bot.avatarImage?.length ?? 0) * 3 / 4) })), errors }, null, 2));
  console.log(`Default team UI passed: ${bots.map(bot => bot.name).join(", ")} on first launch with avatars; edits persist.`);
} finally {
  await app?.close().catch(() => {});
  temp.cleanup();
}
