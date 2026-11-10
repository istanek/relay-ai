import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import electronPath from "electron";
import { createServer } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { appWindow, buildDirectory, fakeProvider, launchFolder, tempWorkspace, reply } from "../tests/helpers.mjs";

// Exercise actual Remote control settings and MCP against an isolated desktop/profile/provider.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE || join(root, "node_modules/playwright/index.mjs")).href);
const provider = await fakeProvider((body, response) => { if (body.messages) reply(response, { content: "Remote UI fixture completed." }); else response.end(JSON.stringify({ data: [{ id: "fixture-model" }] })); }, { metadata: true });
const project = join(temp.path, "project"); mkdirSync(project);
const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
const bridgePort = probe.address().port; await new Promise(resolve => probe.close(resolve));
let app, client;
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
  app = await _electron.launch({ executablePath: electronPath, args: [...(process.platform === "darwin" ? ["--use-mock-keychain"] : []), launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app), errors = [];
  page.setDefaultTimeout(15000);
  page.on("pageerror", error => errors.push(error.message));
  await page.waitForFunction(() => document.querySelector(".sp-model-current strong")?.textContent === "fixture-model");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  const sections = settings.getByRole("navigation", { name: "Settings sections" });
  await sections.getByRole("button", { name: "Remote control", exact: true }).click();
  const tokenResponse = page.waitForResponse(r => r.url().endsWith("/api/remote-control") && r.request().method() === "POST");
  await settings.getByRole("button", { name: "Create access token", exact: true }).click();
  const tokenData = await (await tokenResponse).json(); assert.match(tokenData.token, /^[0-9a-f]{64}$/);
  await settings.getByRole("button", { name: "Hide token", exact: true }).click();
  await settings.getByRole("spinbutton", { name: "Local port", exact: true }).fill(String(bridgePort));
  await settings.getByRole("button", { name: "Add model profile", exact: true }).click();
  await settings.getByRole("textbox", { name: "Default model ID", exact: true }).fill("fixture-model");
  await settings.getByRole("button", { name: "Add project", exact: true }).click();
  await settings.getByRole("textbox", { name: "Project name", exact: true }).fill("Demo");
  await settings.getByRole("textbox", { name: "Existing project folder", exact: true }).fill(project);
  await settings.getByRole("combobox", { name: "Task owner", exact: true }).selectOption("spark");
  await settings.getByRole("checkbox", { name: "Enable remote control", exact: true }).check();
  await sections.getByRole("button", { name: "Agent", exact: true }).click();
  await sections.getByRole("button", { name: /^Remote control/ }).click();
  assert.equal(await settings.getByRole("textbox", { name: "Existing project folder", exact: true }).inputValue(), project);
  await settings.getByRole("textbox", { name: "Default model ID", exact: true }).press("Escape");
  assert.equal(await settings.isVisible(), true);
  await settings.getByRole("button", { name: "Close settings", exact: true }).click();
  await settings.getByRole("button", { name: "Keep editing", exact: true }).click();
  const saving = page.waitForResponse(r => r.url().endsWith("/api/remote-control") && r.request().method() === "POST");
  await settings.getByRole("button", { name: "Save remote settings", exact: true }).click();
  const saveResponse = await saving; assert.equal(saveResponse.status(), 200, await saveResponse.text());
  const saved = await saveResponse.json(); assert.equal(saved.runtime.listening, true);
  assert.equal(JSON.stringify(saved).includes(tokenData.token), false);
  await settings.getByText(`Listening on this computer, port ${bridgePort}`, { exact: true }).waitFor();

  client = new Client({ name: "desktop-remote-fixture", version: "1" });
  const bridgeUrl = `http://127.0.0.1:${bridgePort}/mcp`;
  await client.connect(new StreamableHTTPClientTransport(new URL(bridgeUrl), { requestInit: { headers: { Authorization: `Bearer ${tokenData.token}` } } }));
  const parse = r => JSON.parse(r.content[0].text);
  const catalog = parse(await client.callTool({ name: "relay_catalog", arguments: {} }));
  assert.equal(catalog.projects[0].name, "Demo"); assert.equal(catalog.profiles[0].localOnly, true);
  const task = parse(await client.callTool({ name: "relay_submit_task", arguments: { requestId: "ui-remote-task", projectId: catalog.projects[0].id, profileId: catalog.profiles[0].id, prompt: "Say remote UI fixture completed. Do not use tools." } }));
  assert.equal(task.model, "fixture-model");
  let result;
  for (let i = 0; i < 100; i++) {
    result = parse(await client.callTool({ name: "relay_task_result", arguments: { taskId: "ui-remote-task" } }));
    if (result.status !== "running") break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.equal(result.answer, "Remote UI fixture completed.");
  await client.close(); client = undefined;
  await settings.getByRole("button", { name: "Disable remote control", exact: true }).click();
  await settings.getByText("Remote listener is off", { exact: true }).waitFor();
  await page.reload();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await sections.getByRole("button", { name: "Remote control", exact: true }).click();
  await settings.getByRole("textbox", { name: "Project name", exact: true }).waitFor();
  assert.equal(await settings.getByRole("textbox", { name: "Project name", exact: true }).inputValue(), "Demo");
  assert.equal(await settings.getByRole("checkbox", { name: "Enable remote control", exact: true }).isChecked(), false);
  assert.equal(await settings.getByText("New token — shown only here", { exact: true }).count(), 0);
  assert.deepEqual(errors, []);
  const output = join(root, "tests/.tmp/ui-remote-control"); mkdirSync(output, { recursive: true });
  await page.screenshot({ path: join(output, "settings.png") });
  writeFileSync(join(output, "proof.json"), JSON.stringify({ passed: true, platform: process.platform, personalProfileUsed: false,
    provider: "isolated model fixture", liveGrokAccountUsed: false, realMacKeychainVerified: false, errors,
    checks: ["one-time credential", "local profile and project permissions", "draft survives section changes and Escape", "close warns about unsaved remote edits", "listener enabled through UI", "actual MCP task completes", "disable and persisted reload"] }, null, 2) + "\n");
  console.log("PASS: Remote control settings, private credential, saved project/profile, native MCP execution, draft preservation, disable and persisted reload.");
} finally {
  await client?.close().catch(() => {});
  await app?.close().catch(() => {});
  await provider.close();
  temp.cleanup();
}
