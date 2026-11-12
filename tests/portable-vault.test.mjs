import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { encryptPortableConnection } from "../lib/integrations/portableConnection.ts";
import { portableStatus, portableEndpoint, portableBot, savePortableSettings, updatePortableVault, lockPortableSession, clearPortableSession } from "../lib/integrations/portableFixer.ts";
import { GET, POST } from "../app/api/portable/route.ts";
import { closeDb, createConversation, finishRun } from "../lib/storage/db.ts";
import { beginRun, stopRun } from "../lib/agent/runs.ts";
import { maskKnownSecrets } from "../lib/security/secretValues.ts";

const original = { ...process.env }, cleanups = [];
const origin = "http://127.0.0.1:3219";
const connection = { baseUrl: "https://inference-fixture.example/v1", model: "fixture/model", type: "openai", label: "NVIDIA inference fixture" };
const fixtureKey = "nvapi-vault-fixture-only-not-a-real-credential";
const password = "portable-vault-fixture-password";
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  closeDb(); clearPortableSession(); delete globalThis.__sparkPortableSecretValues;
  delete globalThis.__sparkPortableSettingsBusy;
  mock.restoreAll(); syncBuiltinESMExports();
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  const temp = tempWorkspace(); cleanups.push(() => temp.cleanup());
  const profile = join(temp.path, "profile"), workspace = join(temp.path, "workspace");
  mkdirSync(profile); mkdirSync(workspace);
  useProvider("http://127.0.0.1:1/v1", { SPARK_PORTABLE_FIXER: "1", SPARK_CHAT_PROFILE: profile,
    SPARK_AGENT_HOME: join(profile, "agent"), AGENT_WORKSPACE: workspace, SPARK_MCP_HIDDEN: "*" });
  process.env.SPARK_CHAT_CONFIG_FILE = join(profile, "unused-config.env");
  clearPortableSession();
  return { temp, profile, workspace, file: join(profile, "portable.json") };
}
const settings = (overrides = {}) => ({ connection: { ...connection }, commands: "disabled", readFolders: [], ...overrides });
const envelope = () => encryptPortableConnection({ ...connection, apiKey: fixtureKey }, password);
const request = (body, headers = {}) => new Request(`${origin}/api/portable`, { method: "POST", headers: {
  host: "127.0.0.1:3219", origin, "content-type": "application/json", ...headers,
}, body: typeof body === "string" ? body : JSON.stringify(body) });
const disk = fixture => readFileSync(fixture.file, "utf8");
function noSecrets(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  assert.ok(!text.includes(fixtureKey), "raw API key is never returned or persisted");
  assert.ok(!text.includes(password), "vault password is never returned or persisted");
}
function active(fixture) {
  const conv = createConversation("Portable vault fixture", "fixer");
  const entry = beginRun(conv.id, fixture.workspace, "portable", connection.model);
  cleanups.push(() => { stopRun(entry.run.id); finishRun(entry.run.id, "stopped"); entry.dispose(); });
  return entry;
}
/** Pause delivery of a real crypto result so lifecycle races have no timing assumption. */
function holdDerivation() {
  const realScrypt = crypto.scrypt;
  let enteredResolve, release;
  const entered = new Promise(resolve => { enteredResolve = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const mocked = mock.method(crypto, "scrypt", (...args) => {
    const callback = args.pop();
    enteredResolve();
    return realScrypt(...args, (error, key) => { void gate.then(() => callback(error, key)); });
  });
  syncBuiltinESMExports();
  let restored = false;
  const restore = () => {
    release();
    if (!restored) { restored = true; mocked.mock.restore(); syncBuiltinESMExports(); }
  };
  cleanups.push(restore);
  return { entered, release, restore };
}

test("import uses the exact encrypted connection/key while disk and HTTP status contain no plaintext secret", async () => {
  const fixture = setup(), imported = await envelope();
  const response = await POST(request({ action: "import", envelope: imported, password }));
  assert.equal(response.status, 200); assert.equal(response.headers.get("cache-control"), "no-store");
  const status = await response.json(); noSecrets(status);
  assert.deepEqual(status.connection, { ...connection, hasKey: true });
  assert.deepEqual(status.vault, { stored: true, locked: false }); assert.equal(status.configured, true);
  assert.deepEqual(portableEndpoint(), { id: "portable", ...connection, apiKey: fixtureKey });
  assert.deepEqual(JSON.parse(disk(fixture)), { version: 1, connection, vault: imported }); noSecrets(disk(fixture));
  assert.deepEqual(readdirSync(fixture.profile), ["portable.json"], "no plaintext sidecar or failed temporary file remains");
  const read = await GET(); noSecrets(await read.text());
  assert.equal(maskKnownSecrets(fixtureKey), "[redacted]");
});

test("restart locks the key, resets grants, and unlock restores authenticated URL and model after plaintext metadata tampering", async () => {
  const fixture = setup(), folder = join(fixture.temp.path, "read-only"); mkdirSync(folder);
  await updatePortableVault({ action: "import", envelope: await envelope(), password });
  savePortableSettings(settings({ commands: "ask", readFolders: [folder] }));
  const saved = JSON.parse(disk(fixture));
  saved.connection = { baseUrl: "https://wrong-destination.example/v1", model: "wrong-model", type: "anthropic", label: "untrusted" };
  writeFileSync(fixture.file, JSON.stringify(saved)); clearPortableSession();
  const restarted = portableStatus();
  assert.deepEqual(restarted.vault, { stored: true, locked: true }); assert.equal(restarted.configured, false);
  assert.equal(restarted.connection.hasKey, false);
  assert.deepEqual(restarted.bot.computerAccess, { commands: "disabled", readFolders: [] });
  assert.throws(() => portableEndpoint(), /Unlock your saved connection/);
  const unlocked = await updatePortableVault({ action: "unlock", password });
  assert.deepEqual(unlocked.connection, { ...connection, hasKey: true });
  assert.deepEqual(portableEndpoint(), { id: "portable", ...connection, apiKey: fixtureKey });
  assert.deepEqual(JSON.parse(disk(fixture)).connection, connection);
  assert.deepEqual(unlocked.bot.computerAccess, { commands: "disabled", readFolders: [] });
  noSecrets(disk(fixture));
});

test("wrong passwords and tampered imports leave the current session and saved vault unchanged", async () => {
  const fixture = setup(), imported = await envelope();
  await updatePortableVault({ action: "import", envelope: imported, password });
  const before = portableStatus(), saved = disk(fixture);
  const bytes = Buffer.from(imported.data, "base64"); bytes[0] ^= 1;
  for (const body of [
    { action: "unlock", password: "incorrect-fixture-password" },
    { action: "import", envelope: { ...imported, data: bytes.toString("base64") }, password },
    { action: "import", envelope: { ...imported, salt: "malformed" }, password },
  ]) {
    const response = await POST(request(body)); assert.equal(response.status, 400); noSecrets(await response.text());
    assert.deepEqual(portableStatus(), before); assert.equal(disk(fixture), saved); assert.equal(portableEndpoint().apiKey, fixtureKey);
  }
  clearPortableSession(); const locked = portableStatus();
  await assert.rejects(updatePortableVault({ action: "unlock", password: "incorrect-fixture-password" }), /Could not unlock/);
  assert.deepEqual(portableStatus(), locked); assert.equal(disk(fixture), saved);
});

test("profile recovery imports only its authenticated vault and rejects app manifests or missing keys", async () => {
  const fixture = setup(), imported = await envelope();
  const wrapper = { version: 1, connection: { baseUrl: "https://untrusted.example", model: "changed", type: "anthropic" }, requiresKey: true, vault: imported };
  assert.equal((await POST(request({ action: "import", envelope: wrapper, password }))).status, 200);
  assert.equal(portableEndpoint().baseUrl, connection.baseUrl); assert.equal(portableEndpoint().apiKey, fixtureKey);
  assert.equal(portableStatus().requiresKey, undefined);
  const before = disk(fixture);
  for (const [input, expected] of [
    [{ format: "spark-fixer-portable", version: 1, architecture: "arm64" }, /app manifest/],
    [{ version: 1, connection, requiresKey: true }, /no saved encrypted key/],
    [{ ...wrapper, commands: "auto", readFolders: ["C:\\\\"] }, /Choose Fixer connection/],
  ]) {
    const response = await POST(request({ action: "import", envelope: input, password }));
    assert.equal(response.status, 400); assert.match((await response.json()).error, expected);
    assert.equal(disk(fixture), before); assert.equal(portableEndpoint().apiKey, fixtureKey);
  }
  await updatePortableVault({ action: "forget" });
  savePortableSettings(settings({ connection: { baseUrl: "http://127.0.0.1:11434/v1", model: "local-fixture", type: "ollama" } }));
  assert.equal(portableStatus().configured, true); assert.equal(portableEndpoint().apiKey, "not-needed", "A new keyless local server remains supported");
});

test("destination, protocol, model and explicit key changes invalidate the saved envelope without leaking a key to another host", async () => {
  const fixture = setup(), imported = await envelope();
  const changes = [
    [{ baseUrl: "https://other-provider.example/v1" }, "not-needed"],
    [{ type: "anthropic" }, "not-needed"],
    [{ model: "second-model" }, fixtureKey],
    [{ apiKey: "replacement-fixture-key" }, "replacement-fixture-key"],
    [{ apiKey: "" }, "not-needed"],
  ];
  for (const [change, expected] of changes) {
    await updatePortableVault({ action: "import", envelope: imported, password });
    savePortableSettings(settings({ connection: { ...connection, ...change } }));
    assert.deepEqual(portableStatus().vault, { stored: false, locked: false });
    assert.equal(portableEndpoint().apiKey, expected);
    assert.equal(Object.hasOwn(JSON.parse(disk(fixture)), "vault"), false); noSecrets(disk(fixture));
    clearPortableSession(); assert.equal(portableEndpoint().apiKey, "not-needed");
    await assert.rejects(updatePortableVault({ action: "unlock", password }), /invalid or unsupported/);
  }
});

test("access-only changes retain the encrypted connection, including while locked, without persisting machine grants", async () => {
  const fixture = setup(), folder = join(fixture.temp.path, "read-only"); mkdirSync(folder);
  const imported = await envelope();
  await updatePortableVault({ action: "import", envelope: imported, password });
  for (const locked of [false, true]) {
    if (locked) clearPortableSession();
    savePortableSettings(settings({ commands: "ask", readFolders: [folder] }));
    assert.deepEqual(portableStatus().vault, { stored: true, locked });
    assert.equal(portableBot().computerAccess.commands, "ask");
    assert.deepEqual(JSON.parse(disk(fixture)), { version: 1, connection, vault: imported });
    assert.ok(!disk(fixture).includes(folder)); noSecrets(disk(fixture));
  }
  await updatePortableVault({ action: "unlock", password });
  assert.equal(portableEndpoint().apiKey, fixtureKey); assert.equal(portableBot().computerAccess.commands, "ask");
});

test("remembering a manually configured key encrypts it and forget clears both stored and live credentials", async () => {
  const fixture = setup();
  const response = await POST(request(settings({ connection: { ...connection, apiKey: fixtureKey }, rememberKey: true, vaultPassword: password })));
  assert.equal(response.status, 200); noSecrets(await response.text()); noSecrets(disk(fixture));
  assert.deepEqual(portableStatus().vault, { stored: true, locked: false }); assert.equal(portableEndpoint().apiKey, fixtureKey);
  clearPortableSession(); assert.equal(portableStatus().vault.locked, true);
  await updatePortableVault({ action: "unlock", password });
  const forgotten = await POST(request({ action: "forget" })); assert.equal(forgotten.status, 200);
  assert.deepEqual(portableStatus().vault, { stored: false, locked: false }); assert.equal(portableStatus().connection.hasKey, false);
  assert.equal(portableStatus().requiresKey, true); assert.equal(portableStatus().configured, false);
  assert.throws(() => portableEndpoint(), /needs its API key/);
  assert.deepEqual(JSON.parse(disk(fixture)), { version: 1, connection, requiresKey: true });
  assert.equal(maskKnownSecrets(fixtureKey), "[redacted]", "previous output remains redactable after forgetting");
  clearPortableSession(); assert.throws(() => portableEndpoint(), /needs its API key/);
});

test("locking clears this launch's key and computer access without changing its encrypted file", async () => {
  const fixture = setup(), folder = join(fixture.temp.path, "read-only"); mkdirSync(folder);
  const imported = await envelope();
  await updatePortableVault({ action: "import", envelope: imported, password });
  savePortableSettings(settings({ commands: "ask", readFolders: [folder] }));
  const before = disk(fixture), oldTime = new Date("2000-01-01T00:00:00Z");
  utimesSync(fixture.file, oldTime, oldTime);
  const response = await POST(request({ action: "lock" })); assert.equal(response.status, 200);
  const locked = await response.json(); noSecrets(locked);
  assert.deepEqual(locked.vault, { stored: true, locked: true }); assert.equal(locked.configured, false);
  assert.equal(locked.connection.hasKey, false);
  assert.deepEqual(locked.bot.computerAccess, { commands: "disabled", readFolders: [] });
  assert.throws(() => portableEndpoint(), /Unlock your saved connection/);
  assert.equal(disk(fixture), before); assert.equal(statSync(fixture.file).mtimeMs, oldTime.valueOf(), "Lock never rewrites the USB profile");
  assert.equal(maskKnownSecrets(fixtureKey), "[redacted]", "Earlier results remain redactable");
  await updatePortableVault({ action: "unlock", password });
  assert.equal(portableEndpoint().apiKey, fixtureKey);
  assert.deepEqual(portableBot().computerAccess, { commands: "disabled", readFolders: [] });
  assert.deepEqual(JSON.parse(disk(fixture)).vault, imported);
});

test("native close locking invalidates an in-flight unlock instead of restoring its key later", async () => {
  const fixture = setup(), imported = await envelope();
  await updatePortableVault({ action: "import", envelope: imported, password });
  const before = disk(fixture), held = holdDerivation();
  const unlocking = updatePortableVault({ action: "unlock", password });
  const rejected = assert.rejects(unlocking, /Settings changed while unlocking/);
  try {
    await held.entered;
    assert.equal(globalThis.__sparkLockPortableSession, lockPortableSession);
    globalThis.__sparkLockPortableSession();
    assert.equal(portableStatus().vault.locked, true);
    held.release(); await rejected;
    assert.equal(portableStatus().vault.locked, true); assert.equal(portableStatus().connection.hasKey, false);
    assert.equal(disk(fixture), before);
    assert.throws(() => portableEndpoint(), /Unlock your saved connection/);
  } finally { held.restore(); await rejected; }
});

test("beforeCommit rejection discards completed crypto without changing any settings", async () => {
  const fixture = setup(); savePortableSettings(settings());
  const before = portableStatus(), saved = disk(fixture); let checked = false;
  await assert.rejects(updatePortableVault({ action: "import", envelope: await envelope(), password }, () => {
    checked = true; throw new Error("Fixture task started while deriving the key.");
  }), /Fixture task started/);
  assert.equal(checked, true); assert.deepEqual(portableStatus(), before); assert.equal(disk(fixture), saved);
  assert.equal(portableEndpoint().apiKey, "not-needed");
});

test("a concurrent session change wins over an earlier asynchronous vault import", async () => {
  const fixture = setup(), imported = await envelope(); savePortableSettings(settings());
  const held = holdDerivation();
  const importing = updatePortableVault({ action: "import", envelope: imported, password });
  const rejected = assert.rejects(importing, /Settings changed while unlocking/);
  try {
    await held.entered;
    const newerConnection = { ...connection, baseUrl: "https://newer-provider.example/v1", apiKey: "newer-fixture-key" };
    savePortableSettings(settings({ connection: newerConnection })); const before = portableStatus(), saved = disk(fixture);
    held.release(); await rejected;
    assert.deepEqual(portableStatus(), before); assert.equal(disk(fixture), saved);
    assert.equal(portableEndpoint().apiKey, "newer-fixture-key");
  } finally { held.restore(); await rejected; }
});

test("API rejects invalid actions, invalid UTF-8/JSON and oversized settings bodies before changing the profile", async () => {
  const fixture = setup();
  for (const [body, headers, expected] of [
    [{ action: "delete-all" }, {}, 400], [[], {}, 400], ["{invalid-json", {}, 400],
    [{ action: "forget" }, { "content-length": String(128 * 1024 + 1) }, 413],
    [{ action: "import", envelope: "a".repeat(128 * 1024), password }, { "content-length": "1" }, 413],
    [{ action: "import", envelope: "ř".repeat(70 * 1024), password }, {}, 413],
  ]) {
    const response = await POST(request(body, headers)); assert.equal(response.status, expected); noSecrets(await response.text());
    assert.equal(existsSync(fixture.file), false); assert.equal(portableStatus().connection.hasKey, false);
  }
  const invalidUtf8 = new Request(`${origin}/api/portable`, { method: "POST", headers: request({}).headers, body: new Uint8Array([0xff, 0xfe]) });
  assert.equal((await POST(invalidUtf8)).status, 400); assert.equal(existsSync(fixture.file), false);
  assert.equal((await POST(request(settings()))).status, 200, "body rejection must release the mutation lock");
});

test("API refuses to commit if a run starts during asynchronous key derivation", async () => {
  const fixture = setup(), imported = await envelope(); savePortableSettings(settings());
  const before = portableStatus(), saved = disk(fixture), held = holdDerivation();
  const importing = POST(request({ action: "import", envelope: imported, password }));
  try {
    await held.entered; active(fixture); held.release();
    const response = await importing; assert.equal(response.status, 409); noSecrets(await response.text());
    assert.deepEqual(portableStatus(), before); assert.equal(disk(fixture), saved); assert.equal(portableEndpoint().apiKey, "not-needed");
  } finally { held.restore(); await importing; }
});

test("API serializes mutations while crypto runs and releases its lock after completion", async () => {
  const fixture = setup(), imported = await envelope(), held = holdDerivation();
  const importing = POST(request({ action: "import", envelope: imported, password }));
  try {
    await held.entered;
    const competing = await POST(request({ action: "forget" })); assert.equal(competing.status, 429); noSecrets(await competing.text());
    assert.equal(existsSync(fixture.file), false); held.release();
    assert.equal((await importing).status, 200); assert.equal(portableEndpoint().apiKey, fixtureKey);
    assert.equal((await POST(request({ action: "forget" }))).status, 200); assert.throws(() => portableEndpoint(), /needs its API key/);
  } finally { held.restore(); await importing; }
});
