import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appWindow, tempWorkspace, fakeProvider, reply } from "../tests/helpers.mjs";
import JSZip from "jszip";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const allowEmulated = args.includes("--allow-emulated");
const executableArgs = args.filter(value => value !== "--allow-emulated");
assert.ok(args.filter(value => value === "--allow-emulated").length <= 1
  && executableArgs.length <= 1 && !executableArgs.some(value => value.startsWith("--")),
"Usage: node scripts/ui-packaged.mjs [executable] [--allow-emulated]");
if (allowEmulated) {
  assert.equal(process.platform, "win32", "--allow-emulated is only supported on Windows ARM64");
  assert.equal(process.arch, "arm64", "--allow-emulated requires a native ARM64 test runner");
}
const executable = resolve(executableArgs[0] || `dist/${allowEmulated ? "win-unpacked" : "win-arm64-unpacked"}/Relay AI.exe`);
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const temp = tempWorkspace(); let app, diagnostics = "";
const isolated = mkdtempSync(join(tmpdir(), "spark-packaged-"));
const sourceBundle = process.platform === "darwin" ? resolve(dirname(executable), "../..") : dirname(executable);
const copiedBundle = join(isolated, basename(sourceBundle));
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Packaged app check" }, finish_reason: "stop" }] }));
  return reply(response, { content: "The packaged app is connected to the isolated mock provider." });
}, { metadata: true });

function scannedPdf() {
  const stream = "0.2 0.4 0.8 rg 10 10 80 80 re f";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>", `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
  let text = "%PDF-1.4\n", offsets = [0];
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(text)); text += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = Buffer.byteLength(text);
  text += `xref\n0 5\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text);
}

async function checkPackagedFixer(app, page, appFetch) {
  const response = await appFetch("/api/bots");
  assert.equal(response.status, 200);
  const roster = (await response.json()).bots;
  const fixers = roster.filter(bot => bot.id === "fixer");
  assert.equal(fixers.length, 1, "A fresh packaged profile includes exactly one default Fixer");
  const fixer = fixers[0], spark = roster.find(bot => bot.id === "spark");
  assert.equal(fixer.name, "Fixer");
  assert.deepEqual(fixer.computerAccess, { commands: "disabled", readFolders: [] });
  assert.equal(fixer.handoffs, false);
  assert.deepEqual(fixer.teammates, []);
  assert.equal(fixer.endpoint, "");
  assert.equal(fixer.model, "");
  assert.ok(spark?.teammates.includes(fixer.id), "Spark can propose handing computer assistance to Fixer");
  assert.equal((await appFetch("/api/bots/folders")).status, 405);
  mkdirSync(join(temp.path, "workspace"), { recursive: true });
  const grant = join(temp.path, "read-only-folder");
  mkdirSync(grant);
  const canonicalGrant = realpathSync(grant);
  const nav = page.getByRole("region", { name: "Your team", exact: true });
  const selectBot = async name => {
    await page.getByRole("button", { name: /^Choose bot:/ }).click();
    await nav.getByRole("button", { name, exact: true }).click();
  };
  const editAccess = async () => {
    await page.getByRole("button", { name: "Bot settings", exact: true }).click();
    await settings.getByRole("tab", { name: "Tools & access", exact: true }).click();
  };
  const settings = page.getByRole("dialog", { name: "Bot settings", exact: true });
  const folder = settings.getByRole("textbox", { name: "Read-only folder 1", exact: true });
  const savedAccess = async () => (await (await appFetch("/api/bots")).json()).bots.find(bot => bot.id === fixer.id).computerAccess;
  const save = async () => {
    await settings.getByRole("button", { name: "Save bot", exact: true }).click();
    await settings.waitFor({ state: "hidden" });
  };
  // Replace only the OS dialog result. The renderer, HTTP perimeter, bundled
  // route and real main-process __sparkChatPickFolder bridge remain unmodified.
  await app.evaluate(({ dialog }, selected) => {
    if (typeof globalThis.__sparkChatPickFolder !== "function") throw new Error("Packaged native folder picker bridge is missing");
    const state = { original: dialog.showOpenDialog, calls: [], results: [
      { canceled: true, filePaths: [] }, { canceled: false, filePaths: [selected] },
    ] };
    globalThis.__sparkPackagedFolderSmoke = state;
    dialog.showOpenDialog = async (...args) => {
      const parent = args.length === 2 ? args[0] : null, options = args.at(-1);
      state.calls.push({ parentPresent: Boolean(parent), parentUrl: parent?.webContents.getURL(),
        title: options.title, defaultPath: options.defaultPath, properties: options.properties });
      if (!state.results.length) throw new Error("Unexpected extra native folder dialog");
      return state.results.shift();
    };
  }, canonicalGrant);
  let calls;
  try {
    await selectBot(fixer.name);
    await editAccess();
    const protection = settings.getByRole("checkbox", { name: "Computer troubleshooting access", exact: true });
    assert.equal(await protection.isChecked(), true);
    assert.equal(await protection.isDisabled(), true);
    assert.equal(await settings.getByRole("checkbox", { name: "Allow repair commands", exact: true }).isChecked(), false);
    const choose = async () => {
      const pending = page.waitForResponse(result => result.url().endsWith("/api/bots/folders") && result.request().method() === "POST");
      await settings.getByRole("button", { name: "Add folder", exact: true }).click();
      const result = await pending;
      assert.equal(result.status(), 200, "The packaged picker POST reaches the real route");
      return result.json();
    };
    assert.deepEqual(await choose(), { canBrowse: true, folder: null });
    assert.equal(await folder.count(), 0, "Cancel must not add an empty permission row");
    assert.deepEqual(await savedAccess(), { commands: "disabled", readFolders: [] });
    assert.deepEqual(await choose(), { canBrowse: true, folder: canonicalGrant });
    await folder.waitFor();
    assert.equal(await folder.inputValue(), canonicalGrant);
    assert.deepEqual(await savedAccess(), { commands: "disabled", readFolders: [] }, "Choosing a folder is a draft; only Save bot grants access");
    await save();
    assert.deepEqual(await savedAccess(), { commands: "disabled", readFolders: [canonicalGrant] });
    await page.reload();
    await selectBot(fixer.name);
    await editAccess();
    await folder.waitFor();
    assert.equal(await folder.inputValue(), canonicalGrant, "Saved grants survive a renderer reload");
    await settings.getByRole("button", { name: "Remove read-only folder 1", exact: true }).click();
    await save();
    assert.deepEqual(await savedAccess(), { commands: "disabled", readFolders: [] });
    calls = await app.evaluate(() => globalThis.__sparkPackagedFolderSmoke.calls);
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.equal(call.parentPresent, true);
      assert.equal(new URL(call.parentUrl).origin, new URL(page.url()).origin);
      assert.equal(call.title, "Choose a read-only folder for this bot");
      assert.deepEqual(call.properties, ["openDirectory", "createDirectory"]);
      assert.equal(realpathSync(call.defaultPath), realpathSync(join(temp.path, "workspace")));
    }
  } finally {
    await app.evaluate(({ dialog }) => {
      const state = globalThis.__sparkPackagedFolderSmoke;
      if (state) dialog.showOpenDialog = state.original;
      delete globalThis.__sparkPackagedFolderSmoke;
    });
  }
  await selectBot(spark.name);
  assert.equal(await page.getByRole("button", { name: "Choose bot: " + spark.name, exact: true }).count(), 1);
  return { freshDefaultPresentOnce: true, readOnlyByDefault: true, commandsDisabled: true, appDefaultModel: true,
    sparkTeammate: true, realPackagedApiAndBridge: true, nativeOsDialogMocked: true, osDialogVisuallyExercised: false,
    parentBoundToApp: true, nativeDialogCalls: calls.length, cancellationPreservesGrants: true,
    selectionDraftUntilSave: true, grantPersistsAfterReload: true, grantRemovedAfterTest: true, returnedToSpark: true };
}

try {
  // Test outside the checkout: a missing dependency must not silently resolve
  // from the developer's ancestor node_modules directory.
  // macOS framework links are part of the signed bundle structure.
  cpSync(sourceBundle, copiedBundle, { recursive: true, dereference: process.platform !== "darwin", verbatimSymlinks: process.platform === "darwin" });
  // Electron's app.getName() follows package.json and can retain the internal
  // "spark-chat" name. The macOS bundle declares the user-facing product name.
  const productName = process.platform === "darwin"
    ? execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleName", join(copiedBundle, "Contents/Info.plist")], { encoding: "utf8" }).trim()
    : null;
  if (process.platform === "darwin") execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", copiedBundle], { stdio: "pipe" });
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(?:LLM_|LLAMA_|TYPESAFE_|AGENT_|SPARK_|OLLAMA_|X_SEARCH_|IMAGE_GENERATOR_|SEARCH_|REDUCER_)|KEY|TOKEN|SECRET|PASSWORD/i.test(key)) delete env[key];
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_PATH;
  Object.assign(env, { SPARK_CHAT_PROFILE: join(temp.path, "profile"), SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: join(temp.path, "workspace"), OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", SPARK_MCP_SERVERS: "" });
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve)); env.LLAMA_PORT = String(probe.address().port); await new Promise(resolve => probe.close(resolve));
  env.LLAMA_MODEL_DIRS = join(temp.path, "no-external-models");
  // Only this disposable test process uses Chromium's test keychain on macOS.
  app = await _electron.launch({ executablePath: join(copiedBundle, relative(sourceBundle, executable)), cwd: isolated, env,
    args: process.platform === "darwin" ? ["--use-mock-keychain"] : [], timeout: 60000 });
  // Hide only this test process. Preserve normal product launch behavior and
  // keep Chromium painting so the existing capturePage screenshot still works.
  // Packaged Playwright launches have no pre-main hook: hide any window that
  // appeared before debugger attachment, then suppress subsequent show calls.
  await app.evaluate(({ app, BrowserWindow }) => {
    BrowserWindow.prototype.show = function () {};
    BrowserWindow.prototype.showInactive = function () {};
    const hide = window => {
      window.hide();
      window.setSkipTaskbar(true);
      window.webContents.setBackgroundThrottling(false);
    };
    for (const window of BrowserWindow.getAllWindows()) hide(window);
    app.on("browser-window-created", (_event, window) => hide(window));
  });
  app.process().stdout?.on("data", data => diagnostics = (diagnostics + data).slice(-20000));
  app.process().stderr?.on("data", data => diagnostics = (diagnostics + data).slice(-20000));
  const page = await appWindow(app), errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.getByRole("button", { name: "New chat", exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isVisible())), false);
  const base = new URL(page.url()).origin;
  // Execute actual requests in the registered app frame: only its native session
  // receives the private HTTP header. Node fetch is deliberately unauthorized.
  const appFetch = async (path, options = {}) => {
    const result = await page.evaluate(async ({ path, options }) => {
      const response = await fetch(path, options);
      return { status: response.status, body: await response.text() };
    }, { path, options });
    return { status: result.status, json: async () => JSON.parse(result.body), text: async () => result.body };
  };
  const appUpload = async (name, bytes) => page.evaluate(async ({ name, content }) => {
    const form = new FormData(); form.append("files", new File([Uint8Array.from(atob(content), value => value.charCodeAt(0))], name));
    const response = await fetch("/api/upload", { method: "POST", body: form });
    return { status: response.status, data: await response.json() };
  }, { name, content: Buffer.from(bytes).toString("base64") });
  assert.equal((await fetch(base + "/api/conversations")).status, 401, "Packaged production API must reject an unauthenticated native client");
  assert.equal((await (await appFetch("/api/conversations")).json()).conversations.length, 0);
  assert.equal((await (await appFetch("/api/tasks")).json()).tasks.length, 0);
  const info = await app.evaluate(({ app, Menu }) => ({ packaged: app.isPackaged, arch: process.arch, version: app.getVersion(),
    appName: app.getName(), processTitle: process.title, applicationMenuLabel: Menu.getApplicationMenu()?.items[0]?.label ?? null }));
  assert.equal(info.packaged, true);
  if (process.platform === "darwin") {
    assert.ok(productName, "The macOS bundle declares its product name");
    assert.equal(info.processTitle, productName, "The embedded Next server must not rename the macOS application process");
    assert.equal(info.applicationMenuLabel, productName, "The macOS application menu uses the product name");
  }
  if (allowEmulated) {
    assert.equal(info.arch, "x64", "--allow-emulated only permits an x64 package on this Windows ARM64 host");
  } else {
    assert.equal(info.arch, process.arch, "The packaged smoke must run the host's native architecture, not an emulated package");
  }
  const executionMode = allowEmulated ? "emulated" : "native";
  const nativeArchitectureMatched = info.arch === process.arch;
  const architectureCheck = allowEmulated ? "x64 package runs emulated on Windows ARM64" : "native architecture matches host";
  assert.equal(info.version, process.env.SPARK_PACKAGED_EXPECT_VERSION || JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version);
  const fixer = await checkPackagedFixer(app, page, appFetch);
  const nativeImage = await app.evaluate(async ({ app }) => {
    const { createRequire } = process.getBuiltinModule("node:module");
    const { realpathSync } = process.getBuiltinModule("node:fs");
    const { isAbsolute, join, relative, sep } = process.getBuiltinModule("node:path");
    const packageRoot = realpathSync(app.getAppPath());
    const require = createRequire(join(packageRoot, ".next", "standalone", "package.json"));
    const inPackage = path => {
      const local = relative(packageRoot, realpathSync(path));
      if (!local || local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)) throw new Error("Native smoke dependency resolved outside the packaged application");
      return local.replaceAll("\\", "/");
    };
    const modulePath = inPackage(require.resolve("sharp"));
    const sharp = require("sharp");
    const png = await sharp({ create: { width: 8, height: 6, channels: 4, background: { r: 17, g: 91, b: 203, alpha: 1 } } })
      .resize(4, 3).png().toBuffer();
    const metadata = await sharp(png).metadata();
    const decoded = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const nativeModules = Object.keys(require.cache).filter(path => /[\\/]sharp[^\\/]*\.node$/i.test(path)).map(inPackage);
    return { modulePath, nativeModules, version: sharp.versions.sharp, format: metadata.format,
      width: decoded.info.width, height: decoded.info.height, channels: decoded.info.channels,
      bytes: decoded.data.length, pixelsMatch: decoded.data.every((value, index) => value === [17, 91, 203, 255][index % 4]) };
  });
  assert.ok(nativeImage.modulePath.startsWith(".next/standalone/node_modules/"));
  assert.ok(nativeImage.nativeModules.length > 0, "The packaged sharp native binding must actually load");
  assert.deepEqual({ format: nativeImage.format, width: nativeImage.width, height: nativeImage.height,
    channels: nativeImage.channels, bytes: nativeImage.bytes, pixelsMatch: nativeImage.pixelsMatch },
  { format: "png", width: 4, height: 3, channels: 4, bytes: 48, pixelsMatch: true });
  // Exercise the actual packaged main-process bridge and its bundled Next API.
  // This fixture never signs in, opens Google, or makes a Google API request.
  const googleSecret = "packaged-google-vault-fixture-only";
  const vault = await app.evaluate((_electron, fixture) => {
    const secure = globalThis.__sparkChatGoogleSecureStorage;
    if (!secure?.isAvailable()) return { available: false };
    const encrypted = secure.encrypt(fixture);
    return {
      available: true,
      roundtrip: secure.decrypt(encrypted) === fixture,
      encrypted: encrypted !== fixture && !Buffer.from(encrypted, "base64").toString("utf8").includes(fixture),
      browserHook: typeof globalThis.__sparkChatOpenGoogleAuthorization === "function",
    };
  }, googleSecret);
  assert.deepEqual(vault, { available: true, roundtrip: true, encrypted: true, browserHook: true });
  const googleBefore = await (await appFetch("/api/accounts")).json();
  assert.equal(googleBefore.configuration.secureStorageAvailable, true);
  assert.deepEqual(googleBefore.accounts, []);
  const googleSaved = await appFetch("/api/accounts", {
    method: "POST", headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ action: "save-client", revision: (await (await appFetch("/api/accounts")).json()).revision, clientId: "packaged-smoke.apps.googleusercontent.com", clientSecret: googleSecret }),
  });
  assert.equal(googleSaved.status, 200);
  const googlePublic = await googleSaved.json();
  assert.equal(googlePublic.configuration.clientSecretConfigured, true);
  assert.ok(!JSON.stringify(googlePublic).includes(googleSecret));
  assert.deepEqual(Object.keys(googlePublic.configuration).sort(), ["clientId", "clientSecretConfigured", "secureStorageAvailable"]);
  const persistedVault = await app.evaluate((_electron, fixture) => {
    const row = globalThis.sparkChatDb.prepare("SELECT value FROM settings WHERE key = ?").get("google_workspace.v1.credential.client");
    const ciphertext = row?.value;
    return {
      encrypted: typeof ciphertext === "string" && ciphertext.length > 0 && !ciphertext.includes(fixture) && !Buffer.from(ciphertext, "base64").toString("utf8").includes(fixture),
      roundtrip: Boolean(ciphertext && JSON.parse(globalThis.__sparkChatGoogleSecureStorage.decrypt(ciphertext)).secret === fixture),
    };
  }, googleSecret);
  assert.deepEqual(persistedVault, { encrypted: true, roundtrip: true });
  const rendererGoogle = await page.evaluate(async () => ({
    vaultExposed: typeof globalThis.__sparkChatGoogleSecureStorage !== "undefined",
    browserHookExposed: typeof globalThis.__sparkChatOpenGoogleAuthorization !== "undefined",
    summary: await (await fetch("/api/accounts")).json(),
  }));
  assert.equal(rendererGoogle.vaultExposed, false);
  assert.equal(rendererGoogle.browserHookExposed, false);
  assert.equal(rendererGoogle.summary.configuration.clientSecretConfigured, true);
  assert.ok(!JSON.stringify(rendererGoogle.summary).includes(googleSecret));
  assert.deepEqual(Object.keys(rendererGoogle.summary.configuration).sort(), ["clientId", "clientSecretConfigured", "secureStorageAvailable"]);
  let normalizedPdf;
  for (const [name, bytes, kind] of [["scan.pdf", scannedPdf(), "image"], ["notes.txt", Buffer.from("Packaged text attachment fixture."), "document"]]) {
    const response = await appUpload(name, bytes);
    assert.equal(response.status, 200);
    const uploaded = response.data; assert.deepEqual(uploaded.failures, []); assert.equal(uploaded.attachments[0].kind, kind);
    if (kind === "image") {
      const attachment = uploaded.attachments[0];
      assert.equal(attachment.mime, "image/webp");
      assert.match(attachment.data, /^data:image\/webp;base64,/);
      const scan = await app.evaluate(async ({ app }, data) => {
        const { createRequire } = process.getBuiltinModule("node:module");
        const { join } = process.getBuiltinModule("node:path");
        const require = createRequire(join(app.getAppPath(), ".next", "standalone", "package.json"));
        const sharp = require("sharp"), bytes = Buffer.from(data.split(",")[1], "base64");
        const metadata = await sharp(bytes).metadata();
        const decoded = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        const pixel = (x, y) => [...decoded.data.subarray((y * decoded.info.width + x) * decoded.info.channels, (y * decoded.info.width + x) * decoded.info.channels + 3)];
        return { format: metadata.format, width: decoded.info.width, height: decoded.info.height,
          center: pixel(Math.floor(decoded.info.width / 2), Math.floor(decoded.info.height / 2)), corner: pixel(0, 0) };
      }, attachment.data);
      assert.equal(scan.format, "webp");
      assert.ok(scan.width >= 100 && scan.width <= 1536 && scan.height === scan.width, "The actual square PDF page retains usable normalized dimensions");
      assert.ok(scan.center.every((value, index) => Math.abs(value - [51, 102, 204][index]) < 15), "Actual PDF rendering and image normalization preserve the blue rectangle");
      assert.ok(scan.corner.every(value => value > 235), "The rendered page retains its white outer margin");
      normalizedPdf = scan;
    }
  }
  const document = new JSZip();
  document.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  document.file("_rels/.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  document.file("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Packaged Word attachment fixture.</w:t></w:r></w:p></w:body></w:document>');
  const wordUpload = await appUpload("fixture.docx", await document.generateAsync({ type: "nodebuffer" }));
  assert.equal(wordUpload.status, 200);
  const word = wordUpload.data;
  assert.deepEqual(word.failures, []); assert.match(word.attachments[0].text, /Packaged Word attachment/);
  const settings = await (await appFetch("/api/agent-settings")).json();
  const configured = await appFetch("/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...settings.settings, revision: settings.revision, contextTokens: 131072, connections: { ...settings.connections, defaultModel: "test-model", ollamaDiscovery: false, endpoints: [{ id: "test", label: "Packaged test", baseUrl: provider.url, type: "openai", model: "test-model", apiKey: "" }] } }) });
  assert.equal(configured.status, 200, await configured.text());
  await page.reload();
  await page.waitForFunction(() => document.querySelector('[aria-label="Model"]')?.textContent?.includes("test-model"));
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Check this packaged test app.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("The packaged app is connected to the isolated mock provider.", { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await page.getByRole("heading", { name: "Team activity", exact: true }).count(), 0, "The task panel opens on explicit request");
  await page.getByRole("button", { name: "Team details", exact: true }).click();
  await page.getByRole("heading", { name: "Team activity", exact: true }).waitFor();
  await page.locator(".sp-team-node").waitFor();
  assert.equal(await page.locator(".sp-team-node").count(), 1, "A real packaged run shows its actual single owner.");
  assert.equal(await page.getByRole("tab", { name: "Team", exact: true }).getAttribute("aria-selected"), "true");
  await page.getByRole("tab", { name: "Browser" }).click();
  await page.getByText("When the agent opens a browser, its live view will appear here.").waitFor();
  await page.getByRole("tab", { name: "Code & files" }).click();
  await page.getByRole("tabpanel").getByRole("heading", { name: "Code & files" }).waitFor();
  await page.getByRole("tab", { name: "Team", exact: true }).click();
  await page.locator(".sp-team-node").waitFor();
  if (process.platform === "darwin") assert.equal(await app.evaluate(() => process.title), productName, "The application name remains stable after model and tool requests");
  const output = join(root, "tests/.tmp/ui-packaged"); mkdirSync(output, { recursive: true });
  // A hidden window can have a stale compositor surface even after DOM checks
  // succeed. Prime capture and allow the requested frame to paint before saving.
  await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); });
  await page.waitForTimeout(200);
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, `${info.arch}.png`), Buffer.from(png, "base64"));
  assert.deepEqual(errors, []);
  writeFileSync(join(output, `${info.arch}-proof.json`), JSON.stringify({ passed: true, ...info, productName, hostArch: process.arch, nativeArchitectureMatched, executionMode,
    keychainMode: process.platform === "darwin" ? "Chromium test keychain" : "OS safeStorage", realMacKeychainVerified: false, installerLaunchFlagsModified: false,
    nativeImage, normalizedPdf, fixer, installedProfileUsed: false, bundleCopiedOutsideCheckout: true, provider: "isolated mock", externalInferenceRequests: false,
    checks: [architectureCheck, ...(process.platform === "darwin" ? ["macOS application process and menu retain product name"] : []), "unauthenticated HTTP rejected", "fresh history and tasks", "default restricted Fixer", "packaged folder picker bridge (OS dialog results mocked)", "encrypted Google vault (test keychain on macOS)", "private main-process bridge", "public accounts API", "packaged sharp resize and PNG decode", "native PDF render", "DOCX/text upload", "fixture chat", "manual Team panel with real owner", "Team/Browser/Code tabs"] }, null, 2));
  console.log(`PASS: packaged ${executionMode} ${info.arch} ${info.version} on ${process.arch} host; fresh profile, empty history/tasks, default restricted Fixer and real packaged folder-picker bridge (OS dialog results mocked), Google vault and encrypted credentials (test keychain on macOS), private main-process bridge, public accounts API, packaged sharp resize/PNG decode, native PDF rendering, DOCX/text upload and mock chat.`);
} catch (error) {
  const output = join(root, "tests/.tmp/ui-packaged"); mkdirSync(output, { recursive: true });
  writeFileSync(join(output, "failure.log"), diagnostics);
  console.error(diagnostics.slice(-8000)); throw error;
} finally {
  if (app) await app.close(); await provider.close(); temp.cleanup();
  const base = realpathSync(tmpdir());
  if (!realpathSync(isolated).startsWith(base + sep) || !basename(isolated).startsWith("spark-packaged-")) throw new Error("Unsafe packaged fixture cleanup path.");
  rmSync(isolated, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
