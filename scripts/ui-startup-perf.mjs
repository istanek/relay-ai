import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { appWindow, buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";

// Startup/click diagnostics only: isolated small profile, mock model catalog,
// actual native Electron window, own-surface captures. No inference or user data.
const root = resolve("."), build = buildDirectory(root, ".next-preview"), temp = tempWorkspace();
const output = resolve(process.env.SPARK_STARTUP_PERF_OUT || "tests/.tmp/ui-startup-perf");
mkdirSync(output, { recursive: true });
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const provider = await fakeProvider((_body, response) => response.end(JSON.stringify({ data: [{ id: "fixture-model" }] })), { metadata: true });
const env = { ...process.env };
for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: join(temp.path, "profile"),
  SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"),
  AGENT_WORKSPACE: temp.path, LLAMA_MODEL_DIRS: join(temp.path, "external"), OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false",
  LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_LABEL: "Fixture", LLM_TEST_TYPE: "openai", LLM_MODEL: "fixture-model" });
delete env.ELECTRON_RUN_AS_NODE;
const seeded = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", "./tests/register.mjs", "--input-type=module", "-e",
  "import {createConversation,addMessage,closeDb} from './lib/storage/db.ts'; for(let i=0;i<11;i++){const c=createConversation('Startup fixture '+i);addMessage(c.id,'user','Show the fixture.');addMessage(c.id,'assistant','Small public fixture. '.repeat(i===10?80:20));}closeDb();"],
  { cwd: root, env, encoding: "utf8", timeout: 60000 });
assert.equal(seeded.status, 0, seeded.stderr);
const launcher = join(temp.path, "startup-launcher.cjs");
writeFileSync(launcher, `const { app } = require('electron');
globalThis.__startupProbe = { began: Date.now(), events: [] };
app.on('browser-window-created', (_event, window) => {
  for(const event of ['ready-to-show','show']) window.on(event,()=>globalThis.__startupProbe.events.push({event,id:window.id,url:window.webContents.getURL(),at:Date.now()}));
  for(const event of ['dom-ready','did-finish-load']) window.webContents.on(event,()=>globalThis.__startupProbe.events.push({event,id:window.id,url:window.webContents.getURL(),at:Date.now()}));
});
import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
let app;
const errors = [], clicks = [], started = Date.now();
try {
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  const page = await appWindow(app), httpWindowAt = Date.now();
  page.on("pageerror", error => errors.push(error.message));
  await page.evaluate(() => {
    window.__startupPerf = { longtasks: [], loaf: [] };
    for (const [type, key] of [["longtask", "longtasks"], ["long-animation-frame", "loaf"]]) {
      try { new PerformanceObserver(list => { for (const entry of list.getEntries()) window.__startupPerf[key].push({ at: entry.startTime, duration: entry.duration, blocking: entry.blockingDuration }); }).observe({ type, buffered: true }); } catch { /* Older Chromium. */ }
    }
  });
  const menuClick = async (label, locator, selector) => {
    await page.evaluate(selector => {
      window.__startupClick = new Promise(resolve => {
        let began = 0, observer;
        const finish = value => { observer?.disconnect(); clearTimeout(timer); document.removeEventListener("click", click, true); resolve(value); };
        const check = () => {
          if (!document.querySelector(selector)?.getClientRects().length) return;
          observer?.disconnect(); const dom = performance.now() - began;
          requestAnimationFrame(() => setTimeout(() => finish({ clickAt: began, eventToDomMs: dom, eventToAfterFrameMs: performance.now() - began }), 0));
        };
        const click = () => { began = performance.now(); observer = new MutationObserver(check); observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true }); check(); };
        const timer = setTimeout(() => finish({ error: "No visible response to click within 15 seconds." }), 15000);
        document.addEventListener("click", click, { once: true, capture: true });
      });
    }, selector);
    await locator.click();
    const timing = await page.evaluate(() => window.__startupClick);
    clicks.push({ label, ...timing }); console.log(JSON.stringify(clicks.at(-1)));
    assert.equal(timing.error, undefined, label);
  };
  const settings = () => page.getByRole("button", { name: "Settings", exact: true });
  const close = () => page.getByRole("button", { name: "Close settings", exact: true });
  // 2026-11-12: closing Settings is answered by the chat panel coming back, not by ".sp-stream". The app starts on a
  // new chat, and since 2.0.0 (commit c88b31e of 2026-10-14; "The new-chat greeting and composer form one group" in
  // docs/releases/RELEASE-2.0.0.md) an empty chat has no transcript area: ".sp-chat-empty > .sp-stream" is
  // display: none (app/focusedChat.css) and the greeting sits with the composer, so the stream never became visible
  // and the click counted as unanswered after 15 s. ".sp-panel" is the chat itself (app/page.tsx), with or without
  // turns; it has no box while Settings is open, because its layout carries `hidden` (app/ResizableReviewLayout.tsx).
  const chat = ".sp-chat-layout > .sp-panel";
  await menuClick("First settings (data ready)", settings(), ".sp-settings-body");
  await menuClick("First appearance", page.getByRole("region", { name: "Settings", exact: true }).getByRole("button", { name: "Appearance", exact: true }), '[role="group"][aria-label="Color theme"]');
  await menuClick("First close to chat", close(), chat);
  await page.waitForTimeout(Math.max(0, 7000 - (Date.now() - httpWindowAt)));
  await menuClick("Warm settings (data ready)", settings(), ".sp-settings-body");
  await menuClick("Warm close to chat", close(), chat);
  const shell = await app.evaluate(async ({ app, BrowserWindow }) => {
    const basic = await app.getGPUInfo("basic").catch(() => null);
    return { architecture: process.arch, electron: process.versions.electron, chrome: process.versions.chrome,
      gpu: app.getGPUFeatureStatus(), gpuInfo: basic ? { devices: basic.gpuDevice?.map(device => ({ active: device.active, vendor: device.vendorString, renderer: device.deviceString, driverVendor: device.driverVendor, driverVersion: device.driverVersion })),
        glRenderer: basic.auxAttributes?.glRenderer, glVendor: basic.auxAttributes?.glVendor, glVersion: basic.auxAttributes?.glVersion, displayType: basic.auxAttributes?.displayType } : null,
      lifecycle: globalThis.__startupProbe,
      window: BrowserWindow.getAllWindows().filter(window => window.webContents.getURL().startsWith("http")).map(window => ({ visible: window.isVisible(), focused: window.isFocused(), bounds: window.getContentBounds() })) };
  });
  const renderer = await page.evaluate(() => ({ ...window.__startupPerf, navigation: performance.getEntriesByType("navigation").map(entry => ({ responseEnd: entry.responseEnd, domInteractive: entry.domInteractive, domContentLoadedEventEnd: entry.domContentLoadedEventEnd, loadEventEnd: entry.loadEventEnd })),
    paint: performance.getEntriesByType("paint").map(entry => ({ name: entry.name, at: entry.startTime })), resources: performance.getEntriesByType("resource").filter(entry => new URL(entry.name).pathname.startsWith("/api/")).map(entry => ({ path: new URL(entry.name).pathname, start: entry.startTime, responseEnd: entry.responseEnd, duration: entry.duration })),
    timeOrigin: performance.timeOrigin, visibility: document.visibilityState, dpr: devicePixelRatio }));
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http")).webContents.capturePage()).toPNG().toString("base64"));
  writeFileSync(join(output, "startup.png"), Buffer.from(png, "base64"));
  const result = { created: new Date().toISOString(), build, buildId: readFileSync(join(root, build, "BUILD_ID"), "utf8").trim(),
    isolated: true, seededChats: 11, nodeArchitecture: process.arch, durationMs: Date.now() - started, httpWindowMs: httpWindowAt - started, clicks, shell, renderer, errors };
  writeFileSync(join(output, "results.json"), JSON.stringify(result, null, 2));
  assert.deepEqual(errors, []); console.log(`PASS startup click measurement: ${output}`);
} finally { await app?.close().catch(() => {}); await provider.close(); temp.cleanup(); }
