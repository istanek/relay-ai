import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// Inspect only the native confirmation belonging to this spawned PowerShell
// process. Synthetic runtime, isolated Start folder and HKCU test key only.
// No screen capture, live API, real profile or normal Installed Apps entry.
assert.equal(process.platform, "win32", "Run this native confirmation check on Windows.");
const output = resolve("tests/.tmp/ui-portable-uninstall");
mkdirSync(output, { recursive: true });
const fixture = mkdtempSync(join(output, "fixture-")), base = join(fixture, "Local Fixer"), id = randomUUID();
const root = join(base, id), programs = join(fixture, "Start Menu Programs");
const registryName = `Software\\RelayAIFixerTests\\${randomUUID()}`;
const powershell = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const write = (file, bytes) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, bytes); };
const json = (file, value) => write(file, JSON.stringify(value, null, 2) + "\n");
const script = join(root, "runtime", "windows-integration.ps1");
const payload = new Map([
  ["runtime/Fixer.exe", Buffer.from("MZ native confirmation fixture only; never launch this file")],
  ["runtime/resources/app.asar", Buffer.from("Synthetic application payload")],
  ["runtime/windows-integration.ps1", readFileSync(new URL("./portable-windows-integration.ps1", import.meta.url))],
  ["Start Fixer.cmd", Buffer.from("@echo off\r\nrem Synthetic test; never run\r\n")],
  ["README.txt", Buffer.from("Native uninstaller UI test fixture")],
]);
for (const [name, bytes] of payload) write(join(root, name), bytes);
const recipe = { format: "spark-fixer-local-copy", version: 1, architecture: process.arch === "arm64" ? "arm64" : "x64", buildId: "native-dialog-fixture",
  files: [...payload].map(([path, bytes]) => ({ path, size: bytes.length, sha256: hash(bytes) })) };
const recipePath = join(root, "runtime", "local-copy-files.json");
json(recipePath, recipe);
json(join(root, "portable-manifest.json"), { format: "spark-fixer-portable", version: 1, exportId: id,
  architecture: recipe.architecture, buildId: recipe.buildId, appVersion: "1.8.0" });
json(join(root, "local-copy.json"), { exportId: id, recipeSha256: hash(readFileSync(recipePath)) });
json(join(root, "profile", "portable.json"), { version: 1, connection: { baseUrl: "http://127.0.0.1:1/v1", model: "fixture", type: "openai" }, requiresKey: true });
write(join(root, "profile", "chat-fixture.txt"), "Keep my synthetic chat history");
write(join(root, "workspace", "work-fixture.txt"), "Keep my synthetic workspace");
const env = { SystemRoot: process.env.SystemRoot, windir: process.env.windir, PATH: process.env.PATH,
  TEMP: fixture, TMP: fixture, LOCALAPPDATA: join(fixture, "unused-appdata"), APPDATA: join(fixture, "unused-roaming") };
const psArgs = args => ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", ...args];
function run(args) {
  const result = spawnSync(powershell, psArgs(args), { encoding: "utf8", windowsHide: true, env, timeout: 45000, maxBuffer: 1024 * 1024 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return result.stdout.trim();
}
const registryScript = join(fixture, "registry-test-only.ps1");
write(registryScript, String.raw`param([string]$Key,[switch]$Clean)
$ErrorActionPreference='Stop'
if ($Key -cnotmatch '^Software\\RelayAIFixerTests\\[a-f0-9-]{36}$') { throw 'Not an isolated registry key.' }
$view=if ([Environment]::Is64BitOperatingSystem) { [Microsoft.Win32.RegistryView]::Registry64 } else { [Microsoft.Win32.RegistryView]::Registry32 }
$root=[Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser,$view)
try {
  if ($Clean) { $root.DeleteSubKeyTree($Key,$false); exit 0 }
  $item=$root.OpenSubKey($Key,$false)
  if (!$item) { Write-Output 'null'; exit 0 }
  try { $result=@{}; foreach ($name in $item.GetValueNames()) { $result[$name]=$item.GetValue($name) }; $result | ConvertTo-Json -Compress }
  finally { $item.Dispose() }
} finally { $root.Dispose() }
`);
const registryValues = () => JSON.parse(run(["-File", registryScript, "-Key", registryName]));
function tree(folder) {
  const files = {};
  const visit = path => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const file = join(path, entry.name);
      assert.equal(entry.isSymbolicLink(), false, "This fixture must not contain links.");
      if (entry.isDirectory()) visit(file); else files[file.slice(folder.length + 1)] = hash(readFileSync(file));
    }
  };
  visit(folder); return files;
}
const automationScript = join(fixture, "inspect-owned-dialog.ps1");
write(automationScript, String.raw`param([int]$TargetProcessId,[ValidateSet('Cancel','Uninstall')][string]$Action)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName Accessibility
Add-Type -ReferencedAssemblies Accessibility -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class OwnedWindows {
  private delegate bool Callback(IntPtr window, IntPtr param);
  [DllImport("user32.dll")] private static extern bool EnumWindows(Callback callback, IntPtr param);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr window, Callback callback, IntPtr param);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int maximum);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder text, int maximum);
  [DllImport("oleacc.dll")] private static extern int AccessibleObjectFromWindow(IntPtr window, uint objectId, ref Guid interfaceId, [MarshalAs(UnmanagedType.Interface)] out object result);
  private static Accessibility.IAccessible Accessible(IntPtr window) { var id=new Guid("618736e0-3c3d-11cf-810c-00aa00389b71"); object result; Marshal.ThrowExceptionForHR(AccessibleObjectFromWindow(window,0xFFFFFFFC,ref id,out result)); return (Accessibility.IAccessible) result; }
  public static IntPtr Button(IntPtr window, int processId, string name) {
    IntPtr match=IntPtr.Zero;
    EnumChildWindows(window, (child, ignored) => { uint owner; GetWindowThreadProcessId(child,out owner); if (owner != processId) throw new Exception("Unexpected child process"); var text=new StringBuilder(2048); var type=new StringBuilder(256); GetWindowText(child,text,text.Capacity); GetClassName(child,type,type.Capacity); if (text.ToString()==name && type.ToString().IndexOf("BUTTON",StringComparison.OrdinalIgnoreCase)>=0) match=child; return true; },IntPtr.Zero);
    if (match==IntPtr.Zero) throw new Exception("Missing owned native button: " + name);
    return match;
  }
  public static long CheckState(IntPtr window) { var item=Accessible(window); try { return (Convert.ToInt64(item.get_accState(0)) & 0x10) != 0 ? 1 : 0; } finally { Marshal.FinalReleaseComObject(item); } }
  public static void Click(IntPtr window) { var item=Accessible(window); try { item.accDoDefaultAction(0); } finally { Marshal.FinalReleaseComObject(item); } }
  public static string[] ChildNames(IntPtr window, int processId) {
    var names=new List<string>();
    EnumChildWindows(window, (child, ignored) => { uint owner; GetWindowThreadProcessId(child,out owner); if (owner != processId) throw new Exception("Unexpected child process"); var text=new StringBuilder(2048); GetWindowText(child,text,text.Capacity); names.Add(text.ToString()); return true; },IntPtr.Zero);
    return names.ToArray();
  }
  public static IntPtr[] ForProcess(int processId) {
    var handles = new List<IntPtr>();
    EnumWindows((window, ignored) => { uint owner; GetWindowThreadProcessId(window, out owner); if (owner == processId) handles.Add(window); return true; }, IntPtr.Zero);
    return handles.ToArray();
  }
}
'@
$deadline=[DateTime]::UtcNow.AddSeconds(30)
$element=$null
$ownedNames=@()
while (!$element) {
  foreach ($handle in [OwnedWindows]::ForProcess($TargetProcessId)) {
    $candidate=[Windows.Automation.AutomationElement]::FromHandle($handle)
    if ($candidate.Current.ProcessId -ne $TargetProcessId) { throw 'Unexpected cross-process UI element.' }
    $ownedNames += $candidate.Current.Name
    if ($candidate.Current.Name -eq 'Uninstall Fixer') { $element=$candidate; break }
    if ($candidate.Current.Name -eq 'Fixer was not fully uninstalled') {
      $errors=$candidate.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
      $errorText=@($errors | ForEach-Object { $_.Current.Name }) -join ' | '
      throw ('The owned uninstaller reported: ' + $errorText)
    }
  }
  if (!$element) {
    if ([DateTime]::UtcNow -ge $deadline) { throw ('The owned native confirmation did not appear. Owned window names: ' + (@($ownedNames | Select-Object -Unique) -join ' | ')) }
    Start-Sleep -Milliseconds 100
  }
}
$checkbox=$null; $cancel=$null; $uninstall=$null; $label=$false
while (!$label -or !$checkbox -or !$cancel -or !$uninstall) {
  $controls=$element.FindAll([Windows.Automation.TreeScope]::Descendants,[Windows.Automation.Condition]::TrueCondition)
  foreach ($control in $controls) {
    if ($control.Current.ProcessId -ne $TargetProcessId) { throw 'Unexpected cross-process UI element.' }
    $text=$control.Current.Name -replace '\s+',' '
    if ($text -like '*The USB export and Relay AI are unchanged.*') { $label=$true }
    if ($text -eq 'Also delete local chats, settings and workspace') { $checkbox=$control }
    if ($text -eq 'Cancel') { $cancel=$control }
    if ($text -eq 'Uninstall') { $uninstall=$control }
  }
  if (!$label -or !$checkbox -or !$cancel -or !$uninstall) {
    if ([DateTime]::UtcNow -ge $deadline) { throw ('The native confirmation is missing its expected text or controls: ' + (@($controls | ForEach-Object { $_.Current.Name }) -join ' | ') + '; Flags=' + $label + ',' + [bool]$checkbox + ',' + [bool]$cancel + ',' + [bool]$uninstall + '; Visible=' + [OwnedWindows]::IsWindowVisible($handle) + '; Native controls=' + ([OwnedWindows]::ChildNames($handle,$TargetProcessId) -join ' | ')) }
    Start-Sleep -Milliseconds 100
  }
}
if (![OwnedWindows]::IsWindowVisible($handle)) { throw 'The native confirmation must be visible.' }
# ARM64 Windows Forms exposes these controls via the legacy accessibility
# provider without Toggle/Invoke patterns. Inspect UIAutomation names above,
# then use legacy accessibility on exact native button handles of this process.
$checkHandle=[OwnedWindows]::Button($handle,$TargetProcessId,'Also delete local chats, settings and workspace')
if ([OwnedWindows]::CheckState($checkHandle) -ne 0) { throw 'Deleting data must be unchecked by default.' }
if ($Action -eq 'Cancel') {
  [OwnedWindows]::Click($checkHandle)
  if ([OwnedWindows]::CheckState($checkHandle) -ne 1) { throw 'The delete-data option did not toggle.' }
  [OwnedWindows]::Click([OwnedWindows]::Button($handle,$TargetProcessId,'Cancel'))
} else { [OwnedWindows]::Click([OwnedWindows]::Button($handle,$TargetProcessId,'Uninstall')) }
@{ title='Uninstall Fixer'; defaultDeleteData=$false; scope='spawned-process-only'; action=$Action; controlsVerified=$true; legacyAccessibleActions=$true; checkedBeforeCancel=($Action -eq 'Cancel') } | ConvertTo-Json -Compress
`);

async function useDialog(action) {
  // Match the registered command: PowerShell hides its console, while the
  // Windows Forms confirmation remains interactive. CREATE_NO_WINDOW with
  // STARTF_USESHOWWINDOW/SW_HIDE can hide the first Form in a spawned process.
  const child = spawn(powershell, psArgs(["-WindowStyle", "Hidden", "-File", join(base, "_registration", "uninstall.ps1"), "-Action", "Uninstall"]), { windowsHide: false, env, stdio: ["ignore", "pipe", "pipe"] });
  let output = ""; child.stdout.on("data", chunk => { output += chunk; }); child.stderr.on("data", chunk => { output += chunk; });
  const closed = new Promise((resolve, reject) => {
    child.once("error", reject); child.once("close", code => resolve(code));
  });
  const timeout = setTimeout(() => child.kill(), 60000);
  try {
    const controls = JSON.parse(run(["-File", automationScript, "-TargetProcessId", String(child.pid), "-Action", action]));
    assert.equal(await closed, 0, output);
    return controls;
  } finally { clearTimeout(timeout); if (child.exitCode === null) child.kill(); }
}

try {
  run(["-File", script, "-Action", "Register", "-InstallRoot", root, "-ProgramsDirectory", programs, "-RegistrySubKey", registryName]);
  const registryBefore = registryValues(), filesBefore = tree(base), shortcutBefore = tree(programs);
  assert.equal(registryBefore.DisplayName, "Fixer");
  const cancel = await useDialog("Cancel");
  assert.deepEqual(registryValues(), registryBefore, "Cancel must retain the app registration.");
  assert.deepEqual(tree(base), filesBefore, "Cancel must not change any app data or runtime file.");
  assert.deepEqual(tree(programs), shortcutBefore, "Cancel must retain the shortcut.");
  const uninstall = await useDialog("Uninstall");
  assert.equal(existsSync(join(root, "runtime")), false);
  assert.equal(readFileSync(join(root, "profile", "chat-fixture.txt"), "utf8"), "Keep my synthetic chat history");
  assert.equal(readFileSync(join(root, "workspace", "work-fixture.txt"), "utf8"), "Keep my synthetic workspace");
  assert.equal(JSON.parse(readFileSync(join(root, "profile", "portable.json"), "utf8")).requiresKey, true);
  assert.equal(JSON.parse(readFileSync(join(root, "local-copy.json"), "utf8")).runtimeRemoved, true);
  assert.equal(existsSync(join(programs, "Relay AI", "Fixer.lnk")), false);
  assert.equal(registryValues(), null);
  json(join(output, "proof.json"), { isolated: true, syntheticRuntime: true, desktopCapture: false, processScopedUIAutomation: true,
    fixture, cancel: { ...cancel, filesUnchanged: true, registryUnchanged: true, shortcutUnchanged: true },
    uninstall: { ...uninstall, runtimeRemoved: true, dataPreserved: true, registrationRemoved: true, retainedDataReinstallMarker: true } });
  console.log(`PASS native Fixer uninstall confirmation and cancellation: ${output}`);
} finally {
  run(["-File", registryScript, "-Key", registryName, "-Clean"]);
}
