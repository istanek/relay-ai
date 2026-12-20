import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname, resolve, relative, isAbsolute } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import sharp from "sharp";
import { desktopApiFetch } from "./desktop-api.mjs";
import { appWindow, buildDirectory, launchFolder } from "../tests/helpers.mjs";

// Opt-in, real network validation. No route interception, fake providers,
// response fabrication, or writes to the installed profile. One actual image
// request can incur the configured service's normal usage charge. A key the
// installed profile keeps encrypted is taken from the environment (see below).
assert.ok(process.env.SPARK_REAL_CONFIG, "Set SPARK_REAL_CONFIG to the authorized installed config.env");
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const output = join(root, "tests/.tmp", `real-ui-${new Date().toISOString().replaceAll(/[:.]/g, "-")}`);
const profile = join(output, "profile"), workspace = join(output, "workspace"), configPath = join(profile, "config.env");
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
const originalConfig = readFileSync(process.env.SPARK_REAL_CONFIG), sourceHash = createHash("sha256").update(originalConfig).digest("hex");
const source = Object.fromEntries(originalConfig.toString("utf8").split(/\r?\n/).filter(line => /^\w+=/.test(line)).map(line => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
const key = (id, suffix) => `LLM_${id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_${suffix}`;
const cloudIds = (source.LLM_ENDPOINTS || "").split(",").map(id => id.trim()).filter(id => {
  try { const url = new URL(source[key(id, "URL")]); return url.protocol === "https:" && !/^(?:localhost|127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(url.hostname); } catch { return false; }
});
assert.ok(cloudIds.length, "No configured cloud endpoint; do not use the concurrently tested local Qwen");
assert.ok(cloudIds.includes(source.IMAGE_GENERATOR_ENDPOINT), "The configured image service must be one of the copied cloud endpoints");
const config = { LLM_ENDPOINTS: cloudIds.join(","), OLLAMA_LAN_DISCOVERY: "false" };
for (const [name, value] of Object.entries(source)) {
  if (name.startsWith("IMAGE_GENERATOR_") || cloudIds.some(id => name.startsWith(key(id, "")))) config[name] = value;
}
// Once the desktop app has started on the installed profile, its config.env holds `NAME=saved-encrypted:NAME` in place
// of each key, which is no key (lib/security/secretStore.ts). This check does not open that store: such a key comes from this
// script's environment, goes to the app's launch environment only, and the check stops here, naming the variables, when
// one is missing, rather than send every cloud request without its key.
const fromEnvironment = Object.keys(config).filter(name => /^saved-encrypted:[A-Z][A-Z0-9_]*$/.test(config[name].trim()));
const unset = fromEnvironment.filter(name => !process.env[name]);
assert.ok(!unset.length, `The installed config.env keeps ${unset.join(", ")} encrypted (a saved-encrypted marker), which this check does not open. Set ${unset.join(", ")} in the environment for this run.`);
for (const name of fromEnvironment) delete config[name];
const env = { ...process.env };
for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
for (const name of fromEnvironment) env[name] = process.env[name];
Object.assign(env, { NODE_ENV: "production", SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, "spark-chat.db"), SPARK_CHAT_CONFIG_FILE: configPath,
  SPARK_AGENT_HOME: join(profile, "agent"), AGENT_WORKSPACE: workspace, SPARK_BUILD_DIR: buildDirectory(root, ".next-handoff"), SPARK_TEAM_VIEW_ON_TASK: "open", AGENT_AUTO_LEARN: "false", LLAMA_MODEL_DIRS: join(output, "no-models"), OLLAMA_LAN_DISCOVERY: "false", LLM_MAX_ROUNDS: "12", AGENT_MAX_RUN_SECONDS: "600" });
delete env.ELECTRON_RUN_AS_NODE;
// The real main.js and its real in-process server run unchanged. Keep its test
// window hidden so it cannot interrupt the user's installed application.
const launcher = join(output, "launch-real-app.cjs");
writeFileSync(launcher, `const { app } = require('electron');\napp.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); });\nimport(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});\n`);
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const errors = [], proof = { output, application: "electron/main.js", mockedResponses: false, isolatedProfile: profile, workspace, checks: {} };
let app, page, base, conversationId, activeRun;
const saveProof = () => writeFileSync(join(output, "proof.json"), JSON.stringify(proof, null, 2));
try {
  writeFileSync(configPath, Object.entries(config).map(([name, value]) => `${name}=${value}`).join("\n") + "\n");
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env });
  page = await appWindow(app); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  base = new URL(page.url()).origin;
  const fetch = await desktopApiFetch(app, base);
  const api = async (path, body) => {
    const response = await fetch(base + path, { ...(body ? { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(120000) });
    const value = await response.json(); if (!response.ok) throw new Error(`${path}: ${response.status} ${value.error || "Request failed"}`); return value;
  };
  const catalog = await api("/api/models");
  const candidates = catalog.endpoints.filter(endpoint => cloudIds.includes(endpoint.id) && endpoint.models.length);
  const endpoint = candidates.find(item => /cloud/i.test(item.id)) || candidates[0];
  assert.ok(endpoint, "Configured cloud services returned no available models");
  const model = endpoint.models.find(name => /deepseek.*flash/i.test(name)) || endpoint.models.find(name => name === source[key(endpoint.id, "MODEL")]) || endpoint.models.find(name => /gpt-oss-120b|qwen.*(coder|27b)/i.test(name));
  assert.ok(model, "No suitable configured cloud chat model found");
  proof.chat = { endpoint: endpoint.id, provider: endpoint.label, model };
  const bot = (await api("/api/bots")).bots.find(item => item.id === "spark");
  await api("/api/bots", { ...bot, endpoint: endpoint.id, model, handoffs: false, teammates: [] });
  await page.reload(); await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  console.log(`Actual app ready; real cloud chat model: ${model}. Starting one configured image-generation request.`);
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  const prompt = "Run this bounded application validation in the current workspace. First call update_plan with four steps: prepare image (completed), generate image (pending), inspect image (pending), report result (pending). Keep that intentionally partial plan as requested; it is needed to validate deleting a chat with a saved plan. Then use the configured generate_image tool exactly ONCE to create a clean professional illustration of a small blue glass sphere casting a soft shadow on a pale gray background, square image, no text. Do not retry image generation. Do not delegate, hand off, browse, contact anyone, or use other external services. Once the tool confirms the saved image, finish with two short fenced blocks: a text-language block containing a one-line plain-language note that the image was generated, then a typescript-language block containing const imageReady = true;. Mention the returned file path. Do not generate another image or modify other files.";
  await input.fill(prompt); await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  // Activity indicators now live on each agent's row in the header picker.
  const picker = page.getByRole("button", { name: /^Choose bot:/ });
  const selected = page.getByRole("navigation", { name: "Bots", exact: true }).getByRole("button", { pressed: true });
  await picker.click();
  const working = selected.getByRole("img", { name: "Bot is working", exact: true });
  await working.waitFor();
  assert.equal(await working.evaluate(node => getComputedStyle(node).animationName), "sp-bot-pulse");
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await working.evaluate(node => getComputedStyle(node).animationName), "none");
  await page.keyboard.press("Escape"); await selected.waitFor({ state: "hidden" });
  proof.checks.workingPulseAndReducedMotion = true;
  const capture = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); });
    await page.waitForTimeout(150);
    const bytes = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(bytes, "base64"));
  };
  let snapshot, imageSeen = false, filesSelected = false;
  // 2026-12-19: the generated image no longer stands in the panel by itself. A task opens its panel on Team
  // (SPARK_TEAM_VIEW_ON_TASK above; startTaskPanel, lib/client/taskPanelState.ts:32-37), and an automatic preview is
  // kept for its own tab without switching to it (previewTaskPanel, lib/client/taskPanelState.ts:83-88;
  // docs/TEAM-ACTIVITY-PANEL.md:29; so since 7b33bb2 of 2026-10-30, before the redesign). What the app still does by
  // itself is keep the image for Files and mark that tab "Content available" (app/TaskPanel.tsx:53-54); the image is in
  // the page once Files is selected (app/TaskPanel.tsx:31 and :70-72). So the mark has to come with nothing pressed,
  // beside the selected Team tab, and only then is Files selected, once, as scripts/ui-artifacts.mjs and
  // scripts/ui-agent-browser.mjs reach their previews. The image is then read as it always was.
  const teamTab = page.getByRole("tab", { name: "Team", exact: true }), filesTab = page.getByRole("tab", { name: /^Files\b/ });
  const started = Date.now(), deadline = started + 660000;
  while (Date.now() < deadline) {
    const conversations = (await api("/api/conversations")).conversations;
    conversationId ||= conversations[0]?.id;
    if (conversationId) {
      snapshot = await api(`/api/conversations/${conversationId}`);
      activeRun = snapshot.runs.at(-1);
      if (!filesSelected && await filesTab.locator('[aria-label="Content available"]').count()) {
        assert.equal(await teamTab.getAttribute("aria-selected"), "true", "A task opens its panel on Team and keeps an automatic preview for Files");
        await filesTab.click(); filesSelected = true;
        await page.getByRole("tab", { name: "Files", exact: true, selected: true }).waitFor();
        // The picture starts loading at this click, where it started when the tool saved it. Let the tab finish
        // loading what it holds (app/ArtifactPreview.tsx:82-83: "Loading image…", then the image or an error), so a
        // task that ends right after its image is not read between the click and the picture. A tab that holds
        // no picture is not waited for, and the read below decides as before.
        await page.waitForFunction(() => {
          const preview = document.querySelector(".sp-image-preview");
          return !preview || (!preview.querySelector('[role="status"]') && [...preview.querySelectorAll("img")].every(image => image.complete));
        });
      }
      if (!imageSeen && await page.locator(".sp-image-preview img").count()) {
        imageSeen = await page.locator(".sp-image-preview img").evaluate(node => node.naturalWidth > 0);
        if (imageSeen) { await capture("actual-generated-image-preview.png"); console.log("Real generated image was kept for the Files tab by itself and is shown there."); }
      }
      if (activeRun && activeRun.status !== "running") break;
    }
    if (Math.floor((Date.now() - started) / 1000) % 30 === 0) console.log(`Real task remains ${activeRun?.status || "starting"}; elapsed ${Math.round((Date.now() - started) / 1000)}s.`);
    await page.waitForTimeout(1000);
  }
  assert.ok(activeRun && activeRun.status !== "running", "Real image task must finish within its configured time budget");
  proof.run = { id: activeRun.id, conversationId, status: activeRun.status, error: activeRun.error || null };
  proof.checks.autoImagePreview = imageSeen;
  const calls = snapshot.messages.flatMap(message => message.toolCalls || []);
  proof.tools = calls.map(call => ({ name: call.name, state: call.state }));
  assert.equal(calls.filter(call => call.name === "generate_image" && call.state === "done").length, 1, "The real configured image service must produce exactly one successful image");
  const receipt = JSON.parse(activeRun.receipt || "null");
  const artifact = receipt?.changes.find(change => change.operation === "generate_image");
  assert.ok(artifact, "The real run receipt must retain the generated file");
  const file = resolve(workspace, artifact.path), rel = relative(workspace, file);
  assert.ok(rel && !rel.startsWith("..") && !isAbsolute(rel));
  const bytes = readFileSync(file), metadata = await sharp(bytes).metadata(), sha256 = createHash("sha256").update(bytes).digest("hex");
  assert.equal(sha256, artifact.sha256); assert.ok(metadata.width > 1 && metadata.height > 1);
  proof.image = { path: file, bytes: bytes.length, width: metadata.width, height: metadata.height, format: metadata.format, sha256 };
  assert.equal(imageSeen, true, "Actual image completion must mark the panel's Files tab by itself and show the image there");
  assert.equal(snapshot.plan.length, 4, "The real model must have created the requested saved plan");
  proof.planBeforeDelete = snapshot.plan;
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  if (activeRun.status === "completed") {
    await picker.click();
    await selected.getByRole("img", { name: "Bot completed its latest task", exact: true }).waitFor();
    await page.keyboard.press("Escape"); await selected.waitFor({ state: "hidden" });
    proof.checks.completedIndicator = true;
  }
  const textBlock = page.locator(".sp-code").filter({ has: page.getByRole("button", { name: "Copy text", exact: true }) });
  const codeBlock = page.locator(".sp-code").filter({ has: page.getByRole("button", { name: "Open code review", exact: true }) });
  if (await textBlock.count() && await codeBlock.count()) {
    assert.equal(await textBlock.getByRole("button", { name: "Open code review", exact: true }).count(), 0);
    await codeBlock.first().getByRole("button", { name: "Open code review", exact: true }).click();
    await page.getByRole("region", { name: "Code content", exact: true }).waitFor();
    proof.checks.realResponseProseAndCodeActions = true;
  }
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  // The history row's menu owns deletion, separate from opening the chat.
  const row = page.locator(`[data-conversation-id="${conversationId}"]`);
  await row.locator(".sp-rail-item").click();
  // 2026-12-19: since the redesign a chat with a recorded run reopens its panel on Team (observeTaskPanel,
  // lib/client/taskPanelState.ts:44-50, with SPARK_TEAM_VIEW_ON_TASK above; "with the choice on, Team opens for a new
  // task, a live chat and a finished chat" in tests/chat-view.test.mjs), and a preview does not switch the tabs of an
  // open panel (lib/client/taskPanelState.ts:83-88). Before, the panel of a reopened chat opened on its image by itself.
  // The run's image (app/page.tsx:735-736) now waits under Files, which is marked as having content, and is read when
  // that tab is selected, as scripts/ui-conversation-reset.mjs reads the image of its reopened chat. With the choice
  // off, as a user gets the app, the image opens by itself again (the same lines); that check looks at both.
  await page.getByRole("tab", { name: "Team", exact: true, selected: true }).waitFor();
  await filesTab.locator('[aria-label="Content available"]').waitFor();
  await filesTab.click();
  await page.waitForFunction(() => document.querySelector(".sp-image-preview img")?.naturalWidth > 0);
  proof.checks.reopenLatestArtifact = true;
  await capture("actual-reopened-artifact.png");
  const title = snapshot.conversation.title;
  await row.getByRole("button", { name: `Actions for ${title}`, exact: true }).click();
  await row.getByRole("button", { name: `Delete ${title}`, exact: true }).click();
  // Deleted after ten seconds of Undo (lib/storage/undoableDelete.ts); Delete now sends it at once.
  // 2026-12-19, the redesign (840a18e8): Delete now is inside the toast's closed "Options" (app/page.tsx:1743-1747),
  // where it stood in the toast itself (0e29acb:app/page.tsx:1776). Opened first, as scripts/ui-run-activity.mjs does.
  await page.locator(".sp-undo-toast summary").click();
  await page.getByRole("button", { name: "Delete now", exact: true }).click();
  for (let tries = 0; tries < 50 && (await fetch(`${base}/api/conversations/${conversationId}`)).status !== 404; tries++) await page.waitForTimeout(100);
  await page.locator(".sp-chat-empty").getByRole("heading", { name: "What would you like to prepare?", exact: true }).waitFor();
  assert.equal(await page.locator(".sp-agent-plan,.sp-context-note,.sp-tool-activity,.sp-code-review,.sp-turn").count(), 0);
  assert.equal((await fetch(`${base}/api/conversations/${conversationId}`)).status, 404);
  proof.checks.deletedRealPlanAndActivity = true;
  await capture("actual-chat-deleted-clean.png");

  // Exercise the actual paste handler and backend upload with the image just
  // produced by the real service. The OS clipboard itself is left untouched.
  await input.fill("Preserve this independent draft.");
  const uploaded = page.waitForResponse(response => response.url().endsWith("/api/upload") && response.request().method() === "POST");
  await input.evaluate((node, image) => {
    const data = new DataTransfer(); data.items.add(new File([Uint8Array.from(atob(image), value => value.charCodeAt(0))], "real-generated-image.png", { type: "image/png" }));
    node.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, bytes.toString("base64"));
  assert.equal((await uploaded).status(), 200);
  await page.getByRole("button", { name: "Remove real-generated-image.png", exact: true }).waitFor();
  assert.equal(await input.inputValue(), "Preserve this independent draft.");
  proof.checks.realImagePasteUpload = true;
  await page.getByRole("button", { name: "Remove real-generated-image.png", exact: true }).click();
  await input.fill("");
  await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(0, 0); window.setContentSize(800, 480); });
  await picker.click();
  await page.getByRole("button", { name: "Configure Spark", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Bot settings", exact: true }), save = dialog.getByRole("button", { name: "Save bot", exact: true });
  const visibleSave = async () => { const rect = await save.boundingBox(), size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight })); assert.ok(rect && rect.y >= 0 && rect.y + rect.height <= size.height && rect.x >= 0 && rect.x + rect.width <= size.width); };
  // The editor as it opens, before anything in it is touched: where this check has always looked first.
  await visibleSave();
  // 2026-12-19, the redesign (840a18e8): Save bot stores a bot only when it was edited. Pressed over an untouched bot
  // it closes the editor and sends nothing (app/BotSettings.tsx:87), where it used to post the same profile again
  // (0e29acb:app/BotSettings.tsx:43-49). This check saved Spark untouched and waited for that request; it now edits
  // the specialty first (the field of app/BotSettings.tsx:124), as scripts/ui-real-local.mjs and
  // scripts/ui-desktop-feedback.mjs do, so Save at 800x480 still has to store the bot.
  const specialty = "Saved at 800x480 by the real-services check.";
  await dialog.getByLabel("Specialty", { exact: true }).fill(specialty);
  await visibleSave(); await dialog.locator(".sp-bot-settings-body").evaluate(node => { node.scrollTop = node.scrollHeight; }); await visibleSave();
  await capture("actual-small-bot-settings.png");
  const saved = page.waitForResponse(response => response.url().endsWith("/api/bots") && response.request().method() === "POST");
  await save.click(); const stored = await saved; assert.equal(stored.status(), 200);
  assert.equal((await stored.json()).bot.description, specialty, "Save at 800x480 must store the edited bot");
  await dialog.waitFor({ state: "hidden" });
  // What this check pressed until 2026-12-19: Save bot over a bot nobody edited. It must still be inside the window and
  // close the editor at 800x480, whether or not the app sends the unchanged profile (it no longer does,
  // app/BotSettings.tsx:87). Opened the same way again (app/BotMenu.tsx:34 and :47).
  await picker.click();
  await page.getByRole("button", { name: "Configure Spark", exact: true }).click();
  await visibleSave(); await save.click(); await dialog.waitFor({ state: "hidden" });
  proof.checks.actualSaveFooter800x480 = true;
  assert.deepEqual(errors, []); proof.passed = true;
  console.log(`PASS real services: generated ${metadata.width}x${metadata.height} ${metadata.format}; actual preview, reopen, delete plan cleanup, paste upload, code actions, bot status and Save. Evidence: ${output}`);
} catch (error) {
  proof.passed = false; proof.error = String(error); proof.pageErrors = errors;
  console.error(`Real validation failed: ${error.message}. Evidence: ${output}`);
  throw error;
} finally {
  if (activeRun?.status === "running" && base) await fetch(`${base}/api/runs/${activeRun.id}/stop`, { method: "POST" }).catch(() => {});
  if (app) await app.close();
  rmSync(configPath, { force: true });
  proof.installedConfigUnchanged = createHash("sha256").update(readFileSync(process.env.SPARK_REAL_CONFIG)).digest("hex") === sourceHash;
  proof.copiedConfigRemoved = true;
  saveProof();
}
