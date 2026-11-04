import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import nativeFs from "node:fs";
import { dirname, join } from "node:path";
import { tempWorkspace } from "./helpers.mjs";

// The actual Windows integration sees physical bytes, not Electron's virtual ASAR filesystem.
const { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, rmdirSync, rmSync, symlinkSync, writeFileSync } = process.versions.electron ? process.getBuiltinModule("original-fs") : nativeFs;

const windows = { skip: process.platform !== "win32" };
const helper = readFileSync(new URL("../scripts/portable-windows-integration.ps1", import.meta.url));
const powershell = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const write = (path, bytes) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, bytes); };
const json = (path, value) => write(path, JSON.stringify(value));
const readJson = path => JSON.parse(readFileSync(path, "utf8"));
const probeSource = String.raw`param([string]$Mode,[string]$Key,[string]$Link,[string]$Target,[string]$Base,[string]$Ready,[string]$Release)
$ErrorActionPreference='Stop'
if ($Key -cnotmatch '^Software\\RelayAIFixerTests\\[a-f0-9-]{36}$') { throw 'Fixture registry key only.' }
$view=if ([Environment]::Is64BitOperatingSystem) { [Microsoft.Win32.RegistryView]::Registry64 } else { [Microsoft.Win32.RegistryView]::Registry32 }
$registry=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser,$view)
try {
  if ($Mode -eq 'Delete') { $registry.DeleteSubKeyTree($Key,$false); exit 0 }
  if ($Mode -eq 'ForeignRegistry') { $item=$registry.CreateSubKey($Key); try { $item.SetValue('DisplayName','UNRELATED APP') } finally { $item.Dispose() }; exit 0 }
  if ($Mode -in @('ForeignShortcut','EditShortcut')) {
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Link))
    $shell=New-Object -ComObject WScript.Shell
    $shortcut=$shell.CreateShortcut($Link)
    if ($Mode -eq 'ForeignShortcut') { $shortcut.TargetPath=$Target }
    $shortcut.Arguments='--unrelated-user-edit'; $shortcut.Save()
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shortcut)
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell)
    exit 0
  }
  if ($Mode -eq 'HoldMutex') {
    $digest=[Security.Cryptography.SHA256]::Create()
    try { $keyHash=[BitConverter]::ToString($digest.ComputeHash([Text.Encoding]::UTF8.GetBytes([IO.Path]::GetFullPath($Base).TrimEnd('\').ToLowerInvariant()))).Replace('-','').ToLowerInvariant() } finally { $digest.Dispose() }
    $mutex=[Threading.Mutex]::new($false,('Local\RelayAI.Fixer.'+$keyHash)); [void]$mutex.WaitOne()
    try { [IO.File]::WriteAllText($Ready,'ready'); while (![IO.File]::Exists($Release)) { Start-Sleep -Milliseconds 30 } }
    finally { $mutex.ReleaseMutex(); $mutex.Dispose() }
    exit 0
  }
  $values=$null; $item=$registry.OpenSubKey($Key)
  if ($item) { try { $values=@{}; foreach ($name in $item.GetValueNames()) { $values[$name]=$item.GetValue($name) } } finally { $item.Dispose() } }
  $linkValues=$null
  if ([IO.File]::Exists($Link)) {
    $shell=New-Object -ComObject WScript.Shell; $shortcut=$shell.CreateShortcut($Link)
    try { $linkValues=@{target=$shortcut.TargetPath; working=$shortcut.WorkingDirectory; arguments=$shortcut.Arguments; icon=$shortcut.IconLocation} }
    finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shortcut); [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell) }
  }
  @{registry=$values; shortcut=$linkValues; view=$view.ToString()} | ConvertTo-Json -Depth 5 -Compress
} finally { $registry.Dispose() }
`;

function run(f, script, args = []) {
  const result = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...args], {
    // Actual native registration/uninstall, including cold module discovery on
    // ARM. This fixture verifies owned paths/registry state, not launch latency.
    encoding: "utf8", windowsHide: true, timeout: 90000, maxBuffer: 1024 * 1024,
    env: { ...process.env, TEMP: f.temp.path, TMP: f.temp.path, APPDATA: join(f.temp.path, "isolated-roaming"), LOCALAPPDATA: join(f.temp.path, "isolated-local") },
  });
  if (result.error) throw result.error;
  return { ...result, output: result.stdout + result.stderr };
}
function success(result) { assert.equal(result.status, 0, result.output); }
function failure(result, pattern) { assert.equal(result.status, 1, result.output); if (pattern) assert.match(result.output, pattern); }
function probe(f, mode = "Inspect", args = []) { return run(f, f.probe, ["-Mode", mode, "-Key", f.key, "-Link", f.link, ...args]); }
function inspect(f) { const result = probe(f); success(result); return JSON.parse(result.stdout.trim()); }
function register(f, exportCopy = f.copy) { return run(f, join(exportCopy.root, "runtime", "windows-integration.ps1"), ["-Action", "Register", "-InstallRoot", exportCopy.root, "-ProgramsDirectory", f.programs, "-RegistrySubKey", f.key]); }
function uninstall(f, removeData = false) { return run(f, f.uninstaller, ["-Action", "Uninstall", "-Confirmed", "-ProgramsDirectory", f.programs, "-RegistrySubKey", f.key, ...(removeData ? ["-RemoveData"] : [])]); }
function addCopy(f, id = randomUUID()) {
  const root = join(f.base, id);
  const files = new Map([
    ["runtime/Fixer.exe", Buffer.from("MZ fake executable; integration tests never launch it")],
    ["runtime/resources/app.asar", Buffer.from("synthetic archived payload")],
    ["runtime/windows-integration.ps1", helper],
    ["Start Fixer.cmd", Buffer.from("@echo off\r\nrem fixture only\r\n")],
    ["README.txt", Buffer.from("fixture")],
  ]);
  const recipe = { format: "spark-fixer-local-copy", version: 1, architecture: "arm64", buildId: "integration-fixture",
    files: [...files].map(([path, bytes]) => ({ path, size: bytes.length, sha256: hash(bytes) })) };
  const manifest = { format: "spark-fixer-portable", version: 1, exportId: id, architecture: recipe.architecture, buildId: recipe.buildId, appVersion: "1.8.0" };
  const restore = () => {
    for (const [name, bytes] of files) write(join(root, name), bytes);
    json(join(root, "runtime", "local-copy-files.json"), recipe);
    json(join(root, "local-copy.json"), { exportId: id, recipeSha256: hash(readFileSync(join(root, "runtime", "local-copy-files.json"))) });
    json(join(root, "portable-manifest.json"), manifest);
  };
  restore();
  json(join(root, "profile", "portable.json"), { version: 1, connection: { label: "forgotten fixture key", baseUrl: "https://fixture.invalid/v1", model: "mock" }, requiresKey: true });
  write(join(root, "profile", "history.txt"), "RETAIN LOCAL HISTORY");
  write(join(root, "workspace", "notes.txt"), "RETAIN LOCAL WORKSPACE");
  return { id, root, files, recipe, manifest, restore };
}
function fixture(t) {
  const temp = tempWorkspace();
  const f = { temp, base: join(temp.path, "local cache"), programs: join(temp.path, "isolated Programs"), key: `Software\\RelayAIFixerTests\\${randomUUID()}`, probe: join(temp.path, "probe.ps1") };
  f.link = join(f.programs, "Relay AI", "Fixer.lnk");
  f.management = join(f.base, "_registration"); f.uninstaller = join(f.management, "uninstall.ps1"); f.statePath = join(f.management, "registration.json");
  write(f.probe, probeSource); f.copy = addCopy(f);
  // Every OS mutation is confined to a unique HKCU test key and a test Programs
  // directory. Never resolve or alter the user's real Start Menu or app entry.
  t.after(() => { success(probe(f, "Delete")); temp.cleanup(); });
  return f;
}

test("Windows registration creates and reads back a local Start shortcut and per-user Installed Apps entry", windows, t => {
  const f = fixture(t); success(register(f));
  const actual = inspect(f), state = readJson(f.statePath);
  assert.equal(actual.shortcut.target.toLowerCase(), join(f.copy.root, "runtime", "Fixer.exe").toLowerCase());
  assert.equal(actual.shortcut.working.toLowerCase(), f.copy.root.toLowerCase());
  assert.equal(actual.shortcut.arguments, "");
  assert.equal(actual.shortcut.icon.replace(", ", ",").toLowerCase(), `${join(f.copy.root, "runtime", "Fixer.exe")},0`.toLowerCase());
  assert.equal(actual.registry.DisplayName, "Fixer"); assert.equal(actual.registry.DisplayVersion, "1.8.0");
  assert.equal(actual.registry.InstallLocation, f.copy.root);
  assert.match(actual.registry.UninstallString, /-WindowStyle Hidden .* -Action Uninstall$/);
  assert.ok(actual.registry.UninstallString.includes(f.uninstaller));
  assert.equal(actual.registry.NoModify, 1); assert.equal(actual.registry.NoRepair, 1);
  assert.equal(actual.view, process.arch === "ia32" && !process.env.PROCESSOR_ARCHITEW6432 ? "Registry32" : "Registry64");
  assert.equal(state.currentExportId, f.copy.id); assert.equal(state.programsDirectory, f.programs); assert.equal(state.registrySubKey, f.key);
  assert.equal(state.shortcutHash, hash(readFileSync(f.link))); assert.equal(state.uninstallerSha256, hash(readFileSync(f.uninstaller)));
  success(register(f)); assert.equal(readJson(f.statePath).exports.length, 1);
});

test("a newer export updates one shortcut and retains all owned copies for uninstall", windows, t => {
  const f = fixture(t); success(register(f)); const next = addCopy(f); success(register(f, next));
  const state = readJson(f.statePath); assert.equal(state.currentExportId, next.id);
  assert.deepEqual(state.exports.map(entry => entry.exportId).sort(), [f.copy.id, next.id].sort());
  assert.equal(inspect(f).registry.InstallLocation, next.root);
  assert.deepEqual(readdirSync(dirname(f.link)), ["Fixer.lnk"]);
  success(uninstall(f));
  for (const copy of [f.copy, next]) { assert.equal(existsSync(join(copy.root, "runtime")), false); assert.equal(readJson(join(copy.root, "local-copy.json")).runtimeRemoved, true); }
});

for (const mode of ["ForeignRegistry", "ForeignShortcut", "EditShortcut"]) test(`Windows integration preserves ${mode}`, windows, t => {
  const f = fixture(t); if (mode === "EditShortcut") success(register(f));
  success(probe(f, mode, ["-Target", powershell])); const before = inspect(f);
  failure(register(f), /unrelated or edited/);
  assert.deepEqual(inspect(f), before);
  if (mode === "EditShortcut") { failure(uninstall(f), /unrelated or edited/); assert.ok(existsSync(join(f.copy.root, "runtime", "Fixer.exe"))); }
});

for (const mutation of ["missing marker", "unsafe ID", "unsafe recipe", "changed runtime", "runtime junction", "Programs junction"]) test(`registration rejects ${mutation} without creating a Windows entry`, windows, t => {
  const f = fixture(t); let copy = f.copy;
  if (mutation === "missing marker") rmSync(join(copy.root, "local-copy.json"));
  if (mutation === "unsafe ID") copy = addCopy(f, "not-an-export-id");
  if (mutation === "unsafe recipe") { copy.recipe.files[0].path = "runtime/../escape.txt"; json(join(copy.root, "runtime", "local-copy-files.json"), copy.recipe); }
  if (mutation === "changed runtime") write(join(copy.root, "runtime", "Fixer.exe"), "modified");
  if (mutation === "runtime junction") {
    const external = join(f.temp.path, "neighbor"); mkdirSync(external); write(join(external, "app.asar"), "outside");
    rmSync(join(copy.root, "runtime", "resources"), { recursive: true }); symlinkSync(external, join(copy.root, "runtime", "resources"), "junction");
  }
  if (mutation === "Programs junction") { const external = join(f.temp.path, "neighbor"); mkdirSync(external); symlinkSync(external, f.programs, "junction"); }
  failure(register(f, copy)); assert.equal(inspect(f).registry, null); assert.equal(existsSync(f.link), false);
});

test("uninstall keeps profile/history/workspace by default and re-registration preserves the forgotten-key state", windows, t => {
  const f = fixture(t); success(register(f)); const profile = readFileSync(join(f.copy.root, "profile", "portable.json"));
  success(uninstall(f));
  assert.equal(inspect(f).registry, null); assert.equal(existsSync(f.link), false);
  assert.equal(existsSync(join(f.copy.root, "runtime")), false); assert.equal(existsSync(join(f.copy.root, "README.txt")), false);
  assert.deepEqual(readFileSync(join(f.copy.root, "profile", "portable.json")), profile);
  assert.equal(readFileSync(join(f.copy.root, "profile", "history.txt"), "utf8"), "RETAIN LOCAL HISTORY");
  assert.equal(readFileSync(join(f.copy.root, "workspace", "notes.txt"), "utf8"), "RETAIN LOCAL WORKSPACE");
  assert.equal(readJson(f.statePath).registered, false); assert.equal(readJson(join(f.copy.root, "local-copy.json")).runtimeRemoved, true);
  f.copy.restore(); success(register(f)); assert.equal(readJson(f.statePath).registered, true);
  assert.deepEqual(readFileSync(join(f.copy.root, "profile", "portable.json")), profile);
});

test("explicit data removal deletes only registered local exports and leaves USB and neighboring files", windows, t => {
  const f = fixture(t); success(register(f));
  const sibling = join(f.base, "unrelated", "keep.txt"), usb = join(f.temp.path, "USB export", "profile", "keep.txt");
  write(sibling, "NEIGHBOR"); write(usb, "USB"); success(uninstall(f, true));
  assert.equal(existsSync(f.copy.root), false); assert.equal(inspect(f).registry, null);
  assert.equal(readFileSync(sibling, "utf8"), "NEIGHBOR"); assert.equal(readFileSync(usb, "utf8"), "USB");
});

test("a locked runtime file retains registration and uninstaller for a successful retry", windows, t => {
  const f = fixture(t); success(register(f)); const handle = openSync(join(f.copy.root, "runtime", "resources", "app.asar"), "r");
  try { failure(uninstall(f), /used by another process|being used|sharing|access/i); assert.ok(inspect(f).registry); assert.ok(existsSync(f.uninstaller)); }
  finally { closeSync(handle); }
  success(uninstall(f)); assert.equal(inspect(f).registry, null);
});

test("every replace and move survives a file held open for a moment, and a file held for longer still fails", windows, t => {
  // Defender or the indexer opening the file just written made [IO.File]::Replace fail once and abort registration
  // (full test runs, 19 Oct 2026). The real helper runs here against a real held file, so the exception PowerShell
  // actually throws is the one caught: the holder lets go only after the first attempt has failed.
  const source = helper.toString("utf8");
  for (const line of source.split(/\r?\n/).filter(line => /\[IO\.File\]::(Replace|Move)\(/.test(line))) {
    assert.match(line, /Retry-Busy \{ \[IO\.File\]::(Replace|Move)\(/, line.trim());
  }
  const retry = source.match(/^function Retry-Busy[\s\S]*?^}/m);
  assert.ok(retry, "the helper defines Retry-Busy");
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const script = join(temp.path, "retry.ps1");
  write(script, String.raw`param([string]$Dir,[string]$Mode)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
${retry[0]}
$target=Join-Path $Dir 'registration.json'; $pending=Join-Path $Dir 'pending.tmp'
[IO.File]::WriteAllText($target,'old'); [IO.File]::WriteAllText($pending,'new')
$holder=[IO.File]::Open($target,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
$script:attempts=0
try {
  Retry-Busy {
    $script:attempts++
    if ($Mode -eq 'Moment' -and $script:attempts -eq 2) { $holder.Dispose() }
    [IO.File]::Replace($pending,$target,[NullString]::Value)
  }
  'replaced after ' + $script:attempts + ' attempts: ' + [IO.File]::ReadAllText($target)
} catch { 'failed after ' + $script:attempts + ' attempts: ' + $_.Exception.GetType().Name } finally { $holder.Dispose() }
$script:attempts=0
try { Retry-Busy { $script:attempts++; throw [InvalidOperationException]::new('not busy') } } catch { 'other errors are not retried: ' + $script:attempts }
`);
  const runRetry = mode => {
    const result = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Dir", temp.path, "-Mode", mode],
      { encoding: "utf8", windowsHide: true, timeout: 30000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return result.stdout.trim().split(/\r?\n/);
  };
  assert.deepEqual(runRetry("Moment"), ["replaced after 2 attempts: new", "other errors are not retried: 1"]);
  const [held, other] = runRetry("Held");
  assert.match(held, /^failed after 6 attempts: MethodInvocationException$/);
  assert.equal(other, "other errors are not retried: 1");
});

test("uninstall refuses junctions and never traverses outside the registered copy", windows, t => {
  const f = fixture(t); success(register(f)); const neighbor = join(f.temp.path, "unrelated"); mkdirSync(neighbor); write(join(neighbor, "keep.txt"), "KEEP");
  const link = join(f.copy.root, "workspace", "external"); symlinkSync(neighbor, link, "junction");
  failure(uninstall(f, true), /link or junction/); assert.equal(readFileSync(join(neighbor, "keep.txt"), "utf8"), "KEEP"); assert.ok(inspect(f).registry);
  assert.equal(lstatSync(link).isSymbolicLink(), true); rmdirSync(link); success(uninstall(f, true));
});

test("a completed data-removal progress record safely retries an empty-root deletion", windows, t => {
  const f = fixture(t); success(register(f)); const state = readJson(f.statePath);
  // Simulate an interruption after all contents/identity markers were deleted,
  // but before the final non-recursive root removal and unregister operations.
  for (const name of readdirSync(f.copy.root)) rmSync(join(f.copy.root, name), { recursive: true, force: true });
  state.exports[0].dataRemovalPending = true; json(f.statePath, state);
  success(uninstall(f, true)); assert.equal(existsSync(f.copy.root), false); assert.equal(inspect(f).registry, null);
});

test("a pending removal does not delete unexpected files that appeared after its identity markers were removed", windows, t => {
  const f = fixture(t); success(register(f)); const state = readJson(f.statePath);
  for (const name of readdirSync(f.copy.root)) rmSync(join(f.copy.root, name), { recursive: true, force: true });
  write(join(f.copy.root, "unexpected.txt"), "PRESERVE"); state.exports[0].dataRemovalPending = true; json(f.statePath, state);
  failure(uninstall(f, true), /Unexpected files appeared/); assert.equal(readFileSync(join(f.copy.root, "unexpected.txt"), "utf8"), "PRESERVE"); assert.ok(inspect(f).registry);
});

test("the shared operation mutex prevents registration racing the launcher or uninstall", windows, async t => {
  const f = fixture(t), ready = join(f.temp.path, "ready"), release = join(f.temp.path, "release");
  const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", f.probe, "-Mode", "HoldMutex", "-Key", f.key, "-Base", f.base, "-Ready", ready, "-Release", release], { windowsHide: true, stdio: "pipe" });
  let output = ""; child.stdout.on("data", chunk => { output += chunk; }); child.stderr.on("data", chunk => { output += chunk; });
  const completion = new Promise(resolve => child.on("exit", code => resolve(code)));
  try {
    const deadline = Date.now() + 15000;
    while (!existsSync(ready)) { if (child.exitCode !== null || Date.now() > deadline) throw new Error(`Mutex fixture did not start: ${output}`); await new Promise(resolve => setTimeout(resolve, 50)); }
    failure(register(f), /being installed or removed/); assert.equal(inspect(f).registry, null);
  } finally { write(release, "release"); assert.equal(await completion, 0, output); }
  success(register(f)); const next = addCopy(f); success(register(f, next)); assert.equal(readJson(f.statePath).exports.length, 2);
});
