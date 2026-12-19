import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

// Isolated real-window connection flow: tailnet status is a browser fixture, model-list requests reach
// local HTTP providers, and settings persist only in this test profile. No real tailnet/CLI, inference,
// credentials, downloads or installations. The captures use only the app's webContents.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const output = join(root, "tests/.tmp/ui-tailscale"); mkdirSync(output, { recursive: true });
const key = "isolated-tailscale-fixture-key", errors = [], remoteRequests = [], discoveryRequests = [];
let app, server, page, env, base, log = "", failProbe = false, saves = 0;
let status = { state: "not_installed", message: "Tailscale is not installed on this device.", peers: [] };
const connected = { state: "connected", message: "Connected to your tailnet.",
  self: { name: "Local ARM fixture", addresses: ["100.64.0.10"] },
  peers: [
    { id: "spark-fixture", name: "DGX Spark fixture", dnsName: "spark-fixture.tail-test.ts.net", addresses: ["100.64.0.20"], online: true },
    { id: "offline-fixture", name: "Offline fixture", dnsName: "offline-fixture.tail-test.ts.net", addresses: ["100.64.0.30"], online: false },
  ] };
const provider = await fakeProvider((_body, response, _n, request) => {
  assert.equal(request.method, "GET", "the initial provider must never receive inference");
  response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
}, { metadata: true });
const remote = await fakeProvider((_body, response, _n, request) => {
  remoteRequests.push({ method: request.method, path: request.url, authenticated: request.headers.authorization === `Bearer ${key}` });
  assert.equal(request.method, "GET", "the remote connection must never receive inference");
  if (failProbe) {
    response.writeHead(401, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: `Fixture server echoed ${request.headers.authorization}` }));
  } else response.end(JSON.stringify({ data: request.url.startsWith("/secondary/")
    ? [{ id: "remote-added-model" }] : [{ id: "remote-fixture-model" }, { id: "remote-fixture-coder" }] }));
}, { metadata: true });
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
async function capture(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, name), Buffer.from(png, "base64"));
}
async function refresh(panel, next) {
  status = next;
  const response = page.waitForResponse(item => new URL(item.url()).pathname === "/api/tailscale");
  await panel.getByRole("button", { name: "Refresh devices", exact: true }).click(); await response;
  await panel.getByText(next.message, { exact: true }).waitFor();
}
async function probe(panel) {
  const response = page.waitForResponse(item => new URL(item.url()).pathname === "/api/agent-settings/test" && item.request().method() === "POST");
  await panel.getByRole("button", { name: "Test remote server", exact: true }).click();
  const result = await response, text = await result.text();
  assert.ok(!text.includes(key), "the server response must not echo the draft key");
  return JSON.parse(text);
}
try {
  const socket = createServer(); await new Promise(resolve => socket.listen(0, "127.0.0.1", resolve));
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
  base = `http://127.0.0.1:${port}`; env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port),
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
    SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path, LLAMA_MODEL_DIRS: join(temp.path, "no-models"),
    OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Fixture provider", LLM_MODEL: "test-model" });
  Object.assign(env, standaloneSession(base).env);
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next-preview"), "standalone/server.js")],
    { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", bytes => log += bytes); server.stderr.on("data", bytes => log += bytes);
  let ready = false;
  for (let i = 0; i < 150; i++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await sessionFetch(env, base)).ok) { ready = true; break; } } catch { /* Startup. */ }
    await wait(100);
  }
  assert.ok(ready, "isolated server starts"); delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")],
    cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  page = await app.firstWindow(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(30000);
  page.on("pageerror", error => errors.push(error.message)); await page.emulateMedia({ reducedMotion: "reduce" });
  page.on("request", request => { if (new URL(request.url()).pathname === "/api/agent-settings" && request.method() === "POST") saves++; });
  await page.route("**/api/tailscale", route => {
    assert.equal(route.request().method(), "GET", "device discovery is read-only");
    discoveryRequests.push(status.state); return route.fulfill({ json: status });
  });
  await page.route("**/api/model-recommendations*", route => route.fulfill({ status: 503, json: { error: "Catalog disabled in this isolated test." } }));
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".sp-model-current strong")?.textContent === "test-model");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  const panel = settings.getByRole("region", { name: "Tailscale connection", exact: true });
  const toggle = panel.getByRole("button", { name: /^Tailscale/ });
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.equal(discoveryRequests.length, 0, "opening Connections does not inspect the tailnet");
  assert.equal(remoteRequests.length, 0);

  await toggle.click(); await panel.getByText(status.message, { exact: true }).waitFor();
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  const url = panel.getByLabel("Tailscale server URL", { exact: true });
  const apiKey = panel.getByLabel("Tailscale API key", { exact: true });
  const kind = panel.getByRole("combobox", { name: "Remote model server", exact: true });
  assert.equal(await url.isEnabled(), true, "manual URL works without a local Tailscale CLI");
  await kind.selectOption({ label: "vLLM" });
  await url.fill(remote.url); await apiKey.fill(key);
  assert.equal(await apiKey.getAttribute("type"), "password");
  await panel.getByLabel("Tailscale connection name", { exact: true }).fill("Remote fixture");
  assert.equal(saves, 0); assert.equal(remoteRequests.length, 0, "typing URL/key never probes automatically");
  const models = await probe(panel);
  assert.deepEqual(models.models, ["remote-fixture-model", "remote-fixture-coder"]);
  assert.equal(remoteRequests.at(-1).authenticated, true, "the explicit probe uses the entered key");
  assert.ok(!(await panel.innerText()).includes(key));
  assert.equal(saves, 0, "testing a connection does not save it");

  await refresh(panel, { state: "needs_login", message: "Sign in to Tailscale on this device.", peers: [] });
  assert.equal(await url.inputValue(), remote.url, "refresh preserves a manually entered URL");
  await refresh(panel, connected);
  const device = panel.getByRole("combobox", { name: "Tailscale device", exact: true });
  await device.selectOption("spark-fixture");
  assert.equal(await url.inputValue(), "http://spark-fixture.tail-test.ts.net:8000/v1");
  assert.equal(await apiKey.inputValue(), "", "choosing a new destination clears the draft key");
  await kind.selectOption({ label: "Ollama" });
  assert.equal(await url.inputValue(), "http://spark-fixture.tail-test.ts.net:11434/v1");
  await kind.selectOption({ label: "llama.cpp" });
  assert.equal(await url.inputValue(), "http://spark-fixture.tail-test.ts.net:8080/v1");
  await kind.selectOption({ label: "LM Studio" });
  assert.equal(await url.inputValue(), "http://spark-fixture.tail-test.ts.net:1234/v1");
  await kind.selectOption({ label: "OpenAI-compatible" });
  assert.equal(new URL(await url.inputValue()).hostname, "spark-fixture.tail-test.ts.net");
  assert.equal(remoteRequests.length, 1, "discovery and service selection never probe model ports");
  assert.equal(saves, 0);
  assert.equal(await device.locator("option").filter({ hasText: /Offline fixture/ }).count(), 1, "offline peers remain identifiable");

  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await panel.scrollIntoViewIfNeeded(); await capture("tailscale-dark.png");
  await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
  await capture("tailscale-light.png");
  await toggle.click(); assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  assert.equal(await url.isVisible(), false, "the connection form collapses");
  await toggle.click(); await url.waitFor();

  await kind.selectOption({ label: "vLLM" }); await url.fill(remote.url); await apiKey.fill(key);
  await panel.getByLabel("Tailscale connection name", { exact: true }).fill("Remote fixture");
  failProbe = true;
  const failed = await probe(panel);
  assert.ok(failed.error, "a failing endpoint returns an error");
  assert.ok(!(await panel.innerText()).includes(key), "a provider error cannot leak the draft key");
  await panel.getByText(failed.error, { exact: true }).waitFor();
  assert.equal(saves, 0, "failed probes do not save");
  failProbe = false; await probe(panel);

  // The helper must share the settings draft. Switching sections used to unmount it and discard
  // these fields; the footer then saved a different object and silently lost the connection.
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  // 2026-11-12: a section that holds unsaved edits carries a mark in its name since commit 51c3265 of 2026-10-21
  // ("Settings asks before closing over unsaved edits"), and the pending Tailscale form counts for Connections
  // (unsavedSections in lib/client/settingsDraft.ts). The button is therefore no longer named just "Connections"
  // here. The marked name is asserted: it is how the other sections show that this form's fields are still held.
  await settings.getByRole("navigation", { name: "Settings sections", exact: true })
    .getByRole("button", { name: "Connections (unsaved changes)", exact: true }).click();
  await toggle.waitFor();
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  assert.equal(await url.inputValue(), remote.url, "pending URL survives navigation between settings sections");
  assert.equal(await apiKey.inputValue(), key, "pending key survives navigation in this settings session");
  assert.equal(await kind.inputValue(), "vllm");
  assert.equal(await panel.getByLabel("Tailscale connection name", { exact: true }).inputValue(), "Remote fixture");

  await url.fill("file:///invalid-server");
  await settings.getByRole("button", { name: "Save settings", exact: true }).click();
  await settings.getByRole("alert").filter({ hasText: /HTTP\(S\)|server URL/i }).waitFor();
  assert.equal(saves, 0, "an invalid pending URL is rejected before any settings write");
  assert.equal(await settings.isVisible(), true, "invalid Save keeps the form open for correction");
  await url.fill(remote.url); await apiKey.fill(key);
  const beforeSave = await (await sessionFetch(env, base + "/api/agent-settings")).json();
  assert.equal(beforeSave.connections.endpoints.length, 1, "unsaved connection is not persisted");
  assert.equal(await page.locator(".sp-model-current strong").innerText(), "test-model", "editing a connection does not change the selected model");
  const saved = page.waitForResponse(response => new URL(response.url()).pathname === "/api/agent-settings" && response.request().method() === "POST");
  // Direct footer Save is intentional: no intermediate Add connection click is required.
  await settings.getByRole("button", { name: "Save settings", exact: true }).click();
  const savedResponse = await saved;
  assert.equal(savedResponse.status(), 200);
  const savedText = await savedResponse.text(); assert.ok(!savedText.includes(key), "settings responses never expose saved keys");
  const config = JSON.parse(savedText), connection = config.connections.endpoints.find(item => item.label === "Remote fixture");
  assert.ok(connection); assert.equal(connection.baseUrl, remote.url); assert.equal(connection.type, "openai");
  assert.equal(connection.keyConfigured, true); assert.equal(saves, 1);
  assert.ok(readFileSync(env.SPARK_CHAT_CONFIG_FILE, "utf8").includes(remote.url), "only the isolated profile is written");
  // 2026-12-19: since the redesign of 3.3.0 Save settings keeps Settings open on what was saved, and the footer offers
  // Done in its place, which closes it (app/AgentSettings.tsx: save() closes only from the leave bar, closeAfterSave).
  // Until 3.2.0 a successful save closed Settings by itself. Done is there only once nothing is unsaved, the helper's
  // form included (dirty counts hasRemoteConnectionForm), so pressing it also shows that the saved form is no longer an edit.
  await settings.getByRole("button", { name: "Done", exact: true }).click();
  await settings.waitFor({ state: "detached" });
  assert.equal(await page.locator(".sp-model-current strong").innerText(), "test-model", "saving does not replace the selected model");
  // No page reload or out-of-band model-list fetch: the Save event must refresh the real picker.
  await page.getByRole("button", { name: "Model", exact: true }).click();
  await page.getByLabel("Search models", { exact: true }).fill("remote-fixture-model");
  await page.getByRole("option", { name: "remote-fixture-model", exact: true }).waitFor();
  assert.equal(await page.getByRole("option", { name: "remote-fixture-model", exact: true }).isEnabled(), true);
  await page.keyboard.press("Escape");
  const catalog = await (await sessionFetch(env, base + "/api/models")).json();
  assert.deepEqual(catalog.endpoints.find(item => item.id === connection.id)?.models, ["remote-fixture-model", "remote-fixture-coder"]);

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const persisted = settings.getByRole("region", { name: "Remote fixture", exact: true });
  await persisted.waitFor();
  assert.equal(await persisted.count(), 1, "reopening settings shows the saved ordinary connection once");
  await toggle.click(); await url.waitFor();
  assert.equal(await url.inputValue(), "", "a saved pending connection does not remain as another unsaved copy");
  assert.equal(await apiKey.inputValue(), "", "the saved key is never restored to the helper");

  // Keep the explicit Add path working for users composing several connections before saving.
  const secondaryUrl = remote.url.replace(/\/v1$/, "/secondary/v1");
  await kind.selectOption({ label: "vLLM" }); await url.fill(secondaryUrl); await apiKey.fill(key);
  await panel.getByLabel("Tailscale connection name", { exact: true }).fill("Remote added fixture");
  await panel.getByRole("button", { name: "Add connection", exact: true }).click();
  await settings.getByRole("region", { name: "Remote added fixture", exact: true }).waitFor();
  assert.equal(saves, 1, "Add connection changes only the settings draft");
  const beforeAddedSave = await (await sessionFetch(env, base + "/api/agent-settings")).json();
  assert.equal(beforeAddedSave.connections.endpoints.length, 2, "explicit Add is not persisted before Save");
  const addedSave = page.waitForResponse(response => new URL(response.url()).pathname === "/api/agent-settings" && response.request().method() === "POST");
  await settings.getByRole("button", { name: "Save settings", exact: true }).click();
  const addedResponse = await addedSave;
  assert.equal(addedResponse.status(), 200);
  const addedText = await addedResponse.text(); assert.ok(!addedText.includes(key));
  const addedConfig = JSON.parse(addedText);
  assert.equal(addedConfig.connections.endpoints.length, 3, "Add followed by Save creates no duplicate helper connection");
  assert.equal(addedConfig.connections.endpoints.find(item => item.label === "Remote added fixture")?.baseUrl, secondaryUrl);
  assert.equal(saves, 2);
  // As after the direct Save above: Settings stays open on what was saved, and Done closes it.
  await settings.getByRole("button", { name: "Done", exact: true }).click();
  await settings.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Model", exact: true }).click();
  await page.getByLabel("Search models", { exact: true }).fill("remote-added-model");
  await page.getByRole("option", { name: "remote-added-model", exact: true }).waitFor();
  assert.deepEqual(errors, []);
  assert.ok(remoteRequests.every(request => request.method === "GET"), "all remote requests only inspect metadata");
  assert.ok(remoteRequests.every(request => request.authenticated), "post-save catalog requests retain each connection's saved API key");
  writeFileSync(join(output, "proof.json"), JSON.stringify({ architecture: await app.evaluate(() => process.arch),
    discoveryStates: discoveryRequests, remoteMetadataRequests: remoteRequests, settingsSaves: saves,
    persistedModels: catalog.endpoints.find(item => item.id === connection.id)?.models,
    directSave: true, addThenSave: true, pendingDraftSurvivesTabChange: true, invalidPendingDraftRejected: true,
    modelPickerUpdatedWithoutReload: true, reopenedSettingsContainsSavedConnection: true,
    captures: ["tailscale-dark.png", "tailscale-light.png"], personalProfileTouched: false, realTailnetInspected: false, inferenceRequests: 0 }, null, 2));
  console.log("PASS: Tailscale collapsed/open form, missing/login states and manual URL, device/service defaults, no automatic probes or saves, authenticated metadata probes, redacted failure, pending draft retained across tabs, invalid Save rejected, direct Save and Add/Save, immediate model picker without reload, saved connection visible on reopening, unchanged selected model, light/dark app-only captures. Isolated profile, no real tailnet or inference.");
} catch (error) {
  console.error(log.slice(-2000));
  if (page) { await capture("failure.png").catch(() => {}); console.error((await page.locator("body").innerText().catch(() => "")).slice(-3500)); }
  throw error;
} finally {
  if (app) await app.close();
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  await provider.close(); await remote.close(); temp.cleanup();
}
