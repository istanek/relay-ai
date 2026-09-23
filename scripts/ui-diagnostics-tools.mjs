import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { tempWorkspace } from "../tests/helpers.mjs";

/**
 * 1.0.6 surfaces: the Diagnostics tab shows the build and connections without a
 * key, and Bot settings edits a bundled specialist's tool groups.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node scripts/ui-diagnostics-tools.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const { TOOL_GROUPS } = await import(pathToFileURL(join(root, "lib/toolMetadata.ts")).href);
const total = TOOL_GROUPS.reduce((count, group) => count + group.tools.length, 0);
let app;
const errors = [], output = join(root, "tests/.tmp/ui-diagnostics-tools");
try {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: process.env.SPARK_BUILD_DIR || ".next-preview", SPARK_CHAT_PROFILE: join(temp.path, "profile"),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18091", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test", LLM_TEST_URL: "http://127.0.0.1:9/v1", LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_TEST_KEY: "fixture-key-1234567890", LLM_MODEL: "fixture-model" });
  delete env.ELECTRON_RUN_AS_NODE;
  const launcher = join(temp.path, "launch.cjs");
  writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], env, timeout: 60000 });
  const page = await app.firstWindow(); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  mkdirSync(output, { recursive: true });
  const capture = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
    await page.waitForTimeout(350);
    const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(data, "base64"));
  };

  // Diagnostics: build, database, connections without the key, empty log tail.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("region", { name: "Settings", exact: true }).getByRole("button", { name: "Diagnostics", exact: true }).click();
  const diagnostics = page.getByRole("region", { name: "Diagnostics", exact: true });
  await diagnostics.getByRole("heading", { name: "Connections", exact: true }).waitFor();
  const text = await diagnostics.innerText();
  assert.match(text, /Version\s+\d+\.\d+\.\d+/, "the inlined version is shown");
  assert.match(text, /\.next-check|\.next-preview/); assert.match(text, /test\.db/); assert.match(text, /Fixture/); assert.match(text, /127\.0\.0\.1:9/); assert.match(text, /configured/);
  assert.ok(!text.includes("fixture-key-1234567890"), "the key never reaches the panel");
  assert.match(text, /Bots\s+5/);
  await capture("diagnostics.png");
  await page.getByRole("button", { name: "Close settings", exact: true }).click();

  // Bot settings: Elon ships with a limited toolset, edited by group.
  await page.getByRole("navigation", { name: "Bots", exact: true }).getByRole("button", { name: "Elon", exact: true }).click();
  await page.getByRole("button", { name: "Configure Elon", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Bot settings", exact: true });
  const limit = dialog.getByRole("checkbox", { name: "Limit this bot to selected tool groups", exact: true });
  await limit.waitFor(); assert.equal(await limit.isChecked(), true, "the bundled specialist is limited");
  await dialog.getByText(`18 of ${total} tools.`, { exact: false }).waitFor();
  for (const [group, on] of [["Research", true], ["Workspace reading", true], ["Files and commands", false], ["Image generation", false], ["Team", true], ["Setup and integrations", false]]) {
    assert.equal(await dialog.getByRole("checkbox", { name: new RegExp(`^${group} `) }).isChecked(), on, `${group} is ${on ? "on" : "off"} for Elon`);
  }
  await capture("bot-tools.png");
  await dialog.getByRole("checkbox", { name: /^Files and commands / }).check();
  await dialog.getByText(`22 of ${total} tools.`, { exact: false }).waitFor();
  await dialog.getByRole("button", { name: "Save bot", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  const bots = await page.evaluate(async () => (await fetch("/api/bots")).json());
  const elon = bots.bots.find(bot => bot.name === "Elon");
  assert.equal(elon.tools.length, 22); assert.ok(elon.tools.includes("write_file") && !elon.tools.includes("generate_image"));
  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ diagnosticsShown: true, keyHidden: true, elonTools: elon.tools.length, errors }, null, 2));
  console.log("Diagnostics and tools UI passed: report without the key; Elon's groups edited and saved.");
} finally {
  await app?.close().catch(() => {});
  temp.cleanup();
}
