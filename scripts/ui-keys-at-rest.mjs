import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { fakeProvider, reply, tempWorkspace } from "../tests/helpers.mjs";

/**
 * Keys at rest in the real app (lib/secretStore.ts), with the real safeStorage (DPAPI on Windows) on a temporary
 * profile. The profile starts with a Jev key in plain text in config.env, as 1.0.6 left it: the first start moves it
 * into config.secrets.json and leaves every other byte. A connection key entered in Settings goes into the store, not
 * config.env; the store holds ciphertext that only the main process's bridge decrypts; the mock provider receives the
 * right Bearer; a model's command that reads config.env and the store pauses for approval even in Auto mode and,
 * approved, finds no key; after a restart the key still reaches the provider and nothing moves again. Every key is a
 * random marker and no value is printed. Captures only the app's own window.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node --experimental-strip-types --no-warnings --import ./tests/register.mjs scripts/ui-keys-at-rest.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const workspace = join(temp.path, "workspace"), profile = join(temp.path, "profile"), output = join(root, "tests/.tmp/ui-keys-at-rest");
for (const folder of [workspace, profile, output]) mkdirSync(folder, { recursive: true });
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const marker = randomBytes(6).toString("hex"), connectionKey = `app-${marker}-connection-key`, jevKey = `app-${marker}-jev-key`;
const config = join(profile, "config.env"), store = join(profile, "config.secrets.json"), logFile = join(profile, "logs", "spark-chat.log");
// What the model's command prints: both files, so the test sees exactly what a command could read.
const PROBE = `Get-Content -Raw -LiteralPath '${config}'; Get-Content -Raw -LiteralPath '${store}'`;
const results = { marker, checks: {} };
const errors = [], authorizations = [];
let app, page, toolResult = "";
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
  authorizations.push(request.headers.authorization === `Bearer ${connectionKey}`);
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Keys fixture" }, finish_reason: "stop" }] }));
  const lastUser = body.messages.findLastIndex(message => message.role === "user"), user = body.messages[lastUser];
  const tool = body.messages.slice(lastUser + 1).find(message => message.role === "tool");
  if (tool) { toolResult = typeof tool.content === "string" ? tool.content : JSON.stringify(tool.content); return reply(response, { content: "Keys checked." }); }
  if (JSON.stringify(user?.content ?? "").includes("Read the configuration")) return reply(response, { calls: [{ name: "run_command", args: { command: PROBE } }] });
  return reply(response, { content: "Restart works." });
}, { metadata: true });
const freePort = async () => { const probe = createServer(); await new Promise(done => probe.listen(0, "127.0.0.1", done)); const { port } = probe.address(); await new Promise(done => probe.close(done)); return port; };
const capture = async name => {
  await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
  await page.waitForTimeout(350);
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
  writeFileSync(join(output, name), Buffer.from(png, "base64"));
};
/** The store, decrypted by the main process's own bridge; only names and whether the values match come back. */
const storeContents = () => app.evaluate((_electron, { data, keys }) => {
  const values = JSON.parse(globalThis.__sparkChatSecureStorage.decrypt(data));
  return { names: Object.keys(values).sort(), matches: Object.fromEntries(Object.entries(keys).map(([name, value]) => [name, values[name] === value])) };
}, { data: JSON.parse(readFileSync(store, "utf8")).data, keys: { LLM_TEST_KEY: connectionKey, TYPESAFE_API_KEY: jevKey } });
const plainOnDisk = path => { const text = readFileSync(path, "utf8"); return text.includes(marker) || (path === store && Buffer.from(JSON.parse(text).data, "base64").toString("latin1").includes(marker)); };

const env = { ...process.env };
for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
for (const name of ["ELECTRON_RUN_AS_NODE", "PORT", "HOSTNAME"]) delete env[name];
Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: process.env.SPARK_BUILD_DIR || ".next-check", SPARK_CHAT_PROFILE: profile, SPARK_DEFAULT_TEAM: "presets",
  SPARK_CHAT_DB: join(profile, "spark-chat.db"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: workspace, LLAMA_MODEL_DIRS: join(temp.path, "external"),
  LLAMA_PORT: String(await freePort()), OLLAMA_LAN_DISCOVERY: "false", AGENT_AUTO_LEARN: "false" });
const launcher = join(temp.path, "launch.cjs");
// An error in the main process goes to stderr, not to Electron's modal dialog on the desktop of whoever runs the check.
writeFileSync(launcher, `process.on('uncaughtException', error => { console.error('[ui-keys-at-rest]', error); }); const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
const launch = async () => {
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], env, timeout: 60000 });
  page = await app.firstWindow(); page.setDefaultTimeout(30000); page.on("pageerror", error => errors.push(error.message));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
};
const send = async (text, answer) => {
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  return page.getByText(answer, { exact: true }).waitFor({ timeout: 60000 });
};

try {
  // As 1.0.6 saved it: the Jev key in plain text among ordinary settings, CRLF and a comment included.
  const original = [`# Saved by RTX SPARK AI 1.0.6\r\n`, `LLM_ENDPOINTS=test\r\n`, `LLM_TEST_URL=${provider.url}\r\n`, "LLM_TEST_LABEL=Fixture\r\n", "LLM_TEST_TYPE=openai\r\n",
    "LLM_MODEL=fixture-model\r\n", "LLM_CONTEXT_TOKENS=32768\r\n", "LLM_MAX_TOKENS=1024\r\n", `TYPESAFE_API_KEY=${jevKey}\r\n`, "TYPESAFE_ENABLED=false\r\n"];
  writeFileSync(config, original.join(""));
  await launch();

  // First start: the plain key moved into the store; every other byte of config.env is as it was.
  assert.equal(readFileSync(config, "utf8"), original.filter(line => !line.startsWith("TYPESAFE_API_KEY=")).join(""), "only the key line left config.env");
  assert.equal(existsSync(store), true); assert.equal(plainOnDisk(store), false, "the store holds ciphertext");
  assert.deepEqual(await storeContents(), { names: ["TYPESAFE_API_KEY"], matches: { LLM_TEST_KEY: false, TYPESAFE_API_KEY: true } });
  const migrated = readFileSync(logFile, "utf8").split("\n").filter(line => line.includes('"secrets.migrated"')).map(line => JSON.parse(line));
  assert.equal(migrated.length, 1); assert.deepEqual([migrated[0].count, migrated[0].names], [1, ["TYPESAFE_API_KEY"]]);
  results.checks.migratedOnFirstStart = true;

  // A connection key entered in Settings goes into the store.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await settings.getByText("Keys stay on this device, encrypted with the operating system’s key store.").waitFor();
  const card = settings.getByRole("region", { name: "Fixture", exact: true });
  await card.getByRole("button", { name: /Fixture/ }).click();
  await card.getByLabel("API key", { exact: true }).fill(connectionKey);
  await capture("settings-connection-key.png");
  const saved = page.waitForResponse(response => response.url().endsWith("/api/agent-settings") && response.request().method() === "POST");
  await settings.getByRole("button", { name: "Save settings", exact: true }).click();
  const savedResponse = await saved, savedBody = await savedResponse.json();
  assert.equal(savedResponse.status(), 200, savedBody.error); assert.equal(savedBody.keyProtection, "os");
  assert.ok(!JSON.stringify(savedBody).includes(marker), "the settings response carries no key");
  await settings.waitFor({ state: "hidden" });
  assert.equal(plainOnDisk(config), false, "config.env holds no plain key");
  assert.doesNotMatch(readFileSync(config, "utf8"), /^LLM_TEST_KEY=|^TYPESAFE_API_KEY=/m);
  assert.equal(plainOnDisk(store), false);
  assert.deepEqual(await storeContents(), { names: ["LLM_TEST_KEY", "TYPESAFE_API_KEY"], matches: { LLM_TEST_KEY: true, TYPESAFE_API_KEY: true } });
  results.checks.settingsKeyInStore = true;

  // The model's command reads config.env and the store: Auto mode asks first, and approved it finds no key.
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("Read the configuration files.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  const approval = page.getByRole("region", { name: "Approval required", exact: true });
  await approval.getByText("Approval required even in Auto mode", { exact: true }).waitFor({ timeout: 60000 });
  await approval.getByText(/Reaches for the app's saved keys/).waitFor();
  await capture("approval-key-store.png");
  await approval.getByRole("button", { name: "Approve once", exact: true }).click();
  await page.getByText("Keys checked.", { exact: true }).waitFor({ timeout: 60000 });
  assert.match(toolResult, /LLM_TEST_URL=/, "the command did read config.env");
  assert.match(toolResult, /spark-chat-secrets/, "and the store");
  assert.ok(!toolResult.includes(marker), "no key in what the command could read");
  assert.ok(authorizations.length > 0 && authorizations.every(Boolean), "every model request carried the key from the store");
  results.checks.commandFoundNoKey = true;

  // Diagnostics says how the keys are kept, once, and carries none.
  const report = await page.evaluate(async () => (await fetch("/api/diagnostics", { cache: "no-store" })).json());
  assert.equal(report.keys.protection, "os"); assert.equal(report.keys.saved, 2);
  assert.match(report.keys.note, /^2 saved keys encrypted with the operating system's key store in config\.secrets\.json; config\.env holds none\. 1 moved out of config\.env at this start\./);
  assert.ok(!JSON.stringify(report).includes(marker));
  results.checks.diagnostics = report.keys.note;
  await app.close(); app = undefined;

  // A restart: the key still reaches the provider, nothing moves again, and no file or log holds a key.
  const calls = authorizations.length;
  await launch();
  await send("Second message after the restart.", "Restart works.");
  assert.ok(authorizations.length > calls && authorizations.every(Boolean), "the key from the store after a restart");
  assert.equal(readFileSync(logFile, "utf8").split('"secrets.migrated"').length, 2, "nothing moved at the second start");
  for (const path of [config, store, logFile]) assert.equal(plainOnDisk(path), false, path);
  results.checks.restart = true;
  await capture("after-restart.png");
  assert.deepEqual(errors, []);
  results.passed = true;
  writeFileSync(join(output, "proof.json"), JSON.stringify(results, null, 2));
  console.log(`PASS keys at rest in the real app: migrated, saved encrypted, Bearer from the store, command found no key, restart works. Evidence: ${output}`);
} finally {
  await app?.close().catch(() => {});
  await provider.close();
  // The temporary profile (fixture markers only, encrypted for this user) stays in tests/.tmp for inspection; that folder is cleaned later.
}
