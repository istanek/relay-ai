import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appWindow, buildDirectory, fakeProvider, launchFolder, reply, tempWorkspace } from "../tests/helpers.mjs";

/**
 * A chat goes on after the app was closed, and after it died, in the middle of its work (lib/agent/restartContinuations.ts):
 * the real app over one profile, started three times. The first answer never comes and the window is closed; the second
 * start continues by itself and is killed while it writes a second task; the third start continues that one. Nobody
 * presses anything after a start. The same two ends with the switch off leave the chat where it was.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node scripts/ui-restart-continue.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace(), output = join(root, "tests/.tmp/ui-restart-continue");
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
mkdirSync(output, { recursive: true });
const errors = [], asked = [];
const said = body => body.messages.filter(message => message.role === "user").map(message => String(message.content));
/** Tasks whose next answer never comes: the app is ended while it waits. */
const held = new Set();
const provider = await fakeProvider((body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Restart fixture" }, finish_reason: "stop" }] }));
  const texts = said(body), task = ["Write the first report.", "Write the second report.", "Write the third report."].filter(text => texts.includes(text)).at(-1);
  asked.push({ task, continued: texts.some(text => text.startsWith("Continue the previous task.")) });
  if (held.has(task)) return;
  return reply(response, { content: `${task.replace("Write the", "The").replace(" report.", " report")} is finished.` });
}, { metadata: true });
const env = { ...process.env };
for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-preview"), SPARK_CHAT_PROFILE: join(temp.path, "profile"), SPARK_DEFAULT_TEAM: "presets",
  SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
  LLAMA_MODEL_DIRS: join(temp.path, "external"), LLAMA_PORT: "18097", OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
  LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "fixture-model", LLM_CONTEXT_TOKENS: "32768", LLM_MAX_TOKENS: "1024" });
delete env.ELECTRON_RUN_AS_NODE;
const launcher = join(temp.path, "launch.cjs");
writeFileSync(launcher, `const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); });
import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
let app;
async function open() {
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app); page.setDefaultTimeout(30000); page.on("pageerror", error => errors.push(error.message));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  return page;
}
/** The window is hidden: Playwright's own screenshot can wait for a frame that never comes, and the first capture gives
 * the last frame that was painted, which can be older than the page. The second one is of the page as it is. */
async function capture(name) {
  const take = () => app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
  await take(); await new Promise(resolve => setTimeout(resolve, 350));
  writeFileSync(join(output, name), Buffer.from(await take(), "base64"));
}
/** The chat as a person sees it once it went on: the marker, then the answer as the last turn, and nothing that asks
 * for Continue. The turn that was cut off keeps its own note above the marker, as after Continue by hand. */
async function wentOn(page, answer) {
  await page.getByText(answer, { exact: true }).waitFor();
  await page.getByRole("button", { name: "Continue task", exact: true }).waitFor({ state: "detached" });
  assert.equal(await page.locator(".sp-continued", { hasText: "Continued" }).count(), 1, "the chat shows that it was continued");
  const last = page.locator("article.sp-turn").last();
  assert.equal(await last.getByText(answer, { exact: true }).count(), 1, "the answer is in the last turn");
  assert.equal(await last.locator(".sp-run-outcome").count(), 0, "the last turn has no note about a run that ended early");
}
const gone = child => new Promise(resolve => { if (child.exitCode !== null || child.signalCode !== null) resolve(); else child.once("exit", resolve); });
/** The user closes Relay. */
async function close() { const child = app.process(), ended = gone(child); await app.close(); await ended; app = undefined; }
/** Relay dies: its whole process tree, with no chance to write anything. */
async function kill() {
  const child = app.process(), ended = gone(child);
  if (process.platform === "win32") spawnSync(join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  else child.kill("SIGKILL");
  await ended; app = undefined;
}
const until = async (what, done) => { const end = Date.now() + 30000; while (!done()) { if (Date.now() > end) throw new Error(`Timed out: ${what}`); await new Promise(resolve => setTimeout(resolve, 100)); } };
async function send(page, text) {
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await until(`the request of "${text}"`, () => asked.some(item => item.task === text));
}
const chats = page => page.evaluate(() => fetch("/api/conversations", { cache: "no-store" }).then(response => response.json()));
/** The chat of the last task, as the window shows it: opened from the list when the start did not open it. */
async function show(page, text) {
  if (!await page.locator(".sp-prompt .sp-said", { hasText: text }).count()) {
    const { conversations } = await chats(page);
    await page.locator(`[data-conversation-id="${conversations[0].id}"] button.sp-rail-item`).click();
  }
  await page.locator(".sp-prompt .sp-said", { hasText: text }).waitFor();
}
try {
  let page = await open();
  held.add("Write the first report."); await send(page, "Write the first report."); await close(); held.clear();
  page = await open(); await show(page, "Write the first report.");
  await wentOn(page, "The first report is finished.");
  await capture("after-close.png");
  assert.deepEqual(asked.filter(item => item.task === "Write the first report.").map(item => item.continued), [false, true]);

  await page.locator(".sp-new-chat").click();
  held.add("Write the second report."); await send(page, "Write the second report."); await kill(); held.clear();
  page = await open(); await show(page, "Write the second report.");
  await wentOn(page, "The second report is finished.");
  await capture("after-crash.png");
  assert.deepEqual(asked.filter(item => item.task === "Write the second report.").map(item => item.continued), [false, true]);
  assert.equal(asked.filter(item => item.task === "Write the first report.").length, 2, "a finished chat is left alone");

  // The switch, as a person finds it: on, and off once it is unticked and saved.
  const saved = await page.evaluate(async () => {
    const now = await fetch("/api/agent-settings", { cache: "no-store" }).then(response => response.json());
    const response = await fetch("/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...now.settings, revision: now.revision, continueAfterRestart: false }) });
    return { before: now.settings.continueAfterRestart, status: response.status, after: (await response.json()).settings?.continueAfterRestart };
  });
  assert.deepEqual(saved, { before: true, status: 200, after: false });
  await page.locator(".sp-new-chat").click();
  held.add("Write the third report."); await send(page, "Write the third report."); await close(); held.clear();
  page = await open(); await show(page, "Write the third report.");
  // Longer than the two ticks after which the chats above had gone on.
  await page.waitForTimeout(12000);
  assert.equal(asked.filter(item => item.task === "Write the third report.").length, 1, "off, the chat waits for Continue");
  await page.getByRole("button", { name: "Continue task", exact: true }).waitFor();
  await capture("switched-off.png");
  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ afterClose: true, afterCrash: true, offWaits: true, asked, errors }, null, 2));
  console.log("Restart UI passed: a chat goes on by itself after the app was closed and after it was killed, once each, and waits with the switch off.");
} finally {
  await app?.close().catch(() => {});
  await provider.close(); temp.cleanup();
}
