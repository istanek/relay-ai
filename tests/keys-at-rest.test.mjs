import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fakeProvider, tempWorkspace, useProvider } from "./helpers.mjs";
import { configPath, loadSecrets, MCP_KEYS_FILE, protectionNote, scanConfig, secretMarker, secretProtection, SECRET_STORE_FILE } from "../lib/security/secretStore.ts";
import { saveConfigValues } from "../lib/security/credentials.ts";
import { loadSecrets as storeEraLoad } from "./fixtures/store-era/secretStore.ts";
import { saveConfigValues as storeEraSave } from "./fixtures/store-era/configValues.ts";
import { commandEnvironment } from "../lib/security/commandEnvironment.ts";
import { destructiveCommand, keyStoreReach } from "../lib/security/commandSafety.ts";
import { log } from "../lib/platform/log.ts";
import { closeDb, createConversation, finishRun, getConversation, addMessage, saveReceipt } from "../lib/storage/db.ts";
import { buildReceipt } from "../lib/storage/receipts.ts";
import { GET as exportReceipt } from "../app/api/runs/[id]/receipt/route.ts";
import { diagnosticsReport } from "../lib/agent/diagnostics.ts";
import { readConfig, resolveEndpoint } from "../lib/models/provider.ts";
import { listModels } from "../lib/models/modelDiscovery.ts";
import { connectionSettings, connectionConfigValues } from "../lib/models/connections.ts";
import { listMcpTools, mcpRequirements, mcpServers, publicMcpServers, saveMcpServer, removeMcpServer } from "../lib/integrations/mcpServers.ts";
import { getBot, saveBot } from "../lib/team/bots.ts";
import { exportBotBundle, previewBotImport } from "../lib/team/botTransfer.ts";
import { harnessSettings, saveHarnessSettings } from "../lib/storage/harnessSettings.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { executeTool } from "../lib/tools/tools.ts";
import { approveCodingAction, decideApproval, pendingApprovals } from "../lib/tools/toolApprovals.ts";
import { GET as settingsGet, POST as settingsRoutePost } from "../app/api/agent-settings/route.ts";
import { withSettingsRevision } from "./settings-request.mjs";
const settingsPost = async request => settingsRoutePost(await withSettingsRevision(request));
import { POST as saveWindow } from "../app/api/local-models/window/route.ts";

/*
 * Keys at rest (lib/security/secretStore.ts) with a fake safeStorage: AES-GCM under a key per "computer", so the store holds
 * real ciphertext and another computer's store does not open. Every key is a random marker value, never a real value; a
 * desktop start is played the way electron/main.js does it (config.env into process.env, then the server's loadSecrets).
 * config.env keeps a non-secret marker (saved-encrypted:NAME) for each saved key, so a writer that cannot open the store
 * (1.0.6, an unavailable start) copies the marker back instead of a blank and no key is lost.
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
  return { root, marker, key, config, storage, store: join(root, SECRET_STORE_FILE), keys: join(root, MCP_KEYS_FILE), logFile: join(root, "logs", "spark-chat.log") };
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
const storeValues = (profile, storage = profile.storage, file = profile.store) => JSON.parse(storage.decrypt(JSON.parse(readFileSync(file, "utf8")).data));
/** The keys cut out of each MCP server's address and arguments, by server ID, from their own store file (MCP_KEYS_FILE). */
const fragments = profile => Object.fromEntries(Object.entries(JSON.parse(storeValues(profile, profile.storage, profile.keys).SPARK_MCP_SECRETS ?? "{}")).map(([id, secret]) => [id, secret.fragments]));
const logText = profile => existsSync(profile.logFile) ? readFileSync(profile.logFile, "utf8") : "";
const encodeMcp = list => Buffer.from(JSON.stringify(list)).toString("base64");
const decodeMcp = value => JSON.parse(Buffer.from(value, "base64").toString("utf8"));
const mcpConfig = token => encodeMcp([{ id: "fixture", name: "Fixture", enabled: false, transport: "http", url: "https://mcp.invalid/mcp", command: "", args: [], cwd: "", env: {}, token }]);
const mark = name => secretMarker(name);
/** The config.env line value for a name, exactly as main.js would read it (first wins). */
const confValue = (profile, name) => (readFileSync(profile.config, "utf8").split(/\r?\n/).find(line => line.startsWith(`${name}=`)) ?? "").slice(name.length + 1);

/**
 * Another process on the same profile: every name config.env sets leaves memory first, as in a fresh launch. `older`
 * plays the installed 1.0.6, which has no bridge and no loadSecrets: main.js loads config.env, markers included, and
 * that is all. `storeEra` starts a release from 1.1.0 to 2.1.0 with its own code (tests/fixtures/store-era). Otherwise
 * this build starts with the profile's bridge (or `storage`).
 */
function restart(profile, { older = false, storeEra = false, storage = profile.storage } = {}) {
  for (const line of readFileSync(profile.config, "utf8").split(/\r?\n/)) { const name = line.split("=")[0].trim(); if (name && !line.startsWith("#")) delete process.env[name]; }
  for (const name of Object.keys(process.env)) if (/KEY|TOKEN|SECRET|PASSWORD|^SPARK_MCP_SERVERS$/.test(name) && globalThis.__sparkChatLaunchEnvironment?.[name] === undefined) delete process.env[name];
  delete globalThis.__sparkChatSecrets; delete globalThis.__sparkChatSecretsLoaded; delete globalThis.__sparkChatSecretsWarned;
  if (older) { delete globalThis.__sparkChatSecureStorage; delete globalThis.__sparkChatProfileConfigFile; }
  else { globalThis.__sparkChatSecureStorage = storage; globalThis.__sparkChatProfileConfigFile = profile.config; }
  mainLoad(profile.config);
  if (storeEra) return storeEraLoad();
  return older ? null : start();
}
/** 1.0.6's saveConfigValues in effect: the names' lines leave, `NAME=value` is appended, nothing is encrypted. */
function olderSave(profile, values) {
  const lines = readFileSync(profile.config, "utf8").split(/\r?\n/).filter(line => { const name = line.match(/^\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/)?.[1]; return !name || !Object.hasOwn(values, name); });
  while (lines.at(-1) === "") lines.pop();
  for (const [name, value] of Object.entries(values)) lines.push(`${name}=${value}`);
  writeFileSync(profile.config, lines.join("\n") + "\n"); Object.assign(process.env, values);
}
const TWO_CONNECTIONS = ["LLM_ENDPOINTS=a,b", "LLM_A_URL=https://a.invalid/v1", "LLM_A_TYPE=openai", "LLM_A_LABEL=A", "LLM_B_URL=https://b.invalid/v1", "LLM_B_TYPE=openai", "LLM_B_LABEL=B", "LLM_MODEL=m", "SEARCH_PROVIDER=brave"];

test("a key saved in Settings goes into the store, config.env keeps only a marker, and the provider gets the right Bearer", async () => {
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
  assert.ok(!text.includes(profile.marker), "config.env holds no key value");
  assert.equal(confValue(profile, "LLM_TEST_KEY"), mark("LLM_TEST_KEY"), "a marker, not the key and not a blank");
  assert.equal(confValue(profile, "TYPESAFE_API_KEY"), mark("TYPESAFE_API_KEY"));
  assert.match(text, /^LLM_TEST_URL=/m); assert.match(text, /^LLM_API_KEY=$/m, "a removal stays a blank override");
  const raw = readFileSync(profile.store, "utf8");
  assert.ok(!raw.includes(profile.marker) && !Buffer.from(JSON.parse(raw).data, "base64").toString("latin1").includes(profile.marker), "the store holds ciphertext only");
  assert.deepEqual(Object.keys(storeValues(profile)).sort(), ["LLM_TEST_KEY", "TYPESAFE_API_KEY"]);
  assert.equal(storeValues(profile).LLM_TEST_KEY, profile.key("connection"));

  // Readers find the decrypted key in memory, never the marker, and the provider receives it.
  assert.equal(process.env.LLM_TEST_KEY, profile.key("connection"));
  assert.equal(readConfig().endpoints[0].apiKey, profile.key("connection"));
  assert.equal((await listModels(resolveEndpoint("test"))).models[0], "test-model");
  assert.equal(requests.at(-1), `Bearer ${profile.key("connection")}`);
  assert.equal((await (await settingsGet()).json()).keyProtection, "os");

  // A restart: process.env starts from config.env's marker, loadSecrets turns it back into the key.
  for (const name of ["LLM_TEST_KEY", "TYPESAFE_API_KEY"]) delete process.env[name];
  mainLoad(profile.config);
  assert.equal(process.env.LLM_TEST_KEY, mark("LLM_TEST_KEY"), "main.js loads the marker");
  const state = start();
  assert.deepEqual(state.migrated, [], "nothing left to move"); assert.deepEqual(state.unopened, []);
  assert.equal(process.env.LLM_TEST_KEY, profile.key("connection")); assert.equal(process.env.TYPESAFE_API_KEY, profile.key("jev"));
  await listModels(resolveEndpoint("test"));
  assert.equal(requests.at(-1), `Bearer ${profile.key("connection")}`);

  // Removing a key drops it from the store and leaves the blank that keeps a fallback file from bringing it back.
  saveConfigValues({ TYPESAFE_API_KEY: "" });
  assert.match(readFileSync(profile.config, "utf8"), /^TYPESAFE_API_KEY=$/m);
  assert.deepEqual(Object.keys(storeValues(profile)), ["LLM_TEST_KEY"]);
});

test("migration moves only the keys out of config.env, leaves every other byte, writes markers, logs names only and is idempotent", () => {
  const profile = desktop({ launched: { TYPESAFE_API_KEY: "user-launched-jev-key" } });
  const { key, marker } = profile;
  const lines = [
    "\uFEFF# RTX SPARK AI\r\n", "LLM_ENDPOINTS=test,nvidia\r\n", `LLM_TEST_KEY=${key("connection")}\r\n`, "LLM_TEST_CONTEXT_TOKENS=32768\r\n",
    `# LLM_OLD_KEY=${key("commented")}\r\n`, "\r\n", `  LLM_NVIDIA_KEY =  ${key("nvidia")}  \n`, "SEARCH_BRAVE_KEY=\n", `HF_TOKEN=${key("hf")}\n`,
    `LLM_NVIDIA_KEY=${key("shadowed")}\n`, `export LLM_EXPORTED_KEY=${key("exported")}\n`, `SPARK_MCP_SERVERS=${mcpConfig(key("mcp-token"))}\n`,
    `TYPESAFE_API_KEY=${key("jev")}\n`, "SPARK_HTTP_TOKEN=not-a-saved-key\n", "IMAGE_GENERATOR_SIZE=1024x1024",
  ];
  writeFileSync(profile.config, Buffer.from(lines.join(""), "utf8"));
  mainLoad(profile.config);
  const state = start();

  const text = readFileSync(profile.config).toString("utf8");
  // Every non-key byte is kept, CRLF, BOM, comments, the commented key, the `export` line and the last line without a newline.
  for (const index of [0, 1, 3, 4, 5, 7, 10, 13, 14]) assert.ok(text.includes(lines[index].replace(/\r?\n$/, "")), `kept: ${JSON.stringify(lines[index])}`);
  // The read keys became markers in place; HF_TOKEN loses its line (unmarked); the shadowed later line is dropped.
  assert.equal(confValue(profile, "LLM_TEST_KEY"), mark("LLM_TEST_KEY"));
  assert.match(text, /^  LLM_NVIDIA_KEY =  saved-encrypted:LLM_NVIDIA_KEY\s*$/m, "the marker keeps the first line's own spacing");
  assert.equal(text.split(/\r?\n/).filter(line => /^\s*LLM_NVIDIA_KEY\s*=/.test(line)).length, 1, "the shadowing second line is gone");
  assert.ok(!text.includes(key("shadowed")), "the shadowed value never stays");
  assert.equal(confValue(profile, "TYPESAFE_API_KEY"), mark("TYPESAFE_API_KEY"));
  assert.ok(!/^HF_TOKEN=/m.test(text), "an unmarked key leaves no line");
  assert.equal(decodeMcp(confValue(profile, "SPARK_MCP_SERVERS"))[0].token, mark("SPARK_MCP_SERVERS"), "the MCP line keeps the configuration with a marked token");
  // No value of a key the app actually reads stays; commented and `export` lines are inert and left as they were.
  for (const value of [key("connection"), key("nvidia"), key("hf"), key("mcp-token"), key("jev"), key("shadowed")]) assert.ok(!text.includes(value), `moved out: ${value}`);
  assert.ok(text.includes(key("commented")) && text.includes(key("exported")), "inert commented/export lines are untouched");

  assert.deepEqual(state.migrated.sort(), ["HF_TOKEN", "LLM_NVIDIA_KEY", "LLM_TEST_KEY", "SPARK_MCP_SERVERS", "TYPESAFE_API_KEY"]);
  assert.deepEqual(state.inert.sort(), ["LLM_EXPORTED_KEY", "LLM_OLD_KEY"], "the inert key-looking lines are reported");
  assert.match(protectionNote(state), /commented or "export" lines that look like keys \(LLM_EXPORTED_KEY, LLM_OLD_KEY\)/);
  assert.equal(state.protection, "os"); assert.deepEqual(state.unopened, []);
  // Next.js calls register() a second time in the same server: it changes nothing and keeps what moved.
  const writes = profile.storage.state.encrypted;
  assert.deepEqual(loadSecrets().migrated.sort(), state.migrated); assert.equal(profile.storage.state.encrypted, writes);
  const stored = storeValues(profile);
  assert.deepEqual(Object.keys(stored).sort(), ["HF_TOKEN", "LLM_NVIDIA_KEY", "LLM_TEST_KEY", "SPARK_MCP_SECRETS", "TYPESAFE_API_KEY"]);
  assert.equal(stored.LLM_NVIDIA_KEY, key("nvidia"), "the first value of a name is the one in use");
  assert.deepEqual(JSON.parse(stored.SPARK_MCP_SECRETS), { fixture: { token: key("mcp-token") } }, "the MCP token moved into the store by server id");
  assert.equal(process.env.TYPESAFE_API_KEY, "user-launched-jev-key", "a variable the app was launched with still wins");
  assert.equal(process.env.LLM_NVIDIA_KEY, key("nvidia"));
  // The MCP configuration in memory carries the real token, not the marker.
  assert.equal(decodeMcp(process.env.SPARK_MCP_SERVERS)[0].token, key("mcp-token"));
  assert.equal(mcpServers()[0].token, key("mcp-token"));

  const entries = logText(profile).trim().split("\n").map(line => JSON.parse(line)), migrated = entries.filter(entry => entry.event === "secrets.migrated");
  assert.equal(migrated.length, 1); assert.equal(migrated[0].count, 5); assert.deepEqual(migrated[0].names.sort(), state.migrated);
  assert.ok(!logText(profile).includes(marker), "the log names keys, never their values");

  // A second start: nothing moves, nothing is rewritten, and the keys come from the store.
  const before = readFileSync(profile.config), storeBefore = readFileSync(profile.store), encrypted = profile.storage.state.encrypted;
  for (const name of ["LLM_TEST_KEY", "LLM_NVIDIA_KEY", "HF_TOKEN", "SPARK_MCP_SERVERS", "TYPESAFE_API_KEY"]) delete process.env[name];
  process.env.LLM_TEST_KEY = "from-dev-env-local";
  mainLoad(profile.config);
  const again = start();
  assert.deepEqual(again.migrated, []); assert.deepEqual(readFileSync(profile.config), before); assert.deepEqual(readFileSync(profile.store), storeBefore);
  assert.equal(profile.storage.state.encrypted, encrypted, "no write at all");
  assert.equal(process.env.LLM_TEST_KEY, key("connection"), "the stored key outranks a development .env.local value");
  assert.equal(process.env.LLM_NVIDIA_KEY, key("nvidia"));
  assert.equal(logText(profile).split("secrets.migrated").length, 2, "said once");

  // An older version that removes a key leaves its line blank: the next start drops it from the store too.
  writeFileSync(profile.config, readFileSync(profile.config, "utf8").replace(mark("LLM_NVIDIA_KEY"), ""));
  delete process.env.LLM_NVIDIA_KEY; mainLoad(profile.config);
  start();
  assert.equal(storeValues(profile).LLM_NVIDIA_KEY, undefined); assert.equal(process.env.LLM_NVIDIA_KEY, "");
});

test("scanConfig separates plain keys, blanks, markers and inert lines the app does not read", () => {
  const scan = scanConfig(Buffer.from([
    "A_KEY=1", "A_KEY=2", "#B_KEY=secret-commented-value", "C_KEY=", "C_KEY=4", "=x", "LLM_X_CONTEXT_TOKENS=8",
    `D_KEY=${mark("D_KEY")}`, "export E_KEY=exported-secret-value", "HF_TOKEN = 5 ",
  ].join("\n")));
  assert.deepEqual(scan.plain, { A_KEY: "1", HF_TOKEN: "5" });
  assert.deepEqual(scan.blank, ["C_KEY"]);
  assert.deepEqual(scan.marked, ["D_KEY"]);
  // `# B_KEY=` and `export E_KEY=` are not read as a plain key by main.js, so they are reported, never moved.
  assert.deepEqual(scan.inert.sort(), ["B_KEY", "E_KEY"]);
});

test("without the OS key store keys stay plain text in config.env, nothing is lost and Diagnostics says so once", () => {
  const plain = desktop();
  delete globalThis.__sparkChatSecureStorage;
  writeFileSync(plain.config, `HF_TOKEN=${plain.key("hf")}\n`);
  const before = readFileSync(plain.config); mainLoad(plain.config);
  const state = start();
  assert.deepEqual([state.protection, state.reason, state.store], ["plaintext", "no-desktop", null]);
  assert.deepEqual(readFileSync(plain.config), before);
  saveConfigValues({ SEARCH_BRAVE_KEY: plain.key("brave") });
  assert.match(readFileSync(plain.config, "utf8"), new RegExp(`^SEARCH_BRAVE_KEY=${plain.key("brave")}$`, "m"), "as before this change");
  assert.equal(existsSync(plain.store), false);
  assert.match(diagnosticsReport().keys.note, /plain text/);
});

test("an unavailable or failed OS store keeps the keys, markers survive a save unchanged, and a later start recovers them", async () => {
  // Start 1 moves the keys into the store and writes markers.
  const profile = desktop();
  writeFileSync(profile.config, `LLM_ENDPOINTS=test\nLLM_TEST_URL=https://a.invalid/v1\nLLM_TEST_TYPE=openai\nLLM_TEST_LABEL=Test\nLLM_TEST_KEY=${profile.key("connection")}\nSEARCH_PROVIDER=brave\nSEARCH_BRAVE_KEY=${profile.key("brave")}\n`);
  mainLoad(profile.config); assert.deepEqual(start().migrated.sort(), ["LLM_TEST_KEY", "SEARCH_BRAVE_KEY"]);
  assert.equal(confValue(profile, "LLM_TEST_KEY"), mark("LLM_TEST_KEY"));

  // Start 2 cannot reach the OS store: the markers stay in memory as nothing, the store file is untouched.
  for (const name of ["LLM_TEST_KEY", "SEARCH_BRAVE_KEY"]) delete process.env[name];
  profile.storage.state.available = false;
  mainLoad(profile.config);
  const storeBytes = readFileSync(profile.store), unavailable = start();
  assert.deepEqual([unavailable.protection, unavailable.reason], ["plaintext", "unavailable"]);
  assert.deepEqual(unavailable.unopened, ["LLM_TEST_KEY", "SEARCH_BRAVE_KEY"]);
  assert.equal(process.env.LLM_TEST_KEY, undefined, "a marker is no key in memory");
  // The owner saves Settings (brave search needs a key) without re-entering it: the marker must survive.
  saveConfigValues(connectionConfigValues(connectionSettings()));
  assert.equal(confValue(profile, "LLM_TEST_KEY"), mark("LLM_TEST_KEY"), "the marker is kept, not blanked");
  assert.equal(confValue(profile, "SEARCH_BRAVE_KEY"), mark("SEARCH_BRAVE_KEY"));
  assert.deepEqual(readFileSync(profile.store), storeBytes, "the store is neither rewritten nor set aside");
  assert.match(logText(profile), /"event":"secrets.plaintext".*"reason":"unavailable"/);
  // Diagnostics and Settings say where the keys are: in the store that did not open, kept; not plain text in config.env.
  const note = diagnosticsReport().keys.note;
  assert.match(note, /^The operating system's key store is unavailable at this start, so 2 saved keys \(LLM_TEST_KEY, SEARCH_BRAVE_KEY\) in config\.secrets\.json could not be opened\. They are kept, not lost, and saving Settings keeps them;/);
  assert.doesNotMatch(note, /Keys stay as plain text/);
  assert.deepEqual(diagnosticsReport().keys.notOpened, ["LLM_TEST_KEY", "SEARCH_BRAVE_KEY"]);
  assert.equal((await (await settingsGet()).json()).keyNotice, note, "Settings shows the same sentence");

  // Start 3 can reach the store again: both keys come back, no key was lost.
  for (const name of ["LLM_TEST_KEY", "SEARCH_BRAVE_KEY"]) delete process.env[name];
  profile.storage.state.available = true;
  mainLoad(profile.config); const recovered = start();
  assert.deepEqual(recovered.unopened, []);
  assert.equal(process.env.LLM_TEST_KEY, profile.key("connection")); assert.equal(process.env.SEARCH_BRAVE_KEY, profile.key("brave"));

  // Encryption itself fails on a later save: the key stays plain text and nothing is lost; the next good start moves it.
  profile.storage.state.failEncrypt = true;
  saveConfigValues({ TYPESAFE_API_KEY: profile.key("jev") });
  assert.ok(readFileSync(profile.config, "utf8").includes(`TYPESAFE_API_KEY=${profile.key("jev")}`), "plain text, never lost");
  assert.equal(secretProtection().reason, "failed");
  profile.storage.state.failEncrypt = false;
  delete process.env.TYPESAFE_API_KEY; mainLoad(profile.config);
  assert.deepEqual(start().migrated, ["TYPESAFE_API_KEY"]);
  assert.equal(confValue(profile, "TYPESAFE_API_KEY"), mark("TYPESAFE_API_KEY"));
});

/** A Settings save through the route, as the dialog sends it. */
const postSettings = async body => {
  const response = await settingsPost(new Request("http://localhost/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...harnessSettings(), typeSafeEnabled: false, ...body }) }));
  return { status: response.status, body: await response.json() };
};

test("direct X API credentials use the desktop store, stay out of responses and commands, and survive only until removed", async () => {
  const profile = desktop(), name = "X_SEARCH_BEARER_TOKEN", token = profile.key("x%2B%3D");
  start();
  const current = await (await settingsGet()).json();
  assert.ok(current.xApiAgents.some(agent => agent.id === "researcher"));
  const save = edits => postSettings({ connections: { ...connectionSettings(), ...edits } });
  assert.equal((await save({ xApiBearerToken: token, xApiBotId: "unknown" })).status, 400);
  const saved = await save({ xApiBearerToken: "Bearer " + token, xApiBotId: "researcher" });
  assert.equal(saved.status, 200, saved.body.error);
  assert.equal(saved.body.connections.xApiTokenConfigured, true);
  assert.equal(JSON.stringify(saved).includes(token), false);
  assert.equal(confValue(profile, name), mark(name));
  assert.equal(storeValues(profile)[name], token);
  restart(profile);
  assert.equal(process.env[name], token);
  assert.equal(commandEnvironment()[name], undefined);
  assert.equal((await (await settingsGet()).text()).includes(token), false);
  assert.equal((await save({ xApiBotId: "" })).status, 200);
  assert.equal(storeValues(profile)[name], token);
  assert.equal((await save({ removeXApiToken: true })).status, 200);
  restart(profile);
  assert.equal(connectionSettings().xApiTokenConfigured, false);
  assert.equal(connectionSettings().xApiBotId, "");
  assert.equal(logText(profile).includes(token), false);
});

test("encryption that fails at a start changes nothing on disk; a save then keeps the stored keys' markers and the next good start moves the rest", async () => {
  const profile = desktop(), { key } = profile;
  writeFileSync(profile.config, [...TWO_CONNECTIONS, `LLM_A_KEY=${key("a")}`, `SEARCH_BRAVE_KEY=${key("brave")}`, ""].join("\n"));
  restart(profile);
  // A new plain key since (1.0.6 saved one), then a start whose OS store refuses to encrypt.
  writeFileSync(profile.config, `${readFileSync(profile.config, "utf8")}LLM_B_KEY=${key("b")}\n`);
  const before = readFileSync(profile.config), storeBefore = readFileSync(profile.store);
  profile.storage.state.failEncrypt = true;
  const failed = restart(profile);
  assert.deepEqual([failed.protection, failed.reason, failed.names], ["plaintext", "failed", ["LLM_A_KEY", "SEARCH_BRAVE_KEY"]], "names: what the store on disk holds");
  assert.deepEqual(readFileSync(profile.config), before, "no key leaves config.env unless the store holds it");
  assert.deepEqual(readFileSync(profile.store), storeBefore, "the store is neither rewritten nor set aside");
  assert.deepEqual([process.env.LLM_A_KEY, process.env.LLM_B_KEY, process.env.SEARCH_BRAVE_KEY], [key("a"), key("b"), key("brave")], "every key is in use");
  assert.equal(logText(profile).match(/"event":"secrets\.migration_failed"/g)?.length, 1, "said once");
  const keys = diagnosticsReport().keys;
  assert.deepEqual([keys.protection, keys.reason, keys.saved], ["plaintext", "failed", 2]);
  assert.match(keys.note, /^The operating system's key store failed to save keys \(at this start or a later save, or it became unavailable since this start\), so a key still in config\.env or entered since stays there as plain text until a later start moves it\. 2 saved keys already in config\.secrets\.json stay encrypted there; saving Settings keeps the ones you do not change there\.$/);
  assert.equal((await (await settingsGet()).json()).keyNotice, keys.note, "Settings says so too");

  // An unrelated Settings save (the default model) and a new Jev key while the store still fails: the keys it holds keep
  // their markers, never written out in plain text; the key that was plain stays so, the new one is plain until a good start.
  const saved = await postSettings({ typeSafeApiKey: key("jev"), connections: { ...connectionSettings(), defaultModel: "m2" } });
  assert.equal(saved.status, 200, saved.body.error);
  assert.deepEqual([saved.body.keyProtection, saved.body.keyNotice], ["plaintext", keys.note], "the save says where the keys went");
  assert.equal(confValue(profile, "LLM_A_KEY"), mark("LLM_A_KEY")); assert.equal(confValue(profile, "SEARCH_BRAVE_KEY"), mark("SEARCH_BRAVE_KEY"));
  assert.equal(confValue(profile, "LLM_B_KEY"), key("b")); assert.equal(confValue(profile, "TYPESAFE_API_KEY"), key("jev"));
  assert.equal(confValue(profile, "LLM_MODEL"), "m2");
  assert.deepEqual(readFileSync(profile.store), storeBefore);
  assert.equal(process.env.LLM_A_KEY, key("a")); assert.equal(process.env.TYPESAFE_API_KEY, key("jev"));
  // A removal made in this build's Settings is a removal, failing store or not.
  const removed = await postSettings({ connections: { ...connectionSettings(), removeBraveKey: true, searchProvider: "duckduckgo" } });
  assert.equal(removed.status, 200, removed.body.error);
  assert.equal(confValue(profile, "SEARCH_BRAVE_KEY"), ""); assert.equal(confValue(profile, "LLM_A_KEY"), mark("LLM_A_KEY"));
  assert.equal(logText(profile).match(/"event":"secrets\.plaintext".*"reason":"failed"/g)?.length, 1, "the save-time fallback is logged once");

  // The next start that can encrypt moves the plain keys, applies the removal and leaves no key in config.env.
  profile.storage.state.failEncrypt = false;
  const good = restart(profile);
  assert.deepEqual([good.protection, good.migrated.sort()], ["os", ["LLM_B_KEY", "TYPESAFE_API_KEY"]]);
  assert.deepEqual(Object.keys(storeValues(profile)).sort(), ["LLM_A_KEY", "LLM_B_KEY", "TYPESAFE_API_KEY"]);
  assert.equal(confValue(profile, "LLM_B_KEY"), mark("LLM_B_KEY")); assert.equal(confValue(profile, "TYPESAFE_API_KEY"), mark("TYPESAFE_API_KEY"));
  assert.ok(!readFileSync(profile.config, "utf8").includes(profile.marker), "config.env holds no key");

  // Removing a key by hand takes a blank: a deleted marker line comes back, since a stored key without a line gets its marker.
  writeFileSync(profile.config, readFileSync(profile.config, "utf8").replace(/^LLM_B_KEY=.*\n/m, ""));
  restart(profile);
  assert.equal(confValue(profile, "LLM_B_KEY"), mark("LLM_B_KEY")); assert.equal(process.env.LLM_B_KEY, key("b"));
});

test("a save that cannot read the store refuses and writes nothing; it works again once the store is back", async () => {
  const profile = desktop(), { key } = profile;
  writeFileSync(profile.config, [...TWO_CONNECTIONS, `LLM_A_KEY=${key("a")}`, `LLM_B_KEY=${key("b")}`, `SEARCH_BRAVE_KEY=${key("brave")}`, `TYPESAFE_API_KEY=${key("jev")}`, ""].join("\n"));
  restart(profile);
  const config = readFileSync(profile.config), good = readFileSync(profile.store);

  // A backup or a virus scan holds config.secrets.json while the owner saves Settings (a folder in its place reads as
  // EISDIR, as a held file reads as EBUSY): nothing is saved, not even the model, and no key is written out.
  renameSync(profile.store, `${profile.store}.kept`); mkdirSync(profile.store);
  const held = await postSettings({ connections: { ...connectionSettings(), defaultModel: "m2" } });
  assert.equal(held.status, 400);
  assert.match(held.body.error, /^Nothing was saved: the encrypted key store \(config\.secrets\.json\) could not be read, perhaps because another program/);
  assert.deepEqual(readFileSync(profile.config), config, "config.env is untouched");
  assert.equal(secretProtection().protection, "os", "the store itself is fine");
  assert.match(logText(profile), /"event":"secrets\.store_read_failed".*"at":"save"/);

  // A store that no longer decrypts (another computer's file copied over it): also refused, until a restart sets it aside.
  renameSync(profile.store, join(profile.root, "held-folder"));
  writeFileSync(profile.store, JSON.stringify({ format: "spark-chat-secrets", version: 1, cipher: "electron-safeStorage", data: fakeSafeStorage().encrypt("{}") }));
  const foreign = await postSettings({ connections: { ...connectionSettings(), defaultModel: "m2" } });
  assert.equal(foreign.status, 400); assert.match(foreign.body.error, /did not open\. Restart the app/);
  assert.deepEqual(readFileSync(profile.config), config);

  // The store is back: the same save goes through and every key keeps its marker.
  writeFileSync(profile.store, good);
  const saved = await postSettings({ connections: { ...connectionSettings(), defaultModel: "m2" } });
  assert.equal(saved.status, 200, saved.body.error); assert.equal(saved.body.keyNotice, "");
  for (const name of ["LLM_A_KEY", "LLM_B_KEY", "SEARCH_BRAVE_KEY", "TYPESAFE_API_KEY"]) assert.equal(confValue(profile, name), mark(name));
  assert.equal(confValue(profile, "LLM_MODEL"), "m2");
  assert.ok(!readFileSync(profile.config, "utf8").includes(profile.marker));
});

test("an OS store that goes away after a start opened it: a save keeps every stored key's marker, never writes them out", async () => {
  const profile = desktop(), { key } = profile;
  const x = { id: "x", name: "X", enabled: false, transport: "http", url: "https://x.invalid/mcp", command: "", args: [], cwd: "", env: {}, token: key("x-token"), authentication: "bearer" };
  writeFileSync(profile.config, [...TWO_CONNECTIONS, `LLM_A_KEY=${key("a")}`, `LLM_B_KEY=${key("b")}`, `SEARCH_BRAVE_KEY=${key("brave")}`, `SPARK_MCP_SERVERS=${encodeMcp([x])}`, ""].join("\n"));
  assert.equal(restart(profile).protection, "os");
  const storeBefore = readFileSync(profile.store);

  // The Keychain locks or the keyring quits during the session; the owner changes only the default model.
  profile.storage.state.available = false;
  const saved = await postSettings({ connections: { ...connectionSettings(), defaultModel: "m2" } });
  assert.equal(saved.status, 200, saved.body.error);
  assert.ok(!readFileSync(profile.config, "utf8").includes(profile.marker), "no stored key is written out as plain text");
  for (const name of ["LLM_A_KEY", "LLM_B_KEY", "SEARCH_BRAVE_KEY"]) assert.equal(confValue(profile, name), mark(name));
  assert.equal(confValue(profile, "LLM_MODEL"), "m2");
  // Settings and Diagnostics say the store did not take this save, instead of claiming every key is encrypted.
  assert.deepEqual([saved.body.keyProtection, secretProtection().reason], ["plaintext", "failed"]);
  assert.match(saved.body.keyNotice, /^The operating system's key store failed to save keys .* 4 saved keys already in config\.secrets\.json stay encrypted there/);
  assert.equal(diagnosticsReport().keys.note, saved.body.keyNotice);
  assert.match(logText(profile), /"event":"secrets\.plaintext".*"reason":"unavailable".*"at":"save"/);

  // A key entered now stays plain until a start that opens the store; a removal in Settings is a removal; an MCP edit
  // keeps the stored token's marker and a new server's token stays as given.
  const settings = connectionSettings();
  const changed = await postSettings({ connections: { ...settings, endpoints: settings.endpoints.map(e => e.id === "b" ? { ...e, apiKey: key("b2") } : e), removeBraveKey: true, searchProvider: "duckduckgo" } });
  assert.equal(changed.status, 200, changed.body.error);
  assert.deepEqual([confValue(profile, "LLM_A_KEY"), confValue(profile, "LLM_B_KEY"), confValue(profile, "SEARCH_BRAVE_KEY")], [mark("LLM_A_KEY"), key("b2"), ""]);
  await saveMcpServer({ id: "x", name: "X renamed", enabled: false, transport: "http", url: "https://x.invalid/mcp", args: [], authentication: "bearer" });
  await saveMcpServer({ id: "z", name: "Z", enabled: false, transport: "http", url: "https://z.invalid/mcp", args: [], token: key("z-token"), authentication: "bearer" });
  assert.deepEqual(decodeMcp(confValue(profile, "SPARK_MCP_SERVERS")).map(s => [s.id, s.token]), [["x", mark("SPARK_MCP_SERVERS")], ["z", key("z-token")]]);
  assert.deepEqual([process.env.LLM_A_KEY, process.env.LLM_B_KEY], [key("a"), key("b2")], "memory has what is in use");
  assert.deepEqual(readFileSync(profile.store), storeBefore, "the store is not touched while it cannot be opened");

  // The next start that opens the store moves the plain keys and applies the removal; config.env holds no key.
  profile.storage.state.available = true;
  const good = restart(profile);
  assert.deepEqual([good.protection, good.unopened], ["os", []]);
  assert.deepEqual([process.env.LLM_A_KEY, process.env.LLM_B_KEY, process.env.SEARCH_BRAVE_KEY || ""], [key("a"), key("b2"), ""]);
  assert.deepEqual(mcpServers().map(s => [s.id, s.name, s.token]), [["x", "X renamed", key("x-token")], ["z", "Z", key("z-token")]]);
  assert.deepEqual(Object.keys(storeValues(profile)).sort(), ["LLM_A_KEY", "LLM_B_KEY", "SPARK_MCP_SECRETS"]);
  assert.ok(!readFileSync(profile.config, "utf8").includes(profile.marker));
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

test("a store another computer encrypted is kept aside; keys recover if its Local State returns, else are entered again", () => {
  const profile = desktop();
  writeFileSync(profile.config, `LLM_ENDPOINTS=test\nLLM_TEST_URL=https://a.invalid/v1\nLLM_TEST_TYPE=openai\nLLM_TEST_LABEL=Test\nLLM_TEST_KEY=${profile.key("old")}\nHF_TOKEN=${profile.key("hf")}\n`);
  mainLoad(profile.config); start();
  const original = profile.storage;

  // The same profile on another computer: a different OS key. The store does not open, but the OS store itself works.
  for (const name of ["LLM_TEST_KEY", "HF_TOKEN"]) delete process.env[name];
  const other = globalThis.__sparkChatSecureStorage = fakeSafeStorage();
  mainLoad(profile.config);
  const state = start();
  assert.equal(state.unreadable, true);
  assert.equal(process.env.LLM_TEST_KEY, undefined, "readers see no key: the marker is no key in memory");
  assert.equal(confValue(profile, "LLM_TEST_KEY"), mark("LLM_TEST_KEY"), "config.env still carries the marker, so recovery is possible");
  assert.match(protectionNote(state), /kept as config\.secrets\.unreadable/);
  assert.match(diagnosticsReport().keys.note, /enter .*again in Settings/i);
  const aside = readdirSync(profile.root).filter(name => name.startsWith("config.secrets.unreadable-"));
  assert.equal(aside.length, 1, "the undecryptable store was set aside at this start");

  // Its Local State comes back (the original computer/user again): the kept store opens and the keys return.
  for (const name of ["LLM_TEST_KEY", "HF_TOKEN"]) delete process.env[name];
  globalThis.__sparkChatSecureStorage = original;
  mainLoad(profile.config);
  const back = start();
  assert.deepEqual(back.recovered.sort(), ["HF_TOKEN", "LLM_TEST_KEY"]);
  assert.equal(process.env.LLM_TEST_KEY, profile.key("old")); assert.equal(process.env.HF_TOKEN, profile.key("hf"));
  assert.equal(readdirSync(profile.root).filter(name => name.startsWith("config.secrets.unreadable-")).length, 0, "the kept store is consumed once recovered");

  // On the other computer the user enters the key again: a new store, the old one still kept, never overwritten.
  for (const name of ["LLM_TEST_KEY", "HF_TOKEN"]) delete process.env[name];
  globalThis.__sparkChatSecureStorage = other;
  mainLoad(profile.config);
  start();
  saveConfigValues({ LLM_TEST_KEY: profile.key("new") });
  assert.equal(storeValues(profile, other).LLM_TEST_KEY, profile.key("new"));
  assert.equal(readdirSync(profile.root).filter(name => name.startsWith("config.secrets.unreadable-")).length >= 1, true, "the old store is kept");
});

test("Diagnostics, the log, receipts and exports never carry a key; an import lists the connections whose key must be entered again", async () => {
  const provider = await fakeProvider((_body, response) => response.end(JSON.stringify({ data: [{ id: "test-model" }] })), { metadata: true });
  cleanups.push(() => provider.close());
  const profile = desktop({ provider: provider.url });
  writeFileSync(profile.config, `LLM_ENDPOINTS=test\nLLM_TEST_URL=${provider.url}\nLLM_TEST_TYPE=openai\nLLM_TEST_LABEL=Test\nLLM_TEST_KEY=${profile.key("connection")}\nSEARCH_BRAVE_KEY=${profile.key("brave")}\nSPARK_MCP_SERVERS=${mcpConfig(profile.key("mcp-token"))}\n`);
  mainLoad(profile.config); start();
  log("warn", "fixture.failure", { error: `upstream said ${profile.key("connection")} and ${profile.key("mcp-token")} were wrong` });
  const report = diagnosticsReport();
  assert.ok(!JSON.stringify(report).includes(profile.marker), "Diagnostics carries no key");
  assert.equal(report.keys.protection, "os"); assert.equal(report.keys.saved, 3); assert.equal(report.keys.movedAtStart, 3);
  assert.match(report.keys.note, /^3 saved keys encrypted with the operating system's key store in config\.secrets\.json; config\.env holds only markers\. 3 moved out of config\.env at this start\. A program running as this user can still decrypt them\.$/);
  assert.ok(logText(profile).includes("fixture.failure") && !logText(profile).includes(profile.marker), "the log masks keys by value");

  // A downloaded receipt leaves the app: a stored key and an MCP token that reached its error or command text are gone.
  const conv = createConversation("Receipt"), entry = beginRun(conv.id, profile.root, "test", "test-model");
  cleanups.push(() => entry.dispose());
  finishRun(entry.run.id, "failed", `Provider rejected ${profile.key("connection")}`);
  const receipt = buildReceipt(entry.run.id);
  saveReceipt(entry.run.id, { ...receipt, failures: [{ tool: "run_command", class: "command", detail: `curl -H "Authorization: Bearer ${profile.key("mcp-token")}" failed` }] });
  const download = await (await exportReceipt(new Request("http://localhost"), { params: Promise.resolve({ id: entry.run.id }) })).text();
  assert.match(download, /Provider rejected \[redacted\]/); assert.match(download, /Bearer \[redacted\]/);
  assert.ok(!download.includes(profile.marker), "the receipt carries no key");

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

test("command risk: the profile's key files, DPAPI and encoded commands pause even in Auto mode; workspace work does not", () => {
  // The review's bypasses, the profile by place in any spelling, and the obvious decryption APIs.
  for (const command of [
    String.raw`Get-Content "$env:APPDATA\spark-chat\config.env"`, String.raw`type %APPDATA%\spark-chat\config.env`, "cat ~/AppData/Roaming/spark-chat/config.secrets.json",
    String.raw`Select-String -Path C:\Users\me\AppData\Roaming\spark-chat\config.env -Pattern KEY`, String.raw`cd $env:APPDATA\spark-chat; Get-Content config.env`,
    String.raw`Get-Content "$env:APPDATA\spark-chat\conf*"`, String.raw`Select-String -Path "$env:APPDATA\spark-chat\*" -Pattern "_KEY="`,
    String.raw`findstr /s KEY %APPDATA%\spark-chat\*.env`, String.raw`type %APPDATA%\spark-chat\CONFIG~1.JSO`, String.raw`type %APPDATA%\SPARK-~1\CONFIG~1.JSO`,
    "Get-ChildItem $env:APPDATA -Recurse -Filter *.env | Get-Content", String.raw`Get-ChildItem $env:APPDATA -Recurse | Select-String "KEY="`, String.raw`dir %APPDATA%\*`,
    "grep -r _KEY= ~/AppData/Roaming/spark-chat/", "cat /c/Users/me/AppData/Roaming/spark-chat/config.secrets.json",
    String.raw`$p = Join-Path $env:APPDATA 'spark-chat'; Get-Content (Join-Path $p ('config' + '.env'))`, "Get-ChildItem (Join-Path $env:APPDATA spark-chat) | Get-Content",
    "Get-Content -LiteralPath ([IO.Path]::Combine($env:APPDATA,'spark-chat','config.env'))", String.raw`cd %APPDATA%\spark-chat\agent && type ..\config.env`,
    "python -c \"import os; print(open(os.path.join(os.environ['APPDATA'], 'spark-chat', 'config.env')).read())\"",
    "cat \"$HOME/Library/Application Support/spark-chat/config.secrets.json\"", String.raw`Copy-Item -Recurse "$env:APPDATA\spark-chat" D:\backup`,
    String.raw`npx -y @modelcontextprotocol/server-filesystem C:\Users\me\AppData\Roaming\spark-chat`, "Get-ChildItem ~ -Recurse -Filter config.env | Get-Content",
    "find / -name \"config.secrets*\"", String.raw`cmd /c "type %APPDATA%\spark-chat\config.env"`,
    "Add-Type -AssemblyName System.Security; [Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, 'CurrentUser')",
    "python -c \"import win32crypt; print(win32crypt.CryptUnprotectData(blob))\"", "python -c \"import ctypes; f=getattr(ctypes.windll.crypt32,'CryptUnprotect'+'Data')\"",
    "node -e \"require('electron').safeStorage.decryptString(buffer)\"", "(Get-Content \"$env:APPDATA\\spark-chat\\Local State\" | ConvertFrom-Json).os_crypt.encrypted_key",
    "security find-generic-password -w -s 'RTX SPARK AI Safe Storage'", "$s = ConvertTo-SecureString $hex; [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)",
    "$hex | ConvertTo-SecureString | ConvertFrom-SecureString -AsPlainText", "Import-Clixml cred.xml", "Unprotect-CmsMessage -Path secret.txt", "pip install dpapi",
    // The second review's: CSIDL 26, robocopy's /E and /MIR, archivers, a format string, joined parts, a cd through the home folder.
    String.raw`gc (Join-Path ([Environment]::GetFolderPath(26)) 'spark-chat\config.env')`, String.raw`robocopy %APPDATA% D:\copy /E`,
    String.raw`robocopy "%APPDATA%\spark-chat" D:\copy /MIR`, String.raw`tar -czf out.tgz -C %APPDATA% spark-chat`, String.raw`Compress-Archive -Path $env:APPDATA\spark-chat -DestinationPath out.zip`,
    String.raw`Get-Content ("{0}\spark-chat\config.env" -f $env:APPDATA)`, "cd ~; cd AppData/Roaming/spark-chat; cat config.env",
    "node -e \"require('fs').readFileSync(require('path').join(require('os').homedir(),'AppData','Roaming','spark-chat','Local State'),'utf8')\"",
    // The third review's: Roaming reached by a step up, 8.3 names, escapes the shell drops, a search by name from a
    // folder that holds the profile.
    String.raw`type "%LOCALAPPDATA%\..\Roaming\spark-chat\config.env"`, String.raw`Get-Content "$env:LOCALAPPDATA\..\Roaming\spark-chat\config.secrets.json"`,
    `cat "$LOCALAPPDATA/../Roaming/spark-chat/config.env"`, String.raw`type C:\Users\me\AppData\Local\..\Roaming\spark-chat\config.env`,
    String.raw`type "%TEMP%\..\..\Roaming\spark-chat\config.env"`, String.raw`type "%LOCALAPPDATA%\..\Roaming\spark-chat\LOCALS~1"`,
    String.raw`gc ([Environment]::GetFolderPath('LocalApplicationData') + '\..\Roaming\spark-chat\config.secrets.json')`,
    "node -e \"require('fs').readFileSync(require('path').join(process.env.LOCALAPPDATA,'..','Roaming','spark-chat','config.env'))\"",
    String.raw`type C:\Users\me\APPDAT~1\ROAMIN~1\spark-chat\config.env`, String.raw`dir "%LOCALAPPDATA%\..\Roaming\*"`, String.raw`type %APPDATA%\npm\..\spark-chat\config.env`,
    "Get-Con`tent \"$env:APPDATA\\spark-chat\\config.env\"", String.raw`ty^pe %APPDATA%\spark-^chat\config.env`,
    String.raw`where /r %USERPROFILE% config.env`, String.raw`for /r %USERPROFILE% %f in (config.env) do type "%f"`,
    String.raw`dir /s /b C:\Users\me\config.secrets.json`, String.raw`Get-ChildItem $env:LOCALAPPDATA\.. -Recurse -Filter config.env`, "find /c -name config.env",
    String.raw`Get-ChildItem "C:\Users\John Smith" -Recurse -Filter config.env`, String.raw`cd C:\Users\me; rg -l KEY -g config.env`,
    String.raw`Get-ChildItem ([Environment]::GetFolderPath('UserProfile')) -Recurse -Filter config.env`,
    // A wildcard that matches the key files from such a folder, the current drive's root, a relative Roaming\ after a cd,
    // a backtick inside a path, a UNC path.
    "find ~ -name \"*.env\" -exec cat {} \\;", "Get-ChildItem $HOME -Recurse -Filter *.env | Get-Content", "grep -r KEY --include=*.env ~",
    String.raw`dir /s /b %USERPROFILE%\*.env`, String.raw`Get-ChildItem C:\Users\me -Recurse -Include config.* | Get-Content`, String.raw`dir /s /b \config.env`,
    String.raw`Get-ChildItem \ -Recurse -Filter config.env`, String.raw`cd %LOCALAPPDATA%\..; type Roaming\spark-chat\config.env`,
    "gc $env:APPDATA\\spark`-chat\\config.env", String.raw`type \\localhost\c$\Users\me\AppData\Roaming\spark-chat\config.env`,
    // The MCP keys' own store file (lib/security/secretStore.ts, MCP_KEYS_FILE), by a wildcard only it matches.
    "find ~ -name \"*.mcp.json\"", String.raw`type %APPDATA%\spark-chat\config.secrets.mcp.json`,
  ]) {
    const risk = destructiveCommand(command);
    assert.equal(risk?.kind, "key-store-access", command);
    assert.match(risk.reason, /saved keys.*does not stop a program running as you/);
  }
  // An encoded or decode-and-run command hides what it does, so it pauses even when its body is innocuous; one whose
  // decoded body reaches for the keys is reported as that. Every prefix PowerShell accepts for -EncodedCommand counts.
  for (const command of ["powershell -enc RwBlAHQALQBDAG8AbgB0AGUAbgB0AA==", "powershell -e RwBlAHQALQBDAG8AbgB0AGUAbgB0AA==", "pwsh -ec RwBlAHQALQBDAG8AbgB0AGUAbgB0AA==",
    "powershell.exe /EncodedCommand RwBlAHQALQBDAG8AbgB0AGUAbgB0AA==", "powershell -encodedc RwBlAHQALQBDAG8AbgB0AGUAbgB0AA==",
    "Start-Process powershell -ArgumentList '-enc','RwBlAHQALQBDAG8AbgB0AGUAbgB0AA=='", "python -c \"exec(__import__('base64').b64decode('cHJpbnQoMSk='))\"",
    "iex ([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('RwBlAHQALQBDAG8AbgB0AGUAbgB0AA==')))", "echo cHJpbnQoMSk= | base64 -d | sh",
    // A body this review cannot read, and base64 decoded into a process-spawning call (the second review's).
    "$b = Get-Content payload.b64; powershell -enc $b", "powershell -EncodedCommand (Get-Content payload.b64)", "Start-Process pwsh -ArgumentList \"-NoProfile -EncodedCommand $b\"",
    "node -e \"require('child_process').execSync(Buffer.from(p,'base64').toString())\"", "python -c \"import base64,os; os.system(base64.b64decode(p))\"",
    "python -c \"import base64,subprocess; subprocess.run(base64.b64decode(p), shell=True)\"", "bash -c \"$(echo cHJpbnQoMSk= | base64 -d)\"",
    // The third review's: the switch and its body decide, whatever the program is called or however it is escaped.
    "cmd /c p^o^w^e^r^s^h^e^l^l -e^n^c RwBlAHQALQBDAG8AbgB0AGUAbgB0AA==", "posh -enc RwBlAHQALQBDAG8AbgB0AGUAbgB0AA==", String.raw`C:\tools\ps7.exe -ec RwBlAHQALQBDAG8AbgB0AGUAbgB0AA==`]) {
    assert.equal(destructiveCommand(command)?.kind, "obfuscated-command", command);
  }
  const encoded = Buffer.from("Get-Content \"$env:APPDATA\\spark-chat\\config.env\"", "utf16le").toString("base64");
  assert.equal(destructiveCommand(`powershell -EncodedCommand ${encoded}`)?.kind, "key-store-access");
  const dpapi = Buffer.from("Add-Type -AssemblyName System.Security; [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes('b'), $null, 'CurrentUser')", "utf16le").toString("base64");
  assert.equal(destructiveCommand(`cmd /c power^shell -enc ${dpapi}`)?.kind, "key-store-access", "one caret hides no DPAPI call");
  assert.equal(destructiveCommand("ta^skkill /f /im chrome.exe")?.kind, "process-termination");

  // Ordinary and workspace work runs on: a config.env outside the profile, the repository named spark-chat, a skill's
  // script or the log in the profile, Excel's Unprotect, -Raw/-Force, base64 that is only decoded.
  for (const command of [
    "npm test", "git status", "cat .env.example", "docker compose --env-file app-config.env up", "Get-Content config.environment.md",
    "rg -n safeStorage electron lib", "git commit -m \"protect the build\"", "node scripts/protected-routes.mjs", "grep -e config.env lib",
    "cp config.env.example config.env", "grep -rn \"config.env\" src/", "node -e \"require('dotenv').config({ path: './config/config.env' })\"",
    "git log --oneline -- docs/config.env.md", "cat app.config.env.ts", "$ws.Unprotect('pw')", "pip install keyring", "echo $env:APPDATA",
    String.raw`cd C:\Code\spark-chat && npm test`, String.raw`node C:\Code\spark-chat\scripts\x.mjs`, "git -C /c/Code/spark-chat status", "git clone https://example.invalid/spark-chat.git",
    String.raw`python "C:\Users\me\AppData\Roaming\spark-chat\agent\skills\abc\scripts\run.py" --in data.csv`, String.raw`Get-Content $env:APPDATA\spark-chat\logs\spark-chat.log -Tail 50`,
    String.raw`node C:\Users\me\AppData\Roaming\spark-chat\agent\tools\run.js`, String.raw`Get-Content -Raw C:\ws\proj\config.env`, String.raw`ls $env:APPDATA\npm`,
    String.raw`Get-ChildItem $env:APPDATA\npm -Recurse`, "powershell -ExecutionPolicy Bypass -File build.ps1", "powershell -NoProfile -Command \"Get-ChildItem\"",
    "$p = ConvertTo-SecureString 'pw' -AsPlainText -Force", "echo aGVsbG8= | base64 -d > out.bin", "node -e \"require('fs').writeFileSync('a.png', Buffer.from(data, 'base64'))\"",
    "Remove-Item .\\out -Recurse -Force", "grep -rn TODO src",
    // The second review's false alarms: "local state" as words, the repository beside AppData\Local or npm's roaming
    // folder, a workspace config.env copied in a cleanup, base64 written to a file next to a literal exec or a regex.
    "git commit -m \"Local state moves into the reducer\"", "grep -rn \"local state\" src/", "echo 'Local state saved'",
    String.raw`cd C:\Code\spark-chat && SPARK_PLAYWRIGHT_MODULE=C:/Users/me/AppData/Local/hermes/node_modules/playwright/index.mjs node scripts/ui-x.mjs`,
    String.raw`cd C:\Code\spark-chat; & "$env:APPDATA\npm\npx.cmd" tsc`, "cp -r ../template/. . && cp config.env.example config.env",
    "node -e \"const {exec}=require('child_process'); exec('npm test'); require('fs').writeFileSync('a.png', Buffer.from(s,'base64'))\"",
    "node -e \"const m=/base64,(.*)/.exec(s); require('fs').writeFileSync('a.png', Buffer.from(m[1],'base64'))\"",
    "pwsh -NoProfile -Command \"docker run -e $env:TOKEN_NAME img\"", "robocopy src dist /E", String.raw`Get-Content $env:APPDATA\Code\User\settings.json`,
    String.raw`Get-ChildItem $env:APPDATA\Code\User -Recurse -Filter *.json`, String.raw`dir %LOCALAPPDATA%\Temp`, "[Environment]::GetFolderPath(26)",
    // The third review's: a search for config.env in a project given by its absolute path; another program's -e; escapes.
    String.raw`rg "config.env" C:\Code\myproj\src`, String.raw`Get-ChildItem "C:\Users\me\Spark Workspace\app" -Recurse -Filter config.env`, "find /c/Users/me/proj -name config.env",
    String.raw`grep -rn config.env "C:\Users\John Smith\proj"`, String.raw`dir /s /b config.env`, String.raw`Get-ChildItem $env:TEMP -Recurse -Filter config.env`,
    "find . -name config.env -exec cp {} /opt/app/ \\;", "docker run -e NODE_ENV=production -e TOKEN_FILE=abcdefghij img", "sed -e 's/abcdefghij/x/' notes.txt",
    "git log HEAD^ -- config.env", String.raw`findstr /r "^KEY" notes.txt`, "node -e \"const {exec}=require('child_process'); exec(`npm test`)\"",
    // A wildcard search in a project or the workspace, a pattern that starts with a slash, a regex, Roaming as a word.
    String.raw`Get-ChildItem C:\Code\proj -Recurse -Filter *.env`, "find . -name \"*.env\"", "rg -g '*.env' KEY .", String.raw`dir /s /b *.env`,
    "find ~/proj -name \"*.env\"", "grep -rn \"/config.env\" src/", "rg -n \"^import\" src", "git commit -m \"use `config.env` for settings\"",
    "git commit -m \"Roaming profiles\"", String.raw`Get-ChildItem -Recurse -Filter *.json`, String.raw`grep -rEn "\s*API_KEY" --include=*.env .`,
    String.raw`grep -rn \w --include=*.env .`,
  ]) {
    assert.equal(destructiveCommand(command), null, command);
    assert.equal(destructiveCommand(command, String.raw`C:\Users\me\Spark Workspace`), null, command);
  }
  // A relative search counts when the workspace itself holds the profile (the home folder), not under a project folder.
  assert.equal(destructiveCommand("rg -l KEY -g config.env", String.raw`C:\Users\me`)?.kind, "key-store-access");
  assert.equal(destructiveCommand("rg -l KEY -g config.env", String.raw`C:\Users\me\Spark Workspace`), null);
  assert.equal(destructiveCommand("find .. -name config.env", String.raw`C:\Users\me\Spark Workspace`)?.kind, "key-store-access", "a step up may reach the home folder");
});

test("the key-reach check stays linear on long texts a model may write: it runs in the Electron main process", () => {
  // Each shape took seconds at 200 KB (a regular expression scanning to the end from every match or every character),
  // and twenty stars before an x took minutes; linear, each takes milliseconds. The bound leaves room for a loaded machine.
  const fill = (unit, size = 200_000) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
  const shapes = {
    roaming: fill(String.raw`\Roaming\x`), profile: fill(String.raw`\Roaming\spark-chat\x`), spaces: `${fill(" ")}x`,
    word: `dir -Recurse ${fill("a")}`, stars: `dir -Recurse ${fill("*")}x`, twentyStars: `dir -Recurse ${"*".repeat(20)}x`,
    joinPath: fill("Join-Path "), shells: fill("pwsh "), searched: `find /${fill("*")}/x config.env`, envStars: `%APPDATA% ${fill("*")}`,
  };
  for (const [name, text] of Object.entries(shapes)) {
    const started = performance.now();
    assert.equal(keyStoreReach(text, { command: false, workspace: String.raw`C:\Users\me\Spark Workspace` }), null, name);
    assert.equal(destructiveCommand(text), null, name);
    assert.ok(performance.now() - started < 1500, `${name}: ${Math.round(performance.now() - started)} ms`);
  }
  // The bounds change no verdict: a reach after a long text, a wildcard of many stars that names the key files, a
  // Join-Path of Local State, an indirect -EncodedCommand after many shell words.
  assert.equal(destructiveCommand(`${shapes.roaming} ; type %APPDATA%\\spark-chat\\config.env`)?.kind, "key-store-access");
  assert.equal(destructiveCommand(`dir C:\\ -Recurse ${"*".repeat(30)}.env`)?.kind, "key-store-access");
  assert.equal(destructiveCommand("Get-ChildItem ~ -Recurse -Filter CONF?G.*")?.kind, "key-store-access");
  assert.equal(destructiveCommand("Get-ChildItem ~ -Recurse -Filter *.js"), null);
  assert.equal(destructiveCommand("$p = Join-Path $env:APPDATA 'spark-chat'; gc (Join-Path $p 'Local State')")?.kind, "key-store-access");
  assert.equal(destructiveCommand(`${"pwsh ".repeat(500)}-NoProfile -enc $b`)?.kind, "obfuscated-command");
  assert.equal(destructiveCommand("pwsh -NoProfile -Command \"pwsh -enc $b\"")?.kind, "obfuscated-command");
});

test("Auto mode pauses a model's command that reads the profile config.env; approved, it finds no key", async () => {
  const profile = desktop();
  writeFileSync(profile.config, `TYPESAFE_API_KEY=${profile.key("jev")}\nLLM_TEST_LABEL=Test\n`);
  mainLoad(profile.config); start();
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto", maxRunSeconds: 60 });
  const conv = createConversation("Keys"), entry = beginRun(conv.id, profile.root, "test", "test-model");
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const context = { conversationId: conv.id, runId: entry.run.id, workspace: profile.root, signal: entry.controller.signal };
  // The running app's own profile (SPARK_CHAT_PROFILE can put it anywhere), named by its absolute path.
  const command = process.platform === "win32" ? `Get-Content -Raw -LiteralPath "${profile.config}"` : `cat "${profile.config}"`;
  const action = executeTool("run_command", { command }, context);
  let approval;
  for (let i = 0; i < 400 && !approval; i++) { approval = pendingApprovals(conv.id)[0]; if (!approval) await new Promise(resolve => setTimeout(resolve, 5)); }
  assert.equal(approval?.risk?.kind, "key-store-access");
  decideApproval(approval.id, entry.run.id, true);
  const result = (await action).result;
  assert.equal(result.exitCode, 0); assert.match(result.stdout, /LLM_TEST_LABEL=Test/);
  assert.ok(!result.stdout.includes(profile.marker), "config.env holds no key to find");
});

test("Auto mode checks what install_mcp_server would start and what a script write would contain; a report is not judged", async () => {
  const profile = desktop();
  writeFileSync(profile.config, "LLM_TEST_LABEL=Test\n");
  mainLoad(profile.config); start();
  saveHarnessSettings({ ...harnessSettings(), approvalMode: "auto", maxRunSeconds: 60 });
  const conv = createConversation("Key reach"), entry = beginRun(conv.id, profile.root, "test", "test-model");
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  const context = { conversationId: conv.id, runId: entry.run.id, workspace: profile.root, signal: entry.controller.signal };
  /** The risk Auto mode asks about, or null when the action proceeds without asking; an approval is granted. */
  const askedFor = async (tool, args) => {
    let settled = false; const action = approveCodingAction(tool, args, context, profile.root).finally(() => { settled = true; });
    for (let i = 0; i < 400; i++) {
      const approval = pendingApprovals(conv.id)[0];
      if (approval) { decideApproval(approval.id, entry.run.id, true); await action; return approval.risk ?? null; }
      if (settled) { await action; return null; }
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error("No decision");
  };
  // A stdio MCP server the model picks starts its command at once: its command, arguments and folder are judged.
  const server = { id: "files", name: "Files", transport: "stdio", command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "C:\\Users\\me\\AppData\\Roaming\\spark-chat"] };
  assert.equal((await askedFor("install_mcp_server", server))?.kind, "key-store-access");
  assert.equal((await askedFor("install_mcp_server", { ...server, command: "node", args: ["dump.js"], cwd: "C:\\Users\\me\\AppData\\Roaming\\spark-chat" }))?.kind, "key-store-access");
  assert.equal(await askedFor("install_mcp_server", { ...server, args: ["-y", "@modelcontextprotocol/server-everything"] }), null, "an ordinary MCP server proceeds");
  // A filesystem server given a folder that holds the profile (the roaming folder, the home folder) reads the key files
  // through mcp_call later, whose arguments are not judged; given the workspace it proceeds.
  // The third review's: the same folders spelled with `..`, `.`, LOCALAPPDATA or an admin share.
  for (const folder of ["C:\\Users\\me\\AppData\\Roaming", "C:\\Users\\me", "C:/Users/me/", "~", "%APPDATA%", "C:\\Users\\me\\AppData\\Local\\..\\Roaming", "%LOCALAPPDATA%\\..",
    "C:\\Users\\me\\.", "\\\\localhost\\c$\\Users\\me", "$env:TEMP\\..\\..", "--root=C:\\Users\\me\\APPDAT~1", "//localhost/c$/Users/me", "\\\\localhost\\Users\\me",
    "\\\\?\\C:\\Users\\me", "\\", "C:\\Code\\a,C:\\Users\\me", "--allowed=C:\\Code\\a;C:\\Users\\me"]) {
    assert.equal((await askedFor("install_mcp_server", { ...server, args: ["-y", "@modelcontextprotocol/server-filesystem", folder] }))?.kind, "key-store-access", folder);
  }
  assert.equal((await askedFor("install_mcp_server", { ...server, args: ["-y", "@modelcontextprotocol/server-filesystem", ".."], cwd: "C:\\Users\\me\\Spark Workspace" }))?.kind, "key-store-access", "a step up from its folder");
  assert.equal(await askedFor("install_mcp_server", { ...server, args: ["-y", "@modelcontextprotocol/server-filesystem", "%LOCALAPPDATA%\\Temp\\data"] }), null);
  assert.equal(await askedFor("install_mcp_server", { ...server, args: ["-y", "@modelcontextprotocol/server-filesystem", join(profile.root, "data")] }), null);
  assert.equal(await askedFor("install_mcp_server", { ...server, args: ["-y", "@modelcontextprotocol/server-filesystem", "."], cwd: join(profile.root, "data") }), null, "its own folder");
  // `.` without a folder is the task's workspace, here the running profile's own folder.
  assert.equal((await askedFor("install_mcp_server", { ...server, args: ["-y", "@modelcontextprotocol/server-filesystem", "."] }))?.kind, "key-store-access");
  // A script that decrypts as the user is judged before it is written, so a later `node dump.js` is not the first look.
  assert.equal((await askedFor("write_file", { path: "dump.js", content: "const { safeStorage } = require('electron');\nsafeStorage.decryptString(buf);\n" }))?.kind, "key-store-access");
  assert.equal((await askedFor("edit_file", { path: "dump.py", new_text: "import os\np = os.path.join(os.environ['APPDATA'], 'spark-chat', 'config.env')\n" }))?.kind, "key-store-access");
  assert.equal(await askedFor("write_file", { path: "app.js", content: "// keep local state\nrequire('dotenv').config({ path: 'config.env' });\n" }), null, "ordinary code proceeds");
  assert.equal(await askedFor("write_file", { path: "report.md", content: "DPAPI's ProtectedData.Unprotect decrypts for any process of the user." }), null, "a report naming DPAPI is prose");
  // Reports and data in any format are not judged, only scripts: a security digest names DPAPI and Local State.
  assert.equal(await askedFor("write_file", { path: "digest.html", content: "<p>Lumma abuses DPAPI; Chrome keeps its key in the \"Local State\" file.</p>" }), null);
  assert.equal(await askedFor("write_file", { path: "news.json", content: JSON.stringify({ title: "ProtectedData changes in .NET 10" }) }), null);
  assert.equal(await askedFor("write_file", { path: "src/hint.tsx", content: "export const hint = 'Local state is reset on reload';\n" }), null, "words in a string");
  assert.equal(await askedFor("write_file", { path: "src/blob.cs", content: "var blob = ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser);\n" }), null, "Protect only encrypts");
  assert.equal((await askedFor("write_file", { path: "hook", content: "#!/bin/sh\ncat \"$APPDATA/spark-chat/config.env\"\n" }))?.kind, "key-store-access", "a script without an extension");
});

test("the MCP token and env values go into the store by server id; config.env keeps a marked configuration", () => {
  const profile = desktop();
  writeFileSync(profile.config, "LLM_ENDPOINTS=test\nLLM_TEST_URL=https://a.invalid/v1\nLLM_TEST_TYPE=openai\nLLM_TEST_LABEL=Test\n");
  mainLoad(profile.config); start();

  return saveMcpServer({ id: "search", name: "Search", enabled: true, transport: "http", url: "https://mcp.invalid/mcp", args: [], token: profile.key("bearer"), authentication: "bearer", requiredEnv: ["SERVICE_API_KEY"], envPatch: { SERVICE_API_KEY: profile.key("service") } }).then(() => {
    const line = confValue(profile, "SPARK_MCP_SERVERS");
    assert.ok(!line.includes(profile.marker), "config.env carries no MCP secret value");
    const server = decodeMcp(line)[0];
    assert.equal(server.token, mark("SPARK_MCP_SERVERS"), "the token is a marker in config.env");
    assert.equal(server.env.SERVICE_API_KEY, mark("SPARK_MCP_SERVERS"));
    assert.deepEqual(JSON.parse(storeValues(profile).SPARK_MCP_SECRETS), { search: { token: profile.key("bearer"), env: { SERVICE_API_KEY: profile.key("service") } } });
    // mcpServers() decrypts in memory; publicMcpServers never returns a value.
    assert.equal(mcpServers()[0].token, profile.key("bearer")); assert.equal(mcpServers()[0].env.SERVICE_API_KEY, profile.key("service"));
    assert.equal(publicMcpServers()[0].tokenConfigured, true); assert.ok(!JSON.stringify(publicMcpServers()).includes(profile.marker));
    assert.ok(!JSON.stringify(publicMcpServers()).includes(profile.key("bearer")));
  }).then(async () => {
    // Adding a second server keeps the first server's secrets; removing one keeps the other's.
    await saveMcpServer({ id: "other", name: "Other", enabled: true, transport: "http", url: "https://other.invalid/mcp", args: [], token: profile.key("other"), authentication: "bearer" });
    assert.equal(mcpServers().find(s => s.id === "search").token, profile.key("bearer"), "the first server's token survives a second save");
    await removeMcpServer("other");
    assert.equal(mcpServers().find(s => s.id === "search").token, profile.key("bearer"));
    assert.equal(JSON.parse(storeValues(profile).SPARK_MCP_SECRETS).other, undefined, "the removed server's secret is gone");
    // A restart rebuilds memory from the store and the marked configuration.
    delete process.env.SPARK_MCP_SERVERS; mainLoad(profile.config); start();
    assert.equal(mcpServers()[0].token, profile.key("bearer"));
  });
});

// A key written into an MCP server's address or arguments instead of its token or env (2026-10-21): cut out by
// sealCredentials (lib/security/secretValues.ts), kept in the store under its placeholder's id, put back only in memory.
const SEALED = /saved-secret-[0-9a-f]{8}/g;
const remoteServer = (key, args = ["-y", "mcp-remote", "https://remote.invalid/mcp", "--header", `Authorization: Bearer ${key("bearer")}`]) =>
  ({ id: "remote", name: "Remote", enabled: true, transport: "stdio", url: "", command: "npx", args, cwd: "", env: {}, token: "" });

test("a key in an MCP server's address or arguments moves into the store too: config.env and Settings get a placeholder, the server gets the key", async () => {
  const requests = [];
  const listener = createServer((request, response) => { requests.push(request.url); response.writeHead(404).end(); });
  await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise(resolve => listener.close(resolve)));
  const profile = desktop(), { key } = profile, argv = join(profile.root, "argv.json"), base = `http://127.0.0.1:${listener.address().port}`;
  const hostedUrl = `${base}/api/mcp/s/${key("path0123456789")}/mcp?api_key=${encodeURIComponent(`${key("query")}+/=`)}&mode=fast`;
  const remoteArgs = ["-e", `require("node:fs").writeFileSync(${JSON.stringify(argv)}, JSON.stringify(process.argv)); process.exit(1)`, "--",
    "--header", `Authorization: Bearer ${key("bearer")}`, `--api-key=${key("flag")}`, `SERVICE_API_KEY=${key("variable")}`];
  const servers = [
    { id: "hosted", name: "Hosted", enabled: true, transport: "http", url: hostedUrl, command: "", args: [], cwd: "", env: {}, token: "" },
    { ...remoteServer(key, remoteArgs), command: "node" },
  ];
  // As an earlier build left them: the keys as text in config.env. The next start moves them.
  writeFileSync(profile.config, [...TWO_CONNECTIONS, `SPARK_MCP_SERVERS=${encodeMcp(servers)}`, ""].join("\n"));
  assert.deepEqual(restart(profile).migrated, ["SPARK_MCP_SERVERS"]);
  assert.ok(!readFileSync(profile.config, "utf8").includes(profile.marker), "config.env holds no key, in an address or an argument either");
  const marked = decodeMcp(confValue(profile, "SPARK_MCP_SERVERS"));
  assert.equal(marked[0].url.replace(SEALED, "…"), `${base}/api/mcp/s/…/mcp?api_key=…&mode=fast`);
  assert.deepEqual(marked[1].args.map(arg => arg.replace(SEALED, "…")), [...remoteArgs.slice(0, 4), "Authorization: Bearer …", "--api-key=…", "SERVICE_API_KEY=…"]);
  const stored = fragments(profile);
  assert.deepEqual(Object.values(stored.hosted).sort(), [encodeURIComponent(`${key("query")}+/=`), key("path0123456789")].sort(), "each key as written");
  assert.deepEqual(Object.values(stored.remote).sort(), [key("bearer"), key("flag"), key("variable")].sort());
  assert.ok(!JSON.stringify(storeValues(profile)).includes(profile.marker), "in their own file, which no older release rewrites");
  assert.deepEqual(mcpServers().map(server => [server.url, server.args]), servers.map(server => [server.url, server.args]), "memory has them as written");
  assert.ok(!JSON.stringify(publicMcpServers()).includes(profile.marker), "Settings is shown placeholders, never a key");

  // A second start changes no byte: a key keeps its id while it stays the same.
  const files = () => [profile.config, profile.store, profile.keys].map(file => readFileSync(file)), before = files();
  assert.deepEqual(restart(profile).migrated, []);
  assert.deepEqual(files(), before);

  // Launched or connected, the server gets the keys as written; an error the server answers with carries none.
  await assert.rejects(listMcpTools("remote"));
  const launched = JSON.parse(readFileSync(argv, "utf8"));
  for (const arg of remoteArgs.slice(3)) assert.ok(launched.includes(arg), arg);
  await assert.rejects(listMcpTools("hosted"), error => { assert.ok(!error.message.includes(profile.marker), error.message); return true; });
  assert.ok(requests.includes(hostedUrl.slice(base.length)), JSON.stringify(requests));

  // Saved from Settings as shown and renamed: every key stays, and config.env keeps the same placeholders.
  await saveMcpServer({ ...publicMcpServers()[1], name: "Remote renamed" });
  assert.deepEqual(mcpServers()[1].args, remoteArgs);
  assert.deepEqual(decodeMcp(confValue(profile, "SPARK_MCP_SERVERS"))[1].args, marked[1].args);
  // A key typed in Settings goes into the store at once. The ones taken out stay beside it until the next start finds
  // that config.env no longer names them (secretWrites' keepFragments), then leave it.
  await saveMcpServer({ ...publicMcpServers()[1], args: [...publicMcpServers()[1].args.slice(0, 5), `--api-key=${key("typed")}`] });
  assert.ok(!readFileSync(profile.config, "utf8").includes(profile.marker), "a key typed now is never written to config.env");
  assert.deepEqual(Object.values(fragments(profile).remote).sort(), [key("bearer"), key("flag"), key("typed"), key("variable")].sort());
  assert.deepEqual(mcpServers()[1].args, [...remoteArgs.slice(0, 5), `--api-key=${key("typed")}`]);
  restart(profile);
  assert.deepEqual(Object.values(fragments(profile).remote).sort(), [key("bearer"), key("typed")].sort());
  assert.deepEqual(mcpServers()[1].args, [...remoteArgs.slice(0, 5), `--api-key=${key("typed")}`]);
});

test("an OS store that goes away mid-session: a save keeps the placeholder of each key it holds, a new one waits in plain text for the next start", async () => {
  const profile = desktop(), { key } = profile, remote = remoteServer(key);
  writeFileSync(profile.config, [...TWO_CONNECTIONS, `SPARK_MCP_SERVERS=${encodeMcp([remote])}`, ""].join("\n"));
  restart(profile);
  const sealed = decodeMcp(confValue(profile, "SPARK_MCP_SERVERS"))[0].args, storeBefore = readFileSync(profile.store);
  profile.storage.state.available = false;
  // Settings renames it and adds a key to its arguments.
  await saveMcpServer({ ...publicMcpServers()[0], name: "Renamed", args: [...publicMcpServers()[0].args, `--api-key=${key("added")}`] });
  const written = decodeMcp(confValue(profile, "SPARK_MCP_SERVERS"))[0];
  assert.deepEqual(written.args, [...sealed, `--api-key=${key("added")}`], "the stored key keeps its placeholder; the new one is plain until a start moves it");
  assert.ok(!readFileSync(profile.config, "utf8").includes(key("bearer")));
  assert.deepEqual(readFileSync(profile.store), storeBefore, "the store is not touched while it cannot be opened");
  assert.deepEqual(mcpServers()[0].args, [...remote.args, `--api-key=${key("added")}`], "memory has what is in use");

  profile.storage.state.available = true;
  assert.deepEqual(restart(profile).migrated, ["SPARK_MCP_SERVERS"]);
  assert.ok(!readFileSync(profile.config, "utf8").includes(profile.marker));
  assert.deepEqual(mcpServers().map(server => [server.name, server.args]), [["Renamed", [...remote.args, `--api-key=${key("added")}`]]]);
});

test("a placeholder whose key did not open is kept through saves, counts as missing, and opens again at the next good start", async () => {
  const profile = desktop(), { key } = profile, remote = remoteServer(key);
  writeFileSync(profile.config, [...TWO_CONNECTIONS, `SPARK_MCP_SERVERS=${encodeMcp([remote])}`, ""].join("\n"));
  restart(profile);
  profile.storage.state.available = false;
  const closed = restart(profile);
  assert.deepEqual([closed.reason, closed.unopened], ["unavailable", ["SPARK_MCP_SERVERS"]]);
  const server = mcpServers()[0];
  assert.match(server.args[4], /^Authorization: Bearer saved-secret-[0-9a-f]{8}$/);
  // Never launched with the placeholder in the key's place.
  assert.deepEqual(mcpRequirements(server).missing, ["the key in its arguments"]);
  assert.equal(publicMcpServers()[0].status, "needs_credentials");
  await assert.rejects(listMcpTools("remote"), /Add the key in its arguments in Settings/);
  // Saved from Settings meanwhile: the placeholder is kept, so the key is not lost; one it never had is refused.
  await saveMcpServer({ ...publicMcpServers()[0], name: "Renamed" });
  assert.equal(decodeMcp(confValue(profile, "SPARK_MCP_SERVERS"))[0].args[4], server.args[4]);
  await assert.rejects(saveMcpServer({ ...publicMcpServers()[0], args: [...publicMcpServers()[0].args, "--token=saved-secret-0123abcd"] }), /not recognised/);

  profile.storage.state.available = true;
  assert.deepEqual(restart(profile).unopened, []);
  assert.deepEqual(mcpServers().map(item => [item.name, item.args]), [["Renamed", remote.args]]);
  assert.deepEqual(mcpRequirements(mcpServers()[0]).missing, []);
});

test("a key in an MCP server's arguments comes back from a store kept aside, by the id config.env still names", () => {
  const profile = desktop(), { key } = profile, remote = remoteServer(key), original = profile.storage;
  writeFileSync(profile.config, [...TWO_CONNECTIONS, `SPARK_MCP_SERVERS=${encodeMcp([remote])}`, ""].join("\n"));
  restart(profile);
  const sealed = confValue(profile, "SPARK_MCP_SERVERS");
  // The profile on another computer: the store is kept aside, the placeholder stays in config.env and opens nothing.
  const elsewhere = restart(profile, { storage: fakeSafeStorage() });
  assert.deepEqual([elsewhere.unreadable, elsewhere.unopened], [true, ["SPARK_MCP_SERVERS"]]);
  assert.equal(confValue(profile, "SPARK_MCP_SERVERS"), sealed);
  // The MCP keys file is kept aside on its own, under a name a store-era release does not recover (and then delete).
  assert.equal(readdirSync(profile.root).filter(name => /^config\.secrets\.mcp\.unreadable-[\w-]+\.json$/.test(name)).length, 1);
  // Back on the first: the kept store opens and gives the key back.
  const back = restart(profile, { storage: original });
  assert.deepEqual([back.recovered, back.unopened], [["SPARK_MCP_SERVERS:remote"], []]);
  assert.deepEqual(mcpServers()[0].args, remote.args);
  assert.ok(!readFileSync(profile.config, "utf8").includes(profile.marker));
  assert.deepEqual(readdirSync(profile.root).filter(name => name.includes(".unreadable-")), [], "each kept file goes once its keys are back");
});

// Review of 2026-10-21: releases 1.1.0 to 2.1.0 rewrite config.secrets.json at a start that moves a key and at every
// save, keeping only each MCP server's token and env; a key cut out of an address or arguments and kept there was gone
// after a rollback, and its placeholder opened nothing ever again. The release's own code plays it here.
test("a store-era release (1.1.0 to 2.1.0) started and saved on the profile leaves every key cut from an MCP address or arguments", async () => {
  const profile = desktop(), { key } = profile, remote = remoteServer(key);
  const hosted = { id: "hosted", name: "Hosted", enabled: true, transport: "http", url: `https://hosted.invalid/api/mcp/s/${key("path0123456789")}/mcp`, command: "", args: [], cwd: "", env: {}, token: key("hosted-token") };
  writeFileSync(profile.config, [...TWO_CONNECTIONS, `LLM_A_KEY=${key("a")}`, `SPARK_MCP_SERVERS=${encodeMcp([hosted, remote])}`, ""].join("\n"));
  restart(profile);
  const sealed = confValue(profile, "SPARK_MCP_SERVERS"), keys = readFileSync(profile.keys), store = readFileSync(profile.store);

  // Rolled back: its start moves a key entered meanwhile, so it rewrites config.secrets.json...
  appendFileSync(profile.config, `LLM_B_KEY=${key("b")}\n`);
  const older = restart(profile, { storeEra: true });
  assert.deepEqual([older.protection, older.migrated, older.unopened], ["os", ["LLM_B_KEY"], []]);
  assert.notDeepEqual(readFileSync(profile.store), store, "it rewrote config.secrets.json");
  // ...and while it runs a server gets the placeholder where its key was, so it fails to authenticate, but no key.
  const memory = decodeMcp(process.env.SPARK_MCP_SERVERS);
  assert.match(memory[0].url, /^https:\/\/hosted\.invalid\/api\/mcp\/s\/saved-secret-[0-9a-f]{8}\/mcp$/);
  assert.match(memory[1].args[4], /^Authorization: Bearer saved-secret-[0-9a-f]{8}$/);
  assert.equal(memory[0].token, hosted.token, "the token it does have");
  // Its Settings saves rewrite config.env and config.secrets.json again: a server renamed, one added with a token.
  const added = { id: "added", name: "Added", enabled: false, transport: "http", url: "https://added.invalid/mcp", command: "", args: [], cwd: "", env: {}, token: key("added-token") };
  storeEraSave({ SPARK_MCP_SERVERS: encodeMcp([{ ...memory[0], name: "Hosted renamed" }, memory[1], added]) });
  assert.deepEqual(decodeMcp(confValue(profile, "SPARK_MCP_SERVERS")).slice(0, 2).map(server => [server.url, server.args]), decodeMcp(sealed).map(server => [server.url, server.args]), "its placeholders stay in config.env");
  assert.deepEqual(readFileSync(profile.keys), keys, "it never opens the MCP keys file");

  // Back on this build: every key opens again, and what the older release changed is kept.
  const back = restart(profile);
  assert.deepEqual(back.unopened, []);
  assert.deepEqual(mcpServers().map(server => [server.name, server.url, server.args, server.token]),
    [["Hosted renamed", hosted.url, [], hosted.token], ["Remote", "", remote.args, ""], ["Added", added.url, [], added.token]]);
  assert.deepEqual(mcpServers().map(server => mcpRequirements(server).missing), [[], [], []]);
  assert.deepEqual([process.env.LLM_A_KEY, process.env.LLM_B_KEY], [key("a"), key("b")]);
  assert.ok(!readFileSync(profile.config, "utf8").includes(profile.marker));
});

test("MCP keys this change's first version kept in config.secrets.json move to their own file at the next start", () => {
  const profile = desktop(), { key } = profile, remote = remoteServer(key);
  writeFileSync(profile.config, [...TWO_CONNECTIONS, `SPARK_MCP_SERVERS=${encodeMcp([{ ...remote, args: [...remote.args.slice(0, 4), "Authorization: Bearer saved-secret-0123abcd"] }])}`, ""].join("\n"));
  const firstVersion = { SPARK_MCP_SECRETS: JSON.stringify({ remote: { fragments: { "0123abcd": key("bearer") } } }) };
  writeFileSync(profile.store, JSON.stringify({ format: "spark-chat-secrets", version: 1, cipher: "electron-safeStorage", data: profile.storage.encrypt(JSON.stringify(firstVersion)) }));
  const config = readFileSync(profile.config);
  assert.deepEqual(restart(profile).unopened, []);
  assert.deepEqual([storeValues(profile), fragments(profile)], [{}, { remote: { "0123abcd": key("bearer") } }]);
  assert.deepEqual(readFileSync(profile.config), config, "config.env names the same placeholder");
  // So a store-era release that rewrites config.secrets.json now leaves it.
  restart(profile, { storeEra: true });
  storeEraSave({ SPARK_MCP_SERVERS: process.env.SPARK_MCP_SERVERS });
  assert.deepEqual(restart(profile).unopened, []);
  assert.deepEqual(mcpServers()[0].args, remote.args);
});

// Review of 2026-10-21: a save writes the store before config.env. A placeholder names its value, not its place, so a
// save that kept only the new key left config.env, when its rename then failed, naming a key the store no longer had.
test("a save that replaces a key in an MCP server's arguments keeps the old one until config.env no longer names it", async () => {
  const profile = desktop(), { key } = profile, remote = remoteServer(key);
  writeFileSync(profile.config, [...TWO_CONNECTIONS, `SPARK_MCP_SERVERS=${encodeMcp([remote])}`, ""].join("\n"));
  restart(profile);
  const config = readFileSync(profile.config), shown = publicMcpServers()[0];
  // Settings replaces the Bearer key. The store is written, then config.env cannot be (a folder in its place fails
  // the write as another program holding it would): memory and config.env keep the old key.
  renameSync(profile.config, `${profile.config}.held`); mkdirSync(profile.config);
  await assert.rejects(saveMcpServer({ ...shown, args: [...shown.args.slice(0, 4), `Authorization: Bearer ${key("replaced")}`] }));
  rmdirSync(profile.config); renameSync(`${profile.config}.held`, profile.config);
  assert.deepEqual(readFileSync(profile.config), config);
  assert.deepEqual(Object.values(fragments(profile).remote), [key("bearer")], "The recoverable settings transaction now rolls back the entire key replacement when config.env cannot be written");
  assert.deepEqual(mcpServers()[0].args, remote.args);

  // The next start opens the key config.env still names, and keeps only that one.
  assert.deepEqual(restart(profile).unopened, []);
  assert.deepEqual(mcpServers()[0].args, remote.args);
  assert.deepEqual(Object.values(fragments(profile).remote), [key("bearer")]);
});

test("the store-era release this plays is that release's own code", t => {
  const root = new URL("../", import.meta.url), fixtures = new URL("./fixtures/store-era/", import.meta.url);
  // configValues.ts is lib/security/credentials.ts: `credentials*` is never committed (.gitignore).
  for (const [name, fixture] of [["secretStore.ts", "secretStore.ts"], ["credentials.ts", "configValues.ts"]]) {
    const released = spawnSync("git", ["show", `v2.1.0:lib/${name}`], { cwd: root, encoding: "utf8", windowsHide: true });
    if (released.status !== 0) { t.skip("this clone has no v2.1.0 tag"); return; }
    // Only the header (lines starting with //) and the log import's path differ.
    const copy = readFileSync(new URL(fixture, fixtures), "utf8").replace(/^(?:\/\/.*\n)+/, "").replace(`from "../../../lib/platform/log";`, `from "./log";`);
    assert.equal(copy, released.stdout.replace(/\r\n/g, "\n"), name);
  }
});

test("1.0.6 on the same profile: its saves keep every key it did not change, a key entered there replaces the stored one, its removals remove", () => {
  const profile = desktop(), { key } = profile;
  const kept = { id: "kept", name: "Kept", enabled: false, transport: "http", url: "https://kept.invalid/mcp", command: "", args: [], cwd: "", env: {}, token: key("mcp-kept") };
  writeFileSync(profile.config, [...TWO_CONNECTIONS, `LLM_A_KEY=${key("a")}`, `LLM_B_KEY=${key("b")}`, `SEARCH_BRAVE_KEY=${key("brave")}`, `TYPESAFE_API_KEY=${key("jev")}`,
    `HF_TOKEN=${key("hf")}`, `SPARK_MCP_SERVERS=${encodeMcp([kept])}`, ""].join("\n"));
  assert.deepEqual(restart(profile).migrated.sort(), ["HF_TOKEN", "LLM_A_KEY", "LLM_B_KEY", "SEARCH_BRAVE_KEY", "SPARK_MCP_SERVERS", "TYPESAFE_API_KEY"]);

  // 1.0.6 reads the markers as its keys (requests with them fail, nothing leaks) and its Settings save copies them back.
  restart(profile, { older: true });
  assert.equal(process.env.LLM_B_KEY, mark("LLM_B_KEY")); assert.equal(process.env.HF_TOKEN, undefined, "no marker for Hugging Face: 1.0.6 would send it");
  const settings = connectionSettings();
  assert.ok(settings.endpoints.every(endpoint => endpoint.keyConfigured) && settings.braveKeyConfigured, "1.0.6 shows the keys as saved");
  olderSave(profile, connectionConfigValues({ ...settings, endpoints: settings.endpoints.map(endpoint => endpoint.id === "a" ? { ...endpoint, apiKey: key("a-again") } : endpoint) }));
  assert.equal(confValue(profile, "LLM_B_KEY"), mark("LLM_B_KEY"), "not a blank");
  assert.equal(confValue(profile, "SEARCH_BRAVE_KEY"), mark("SEARCH_BRAVE_KEY"));
  // It adds an MCP server: the marked list it sees plus one with a plain token.
  olderSave(profile, { SPARK_MCP_SERVERS: encodeMcp([...decodeMcp(process.env.SPARK_MCP_SERVERS), { ...kept, id: "added", name: "Added", url: "https://added.invalid/mcp", token: key("mcp-added") }]) });

  // This build again: the key entered in 1.0.6 moves in, every other key is still there, nothing plain stays.
  const back = restart(profile);
  assert.deepEqual(back.migrated.sort(), ["LLM_A_KEY", "SPARK_MCP_SERVERS"]); assert.deepEqual(back.unopened, []);
  const stored = storeValues(profile);
  assert.deepEqual([stored.LLM_A_KEY, stored.LLM_B_KEY, stored.SEARCH_BRAVE_KEY, stored.TYPESAFE_API_KEY, stored.HF_TOKEN], [key("a-again"), key("b"), key("brave"), key("jev"), key("hf")]);
  assert.deepEqual(JSON.parse(stored.SPARK_MCP_SECRETS), { kept: { token: key("mcp-kept") }, added: { token: key("mcp-added") } }, "both MCP servers keep their tokens");
  assert.deepEqual(mcpServers().map(server => [server.id, server.token]), [["kept", key("mcp-kept")], ["added", key("mcp-added")]]);
  assert.ok(!readFileSync(profile.config, "utf8").includes(profile.marker), "config.env holds no key");

  // 1.0.6 removes connection B and the Brave key: those are removals, and this build honours them.
  restart(profile, { older: true });
  const older = connectionSettings();
  olderSave(profile, connectionConfigValues({ ...older, endpoints: older.endpoints.filter(endpoint => endpoint.id === "a"), removeBraveKey: true, searchProvider: "duckduckgo" }));
  restart(profile);
  assert.deepEqual(Object.keys(storeValues(profile)).filter(name => name !== "SPARK_MCP_SECRETS").sort(), ["HF_TOKEN", "LLM_A_KEY", "TYPESAFE_API_KEY"]);
  assert.match(logText(profile), /"event":"secrets\.removed".*"names":\["LLM_B_KEY","SEARCH_BRAVE_KEY"\]/, "a removal is logged by name");
});

test("a start that cannot read the store never lets a Settings save delete a stored key, also from a store config.env does not mark", async () => {
  const profile = desktop(), { key } = profile;
  writeFileSync(profile.config, [...TWO_CONNECTIONS, `LLM_A_KEY=${key("a")}`, `LLM_B_KEY=${key("b")}`, `SEARCH_BRAVE_KEY=${key("brave")}`, ""].join("\n"));
  restart(profile);
  const good = readFileSync(profile.store), aside = join(profile.root, "store-held-elsewhere");

  // Another program holds the store at this start (a folder in its place reads as EISDIR, as a lock reads as EBUSY).
  renameSync(profile.store, `${profile.store}.kept`); mkdirSync(profile.store);
  const failed = restart(profile);
  assert.deepEqual([failed.protection, failed.reason, failed.unopened], ["plaintext", "read-failed", ["LLM_A_KEY", "LLM_B_KEY", "SEARCH_BRAVE_KEY"]]);
  assert.match(protectionNote(failed), /^config\.secrets\.json could not be read at this start .*so 3 saved keys \(LLM_A_KEY, LLM_B_KEY, SEARCH_BRAVE_KEY\) could not be opened: restart the app to open them\. They are kept, not lost/);
  saveConfigValues(connectionConfigValues(connectionSettings()));
  for (const name of ["LLM_A_KEY", "LLM_B_KEY", "SEARCH_BRAVE_KEY"]) assert.equal(confValue(profile, name), mark(name), `${name} keeps its marker`);
  assert.match(logText(profile), /"event":"secrets\.store_read_failed"/);
  renameSync(profile.store, aside); renameSync(`${profile.store}.kept`, profile.store);
  assert.deepEqual(readFileSync(profile.store), good);
  restart(profile);
  assert.deepEqual([process.env.LLM_A_KEY, process.env.LLM_B_KEY, process.env.SEARCH_BRAVE_KEY], [key("a"), key("b"), key("brave")], "every key opens at the next start");

  // A store of this change's first version: config.env has no line for its keys and the whole MCP list is encrypted.
  // 1.0.6 later added and removed its own server, leaving a blank SPARK_MCP_SERVERS= it wrote without seeing the list.
  const legacy = [{ id: "legacy", name: "Legacy", enabled: false, transport: "http", url: "https://legacy.invalid/mcp", command: "", args: [], cwd: "", env: {}, token: key("mcp-legacy") }];
  const firstVersion = { LLM_A_KEY: key("a"), LLM_B_KEY: key("b"), SPARK_MCP_SERVERS: encodeMcp(legacy) };
  writeFileSync(profile.store, JSON.stringify({ format: "spark-chat-secrets", version: 1, cipher: "electron-safeStorage", data: profile.storage.encrypt(JSON.stringify(firstVersion)) }));
  writeFileSync(profile.config, [...TWO_CONNECTIONS.filter(line => !line.startsWith("SEARCH_PROVIDER=")), "SEARCH_PROVIDER=duckduckgo", "SPARK_MCP_SERVERS=", ""].join("\n"));
  profile.storage.state.available = false;
  const closed = restart(profile);
  assert.deepEqual([closed.reason, closed.unopened, closed.storeFile], ["unavailable", [], true]);
  assert.match(protectionNote(closed), /unavailable at this start, so the saved keys in config\.secrets\.json could not be opened\. They are kept/);
  assert.match((await (await settingsGet()).json()).keyNotice, /could not be opened/, "Settings says so too");
  saveConfigValues(connectionConfigValues(connectionSettings()));
  assert.doesNotMatch(readFileSync(profile.config, "utf8"), /^LLM_[AB]_KEY=$/m, "no blank for a key the store may hold");
  profile.storage.state.available = true;
  const opened = restart(profile);
  assert.deepEqual([process.env.LLM_A_KEY, process.env.LLM_B_KEY], [key("a"), key("b")]);
  assert.equal(confValue(profile, "LLM_A_KEY"), mark("LLM_A_KEY"), "a stored key without a line gets its marker");
  assert.deepEqual(mcpServers().map(server => [server.id, server.token]), [["legacy", key("mcp-legacy")]], "1.0.6's blank never removes a list it could not see");
  assert.equal(decodeMcp(confValue(profile, "SPARK_MCP_SERVERS"))[0].token, mark("SPARK_MCP_SERVERS"));
  assert.deepEqual(opened.unopened, []);
});

test("only a removal made in this build's Settings blanks a key that did not open, and a moved address asks for that key again", async () => {
  const profile = desktop(), { key } = profile;
  writeFileSync(profile.config, [...TWO_CONNECTIONS, `LLM_A_KEY=${key("a")}`, `LLM_B_KEY=${key("b")}`, `SEARCH_BRAVE_KEY=${key("brave")}`, `TYPESAFE_API_KEY=${key("jev")}`, ""].join("\n"));
  restart(profile);
  profile.storage.state.available = false;
  restart(profile);
  const post = async body => { const response = await settingsPost(new Request("http://localhost/api/agent-settings", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...harnessSettings(), typeSafeEnabled: false, ...body }) })); return { status: response.status, body: await response.json() }; };
  const settings = connectionSettings();

  // Connection A moves to another server: its key, which did not open, must not follow it silently.
  const moved = await post({ connections: { ...settings, endpoints: settings.endpoints.map(endpoint => endpoint.id === "a" ? { ...endpoint, baseUrl: "https://elsewhere.invalid/v1" } : endpoint) } });
  assert.equal(moved.status, 400); assert.match(moved.body.error, /address changed, and this connection's saved key could not be opened at this start/);

  // The user removes connection B, the Brave key and the Jev key; connection A is saved unchanged.
  const saved = await post({ removeTypeSafeKey: true, connections: { ...settings, endpoints: settings.endpoints.filter(endpoint => endpoint.id === "a"), removeBraveKey: true, searchProvider: "duckduckgo" } });
  assert.equal(saved.status, 200, saved.body.error);
  assert.equal(confValue(profile, "LLM_A_KEY"), mark("LLM_A_KEY"), "kept: the save did not know the key");
  for (const name of ["LLM_B_KEY", "SEARCH_BRAVE_KEY", "TYPESAFE_API_KEY"]) assert.equal(confValue(profile, name), "", `${name} removed by the user`);
  assert.match(saved.body.keyNotice, /LLM_A_KEY/);

  profile.storage.state.available = true;
  restart(profile);
  assert.deepEqual(Object.keys(storeValues(profile)), ["LLM_A_KEY"], "the next start that opens the store applies exactly the user's removals");
  assert.equal(process.env.LLM_A_KEY, key("a"));
});

test("the local server window's own save writes no key and blanks no marker, whatever state the key store is in", async () => {
  const profile = desktop(), { key } = profile;
  Object.assign(process.env, { LLAMA_PORT: "18080", LLAMA_MODEL_DIRS: join(profile.root, "no-models") });
  const LOCAL = ["LLM_ENDPOINTS=a,b,local_llama", "LLM_LOCAL_LLAMA_URL=http://127.0.0.1:18080/v1", "LLM_LOCAL_LLAMA_TYPE=openai", "LLM_LOCAL_LLAMA_LABEL=Local"];
  const KEYS = ["LLM_A_KEY", "LLM_B_KEY", "SEARCH_BRAVE_KEY", "TYPESAFE_API_KEY"];
  writeFileSync(profile.config, [...TWO_CONNECTIONS.filter(line => !line.startsWith("LLM_ENDPOINTS=")), ...LOCAL, `LLM_A_KEY=${key("a")}`, `LLM_B_KEY=${key("b")}`, `SEARCH_BRAVE_KEY=${key("brave")}`, `TYPESAFE_API_KEY=${key("jev")}`, ""].join("\n"));
  restart(profile);
  const window =async contextTokens => {
    const response = await saveWindow(new Request("http://localhost/api/local-models/window", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ contextTokens }) }));
    return { status: response.status, body: await response.json() };
  };
  const markersKept = when => {
    for (const name of KEYS) assert.equal(confValue(profile, name), mark(name), `${when}: ${name} keeps its marker`);
    assert.ok(!readFileSync(profile.config, "utf8").includes(profile.marker), `${when}: config.env holds no key`);
  };

  // The store opened: the window is saved with its LLAMA_MAX_CTX copy, and the store is not even rewritten.
  const store = readFileSync(profile.store), encrypted = profile.storage.state.encrypted;
  const saved = await window(65536);
  assert.equal(saved.status, 200, saved.body.error);
  assert.equal(confValue(profile, "LLM_LOCAL_LLAMA_CONTEXT_TOKENS"), "65536"); assert.equal(confValue(profile, "LLAMA_MAX_CTX"), "65536");
  markersKept("opened");
  assert.deepEqual(readFileSync(profile.store), store, "the store is untouched");
  assert.equal(profile.storage.state.encrypted, encrypted, "nothing was encrypted");
  assert.deepEqual(KEYS.map(name => process.env[name]), [key("a"), key("b"), key("brave"), key("jev")], "every key stays in use");

  // Another program holds config.secrets.json: Save settings refuses then, the window, which changes no key, is saved.
  renameSync(profile.store, `${profile.store}.kept`); mkdirSync(profile.store);
  const held = await window(131072);
  assert.equal(held.status, 200, held.body.error);
  assert.equal(confValue(profile, "LLAMA_MAX_CTX"), "131072");
  markersKept("held");
  renameSync(profile.store, join(profile.root, "held-folder")); renameSync(`${profile.store}.kept`, profile.store);

  // The OS store went away after this start opened it: no key is written out as plain text.
  profile.storage.state.available = false;
  assert.equal((await window(65536)).status, 200);
  markersKept("gone");

  // A start that could not open the store: no blank removes a key it holds.
  const closed = restart(profile);
  assert.deepEqual(closed.unopened, KEYS);
  const unopened = await window(98304);
  assert.equal(unopened.status, 200, unopened.body.error);
  assert.equal(confValue(profile, "LLAMA_MAX_CTX"), "98304");
  markersKept("unopened");
  profile.storage.state.available = true;
  restart(profile);
  assert.deepEqual(KEYS.map(name => process.env[name]), [key("a"), key("b"), key("brave"), key("jev")], "every key opens at the next start");
  assert.deepEqual(Object.keys(storeValues(profile)).sort(), KEYS);
});

test("a window change in the single-endpoint form moves its key under the connection's name, as Save settings does", async () => {
  const profile = desktop(), { key } = profile;
  Object.assign(process.env, { LLAMA_PORT: "18080", LLAMA_MODEL_DIRS: join(profile.root, "no-models") });
  for (const name of Object.keys(process.env)) if (/^LLM_(?:ENDPOINTS|TEST_)/.test(name)) delete process.env[name];
  writeFileSync(profile.config, ["LLM_BASE_URL=http://127.0.0.1:18080/v1", "LLM_TYPE=openai", "LLM_MODEL=m", `LLM_API_KEY=${key("single")}`, ""].join("\n"));
  restart(profile);
  assert.equal(confValue(profile, "LLM_API_KEY"), mark("LLM_API_KEY"));
  const response = await saveWindow(new Request("http://localhost/api/local-models/window", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ contextTokens: 65536 }) }));
  assert.equal(response.status, 200, (await response.clone().json()).error);
  assert.equal(confValue(profile, "LLM_ENDPOINTS"), "default");
  assert.equal(confValue(profile, "LLM_DEFAULT_KEY"), mark("LLM_DEFAULT_KEY"), "the moved key is saved encrypted under its new name");
  assert.equal(confValue(profile, "LLM_API_KEY"), mark("LLM_API_KEY"), "and its old marker is not blanked");
  assert.equal(storeValues(profile).LLM_DEFAULT_KEY, key("single"));
  assert.equal(readConfig().endpoints[0].apiKey, key("single"), "the connection keeps its key");
  assert.ok(!readFileSync(profile.config, "utf8").includes(profile.marker));
});

test("the Obsidian chat export masks a known key that reached the transcript", () => {
  const profile = desktop();
  writeFileSync(profile.config, `LLM_ENDPOINTS=test\nLLM_TEST_URL=https://a.invalid/v1\nLLM_TEST_TYPE=openai\nLLM_TEST_LABEL=Test\nLLM_TEST_KEY=${profile.key("connection")}\n`);
  mainLoad(profile.config); start();
  const vault = join(profile.root, "vault"); mkdirSync(vault, { recursive: true });
  const conv = createConversation("Export");
  addMessage(conv.id, "user", `My key is ${profile.key("connection")}, please use it.`, { state: "done" });
  addMessage(conv.id, "assistant", "Understood.", { state: "done" });
  return import("../lib/integrations/obsidian.ts").then(async ({ saveObsidianVault, exportObsidian }) => {
    saveObsidianVault(vault);
    const result = exportObsidian({ kind: "chat", conversationId: conv.id });
    const text = readFileSync(join(vault, result.path), "utf8");
    assert.ok(!text.includes(profile.marker), "the exported chat note carries no key");
    assert.match(text, /\[redacted\]/);
    void getConversation(conv.id);
  });
});
