import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { createCanvas } from "@napi-rs/canvas";
import { buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";
import { sessionFetch, standaloneSession } from "./ui-standalone-session.mjs";
import { activeBot, backToChat, configureBot, selectBot } from "./bot-menu-driver.mjs";
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const c = createCanvas(768, 512), ctx = c.getContext("2d"); ctx.fillStyle = "#7b55b7"; ctx.fillRect(0, 0, 768, 512); ctx.fillStyle = "#f8d56c"; ctx.beginPath(); ctx.arc(384, 256, 110, 0, 2 * Math.PI); ctx.fill();
const png = c.toBuffer("image/png"), errors = []; let app, server, log = "", generations = 0;
const provider = await fakeProvider((body, response, _n, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
  assert.equal(request.url, "/v1/images/generations", "Only requested mock icon generation may use inference"); generations++;
  response.end(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }));
}, { metadata: true });
try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve)); const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`, env = { ...process.env };
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  // The presets, not the bundled team: this script names Forge, Scout and Sage throughout (lib/team/defaultBots.ts, 2026-09-23).
  Object.assign(env, { SPARK_DEFAULT_TEAM: "presets", NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port), SPARK_CHAT_DB: join(temp.path, "test.db"), SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", LLM_ENDPOINTS: "test", LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Fixture provider", LLM_MODEL: "test-model", IMAGE_GENERATOR_ENDPOINT: "test", IMAGE_GENERATOR_MODEL: "image-fixture", LLAMA_MODEL_DIRS: join(temp.path, "no-models") });
  Object.assign(env, standaloneSession(base).env);
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next-preview"), "standalone/server.js")], { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", bytes => log += bytes); server.stderr.on("data", bytes => log += bytes);
  let ready = false;
  for (let i = 0; i < 150; i++) { if (server.exitCode !== null) throw new Error(log); try { if ((await sessionFetch(env, base)).ok) { ready = true; break; } } catch { /* Startup. */ } await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.ok(ready); delete env.ELECTRON_RUN_AS_NODE;
  const api = async (path, body, method = "POST") => { const response = await sessionFetch(env, base + path, body ? { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined); assert.ok(response.ok, `${path}: ${response.status}`); return response.json(); };
  await api("/api/tasks", { action: "create", name: "Portable research", prompt: "Summarize fixture notes.", bot_id: "coder", endpoint: "test", model: "test-model", next_run: Date.now() + 86400000, interval_minutes: 0, cron: "0 9 * * 1-5", timezone: "Europe/Prague" });
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  const page = await app.firstWindow(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(30000); page.on("pageerror", e => errors.push(e.message)); await page.emulateMedia({ reducedMotion: "reduce" });
  const output = join(root, "tests/.tmp/ui-bot-transfer"); mkdirSync(output, { recursive: true });
  const exportPath = join(temp.path, "exported-bots.json");
  await app.evaluate(({ BrowserWindow }, path) => {
    globalThis.transferDownload = "waiting";
    BrowserWindow.getAllWindows()[0].webContents.session.once("will-download", (_event, item) => {
      item.setSavePath(path);
      item.once("done", (_event, state) => { globalThis.transferDownload = state; });
    });
  }, exportPath);
  async function capture(name) { await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); }); await page.waitForTimeout(250); const value = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64")); writeFileSync(join(output, name), Buffer.from(value, "base64")); }
  const botTab = activeBot(page, "Forge");
  await selectBot(page, "Forge"); await configureBot(page, "Forge");
  const dialog = page.getByRole("dialog", { name: "Bot settings", exact: true });
  await dialog.getByRole("button", { name: "Change avatar", exact: true }).click();
  await dialog.getByLabel("Icon description", { exact: true }).fill("A purple bot with a gold circular face"); await dialog.getByRole("button", { name: "Generate icon", exact: true }).click();
  await dialog.getByRole("button", { name: "Use this icon", exact: true }).waitFor(); assert.equal((await api("/api/bots")).bots.find(b => b.id === "coder").avatarImage, undefined);
  await dialog.locator(".sp-icon-proposal").scrollIntoViewIfNeeded(); await capture("icon-preview.png");
  await dialog.getByRole("button", { name: "Discard icon", exact: true }).click(); assert.equal(await dialog.locator(".sp-icon-proposal").count(), 0);
  await dialog.getByRole("button", { name: "Generate icon", exact: true }).click(); await dialog.getByRole("button", { name: "Use this icon", exact: true }).click();
  assert.equal((await api("/api/bots")).bots.find(b => b.id === "coder").avatarImage, undefined);
  await dialog.getByRole("button", { name: "Save bot", exact: true }).click(); await dialog.waitFor({ state: "hidden" });
  const savedIcon = (await api("/api/bots")).bots.find(b => b.id === "coder").avatarImage; assert.ok(savedIcon.startsWith("data:image/png;base64,")); assert.ok(savedIcon.length <= 65536); assert.equal(generations, 2);
  await backToChat(page); const visibleIcon = botTab.locator("img"); await visibleIcon.waitFor(); assert.equal(await visibleIcon.evaluate(i => i.naturalWidth), 96); assert.ok((await visibleIcon.boundingBox()).width <= 30);
  await page.reload(); await botTab.locator("img").waitFor();
  console.log("Icon preview, discard, save and reload passed.");
  // Both transfer workflows now share Import & export. Only the bots and tasks bundle should be downloaded.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "Import & export", exact: true }).click();
  await page.getByRole("button", { name: "Export bots and tasks", exact: true }).click();
  let downloadState;
  for (let i = 0; i < 100; i++) { downloadState = await app.evaluate(() => globalThis.transferDownload); if (downloadState !== "waiting") break; await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.equal(downloadState, "completed", "Electron must save the requested export");
  const exported = JSON.parse(readFileSync(exportPath, "utf8")); assert.equal(exported.bots.find(b => b.id === "coder").avatarImage, savedIcon); assert.equal(exported.tasks.length, 1);
  console.log("Native Electron export download passed.");
  const incoming = structuredClone(exported); incoming.bots.find(b => b.id === "coder").name = "Portable Forge";
  for (const bot of incoming.bots) { bot.endpoint = "old-server"; bot.model = "missing-model"; }
  incoming.connections.push({ id: "old-server", label: "Source server", type: "openai" });
  Object.assign(incoming.tasks[0], { endpoint: "old-server", model: "missing-model", workspace: "relative/source-folder" });
  await page.getByLabel("Import configuration file", { exact: true }).setInputFiles({ name: "portable.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(incoming)) });
  await page.getByRole("button", { name: "Check compatibility", exact: true }).click(); const report = page.getByRole("region", { name: "Compatibility report", exact: true });
  await report.getByText("Fix these issues before importing", { exact: true }).waitFor(); assert.equal(await page.getByRole("button", { name: "Import configuration", exact: true }).isDisabled(), true);
  await report.scrollIntoViewIfNeeded(); await capture("compatibility-issues.png");
  await page.getByLabel("Destination connection 1", { exact: true }).selectOption("test"); await report.waitFor({ state: "hidden" });
  await page.getByLabel("Destination model 1", { exact: true }).fill("test-model"); await page.getByLabel("Destination workspace 1", { exact: true }).fill(temp.path);
  await page.getByRole("button", { name: "Check compatibility", exact: true }).click(); await report.getByText("Ready to import paused", { exact: true }).waitFor();
  assert.equal((await api("/api/bots")).bots.length, 4); assert.equal((await api("/api/tasks")).tasks.length, 1); assert.equal(await page.getByRole("button", { name: "Import configuration", exact: true }).isDisabled(), true);
  await report.getByRole("checkbox").check(); await capture("compatibility-ready.png"); await page.getByRole("button", { name: "Import configuration", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "Imported 4 bots and 1 paused tasks" }).waitFor();
  console.log("Compatibility mappings and confirmed import passed.");
  const after = (await api("/api/bots")).bots, copied = after.find(b => b.name === "Portable Forge"); assert.equal(after.length, 8); assert.equal(copied.avatarImage, savedIcon); assert.notEqual(copied.id, "coder");
  const jobs = (await api("/api/tasks")).tasks; assert.equal(jobs.length, 2); const imported = jobs.find(t => t.bot_id === copied.id); assert.equal(imported.enabled, 0); assert.equal(imported.workspace, temp.path); assert.equal(imported.model, "test-model"); assert.equal(imported.cron, "0 9 * * 1-5");
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await selectBot(page, "Portable Forge"); await configureBot(page, "Portable Forge");
  await dialog.getByRole("button", { name: "Change avatar", exact: true }).click();
  await dialog.getByRole("button", { name: "Use emoji instead", exact: true }).click();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await dialog.getByRole("button", { name: "Discard changes", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal((await api("/api/bots")).bots.find(b => b.id === copied.id).avatarImage, savedIcon);
  await api("/api/ui-preferences", { theme: "dark" }, "PATCH"); await page.reload(); await selectBot(page, "Portable Forge"); await configureBot(page, "Portable Forge"); await dialog.getByRole("button", { name: "Change avatar", exact: true }).click(); await capture("icon-settings-dark.png");
  assert.deepEqual(errors, []); assert.equal(generations, 2);
  console.log("PASS: icon preview/discard/explicit selection/save/reload/cancel, 96px storage and existing avatar layout; export download, compatibility errors, mappings invalidate approval, explicit import, paused schedules and embedded icon portability. Mock services and isolated storage only.");
} catch (error) {
  console.error(log.slice(-4000)); if (app) { const page = await app.firstWindow(); console.error((await page.locator("body").innerText()).slice(-6000)); console.error(errors); } throw error;
} finally {
  if (app) await app.close(); if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  await provider.close(); temp.cleanup();
}
