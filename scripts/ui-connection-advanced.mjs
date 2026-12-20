import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import electronPath from "electron";
import { appWindow, buildDirectory, fakeProvider, launchFolder, tempWorkspace } from "../tests/helpers.mjs";

// Exercise real typing through the empty/nonempty URL transition in an isolated desktop profile.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE || join(root, "node_modules/playwright/index.mjs")).href);
const provider = await fakeProvider((_body, response) => response.end(JSON.stringify({ data: [{ id: "fixture-model" }] })), { metadata: true });
let app;
try {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-preview"), SPARK_CHAT_PROFILE: join(temp.path, "profile"),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"),
    AGENT_WORKSPACE: temp.path, LLAMA_MODEL_DIRS: join(temp.path, "no-models"), OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "fixture-model" });
  delete env.ELECTRON_RUN_AS_NODE;
  const launcher = join(temp.path, "launch.cjs");
  writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app), errors = [];
  page.setDefaultTimeout(15000);
  page.on("pageerror", error => errors.push(error.message));
  await page.waitForFunction(() => document.querySelector(".sp-model-current strong")?.textContent === "fixture-model");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.getByRole("combobox", { name: "Add connection", exact: true }).selectOption("custom");
  const card = settings.getByRole("region", { name: "Custom server", exact: true });
  const advanced = card.locator("details.sp-advanced"), url = card.getByRole("textbox", { name: "Base URL", exact: true });
  const checkOpen = async message => assert.equal(await advanced.evaluate(element => element.open), true, message);
  const typeUrl = async value => {
    await url.focus();
    for (const character of value) {
      await page.keyboard.type(character);
      await checkOpen(`Advanced options stays open after typing ${JSON.stringify(character)}`);
      assert.equal(await url.evaluate(element => element === document.activeElement), true, "Typing keeps focus in the URL");
    }
    assert.equal(await url.inputValue(), value);
  };

  await checkOpen("A new connection with no URL opens Advanced options");
  await typeUrl(provider.url);
  await url.fill("");
  await checkOpen("Clearing the URL keeps Advanced options open");
  await url.fill(provider.url);
  await checkOpen("Pasting a whole URL keeps Advanced options open");
  await card.getByRole("textbox", { name: "Model ID (optional)", exact: true }).fill("fixture-model");
  await checkOpen("Editing the model leaves the panel open");
  await advanced.locator("summary").click();
  assert.equal(await advanced.evaluate(element => element.open), false, "The user can collapse the panel");
  await card.getByRole("textbox", { name: "Name", exact: true }).fill("Custom server");
  await card.getByRole("combobox", { name: "Reasoning", exact: true }).selectOption("low");
  assert.equal(await advanced.evaluate(element => element.open), false, "Other edits keep it collapsed");
  await advanced.locator("summary").click();
  await checkOpen("The user can reopen the panel");
  await settings.getByRole("button", { name: "Agent", exact: true }).click();
  await settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: /^Connections/ }).click();
  if (!await advanced.evaluate(element => element.open)) await advanced.locator("summary").click();
  assert.equal(await url.inputValue(), provider.url, "Switching sections keeps the complete draft URL");
  await url.press("Escape"); assert.equal(await settings.isVisible(), true);
  await settings.getByRole("button", { name: "Close settings", exact: true }).click();
  await settings.getByRole("button", { name: "Keep editing", exact: true }).click();
  assert.equal(await url.inputValue(), provider.url, "Keep editing preserves the draft URL");

  const saved = page.waitForResponse(response => response.url().endsWith("/api/agent-settings") && response.request().method() === "POST");
  await settings.getByRole("button", { name: "Save settings", exact: true }).click();
  assert.equal((await saved).status(), 200);
  // Save keeps the editor open for further changes. Done closes it before we re-check the persisted URL.
  await settings.getByRole("button", { name: "Done", exact: true }).click();
  await settings.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await card.locator(".sp-connection-heading").click();
  assert.equal(await advanced.evaluate(element => element.open), false, "Saved nonempty connections start collapsed");
  await advanced.locator("summary").click();
  assert.equal(await url.inputValue(), provider.url, "The complete URL was saved");
  await url.fill("");
  await typeUrl(provider.url);
  await card.getByRole("button", { name: "Test connection", exact: true }).click();
  await card.getByText("Connected · 1 models available", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  const output = join(root, "tests/.tmp/ui-connection-advanced"); mkdirSync(output, { recursive: true });
  writeFileSync(join(output, "proof.json"), JSON.stringify({ passed: true, platform: process.platform, personalProfileUsed: false, provider: "local model-list fixture", errors,
    checks: ["first character and complete typing retain focus", "clearing and pasting", "model edits", "manual toggles", "section switching and Keep editing preserve draft", "Escape stays in field", "save/reopen", "saved connection editing", "test connection"] }, null, 2));
  console.log("Connection Advanced options passed: first character, complete typing, clearing, pasting, model edits, manual toggles, section switching, Escape, Keep editing, save/reopen, focus and connection test.");
} finally {
  await app?.close().catch(() => {});
  await provider.close();
  temp.cleanup();
}
