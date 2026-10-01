import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";
import { configPath, loadSecrets, protectionNote, scanConfig, secretProtection, SECRET_STORE_FILE } from "../lib/secretStore.ts";
import { saveConfigValues } from "../lib/credentials.ts";
import { commandEnvironment } from "../lib/commandEnvironment.ts";
import { destructiveCommand } from "../lib/commandSafety.ts";
import { log } from "../lib/log.ts";
import { closeDb, createConversation, finishRun } from "../lib/db.ts";
import { diagnosticsReport } from "../lib/diagnostics.ts";
import { readConfig, resolveEndpoint } from "../lib/provider.ts";
import { listModels } from "../lib/modelDiscovery.ts";
import { connectionSettings } from "../lib/connections.ts";
import { getBot, saveBot } from "../lib/bots.ts";
import { exportBotBundle, previewBotImport } from "../lib/botTransfer.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/harnessSettings.ts";
import { beginRun, stopRun } from "../lib/runs.ts";
import { executeTool } from "../lib/tools.ts";
import { decideApproval, pendingApprovals } from "../lib/toolApprovals.ts";
import { GET as settingsGet, POST as settingsPost } from "../app/api/agent-settings/route.ts";

/*
 * Keys at rest (lib/secretStore.ts) with a fake safeStorage: AES-GCM under a key per "computer", so the store holds
 * real ciphertext and another computer's store does not open. Every key is a random marker, never a real value; a
 * desktop start is played the way electron/main.js does it (config.env into process.env, then the server's loadSecrets).
 */
const initial = { ...process.env }, launch = globalThis.__sparkChatLaunchEnvironment, cwd = process.cwd(), cleanups = [];
const HOST = ["__sparkChatSecureStorage", "__sparkChatProfileConfigFile", "__sparkChatSecrets", "__sparkChatSecretsWarned", "__sparkChatSecretsLoaded", "__sparkChatConfigFiles", "sparkBotTransferPreviews", "sparkToolApprovals"];
afterEach(async () => {
  process.chdir(cwd);
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb();
  for (const key of HOST) delete globalThis[key];
  globalThis.__sparkChatLaunchEnvironment = launch;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

function fakeSafeStorage({ available = true } = {}) {
  const key = randomBytes(32), state = { available, failEncrypt: false, encrypted: 0 };
  return { state, isAvailable: () => state.available,
    encrypt(value) {
      if (state.failEncrypt) throw new Error("fixture: the OS store refused");
      state.encrypted++;
      const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv), data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
    },
    decrypt(value) {
      const bytes = Buffer.from(value, "base64"), decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
    } };
}

/** A desktop profile: config.env as Settings or an older version left it, the bridge, the launch environment and a log. */
function desktop({ storage = fakeSafeStorage(), launched = {}, provider = "http://127.0.0.1:1/v1" } = {}) {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const root = temp.path, marker = randomBytes(6).toString("hex"), key = name => `app-${marker}-${name}`;
  useProvider(provider, { AGENT_WORKSPACE: root, SPARK_AGENT_HOME: join(root, "agent"), SPARK_LOG_DIR: join(root, "logs"), SPARK_MCP_SERVERS: "", IMAGE_GENERATOR_ENDPOINT: "" });
  delete process.env.LLM_TEST_KEY;
  const config = join(root, "config.env");
  process.env.SPARK_CHAT_CONFIG_FILE = config;
  globalThis.__sparkChatProfileConfigFile = config;
  globalThis.__sparkChatSecureStorage = storage;
  // The launch without any key of this machine's own environment, plus the test's: main.js never replaces those.
  globalThis.__sparkChatLaunchEnvironment = Object.freeze({ ...Object.fromEntries(Object.entries(launch).filter(([name]) => !/KEY|TOKEN|SECRET|PASSWORD|^LLM_|^SPARK_MCP/i.test(name))), ...launched });
  for (const name of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD/i.test(name) && !(name in launched)) delete process.env[name];
  Object.assign(process.env, launched);
  delete globalThis.__sparkChatSecrets; delete globalThis.__sparkChatSecretsWarned;
  // The packaged server's working directory has no .env.local of its own.
  process.chdir(root);
  return { root, marker, key, config, storage, store: join(root, SECRET_STORE_FILE), logFile: join(root, "logs", "spark-chat.log") };
}
/** electron/main.js's loadConfig: the first value of a name wins and a launch variable is never replaced. */
function mainLoad(path) {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    if (/^\s*#/.test(line) || !line.includes("=")) continue;
    const index = line.indexOf("="), name = line.slice(0, index).trim(), value = line.slice(index + 1).trim();
    if (name && process.env[name] === undefined) process.env[name] = value;
  }
}
/** A server start: the store loads once per process, so each simulated start is a new one. */
function start() { delete globalThis.__sparkChatSecretsLoaded; return loadSecrets(); }
const storeValues = (profile, storage = profile.storage) => JSON.parse(storage.decrypt(JSON.parse(readFileSync(profile.store, "utf8")).data));
const logText = profile => existsSync(profile.logFile) ? readFileSync(profile.logFile, "utf8") : "";
const mcpConfig = token => Buffer.from(JSON.stringify([{ id: "fixture", name: "Fixture", enabled: false, transport: "http", url: "https://mcp.invalid/mcp", command: "", args: [], cwd: "", env: {}, token }])).toString("base64");

test("a key saved in Settings goes into the encrypted store: config.env keeps no value and the provider gets the right Bearer", async () => {
  const requests = [];
  const provider = await fakeProvider((_body, response, _n, request) => { requests.push(request.headers.authorization); response.end(JSON.stringify({ data: [{ id: "test-model" }] })); }, { metadata: true });
  cleanups.push(() => provider.close());
  const profile = desktop({ provider: provider.url });
  writeFileSync(profile.config, `LLM_ENDPOINTS=test\nLLM_TEST_URL=${provider.url}\nLLM_TEST_TYPE=openai\nLLM_TEST_LABEL=Test\n`);
  mainLoad(profile.config); start();
  const draft = { ...connectionSettings(), endpoints: connectionSettings().endpoints.map(endpoint => ({ ...endpoint, apiKey: profile.key("connection") })) };
  const settings = harnessSettings();
  const response = await settingsPost(new Request("http://localhost/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...settings, connections: draft, typeSafeEnabled: false, typeSafeApiKey: profile.key("jev") }) }));
  const saved = await response.json();
  assert.equal(response.status, 200, saved.error);
  assert.equal(saved.keyProtection, "os");
  assert.equal(saved.connections.endpoints[0].keyConfigured, true);
  assert.ok(!JSON.stringify(saved).includes(profile.marker), "the settings response never carries a key");

  const text = readFileSync(profile.config, "utf8");
  assert.ok(!text.includes(profile.marker), "config.env holds no key");
  assert.doesNotMatch(text, /^LLM_TEST_KEY=|^TYPESAFE_API_KEY=/m, "not even an empty line for a saved key");
  assert.match(text, /^LLM_TEST_URL=/m); assert.match(text, /^LLM_API_KEY=$/m, "a removal stays a blank override");
  const raw = readFileSync(profile.store, "utf8");
  assert.ok(!raw.includes(profile.marker) && !Buffer.from(JSON.parse(raw).data, "base64").toString("latin1").includes(profile.marker), "the store holds ciphertext only");
  assert.deepEqual(Object.keys(storeValues(profile)).sort(), ["LLM_TEST_KEY", "TYPESAFE_API_KEY"]);
  assert.equal(storeValues(profile).LLM_TEST_KEY, profile.key("connection"));

  // Readers find the decrypted key in memory, and the provider receives it.
  assert.equal(readConfig().endpoints[0].apiKey, profile.key("connection"));
  assert.equal((await listModels(resolveEndpoint("test"))).models[0], "test-model");
  assert.equal(requests.at(-1), `Bearer ${profile.key("connection")}`);
  assert.equal((await (await settingsGet()).json()).keyProtection, "os");

  // A restart: process.env starts from the launch again, config.env has nothing, the store has everything.
  for (const name of ["LLM_TEST_KEY", "TYPESAFE_API_KEY"]) delete process.env[name];
  mainLoad(profile.config); const state = start();
  assert.deepEqual(state.migrated, [], "nothing left to move");
  assert.equal(process.env.LLM_TEST_KEY, profile.key("connection")); assert.equal(process.env.TYPESAFE_API_KEY, profile.key("jev"));
  await listModels(resolveEndpoint("test"));
  assert.equal(requests.at(-1), `Bearer ${profile.key("connection")}`);

  // Removing a key drops it from the store and leaves the blank that keeps a fallback file from bringing it back.
  saveConfigValues({ TYPESAFE_API_KEY: "" });
  assert.match(readFileSync(profile.config, "utf8"), /^TYPESAFE_API_KEY=$/m);
  assert.deepEqual(Object.keys(storeValues(profile)), ["LLM_TEST_KEY"]);
});

test("migration moves only the keys out of config.env, leaves every other byte, logs names only and is idempotent", () => {
  const profile = desktop({ launched: { TYPESAFE_API_KEY: "user-launched-jev-key" } });
  const { key, marker } = profile;
  const lines = [
    "\uFEFF# RTX SPARK AI\r\n", "LLM_ENDPOINTS=test,nvidia\r\n", `LLM_TEST_KEY=${key("connection")}\r\n`, "LLM_TEST_CONTEXT_TOKENS=32768\r\n",
    `# LLM_OLD_KEY=${key("commented")}\r\n`, "\r\n", `  LLM_NVIDIA_KEY =  ${key("nvidia")}  \n`, "SEARCH_BRAVE_KEY=\n", `HF_TOKEN=${key("hf")}\n`,
    `LLM_NVIDIA_KEY=${key("shadowed")}\n`, `export LLM_EXPORTED_KEY=${key("exported")}\n`, `SPARK_MCP_SERVERS=${mcpConfig(key("mcp-token"))}\n`,
    `TYPESAFE_API_KEY=${key("jev")}\n`, "SPARK_HTTP_TOKEN=not-a-saved-key\n", "IMAGE_GENERATOR_SIZE=1024x1024",
  ];
  const original = Buffer.from(lines.join(""), "utf8");
  writeFileSync(profile.config, original);
  mainLoad(profile.config);
  const state = start();

  const kept = [0, 1, 3, 4, 5, 7, 10, 13, 14].map(index => lines[index]).join("");
  assert.equal(readFileSync(profile.config).toString("utf8"), kept, "every byte but the key lines stays, CRLF, BOM, comments and the last line without a newline included");
  assert.deepEqual(state.migrated.sort(), ["HF_TOKEN", "LLM_NVIDIA_KEY", "LLM_TEST_KEY", "SPARK_MCP_SERVERS", "TYPESAFE_API_KEY"]);
  assert.equal(state.protection, "os");
  // Next.js calls register() a second time in the same server: it changes nothing and keeps what moved.
  const writes = profile.storage.state.encrypted;
  assert.deepEqual(loadSecrets().migrated.sort(), state.migrated); assert.equal(profile.storage.state.encrypted, writes);
  const stored = storeValues(profile);
  assert.deepEqual(stored, { HF_TOKEN: key("hf"), LLM_NVIDIA_KEY: key("nvidia"), LLM_TEST_KEY: key("connection"), SPARK_MCP_SERVERS: mcpConfig(key("mcp-token")), TYPESAFE_API_KEY: key("jev") },
    "the first value of a name is the one in use; a blank, a comment and a non-key stay in config.env");
  assert.equal(process.env.TYPESAFE_API_KEY, "user-launched-jev-key", "a variable the app was launched with still wins");
  assert.equal(process.env.LLM_NVIDIA_KEY, key("nvidia"));

  const entries = logText(profile).trim().split("\n").map(line => JSON.parse(line)), migrated = entries.filter(entry => entry.event === "secrets.migrated");
  assert.equal(migrated.length, 1); assert.equal(migrated[0].count, 5); assert.deepEqual(migrated[0].names.sort(), state.migrated);
  assert.ok(!logText(profile).includes(marker), "the log names keys, never their values");

  // A second start: nothing moves, nothing is rewritten, and the keys come from the store.
  const before = readFileSync(profile.config), storeBefore = readFileSync(profile.store), encrypted = profile.storage.state.encrypted;
  for (const name of Object.keys(stored)) delete process.env[name];
  process.env.LLM_TEST_KEY = "from-dev-env-local";
  mainLoad(profile.config);
  const again = start();
  assert.deepEqual(again.migrated, []); assert.deepEqual(readFileSync(profile.config), before); assert.deepEqual(readFileSync(profile.store), storeBefore);
  assert.equal(profile.storage.state.encrypted, encrypted, "no write at all");
  assert.equal(process.env.LLM_TEST_KEY, key("connection"), "the stored key outranks a development .env.local value");
  assert.equal(process.env.SPARK_MCP_SERVERS, mcpConfig(key("mcp-token")));
  assert.equal(logText(profile).split("secrets.migrated").length, 2, "said once");

  // An older version that removed a key writes a blank: the next start drops it from the store too.
  writeFileSync(profile.config, Buffer.concat([readFileSync(profile.config), Buffer.from("\nHF_TOKEN=\n")]));
  delete process.env.HF_TOKEN; mainLoad(profile.config);
  start();
  assert.equal(storeValues(profile).HF_TOKEN, undefined); assert.equal(process.env.HF_TOKEN, "");
});

test("scanConfig reads config.env exactly as electron/main.js does", () => {
  const scan = scanConfig(Buffer.from("A_KEY=1\nA_KEY=2\n#B_KEY=3\nC_KEY=\nC_KEY=4\n=x\nLLM_X_CONTEXT_TOKENS=8\nHF_TOKEN = 5 "));
  assert.deepEqual(scan.plain, { A_KEY: "1", HF_TOKEN: "5" });
  assert.deepEqual(scan.blank, ["C_KEY"]);
  assert.equal(scan.rest.toString(), "#B_KEY=3\nC_KEY=\n=x\nLLM_X_CONTEXT_TOKENS=8\n");
});

test("without the OS key store keys stay plain text in config.env, nothing is lost and Diagnostics says so once", () => {
  // Not the desktop app: no bridge.
  const plain = desktop();
  delete globalThis.__sparkChatSecureStorage;
  writeFileSync(plain.config, `HF_TOKEN=${plain.key("hf")}\n`);
  const before = readFileSync(plain.config); mainLoad(plain.config);
  assert.deepEqual(start(), { protection: "plaintext", reason: "no-desktop", store: null, names: [], migrated: [], unreadable: false });
  assert.deepEqual(readFileSync(plain.config), before);
  saveConfigValues({ SEARCH_BRAVE_KEY: plain.key("brave") });
  assert.match(readFileSync(plain.config, "utf8"), new RegExp(`^SEARCH_BRAVE_KEY=${plain.key("brave")}$`, "m"), "as before this change");
  assert.equal(existsSync(plain.store), false);
  assert.match(diagnosticsReport().keys.note, /plain text/);
});

test("an OS store that is unavailable or fails keeps the plain keys and says so once", () => {
  const profile = desktop({ storage: fakeSafeStorage({ available: false }) });
  writeFileSync(profile.config, `LLM_TEST_KEY=${profile.key("connection")}\nLLM_TEST_LABEL=Test\n`);
  const before = readFileSync(profile.config); mainLoad(profile.config);
  assert.equal(start().reason, "unavailable");
  assert.deepEqual(readFileSync(profile.config), before); assert.equal(process.env.LLM_TEST_KEY, profile.key("connection"));
  assert.match(logText(profile), /"level":"warn","event":"secrets.plaintext".*"reason":"unavailable"/);

  // Available, but encrypting fails: the migration leaves config.env alone and each save falls back to plain text.
  profile.storage.state.available = true; profile.storage.state.failEncrypt = true;
  const failed = start();
  assert.deepEqual([failed.protection, failed.reason], ["plaintext", "failed"]);
  assert.deepEqual(readFileSync(profile.config), before, "no key leaves config.env unless the store holds it");
  assert.equal(existsSync(profile.store), false);
  saveConfigValues({ TYPESAFE_API_KEY: profile.key("jev") }); saveConfigValues({ HF_TOKEN: profile.key("hf") });
  const text = readFileSync(profile.config, "utf8");
  assert.ok(text.includes(`TYPESAFE_API_KEY=${profile.key("jev")}`) && text.includes(`HF_TOKEN=${profile.key("hf")}`), "never lost");
  assert.equal(process.env.TYPESAFE_API_KEY, profile.key("jev"));
  assert.equal(logText(profile).match(/"reason":"failed"/g)?.length, 1, "the fallback is logged once");
  const keys = diagnosticsReport().keys;
  assert.deepEqual([keys.protection, keys.saved], ["plaintext", 0]); assert.match(keys.note, /encrypting them with the operating system's key store failed/);

  // The next start that can encrypt moves all of them.
  profile.storage.state.failEncrypt = false;
  assert.deepEqual(start().migrated.sort(), ["HF_TOKEN", "LLM_TEST_KEY", "TYPESAFE_API_KEY"]);
  assert.ok(!readFileSync(profile.config, "utf8").includes(profile.marker));
  assert.match(readFileSync(profile.config, "utf8"), /^LLM_TEST_LABEL=Test$/m);
});

test("a config file other than the profile's own stays a plain input", () => {
  const profile = desktop();
  const custom = join(profile.root, "custom.env");
  writeFileSync(custom, `TYPESAFE_API_KEY=${profile.key("jev")}\n`);
  process.env.SPARK_CHAT_CONFIG_FILE = custom;
  assert.equal(configPath(), custom);
  const before = readFileSync(custom);
  assert.equal(start().reason, "custom-config");
  assert.deepEqual(readFileSync(custom), before);
  saveConfigValues({ HF_TOKEN: profile.key("hf") });
  assert.ok(readFileSync(custom, "utf8").includes(`HF_TOKEN=${profile.key("hf")}`));
  assert.equal(existsSync(profile.store), false);
});

test("a store another computer encrypted is kept aside; keys entered again go into a new store", () => {
  const profile = desktop();
  writeFileSync(profile.config, `LLM_TEST_KEY=${profile.key("old")}\nLLM_TEST_LABEL=Test\n`);
  mainLoad(profile.config); start();
  const copied = readFileSync(profile.store);

  // The same profile on another computer: a different OS key.
  delete process.env.LLM_TEST_KEY;
  globalThis.__sparkChatSecureStorage = fakeSafeStorage();
  mainLoad(profile.config);
  const state = start();
  assert.equal(state.unreadable, true); assert.equal(process.env.LLM_TEST_KEY, undefined);
  assert.match(protectionNote(state), /cannot be decrypted by this user on this computer/);
  assert.match(diagnosticsReport().keys.note, /Enter them again in Settings/);
  assert.deepEqual(readFileSync(profile.store), copied, "untouched until a key is entered again");

  saveConfigValues({ LLM_TEST_KEY: profile.key("new") });
  const aside = readdirSync(profile.root).filter(name => name.startsWith("config.secrets.unreadable-"));
  assert.equal(aside.length, 1); assert.deepEqual(readFileSync(join(profile.root, aside[0])), copied, "the old store is kept, never overwritten");
  assert.deepEqual(storeValues(profile, globalThis.__sparkChatSecureStorage), { LLM_TEST_KEY: profile.key("new") });
  assert.equal(secretProtection().unreadable, false);
});

test("Diagnostics, the log and an export never carry a key; an import lists the connections whose key must be entered again", async () => {
  const provider = await fakeProvider((_body, response) => response.end(JSON.stringify({ data: [{ id: "test-model" }] })), { metadata: true });
  cleanups.push(() => provider.close());
  const profile = desktop({ provider: provider.url });
  writeFileSync(profile.config, `LLM_TEST_KEY=${profile.key("connection")}\nSEARCH_BRAVE_KEY=${profile.key("brave")}\nSPARK_MCP_SERVERS=${mcpConfig(profile.key("mcp-token"))}\n`);
  mainLoad(profile.config); start();
  log("warn", "fixture.failure", { error: `upstream said ${profile.key("connection")} and ${profile.key("mcp-token")} were wrong` });
  const report = diagnosticsReport();
  assert.ok(!JSON.stringify(report).includes(profile.marker), "Diagnostics carries no key");
  assert.equal(report.keys.protection, "os"); assert.equal(report.keys.saved, 3); assert.equal(report.keys.movedAtStart, 3);
  assert.match(report.keys.note, /^3 saved keys encrypted with the operating system's key store in config\.secrets\.json; config\.env holds none\. 3 moved out of config\.env at this start\. A program running as this user can still decrypt them\.$/);
  assert.ok(logText(profile).includes("fixture.failure") && !logText(profile).includes(profile.marker), "the log masks keys by value");

  saveBot({ ...getBot(), endpoint: "test", model: "test-model", instructions: `Use ${profile.key("connection")} when asked.` });
  const bundle = exportBotBundle(), exported = JSON.stringify(bundle);
  assert.ok(!exported.includes(profile.marker), "the export carries no key"); assert.equal(bundle.redacted, true);
  assert.deepEqual(bundle.connections, [{ id: "test", label: "Test", type: "openai", keyRequired: true }], "only whether a key is needed");

  // The same export on a computer whose connection has no key yet.
  saveConfigValues({ LLM_TEST_KEY: "" });
  const missing = await previewBotImport(bundle, { mode: "copy", models: [], workspaces: [] });
  const issue = missing.issues.find(item => item.subject === "API key: Test");
  assert.ok(issue, JSON.stringify(missing.issues)); assert.match(issue.message, /Keys are never exported, and none is saved for it here/); assert.match(issue.fix, /Settings > Connections > Test/);
  saveConfigValues({ LLM_TEST_KEY: profile.key("entered-again") });
  const ready = await previewBotImport(bundle, { mode: "copy", models: [], workspaces: [] });
  assert.equal(ready.issues.some(item => item.subject.startsWith("API key:")), false);
  // An export from an older version says nothing about keys, so nothing is claimed.
  const older = structuredClone(bundle); delete older.connections[0].keyRequired; saveConfigValues({ LLM_TEST_KEY: "" });
  assert.equal((await previewBotImport(older, { mode: "copy", models: [], workspaces: [] })).issues.some(item => item.subject.startsWith("API key:")), false);
});

test("a model's command gets no stored key's name and finds no key in config.env", () => {
  const profile = desktop({ launched: { HF_TOKEN: "user-own-hf-token", FIXTURE_TOOL_HOME: "user-tool" } });
  writeFileSync(profile.config, `HF_TOKEN=${profile.key("hf")}\nLLM_TEST_LABEL=Test\n`);
  mainLoad(profile.config); start();
  const env = commandEnvironment();
  assert.equal(env.HF_TOKEN, undefined, "a name the store holds stays out, like the config.env name it was");
  assert.equal(env.FIXTURE_TOOL_HOME, "user-tool");
  assert.ok(!readFileSync(profile.config, "utf8").includes(profile.marker));
});

test("a command that names the key files or asks the OS to decrypt waits for the owner, ordinary commands do not", () => {
  for (const command of [
    "Get-Content $env:APPDATA\\spark-chat\\config.env", "type \"%APPDATA%\\spark-chat\\config.env\"", "cat ~/AppData/Roaming/spark-chat/config.secrets.json",
    "Select-String -Path C:\\Users\\me\\AppData\\Roaming\\spark-chat\\config.env -Pattern KEY", "cd $env:APPDATA\\spark-chat; Get-Content config.env",
    "Add-Type -AssemblyName System.Security; [Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, 'CurrentUser')",
    "python -c \"import win32crypt; print(win32crypt.CryptUnprotectData(blob))\"", "python -c \"from ctypes import windll; windll.crypt32.CryptUnprotectData(0)\"",
    "node -e \"require('electron').safeStorage.decryptString(buffer)\"", "(Get-Content 'Local State' | ConvertFrom-Json).os_crypt.encrypted_key",
    "security find-generic-password -w -s 'RTX SPARK AI Safe Storage'", "Unprotect-CmsMessage -Path secret.p7m", "pip install dpapi",
  ]) {
    const risk = destructiveCommand(command);
    assert.equal(risk?.kind, "key-store-access", command);
    assert.match(risk.reason, /saved keys.*does not stop a program running as you/);
  }
  for (const command of ["npm test", "cat .env.example", "docker compose --env-file app-config.env up", "Get-Content config.environment.md", "rg -n safeStorage electron lib",
    "git commit -m \"protect the build\"", "node scripts/protected-routes.mjs"]) assert.equal(destructiveCommand(command), null, command);
});

test("Auto mode pauses a model's command that reads config.env; approved, it finds no key", async () => {
  const profile = desktop();
  writeFileSync(profile.config, `TYPESAFE_API_KEY=${profile.key("jev")}\nLLM_TEST_LABEL=Test\n`);
  mainLoad(profile.config); start();
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto", maxRunSeconds: 60 });
  const conv = createConversation("Keys"), entry = beginRun(conv.id, profile.root, "test", "test-model");
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const context = { conversationId: conv.id, runId: entry.run.id, workspace: profile.root, signal: entry.controller.signal };
  const action = executeTool("run_command", { command: process.platform === "win32" ? "Get-Content -Raw config.env" : "cat config.env" }, context);
  let approval;
  for (let i = 0; i < 400 && !approval; i++) { approval = pendingApprovals(conv.id)[0]; if (!approval) await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.equal(approval?.risk?.kind, "key-store-access"); assert.equal(approval.risk.match, "config.env");
  decideApproval(approval.id, entry.run.id, true);
  const result = (await action).result;
  assert.equal(result.exitCode, 0); assert.match(result.stdout, /LLM_TEST_LABEL=Test/);
  assert.ok(!result.stdout.includes(profile.marker), "config.env holds no key to find");
});
