import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import electronPath from "electron";
import { _electron } from "playwright";
import { appWindow, tempWorkspace, launchFolder, fakeProvider, reply } from "./helpers.mjs";

// A saved, completed chat in a disposable profile. No real model or user data.
const root = dirname(dirname(fileURLToPath(import.meta.url))), build = process.env.SPARK_BUILD_DIR;
if (!build) throw new Error("Set SPARK_BUILD_DIR to the production build to verify.");
const temp = tempWorkspace(), output = join(root, "tests/.tmp/ui-chat-export");
mkdirSync(output, { recursive: true });
const model = "Qwen3.6-35B-A3B-UD-Q4_K_M", generationRequests = [];
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") {
    if (request.url.endsWith("/models")) response.end(JSON.stringify({ data: [{ id: model }] }));
    else { response.writeHead(404); response.end("Fixture metadata unavailable"); }
    return;
  }
  generationRequests.push(body); reply(response, { content: "No task should be sent by this fixture." });
}, { metadata: true });
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|AGENT_|OLLAMA_|TYPESAFE_|SEARCH_|IMAGE_GENERATOR_|REDUCER_|OBSIDIAN_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { NODE_ENV: "production", SPARK_DEFAULT_TEAM: "bundled", SPARK_BUILD_DIR: build,
  SPARK_CHAT_PROFILE: join(temp.path, "profile"), SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"),
  SPARK_AGENT_HOME: join(temp.path, "agent"), SPARK_LOG_DIR: join(temp.path, "logs"), AGENT_WORKSPACE: join(temp.path, "workspace"),
  OLLAMA_LAN_DISCOVERY: "false", LLAMA_MODEL_DIRS: join(temp.path, "no-models"), LLAMA_PORT: new URL(provider.url).port,
  LLM_ENDPOINTS: "fixture", LLM_FIXTURE_URL: provider.url, LLM_FIXTURE_TYPE: "openai", LLM_FIXTURE_LABEL: "Local · llama.cpp", LLM_MODEL: model,
  AGENT_AUTO_LEARN: "false", TYPESAFE_ENABLED: "false", SPARK_MCP_HIDDEN: "*", SPARK_MCP_SERVERS: "" });
const launcher = join(temp.path, "launch.cjs");
writeFileSync(launcher, `const {app}=require('electron');app.on('browser-window-created',(_event,w)=>{w.show=()=>{};w.showInactive=()=>{};w.webContents.setBackgroundThrottling(false);});import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
let app;
const errors = [], checks = [], taskRequests = [];
try {
  const seed = `
    import { mkdirSync } from 'node:fs';
    import { addMessage, closeDb, createConversation, finishRun, setSetting } from ${JSON.stringify(pathToFileURL(join(root, "lib/db.ts")).href)};
    import { beginRun } from ${JSON.stringify(pathToFileURL(join(root, "lib/runs.ts")).href)};
    import { getBot, saveBot } from ${JSON.stringify(pathToFileURL(join(root, "lib/bots.ts")).href)};
    mkdirSync(process.env.AGENT_WORKSPACE, { recursive: true });
    setSetting('ui.preferences', JSON.stringify({ theme: 'black' }));
    saveBot({ ...getBot('spark'), endpoint: 'fixture', model: process.env.LLM_MODEL });
    const chat = createConversation('Completed export fixture', 'spark');
    const entry = beginRun(chat.id, process.env.AGENT_WORKSPACE, 'fixture', process.env.LLM_MODEL);
    addMessage(chat.id, 'user', 'Keep the completed fixture result.', { runId: entry.run.id });
    addMessage(chat.id, 'assistant', 'The saved result is ready to export.', { runId: entry.run.id,
      botSnapshot: JSON.stringify({ id: 'mia', name: 'Mia' }), reasoning: 'PRIVATE REASONING' });
    addMessage(chat.id, 'tool', 'PRIVATE TOOL PAYLOAD', { runId: entry.run.id });
    finishRun(entry.run.id, 'completed'); entry.dispose();
    console.log(JSON.stringify({ chatId: chat.id })); closeDb();
  `;
  const fixture = JSON.parse(execFileSync(process.execPath, ["--experimental-strip-types", "--import", pathToFileURL(join(root, "tests/register.mjs")).href,
    "--input-type=module", "-e", seed], { cwd: temp.path, env, windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
  app = await _electron.launch({ executablePath: electronPath, args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  const appWindowInMain = "http";
  await app.evaluate(({ BrowserWindow }, prefix) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith(prefix)).setContentSize(960, 820), appWindowInMain);
  const capture = async name => {
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http"));
      await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
    });
    await page.waitForTimeout(250);
    const png = await app.evaluate(async ({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http"));
      return (await window.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64");
    });
    writeFileSync(join(output, name), Buffer.from(png, "base64"));
  };
  page.on("request", request => {
    if (request.method() !== "POST") return;
    const path = new URL(request.url()).pathname;
    if (path === "/api/chat/queue" && request.postDataJSON()?.action === "claim") return;
    if (/^\/api\/(?:chat(?:\/|$)|bots\/suggest$|conversations$)/.test(path)) taskRequests.push(request.url());
  });
  await page.locator(`.sp-rail-row[data-conversation-id="${fixture.chatId}"] button.sp-rail-item`).click();
  await page.getByText("The saved result is ready to export.", { exact: true }).waitFor();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "black");
  assert.match(await page.getByRole("button", { name: "Model", exact: true }).innerText(), /Qwen3\.6-35B-A3B-UD-Q4_K_M/);
  const draft = page.getByRole("textbox", { name: "Message", exact: true });
  await draft.fill("Keep this unsent draft while exporting.");
  const exportButton = page.getByRole("button", { name: "Export chat", exact: true });
  const dialog = page.getByRole("dialog", { name: "Export chat", exact: true });
  await exportButton.click(); await dialog.waitFor();
  const downloadButton = dialog.getByRole("button", { name: "Download Markdown", exact: true });
  assert.equal(await page.evaluate(() => document.querySelector(".sp-chat-export-dialog")?.contains(document.activeElement)), true);
  await dialog.getByRole("button", { name: "Export to Obsidian", exact: true }).click();
  const vaultError = dialog.getByRole("alert").filter({ hasText: "Choose your vault" });
  await vaultError.waitFor();
  const noOverflow = async () => assert.equal(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true, "export text stays inside the dialog");
  await noOverflow();
  assert.equal(await page.locator(".sp-topbar > .sp-export-result, .sp-header-actions > .sp-export-result").count(), 0);
  await capture("no-vault.png");
  await page.keyboard.press("Escape"); await dialog.waitFor({ state: "hidden" });
  assert.equal(await exportButton.evaluate(element => element === document.activeElement), true);
  assert.equal(await draft.inputValue(), "Keep this unsent draft while exporting.");
  checks.push("missing Obsidian vault has readable dialog feedback, Escape restores focus and preserves the draft");

  await app.evaluate(({ BrowserWindow }) => {
    globalThis.chatExportDownloadCount = 0;
    const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http"));
    window.webContents.session.on("will-download", () => { globalThis.chatExportDownloadCount++; });
  });
  let releaseStalled, finishedStalled, enteredStalled;
  const gate = new Promise(resolve => { releaseStalled = resolve; });
  const stalledDone = new Promise(resolve => { finishedStalled = resolve; });
  const stalledEntered = new Promise(resolve => { enteredStalled = resolve; });
  await page.route(`**/api/conversations/${fixture.chatId}/export`, async route => {
    enteredStalled();
    await gate;
    try { await route.fulfill({ status: 200, contentType: "text/markdown", body: "Cancelled export must not download." }); }
    catch { /* The client aborted this request when Escape closed the dialog. */ }
    finally { finishedStalled(); }
  });
  await exportButton.click(); await downloadButton.click();
  await dialog.getByRole("button", { name: "Preparing…", exact: true }).waitFor();
  await stalledEntered;
  await page.keyboard.press("Escape"); await dialog.waitFor({ state: "hidden" });
  releaseStalled(); await stalledDone;
  await page.unroute(`**/api/conversations/${fixture.chatId}/export`);
  await exportButton.click(); await downloadButton.waitFor();
  assert.equal(await downloadButton.isEnabled(), true);
  assert.equal(await app.evaluate(() => globalThis.chatExportDownloadCount), 0);
  assert.equal(await draft.inputValue(), "Keep this unsent draft while exporting.");
  checks.push("Escape cancels a stalled export; its delayed response cannot download and a retry stays available");

  const longError = "Download failed for " + "long-export-detail-".repeat(45) + ". Retry is available.";
  await page.route(`**/api/conversations/${fixture.chatId}/export`, route => route.fulfill({ status: 503, json: { error: longError } }));
  await downloadButton.click();
  await dialog.getByRole("alert").filter({ hasText: longError }).waitFor();
  await noOverflow(); assert.equal(await downloadButton.isEnabled(), true);
  await capture("download-error.png");
  // At the narrow desktop width from the report, neither the error nor the
  // long local model name pushes the export action out of the viewport.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http")).setContentSize(780, 820));
  await noOverflow();
  assert.equal(await exportButton.evaluate(element => { const rect = element.getBoundingClientRect(); return rect.left >= 0 && rect.right <= innerWidth; }), true);
  await capture("download-error-narrow.png");
  await page.unroute(`**/api/conversations/${fixture.chatId}/export`);
  const destination = join(temp.path, "downloaded-chat.md");
  await app.evaluate(({ BrowserWindow }, path) => {
    globalThis.chatExportDownload = "waiting";
    const window = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http"));
    window.webContents.session.once("will-download", (_event, item) => {
      item.setSavePath(path);
      item.once("done", (_event, state) => { globalThis.chatExportDownload = state; });
    });
  }, destination);
  await downloadButton.click();
  const deadline = Date.now() + 15000;
  let state;
  while (Date.now() < deadline) {
    state = await app.evaluate(() => globalThis.chatExportDownload);
    if (state !== "waiting") break;
    await page.waitForTimeout(100);
  }
  assert.equal(state, "completed", "Electron writes the real Markdown download");
  const markdown = readFileSync(destination, "utf8");
  assert.match(markdown, /Keep the completed fixture result\./);
  assert.match(markdown, /The saved result is ready to export\./); assert.match(markdown, /## Mia ·/);
  assert.ok(!markdown.includes("PRIVATE"));
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await exportButton.evaluate(element => element === document.activeElement), true);
  assert.equal(await draft.inputValue(), "Keep this unsent draft while exporting.");
  await capture("downloaded.png");
  checks.push("long export errors wrap at desktop widths and retry creates a real Markdown download without a vault");
  await exportButton.click(); await dialog.getByRole("button", { name: "Close export", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await draft.inputValue(), "Keep this unsent draft while exporting.");
  assert.deepEqual(errors, []); assert.deepEqual(taskRequests, []); assert.equal(generationRequests.length, 0);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ passed: true, checks, errors, taskRequests: taskRequests.length, modelRequests: generationRequests.length, personalProfileUsed: false }, null, 2));
  console.log("PASS " + checks.join("; "));
} catch (error) {
  if (app) { const page = await appWindow(app); writeFileSync(join(output, "failure.txt"), await page.locator("body").innerText().catch(() => "")); }
  throw error;
} finally {
  if (app) await app.close();
  await provider.close(); temp.cleanup();
}
