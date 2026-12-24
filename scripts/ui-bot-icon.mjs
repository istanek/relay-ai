import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import { appWindow, buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";
import { configureBot } from "./bot-menu-driver.mjs";

// Real Settings UI and Images API, with a local provider and fresh disposable profile. No paid generation.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
for (const file of [".env", ".env.local", ".env.production", ".env.production.local"]) {
  assert.equal(existsSync(join(root, file)), false, `Run from an isolated source-only checkout without ${file}.`);
}
assert.ok(process.env.SPARK_PLAYWRIGHT_MODULE, "Set SPARK_PLAYWRIGHT_MODULE to playwright/index.mjs.");
assert.ok(process.env.SPARK_BUILD_DIR, "Select the freshly built bundle with SPARK_BUILD_DIR.");
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const temp = tempWorkspace(), output = join(root, "tests/.tmp/ui-bot-icon");
const png = async color => sharp({ create: { width: 96, height: 96, channels: 4, background: color } }).png().toBuffer();
const originalAvatar = `data:image/png;base64,${(await png("#663399")).toString("base64")}`;
const generatedPng = await png("#34aa88"), secret = "PROVIDER_PRIVATE_SENTINEL_not_for_the_UI";
const requests = [], providerErrors = [], errors = [], scenarios = [], proof = [];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let app, server, page, url, bot, savedAvatar = originalAvatar;
async function eventually(condition, message, timeout = 12000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await condition()) return; await pause(30); }
  assert.fail(message);
}
function scenario(kind) {
  const item = { kind, started: false, closed: false, release: null };
  scenarios.push(item); return item;
}
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  try {
    assert.equal(request.url, "/v1/images/generations", "Only the mock Images API may receive a generation.");
    assert.equal(body.model, "fixture-image-model"); assert.equal(body.n, 1);
    const item = scenarios.shift(); assert.ok(item, "No automatic retries or unsolicited generations.");
    requests.push({ kind: item.kind, at: Date.now() }); item.started = true;
    response.once("close", () => { item.closed = true; });
    if ([401, 504, 202].includes(item.kind)) {
      response.writeHead(item.kind, { "content-type": "application/json" });
      response.end(JSON.stringify(item.kind === 202 ? { id: "pending-job", status: "queued", private: secret } : { error: secret }));
    } else {
      item.release = () => { if (!response.destroyed) response.end(JSON.stringify({ data: [{ b64_json: generatedPng.toString("base64") }] })); };
    }
  } catch (error) { providerErrors.push(error.message); response.writeHead(500); response.end("Unexpected fixture request."); }
}, { metadata: true });

const env = { ...process.env, NODE_ENV: "production", HOSTNAME: "127.0.0.1", SPARK_DEFAULT_TEAM: "presets",
  SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
  SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, LLAMA_MODEL_DIRS: join(temp.path, "external"),
  SPARK_MCP_HIDDEN: "*", SPARK_MCP_SERVERS: "", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url,
  LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Local image fixture", LLM_TEST_MODEL: "", LLM_MODEL: "test-model",
  OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", REDUCER_ENDPOINT: "", REDUCER_MODEL: "", X_SEARCH_ENDPOINT: "",
  IMAGE_GENERATOR_ENDPOINT: "test", IMAGE_GENERATOR_MODEL: "fixture-image-model", IMAGE_GENERATOR_PATH: "/images/generations", IMAGE_GENERATOR_SIZE: "1024x1024" };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];
async function api(path, method = "GET", body) {
  const response = await sessionFetch(env, url + path, { method, ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  assert.ok(response.ok, `${path}: ${response.status}`); return response.json();
}
async function start() {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  url = `http://127.0.0.1:${port}`; Object.assign(env, standaloneSession(url).env);
  let log = "";
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next"), "standalone/server.js")], {
    cwd: root, env: { ...env, PORT: String(port) }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", chunk => log += chunk); server.stderr.on("data", chunk => log += chunk);
  await eventually(async () => {
    if (server.exitCode !== null) throw new Error(log);
    try { return (await sessionFetch(env, url)).ok; } catch { return false; }
  }, "The isolated server starts.");
  bot = (await api("/api/bots")).bots.find(item => item.id === "spark"); assert.ok(bot);
  await api("/api/bots", "POST", { ...bot, avatarImage: originalAvatar });
  await api("/api/ui-preferences", "PATCH", { theme: "dark" });
  const electronEnv = { ...env, SPARK_UI_URL: url, SPARK_UI_PROFILE: join(temp.path, "profile") };
  delete electronEnv.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(electronEnv.SPARK_UI_PROFILE), env: electronEnv });
  page = await appWindow(app); page.on("pageerror", error => errors.push(error.message));
  // 2026-11-12: this waited for Spark's avatar in the "Bots" bar and clicked the bar's "Configure Spark". Release 2.0.0
  // (c88b31e of 2026-10-14) replaced that always-present bar with the header's bot menu (app/BotMenu.tsx): the header
  // button "Choose bot: <name>" shows the active bot's avatar, and the "Bots" list with each bot's "Configure <name>"
  // is mounted only while the menu is open. The avatar is awaited in the header, and settings are opened from the
  // bot's row of the Agents page, as a user does now (scripts/bot-menu-driver.mjs).
  await page.waitForFunction(avatar => document.querySelector('button[aria-label="Choose bot: Spark"] img')?.getAttribute("src") === avatar, originalAvatar);
  await openIconEditor();
}
const dialog = () => page.getByRole("dialog", { name: "Bot settings", exact: true });
const editor = () => dialog().getByRole("group", { name: "Generated icon", exact: true });
// 2026-11-12: the icon generator was part of Bot settings as soon as they opened. Since release 2.0.0 (c88b31e of
// 2026-10-14) Bot settings open on their Profile tab with the generator closed, and "Change avatar" opens it
// (app/BotSettings.tsx; docs/releases/RELEASE-2.0.0.md: "Change avatar explicitly opens generation, and opening
// settings never replaces an existing avatar"). It is closed again each time the settings are reopened.
async function openIconEditor() {
  await configureBot(page, "Spark");
  await dialog().getByRole("button", { name: "Change avatar", exact: true }).click();
  await editor().waitFor();
}
async function savedIcon() { return (await api("/api/bots")).bots.find(item => item.id === bot.id).avatarImage; }
async function retained() {
  assert.equal(await savedIcon(), savedAvatar, "The saved avatar stays unchanged.");
  // Profile holds the editable avatar. Previewing a generated alternative must leave it alone.
  assert.equal(await dialog().locator(".sp-avatar-overview .sp-bot-avatar img").getAttribute("src"), savedAvatar, "The draft retains the existing avatar.");
}
async function generate(kind) {
  const item = scenario(kind);
  await editor().getByLabel("Icon description", { exact: true }).fill(`A friendly test owl, scenario ${kind}`);
  await editor().getByRole("button", { name: "Generate icon", exact: true }).click();
  await eventually(() => item.started, "The explicit generation reaches the local provider."); return item;
}
async function shot(name) {
  await editor().scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const encoded = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  mkdirSync(output, { recursive: true }); writeFileSync(join(output, name), Buffer.from(encoded, "base64"));
}
try {
  await start();
  const success = await generate("success");
  await editor().getByRole("status").waitFor();
  assert.match(await editor().getByRole("status").innerText(), /few minutes.*cancel/i);
  await eventually(async () => (await editor().locator("[data-icon-elapsed]").innerText()) !== "0s", "An active request shows elapsed time.");
  assert.equal(await editor().locator("[data-icon-elapsed]").getAttribute("aria-hidden"), "true", "Seconds do not announce in the live region.");
  assert.equal(await editor().getByRole("button", { name: "Generating icon…", exact: true }).isDisabled(), true);
  await retained(); await shot("icon-generating.png"); success.release();
  await editor().getByRole("button", { name: "Use this icon", exact: true }).waitFor();
  await retained();
  const proposed = await editor().locator(".sp-icon-proposal img").getAttribute("src"); assert.notEqual(proposed, savedAvatar);
  await editor().getByRole("button", { name: "Use this icon", exact: true }).click();
  assert.equal(await savedIcon(), savedAvatar, "Selecting a preview does not save the bot prematurely.");
  await dialog().getByRole("button", { name: "Save bot", exact: true }).click();
  await dialog().waitFor({ state: "hidden" }); savedAvatar = proposed;
  assert.equal(await savedIcon(), savedAvatar);
  await openIconEditor(); await retained(); // 2026-11-12: through "Change avatar", as in start().
  proof.push({ scenario: "success", oneRequest: requests.length === 1, explicitPreviewAndSave: true, elapsedVisible: true });
  console.log("PASS successful icon preview, elapsed status and explicit save");

  for (const status of [401, 504, 202]) {
    const before = requests.length; await generate(status);
    const alert = editor().getByRole("alert"); await alert.waitFor();
    const message = await alert.innerText();
    assert.ok(message.includes(String(status)), `The error identifies HTTP ${status}: ${message}`);
    assert.doesNotMatch(message, new RegExp(secret)); assert.match(message, /unchanged/i);
    await retained(); assert.equal(await editor().locator(".sp-icon-proposal").count(), 0);
    assert.equal(await editor().getByRole("button", { name: "Generate icon", exact: true }).isEnabled(), true);
    await pause(300); assert.equal(requests.length, before + 1, "Provider failures are not automatically retried.");
    await shot(`icon-http-${status}.png`); proof.push({ scenario: `HTTP ${status}`, message, retainedAvatar: true, requests: 1 });
    console.log(`PASS HTTP ${status}: readable error, retained avatar, no retry`);
  }

  const beforeCancel = requests.length, cancelled = await generate("cancel");
  await editor().getByRole("button", { name: "Cancel generation", exact: true }).click();
  await editor().getByRole("button", { name: "Generate icon", exact: true }).waitFor();
  await eventually(() => cancelled.closed, "Cancel aborts the in-flight Images API request.");
  await retained(); assert.equal(await editor().getByRole("status").count(), 0); assert.equal(await editor().getByRole("alert").count(), 0);
  assert.equal(requests.length, beforeCancel + 1); assert.equal(await editor().locator(".sp-icon-proposal").count(), 0);
  const recovery = await generate("after-cancel"); recovery.release();
  await editor().getByRole("button", { name: "Use this icon", exact: true }).waitFor();
  await editor().getByRole("button", { name: "Discard icon", exact: true }).click(); await retained();
  proof.push({ scenario: "cancel", providerRequestAborted: true, noRetry: true, nextExplicitGenerationWorks: true, retainedAvatar: true });
  console.log("PASS cancel aborts generation and next explicit request works");
  assert.deepEqual(providerErrors, []); assert.deepEqual(errors, []); assert.equal(scenarios.length, 0);
  mkdirSync(output, { recursive: true }); writeFileSync(join(output, "proof.json"), JSON.stringify({ proof, requests, rendererErrors: errors }, null, 2));
  console.log("Bot icon UI check passed.");
} catch (error) {
  if (app && page) { try { await shot("failure.png"); } catch { /* Preserve original failure. */ } }
  throw error;
} finally {
  if (app) await app.close();
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  await provider.close(); temp.cleanup();
}
