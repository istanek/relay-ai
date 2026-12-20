import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, parse, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { appWindow, fakeProvider, reply } from "../tests/helpers.mjs";

// Exercise the real packaged app in a copied folder outside the checkout. All inference is local mock traffic;
// the only command executed prints a fixed marker. Capture only this app's webContents, never the desktop.
const bundle = resolve(process.argv[2] || "");
assert.ok(existsSync(join(bundle, "portable-manifest.json")), "Supply a packaged portable folder.");
const manifest = JSON.parse(readFileSync(join(bundle, "portable-manifest.json"), "utf8"));
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const isolated = mkdtempSync(join(tmpdir(), "spark-portable-proof-"));
const copy = join(isolated, "USB folder with spaces");
cpSync(bundle, copy, { recursive: true });
const readFolder = join(isolated, "Read-only fixture");
mkdirSync(readFolder); writeFileSync(join(readFolder, "fixture.log"), "Portable test log only.\n");
const driveRoot = parse(readFolder).root;
const executable = join(copy, "runtime", "Fixer.exe");
const output = resolve("tests/.tmp", `portable-ui-${manifest.architecture}`);
mkdirSync(output, { recursive: true });
const key = "portable-ui-fixture-secret-only";
let phase = "diagnose", app, page;
const errors = [], observed = [], proof = { architecture: manifest.architecture, copiedOutsideCheckout: true, fixtureOnly: true };
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "portable-fixture" }] }));
  try {
    assert.equal(request.headers.authorization, `Bearer ${key}`);
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Portable diagnostics" }, finish_reason: "stop" }] }));
    assert.equal(body.model, "portable-fixture");
    assert.ok(body.tools.some(tool => tool.function.name === "computer_info"));
    assert.ok(!body.tools.some(tool => ["write_file", "mcp_call", "dispatch_coding_worker", "handoff_to_bot"].includes(tool.function.name)));
    if (phase === "stop") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Waiting for the stop test." } }] })}\n\n`);
      return;
    }
    const lastUser = body.messages.map(message => message.role).lastIndexOf("user");
    const tool = body.messages.slice(lastUser + 1).findLast(message => message.role === "tool");
    if (phase === "screen-snapshot") {
      assert.ok(body.messages[lastUser].content.some(part => part.type === "image_url"));
      observed.push("screen-snapshot");
      return reply(response, { content: "Screen snapshot received." });
    }
    if (phase === "screen-live") {
      assert.ok(body.tools.some(tool => tool.function.name === "view_shared_screen"));
      const screen = body.messages.findLast(message => message.role === "tool" && message.name === "view_shared_screen");
      if (!screen) return reply(response, { calls: [{ name: "view_shared_screen", args: {} }] });
      const value = JSON.parse(screen.content);
      assert.equal(value.source, "Fixer test window");
      assert.ok(Date.now() - value.capturedAt < 15000);
      assert.ok(body.messages.slice(body.messages.indexOf(screen) + 1).some(message => Array.isArray(message.content) && message.content.some(part => part.type === "image_url")));
      observed.push("screen-live");
      return reply(response, { content: "Current shared frame inspected." });
    }
    if (phase === "clipboard-image") {
      const message = body.messages[lastUser];
      assert.ok(Array.isArray(message.content) && message.content.some(part => part.type === "image_url" && part.image_url.url.startsWith("data:image/png;base64,")));
      assert.match(JSON.stringify(body.messages), /write all user-facing prose in Czech/);
      observed.push("clipboard-image");
      return reply(response, { content: "Obrázek dorazil, pokračuji česky." });
    }
    if (phase === "shell-language") {
      assert.match(JSON.stringify(body.messages), /write all user-facing prose in Czech/);
      observed.push("shell-language");
      return reply(response, { content: "Výpis je podklad, odpovídám dál česky." });
    }
    if (phase === "diagnose") {
      assert.ok(!body.tools.some(tool => tool.function.name === "run_command"));
      if (!tool) { observed.push("diagnostic-request"); return reply(response, { calls: [{ name: "computer_info", args: {} }] }); }
      const info = JSON.parse(tool.content);
      assert.equal(info.system.processArchitecture, manifest.architecture);
      assert.equal(info.commands, "disabled");
      observed.push("diagnostic-result");
      return reply(response, { content: "Diagnostics completed from the real computer_info tool. No repairs were made." });
    }
    if (phase === "drive-read") {
      if (!tool) return reply(response, { calls: [{ name: "computer_files", args: {
        folder: 1, path: relative(driveRoot, join(readFolder, "fixture.log")), action: "read",
      } }] });
      const result = JSON.parse(tool.content);
      assert.equal(result.content, "Portable test log only.\n");
      observed.push("drive-root-read");
      return reply(response, { content: "Read the isolated fixture using the granted drive root." });
    }
    if (phase === "denied" || phase === "approved") {
      assert.ok(body.tools.some(tool => tool.function.name === "run_command"));
      if (!tool) { observed.push(`${phase}-request`); return reply(response, { calls: [{ name: "run_command", args: { command: "Write-Output 'FIXER_PORTABLE_OK'" } }] }); }
      assert.equal(phase, "approved", "A rejected command must not continue as approved.");
      assert.match(tool.content, /FIXER_PORTABLE_OK/);
      assert.match(tool.content, /"exitCode":0/);
      observed.push("approved-result");
      return reply(response, { content: "Approved PowerShell command returned FIXER_PORTABLE_OK with exit code 0." });
    }
    throw new Error("Unexpected model request.");
  } catch (error) { errors.push(String(error)); throw error; }
}, { metadata: true });

async function launch() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  Object.assign(env, { SPARK_CHAT_PROFILE: join(isolated, "wrong-profile"), LLM_ENDPOINTS: "wrong", LLM_WRONG_KEY: "inherited-fixture-must-not-arrive", LLM_WRONG_URL: "http://127.0.0.1:1/v1", TYPESAFE_ENABLED: "true" });
  // No portable flags: packaged marker must also protect a direct executable launch.
  delete env.SPARK_PORTABLE_FIXER; delete env.SPARK_PORTABLE_ROOT;
  app = await _electron.launch({ executablePath: executable, env, cwd: isolated, timeout: 60000 });
  page = await appWindow(app);
  page.on("pageerror", error => errors.push(String(error)));
  await page.waitForURL("**/portable");
  await page.locator('.pf-header [aria-label="Settings"]').waitFor();
  assert.equal(await page.title(), "Fixer");
  const branding = await app.evaluate(({ app, BrowserWindow }) => ({ name: app.getName(),
    title: BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes("/portable"))?.getTitle() }));
  assert.deepEqual(branding, { name: "Fixer", title: "Fixer" });
  proof.fixerBranding = true;
  if (!proof.fixerSplash) {
    const splash = await app.evaluate(async ({ app, BrowserWindow }) => {
      const window = new BrowserWindow({ width: 460, height: 260, show: false, frame: false,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
      try {
        await window.loadFile(`${app.getAppPath()}/electron/splash.html`, { query: { portable: "1" } });
        await window.webContents.executeJavaScript("window.sparkSplash?.ready ?? true");
        await window.webContents.executeJavaScript(`(async () => {
          await document.querySelector('#fixer-icon').decode();
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        })()`);
        const state = await window.webContents.executeJavaScript(`({ title: document.title,
          heading: document.querySelector('h1').textContent,
          icon: document.querySelector('#fixer-icon').naturalWidth > 0,
          oldMarkHidden: getComputedStyle(document.querySelector('.mark svg')).display === 'none' })`);
        return { state, png: (await window.webContents.capturePage()).toPNG().toString("base64") };
      } finally { window.destroy(); }
    });
    assert.deepEqual(splash.state, { title: "Fixer", heading: "Fixer", icon: true, oldMarkHidden: true });
    writeFileSync(join(output, "fixer-splash.png"), Buffer.from(splash.png, "base64"));
    proof.fixerSplash = true;
  }
  const identity = (await api("/api/portable")).body.bot;
  assert.match(identity.avatarImage, /^data:image\/png;base64,/);
  assert.equal(await page.locator(".pf-brand img").count(), 1);
  proof.fixerAvatar = true;
  const state = await app.evaluate(({ app }) => ({ profile: app.getPath("userData"), keyAbsent: !process.env.LLM_WRONG_KEY, mode: process.env.SPARK_PORTABLE_FIXER, arch: process.arch }));
  assert.equal(state.profile, join(copy, "profile")); assert.equal(state.keyAbsent, true); assert.equal(state.mode, "1");
  assert.equal(state.arch, manifest.architecture);
  assert.equal(existsSync(join(isolated, "wrong-profile")), false);
}
const dialog = () => page.getByRole("dialog", { name: "Connection & access" });
// The redesigned Fixer puts idle sharing actions in Add source and makes history a dialog at portable sizes.
async function chooseSource(name) {
  await page.getByRole("button", { name: "Add source", exact: true }).click();
  await page.getByRole("button", { name, exact: true }).click();
}
async function openHistory() {
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByRole("dialog", { name: "Chat history" }).waitFor();
}
async function api(path, options) {
  return page.evaluate(async ({ path, options }) => { const response = await fetch(path, options); return { status: response.status, body: await response.json() }; }, { path, options });
}
async function capture(name) {
  const png = await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().includes("/portable"));
    return (await window.webContents.capturePage()).toPNG().toString("base64");
  });
  writeFileSync(join(output, `${name}.png`), Buffer.from(png, "base64"));
}
async function send(text) {
  await page.locator(".pf-new-chat").click();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
}
async function idle() { await page.getByRole("button", { name: "Stop run", exact: true }).waitFor({ state: "hidden", timeout: 45000 }); }
function assertNoSavedKey(root) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) assertNoSavedKey(path);
    else assert.equal(readFileSync(path).includes(Buffer.from(key)), false, `Key leaked into ${entry.name}`);
  }
}
try {
  await launch();
  await dialog().waitFor();
  await capture("setup");
  await dialog().getByRole("button", { name: /Import connection from Relay AI/ }).click();
  await dialog().getByRole("button", { name: "Choose encrypted connection file" }).waitFor();
  await dialog().getByRole("button", { name: "Back" }).click();
  await dialog().getByRole("button", { name: /Connect manually/ }).click();
  await dialog().getByLabel("Base URL", { exact: true }).fill(provider.url);
  await dialog().getByLabel("Model", { exact: true }).fill("portable-fixture");
  await dialog().getByLabel("API key", { exact: false }).fill(key);
  await dialog().getByRole("button", { name: "Save settings", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  await capture("ready");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes("/portable")).setSize(420, 520));
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, "The minimum window must not overflow horizontally.");
  await capture("compact");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes("/portable")).setSize(620, 780));
  for (const path of ["/api/bots", "/api/agent-settings", "/api/workspace", "/api/accounts", "/api/integrations", "/api/tasks"]) assert.equal((await api(path)).status, 404, path);
  assert.equal(JSON.stringify((await api("/api/portable")).body).includes(key), false);
  await send("Diagnose this computer without running a command.");
  await page.getByText("Diagnostics completed from the real computer_info tool. No repairs were made.", { exact: true }).waitFor({ timeout: 45000 });
  await idle();
  phase = "clipboard-image";
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Můžeš mi prosím vysvětlit tuhle chybu?");
  await page.getByRole("textbox", { name: "Message", exact: true }).evaluate((node, png) => {
    const data = new DataTransfer();
    const bytes = Uint8Array.from(atob(png), char => char.charCodeAt(0));
    data.items.add(new File([bytes], "image.png", { type: "image/png" }));
    node.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, readFileSync(resolve("build/fixer-icon.png")).toString("base64"));
  await page.locator(".pf-pending img").waitFor();
  await page.waitForFunction(() => document.querySelector(".pf-pending img")?.naturalWidth > 0);
  await capture("clipboard-staged");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("Obrázek dorazil, pokračuji česky.", { exact: true }).waitFor({ timeout: 45000 });
  await idle();
  await page.reload();
  await page.locator(".pf-user .pf-images img").waitFor();
  phase = "shell-language";
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("PS C:\\Users\\fixture> python --version\npython : The term 'python' is not recognized as the name of a cmdlet, function, script file, or operable program.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByText("Výpis je podklad, odpovídám dál česky.", { exact: true }).waitFor({ timeout: 45000 });
  await idle();
  proof.clipboardImage = { syntheticPaste: true, realUploadAndModelPayload: true, persistedAfterReload: true };
  proof.shellLanguage = "Czech reminder retained after English terminal output; mock model";
  // Exercise the packaged native permission handlers before substituting video.
  // Supply metadata only and deliberately return no streams after authorization:
  // this reaches Chromium's real getDisplayMedia path without capturing pixels.
  await app.evaluate(({ BrowserWindow, desktopCapturer }) => {
    desktopCapturer.getSources = async () => [{ id: 'window:fixture-only', name: 'Native permission fixture' }];
    const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().includes('/portable'));
    const picker = globalThis.__sparkScreenPicker;
    globalThis.__nativeScreenGrants = [];
    window.webContents.session.setDisplayMediaRequestHandler((request, callback) => {
      picker.handle(request, streams => {
        globalThis.__nativeScreenGrants.push(Boolean(streams?.video));
        callback({});
      });
    });
  });
  for (const mode of ['Screenshot', 'Share screen']) {
    await chooseSource(mode);
    await page.getByRole('button', { name: /Native permission fixture/ }).waitFor();
    const stopped = page.waitForResponse(response => response.url().endsWith('/api/screen') && response.request().postDataJSON()?.action === 'stop');
    await page.getByRole('button', { name: /Native permission fixture/ }).click();
    await stopped;
  }
  assert.deepEqual(await app.evaluate(() => globalThis.__nativeScreenGrants), [true, true]);
  proof.nativeScreenPermission = { screenshotAuthorized: true, sharingAuthorized: true, streamsDeliberatelyDeniedBeforeCapture: true };
  // Only capturePage on Fixer's own surface. The OS source list and video stream
  // are replaced in this isolated test; never enumerate or capture the desktop.
  const ownSurface = await app.evaluate(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(item => item.webContents.getURL().includes('/portable'));
    let active = false;
    globalThis.__sparkScreenPicker = { sources: async () => [{ id: 'window:test-only', name: 'Fixer test window' }], select: () => { active = true; }, active: () => active, reset: () => { active = false; globalThis.__sparkScreenStop?.(); } };
    return (await window.webContents.capturePage()).toDataURL();
  });
  await page.evaluate(async data => {
    const image = new Image(); image.src = data; await image.decode();
    window.__screenTracks = [];
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement('canvas'); canvas.width = 620; canvas.height = 780;
      canvas.getContext('2d').drawImage(image, 0, 0, 620, 780);
      const stream = canvas.captureStream(2);
      // A real Windows capture can resolve play() while its first frame is muted.
      const unmuteAt = performance.now() + 600;
      stream.getVideoTracks().forEach(track => Object.defineProperty(track, 'muted', { get: () => performance.now() < unmuteAt }));
      const timer = setInterval(() => canvas.getContext('2d').drawImage(image, 0, 0, 620, 780), 500);
      stream.getTracks().forEach(track => { const stop = track.stop.bind(track); track.stop = () => { clearInterval(timer); stop(); }; window.__screenTracks.push(track); });
      return stream;
    };
  }, ownSurface);
  await chooseSource('Screenshot');
  await page.getByRole('button', { name: 'Cancel screen selection' }).click();
  assert.equal(await page.evaluate(() => window.__screenTracks.length), 0);
  phase = 'screen-snapshot';
  await chooseSource('Screenshot');
  await page.getByRole('button', { name: /Fixer test window/ }).click();
  await page.locator('.pf-pending img').waitFor();
  assert.equal(await page.evaluate(() => window.__screenTracks.every(track => track.readyState === 'ended')), true);
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Explain this screenshot.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await page.getByText('Screen snapshot received.', { exact: true }).waitFor({ timeout: 45000 }); await idle();
  phase = 'screen-live';
  await chooseSource('Share screen');
  await page.getByRole('button', { name: /Fixer test window/ }).click();
  await page.getByRole('button', { name: 'Sharing details' }).click();
  await page.locator('.rs-screen-preview').waitFor();
  await capture('screen-sharing');
  await page.getByRole('button', { name: 'Close details' }).click();
  assert.equal(await page.getByRole('button', { name: 'Stop sharing', exact: true }).isVisible(), true);
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Inspect the currently shared screen.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await page.getByText('Current shared frame inspected.', { exact: true }).waitFor({ timeout: 45000 }); await idle();
  const firstFrameTime = await app.evaluate(() => globalThis.__sparkScreenShare.updated);
  // Wait for the next completed refresh, allowing native/CI scheduling overhead.
  // A fixed 3.3-second sleep races the three-second timer plus JPEG/HTTP work.
  await page.waitForResponse(response => response.ok() && response.url().endsWith('/api/screen') && response.request().postDataJSON()?.action === 'frame', { timeout: 10000 });
  assert.ok(await app.evaluate((_electron, time) => globalThis.__sparkScreenShare.updated > time, firstFrameTime));
  const screenStopped = page.waitForResponse(response => response.url().endsWith('/api/screen') && response.request().postDataJSON()?.action === 'stop');
  await page.getByRole('button', { name: 'Stop sharing', exact: true }).click();
  await screenStopped;
  await page.locator('.rs-screen-preview').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.__screenTracks.every(track => track.readyState === 'ended')), true);
  assert.equal(await app.evaluate(() => Boolean(globalThis.__sparkScreenShare)), false);
  await chooseSource('Share screen');
  await page.getByRole('button', { name: /Fixer test window/ }).click();
  await page.getByRole('button', { name: 'Sharing details' }).click();
  await page.locator('.rs-screen-preview').waitFor();
  const endedStop = page.waitForResponse(response => response.url().endsWith('/api/screen') && response.request().postDataJSON()?.action === 'stop');
  await page.evaluate(() => window.__screenTracks.at(-1).dispatchEvent(new Event('ended')));
  await endedStop;
  await page.locator('.rs-screen-preview').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => window.__screenTracks.every(track => track.readyState === 'ended')), true);
  proof.screenSharing = { fixtureVideoOnly: true, ownSurfaceCaptureOnly: true, cancelWithoutCapture: true, snapshotStoppedBeforeSend: observed.includes('screen-snapshot'), freshToolImageReceived: observed.includes('screen-live'), refreshes: true, sourceEndedStopsSharing: true, stoppedAndCleared: true };
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await dialog().getByLabel("Allow repair commands", { exact: true }).check();
  // Exercise the native bridge and real folder validation; only the OS dialog response is mocked.
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, readFolder);
  await dialog().getByRole("button", { name: "Add folder", exact: true }).click();
  await dialog().getByRole("textbox", { name: "Read-only folder 1", exact: true }).waitFor();
  await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, driveRoot);
  await dialog().getByRole("button", { name: "Add folder", exact: true }).click();
  await dialog().getByRole("textbox", { name: "Read-only folder 2", exact: true }).waitFor();
  await dialog().getByRole("button", { name: "Save settings", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  assert.equal((await api("/api/portable")).body.bot.computerAccess.readFolders.length, 2);
  proof.folderPicker = "Real API/native bridge; OS dialog result mocked";
  phase = "drive-read";
  await send("Read only the isolated fixture file under the allowed drive root.");
  await page.getByText("Read the isolated fixture using the granted drive root.", { exact: true }).waitFor({ timeout: 45000 });
  await idle();
  proof.driveRoot = { selected: true, fixtureRead: observed.includes("drive-root-read"), systemFilesRead: false };
  phase = "denied";
  await send("Print the portable test marker; I will decline this attempt.");
  const approval = page.getByRole("region", { name: "Action approval", exact: true });
  await approval.waitFor({ timeout: 45000 });
  await approval.getByText("Write-Output 'FIXER_PORTABLE_OK'", { exact: true }).waitFor();
  await capture("approval");
  await approval.getByRole("button", { name: "Deny", exact: true }).click();
  await idle();
  assert.equal(observed.includes("approved-result"), false);
  phase = "approved";
  await send("Print the portable test marker; I will approve this attempt.");
  await approval.waitFor({ timeout: 45000 });
  await approval.getByRole("button", { name: "Approve once", exact: true }).click();
  await page.getByText("Approved PowerShell command returned FIXER_PORTABLE_OK with exit code 0.", { exact: true }).waitFor({ timeout: 45000 });
  await idle(); await capture("result");
  await page.reload();
  await page.getByText("Approved PowerShell command returned FIXER_PORTABLE_OK with exit code 0.", { exact: true }).waitFor();
  const history = (await api("/api/conversations")).body.conversations;
  assert.equal(history.length, 4);
  phase = "stop";
  await send("Keep this response open until I stop it.");
  await page.getByText("Waiting for the stop test.", { exact: true }).waitFor({ timeout: 45000 });
  await openHistory();
  assert.equal(await page.locator('.pf-history-row:has([aria-current="page"]) .pf-history-delete').isDisabled(), true);
  await page.getByRole("dialog", { name: "Chat history" }).getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Stop run", exact: true }).click();
  await idle();
  const stopped = (await api("/api/conversations")).body.conversations;
  assert.equal(stopped[0].lastRunStatus, "stopped"); proof.stop = true;
  await app.close(); app = undefined;
  assertNoSavedKey(join(copy, "profile"));
  await launch();
  await page.getByText("Waiting for the stop test.", { exact: true }).waitFor();
  assert.equal((await api("/api/conversations")).body.conversations.length, 5);
  const restarted = await api("/api/portable");
  assert.equal(restarted.body.connection.baseUrl, provider.url);
  assert.equal(restarted.body.connection.hasKey, false);
  assert.deepEqual(restarted.body.bot.computerAccess, { commands: "disabled", readFolders: [] });
  // A delayed startup history fetch must not override the user's New chat selection.
  let releaseHistory, historyArrived;
  const historyGate = new Promise(resolve => { releaseHistory = resolve; });
  const historyStarted = new Promise(resolve => { historyArrived = resolve; });
  const loadedChats = [];
  const trackChat = request => { if (/\/api\/conversations\/[^/]+$/.test(new URL(request.url()).pathname)) loadedChats.push(request.url()); };
  page.on("request", trackChat);
  await page.route("**/api/conversations", async route => { historyArrived(); await historyGate; await route.continue(); });
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await historyStarted;
    await page.locator(".pf-new-chat").click();
    releaseHistory();
    await page.waitForFunction(() => document.querySelectorAll(".pf-history-row").length === 5);
    assert.equal(loadedChats.length, 0, "Startup must not open an older chat after New chat was selected.");
    assert.equal(await page.getByRole("heading", { name: "What needs fixing?", exact: true }).isVisible(), true);
    proof.startupNavigation = true;
  } finally { releaseHistory(); await page.unroute("**/api/conversations"); page.off("request", trackChat); }
  const rows = () => page.locator(".pf-history-row");
  await openHistory();
  await rows().first().locator(".pf-history-open").click();
  await page.getByText("Waiting for the stop test.", { exact: true }).waitFor();
  const beforeDelete = (await api("/api/conversations")).body.conversations;
  // A rejected delete must retain the chat and display a useful error.
  const failedPath = `**/api/conversations/${beforeDelete[1].id}`;
  await page.route(failedPath, route => route.request().method() === "DELETE"
    ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Fixture delete failed. Try again." }) }) : route.continue());
  // A deleted chat waits ten seconds for Undo (lib/storage/undoableDelete.ts); Delete now in its toast sends it at once.
  const deleteNow = () => page.getByRole("button", { name: "Delete now", exact: true }).click();
  await openHistory();
  await rows().nth(1).locator(".pf-history-delete").click(); await deleteNow();
  await page.getByText(/Fixture delete failed\. Try again\./).waitFor();
  assert.equal(await rows().count(), 5);
  await page.unroute(failedPath);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Keep my unsent draft");
  await openHistory();
  await rows().nth(1).locator(".pf-history-delete").click(); await deleteNow();
  await page.waitForFunction(() => document.querySelectorAll(".pf-history-row").length === 4);
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), "Keep my unsent draft");
  assert.equal(await rows().first().locator(".pf-history-open").getAttribute("aria-current"), "page");
  for (let tries = 0; tries < 50 && (await api("/api/conversations")).body.conversations.some(chat => chat.id === beforeDelete[1].id); tries++) await page.waitForTimeout(100);
  assert.ok(!(await api("/api/conversations")).body.conversations.some(chat => chat.id === beforeDelete[1].id));
  await openHistory();
  await rows().first().locator(".pf-history-delete").click(); await deleteNow();
  await page.getByRole("heading", { name: "What needs fixing?", exact: true }).waitFor();
  assert.equal(await rows().count(), 3);
  for (let tries = 0; tries < 50 && (await api("/api/conversations")).body.conversations.some(chat => chat.id === beforeDelete[0].id); tries++) await page.waitForTimeout(100);
  await capture("chat-deletion");
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll(".pf-history-row").length === 3);
  const remaining = (await api("/api/conversations")).body.conversations;
  assert.ok(!remaining.some(chat => beforeDelete.slice(0, 2).some(deleted => deleted.id === chat.id)));
  proof.chatDeletion = { failedDeleteRetained: true, backgroundDraftPreserved: true, selectedCleared: true,
    deletedChatsStayDeletedAfterReload: true, runningChatProtected: true };
  proof.restart = { retainedHistory: true, retainedConnection: true, keyCleared: true, grantsReset: true };
  proof.diagnostics = observed.includes("diagnostic-result"); proof.command = observed.includes("approved-result");
  proof.deniedAttempt = observed.includes("denied-request"); proof.surfaceCaptureOnly = true;
  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
  console.log(`PASS portable packaged ${manifest.architecture}: diagnostics, denied/approved command, restart, isolation, no saved key.`);
} catch (error) {
  if (app && page && !page.isClosed()) {
    await capture("failure").catch(() => {});
    writeFileSync(join(output, "failure.txt"), await page.locator("body").innerText().catch(() => "Page unavailable"));
  }
  throw error;
} finally {
  await app?.close().catch(() => {}); await provider.close();
  // Keep the isolated proof copy for inspection; never remove an arbitrary passed bundle.
  console.log(`Isolated proof copy: ${isolated}`);
  if (errors.length) console.error(errors.join("\n"));
}
