import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const answer = "An email draft:\n\n```text\nDear team,\nPlease review the draft.\n```\n\n```\nThanks for your help.\n```\n\n```typescript\nconst answer = 42;\n```";
// 2026-11-12: a valid 1x1 PNG. The fixture used until now carried a wrong IDAT checksum, which nobody noticed while
// an upload only base64-encoded the bytes. Since 2.2.0 (be2471a) an uploaded picture is decoded and re-encoded for the
// model (lib/prompt/attachmentNormalization.ts, lib/tools/imageEvidence.ts), so a damaged file is refused: the upload
// answers 200 with "Image could not be decoded safely" in failures and no attachment. The checksum is recomputed here.
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";
let app, server, page, base, log = "", mode = "hold", held;
const errors = [];
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Desktop feedback fixture" } }] }));
  if (mode === "fail") { response.writeHead(500); response.end("Fixture generation failure"); return; }
  if (mode === "hold") {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\n`);
    held = () => response.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    return;
  }
  reply(response, { content: answer });
}, { metadata: true });

try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  base = `http://127.0.0.1:${port}`;
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port), SPARK_CHAT_DB: join(temp.path, "test.db"),
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    OLLAMA_LAN_DISCOVERY: "false", SPARK_TEAM_VIEW_ON_TASK: "open", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url,
    LLM_TEST_LABEL: "Fixture provider", LLM_TEST_TYPE: "openai", LLM_MODEL: "test-model", LLAMA_MODEL_DIRS: join(temp.path, "no-models") });
  Object.assign(env, standaloneSession(base).env);
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next-preview"), "standalone/server.js")], { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", bytes => log += bytes); server.stderr.on("data", bytes => log += bytes);
  let ready = false;
  for (let i = 0; i < 150; i++) {
    if (server.exitCode !== null) throw new Error(log);
    try { if ((await sessionFetch(env, base)).ok) { ready = true; break; } } catch { /* Startup. */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(ready); delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  page = await app.firstWindow(); page.setDefaultTimeout(20000); page.setDefaultNavigationTimeout(30000);
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async value => { window.copiedText = value; } } }));
  await page.reload();
  await page.waitForFunction(() => document.querySelector(".sp-model-current strong")?.textContent === "test-model");
  const input = page.getByRole("textbox", { name: "Message", exact: true });
  await input.fill("Keep this draft.");
  const normalPaste = await input.evaluate(node => {
    const data = new DataTransfer(); data.setData("text/plain", "Normal pasted text");
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    node.dispatchEvent(event); return event.defaultPrevented;
  });
  assert.equal(normalPaste, false, "The plain-text paste handler must leave the browser default untouched");
  const upload = page.waitForResponse(response => response.url().endsWith("/api/upload") && response.request().method() === "POST");
  const imagePaste = await input.evaluate((node, base64) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(base64), value => value.charCodeAt(0))], "pasted-image.png", { type: "image/png" }));
    const event = new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true });
    node.dispatchEvent(event); return event.defaultPrevented;
  }, png);
  assert.equal(imagePaste, true);
  const uploaded = await upload; assert.equal(uploaded.status(), 200);
  // 2026-11-12: 200 alone no longer means attached; a picture the server refuses to decode comes back in failures.
  assert.deepEqual((await uploaded.json()).failures, [], "The pasted picture must be read, not refused");
  await page.getByRole("button", { name: "Remove pasted-image.png", exact: true }).waitFor();
  assert.equal(await input.inputValue(), "Keep this draft.");
  await page.getByRole("button", { name: "Remove pasted-image.png", exact: true }).click();

  // 2026-11-12: the bot button no longer carries a line of status text under the name (.sp-bot-current small). Since
  // e95f575 (2026-10-29, "Simplify task activity in the chat header") the current bot's state is the description of
  // that button. The header's activity button, which showed the same state, was removed on 2026-12-11.
  const botState = label => page.locator(`.sp-bot-trigger[aria-description="${label}"]`).waitFor();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await botState("Working");
  await page.getByRole("button", { name: /^Choose bot:/ }).click();
  const working = page.getByRole("img", { name: "Bot is working", exact: true });
  await working.waitFor();
  assert.equal(await working.evaluate(node => getComputedStyle(node).animationName), "sp-bot-pulse");
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await working.evaluate(node => getComputedStyle(node).animationName), "none");
  await page.getByRole("button", { name: "Close team menu", exact: true }).click();
  await page.locator(".sp-code").nth(2).waitFor();
  assert.equal(typeof held, "function"); held(); held = null;
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  await botState("Completed");
  await page.getByRole("button", { name: /^Choose bot:/ }).click();
  await page.getByRole("img", { name: "Bot completed its latest task", exact: true }).waitFor();
  assert.equal(await working.count(), 0);
  await page.getByRole("button", { name: "Close team menu", exact: true }).click();
  const blocks = page.locator(".sp-code");
  assert.equal(await blocks.count(), 3);
  assert.equal(await blocks.getByRole("button", { name: "Open code review", exact: true }).count(), 1);
  assert.equal(await blocks.getByRole("button", { name: "Copy text", exact: true }).count(), 2);
  await blocks.first().getByRole("button", { name: "Copy text", exact: true }).click();
  assert.equal(await page.evaluate(() => window.copiedText), "Dear team,\nPlease review the draft.\n");
  await blocks.first().locator("pre").click();
  assert.equal(await page.getByRole("complementary", { name: "Code review", exact: true }).count(), 0);
  await blocks.nth(2).getByRole("button", { name: "Open code review", exact: true }).click();
  await page.getByRole("complementary", { name: "Code review", exact: true }).waitFor();
  await page.getByRole("button", { name: "Close task panel", exact: true }).click();

  // Completion survives reopening, but a failed newer task must clear green.
  await page.reload();
  // The bot's state only: after a reload no chat is open, so the header has no task of its own to show.
  await botState("Completed");
  await page.getByRole("button", { name: /^Choose bot:/ }).click();
  await page.getByRole("img", { name: "Bot completed its latest task", exact: true }).waitFor();
  await page.getByRole("button", { name: "Close team menu", exact: true }).click();
  mode = "fail";
  await input.fill("Fail this fixture request.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByRole("button", { name: "Send message", exact: true }).waitFor();
  await botState("Needs attention");
  await page.getByRole("button", { name: /^Choose bot:/ }).click();
  await page.waitForFunction(() => !document.querySelector(".sp-bot-working, .sp-bot-completed"));
  await page.getByRole("img", { name: "Task needs attention", exact: true }).waitFor();
  await page.getByRole("button", { name: "Close team menu", exact: true }).click();
  const catalog = await (await sessionFetch(env, base + "/api/conversations")).json();
  assert.equal(catalog.conversations[0].lastRunStatus, "failed");
  assert.ok(catalog.conversations[0].lastRunEnded > 0);

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(800, 480));
  // The redesigned header puts the active profile in Chat options.
  await page.locator(".rs-options summary").click();
  await page.getByRole("button", { name: "Agent settings", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Bot settings", exact: true });
  const save = dialog.getByRole("button", { name: "Save bot", exact: true });
  const assertSaveVisible = async () => {
    const rect = await save.boundingBox(), viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    assert.ok(rect.y >= 0 && rect.y + rect.height <= viewport.height, "Save must stay inside the short window");
    assert.ok(rect.x >= 0 && rect.x + rect.width <= viewport.width);
  };
  await assertSaveVisible();
  await dialog.locator(".sp-bot-settings-body").evaluate(node => { node.scrollTop = node.scrollHeight; });
  await assertSaveVisible();
  // 2026-12-19, the redesign (840a18e8): Save bot stores a bot only when it was edited. Pressed over an untouched bot
  // it closes the editor and sends nothing (app/BotSettings.tsx:87), where it used to post the same profile again.
  // This check saved Spark untouched and waited for that request; it now edits the specialty first, as the redesign's
  // own check does (tests/ui-focused-chat.mjs:213), so Save in the short window still has to store the bot.
  const specialty = "Coordinates the desktop feedback fixture.";
  await dialog.getByLabel("Specialty", { exact: true }).fill(specialty);
  await dialog.getByRole("tab", { name: "Instructions", exact: true }).click();
  // 2026-12-19: the bot's memory is a tab of its own, "Memory" (app/BotSettings.tsx:26 and :130). It was a fold on
  // Instructions, "Memory & history for <bot>" (0e29acb:app/BotSettings.tsx:66).
  await dialog.getByRole("tab", { name: "Memory", exact: true }).click();
  // The fold's label also said whose memory it was ("… for Spark"); the tab does not. The editor's own title still
  // names the bot these settings and this memory belong to (app/BotSettings.tsx:110), so the name is read there.
  await dialog.getByRole("heading", { name: "Spark settings", exact: true }).waitFor();
  const memorySections = dialog.getByRole("navigation", { name: "Agent memory sections", exact: true });
  await memorySections.getByRole("button", { name: "Memory", exact: true }).waitFor();
  // The sections were renamed as well (app/AgentProfile.tsx:107): the shared "Soul" is "Shared instructions" and a
  // bot's "History" is "Task history". A bot's own memory must still not offer the shared one.
  assert.equal(await memorySections.getByRole("button", { name: "Shared instructions", exact: true }).count(), 0);
  await memorySections.getByRole("button", { name: "Task history", exact: true }).click();
  await dialog.locator(".sp-journal-entry summary").filter({ hasText: "failed" }).waitFor();
  await dialog.locator(".sp-journal-entry summary").filter({ hasText: "completed" }).waitFor();
  await assertSaveVisible();
  await dialog.getByRole("heading", { name: "Recent tasks for this bot", exact: true }).scrollIntoViewIfNeeded();
  // Capture only this hidden fixture window, never the desktop or user app.
  await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); });
  await page.waitForTimeout(250);
  const captured = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
  const imageFolder = join(root, "tests/.tmp/ui-desktop-feedback"); mkdirSync(imageFolder, { recursive: true });
  writeFileSync(join(imageFolder, "bot-history-small.png"), Buffer.from(captured, "base64"));
  const saved = page.waitForResponse(response => response.url().endsWith("/api/bots") && response.request().method() === "POST");
  await save.click(); const stored = await saved; assert.equal(stored.status(), 200);
  assert.equal((await stored.json()).bot.description, specialty, "Save in the short window must store the edited bot");
  await dialog.waitFor({ state: "hidden" });
  // What this check pressed until 2026-12-19: Save bot over a bot nobody edited. It must still close the editor in
  // the short window, whether or not the app sends the unchanged profile (it no longer does, app/BotSettings.tsx:87).
  await page.locator(".rs-options summary").click();
  await page.getByRole("button", { name: "Agent settings", exact: true }).click();
  await save.click(); await dialog.waitFor({ state: "hidden" });

  const luminance = color => {
    const [r, g, b] = color.match(/[\d.]+/g).slice(0, 3).map(value => { const n = Number(value) / 255; return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4; });
    return .2126 * r + .7152 * g + .0722 * b;
  };
  const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);
  for (const theme of ["light", "dark"]) {
    const colors = await page.evaluate(theme => {
      document.documentElement.dataset.theme = theme;
      const node = document.querySelector(".sp-input"), selected = getComputedStyle(node, "::selection");
      return { text: selected.color, background: selected.backgroundColor, surface: getComputedStyle(document.body).backgroundColor };
    }, theme);
    assert.ok(contrast(colors.text, colors.background) >= 4.5, `${theme} selected text must be legible`);
    assert.ok(contrast(colors.background, colors.surface) >= 3, `${theme} selection must visibly stand out`);
  }
  assert.deepEqual(errors, []);
  console.log("PASS: synthetic clipboard-event image upload/draft preservation and plain-text default handling, prose Copy-only/code review, working pulse/reduced motion, successful-only persisted completion, reachable Save at 800x480, bot memory/history including failed/completed tasks, light/dark selection contrast. Isolated native Electron with fixture provider; no OS clipboard paste or real model claim, no user app or clipboard changes.");
} catch (error) { console.error(log.slice(-2500)); if (page) console.error((await page.locator("body").innerText()).slice(-3500)); throw error; }
finally {
  held?.();
  if (app) await app.close();
  if (server?.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  await provider.close(); temp.cleanup();
}
