import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildDirectory, fakeProvider, tempWorkspace, launchFolder } from "../tests/helpers.mjs";

// Real desktop controls, downloads and file selection against disposable data only.
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const output = join(root, "tests/.tmp/ui-settings-transfer"), errors = [];
mkdirSync(output, { recursive: true });
let app, server, log = "";
const provider = await fakeProvider((_body, response, _n, request) => {
  assert.equal(request.method, "GET", "Settings must not invoke model inference");
  response.end(JSON.stringify({ data: [{ id: "test-model" }] }));
}, { metadata: true });
try {
  const probe = createServer(); await new Promise(resolve => probe.listen(0, "127.0.0.1", resolve));
  const port = probe.address().port; await new Promise(resolve => probe.close(resolve));
  const base = `http://127.0.0.1:${port}`, env = { ...process.env }, token = randomBytes(32).toString("hex");
  const fetch = (input, init = {}) => globalThis.fetch(input, { ...init, headers: { ...init.headers, "x-spark-desktop-session": token } });
  for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
  Object.assign(env, {
    // Written against the neutral presets, which a fresh profile stopped giving it when the bundled team arrived
    // (lib/team/defaultBots.ts, 2026-09-23): the counts and the bot it edits are the presets'.
    SPARK_DEFAULT_TEAM: "presets",
    NODE_ENV: "production", HOSTNAME: "127.0.0.1", PORT: String(port), SPARK_CHAT_DB: join(temp.path, "test.db"),
    SPARK_HTTP_TOKEN: token, SPARK_HTTP_ORIGIN: base,
    SPARK_CHAT_CONFIG_FILE: join(temp.path, "config.env"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: temp.path,
    OLLAMA_LAN_DISCOVERY: "false", TYPESAFE_ENABLED: "false", AGENT_AUTO_LEARN: "false", LLM_ENDPOINTS: "test",
    LLM_TEST_URL: provider.url, LLM_TEST_TYPE: "openai", LLM_TEST_LABEL: "Fixture provider", LLM_MODEL: "test-model", LLAMA_MODEL_DIRS: join(temp.path, "no-models"),
  });
  server = spawn(process.execPath, [join(root, buildDirectory(root, ".next-handoff"), "standalone/server.js")], { cwd: temp.path, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout.on("data", data => log += data); server.stderr.on("data", data => log += data);
  let ready = false;
  for (let i = 0; i < 150; i++) { if (server.exitCode !== null) throw new Error(log); try { if ((await fetch(base)).ok) { ready = true; break; } } catch { /* Startup. */ } await new Promise(resolve => setTimeout(resolve, 100)); }
  assert.ok(ready, "Isolated production server must start");
  const api = async (path, body, method = "POST") => {
    const response = await fetch(base + path, body ? { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
    assert.ok(response.ok, `${path}: ${response.status}`); return response.json();
  };
  await api("/api/tasks", { action: "create", name: "Portable research", prompt: "Summarize fixture notes.", bot_id: "coder", endpoint: "test", model: "test-model", next_run: Date.now() + 86400000, interval_minutes: 0, cron: "0 9 * * 1-5", timezone: "Europe/Prague" });
  await api("/api/ui-preferences", { theme: "light" }, "PATCH");
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [join(root, "scripts/ui-shell.cjs")], cwd: launchFolder(join(temp.path, "profile")), env: { ...env, SPARK_UI_URL: base, SPARK_UI_PROFILE: join(temp.path, "profile") } });
  const page = await app.firstWindow(); page.setDefaultTimeout(20000); page.on("pageerror", error => errors.push(error.message)); await page.emulateMedia({ reducedMotion: "reduce" });
  const capture = async name => {
    await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(); });
    await page.waitForTimeout(200);
    const value = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    writeFileSync(join(output, name), Buffer.from(value, "base64"));
  };
  const openSettings = async () => page.getByRole("button", { name: "Settings", exact: true }).click();
  await openSettings(); await page.getByRole("button", { name: "About", exact: true }).click();
  const about = page.getByRole("region", { name: "About Relay AI", exact: true });
  await about.getByText(version, { exact: true }).waitFor(); await about.getByText("@Igor Stanek™", { exact: true }).waitFor();
  assert.equal(await about.locator("dd").innerText(), version);
  await capture("about-light.png");
  await page.getByRole("button", { name: "Import & export", exact: true }).click();
  const exportCard = page.getByRole("region", { name: "Export bots and tasks", exact: true });
  const importCard = page.getByRole("region", { name: "Import bots and tasks", exact: true });
  await importCard.waitFor();
  const exportBox = await exportCard.boundingBox(), importBox = await importCard.boundingBox();
  assert.ok(importBox.y - (exportBox.y + exportBox.height) >= 12, "Export and import cards must have visible separation");
  const picker = page.getByRole("button", { name: "Choose configuration file", exact: true });
  const input = page.getByLabel("Import configuration file", { exact: true });
  assert.equal(await input.isVisible(), false, "Native unstyled file control must be hidden behind the themed button");
  assert.ok((await picker.boundingBox()).height >= 40, "Picker must remain an accessible touch target");
  await capture("transfer-light.png");
  const exportPath = join(temp.path, "exported.json");
  await app.evaluate(({ BrowserWindow }, path) => {
    globalThis.settingsDownload = "waiting";
    BrowserWindow.getAllWindows()[0].webContents.session.once("will-download", (_event, item) => {
      item.setSavePath(path); item.once("done", (_event, state) => globalThis.settingsDownload = state);
    });
  }, exportPath);
  await exportCard.getByRole("button", { name: "Export bots and tasks", exact: true }).click();
  let download;
  for (let i = 0; i < 100; i++) { download = await app.evaluate(() => globalThis.settingsDownload); if (download !== "waiting") break; await page.waitForTimeout(100); }
  assert.equal(download, "completed");
  const incoming = JSON.parse(readFileSync(exportPath, "utf8")); assert.equal(incoming.tasks.length, 1);
  // Keyboard activation must open the same native chooser used by pointer users.
  await picker.focus(); const chooserEvent = page.waitForEvent("filechooser"); await picker.press("Enter");
  await (await chooserEvent).setFiles({ name: "portable.json", mimeType: "application/json", buffer: Buffer.from("{invalid JSON") });
  const transferError = page.locator(".sp-bot-transfer").getByRole("alert");
  await transferError.waitFor(); assert.equal(await page.getByRole("button", { name: "Check compatibility", exact: true }).count(), 0);
  assert.equal((await api("/api/bots")).bots.length, 4, "Invalid file must leave stored bots unchanged");
  incoming.bots.find(bot => bot.id === "coder").name = "Portable Forge";
  // Reselect the same file name, verifying recovery without closing Settings.
  await input.setInputFiles({ name: "portable.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(incoming)) });
  await page.getByRole("button", { name: "Check compatibility", exact: true }).waitFor();
  assert.equal(await transferError.count(), 0);
  await page.getByRole("button", { name: "Check compatibility", exact: true }).click();
  const report = page.getByRole("region", { name: "Compatibility report", exact: true });
  await report.getByText("Ready to import paused", { exact: true }).waitFor();
  const confirmImport = page.getByRole("button", { name: "Import configuration", exact: true });
  assert.equal(await confirmImport.isDisabled(), true, "Preview must still require explicit confirmation");
  assert.equal((await api("/api/bots")).bots.length, 4); assert.equal((await api("/api/tasks")).tasks.length, 1);
  await report.getByRole("checkbox").check(); await confirmImport.click();
  await page.getByRole("status").filter({ hasText: "Imported 4 bots and 1 paused tasks" }).waitFor();
  const after = (await api("/api/bots")).bots, copied = after.find(bot => bot.name === "Portable Forge");
  assert.equal(after.length, 8); assert.notEqual(copied.id, "coder");
  const tasks = (await api("/api/tasks")).tasks, copiedTask = tasks.find(task => task.bot_id === copied.id);
  assert.equal(tasks.length, 2); assert.equal(copiedTask.enabled, 0); assert.equal(copiedTask.cron, "0 9 * * 1-5");
  await api("/api/ui-preferences", { theme: "dark" }, "PATCH"); await page.reload(); await openSettings();
  await page.getByRole("button", { name: "Import & export", exact: true }).click(); await capture("transfer-dark.png");
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(400, 780)); await page.waitForTimeout(250);
  const assertNoOverflow = async () => {
    const sizes = await page.locator(".sp-bot-transfer").evaluate(element => ({ client: element.clientWidth, scroll: element.scrollWidth, page: document.documentElement.scrollWidth, viewport: window.innerWidth }));
    assert.ok(sizes.scroll <= sizes.client + 1, `Transfer content must fit narrow width: ${JSON.stringify(sizes)}`);
    assert.ok(sizes.page <= sizes.viewport + 1, `Page must fit narrow width: ${JSON.stringify(sizes)}`);
  };
  await picker.scrollIntoViewIfNeeded(); await assertNoOverflow(); await capture("transfer-mobile-dark.png");
  const longName = `${"portable-config-".repeat(8)}.json`;
  await input.setInputFiles({ name: longName, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(incoming)) });
  await page.getByRole("button", { name: "Check compatibility", exact: true }).waitFor(); await assertNoOverflow();
  await picker.scrollIntoViewIfNeeded(); await capture("transfer-mobile-long-file.png");
  // The compact section picker replaces the grouped navigation buttons at this width.
  await page.getByRole("combobox", { name: "Settings section", exact: true }).selectOption({ label: "About" });
  await about.getByText(version, { exact: true }).waitFor();
  await capture("about-mobile-dark.png");
  assert.deepEqual(errors, []);
  writeFileSync(join(output, "proof.json"), JSON.stringify({ passed: true, version, buildDirectory: buildDirectory(root, ".next-handoff"), nativeControls: true, metadataProvider: "local fixture", inferenceRequests: false, clipboardWritten: false, checks: ["manifest version in About", "native export download", "keyboard file chooser", "invalid JSON recovery", "explicitly confirmed copy import", "imported tasks paused", "400px narrow layout"] }, null, 2));
  console.log(`PASS: About displays manifest version ${version}; separated light/dark transfer cards, keyboard file picker, native export, invalid JSON recovery, confirmed copy import with paused tasks, and 400px layout with a long filename. Isolated data/mock provider only. Screenshots: ${output}`);
} catch (error) {
  console.error(log.slice(-4000)); if (app) { const page = await app.firstWindow(); console.error((await page.locator("body").innerText()).slice(-6000)); console.error(errors); } throw error;
} finally {
  if (app) await app.close();
  if (server && server.exitCode === null) { const exited = once(server, "exit"); server.kill(); await exited; }
  await provider.close(); temp.cleanup();
}
