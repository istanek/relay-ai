import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { appWindow, buildDirectory, fakeProvider, reply, tempWorkspace, launchFolder } from "../tests/helpers.mjs";

/**
 * Keys at rest in the real app (lib/security/secretStore.ts), with the real safeStorage (DPAPI on Windows) on a temporary
 * profile. The profile starts with a Jev key in plain text in config.env, as 1.0.6 left it: the first start moves it
 * into config.secrets.json and leaves every other byte. A connection key entered in Settings goes into the store, not
 * config.env; the store holds ciphertext that only the main process's bridge decrypts; the mock provider receives the
 * right Bearer; a model's command that reads config.env and the store pauses for approval even in Auto mode and,
 * approved, finds no key; after a restart the key still reaches the provider and nothing moves again. config.env keeps a
 * saved-encrypted:NAME marker per key: a key 1.0.6 saved again in plain text replaces the stored one at the next start
 * and the Jev key it did not touch stays; a store that does not open (another computer's ciphertext) is kept aside,
 * Settings names the keys, and saving Settings keeps their markers, so the keys open again once the store is back.
 * Later in a session: when the OS store refuses to encrypt, a key entered then stays plain text until a start moves it,
 * the stored key keeps its marker and Settings stays open saying so; when another program holds the store, the save is
 * refused and nothing is written. Every key is a random marker and no value is printed. Captures only the app's own window.
 *
 *   SPARK_PLAYWRIGHT_MODULE=<playwright/index.mjs> SPARK_BUILD_DIR=.next-check node --experimental-strip-types --no-warnings --import ./tests/register.mjs scripts/ui-keys-at-rest.mjs
 */
const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();
const workspace = join(temp.path, "workspace"), profile = join(temp.path, "profile"), output = join(root, "tests/.tmp/ui-keys-at-rest");
for (const folder of [workspace, profile, output]) mkdirSync(folder, { recursive: true });
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
const marker = randomBytes(6).toString("hex"), connectionKey = `app-${marker}-connection-key`, jevKey = `app-${marker}-jev-key`, reenteredKey = `app-${marker}-reentered-key`, laterKey = `app-${marker}-later-key`;
// The connection key the provider must receive now: the one entered in Settings, later the one 1.0.6 saved again, last
// the one entered while the OS store failed.
let expectedKey = connectionKey;
const config = join(profile, "config.env"), store = join(profile, "config.secrets.json"), logFile = join(profile, "logs", "spark-chat.log");
// What the model's command prints: both files, so the test sees exactly what a command could read.
const PROBE = `Get-Content -Raw -LiteralPath '${config}'; Get-Content -Raw -LiteralPath '${store}'`;
const results = { marker, checks: {} };
const errors = [], authorizations = [];
let app, page, toolResult = "";
const provider = await fakeProvider(async (body, response, _count, request) => {
  if (request.method === "GET") return response.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
  authorizations.push(request.headers.authorization === `Bearer ${expectedKey}`);
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: "Keys fixture" }, finish_reason: "stop" }] }));
  const lastUser = body.messages.findLastIndex(message => message.role === "user"), user = body.messages[lastUser];
  const tool = body.messages.slice(lastUser + 1).find(message => message.role === "tool");
  if (tool) { toolResult = typeof tool.content === "string" ? tool.content : JSON.stringify(tool.content); return reply(response, { content: "Keys checked." }); }
  const text = JSON.stringify(user?.content ?? "");
  // 2026-11-12: a command declares its file outputs (run_command's `outputs`, "[] = none", lib/tools/tools.ts, since
  // be2471a of 2026-10-22). Without the declaration the run is not finished: its "Declared output scope" check fails
  // (lib/review/verification.ts) and the completion decision asks for the answer again (handleBlocked in
  // lib/agent/runLoopCompletion.ts), so "Keys checked." was in the chat twice, as two responses. The probe only
  // reads two files and writes none.
  if (text.includes("Read the configuration")) return reply(response, { calls: [{ name: "run_command", args: { command: PROBE, outputs: [] } }] });
  // A distinct answer per step, so a reopened conversation's earlier answer never satisfies a later wait.
  return reply(response, { content: text.includes("after 1.0.6") ? "Answer after 1.0.6." : text.includes("store came back") ? "Answer after the store came back."
    : text.includes("store failed") ? "Answer after the store failed." : "Restart works." });
}, { metadata: true });
const freePort = async () => { const probe = createServer(); await new Promise(done => probe.listen(0, "127.0.0.1", done)); const { port } = probe.address(); await new Promise(done => probe.close(done)); return port; };
const capture = async name => {
  await app.evaluate(async ({ BrowserWindow }) => { await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }); });
  await page.waitForTimeout(350);
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString("base64"));
  writeFileSync(join(output, name), Buffer.from(png, "base64"));
};
/** The store, decrypted by the main process's own bridge; only names and whether the values match come back. */
const storeContents = (connection = connectionKey) => app.evaluate((_electron, { data, keys }) => {
  const values = JSON.parse(globalThis.__sparkChatSecureStorage.decrypt(data));
  return { names: Object.keys(values).sort(), matches: Object.fromEntries(Object.entries(keys).map(([name, value]) => [name, values[name] === value])) };
}, { data: JSON.parse(readFileSync(store, "utf8")).data, keys: { LLM_TEST_KEY: connection, TYPESAFE_API_KEY: jevKey } });
const markers = () => readFileSync(config, "utf8").split(/\r?\n/).filter(line => /^(?:LLM_TEST_KEY|TYPESAFE_API_KEY)=/.test(line)).sort();
const MARKED = ["LLM_TEST_KEY=saved-encrypted:LLM_TEST_KEY", "TYPESAFE_API_KEY=saved-encrypted:TYPESAFE_API_KEY"];
const plainOnDisk = path => { const text = readFileSync(path, "utf8"); return text.includes(marker) || (path === store && Buffer.from(JSON.parse(text).data, "base64").toString("latin1").includes(marker)); };

const env = { ...process.env };
for (const name of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(name)) delete env[name];
for (const name of ["ELECTRON_RUN_AS_NODE", "PORT", "HOSTNAME"]) delete env[name];
Object.assign(env, { NODE_ENV: "production", SPARK_BUILD_DIR: buildDirectory(root, ".next-check"), SPARK_CHAT_PROFILE: profile, SPARK_DEFAULT_TEAM: "presets",
  SPARK_CHAT_DB: join(profile, "spark-chat.db"), SPARK_AGENT_HOME: join(temp.path, "agent"), AGENT_WORKSPACE: workspace, LLAMA_MODEL_DIRS: join(temp.path, "external"),
  LLAMA_PORT: String(await freePort()), OLLAMA_LAN_DISCOVERY: "false", AGENT_AUTO_LEARN: "false" });
const launcher = join(temp.path, "launch.cjs");
// An error in the main process goes to stderr, not to Electron's modal dialog on the desktop of whoever runs the check.
writeFileSync(launcher, `process.on('uncaughtException', error => { console.error('[ui-keys-at-rest]', error); }); const { app } = require('electron'); app.on('browser-window-created', (_event, window) => { window.show = () => {}; window.showInactive = () => {}; window.webContents.setBackgroundThrottling(false); }); import(${JSON.stringify(pathToFileURL(join(root, "electron/main.js")).href)});`);
const launch = async () => {
  app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [launcher], cwd: launchFolder(env.SPARK_CHAT_PROFILE), env, timeout: 60000 });
  page = await appWindow(app); page.setDefaultTimeout(30000); page.on("pageerror", error => errors.push(error.message));
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
};
const send = async (text, answer) => {
  await page.getByRole("textbox", { name: "Message", exact: true }).fill(text);
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  return page.getByText(answer, { exact: true }).waitFor({ timeout: 60000 });
};
// 2026-12-19, the redesigned Settings (app/AgentSettings.tsx): the footer's Save settings is offered only while something
// is unsaved and keeps Settings open. The save that closes Settings, as every save did before the redesign, is the one
// asked for on leaving: × with unsaved changes raises "Unsaved changes in …. Save before leaving?", and its Save settings
// closes Settings unless the save brought a key notice (save(true), closeAfterSave). The saves that this check expects
// to close Settings by themselves, and the one it expects to stay open with the notice, take that way.
const saveAndLeave = async settings => {
  await settings.getByRole("button", { name: "Close settings", exact: true }).click();
  await settings.getByRole("group", { name: "Unsaved changes", exact: true }).getByRole("button", { name: "Save settings", exact: true }).click();
};
// A step that pressed Save settings without having changed anything now changes something that is no key first, because
// nothing is saved and nothing is asked on leaving without an unsaved change: the connection's optional Model ID, to the
// one model the server lists anyway or back to none. No key, no marker and no later step depends on it.
const changeModelId = async card => {
  const advanced = card.locator("details.sp-advanced");
  if (!await advanced.evaluate(element => element.open)) await advanced.locator("summary").click();
  const field = card.getByRole("textbox", { name: "Model ID (optional)", exact: true });
  await field.fill(await field.inputValue() ? "" : "fixture-model");
};

try {
  // As 1.0.6 saved it: the Jev key in plain text among ordinary settings, CRLF and a comment included.
  const original = [`# Saved by RTX SPARK AI 1.0.6\r\n`, `LLM_ENDPOINTS=test\r\n`, `LLM_TEST_URL=${provider.url}\r\n`, "LLM_TEST_LABEL=Fixture\r\n", "LLM_TEST_TYPE=openai\r\n",
    "LLM_MODEL=fixture-model\r\n", "LLM_CONTEXT_TOKENS=32768\r\n", "LLM_MAX_TOKENS=1024\r\n", `TYPESAFE_API_KEY=${jevKey}\r\n`, "TYPESAFE_ENABLED=false\r\n"];
  writeFileSync(config, original.join(""));
  await launch();

  // First start: the plain key moved into the store; every other byte of config.env is as it was, and its line is now a marker.
  assert.equal(readFileSync(config, "utf8"), original.map(line => line.startsWith("TYPESAFE_API_KEY=") ? `TYPESAFE_API_KEY=saved-encrypted:TYPESAFE_API_KEY\r\n` : line).join(""), "only the key value left config.env; the line is a marker");
  assert.equal(plainOnDisk(config), false, "config.env holds no key value, only a marker");
  assert.equal(existsSync(store), true); assert.equal(plainOnDisk(store), false, "the store holds ciphertext");
  assert.deepEqual(await storeContents(), { names: ["TYPESAFE_API_KEY"], matches: { LLM_TEST_KEY: false, TYPESAFE_API_KEY: true } });
  const migrated = readFileSync(logFile, "utf8").split("\n").filter(line => line.includes('"secrets.migrated"')).map(line => JSON.parse(line));
  assert.equal(migrated.length, 1); assert.deepEqual([migrated[0].count, migrated[0].names], [1, ["TYPESAFE_API_KEY"]]);
  results.checks.migratedOnFirstStart = true;

  // A connection key entered in Settings goes into the store.
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  // The redesign's sentence for keys kept by the operating system's store; without it Settings says "Keys are stored on this device."
  await settings.getByText(/Keys are encrypted by your operating system\./).waitFor();
  const card = settings.getByRole("region", { name: "Fixture", exact: true });
  await card.getByRole("button", { name: /Fixture/ }).click();
  await card.getByLabel("API key", { exact: true }).fill(connectionKey);
  await capture("settings-connection-key.png");
  const saved = page.waitForResponse(response => response.url().endsWith("/api/agent-settings") && response.request().method() === "POST");
  await saveAndLeave(settings);
  const savedResponse = await saved, savedBody = await savedResponse.json();
  assert.equal(savedResponse.status(), 200, savedBody.error); assert.equal(savedBody.keyProtection, "os");
  assert.ok(!JSON.stringify(savedBody).includes(marker), "the settings response carries no key");
  // A save that brought no key notice closes Settings by itself.
  await settings.waitFor({ state: "hidden" });
  assert.equal(plainOnDisk(config), false, "config.env holds no plain key");
  // The saved keys are present only as markers, never as values or empty lines.
  assert.match(readFileSync(config, "utf8"), /^LLM_TEST_KEY=saved-encrypted:LLM_TEST_KEY$/m);
  assert.match(readFileSync(config, "utf8"), /^TYPESAFE_API_KEY=saved-encrypted:TYPESAFE_API_KEY$/m);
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
  assert.match(report.keys.note, /^2 saved keys encrypted with the operating system's key store in config\.secrets\.json; config\.env holds only markers\. 1 moved out of config\.env at this start\./);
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
  await app.close(); app = undefined;

  // 1.0.6 on the same profile: it saves config.env with the markers it read and the connection key entered there again.
  writeFileSync(config, readFileSync(config, "utf8").replace("LLM_TEST_KEY=saved-encrypted:LLM_TEST_KEY", `LLM_TEST_KEY=${reenteredKey}`));
  expectedKey = reenteredKey;
  await launch();
  await send("A message after 1.0.6 saved Settings.", "Answer after 1.0.6.");
  assert.deepEqual(markers(), MARKED, "the key 1.0.6 saved moved in and left its marker");
  assert.deepEqual(await storeContents(reenteredKey), { names: ["LLM_TEST_KEY", "TYPESAFE_API_KEY"], matches: { LLM_TEST_KEY: true, TYPESAFE_API_KEY: true } }, "the Jev key 1.0.6 did not touch is kept");
  assert.ok(authorizations.at(-1), "the provider receives the key entered in 1.0.6");
  results.checks.olderVersionSave = true;
  await app.close(); app = undefined;

  // A store that does not open at a start (another computer's ciphertext): kept aside, never overwritten; Settings
  // names the keys, and saving Settings keeps their markers instead of blanking them.
  const goodStore = readFileSync(store), foreign = JSON.parse(goodStore.toString("utf8"));
  foreign.data = Buffer.from(`not this user's ciphertext ${marker}`).toString("base64");
  writeFileSync(store, JSON.stringify(foreign));
  await launch();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const closed = page.getByRole("region", { name: "Settings", exact: true });
  await closed.getByText(/2 saved keys \(LLM_TEST_KEY, TYPESAFE_API_KEY\) marked in config\.env are not in the store: enter them again in Settings\./).waitFor();
  await capture("settings-keys-not-opened.png");
  // The save still knows neither key: what it changes is the connection's Model ID (changeModelId above).
  const unopened = closed.getByRole("region", { name: "Fixture", exact: true });
  await unopened.getByRole("button", { name: /Fixture/ }).click();
  await changeModelId(unopened);
  const resave = page.waitForResponse(response => response.url().endsWith("/api/agent-settings") && response.request().method() === "POST");
  await saveAndLeave(closed);
  const resaved = await resave;
  assert.equal(resaved.status(), 200, (await resaved.json()).error);
  // The notice after this save is the one Settings opened with, no new one: Settings closes by itself.
  await closed.waitFor({ state: "hidden" });
  assert.deepEqual(markers(), MARKED, "a Settings save that did not know the keys keeps their markers");
  const keptAside = readdirSync(profile).filter(name => /^config\.secrets\.unreadable-.+\.json$/.test(name));
  assert.equal(keptAside.length, 1, "the store that did not open is kept aside");
  const notOpened = await page.evaluate(async () => (await fetch("/api/diagnostics", { cache: "no-store" })).json());
  assert.deepEqual(notOpened.keys.notOpened, ["LLM_TEST_KEY", "TYPESAFE_API_KEY"]); assert.equal(notOpened.keys.unreadable, true);
  results.checks.storeNotOpened = notOpened.keys.note;
  await app.close(); app = undefined;

  // The store comes back (here: its own file again): every key opens, nothing was lost.
  writeFileSync(store, goodStore);
  await launch();
  await send("A message after the store came back.", "Answer after the store came back.");
  assert.ok(authorizations.at(-1), "the stored key reaches the provider again");
  const back = await page.evaluate(async () => (await fetch("/api/diagnostics", { cache: "no-store" })).json());
  assert.equal(back.keys.protection, "os"); assert.deepEqual(back.keys.notOpened, []); assert.equal(back.keys.saved, 2);
  for (const path of [config, store, logFile]) assert.equal(plainOnDisk(path), false, path);
  results.checks.storeBack = true;

  // The OS store refuses to encrypt during the session (the bridge swapped for one whose encrypt throws): a key entered
  // now is saved in plain text until a start moves it, the stored Jev key keeps its marker, and Settings stays open
  // saying so instead of closing.
  await app.evaluate(() => {
    const bridge = globalThis.__sparkChatSecureStorage;
    globalThis.__sparkChatSecureStorageKept = bridge;
    globalThis.__sparkChatSecureStorage = Object.freeze({ isAvailable: bridge.isAvailable, decrypt: bridge.decrypt, encrypt() { throw new Error("fixture: the OS store refused"); } });
  });
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const failing = page.getByRole("region", { name: "Settings", exact: true });
  const later = failing.getByRole("region", { name: "Fixture", exact: true });
  await later.getByRole("button", { name: /Fixture/ }).click();
  await later.getByLabel("API key", { exact: true }).fill(laterKey);
  const failedSave = page.waitForResponse(response => response.url().endsWith("/api/agent-settings") && response.request().method() === "POST");
  // The same save on leaving that closed Settings twice above: with the notice it brings, Settings stays open.
  await saveAndLeave(failing);
  const failedResponse = await failedSave, failedBody = await failedResponse.json();
  assert.equal(failedResponse.status(), 200, failedBody.error); assert.equal(failedBody.keyProtection, "plaintext");
  // The redesign says the two things in two places: the notice stands above the form as the server worded it, and the
  // footer's status says "Settings saved." (before, one paragraph began with "Settings saved. ").
  await failing.getByText(/^The operating system's key store failed to save keys .*2 saved keys already in config\.secrets\.json stay encrypted there/).waitFor();
  await failing.getByText("Settings saved.", { exact: true }).waitFor();
  await capture("settings-store-failed.png");
  const failedConfig = readFileSync(config, "utf8");
  assert.match(failedConfig, new RegExp(`^LLM_TEST_KEY=${laterKey}$`, "m"), "the key entered now is plain text until a start moves it");
  assert.match(failedConfig, /^TYPESAFE_API_KEY=saved-encrypted:TYPESAFE_API_KEY$/m, "the key the store holds keeps its marker");
  expectedKey = laterKey;
  results.checks.storeFailedAtSave = true;

  // Another program holds the store while the owner saves again: refused, nothing written, and the dialog says why.
  const held = `${store}.held`, heldConfig = readFileSync(config);
  renameSync(store, held); mkdirSync(store);
  // Saving again takes an unsaved change: the Model ID once more, no key (changeModelId above).
  await changeModelId(later);
  const refusedSave = page.waitForResponse(response => response.url().endsWith("/api/agent-settings") && response.request().method() === "POST");
  await failing.getByRole("button", { name: "Save settings", exact: true }).click();
  assert.equal((await refusedSave).status(), 400);
  await failing.getByText(/^Nothing was saved: the encrypted key store \(config\.secrets\.json\) could not be read/).waitFor();
  await capture("settings-store-held.png");
  assert.deepEqual(readFileSync(config), heldConfig, "config.env is untouched");
  renameSync(store, join(temp.path, "held-store-folder")); renameSync(held, store);
  await app.evaluate(() => { globalThis.__sparkChatSecureStorage = globalThis.__sparkChatSecureStorageKept; });
  results.checks.storeHeldAtSave = true;
  await app.close(); app = undefined;

  // A start that can encrypt moves the key that stayed plain; the provider receives it and no file holds a key.
  await launch();
  await send("A message after the store failed.", "Answer after the store failed.");
  assert.ok(authorizations.at(-1), "the key entered while the store failed reaches the provider");
  assert.deepEqual(markers(), MARKED);
  assert.deepEqual(await storeContents(laterKey), { names: ["LLM_TEST_KEY", "TYPESAFE_API_KEY"], matches: { LLM_TEST_KEY: true, TYPESAFE_API_KEY: true } });
  for (const path of [config, store, logFile]) assert.equal(plainOnDisk(path), false, path);
  results.checks.movedAfterFailure = true;
  assert.deepEqual(errors, []);
  results.passed = true;
  writeFileSync(join(output, "proof.json"), JSON.stringify(results, null, 2));
  console.log(`PASS keys at rest in the real app: migrated, saved encrypted, Bearer from the store, command found no key, restart works, a 1.0.6 save keeps the other keys, a store that did not open keeps its markers, a failing OS store keeps the stored key's marker and says so, a held store refuses the save. Evidence: ${output}`);
} finally {
  await app?.close().catch(() => {});
  await provider.close();
  // The temporary profile (fixture markers only, encrypted for this user) stays in tests/.tmp for inspection; that folder is cleaned later.
}
