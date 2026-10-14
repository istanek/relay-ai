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
  await page.getByRole("button", { name: "Settings", exact: true }).waitFor();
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
  assert.equal(await page.locator('.pf-history-row:has([aria-current="page"]) .pf-history-delete').isDisabled(), true);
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
  await rows().first().locator(".pf-history-open").click();
  await page.getByText("Waiting for the stop test.", { exact: true }).waitFor();
  const beforeDelete = (await api("/api/conversations")).body.conversations;
  // A rejected delete must retain the chat and display a useful error.
  const failedPath = `**/api/conversations/${beforeDelete[1].id}`;
  await page.route(failedPath, route => route.request().method() === "DELETE"
    ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Fixture delete failed. Try again." }) }) : route.continue());
  await rows().nth(1).locator(".pf-history-delete").click();
  await page.getByText(/Fixture delete failed\. Try again\./).waitFor();
  assert.equal(await rows().count(), 5);
  await page.unroute(failedPath);
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Keep my unsent draft");
  await rows().nth(1).locator(".pf-history-delete").click();
  await page.waitForFunction(() => document.querySelectorAll(".pf-history-row").length === 4);
  assert.equal(await page.getByRole("textbox", { name: "Message", exact: true }).inputValue(), "Keep my unsent draft");
  assert.equal(await rows().first().locator(".pf-history-open").getAttribute("aria-current"), "page");
  assert.ok(!(await api("/api/conversations")).body.conversations.some(chat => chat.id === beforeDelete[1].id));
  await rows().first().locator(".pf-history-delete").click();
  await page.getByRole("heading", { name: "What needs fixing?", exact: true }).waitFor();
  assert.equal(await rows().count(), 3);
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
