import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import sharp from "sharp";
import { appWindow, buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";

/**
 * Chat attachments as workspace files (lib/prompt/attachmentFiles.ts) in the real app. A picture chosen in the file picker
 * and a pasted screenshot are saved byte for byte in attachments/ when the message is sent; an attachment removed
 * before sending is never written; the model is told the saved paths and its view_image call on one of them works;
 * the sent chips show the path (full location in the tooltip), also after reopening the chat. The same screenshot
 * pasted again reuses its file. The Agent setting turned off writes nothing; switched on before sending, the file is
 * saved after all. A failed save shows a short note while the message still goes out. After the default workspace
 * changes, the older message still names its file where it was saved. An original nobody sent a day ago is gone once
 * the app has started. Light and dark captures of the app's own window. Mock provider, its own temporary profile and
 * workspaces; no real model or key.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node --experimental-strip-types --no-warnings --import ./tests/register.mjs scripts/ui-attachment-files.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const workspace = join(temp.path, "workspace"), blocked = join(temp.path, "blocked");
const PAGE_PROMPT = "Build a working HTML/CSS page from this screenshot.";
let app;
const errors = [], wire = [], output = join(root, "tests/.tmp/ui-attachment-files");

/**
 * The text the user typed in a request: the first text part of the newest user message that is neither an app
 * envelope nor a tool's own result. `view_image` hands its picture back as a user message that says so itself -
 * "This is the tool's visual result, not a new user request" (lib/prompt/assembly.ts) - and that is not something the
 * user typed.
 */
const firstText = message => typeof message.content === "string" ? message.content : message.content?.find(part => part.type === "text")?.text ?? "";
const typed = body => {
  const message = body.messages.filter(item => item.role === "user" && !(typeof item.content === "string" && item.content.startsWith("["))
    && !firstText(item).startsWith("Tool image evidence from")).at(-1);
  return message ? firstText(message) : "";
};
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Attachment fixture" }, finish_reason: "stop" }] }));
  wire.push(body);
  // The page request: look at the saved screenshot with view_image, then answer. It is that turn being answered
  // that decides, not any tool result left in the history - since 1.5.0 a picture is packed rather than the turn
  // carrying it dropped, so the first turn is still there when the next question arrives (lib/prompt/assembly.ts).
  const pageTurn = typed(body).startsWith(PAGE_PROMPT);
  if (pageTurn && body.messages.some(message => message.role === "tool")) return reply(response, { content: "The page follows the screenshot." });
  if (pageTurn) return reply(response, { calls: [{ name: "view_image", args: { path: "attachments/hero.png" } }] });
  reply(response, { content: `Noted: ${typed(body).split("\n")[0]}` });
}, { metadata: true });
const freePort = async () => { const probe = createServer(); await new Promise(done => probe.listen(0, "127.0.0.1", done)); const { port } = probe.address(); await new Promise(done => probe.close(done)); return port; };

try {
  const hero = await sharp({ create: { width: 64, height: 40, channels: 3, background: "#3265c8" } }).png().toBuffer();
  const shot = await sharp({ create: { width: 48, height: 30, channels: 3, background: "#2f9e62" } }).png().toBuffer();
  const other = await sharp({ create: { width: 30, height: 30, channels: 3, background: "#c83232" } }).png().toBuffer();
  const switched = await sharp({ create: { width: 36, height: 24, channels: 3, background: "#9e2f8a" } }).png().toBuffer();
  mkdirSync(blocked, { recursive: true }); writeFileSync(join(blocked, "attachments"), "a file where the folder would go");
  // Originals nobody sent, left in the profile: one from two days ago, which the app's start removes, and a fresh one.
  const pending = join(temp.path, "agent", "tmp", "uploads"), stale = "a".repeat(32), fresh = "b".repeat(32);
  mkdirSync(pending, { recursive: true });
  for (const id of [stale, fresh]) for (const extension of ["bin", "json"]) writeFileSync(join(pending, `${id}.${extension}`), extension === "bin" ? "draft" : "{}");
  const twoDaysAgo = (Date.now() - 48 * 3600 * 1000) / 1000;
  for (const extension of ["bin", "json"]) utimesSync(join(pending, `${stale}.${extension}`), twoDaysAgo, twoDaysAgo);
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
  Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-preview"), SPARK_CHAT_PROFILE: join(temp.path, "profile"), SPARK_DEFAULT_TEAM: "presets",
    SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: workspace,
    LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: String(await freePort()), OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
    LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "fixture-model", LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "1024" });
  delete env.ELECTRON_RUN_AS_NODE;
  const launcher = join(temp.path, "launch.cjs");
  writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(30000); page.on("pageerror", error => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.waitFor();
  for (let i = 0; i < 100 && existsSync(join(pending, `${stale}.bin`)); i++) await page.waitForTimeout(100);
  assert.ok(!existsSync(join(pending, `${stale}.bin`)) && !existsSync(join(pending, `${stale}.json`)), "the app's start swept the day-old original");
  assert.ok(existsSync(join(pending, `${fresh}.bin`)), "a newer one still waits for its message");
  mkdirSync(output, { recursive: true });
  // A hidden window paints only on demand: a never-acknowledged screencast keeps frames flowing, so a new chip's pop-in
  // animation finishes before a capture instead of being caught at its first, faded frame.
  const screencast = await page.context().newCDPSession(page);
  await screencast.send("Page.startScreencast", { format: "jpeg", quality: 1, maxWidth: 32, maxHeight: 32, everyNthFrame: 100000 });
  const capture = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
    await page.evaluate(() => Promise.race([new Promise(done => setTimeout(done, 1500)),
      Promise.all(document.getAnimations().filter(animation => animation.effect?.getComputedTiming().endTime !== Infinity).map(animation => animation.finished.catch(() => {})))]));
    await page.waitForTimeout(350);
    const data = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(data, "base64"));
  };
  /** WCAG contrast of an element's text against the first background behind it. */
  const contrast = locator => locator.evaluate(element => {
    const channels = value => value.match(/[\d.]+/g).map(Number);
    const luminance = rgb => rgb.slice(0, 3).map(c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    let node = element, background = channels(getComputedStyle(node).backgroundColor);
    while ((background[3] ?? 1) === 0 && node.parentElement) { node = node.parentElement; background = channels(getComputedStyle(node).backgroundColor); }
    const a = luminance(channels(getComputedStyle(element).color)), b = luminance(background);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  const attach = async (name, buffer) => {
    await page.locator('input[type="file"]').setInputFiles({ name, mimeType: "image/png", buffer });
    await page.getByRole("button", { name: `Remove ${name}`, exact: true }).waitFor();
  };
  const send = async text => {
    await box.fill(text);
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    // A specialist may be suggested for the request (a local check before the run); this check stays with the current bot.
    const keep = page.getByRole("button", { name: /^Continue with / }), turn = page.locator(".sp-stream .sp-said", { hasText: text });
    await Promise.race([keep.waitFor().then(() => keep.click()), turn.waitFor()]);
    await turn.waitFor();
  };
  const settled = () => page.waitForFunction(() => document.querySelector('button[aria-label="Send message"]') && !document.querySelector('button[aria-label="Stop agent"]'), undefined, { timeout: 60000 });
  const sentChip = name => page.locator(".sp-stream .sp-turn .sp-chip", { hasText: name }).last();
  const newestChat = () => page.locator("[data-conversation-id]").first().getAttribute("data-conversation-id");
  const openChat = id => page.locator(`[data-conversation-id="${id}"] > .sp-rail-item`).click();

  // A picture from the file picker, a pasted screenshot, and one attachment removed again before sending.
  await attach("hero.png", hero);
  await attach("removed.png", other);
  await page.getByRole("button", { name: "Remove removed.png", exact: true }).click();
  const paste = bytes => page.evaluate(async base64 => {
    const data = Uint8Array.from(atob(base64), character => character.charCodeAt(0)), clipboard = new DataTransfer();
    clipboard.items.add(new File([data], "image.png", { type: "image/png" }));
    document.querySelector("textarea.sp-input").dispatchEvent(new ClipboardEvent("paste", { clipboardData: clipboard, bubbles: true, cancelable: true }));
  }, bytes.toString("base64"));
  await paste(shot);
  const pastedRemove = page.getByRole("button", { name: /^Remove screenshot-\d{4}-\d{2}-\d{2}-\d{4}\.png$/ });
  await pastedRemove.waitFor();
  const pasted = (await pastedRemove.getAttribute("aria-label")).slice("Remove ".length);
  assert.equal(await page.getByRole("button", { name: "Remove removed.png", exact: true }).count(), 0);
  await capture("staged-light.png");
  await send(PAGE_PROMPT);
  await page.getByText("The page follows the screenshot.", { exact: true }).waitFor({ timeout: 60000 });
  await settled();
  const pageChat = await newestChat();

  // The files: byte for byte, and nothing for the removed attachment.
  assert.deepEqual(readFileSync(join(workspace, "attachments", "hero.png")), hero);
  assert.deepEqual(readFileSync(join(workspace, "attachments", pasted)), shot);
  assert.deepEqual(readdirSync(join(workspace, "attachments")).sort(), ["hero.png", pasted].sort());
  // What the model was told, and that its view_image call on the saved path read the same bytes.
  const first = JSON.stringify(wire[0].messages);
  assert.ok(first.includes("saved as attachments/hero.png") && first.includes(`saved as attachments/${pasted}`), "the request names the saved paths");
  assert.ok(!first.includes("removed.png"));
  const toolResult = wire.find(body => body.messages.some(message => message.role === "tool")).messages.find(message => message.role === "tool").content;
  assert.match(toolResult, /"path":"attachments\/hero\.png"/);
  // The chips of the sent turn show where each file is, on the chip itself - there is no tooltip to hover for it.
  const heroChip = sentChip("hero.png"), pastedChip = sentChip(pasted);
  assert.equal((await heroChip.locator(".sp-chip-path").innerText()).trim(), "attachments/hero.png");
  assert.equal((await pastedChip.locator(".sp-chip-path").innerText()).trim(), `attachments/${pasted}`);
  assert.ok(await contrast(heroChip.locator(".sp-chip-path")) >= 4.5, "the path reads in the light appearance");
  await capture("sent-light.png");
  // Reopened from the database, the chips still say where the files are.
  await page.reload();
  await box.waitFor();
  await openChat(pageChat);
  await sentChip("hero.png").locator(".sp-chip-path").waitFor();
  assert.equal((await sentChip("hero.png").locator(".sp-chip-path").innerText()).trim(), "attachments/hero.png");
  // The same screenshot pasted again, under a clipboard name of its own: the saved file is reused, not copied.
  await paste(shot);
  const againRemove = page.getByRole("button", { name: /^Remove screenshot-\d{4}-\d{2}-\d{2}-\d{4}\.png$/ });
  await againRemove.waitFor();
  const again = (await againRemove.getAttribute("aria-label")).slice("Remove ".length);
  await send("The same screenshot again.");
  await page.getByText("Noted: The same screenshot again.", { exact: true }).waitFor();
  await settled();
  assert.equal((await sentChip(again).locator(".sp-chip-path").innerText()).trim(), `attachments/${pasted}`);
  assert.deepEqual(readdirSync(join(workspace, "attachments")).sort(), ["hero.png", pasted].sort(), "no second copy");

  // Settings > Agent: the switch is on by default; turned off, a sent attachment is not written and no path is told.
  const openAgentSettings = async () => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("region", { name: "Settings", exact: true }).waitFor();
    await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Agent", exact: true }).click();
    return page.getByRole("checkbox", { name: /^Save chat attachments into the workspace \(attachments\/\)/ });
  };
  const saveSettings = async () => {
    const saved = page.waitForResponse(response => response.url().endsWith("/api/agent-settings") && response.request().method() === "POST");
    await page.getByRole("button", { name: "Save settings", exact: true }).click();
    assert.equal((await saved).status(), 200);
    // 2026-12-19, the redesigned Settings: Save settings keeps the editor open on what was saved, and the footer then
    // offers Done in its place, which closes it (app/AgentSettings.tsx: save() closes only from the leave bar). Until
    // 3.2.0 a successful save closed Settings by itself. Done is there only once nothing is unsaved.
    await page.getByRole("region", { name: "Settings", exact: true }).getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("region", { name: "Settings", exact: true }).waitFor({ state: "hidden" });
  };
  let toggle = await openAgentSettings();
  assert.equal(await toggle.isChecked(), true, "on by default");
  await capture("settings-light.png");
  await toggle.uncheck(); await saveSettings();
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await attach("off.png", other);
  await send("Keep this one out of the workspace.");
  await page.getByText("Noted: Keep this one out of the workspace.", { exact: true }).waitFor();
  await settled();
  assert.ok(!existsSync(join(workspace, "attachments", "off.png")), "nothing is written with the setting off");
  assert.equal(await sentChip("off.png").locator(".sp-chip-path").count(), 0);
  assert.ok(!JSON.stringify(wire.at(-1).messages).includes("saved as"), "no path is told with the setting off");
  // Attached while saving is off, switched on before sending: the setting when the message is sent decides.
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await attach("switched.png", switched);
  toggle = await openAgentSettings();
  await toggle.check(); await saveSettings();
  await page.getByRole("button", { name: "Remove switched.png", exact: true }).waitFor();
  await send("Save this one after all.");
  await page.getByText("Noted: Save this one after all.", { exact: true }).waitFor();
  await settled();
  assert.deepEqual(readFileSync(join(workspace, "attachments", "switched.png")), switched);
  assert.equal((await sentChip("switched.png").locator(".sp-chip-path").innerText()).trim(), "attachments/switched.png");

  // A workspace where attachments is a file: the message goes out with its picture and the chip says it was not saved.
  const moved = await page.evaluate(async folder => (await fetch("/api/workspace", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folder }) })).status, blocked);
  assert.equal(moved, 200);
  await page.getByRole("button", { name: "New chat", exact: true }).click();
  await attach("blocked.png", other);
  await send("Use this one anyway.");
  await page.getByText("Noted: Use this one anyway.", { exact: true }).waitFor();
  await settled();
  const blockedChat = await newestChat();
  const note = sentChip("blocked.png").locator(".sp-chip-path");
  // Why it was not saved is written on the chip, not left to a tooltip.
  assert.equal((await note.innerText()).trim(), "not saved to workspace · The workspace has a file named attachments where the folder would go.");
  assert.ok(JSON.stringify(wire.at(-1).messages).includes("image_url"), "the picture still reached the model");
  assert.equal(readFileSync(join(blocked, "attachments"), "utf8"), "a file where the folder would go");
  assert.ok(await contrast(note) >= 4.5, "the note reads in the light appearance");
  await capture("not-saved-light.png");
  // The default workspace is now another folder. Back in the first chat, the next request names the pasted screenshot where
  // it was saved, as a full path (the first message, with two pictures, is compacted at this window), and the chips still
  // show their files there.
  await openChat(pageChat);
  await sentChip("hero.png").locator(".sp-chip-path").waitFor();
  await send("Where is the screenshot now?");
  await page.getByText("Noted: Where is the screenshot now?", { exact: true }).waitFor();
  await settled();
  const where = wire.findLast(body => typed(body) === "Where is the screenshot now?");
  const againUser = where?.messages.find(message => message.role === "user" && Array.isArray(message.content) && message.content[0].text.startsWith("The same screenshot again."));
  // Named, not necessarily last: a packed picture says where it is and then why its pixels are gone (lib/prompt/assembly.ts).
  assert.ok(againUser?.content.some(part => part.type === "text" && part.text.includes(`saved as ${join(workspace, "attachments", pasted)})`)), JSON.stringify(againUser?.content.map(part => part.text ?? part.type)));
  assert.equal((await sentChip("hero.png").locator(".sp-chip-path").innerText()).trim(), "attachments/hero.png");
  assert.equal((await sentChip(again).locator(".sp-chip-path").innerText()).trim(), `attachments/${pasted}`);
  assert.ok(!existsSync(join(blocked, "attachments", "hero.png")));

  // Dark: the same chips, readable.
  assert.equal(await page.evaluate(async () => (await fetch("/api/ui-preferences", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ theme: "dark" }) })).status), 200);
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await openChat(blockedChat);
  await sentChip("blocked.png").locator(".sp-chip-path").waitFor();
  assert.ok(await contrast(sentChip("blocked.png").locator(".sp-chip-path")) >= 4.5, "the note reads in the dark appearance");
  await capture("not-saved-dark.png");
  await openChat(pageChat);
  await sentChip("hero.png").locator(".sp-chip-path").waitFor();
  assert.ok(await contrast(sentChip("hero.png").locator(".sp-chip-path")) >= 4.5, "the path reads in the dark appearance");
  await sentChip("hero.png").scrollIntoViewIfNeeded();
  await capture("sent-dark.png");

  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ saved: ["attachments/hero.png", `attachments/${pasted}`], removedNotWritten: true, pastedName: pasted, toldPaths: true,
    viewImage: true, chipPath: true, tooltip: true, reopened: true, pastedAgainReused: true, settingOff: true, switchedOnBeforeSend: true, failedSaveNote: true, olderMessageKeepsWorkspace: true,
    staleSweptAtStart: true, dark: true, errors }, null, 2));
  console.log(`Attachment files UI passed: a day-old unsent original swept at start, picked and pasted (${pasted}) pictures saved byte for byte in attachments/, the removed one not written, the model told the paths and view_image read the file, chips show the path after sending and reopening, the same screenshot pasted again reuses its file, the Agent switch off writes nothing and on before sending saves after all, a failed save shows a note while the message goes out, an older message keeps its workspace, light and dark.`);
} finally {
  await app?.close().catch(() => {});
  await provider.close();
  temp.cleanup();
}
