import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appWindow, buildDirectory, launchFolder } from "../tests/helpers.mjs";
import { ownedChromePairing } from "./owned-chrome-pairing.mjs";

// Actual main, production routes, unchanged extension and fresh headless Chrome.
// Never select a native source or capture the desktop; only enumerate metadata.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const stage = resolve(process.argv[2] || root), playwright = process.env.SPARK_PLAYWRIGHT_MODULE;
assert.ok(playwright, "Set SPARK_PLAYWRIGHT_MODULE");
assert.equal(existsSync(join(stage, ".env.local")), false);
// 2026-11-13: the build is the folder SPARK_BUILD_DIR names, through buildDirectory() like the checks of the suite
// (f2d24ee), which also refuses a build older than the stage's source. ".next-check" was assumed here, so on a release
// stage, whose build is .next-release, the check ended on a missing .next-check/BUILD_ID before it started the app.
const build = buildDirectory(stage, ".next-check");
const output = join(root, "tests/.tmp", `chrome-primary-${Date.now()}`), profile = join(output, "profile"), workspace = join(output, "workspace");
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|TYPESAFE_|SEARCH_|AGENT_|OLLAMA_|IMAGE_GENERATOR_|MCP_|NEXT_|__NEXT_)/i.test(key)) delete env[key];
Object.assign(env, { NODE_ENV: "production", SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, "chat.db"), SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"),
  SPARK_AGENT_HOME: join(profile, "agent"), AGENT_WORKSPACE: workspace, SPARK_BUILD_DIR: build, SPARK_MCP_HIDDEN: "*", TYPESAFE_ENABLED: "false",
  OLLAMA_LAN_DISCOVERY: "false", AGENT_AUTO_LEARN: "false", LLAMA_MODEL_DIRS: join(output, "no-models"),
  LLM_ENDPOINTS: "unconfigured", LLM_UNCONFIGURED_URL: "http://127.0.0.1:9/v1", LLM_UNCONFIGURED_TYPE: "openai",
  // Begin with no model: browser pairing must not need one. An inert model is
  // saved through the real settings API only for the native enumeration check.
  IMAGE_GENERATOR_ENDPOINT: "" });
delete env.ELECTRON_RUN_AS_NODE;
const launcher = join(output, "launch.cjs");
writeFileSync(launcher, `const { app } = require('electron');\napp.on('browser-window-created', (_event, window) => { window.webContents.setBackgroundThrottling(false); });\nimport(${JSON.stringify(pathToFileURL(join(stage, "electron/main.js")).href)});\n`);
const { _electron } = await import(pathToFileURL(playwright).href);
const proof = { buildId: readFileSync(join(stage, build, "BUILD_ID"), "utf8").trim(), stage, profile,
  actualElectronMain: true, routeMocks: false, providerMocks: false, modelInference: false, copiedUserData: false,
  nativeSourceSelected: false, desktopCaptured: false, clipboardWritten: false, checks: {} };
let app, chrome;
const actions = [], pageErrors = [];
const waitFor = async (condition, label, timeout = 15000) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await condition()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error(`Timed out: ${label}`);
};
try {
  app = await _electron.launch({ executablePath: join(stage, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(profile), env });
  const page = await appWindow(app); page.setDefaultTimeout(20000); await page.emulateMedia({ reducedMotion: "reduce" });
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("request", request => {
    if (new URL(request.url()).pathname === "/api/screen") {
      const body = request.postDataJSON(); if (body?.action) actions.push(body.action);
    }
  });
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  // 2026-12-19, follows the redesign (840a18e8), which moved these controls and left this check as it was. Chrome,
  // Screenshot and Share screen stood as three buttons above the message box. They are rows of the Add source menu in
  // it now (app/SourceMenu.tsx:82-97, mounted by app/ScreenShare.tsx:629-631 into the slot at app/page.tsx:1659). The
  // menu is a popover: closed, it has no row to find, and choosing a row closes it again (SourceMenu.tsx:32, 54-58).
  // So a step that pressed one of the three opens Add source first, with the pointer or the keyboard as the step did.
  const addSource = page.getByRole("button", { name: "Add source", exact: true }), sourceList = page.locator(".rs-source-list");
  const chromeButton = page.getByRole("button", { name: "Chrome", exact: true });
  const snapshot = page.getByRole("button", { name: "Screenshot", exact: true });
  const share = page.getByRole("button", { name: "Share screen", exact: true });
  // Two frames of the app window, or an error where it draws none (the launcher keeps a hidden window drawing).
  const frames = () => page.evaluate(() => new Promise((resolve, reject) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
    setTimeout(() => reject(new Error("The app window drew no frame in 5 seconds")), 5000);
  }));
  const openSources = async (keyboard = false) => {
    if (!keyboard) { await addSource.click(); await sourceList.waitFor(); return; }
    // Two things move focus by themselves and are over before a row is focused by hand, or Enter would land on another
    // control: a dialog closed just before gives focus back to Add source in the next frame (closePicker,
    // ScreenShare.tsx:115-120), and the opened menu moves it to its first row (SourceMenu.tsx:33-39).
    await frames();
    await addSource.focus(); await page.keyboard.press("Enter"); await sourceList.waitFor();
    await waitFor(() => page.evaluate(() => Boolean(document.activeElement?.closest(".rs-source-list"))), "Add source moved focus into its menu");
  };
  const chooseSource = async (row, keyboard = false) => {
    await openSources(keyboard);
    if (keyboard) { await row.focus(); await page.keyboard.press("Enter"); } else await row.click();
  };
  await openSources();
  await chromeButton.waitFor(); await snapshot.waitFor(); await share.waitFor();
  assert.equal(await page.locator("summary").filter({ hasText: /^More options$/ }).count(), 0);
  // The row shows its icon and its name (SourceMenu.tsx:95-97); it was the icon alone.
  assert.equal((await share.innerText()).trim(), "Share screen", "Share screen is an accessible control with its icon and its name");
  assert.equal(await share.locator("svg").count(), 1, "Share screen keeps its icon");
  await page.keyboard.press("Escape"); await share.waitFor({ state: "hidden" });
  const remembered = () => app.evaluate(() => globalThis.__sparkChromeTabs.hasRemembered());
  const idle = () => app.evaluate(() => !globalThis.__sparkChromeTabs.active() && !globalThis.__sparkScreenShare);
  const sourceCount = () => actions.filter(action => action === "sources").length;
  const responseFor = action => page.waitForResponse(response => new URL(response.url()).pathname === "/api/screen" && response.request().postDataJSON()?.action === action);
  let nativeFocusChecked = false;
  const openChrome = async () => {
    const before = sourceCount(), capability = responseFor("chromeCapabilities");
    await chooseSource(chromeButton); assert.equal((await capability).status(), 200);
    const dialog = page.getByRole("dialog", { name: "Chrome browser", exact: true }); await dialog.waitFor();
    assert.equal(sourceCount(), before, "Chrome opening must never enumerate native sources");
    assert.equal(await dialog.getByRole("textbox", { name: "Find a window" }).count(), 0);
    if (!nativeFocusChecked) {
      // Focus only our isolated window briefly. This is a native focus return,
      // with no dispatched DOM event and no access to other applications.
      await page.evaluate(() => { window.__chromeFocusReturns = 0; window.addEventListener("focus", () => { window.__chromeFocusReturns++; }); });
      try {
        await app.evaluate(async ({ BrowserWindow }) => {
          const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith("http"));
          const other = new BrowserWindow({ width: 240, height: 120, show: false, title: "Owned focus test", webPreferences: { sandbox: true, contextIsolation: true } });
          globalThis.__chromePrimaryFocusWindow = other;
          await other.loadURL("about:blank"); BrowserWindow.prototype.showInactive.call(other); other.focus(); other.webContents.focus();
          await new Promise(resolve => setTimeout(resolve, 150));
          BrowserWindow.prototype.showInactive.call(window); window.focus(); window.webContents.focus();
        });
        await page.waitForTimeout(500);
        const nativeFocus = await page.evaluate(() => ({ observed: window.__chromeFocusReturns > 0, visible: document.visibilityState === "visible" }));
        proof.checks.focusReturn = { nativeWindowTransitionAttempted: true, rendererEventObserved: nativeFocus.observed, supplementalDomEvent: !nativeFocus.observed };
        // Some Windows sessions deny foreground activation to automated apps.
        // Preserve that limitation; still exercise the production listener as
        // a supplemental DOM regression instead of claiming a native event.
        if (!nativeFocus.observed) await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await page.waitForTimeout(150);
        assert.equal(sourceCount(), before, "Native focus return to Chrome setup must not enumerate sources");
        nativeFocusChecked = true;
      } finally { await app.evaluate(({ BrowserWindow }) => { globalThis.__chromePrimaryFocusWindow?.destroy(); delete globalThis.__chromePrimaryFocusWindow; BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith("http")).hide(); }); }
    }
    return dialog;
  };
  const beginPair = async () => {
    const dialog = await openChrome(), paired = responseFor("chromePair");
    await dialog.getByRole("button", { name: /^Pair Chrome browser$|^Pair another browser$/ }).click();
    assert.equal((await paired).status(), 200);
    const pairing = page.getByRole("dialog", { name: "Pair Chrome browser", exact: true }); await pairing.waitFor();
    assert.match(await pairing.getByLabel("Chrome pairing code", { exact: true }).innerText(), /^\d+\.[a-f0-9]{32}$/);
    return pairing;
  };
  proof.checks.mainActions = true;
  const pairing = await beginPair(), cancelled = responseFor("chromeCancel");
  await pairing.getByRole("button", { name: "Cancel pairing", exact: true }).click(); assert.equal((await cancelled).status(), 200);
  await pairing.waitFor({ state: "hidden" }); assert.equal(await remembered(), false); assert.equal(await idle(), true);
  proof.checks.realInvitationCancelled = true;

  chrome = await ownedChromePairing(join(output, "chrome"), stage);
  const actualPair = await beginPair();
  await waitFor(() => actualPair.getByLabel("Chrome pairing code", { exact: true }).evaluate(node => node === document.activeElement), "pairing code keyboard focus");
  await actualPair.getByRole("button", { name: "Cancel screen selection", exact: true }).focus();
  await page.keyboard.press("Shift+Tab");
  assert.equal(await actualPair.getByRole("button", { name: "Cancel pairing", exact: true }).evaluate(node => node === document.activeElement), true, "Keyboard focus wraps inside pairing dialog");
  await chrome.pair(await actualPair.getByLabel("Chrome pairing code", { exact: true }).innerText());
  await actualPair.waitFor({ state: "hidden", timeout: 20000 }); await waitFor(remembered, "browser trust recorded");
  // The dialog closed by itself, and the page says by itself that the browser is paired (lib/client/chromePairing.ts,
  // app/ScreenShare.tsx): the owner's decision of 2026-12-19, after the redesign had left it to the Add source menu.
  const confirmation = page.getByText("Chrome paired. Ask about your current page in chat.", { exact: true });
  await confirmation.waitFor();
  assert.equal(await idle(), true, "Browser pairing must not read or share any tab");
  assert.equal(sourceCount(), 0, "Pairing must not enumerate any desktop sources");
  proof.checks.actualBrowserPairing = { passed: true, chrome: chrome.version, extensionUnmodified: chrome.extensionUnmodified, tabCaptureStarted: false };
  const pairedDialog = await openChrome();
  await pairedDialog.getByRole("button", { name: "Forget paired browsers", exact: true }).click();
  assert.equal(await remembered(), true, "Opening confirmation is not forgetting");
  await pairedDialog.getByRole("button", { name: "Keep", exact: true }).click();
  assert.equal(await remembered(), true); assert.equal(actions.includes("chromeForget"), false);
  await pairedDialog.getByRole("button", { name: "Forget paired browsers", exact: true }).click();
  const forget = responseFor("chromeForget"); await pairedDialog.getByRole("button", { name: "Forget", exact: true }).click();
  assert.equal((await forget).status(), 200); await waitFor(async () => !(await remembered()), "explicit Forget removed trust");
  assert.equal(actions.filter(action => action === "chromeForget").length, 1);
  await pairedDialog.getByRole("button", { name: "Cancel screen selection", exact: true }).click();
  assert.equal(await confirmation.count(), 0, "With every browser forgotten the page no longer says that Chrome is paired");
  proof.checks.explicitForgetOnly = true;
  console.log("PASS real invitation cancel, unchanged-extension pairing, Keep and explicit Forget; no tab capture or native source access.");
  await chrome.dispose(); chrome = null;

  assert.equal(actions.includes("capabilities"), false, "Chrome setup must not request model capabilities");
  assert.equal(actions.some(action => ["sources", "restoreWindow", "select", "start", "frame", "chromeCapture"].includes(action)), false);
  proof.checks.chromeWithoutModelOrNativeAccess = true;
  const refused = responseFor("capabilities"); await chooseSource(share, true);
  assert.equal((await refused).status(), 400);
  await page.getByText("Choose a model before sharing the screen.", { exact: true }).waitFor();
  assert.equal(sourceCount(), 0);
  assert.equal(await page.getByRole("button", { name: "Refresh windows", exact: true }).count(), 0, "No refresh bypass after failed capability check");
  const refusedSnapshot = responseFor("capabilities"); await chooseSource(snapshot); assert.equal((await refusedSnapshot).status(), 400);
  assert.equal(sourceCount(), 0); proof.checks.nativeRequiresModel = true;
  // Actual settings persistence, with no real provider, secret, or mocked reply.
  const saved = await page.evaluate(async () => {
    const current = await (await fetch("/api/agent-settings")).json();
    current.connections.endpoints[0].model = "ui-no-inference";
    const response = await fetch("/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...current.settings, revision: current.revision, connections: current.connections }) });
    return { status: response.status, error: (await response.json()).error };
  });
  assert.equal(saved.status, 200, saved.error);
  await page.reload(); await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();

  const sources = responseFor("sources"); await chooseSource(share, true);
  const native = page.getByRole("dialog", { name: "Share a window or monitor", exact: true }); await native.waitFor();
  const nativeResponse = await sources; assert.equal(nativeResponse.status(), 200);
  const metadata = await nativeResponse.json(); assert.ok(Array.isArray(metadata.sources));
  proof.checks.actualNativeEnumeration = { passed: true, sourceCount: metadata.sources.length, sourceNamesRecorded: false, sourceSelected: false };
  await native.getByRole("button", { name: "Cancel screen selection", exact: true }).click(); await native.waitFor({ state: "hidden" });
  assert.equal(await idle(), true); assert.equal(actions.some(action => ["select", "start", "frame", "chromeCapture"].includes(action)), false);
  // Screenshot retains its real chooser. No window is selected and no pixels are captured.
  const screenshotSources = responseFor("sources"); await chooseSource(snapshot);
  const screenshotDialog = page.getByRole("dialog", { name: "Take a screenshot", exact: true }); await screenshotDialog.waitFor();
  assert.equal((await screenshotSources).status(), 200);
  await screenshotDialog.getByRole("button", { name: "Cancel screen selection", exact: true }).click();
  proof.checks.screenshotChooserPreserved = true;

  await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith("http")); window.setMinimumSize(0, 0); window.setContentSize(460, 760); });
  await chooseSource(chromeButton, true);
  const keyboardDialog = page.getByRole("dialog", { name: "Chrome browser", exact: true }); await keyboardDialog.waitFor();
  const beforeKeyboard = sourceCount();
  const bounds = await keyboardDialog.boundingBox(), viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= viewport.width + 1, "Narrow dialog fits horizontally");
  await keyboardDialog.getByRole("button", { name: "Cancel screen selection", exact: true }).focus();
  await page.keyboard.press("Escape"); await keyboardDialog.waitFor({ state: "hidden" });
  assert.equal(sourceCount(), beforeKeyboard);
  // The three have a place only in the open menu, and Add source is what stands in the narrow message box. The menu is
  // placed by its ResizeObserver in the frame after it opens (SourceMenu.tsx:12-27): until then it keeps the place it
  // was last given, which may be one of the wide window.
  await openSources(); await frames();
  for (const control of [addSource, chromeButton, snapshot, share]) {
    const box = await control.boundingBox(); assert.ok(box && box.x >= 0 && box.x + box.width <= viewport.width + 1, "Main action fits narrow window");
  }
  proof.checks.keyboardAndNarrow460 = true;
  assert.equal(await idle(), true); assert.deepEqual(pageErrors, []);
  proof.screenActions = actions; proof.functionalChecksPassed = true;
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
  console.log("PASS no-model native guard, actual native enumeration without selection, Screenshot chooser, keyboard and narrow layout.");
  // Capture only our app after every source list and pairing code is closed. The Add source menu stays open for the
  // picture: it names no window of the desktop, and the three actions the picture used to show are its rows.
  try {
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().startsWith("http"));
      return Promise.race([window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }).then(image => image.toPNG().toString("base64")),
        new Promise((_, reject) => setTimeout(() => reject(new Error("Hidden-window capture timed out")), 8000))]);
    });
    writeFileSync(join(output, "chrome-main-narrow.png"), Buffer.from(png, "base64")); proof.appScreenshotCaptured = true; proof.screenshotMethod = "Electron capturePage";
  } catch {
    proof.nativeScreenshotLimitation = "App-window capturePage did not finish within 8 seconds.";
    try { await page.screenshot({ path: join(output, "chrome-main-narrow.png"), timeout: 8000 }); proof.appScreenshotCaptured = true; proof.screenshotMethod = "Playwright app-page screenshot"; }
    catch { proof.appScreenshotCaptured = false; proof.screenshotLimitation = "Both app-only capture methods timed out; functional assertions already passed."; }
  }
  proof.passed = true; console.log(`PASS actual Chrome primary UI: ${output}`);
} catch (error) { proof.passed = false; proof.error = String(error); proof.pageErrors = pageErrors; throw error; }
finally {
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
  if (chrome) await chrome.dispose();
  if (app) {
    let timer; const closed = await Promise.race([app.close().then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 10000); })]); clearTimeout(timer);
    if (!closed) { proof.forcedOwnedAppExit = true; await app.evaluate(({ app }) => app.exit()).catch(() => {}); }
  }
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
}
