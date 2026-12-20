import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync, copyFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, resolve, relative, isAbsolute } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import sharp from "sharp";
import { desktopApiFetch } from "./desktop-api.mjs";
import { appWindow, buildDirectory, launchFolder } from "../tests/helpers.mjs";

// Real main.js/server/UI, with no provider configured and no response stubs.
// This verifies local interactions only; it is not model/service validation.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
assert.equal(existsSync(join(root, ".env.local")), false, "Use a checkout without a provider fallback file");
const output = join(root, "tests/.tmp", `real-local-ui-${Date.now()}`), profile = join(output, "profile"), workspace = join(output, "workspace");
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
let sourceDb, sourceDbHash;
if (process.env.SPARK_REAL_HISTORY_DB) {
  sourceDb = resolve(process.env.SPARK_REAL_HISTORY_DB);
  const rel = relative(join(root, "tests/.tmp"), sourceDb);
  assert.ok(rel && !rel.startsWith("..") && !isAbsolute(rel), "Only the authorized isolated test history may be copied");
  assert.equal(existsSync(sourceDb + "-wal"), false, "Wait until the source test database is closed and checkpointed");
  sourceDbHash = createHash("sha256").update(readFileSync(sourceDb)).digest("hex");
  copyFileSync(sourceDb, join(profile, "spark-chat.db"));
}
const env = { ...process.env };
for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
Object.assign(env, { NODE_ENV: "production", SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, "spark-chat.db"), SPARK_CHAT_CONFIG_FILE: join(profile, "config.env"), SPARK_AGENT_HOME: join(profile, "agent"), AGENT_WORKSPACE: workspace,
  SPARK_BUILD_DIR: buildDirectory(root, ".next-handoff"), SPARK_TEAM_VIEW_ON_TASK: "open", AGENT_AUTO_LEARN: "false", OLLAMA_LAN_DISCOVERY: "false", LLAMA_MODEL_DIRS: join(output, "no-models"), LLM_ENDPOINTS: "unconfigured", LLM_UNCONFIGURED_URL: "http://127.0.0.1:9/v1", LLM_UNCONFIGURED_TYPE: "openai", IMAGE_GENERATOR_ENDPOINT: "" });
delete env.ELECTRON_RUN_AS_NODE;
const launcher = join(output, "launch-real-app.cjs");
writeFileSync(launcher, `const { app } = require('electron');\napp.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); });\nimport(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});\n`);
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const proof = { application: "electron/main.js", sourceVersion: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version, buildDirectory: env.SPARK_BUILD_DIR, mockedResponses: false, providerRequests: false, userConfigCopied: false, profile, workspace, checks: {} }, errors = [];
let app;
try {
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env });
  const page = await appWindow(app); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  const input = page.getByRole("textbox", { name: "Message", exact: true }); await input.waitFor();
  const base = new URL(page.url()).origin;
  const fetch = await desktopApiFetch(app, base);
  const capture = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); });
    await page.waitForTimeout(100);
    const image = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(image, "base64"));
  };
  if (process.env.SPARK_NATIVE_PASTE_EXISTING === "1") {
    // Exercise the native clipboard without replacing or attempting to restore
    // OLE/private formats. Never send clipboard content to a model or screenshot it.
    // Electron 44 removed availableFormats; has() is now asynchronous and can
    // inspect MIME availability without reading payloads or writing any format.
    const hasImage = await app.evaluate(async ({ clipboard }) => (await Promise.all(["image/png", "image/jpeg", "image/bmp", "image/webp"].map(format => clipboard.has(format)))).some(Boolean));
    if (hasImage) {
      await input.fill("Native paste draft."); await input.focus();
      const pasted = page.waitForResponse(response => response.url().endsWith("/api/upload") && response.request().method() === "POST", { timeout: 15000 });
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.paste());
      const response = await pasted; assert.equal(response.status(), 200);
      const value = await response.json(); assert.ok(value.attachments.some(item => item.kind === "image"));
      assert.ok((await input.inputValue()).includes("Native paste draft."));
      for (const attachment of value.attachments) await page.getByRole("button", { name: `Remove ${attachment.name}`, exact: true }).click();
      await input.fill("");
      proof.checks.nativeClipboardPaste = { passed: true, nativeCommand: "webContents.paste", physicalKeyboardUsed: false, clipboardWritten: false, providerRequests: false };
    } else proof.checks.nativeClipboardPaste = { passed: null, reason: "Current clipboard has no image; preserving its contents.", clipboardWritten: false, physicalKeyboardUsed: false };
  } else proof.checks.nativeClipboardPaste = { passed: null, reason: "Existing-clipboard native paste was not requested.", clipboardWritten: false };
  const savedBots = (await (await fetch(base + "/api/bots")).json()).bots;
  const firstBot = savedBots[0];
  if (sourceDb) {
    const catalog = (await (await fetch(base + "/api/conversations")).json()).conversations;
    let actual;
    for (const item of catalog) {
      const data = await (await fetch(`${base}/api/conversations/${item.id}`)).json();
      if (data.plan.length && data.runs.some(run => run.status === "completed")) { actual = data; break; }
    }
    assert.ok(actual, "The actual model's completed history must contain a saved plan");
    const bot = savedBots.find(bot => bot.id === actual.conversation.bot_id);
    await page.getByRole("button", { name: /^Choose bot:/ }).click();
    await page.getByRole("navigation", { name: "Bots", exact: true }).getByRole("button", { name: bot.name, exact: true }).click();
    // History rows now have separate navigation and action buttons.
    const actualRow = page.locator(`[data-conversation-id="${actual.conversation.id}"]`);
    await actualRow.locator(".sp-rail-item").click();
    await page.locator(".sp-agent-plan").waitFor();
    assert.ok(await page.locator(".sp-turn").count());
    await capture("real-model-plan-before-delete.png");
    proof.realModelHistory = { sourceDb, conversationId: actual.conversation.id, runId: actual.runs.at(-1).id, model: actual.runs.at(-1).model, plan: actual.plan };
    const receipt = JSON.parse(actual.runs.at(-1).receipt || "{}");
    const generatedCode = receipt.changes?.find(change => /\.(?:html?|js|ts|css)$/i.test(change.path));
    if (generatedCode) {
      // Only the first output is expanded. Reveal the matching group for a secondary file.
      const file = page.locator(".sp-result-files").getByRole("button", {
        name: `Review ${generatedCode.path}`, exact: true, includeHidden: true
      }).last();
      await file.waitFor({ state: "attached" });
      if (!await file.isVisible()) await file.locator("xpath=ancestor::details[1]/summary").click();
      await file.click();
      await page.getByRole("complementary", { name: "Code review", exact: true }).getByRole("button", { name: "Current file", exact: true }).click();
      const content = page.getByRole("region", { name: "Code content", exact: true }); await content.waitFor();
      assert.ok((await content.innerText()).length > 100, "The real generated artifact must load through the file API");
      proof.checks.actualGeneratedArtifactCodeReview = { path: generatedCode.path, characters: (await content.innerText()).length };
      await capture("real-model-artifact-code-review.png");
    }
    const prose = page.locator(".sp-code").filter({ has: page.getByRole("button", { name: "Copy text", exact: true }) });
    if (await prose.count()) { assert.equal(await prose.getByRole("button", { name: "Open code review", exact: true }).count(), 0); proof.checks.actualResponseProseCopyOnly = true; }
    await actualRow.getByRole("button", { name: `Actions for ${actual.conversation.title}`, exact: true }).click();
    await actualRow.getByRole("button", { name: `Delete ${actual.conversation.title}`, exact: true }).click();
    // Deleted after ten seconds of Undo (lib/storage/undoableDelete.ts); Delete now sends it at once.
    // 2026-12-19, the redesign (840a18e8): Delete now is inside the toast's closed "Options" (app/page.tsx:1743-1747),
    // where it stood in the toast itself (0e29acb:app/page.tsx:1776). Opened first, as scripts/ui-run-activity.mjs:213 does.
    await page.locator(".sp-undo-toast summary").click();
    await page.getByRole("button", { name: "Delete now", exact: true }).click();
    for (let tries = 0; tries < 50 && (await fetch(`${base}/api/conversations/${actual.conversation.id}`)).status !== 404; tries++) await page.waitForTimeout(100);
    // The new empty chat reports the state of this deliberately offline model endpoint.
    await page.locator(".sp-chat-empty").getByRole("heading", { name: "Connection unavailable", exact: true }).waitFor();
    assert.equal(await page.locator(".sp-agent-plan,.sp-context-note,.sp-tool-activity,.sp-code-review,.sp-turn").count(), 0);
    assert.equal((await fetch(`${base}/api/conversations/${actual.conversation.id}`)).status, 404);
    proof.checks.actualModelPlanDelete = true;
    await capture("real-model-plan-deleted-clean.png");
  }
  await input.fill("Keep the unsent local draft.");
  const bytes = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#38bdf8" } }).png().toBuffer();
  const upload = page.waitForResponse(response => response.url().endsWith("/api/upload") && response.request().method() === "POST");
  const prevented = await input.evaluate((node, image) => {
    const data = new DataTransfer(); data.items.add(new File([Uint8Array.from(atob(image), value => value.charCodeAt(0))], "local-paste.png", { type: "image/png" }));
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }); node.dispatchEvent(event); return event.defaultPrevented;
  }, bytes.toString("base64"));
  assert.equal(prevented, true); const response = await upload; assert.equal(response.status(), 200);
  const uploaded = await response.json(); assert.equal(uploaded.attachments[0].kind, "image"); assert.ok(uploaded.attachments[0].data.startsWith("data:image/"));
  await page.getByRole("button", { name: "Remove local-paste.png", exact: true }).waitFor();
  assert.equal(await input.inputValue(), "Keep the unsent local draft."); proof.checks.actualImageUploadFromPasteHandler = true;
  await capture("actual-local-paste.png");
  const textPrevented = await input.evaluate(node => { const data = new DataTransfer(); data.setData("text/plain", "Pasted text"); const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }); node.dispatchEvent(event); return event.defaultPrevented; });
  assert.equal(textPrevented, false); proof.checks.textPasteNotIntercepted = true;
  await page.getByRole("button", { name: "Remove local-paste.png", exact: true }).click(); await input.fill("");
  await page.getByRole("button", { name: /^Choose bot:/ }).click();
  await page.getByRole("navigation", { name: "Bots", exact: true }).getByRole("button", { name: firstBot.name, exact: true }).click();
  const created = await fetch(base + "/api/conversations", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ title: "Actual local deletion check", bot_id: firstBot.id }) });
  assert.equal(created.status, 200); const { conversation } = await created.json();
  await page.reload();
  const localRow = page.locator(`[data-conversation-id="${conversation.id}"]`);
  await localRow.locator(".sp-rail-item").click();
  await localRow.getByRole("button", { name: "Actions for Actual local deletion check", exact: true }).click();
  await localRow.getByRole("button", { name: "Delete Actual local deletion check", exact: true }).click();
  const deleted = page.waitForResponse(response => response.url().endsWith(`/api/conversations/${conversation.id}`) && response.request().method() === "DELETE");
  // Delete now is under the toast's "Options", as above (app/page.tsx:1743-1747).
  await page.locator(".sp-undo-toast summary").click();
  await page.getByRole("button", { name: "Delete now", exact: true }).click(); assert.equal((await deleted).status(), 200);
  await page.locator(`[data-conversation-id="${conversation.id}"]`).waitFor({ state: "hidden" });
  assert.equal((await fetch(`${base}/api/conversations/${conversation.id}`)).status, 404);
  assert.equal(await page.locator(".sp-agent-plan,.sp-tool-activity,.sp-code-review,.sp-turn").count(), 0);
  proof.checks.actualEmptyChatDelete = true;
  await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(0, 0); window.setContentSize(800, 480); });
  await page.getByLabel("Chat options", { exact: true }).click();
  await page.getByRole("button", { name: "Agent settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Bot settings", exact: true }), save = dialog.getByRole("button", { name: "Save bot", exact: true });
  const visible = async () => { const rect = await save.boundingBox(), size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight })); assert.ok(rect && rect.y >= 0 && rect.y + rect.height <= size.height && rect.x >= 0 && rect.x + rect.width <= size.width); };
  // The editor as it opens, before anything in it is touched: where this check has always looked first. The edit below
  // scrolls the body to its field in a window this short (the field is the last of the Profile tab, app/BotSettings.tsx:124,
  // inside the scrolling .sp-bot-settings-body, app/bots.css:35), so Save is looked at here, before that scroll, as well.
  await visible();
  // 2026-12-19, the redesign (840a18e8): Save bot stores a bot only when it was edited. Pressed over an untouched bot
  // it closes the editor and sends nothing (app/BotSettings.tsx:87), where it used to post the same profile again
  // (0e29acb:app/BotSettings.tsx:43-49). This check saved the bot untouched and waited for that request; it now edits
  // the specialty first (the field of app/BotSettings.tsx:124), so Save at 800x480 still has to store the bot.
  const specialty = "Saved at 800x480 by the local check.";
  await dialog.getByLabel("Specialty", { exact: true }).fill(specialty);
  // The copied real history can refer to cloud accounts intentionally absent
  // from this credential-free profile. Save its bot with this app's default.
  if (sourceDb) {
    await dialog.getByRole("tab", { name: "Model", exact: true }).click();
    await dialog.getByRole("combobox", { name: "Connection", exact: true }).selectOption("");
  }
  await visible(); await dialog.locator(".sp-bot-settings-body").evaluate(node => { node.scrollTop = node.scrollHeight; }); await visible();
  await capture("actual-small-save-footer.png");
  const saved = page.waitForResponse(response => response.url().endsWith("/api/bots") && response.request().method() === "POST"); await save.click();
  const stored = await saved; assert.equal(stored.status(), 200);
  assert.equal((await stored.json()).bot.description, specialty, "Save at 800x480 must store the edited bot");
  await dialog.waitFor({ state: "hidden" });
  // What this check pressed until 2026-12-19: Save bot over a bot nobody edited. It must still be inside the window and
  // close the editor at 800x480, whether or not the app sends the unchanged profile (it no longer does,
  // app/BotSettings.tsx:87). Opened the same way again (app/ChatStart.tsx:28 and :33-35, app/page.tsx:1555).
  await page.getByLabel("Chat options", { exact: true }).click();
  await page.getByRole("button", { name: "Agent settings", exact: true }).click();
  await visible(); await save.click(); await dialog.waitFor({ state: "hidden" });
  proof.checks.actualBotSave800x480 = true; assert.deepEqual(errors, []); proof.passed = true;
  console.log(`PASS actual main.js/local API: synthetic paste-event image upload, draft preservation, text paste handler, create/delete, Save at 800x480. Native existing-clipboard check: ${JSON.stringify(proof.checks.nativeClipboardPaste)}. No model or external service requests. Evidence: ${output}`);
} catch (error) { proof.passed = false; proof.error = String(error); proof.pageErrors = errors; throw error; }
finally {
  if (app) await app.close();
  if (sourceDb) proof.sourceDbUnchanged = createHash("sha256").update(readFileSync(sourceDb)).digest("hex") === sourceDbHash;
  writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
}
