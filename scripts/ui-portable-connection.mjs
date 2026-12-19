import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appWindow, fakeProvider, reply } from "../tests/helpers.mjs";
import { decryptPortableConnection } from "../lib/integrations/portableConnection.ts";

// Real main-app export, real packaged portable import/unlock and real HTTP requests to a local fake provider.
// Only the download destination is selected by the harness; the export API, encryption and file are genuine.
// This never loads a personal profile or uses a live key, and captures only the application's webContents.
// Usage: node scripts/ui-portable-connection.mjs --source .release/portable-fixer-build
//   --build-dir .next-portable --portable-bundle .release/Fixer-Portable-ARM64-Connections
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
function option(name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  assert.ok(args[index + 1] && !args[index + 1].startsWith("--"), `${name} needs a value.`);
  return args[index + 1];
}
const source = resolve(option("--source", ".release/portable-fixer-build"));
const buildDir = option("--build-dir", ".next-portable");
const bundle = resolve(option("--portable-bundle", ".release/Fixer-Portable-ARM64-Connections"));
const electron = resolve(option("--electron", existsSync(join(source, "node_modules/electron/dist/electron.exe"))
  ? join(source, "node_modules/electron/dist/electron.exe") : join(root, "node_modules/electron/dist/electron.exe")));
const output = resolve(option("--output", join(root, "tests/.tmp/portable-connection-ui")));
for (const file of [".env", ".env.local", ".env.production", ".env.production.local"]) {
  assert.equal(existsSync(join(source, file)), false, "Use an isolated source-only staging directory.");
}
assert.ok(existsSync(join(source, buildDir, "standalone/server.js")), "Build and bundle the staged source first.");
assert.ok(existsSync(join(bundle, "portable-manifest.json")), "Build the fresh portable package first.");
assert.ok(existsSync(electron), "Supply a local Electron executable with --electron.");
assert.ok(process.env.SPARK_PLAYWRIGHT_MODULE, "Set SPARK_PLAYWRIGHT_MODULE to playwright/index.mjs.");
const manifest = JSON.parse(readFileSync(join(bundle, "portable-manifest.json"), "utf8"));
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const isolated = mkdtempSync(join(tmpdir(), "spark-portable-connection-proof-"));
const mainProfile = join(isolated, "Main profile");
const portableCopy = join(isolated, "Portable USB folder");
const exportedFile = join(isolated, "spark-portable-connection.json");
const downloadFile = join(isolated, "browser-download.json");
for (const folder of [output, mainProfile, join(isolated, "workspace")]) mkdirSync(folder, { recursive: true });
// A previously exercised export may already have a profile. Test only its app
// payload, with fresh settings and history independent of that earlier fixture.
cpSync(bundle, portableCopy, { recursive: true, filter: path => path !== join(bundle, "profile") && path !== join(bundle, "workspace") });
const fixtureKey = "portable-export-existing-nvidia-fixture-key-only";
const secondaryKey = "portable-export-secondary-fixture-key-only";
const fixturePassword = "portable export fixture password only";
const model = "portable-connection-fixture";
const glmModel = "glm-5.3-flash:cloud";
const errors = [], observed = [];
let app, page, phase = "imported", probeMode = "ok", releaseProbe;
const probes = [];
const proof = { fixtureOnly: true, architecture: manifest.architecture, sourceBuild: readFileSync(join(source, buildDir, "BUILD_ID"), "utf8").trim(),
  copiedOutsideCheckout: true, surfaceCaptureOnly: true };
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.url.startsWith("/ollama/")) return response.end(JSON.stringify(request.method === "GET"
    ? { data: [{ id: "ollama-default-fixture" }, { id: glmModel }, { id: "glm-4.7:cloud" }] }
    : { model_info: {}, capabilities: ["completion", "tools"] }));
  if (request.method === "GET") return response.end(JSON.stringify({ data: request.url.startsWith("/secondary/")
    ? [{ id: "secondary-model-fixture" }, { id: "secondary-extra-fixture" }] : [{ id: "main-default-fixture" }, { id: model }] }));
  try {
    assert.equal(request.headers.authorization === `Bearer ${fixtureKey}`, true, "The same exported fixture credential must reach inference.");
    if (!body.stream && body.messages?.length === 1 && body.messages[0].content === "Reply with OK.") {
      assert.equal(body.model, model);
      assert.equal(body.tools, undefined, "A connection probe must not expose agent tools.");
      probes.push({ mode: probeMode, model: body.model, savedKeyUsed: true });
      if (probeMode === "invalid_key") { response.writeHead(401); return response.end(JSON.stringify({ error: fixtureKey })); }
      if (probeMode === "model_missing") { response.writeHead(404); return response.end(JSON.stringify({ error: { code: "model_not_found", message: `model missing ${fixtureKey}` } })); }
      if (probeMode === "unavailable") { response.writeHead(503); return response.end(fixtureKey); }
      if (probeMode === "timeout") { await new Promise(resolve => response.once("close", resolve)); return; }
      if (probeMode === "delayed") await new Promise(resolve => { releaseProbe = resolve; });
    }
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Portable connection check" }, finish_reason: "stop" }] }));
    assert.equal(body.model, model);
    assert.ok(body.tools?.some(tool => tool.function.name === "computer_info"));
    assert.ok(!body.tools?.some(tool => ["run_command", "ensure_runtime", "write_file"].includes(tool.function.name)));
    const user = body.messages.map(message => message.role).lastIndexOf("user");
    const tool = body.messages.slice(user + 1).findLast(message => message.role === "tool");
    if (!tool) { observed.push(`${phase}:request`); return reply(response, { calls: [{ name: "computer_info", args: {} }] }); }
    const info = JSON.parse(tool.content);
    assert.equal(info.commands, "disabled"); assert.equal(info.system.processArchitecture, manifest.architecture);
    observed.push(`${phase}:verified`);
    return reply(response, { content: `Connection ${phase} verified using the existing saved NVIDIA key. Diagnostics only; no repairs.` });
  } catch (error) { errors.push(String(error)); throw error; }
}, { metadata: true });

function cleanEnvironment() {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_|OLLAMA_|MCP_|GOOGLE_|NEXT_|__NEXT_|HF_|HUGGING)/i.test(name)) delete env[name];
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS; delete env.NODE_PATH;
  return env;
}
async function until(check, label, timeout = 30000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await check()) return;
    if (Date.now() >= deadline) throw new Error(`Timed out: ${label}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}
async function api(path, options) {
  return page.evaluate(async ({ path, options }) => {
    const response = await fetch(path, options); return { status: response.status, body: await response.json() };
  }, { path, options });
}
async function capture(name) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith("http"));
    return (await window.webContents.capturePage()).toPNG().toString("base64");
  });
  writeFileSync(join(output, `${name}.png`), Buffer.from(png, "base64"));
}
function scanPrivateValues(folder) {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const file = join(folder, entry.name);
    if (entry.isDirectory()) scanPrivateValues(file);
    else {
      const bytes = readFileSync(file);
      assert.equal(bytes.includes(Buffer.from(fixtureKey)), false, `Plain key persisted in ${entry.name}`);
      assert.equal(bytes.includes(Buffer.from(secondaryKey)), false, `Secondary key persisted in ${entry.name}`);
      assert.equal(bytes.includes(Buffer.from(fixturePassword)), false, `Password persisted in ${entry.name}`);
    }
  }
}
async function close() { await app?.close(); app = undefined; page = undefined; }
async function closePortableWindow() {
  const closed = app.waitForEvent("close", { timeout: 30000 });
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(item => {
      const url = item.webContents.getURL();
      return url.startsWith("http") && new URL(url).pathname === "/portable";
    });
    if (!window) throw new Error("Portable window was not found.");
    window.close();
  });
  await closed;
  app = undefined; page = undefined;
}
const dialog = () => page.getByRole("dialog", { name: "Connection & access", exact: true });
// Since the redesign Connection & access shows one step at a time (app/portable/PortableSettings.tsx): the list of
// choices, the saved connection, the import or the manual form. It opens on the saved connection while that is locked,
// on the manual form once a connection works and on the list otherwise. A choice is a button named by its title and
// its line of explanation; the saved connection is offered as Unlock while locked and as Manage saved key otherwise.
const choices = {
  unlock: /^Unlock connection\s*Use the password from your export\.$/,
  saved: /^Manage saved key\s*Lock or remove the saved connection\.$/,
  import: /^Import connection from Relay AI\s*Use an encrypted file and its password\.$/,
  manual: /^Connect manually\s*Set the server, model and optional API key\.$/,
};
// `back` is the footer's way to the list: "Other options" from the saved connection or once a connection works, "Back"
// until then, and null when the list already shows.
async function openStep(back, choice) {
  if (back) await dialog().getByRole("button", { name: back, exact: true }).click();
  await dialog().getByRole("button", { name: choice }).click();
}
async function launchPortable() {
  app = await _electron.launch({ executablePath: join(portableCopy, "runtime", "Fixer.exe"),
    cwd: isolated, env: cleanEnvironment(), timeout: 60000 });
  page = await appWindow(app); page.on("pageerror", error => errors.push(String(error)));
  await page.waitForURL("**/portable");
  await page.getByRole("button", { name: "Settings", exact: true }).waitFor();
  assert.equal(await page.title(), "Fixer");
  assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), join(portableCopy, "profile"));
}
async function sendCheck() {
  await page.locator(".pf-new-chat").click();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Check the connection using read-only computer diagnostics.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText(`Connection ${phase} verified using the existing saved NVIDIA key. Diagnostics only; no repairs.`, { exact: true }).waitFor({ timeout: 45000 });
  await page.getByRole("button", { name: "Stop run", exact: true }).waitFor({ state: "hidden", timeout: 45000 });
}
async function checkConnectionButton() {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const testButton = () => dialog().getByRole("button", { name: "Test connection", exact: true });
  const result = () => dialog().locator(".pf-connection-test [role]");
  const historyBefore = (await api("/api/conversations")).body.conversations.length;
  for (const expected of ["ok", "invalid_key", "model_missing", "unavailable", "timeout"]) {
    probeMode = expected;
    const completed = page.waitForResponse(response => response.url().endsWith("/api/portable")
      && response.request().method() === "POST" && response.request().postDataJSON()?.action === "test", { timeout: 40000 });
    await testButton().click();
    const response = await completed;
    assert.deepEqual(response.request().postDataJSON(), { action: "test" }, "The browser sends no key, URL or model to the probe.");
    assert.equal(response.status(), 200);
    const body = await response.json();
    assert.equal(body.test.status, expected);
    assert.equal(body.test.model, model);
    assert.ok(Number.isFinite(body.test.latencyMs) && body.test.latencyMs >= 0);
    assert.equal(JSON.stringify(body).includes(fixtureKey), false, "Raw provider errors must not expose the saved key.");
    await until(async () => (await result().innerText()).includes(body.test.message), `${expected} connection result`);
    assert.equal(await result().getAttribute("role"), expected === "ok" ? "status" : "alert");
    assert.ok((await result().innerText()).endsWith(`${(body.test.latencyMs / 1000).toFixed(1)} s`));
    if (expected === "ok" || expected === "invalid_key") await capture(`portable-connection-test-${expected}`);
  }
  assert.equal((await api("/api/conversations")).body.conversations.length, historyBefore, "Connection testing must not create chat history.");
  const editModel = dialog().getByLabel("Model", { exact: true });
  await editModel.fill("unsaved-model-fixture");
  assert.equal(await testButton().isDisabled(), true);
  assert.equal(await result().count(), 0, "Editing hides the previous result immediately.");
  await dialog().getByText("Save your connection changes before testing.", { exact: true }).waitFor();
  await editModel.fill(model);
  assert.equal(await testButton().isEnabled(), true);

  // A delayed real provider request must not paint stale success after a model edit, a close or a change of step.
  for (const cancellation of ["edit", "close", "step"]) {
    probeMode = "delayed"; releaseProbe = undefined;
    await testButton().click();
    await until(() => typeof releaseProbe === "function", "provider probe begins");
    assert.equal(await dialog().getByRole("button", { name: "Save settings", exact: true }).isDisabled(), true);
    // Forget was a disabled button beside the form. It is with the saved connection now, a step away from the test.
    assert.equal(await dialog().getByRole("button", { name: /^Forget saved key/ }).count(), 0, "No Forget beside a running test.");
    if (cancellation === "edit") await editModel.fill("changed-during-probe-fixture");
    else if (cancellation === "close") {
      await dialog().getByRole("button", { name: "Close settings", exact: true }).click();
      await page.getByRole("button", { name: "Settings", exact: true }).click();
    } else {
      // The way to Forget ends the test: Forget is offered, enabled, only where no test runs any more.
      await openStep("Other options", choices.saved);
      assert.equal(await dialog().getByRole("button", { name: "Forget saved key…", exact: true }).isEnabled(), true);
    }
    releaseProbe(); releaseProbe = undefined;
    await page.waitForTimeout(150);
    if (cancellation === "step") {
      await openStep("Other options", choices.manual);
      assert.equal(await testButton().isEnabled(), true, "The test that the change of step ended is no longer running.");
    }
    assert.equal(await result().count(), 0, "An obsolete test response stays hidden.");
    if (cancellation === "edit") await editModel.fill(model);
  }
  probeMode = "ok";
  const key = dialog().getByLabel("API key", { exact: false });
  await key.fill("unsaved-key-fixture");
  assert.equal(await testButton().isDisabled(), true, "An unsaved key cannot test the previous saved credential.");
  // Cancel no longer closes over an unsaved change: it asks first, and Discard closes.
  await dialog().getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog().getByText("Discard changes?", { exact: true }).waitFor();
  await dialog().getByRole("button", { name: "Discard", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  assert.equal((await api("/api/portable")).body.connection.model, model);
  proof.connectionTest = { savedCredentialUsed: true, boundedInference: true, noNewHistory: true,
    successAndLatency: true, invalidKey: true, modelMissing: true, unavailable: true, timeout: true,
    blocksUnsavedModelAndKey: true, blocksConcurrentSettings: true, discardsResultAfterEditAndClose: true };
}

async function checkForgetAndReimport() {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  // Forget/import must ignore abandoned drafts from the manual connection form.
  await dialog().getByLabel("Model", { exact: true }).fill("discarded-before-forget-fixture");
  await dialog().getByLabel("API key", { exact: false }).fill("discarded-session-key-fixture");
  // Forget is with the saved connection: leaving the form with drafts asks first, and Forget itself asks once more.
  await dialog().getByRole("button", { name: "Other options", exact: true }).click();
  await dialog().getByText("Discard changes?", { exact: true }).waitFor();
  await dialog().getByRole("button", { name: "Discard", exact: true }).click();
  await openStep(null, choices.saved);
  await dialog().getByRole("button", { name: "Forget saved key…", exact: true }).click();
  await dialog().getByRole("button", { name: "Forget saved key", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  const forgotten = (await api("/api/portable")).body;
  assert.deepEqual(forgotten.vault, { stored: false, locked: false });
  assert.equal(forgotten.connection.hasKey, false);
  assert.equal(forgotten.requiresKey, true); assert.equal(forgotten.configured, false);
  assert.equal(forgotten.connection.model, model, "Forget must not save the draft model or key.");

  await page.getByRole("button", { name: "Settings", exact: true }).click();
  // Nothing is saved now: the dialog opens on the list of choices, and the saved connection, the way to Forget, is not
  // among them. The key field and Test connection are in the manual form.
  await dialog().getByRole("button", { name: choices.manual }).waitFor();
  assert.equal(await dialog().getByRole("button", { name: /^(?:Manage saved key|Unlock connection)/ }).count(), 0);
  await openStep(null, choices.manual);
  assert.equal(await dialog().getByLabel("API key", { exact: false }).inputValue(), "");
  assert.equal(await dialog().getByRole("button", { name: "Forget saved key", exact: true }).count(), 0);
  assert.equal(await dialog().getByRole("button", { name: "Test connection", exact: true }).isDisabled(), true);
  await dialog().getByText("Import the encrypted connection or save its API key before testing.", { exact: true }).waitFor();
  // The import was a section to unfold; it is a step of its own, and the file field exists only there.
  await openStep("Back", choices.import);
  // Runtime proof bundles can have minimal metadata; exercise the real export format.
  await dialog().getByLabel("Encrypted connection file", { exact: true }).setInputFiles({
    name: "portable-manifest.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ format: "spark-fixer-portable", version: 1 })),
  });
  await dialog().getByRole("alert").filter({ hasText: "This is the app manifest, not an encrypted connection." }).waitFor();
  assert.equal(await dialog().getByLabel("Import password", { exact: true }).count(), 0, "The manifest is rejected before asking for its nonexistent password.");
  assert.equal(await dialog().getByRole("button", { name: "Import and unlock", exact: true }).count(), 0);
  await dialog().getByLabel("Encrypted connection file", { exact: true }).setInputFiles(exportedFile);
  const beforeWrongPassword = probes.length;
  await dialog().getByLabel("Import password", { exact: true }).fill("wrong reimport fixture password");
  await dialog().getByRole("button", { name: "Import and unlock", exact: true }).click();
  await dialog().getByRole("alert").waitFor();
  assert.equal(await dialog().getByLabel("Import password", { exact: true }).inputValue(), "");
  assert.deepEqual((await api("/api/portable")).body.vault, { stored: false, locked: false });
  assert.equal((await api("/api/portable")).body.connection.hasKey, false);
  assert.equal(probes.length, beforeWrongPassword, "Failed import must not contact the inference provider.");

  // The same selected JSON remains available after a failed password attempt.
  await dialog().getByLabel("Import password", { exact: true }).fill(fixturePassword);
  await dialog().getByRole("button", { name: "Import and unlock", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  const reimported = (await api("/api/portable")).body;
  assert.deepEqual(reimported.vault, { stored: true, locked: false });
  assert.equal(reimported.connection.hasKey, true);
  assert.equal(reimported.connection.baseUrl, provider.url);
  assert.equal(reimported.connection.model, model);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  assert.equal(await dialog().getByLabel("Model", { exact: true }).inputValue(), model);
  const response = page.waitForResponse(response => response.url().endsWith("/api/portable")
    && response.request().method() === "POST" && response.request().postDataJSON()?.action === "test");
  probeMode = "ok";
  await dialog().getByRole("button", { name: "Test connection", exact: true }).click();
  assert.equal((await (await response).json()).test.status, "ok");
  await dialog().locator(".pf-test-success").waitFor();
  assert.equal(probes.length, beforeWrongPassword + 1);
  await capture("portable-forgotten-and-reimported");
  await dialog().getByRole("button", { name: "Cancel", exact: true }).click();
  proof.forgetAndReimport = { abandonedDraftsDiscarded: true, forgottenSessionKeyCleared: true,
    manifestRejectedBeforePassword: true, missingKeyDisablesTest: true,
    wrongPasswordRejectedWithoutProviderCall: true, sameFileRetryWorks: true, sameSavedKeyReachedMock: true };
}

async function checkLockConnection() {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const savedBefore = readFileSync(join(portableCopy, "profile", "portable.json"), "utf8");
  const probesBefore = probes.length;
  // With a working connection the dialog opens on the manual form; Lock is with the saved connection.
  await openStep("Other options", choices.saved);
  await dialog().getByRole("button", { name: "Lock connection", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  const locked = (await api("/api/portable")).body;
  assert.deepEqual(locked.vault, { stored: true, locked: true });
  assert.equal(locked.connection.hasKey, false);
  assert.deepEqual(locked.bot.computerAccess, { commands: "disabled", readFolders: [] });
  assert.equal(readFileSync(join(portableCopy, "profile", "portable.json"), "utf8"), savedBefore, "Lock preserves the encrypted export on disk.");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  // Locked, the dialog opens on the saved connection, where Lock would be; Test connection is in the manual form.
  await dialog().getByLabel("Connection password", { exact: true }).waitFor();
  assert.equal(await dialog().getByRole("button", { name: "Lock connection", exact: true }).count(), 0);
  await openStep("Other options", choices.manual);
  assert.equal(await dialog().getByRole("button", { name: "Test connection", exact: true }).isDisabled(), true);
  assert.equal(probes.length, probesBefore, "A locked connection cannot issue a UI connection probe.");
  await openStep("Back", choices.unlock);
  await capture("portable-explicitly-locked");
  await dialog().getByLabel("Connection password", { exact: true }).fill(fixturePassword);
  await dialog().getByLabel("Connection password", { exact: true }).press("Enter");
  await dialog().waitFor({ state: "hidden" });
  assert.deepEqual((await api("/api/portable")).body.vault, { stored: true, locked: false });
  assert.equal((await api("/api/portable")).body.connection.hasKey, true);
  proof.explicitLock = { encryptedFileUnchanged: true, sessionKeyCleared: true, grantsCleared: true,
    connectionTestDisabled: true, samePasswordUnlocksAgain: true };
}

try {
  // The real main-app secret-store migration encrypts this fake saved key before export.
  writeFileSync(join(mainProfile, "config.env"), ["LLM_ENDPOINTS=nvidia,secondary,ollama", `LLM_NVIDIA_URL=${provider.url}`,
    "LLM_NVIDIA_LABEL=NVIDIA Inference", "LLM_NVIDIA_TYPE=openai", `LLM_NVIDIA_KEY=${fixtureKey}`,
    "LLM_NVIDIA_MODEL=main-default-fixture", "LLM_MODEL=main-default-fixture", "OLLAMA_LAN_DISCOVERY=false",
    `LLM_SECONDARY_URL=${provider.url.replace(/\/v1$/, "/secondary/v1")}`, "LLM_SECONDARY_LABEL=Secondary fixture",
    "LLM_SECONDARY_TYPE=openai", `LLM_SECONDARY_KEY=${secondaryKey}`, "LLM_SECONDARY_MODEL=secondary-model-fixture",
    `LLM_OLLAMA_URL=${provider.url.replace(/\/v1$/, "/ollama/v1")}`, "LLM_OLLAMA_LABEL=Ollama cloud",
    "LLM_OLLAMA_TYPE=ollama", `LLM_OLLAMA_KEY=${secondaryKey}`, "LLM_OLLAMA_MODEL=ollama-default-fixture",
    "TYPESAFE_ENABLED=false", "SPARK_MCP_HIDDEN=*", "AGENT_AUTO_LEARN=false", ""].join("\n"));
  const env = { ...cleanEnvironment(), SPARK_BUILD_DIR: buildDir, SPARK_CHAT_PROFILE: mainProfile,
    SPARK_AGENT_HOME: join(mainProfile, "agent"), SPARK_LOG_DIR: join(mainProfile, "logs"),
    AGENT_WORKSPACE: join(isolated, "workspace"), LLAMA_MODEL_DIRS: join(isolated, "no-models"),
    NODE_ENV: "production", SPARK_DEFAULT_TEAM: "presets" };
  app = await _electron.launch({ executablePath: electron,
    args: [source], cwd: mainProfile, env, timeout: 60000 });
  page = await appWindow(app); page.on("pageerror", error => errors.push(String(error)));
  assert.equal(await app.evaluate(({ app }) => app.getPath("userData")), mainProfile);
  assert.equal(await page.title(), "Relay AI");
  assert.equal(await app.evaluate(({ app }) => app.getName()), "spark-chat", "Display branding must preserve the existing internal app identity.");
  proof.mainBranding = "Relay AI";
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.getByRole("button", { name: "Agent", exact: true }).click();
  assert.equal(await settings.getByLabel("Coding approvals", { exact: true }).count(), 0);
  proof.approvalSettingNotDuplicated = true;
  // Google setup has its own integration page. Portable Fixer shares the Import & export page with bot transfers.
  await settings.getByRole("button", { name: "Google Workspace", exact: true }).click();
  const accountSetup = settings.locator("details.sp-account-setup");
  if (!await accountSetup.evaluate(details => details.open)) await accountSetup.locator("summary").click();
  await settings.getByRole("link", { name: "API library", exact: true }).waitFor();
  const previousTheme = await page.evaluate(() => {
    const previous = document.documentElement.dataset.theme;
    document.documentElement.dataset.theme = "black";
    return previous;
  });
  const contrasts = await page.locator(".sp-account-setup a").evaluateAll(links => {
    const luminance = color => {
      const rgb = color.match(/[\d.]+/g).slice(0, 3).map(Number).map(value => {
        const channel = value / 255; return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
      });
      return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
    };
    return links.map(link => {
      let parent = link, background = "";
      while (parent) {
        background = getComputedStyle(parent).backgroundColor;
        if (background !== "rgba(0, 0, 0, 0)" && background !== "transparent") break;
        parent = parent.parentElement;
      }
      const foreground = luminance(getComputedStyle(link).color), behind = luminance(background);
      return (Math.max(foreground, behind) + .05) / (Math.min(foreground, behind) + .05);
    });
  });
  assert.ok(contrasts.length >= 5 && contrasts.every(ratio => ratio >= 4.5), "Google setup links must be readable on the black theme.");
  proof.accountLinks = { blackThemeContrast: contrasts, minimum: 4.5 };
  await capture("account-links-black");
  await page.evaluate(theme => { if (theme) document.documentElement.dataset.theme = theme; else delete document.documentElement.dataset.theme; }, previousTheme);
  await settings.getByRole("button", { name: "Import & export", exact: true }).click();
  let releaseInitialModels, modelRequestSeen = false;
  const modelGate = new Promise(resolve => { releaseInitialModels = resolve; });
  const primaryListing = "**/api/portable-export?endpointId=nvidia";
  const delayedListing = async route => {
    modelRequestSeen = true; await modelGate;
    // A connection change aborts the browser request; fulfilling may then reject, which is expected.
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ endpointId: "nvidia",
      models: ["stale-primary-fixture"], error: null }) }).catch(() => {});
  };
  await page.route(primaryListing, delayedListing, { times: 1 });
  await settings.locator("summary", { hasText: /^Portable Fixer$/ }).click();
  await until(() => modelRequestSeen, "the selected connection's model request starts");
  const portableSection = settings.locator("details").filter({ has: page.locator("summary", { hasText: /^Portable Fixer$/ }) });
  const picker = () => portableSection.locator('select[aria-label="Portable model"]');
  const savedConnection = () => portableSection.getByLabel("Saved connection", { exact: false });
  try {
    assert.equal(await picker().isDisabled(), true, "The picker accurately shows a loading model list.");
    await savedConnection().selectOption("secondary");
    await until(async () => await picker().locator('option[value="secondary-model-fixture"]').count() === 1 && !await picker().isDisabled(), "secondary connection model list");
    releaseInitialModels();
    await page.waitForTimeout(150);
    assert.equal(await picker().locator('option[value="stale-primary-fixture"]').count(), 0, "Late models from the previous connection must not replace the current list.");
    assert.equal(await picker().locator(`option[value="${model}"]`).count(), 0, "Another connection's models must not be offered.");
  } finally { releaseInitialModels(); await page.unroute(primaryListing, delayedListing); }
  await page.route("**/api/portable-export?endpointId=secondary", route => route.fulfill({ status: 200,
    contentType: "application/json", body: JSON.stringify({ endpointId: "secondary", models: ["secondary-model-fixture"], error: null }) }), { times: 1 });
  await portableSection.getByRole("button", { name: "Refresh models", exact: true }).click();
  const fixedModel = portableSection.getByRole("textbox", { name: "Portable model", exact: true });
  await fixedModel.waitFor();
  assert.equal(await fixedModel.inputValue(), "secondary-model-fixture");
  assert.equal(await fixedModel.evaluate(input => input.readOnly), true);
  assert.equal(await picker().count(), 0);
  assert.equal(await portableSection.getByRole("searchbox", { name: "Search models", exact: true }).count(), 0);
  await capture("main-single-model");
  await page.route("**/api/portable-export?endpointId=secondary", route => route.fulfill({ status: 200,
    contentType: "application/json", body: JSON.stringify({ endpointId: "secondary", models: [], error: "Fixture listing unavailable." }) }), { times: 1 });
  await portableSection.getByRole("button", { name: "Refresh models", exact: true }).click();
  await portableSection.getByText(/^Fixture listing unavailable\./).waitFor();
  await portableSection.getByRole("button", { name: "Enter model ID manually", exact: true }).click();
  await portableSection.getByLabel("Portable model ID", { exact: true }).fill("manual-fallback-fixture");
  assert.equal(await portableSection.getByLabel("Portable model ID", { exact: true }).inputValue(), "manual-fallback-fixture");
  await capture("main-model-fallback");
  await savedConnection().selectOption("ollama");
  const ollamaSearch = portableSection.getByRole("searchbox", { name: "Search models", exact: true });
  await ollamaSearch.fill("GLM");
  const ollamaMatches = portableSection.getByRole("group", { name: "Matching models", exact: true });
  const glm = ollamaMatches.getByRole("button", { name: glmModel, exact: true });
  await glm.waitFor();
  const bounds = await glm.boundingBox(), listBounds = await ollamaMatches.boundingBox();
  assert.ok(bounds.width > listBounds.width * .9, "The entire result row must be clickable, not just its text.");
  await glm.click({ position: { x: bounds.width - 10, y: bounds.height / 2 } });
  assert.equal(await ollamaSearch.inputValue(), "", "Choosing GLM closes the search results.");
  assert.equal(await picker().inputValue(), glmModel, "GLM must appear in the main selected-model field.");
  assert.equal(await ollamaMatches.count(), 0);
  await ollamaSearch.fill("GLM");
  const otherGlm = ollamaMatches.getByRole("button", { name: "glm-4.7:cloud", exact: true });
  await otherGlm.focus(); await otherGlm.press("Enter");
  assert.equal(await picker().inputValue(), "glm-4.7:cloud");
  await ollamaSearch.fill("GLM"); await glm.click();
  await capture("ollama-glm-selected");
  const ollamaDownload = join(isolated, "ollama-connection.json");
  await settings.getByLabel("Export password", { exact: true }).fill(fixturePassword);
  await settings.getByLabel("Confirm export password", { exact: true }).fill(fixturePassword);
  await app.evaluate(({ BrowserWindow }, destination) => {
    BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith("http"))
      .webContents.session.once("will-download", (_event, item) => item.setSavePath(destination));
  }, ollamaDownload);
  await settings.getByRole("button", { name: "Export connection only", exact: true }).click();
  await until(() => existsSync(ollamaDownload) && readFileSync(ollamaDownload, "utf8").endsWith("\n"), "Ollama export downloaded");
  const ollamaConnection = await decryptPortableConnection(JSON.parse(readFileSync(ollamaDownload, "utf8")), fixturePassword);
  assert.equal(ollamaConnection.model, glmModel); assert.equal(ollamaConnection.type, "ollama");
  assert.equal(ollamaConnection.apiKey, secondaryKey);
  proof.ollamaSelection = { wholeRowClick: true, keyboardSelection: true, closesResults: true, exactModelAndKeyExported: true };
  await page.route(primaryListing, route => route.fulfill({ status: 200, contentType: "application/json",
    body: JSON.stringify({ endpointId: "nvidia", models: [], error: "Fixture initial export lookup failed." }) }), { times: 1 });
  await settings.getByLabel("Saved connection", { exact: false }).selectOption("nvidia");
  const search = portableSection.getByRole("searchbox", { name: "Search models", exact: true });
  await search.fill("CONNECTION");
  const matches = portableSection.getByRole("group", { name: "Matching models", exact: true });
  await matches.getByRole("button", { name: model, exact: true }).waitFor();
  await portableSection.getByText(/^Fixture initial export lookup failed\./).waitFor();
  assert.equal(await matches.getByRole("button", { name: "main-default-fixture", exact: true }).count(), 0);
  await matches.getByRole("button", { name: model, exact: true }).click();
  assert.equal(await picker().inputValue(), model);
  assert.equal(await search.inputValue(), "");
  await search.fill("CONNECTION");
  await capture("main-filtered-models");
  await page.route(primaryListing, route => route.fulfill({ status: 200, contentType: "application/json",
    body: JSON.stringify({ endpointId: "nvidia", models: [], error: "The model server did not answer within 15 seconds." }) }), { times: 1 });
  await portableSection.getByRole("button", { name: "Refresh models", exact: true }).click();
  await portableSection.getByText(/Showing the previously loaded models/).waitFor();
  assert.equal(await matches.getByRole("button", { name: model, exact: true }).getAttribute("aria-pressed"), "true", "Failed refresh preserves the selected matching model.");
  await search.fill("model-not-present-anywhere");
  await portableSection.getByText("No models match your search. Your selected model is kept.", { exact: true }).waitFor();
  assert.equal(await matches.getByRole("button").count(), 0, "Unmatched saved selection must not appear among search results.");
  await search.fill("");
  await until(async () => await picker().locator('option[value="main-default-fixture"]').count() === 1, "clearing search restores full list");
  assert.equal(await picker().inputValue(), model, "Searching must not silently change the exported model.");
  await picker().scrollIntoViewIfNeeded(); await capture("main-model-selected");
  proof.modelPicker = { loadingState: true, connectionSpecificModels: true, staleResponseIgnored: true,
    failureManualFallback: true, nondefaultListedModelSelected: true, caseInsensitiveSearch: true,
    emptySearchKeepsSelection: true, clearRestoresList: true, singleModelHasNoPicker: true,
    mainCatalogFallback: true, failedRefreshKeepsMatches: true, visibleClickableResults: true };
  await settings.getByLabel("Export password", { exact: true }).fill(fixturePassword);
  await settings.getByLabel("Confirm export password", { exact: true }).fill(fixturePassword);
  await capture("main-export");
  await app.evaluate(({ BrowserWindow }, destination) => {
    const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith("http"));
    window.webContents.session.once("will-download", (_event, item) => item.setSavePath(destination));
  }, downloadFile);
  await settings.getByRole("button", { name: "Export connection only", exact: true }).click();
  await settings.getByText("Encrypted connection downloaded. In Portable Fixer, open Settings and import this file with the same password.", { exact: true }).waitFor();
  await until(() => existsSync(downloadFile) && readFileSync(downloadFile, "utf8").endsWith("\n"), "encrypted download completes");
  const encryptedText = readFileSync(downloadFile, "utf8"), envelope = JSON.parse(encryptedText);
  assert.equal(envelope.format, "spark-portable-connection"); assert.equal(envelope.version, 1);
  assert.ok(!encryptedText.includes(fixtureKey) && !encryptedText.includes(fixturePassword));
  assert.equal(await settings.getByLabel("Export password", { exact: true }).inputValue(), "");
  assert.equal(await settings.getByLabel("Confirm export password", { exact: true }).inputValue(), "");
  // Playwright deletes tracked browser downloads when their context closes. Preserve the actual downloaded
  // bytes as the user would copy them to the portable folder, before closing the exporting app.
  cpSync(downloadFile, exportedFile);
  proof.mainExport = { actualSavedConnection: true, actualEncryptedDownload: true, passwordFieldsCleared: true };
  await close();
  scanPrivateValues(mainProfile);

  await launchPortable(); await dialog().waitFor();
  // A first start opens on the list of choices: Test connection is in the manual form, the file field in the import.
  await openStep(null, choices.manual);
  assert.equal(await dialog().getByRole("button", { name: "Test connection", exact: true }).isDisabled(), true);
  await dialog().getByText("Save or import a connection first.", { exact: true }).waitFor();
  await openStep("Back", choices.import);
  await dialog().getByLabel("Encrypted connection file", { exact: true }).setInputFiles(exportedFile);
  await dialog().getByLabel("Import password", { exact: true }).fill(fixturePassword);
  await capture("portable-import");
  await dialog().getByRole("button", { name: "Import and unlock", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  const imported = await api("/api/portable"); assert.equal(imported.status, 200);
  assert.equal(imported.body.connection.baseUrl, provider.url); assert.equal(imported.body.connection.model, model);
  assert.equal(imported.body.connection.hasKey, true); assert.equal(imported.body.connection.label, "NVIDIA Inference");
  assert.deepEqual(imported.body.vault, { stored: true, locked: false });
  assert.ok(!JSON.stringify(imported).includes(fixtureKey));
  await checkConnectionButton();
  await sendCheck(); await capture("portable-imported-result");
  assert.ok(observed.includes("imported:verified"));
  proof.import = { exactExistingKeyReachedMockProvider: true, selectedModelPreserved: true, readOnlyDiagnostics: true };
  await close(); scanPrivateValues(join(portableCopy, "profile"));

  phase = "unlocked";
  await launchPortable(); await dialog().waitFor();
  const locked = await api("/api/portable");
  assert.deepEqual(locked.body.vault, { stored: true, locked: true });
  assert.equal(locked.body.connection.hasKey, false); assert.equal(locked.body.configured, false);
  assert.deepEqual(locked.body.bot.computerAccess, { commands: "disabled", readFolders: [] });
  // A locked start opens on the saved connection; Test connection and its reason are in the manual form.
  await openStep("Other options", choices.manual);
  assert.equal(await dialog().getByRole("button", { name: "Test connection", exact: true }).isDisabled(), true);
  await dialog().getByText("Unlock the saved connection first.", { exact: true }).waitFor();
  await openStep("Back", choices.unlock);
  await capture("portable-locked");
  await dialog().getByLabel("Connection password", { exact: true }).fill("wrong fixture password");
  await dialog().getByRole("button", { name: "Unlock connection", exact: true }).click();
  await dialog().getByRole("alert").waitFor();
  assert.equal((await api("/api/portable")).body.vault.locked, true);
  assert.equal(observed.includes("unlocked:request"), false, "Wrong password cannot reach inference.");
  await dialog().getByLabel("Connection password", { exact: true }).fill(fixturePassword);
  await dialog().getByRole("button", { name: "Unlock connection", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  assert.equal((await api("/api/portable")).body.connection.hasKey, true);
  await sendCheck(); await capture("portable-unlocked-result");
  assert.ok(observed.includes("unlocked:verified"));
  proof.restart = { encryptedKeyRetained: true, lockedUntilPassword: true, wrongPasswordRejected: true,
    sameKeyUsedWithoutReentry: true, grantsReset: true };
  await checkLockConnection();
  await checkForgetAndReimport();
  await closePortableWindow(); scanPrivateValues(join(portableCopy, "profile"));
  await launchPortable(); await dialog().waitFor();
  const reimportRestart = (await api("/api/portable")).body;
  assert.deepEqual(reimportRestart.vault, { stored: true, locked: true });
  assert.equal(reimportRestart.connection.hasKey, false);
  await openStep("Other options", choices.manual);
  assert.equal(await dialog().getByRole("button", { name: "Test connection", exact: true }).isDisabled(), true);
  await openStep("Back", choices.unlock);
  await dialog().getByLabel("Connection password", { exact: true }).waitFor();
  proof.forgetAndReimport.lockedAfterRestart = true;
  proof.forgetAndReimport.nativeWindowCloseQuits = true;
  await capture("portable-reimported-locked-after-restart");
  await close(); scanPrivateValues(join(portableCopy, "profile"));
  assert.deepEqual(errors, []);
  proof.noPlaintextInProfiles = true;
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2) + "\n");
  console.log("PASS portable connection: main encrypted export, packaged import, exact saved key, locked restart, password unlock and no persisted plaintext.");
} catch (error) {
  if (app && page && !page.isClosed()) {
    await capture("failure").catch(() => {});
    writeFileSync(join(output, "failure.txt"), await page.locator("body").innerText().catch(() => "Page unavailable"));
  }
  throw error;
} finally {
  await app?.close().catch(() => {}); await provider.close();
  console.log(`Isolated fixture folders retained at ${isolated}`);
  if (errors.length) console.error(errors.join("\n"));
}
