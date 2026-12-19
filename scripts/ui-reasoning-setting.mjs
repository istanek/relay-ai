import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { LAGUNA_TEMPLATE } from "../tests/fixtures/chat-templates.mjs";

/**
 * The per-connection Reasoning select: present under the context cap, saved to
 * the profile's config and shown again after a reload and in Diagnostics, and
 * disabled for an Anthropic connection. On the Local connection, while the app's
 * llama-server serves a thinking model and caps thinking per request (b10360),
 * it offers Auto, Off, Low, Medium and High with the budgets in its note, and
 * Low is saved like any level. Uses its own temporary profile and a fake
 * llama-server that runs no inference.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node scripts/ui-reasoning-setting.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
let app;
const errors = [], output = join(root, "tests/.tmp/ui-reasoning-setting"), configFile = join(temp.path, "config.env");
// The app's llama-server (LLAMA_PORT points here): Laguna's template, a build that caps thinking per request.
const llama = await fakeProvider(async (_body, response, _count, request) => {
  if (request.url === "/props") return response.end(JSON.stringify({ chat_template: LAGUNA_TEMPLATE, build_info: "b10360-48d22e295", default_generation_settings: { n_ctx: 32768 }, total_slots: 4, model_alias: "laguna-fixture" }));
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "laguna-fixture" }] }));
  response.writeHead(404); response.end("No inference in this check.");
}, { metadata: true });
try {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-preview"), SPARK_CHAT_PROFILE: join(temp.path, "profile"),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: configFile, SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: new URL(llama.url).port, OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test,local", LLM_TEST_URL: "http://127.0.0.1:9/v1", LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "ollama", LLM_TEST_KEY: "fixture-key-1234567890", LLM_MODEL: "fixture-model",
    LLM_LOCAL_URL: llama.url, LLM_LOCAL_TYPE: "openai", LLM_LOCAL_LABEL: "Local llama" });
  delete env.ELECTRON_RUN_AS_NODE;
  const launcher = join(temp.path, "launch.cjs");
  writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  mkdirSync(output, { recursive: true });
  const capture = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
    await page.waitForTimeout(350);
    const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(data, "base64"));
  };
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  const openConnection = async label => {
    const card = settings.getByRole("region", { name: label, exact: true });
    if (await card.getByRole("button", { name: new RegExp(label) }).getAttribute("aria-expanded") !== "true") await card.getByRole("button", { name: new RegExp(label) }).click();
    const advanced = card.locator("details.sp-advanced");
    if (!(await advanced.evaluate(element => element.open))) await advanced.locator("summary").click();
    return card;
  };
  // Before the redesign a save that brought a new key notice kept Settings open, so the wait for the closed editor failed
  // on it (`if (!notice || notice === keyNotice) { onClose(); return; }`). Done now closes Settings whatever the save
  // answered, so the same condition is asserted on the answer: no key notice, or the one Settings opened with.
  const keyNotice = async () => (await page.evaluate(async () => (await fetch("/api/agent-settings")).json())).keyNotice;
  const noNewKeyNotice = async (response, opened) => {
    const notice = (await response.json()).keyNotice;
    assert.ok(!notice || notice === opened, `the save brought a key notice: ${notice}`);
  };

  // Present directly under the cap, Auto by default.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  let opened = await keyNotice();
  let card = await openConnection("Fixture");
  const reasoning = card.getByRole("combobox", { name: "Reasoning", exact: true });
  assert.equal(await reasoning.inputValue(), "auto");
  assert.deepEqual(await reasoning.locator("option").allTextContents(), ["Auto (recommended)", "Off (fastest)", "Low", "Medium", "High", "Max (slowest)"]);
  const fields = await card.locator(".sp-agent-field > span").allTextContents();
  assert.equal(fields[fields.indexOf("Server context cap (optional)") + 1], "Reasoning", "the select sits under the context cap");
  await reasoning.selectOption("high");
  await reasoning.scrollIntoViewIfNeeded();
  await capture("reasoning-select.png");
  const saved = page.waitForResponse(response => response.url().endsWith("/api/agent-settings") && response.request().method() === "POST");
  await settings.getByRole("button", { name: "Save settings", exact: true }).click();
  assert.equal((await saved).status(), 200);
  await noNewKeyNotice(await saved, opened);
  // Since the redesign Save settings keeps the editor open; Done, offered once nothing is unsaved, closes it.
  await settings.getByRole("button", { name: "Done", exact: true }).click();
  await settings.waitFor({ state: "hidden" });
  assert.match(readFileSync(configFile, "utf8"), /^LLM_TEST_REASONING=high$/m);

  // Saved: the reloaded editor and Diagnostics show it.
  await page.reload();
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  opened = await keyNotice();
  card = await openConnection("Fixture");
  assert.equal(await card.getByRole("combobox", { name: "Reasoning", exact: true }).inputValue(), "high");
  const api = await page.evaluate(async () => (await fetch("/api/agent-settings")).json());
  assert.equal(api.connections.endpoints[0].reasoning, "high");
  await settings.getByRole("button", { name: "Diagnostics", exact: true }).click();
  const diagnostics = page.getByRole("region", { name: "Diagnostics", exact: true });
  await diagnostics.getByRole("heading", { name: "Connections", exact: true }).waitFor();
  assert.match(await diagnostics.locator("table").first().innerText(), /Reasoning[\s\S]*high/);

  // The Local connection: thinking budgets while its llama-server serves a thinking model that can use them.
  await settings.getByRole("button", { name: "Connections", exact: true }).click();
  card = await openConnection("Local llama");
  const local = card.getByRole("combobox", { name: "Reasoning", exact: true });
  assert.equal(await local.inputValue(), "auto");
  assert.deepEqual(await local.locator("option").allTextContents(), ["Auto (recommended)", "Off (fastest)", "Low", "Medium", "High"]);
  await card.getByText("Low and Medium stop the local model's thinking after 1,024 and 2,048 tokens", { exact: false }).waitFor();
  await local.selectOption("low");
  await local.scrollIntoViewIfNeeded();
  await capture("reasoning-local-budget.png");
  const savedLocal = page.waitForResponse(response => response.url().endsWith("/api/agent-settings") && response.request().method() === "POST");
  await settings.getByRole("button", { name: "Save settings", exact: true }).click();
  assert.equal((await savedLocal).status(), 200);
  await noNewKeyNotice(await savedLocal, opened);
  // As above: the saved editor stays open until Done.
  await settings.getByRole("button", { name: "Done", exact: true }).click();
  await settings.waitFor({ state: "hidden" });
  assert.match(readFileSync(configFile, "utf8"), /^LLM_LOCAL_REASONING=low$/m);
  assert.match(readFileSync(configFile, "utf8"), /^LLM_TEST_REASONING=high$/m, "the other connection keeps its own level");
  await page.getByRole("button", { name: "Settings", exact: true }).click();

  // Anthropic: disabled, with the reason.
  await settings.getByRole("button", { name: "Connections", exact: true }).click();
  await settings.getByRole("combobox", { name: "Add connection", exact: true }).selectOption("anthropic");
  card = await openConnection("Anthropic Claude API");
  const claude = card.getByRole("combobox", { name: "Reasoning", exact: true });
  assert.equal(await claude.isDisabled(), true); assert.equal(await claude.inputValue(), "off");
  await card.getByText("Extended thinking for Claude is not supported in this app yet.", { exact: true }).scrollIntoViewIfNeeded();
  await capture("reasoning-anthropic.png");
  assert.equal(await (await openConnection("Fixture")).getByRole("combobox", { name: "Reasoning", exact: true }).isDisabled(), false);
  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ defaultAuto: true, savedHigh: true, reloaded: true, diagnostics: true,
    localBudgets: ["Auto (recommended)", "Off (fastest)", "Low", "Medium", "High"], localLowSaved: true, anthropicDisabled: true, errors }, null, 2));
  console.log("Reasoning setting UI passed: Auto by default, High saved and reloaded, shown in Diagnostics, the Local connection's thinking budgets with Low saved, disabled for Anthropic.");
} finally {
  await app?.close().catch(() => {});
  await llama.close();
  temp.cleanup();
}
