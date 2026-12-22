import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { appWindow, buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";

// Real UI + API + SQLite persistence with an isolated profile and no model files.
// Launching and reopening never uses the person's profile or runs inference.
const root = resolve("."), build = buildDirectory(root, ".next-preview"), temp = tempWorkspace();
const output = resolve(process.env.SPARK_LOCAL_STARTUP_OUT || "tests/.tmp/ui-local-startup-preference");
mkdirSync(output, { recursive: true });
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const providerCalls = [];
const provider = await fakeProvider((_body, response, _index, request) => {
  providerCalls.push({ method: request.method, path: new URL(request.url, "http://fixture").pathname });
  assert.equal(request.method, "GET", "This check must not run inference");
  response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
}, { metadata: true });
// The app's own model server gets a port of its own, one nothing listens on. On the default 8080 another program's
// server (PAIR on the owner's computer, with a model loaded) counted as a model that runs, and the assertion that no
// local model starts during this fixture then spoke of that program and failed whenever it was up.
const idlePort = await new Promise(resolve => {
  const probe = createServer();
  probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});
const env = { ...process.env };
for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: join(temp.path, "profile"),
  SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"),
  AGENT_WORKSPACE: temp.path, LLAMA_MODEL_DIRS: join(temp.path, "no-models"), OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
  LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "fixture-model",
  LLAMA_PORT: String(idlePort) });
delete env.ELECTRON_RUN_AS_NODE;
const launcher = join(temp.path, "local-startup-launcher.cjs");
writeFileSync(launcher, `import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
const errors = [], saved = [], launches = [];
let app, page;
const start = async () => {
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(15000);
  // An empty library opens Get models. Keep its unrelated catalog/hardware
  // request local too; the preference itself still uses the real API/database.
  await page.route("**/api/model-recommendations*", route => route.fulfill({ json: { models: [], checkedAt: Date.now() } }));
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/api/local-models" && request.method() === "POST") saved.push(request.postDataJSON());
  });
  launches.push(Date.now());
};
const openLocalModels = async () => {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.getByRole("button", { name: "Local models", exact: true }).click();
  // Since the redesign the startup preference stands on Installed and Advanced, not on Get models
  // (app/LocalModelsPage.tsx), and this empty library opens Get models again each time Settings
  // opens (app/page.tsx resets the picked view): pick Installed, where the preference is.
  await settings.getByRole("tab", { name: /^Installed/ }).click();
  const checkbox = settings.getByRole("checkbox", { name: "Load the last local model when Relay AI starts", exact: true });
  await checkbox.waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('input[type="checkbox"]')].some(input => input.closest("label")?.textContent?.includes("Load the last local model when Relay AI starts") && !input.disabled));
  return checkbox;
};
const closeSettings = () => page.getByRole("button", { name: "Close settings", exact: true }).click();
const savedValue = () => page.evaluate(async () => {
  const response = await fetch("/api/local-models?preferences=1");
  if (!response.ok) throw new Error(`Preference read failed: ${response.status}`);
  return (await response.json()).autoRestore;
});
const setPreference = async (checkbox, value) => {
  const response = page.waitForResponse(response => new URL(response.url()).pathname === "/api/local-models" && response.request().method() === "POST");
  assert.equal(await checkbox.isChecked(), !value);
  await checkbox.click();
  const result = await response;
  assert.equal(result.status(), 200);
  assert.equal((await result.json()).autoRestore, value);
  assert.equal(await savedValue(), value);
  await page.waitForFunction(() => [...document.querySelectorAll('input[type="checkbox"]')].some(input => input.closest("label")?.textContent?.includes("Load the last local model when Relay AI starts") && !input.disabled));
  assert.equal(await checkbox.isChecked(), value);
};
try {
  await start();
  let checkbox = await openLocalModels();
  assert.equal(await checkbox.isChecked(), false, "Startup loading requires an explicit opt-in");
  assert.equal(await savedValue(), false);
  await setPreference(checkbox, true);
  await closeSettings(); checkbox = await openLocalModels();
  assert.equal(await checkbox.isChecked(), true, "Saved value survives closing and reopening Settings");
  await app.close(); app = null;
  await start(); checkbox = await openLocalModels();
  assert.equal(await checkbox.isChecked(), true, "On survives full Electron/server restart");
  assert.equal(await savedValue(), true);
  await setPreference(checkbox, false);
  await closeSettings(); checkbox = await openLocalModels();
  assert.equal(await checkbox.isChecked(), false, "Off survives closing and reopening Settings");
  await app.close(); app = null;
  await start(); checkbox = await openLocalModels();
  assert.equal(await checkbox.isChecked(), false, "Off survives full Electron/server restart");
  assert.equal(await savedValue(), false);
  // A read of the preference that fails leaves the switch disabled, with the reason. Settings keeps the section mounted
  // behind the others, where main mounted the page anew on every return, and the failed read stood until Settings was
  // closed. It is made again when the section is shown again (app/LocalModelsPage.tsx).
  await closeSettings();
  const preferenceRead = url => url.pathname === "/api/local-models" && url.searchParams.get("preferences") === "1";
  const refuse = route => route.fulfill({ status: 500, json: { error: "Fixture: the startup preference cannot be read now." } });
  await page.route(preferenceRead, refuse);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.getByRole("button", { name: "Local models", exact: true }).click();
  await settings.getByRole("tab", { name: /^Installed/ }).click();
  const unread = settings.getByRole("alert").filter({ hasText: "Fixture: the startup preference cannot be read now." });
  await unread.waitFor();
  checkbox = settings.getByRole("checkbox", { name: "Load the last local model when Relay AI starts", exact: true });
  assert.equal(await checkbox.isDisabled(), true, "The switch waits for a preference that could not be read");
  const unreadShot = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http")).webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, "startup-preference-unread.png"), Buffer.from(unreadShot, "base64"));
  await page.unroute(preferenceRead, refuse);
  await settings.getByRole("button", { name: "Connections", exact: true }).click(); await settings.getByRole("button", { name: "Local models", exact: true }).click();
  await unread.waitFor({ state: "detached" });
  await page.waitForFunction(() => [...document.querySelectorAll('input[type="checkbox"]')].some(input => input.closest("label")?.textContent?.includes("Load the last local model when Relay AI starts") && !input.disabled));
  assert.equal(await checkbox.isChecked(), false, "The read made on return shows the saved preference");
  await checkbox.scrollIntoViewIfNeeded();
  const screenshot = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http")).webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, "startup-setting-off.png"), Buffer.from(screenshot, "base64"));
  const runtime = await page.evaluate(async () => (await (await fetch("/api/local-models?status=1")).json()).server);
  assert.equal(Boolean(runtime.running || runtime.restoring || runtime.loading), false, "No local model may start during this fixture");
  assert.deepEqual(saved, [{ action: "startup", autoRestore: true }, { action: "startup", autoRestore: false }]);
  assert.ok(providerCalls.length > 0, "Mock model metadata was used");
  assert.ok(providerCalls.every(call => call.method === "GET" && !/chat|completion|messages/.test(call.path)), "No inference was requested");
  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ created: new Date().toISOString(), build, buildId: readFileSync(join(root, build, "BUILD_ID"), "utf8").trim(),
    isolated: true, architecture: process.arch, launches: launches.length, saved, providerCalls, modelStarted: false, errors }, null, 2));
  console.log(`PASS local startup preference: default, toggle, Settings reopen, both values after full restart, a failed read made again on return to the section; ${output}`);
} finally { await app?.close().catch(() => {}); await provider.close(); temp.cleanup(); }
