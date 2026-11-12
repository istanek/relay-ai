import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import nativeFs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tempWorkspace } from "./helpers.mjs";
import { decryptPortableConnection, encryptPortableConnection } from "../lib/integrations/portableConnection.ts";

// PowerShell handles these as physical archive bytes, even when the test runner is Electron.
const { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } = process.versions.electron ? process.getBuiltinModule("original-fs") : nativeFs;

const windows = { skip: process.platform !== "win32" };
const launcher = readFileSync(new URL("../scripts/portable-local-launcher.ps1", import.meta.url));
const powershell = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const connection = { baseUrl: "https://fixture.example/v1", model: "fixture/model", type: "openai", label: "Isolated launcher fixture" };
const fixtureKey = "launcher-fixture-only-not-a-real-key", password = "launcher-fixture-password";
const hash = value => createHash("sha256").update(value).digest("hex");
const write = (path, contents) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, contents); };
const json = (path, value) => write(path, JSON.stringify(value));
const readJson = path => JSON.parse(readFileSync(path, "utf8"));

async function fixture(t) {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  // Spaces in both paths exercise the actual -File argument boundary.
  const source = join(temp.path, "USB fixture"), base = join(temp.path, "local cache");
  const script = join(source, "runtime", "prepare-local.ps1"), exportId = randomUUID();
  const payload = new Map([
    ["runtime/Fixer.exe", Buffer.from("MZ fixture only; PrepareOnly must never execute this file")],
    ["runtime/resources/app.asar", Buffer.from("archive fixture\0".repeat(1000))],
    ["runtime/prepare-local.ps1", launcher],
    ["Start Fixer.cmd", Buffer.from("@echo off\r\nrem isolated test fixture\r\n")],
    ["README.txt", Buffer.from("Synthetic local-copy test. No real credentials or runtime.")],
  ]);
  for (const [name, bytes] of payload) write(join(source, name), bytes);
  const record = { format: "spark-fixer-portable", version: 1, exportId, buildId: "launcher-fixture-build", architecture: "arm64" };
  const recipe = { format: "spark-fixer-local-copy", version: 1, architecture: record.architecture, buildId: record.buildId,
    files: [...payload].map(([path, bytes]) => ({ path, size: bytes.length, sha256: hash(bytes) })) };
  json(join(source, "portable-manifest.json"), record);
  json(join(source, "runtime", "local-copy-files.json"), recipe);
  const vault = await encryptPortableConnection({ ...connection, apiKey: fixtureKey }, password);
  const profile = { version: 1, connection, vault };
  json(join(source, "profile", "portable.json"), profile);
  write(join(source, "profile", "chats.db"), "PRIVATE_USB_CHAT_FIXTURE");
  write(join(source, "profile", "browser", "history"), "PRIVATE_USB_BROWSER_FIXTURE");
  write(join(source, "profile", "runtime.log"), "PRIVATE_USB_LOG_FIXTURE");
  write(join(source, "workspace", "do-not-copy.txt"), "PRIVATE_USB_WORKSPACE_FIXTURE");
  const target = join(base, exportId);
  return { temp, source, base, target, script, record, recipe, payload, profile, vault,
    saveRecipe() { json(join(source, "runtime", "local-copy-files.json"), recipe); } };
}

function prepare(f, { noModules = false } = {}) {
  let args = ["-File", f.script, "-PrepareOnly", "-DestinationBase", f.base];
  if (noModules) {
    const bootstrap = join(f.temp.path, "without modules.ps1");
    write(bootstrap, ["param([string]$Launcher,[string]$Cache)", "$ErrorActionPreference='Stop'",
      "foreach ($name in @('Microsoft.PowerShell.Management','Microsoft.PowerShell.Utility')) { Import-Module ([IO.Path]::Combine($PSHOME,'Modules',$name,($name + '.psd1'))) }",
      "Remove-Item Function:\\Get-FileHash -ErrorAction SilentlyContinue", "$PSModuleAutoLoadingPreference='None'",
      "if (Get-Command Get-FileHash -ErrorAction SilentlyContinue) { throw 'Fixture must not expose Get-FileHash.' }",
      "& $Launcher -PrepareOnly -DestinationBase $Cache", "exit $LASTEXITCODE", ""].join("\r\n"));
    args = ["-File", bootstrap, "-Launcher", f.script, "-Cache", f.base];
  }
  const result = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", ...args], { encoding: "utf8", windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024,
    env: { SystemRoot: process.env.SystemRoot, windir: process.env.windir, PATH: process.env.PATH,
      TEMP: f.temp.path, TMP: f.temp.path, LOCALAPPDATA: join(f.temp.path, "unused-appdata"),
      APPDATA: join(f.temp.path, "unused-roaming"),
      // Isolate module discovery too: CI machines have large, unrelated module installations.
      PSModulePath: noModules ? join(f.temp.path, "no-modules") : join(dirname(powershell), "Modules") } });
  if (result.error) throw new Error(`${result.error.message}\nLauncher output:\n${result.stdout || ""}${result.stderr || ""}`, { cause: result.error });
  return { ...result, output: result.stdout + result.stderr };
}
function succeeded(result) { assert.equal(result.status, 0, result.output); }
function rejected(result, pattern) { assert.equal(result.status, 1, result.output); assert.match(result.output, pattern); }
function noPartial(f) {
  assert.equal(existsSync(f.target), false, "no incomplete cache is published");
  assert.ok(!existsSync(f.base) || !readdirSync(f.base).some(name => name.endsWith(".partial")), "this call cleans up its partial copy");
}

test("local launcher copies verified runtime and only encrypted settings; reuse preserves a forgotten key and local history", windows, async t => {
  const f = await fixture(t), sourceProfile = readFileSync(join(f.source, "profile", "portable.json"));
  succeeded(prepare(f));
  for (const [name, bytes] of f.payload) assert.equal(hash(readFileSync(join(f.target, name))), hash(bytes), name);
  const copied = readJson(join(f.target, "profile", "portable.json"));
  assert.deepEqual(copied, f.profile);
  assert.deepEqual(await decryptPortableConnection(copied.vault, password), { ...connection, apiKey: fixtureKey });
  assert.deepEqual(readdirSync(join(f.target, "profile")), ["portable.json"], "USB chat, log and browser data are not seeded");
  assert.equal(existsSync(join(f.target, "workspace")), false);
  assert.ok(!readFileSync(join(f.target, "profile", "portable.json"), "utf8").includes(fixtureKey));
  const forgotten = { version: 1, connection: { ...connection, label: "Changed on this computer" } };
  json(join(f.target, "profile", "portable.json"), forgotten);
  write(join(f.target, "profile", "chats.db"), "LOCAL_HISTORY_MUST_SURVIVE");
  write(join(f.target, "workspace", "keep.txt"), "LOCAL_WORKSPACE_MUST_SURVIVE");
  succeeded(prepare(f));
  assert.deepEqual(readJson(join(f.target, "profile", "portable.json")), forgotten, "reuse never restores the USB vault after Forget");
  assert.equal(readFileSync(join(f.target, "profile", "chats.db"), "utf8"), "LOCAL_HISTORY_MUST_SURVIVE");
  assert.equal(readFileSync(join(f.target, "workspace", "keep.txt"), "utf8"), "LOCAL_WORKSPACE_MUST_SURVIVE");
  assert.deepEqual(readFileSync(join(f.source, "profile", "portable.json")), sourceProfile, "the original export is unchanged");
  assert.deepEqual(readdirSync(f.base), [f.record.exportId]);
});

test("source hash mismatch rejects and removes only its partial copy", windows, async t => {
  const f = await fixture(t);
  write(join(f.base, "unrelated.txt"), "KEEP_OTHER_CONTENT");
  const corrupt = Buffer.from(f.payload.get("runtime/resources/app.asar")); corrupt[0] ^= 1;
  write(join(f.source, "runtime", "resources", "app.asar"), corrupt);
  rejected(prepare(f), /integrity check failed/i);
  noPartial(f);
  assert.equal(readFileSync(join(f.base, "unrelated.txt"), "utf8"), "KEEP_OTHER_CONTENT");
  assert.equal(readFileSync(join(f.source, "profile", "chats.db"), "utf8"), "PRIVATE_USB_CHAT_FIXTURE");
});

test("reinstall restores only removed runtime and preserves retained history and a forgotten key", windows, async t => {
  const f = await fixture(t); succeeded(prepare(f));
  const marker = readJson(join(f.target, "local-copy.json"));
  json(join(f.target, "local-copy.json"), { ...marker, runtimeRemoved: true });
  const forgotten = { version: 1, connection, requiresKey: true };
  json(join(f.target, "profile", "portable.json"), forgotten);
  write(join(f.target, "profile", "chats.db"), "RETAIN_LOCAL_CHATS");
  write(join(f.target, "workspace", "work.txt"), "RETAIN_LOCAL_WORK");
  // These are exact paths inside this test's newly created temporary export.
  rmSync(join(f.target, "runtime"), { recursive: true });
  rmSync(join(f.target, "Start Fixer.cmd"));
  rmSync(join(f.target, "README.txt"));
  succeeded(prepare(f));
  assert.deepEqual(readJson(join(f.target, "local-copy.json")), marker);
  for (const [name, bytes] of f.payload) assert.deepEqual(readFileSync(join(f.target, name)), bytes, name);
  assert.deepEqual(readJson(join(f.target, "profile", "portable.json")), forgotten);
  assert.equal(readFileSync(join(f.target, "profile", "chats.db"), "utf8"), "RETAIN_LOCAL_CHATS");
  assert.equal(readFileSync(join(f.target, "workspace", "work.txt"), "utf8"), "RETAIN_LOCAL_WORK");
  assert.ok(!readdirSync(f.base).some(name => name.endsWith(".partial")));
  succeeded(prepare(f));
});

test("an interrupted reinstall can retry but never overwrites changed retained files", windows, async t => {
  const f = await fixture(t); succeeded(prepare(f));
  const markerPath = join(f.target, "local-copy.json");
  json(markerPath, { ...readJson(markerPath), runtimeRemoved: true });
  rmSync(join(f.target, "runtime", "Fixer.exe"));
  succeeded(prepare(f));
  json(markerPath, { ...readJson(markerPath), runtimeRemoved: true });
  const changed = join(f.target, "runtime", "resources", "app.asar");
  write(changed, "CHANGED_RETAINED_FILE");
  rejected(prepare(f), /retained Fixer runtime file changed/i);
  assert.equal(readFileSync(changed, "utf8"), "CHANGED_RETAINED_FILE");
  assert.equal(readJson(markerPath).runtimeRemoved, true, "retry state remains until successful restoration");
  assert.ok(!readdirSync(f.base).some(name => name.endsWith(".partial")));
});

test("launcher works with isolated app-data directories and PowerShell module autoload disabled", windows, async t => {
  const f = await fixture(t);
  succeeded(prepare(f, { noModules: true }));
  for (const [name, bytes] of f.payload) assert.equal(hash(readFileSync(join(f.target, name))), hash(bytes), name);
  succeeded(prepare(f, { noModules: true }));
  const corrupt = Buffer.from(f.payload.get("runtime/Fixer.exe")); corrupt[0] ^= 1;
  write(join(f.target, "runtime", "Fixer.exe"), corrupt);
  rejected(prepare(f, { noModules: true }), /local Fixer runtime changed/i);
});

test("Windows PowerShell 5 prepares and reuses native addon paths longer than MAX_PATH", windows, async t => {
  const f = await fixture(t);
  f.base = join(f.temp.path, "Isolated local application data", "long-user-profile-segment-".repeat(5), "Relay AI", "Fixer");
  f.target = join(f.base, f.record.exportId);
  const nativePath = `runtime/resources/app.asar.unpacked/.next/standalone/node_modules/${"nested-native-package/".repeat(8)}build/Release/fixture.node`;
  const bytes = Buffer.from("native fixture payload; never executed");
  assert.ok(join(f.source, nativePath).length > 320, "source exceeds the old path limit");
  assert.ok(join(f.target, nativePath).length > 500, "cache exceeds the old path limit");
  write(join(f.source, nativePath), bytes);
  f.payload.set(nativePath, bytes);
  f.recipe.files.push({ path: nativePath, size: bytes.length, sha256: hash(bytes) }); f.saveRecipe();
  succeeded(prepare(f));
  assert.deepEqual(readFileSync(join(f.target, nativePath)), bytes);
  succeeded(prepare(f));
  const corrupt = Buffer.from(bytes); corrupt[0] ^= 1;
  write(join(f.target, nativePath), corrupt);
  rejected(prepare(f), /local Fixer runtime changed/i);
});

test("keyless x64 profiles and an explicit forgotten-key requirement survive local seeding", windows, async t => {
  for (const requiresKey of [undefined, true]) {
    await t.test(requiresKey ? "forgotten credential" : "keyless server", async sub => {
      const f = await fixture(sub);
      f.record.architecture = "x64"; f.recipe.architecture = "x64";
      json(join(f.source, "portable-manifest.json"), f.record); f.saveRecipe();
      const profile = { version: 1, connection, ...(requiresKey ? { requiresKey } : {}) };
      json(join(f.source, "profile", "portable.json"), profile);
      succeeded(prepare(f));
      assert.deepEqual(readJson(join(f.target, "profile", "portable.json")), profile);
      assert.equal(readJson(join(f.target, "portable-manifest.json")).architecture, "x64");
    });
  }
});

test("a changed existing local runtime fails without overwriting its profile or history", windows, async t => {
  const f = await fixture(t); succeeded(prepare(f));
  write(join(f.target, "profile", "chats.db"), "KEEP_EXISTING_HISTORY");
  const saved = readFileSync(join(f.target, "profile", "portable.json"));
  const corrupt = Buffer.from(f.payload.get("runtime/Fixer.exe")); corrupt[0] ^= 1;
  write(join(f.target, "runtime", "Fixer.exe"), corrupt);
  rejected(prepare(f), /local Fixer runtime changed/i);
  assert.deepEqual(readFileSync(join(f.target, "profile", "portable.json")), saved);
  assert.equal(readFileSync(join(f.target, "profile", "chats.db"), "utf8"), "KEEP_EXISTING_HISTORY");
  assert.deepEqual(readFileSync(join(f.target, "runtime", "Fixer.exe")), corrupt, "never repairs an existing cache silently");
});

test("unsafe recipe paths and case-insensitive duplicates are rejected before publishing", windows, async t => {
  for (const path of ["runtime/../outside.txt", "C:/outside.txt", "runtime/Fixer.exe:stream", "runtime/con.txt", "profile/portable.json", "runtime/FIXER.exe"]) {
    await t.test(path, async sub => {
      const f = await fixture(sub);
      f.recipe.files.push({ path, size: 0, sha256: hash("") }); f.saveRecipe();
      rejected(prepare(f), /Invalid local-copy file|Unexpected local-copy file/i); noPartial(f);
    });
  }
});

test("source and destination junctions are rejected without changing linked contents", windows, async t => {
  for (const place of ["source", "destination"]) {
    await t.test(place, async sub => {
      const f = await fixture(sub), outside = join(f.temp.path, "linked folder");
      write(join(outside, "keep.txt"), "LINK_TARGET_UNCHANGED");
      if (place === "source") {
        symlinkSync(resolve(outside), join(f.source, "runtime", "linked"), "junction");
        const bytes = readFileSync(join(outside, "keep.txt"));
        f.recipe.files.push({ path: "runtime/linked/keep.txt", size: bytes.length, sha256: hash(bytes) }); f.saveRecipe();
      } else {
        symlinkSync(resolve(outside), f.base, "junction");
      }
      rejected(prepare(f), /links or junctions/i); noPartial(f);
      assert.deepEqual(readdirSync(outside), ["keep.txt"]);
      assert.equal(readFileSync(join(outside, "keep.txt"), "utf8"), "LINK_TARGET_UNCHANGED");
    });
  }
});

test("seeding rejects plaintext or non-scalar properties in the encrypted/public profile", windows, async t => {
  for (const type of ["connection key", "vault key", "nested connection", "non-boolean requirement"]) {
    await t.test(type, async sub => {
      const f = await fixture(sub), profile = structuredClone(f.profile);
      if (type === "connection key") profile.connection.apiKey = fixtureKey;
      if (type === "vault key") profile.vault.apiKey = fixtureKey;
      if (type === "nested connection") profile.connection.label = { apiKey: fixtureKey };
      if (type === "non-boolean requirement") profile.requiresKey = { apiKey: fixtureKey };
      json(join(f.source, "profile", "portable.json"), profile);
      rejected(prepare(f), /connection|profile|plaintext|encrypted/i); noPartial(f);
    });
  }
});
