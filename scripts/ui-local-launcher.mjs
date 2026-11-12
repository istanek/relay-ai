import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Invoke the user's actual .cmd -> Node launcher -> Electron chain. Do not
// replace main.js, BrowserWindow.show, providers, routes, or native visibility.
assert.equal(process.platform, 'win32', 'This regression checks Windows HWND visibility.');
const root = dirname(dirname(fileURLToPath(import.meta.url)));
assert.equal(existsSync(join(root, '.env.local')), false, 'Keep this test independent of user configuration.');
const output = join(root, 'tests/.tmp', `local-launcher-${Date.now()}`);
const profile = join(output, 'profile'), workspace = join(output, 'workspace');
mkdirSync(profile, { recursive: true }); mkdirSync(workspace, { recursive: true });
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|OBSIDIAN_|TYPESAFE_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_)/i.test(key)) delete env[key];
Object.assign(env, { NODE_ENV: 'production', SPARK_CHAT_PROFILE: profile, SPARK_CHAT_DB: join(profile, 'test.db'), SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_AGENT_HOME: join(profile, 'agent'), AGENT_WORKSPACE: workspace,
  AGENT_AUTO_LEARN: 'false', OLLAMA_LAN_DISCOVERY: 'false', LLAMA_MODEL_DIRS: join(output, 'no-models'), LLM_ENDPOINTS: 'unconfigured', LLM_UNCONFIGURED_URL: 'http://127.0.0.1:9/v1', LLM_UNCONFIGURED_TYPE: 'openai', IMAGE_GENERATOR_ENDPOINT: '', SPARK_MCP_SERVERS: '' });
// The suite selects the bundle to validate; isolation must not silently substitute .next-preview.
if (process.env.SPARK_BUILD_DIR) env.SPARK_BUILD_DIR = process.env.SPARK_BUILD_DIR;
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;
const probe = join(output, 'native-window-probe.ps1');
writeFileSync(probe, `param([int]$RootPid, [switch]$CloseOwnedWindows, [switch]$HideOwnedMainWindows)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class SparkLauncherWindows {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder text, int length);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder text, int length);
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect rect);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint message, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h, int command);
}
'@
$all = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,ExecutablePath,CreationDate)
$owned = [System.Collections.Generic.HashSet[int]]::new()
[void]$owned.Add($RootPid)
do {
  $changed = $false
  foreach ($item in $all) { if ($owned.Contains([int]$item.ParentProcessId) -and $owned.Add([int]$item.ProcessId)) { $changed = $true } }
} while ($changed)
$processes = @($all | Where-Object { $owned.Contains([int]$_.ProcessId) } | ForEach-Object { [pscustomobject]@{ pid=[int]$_.ProcessId; parentId=[int]$_.ParentProcessId; name=$_.Name; path=$_.ExecutablePath; created=$_.CreationDate.ToUniversalTime().ToString('o') } })
$windows = [System.Collections.Generic.List[object]]::new()
$callback = [SparkLauncherWindows+EnumProc] {
  param([IntPtr]$handle, [IntPtr]$unused)
  [uint32]$ownerPid = 0
  [void][SparkLauncherWindows]::GetWindowThreadProcessId($handle, [ref]$ownerPid)
  if ($owned.Contains([int]$ownerPid)) {
    $title = [System.Text.StringBuilder]::new(1024)
    $className = [System.Text.StringBuilder]::new(256)
    [void][SparkLauncherWindows]::GetWindowText($handle, $title, $title.Capacity)
    [void][SparkLauncherWindows]::GetClassName($handle, $className, $className.Capacity)
    $rect = [SparkLauncherWindows+Rect]::new()
    [void][SparkLauncherWindows]::GetWindowRect($handle, [ref]$rect)
    $windows.Add([pscustomobject]@{ pid=[int]$ownerPid; handle=$handle.ToInt64().ToString(); visible=[SparkLauncherWindows]::IsWindowVisible($handle); minimized=[SparkLauncherWindows]::IsIconic($handle); className=$className.ToString(); title=$title.ToString(); width=$rect.Right-$rect.Left; height=$rect.Bottom-$rect.Top })
    if ($CloseOwnedWindows -and $className.ToString() -eq 'Chrome_WidgetWin_1') { [void][SparkLauncherWindows]::PostMessage($handle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
    if ($HideOwnedMainWindows -and $className.ToString() -eq 'Chrome_WidgetWin_1' -and $title.ToString() -eq 'Relay AI' -and ($rect.Right-$rect.Left) -ge 720 -and ($rect.Bottom-$rect.Top) -ge 520) { [void][SparkLauncherWindows]::ShowWindowAsync($handle, 0) }
  }
  return $true
}
[void][SparkLauncherWindows]::EnumWindows($callback, [IntPtr]::Zero)
[pscustomobject]@{ processes=$processes; windows=@($windows.ToArray()) } | ConvertTo-Json -Depth 5 -Compress
`);
// Named by its full path rather than by its bare name. `cmd /c Start-Local-Fix.cmd` finds it in the working
// directory only while `NoDefaultCurrentDirectoryInExePath` is unset, and Git Bash sets it - so run from one
// shell and this check drove the real launcher, run from another and it died in a second on "is not recognized
// as an internal or external command". It is the same file through the same cmd.exe either way.
const launcherCmd = process.env.SPARK_UI_LAUNCHER || join(root, 'Start-Local-Fix.cmd');
const proof = { launcher: launcherCmd, profile, sourceVersion: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, routeStubs: false, modelCalls: false, clipboardWritten: false, nativeVisibility: false, hiddenInstanceRecovery: false, passed: false, snapshots: [] };
let stdout = '', stderr = '', second, secondClosed, secondStderr = '';
const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', launcherCmd, '--wait'], { cwd: root, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
child.stdout.on('data', data => { stdout += data; });
child.stderr.on('data', data => { stderr += data; });
const closed = new Promise(resolve => { child.once('close', (code, signal) => resolve({ code, signal })); child.once('error', error => resolve({ error: error.message })); });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function bounded(promise, ms) {
  let timer;
  try { return await Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve({ timeout: true }), ms); })]); }
  finally { clearTimeout(timer); }
}
async function snapshot(mode = '', rootPid = child.pid) {
  const result = await new Promise((resolve, reject) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', probe, '-RootPid', String(rootPid), ...(mode ? [mode] : [])], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '', errors = '';
    ps.stdout.on('data', data => { text += data; }); ps.stderr.on('data', data => { errors += data; });
    ps.once('error', reject); ps.once('exit', code => code === 0 ? resolve(text) : reject(new Error(errors || `Native window probe exited ${code}`)));
  });
  return JSON.parse(result);
}
try {
  assert.ok(child.pid, 'The actual launcher started.');
  proof.launcherPid = child.pid;
  const deadline = Date.now() + Number(process.env.SPARK_LAUNCHER_TIMEOUT_MS || 20000);
  let ready;
  while (Date.now() < deadline) {
    const current = await snapshot(); proof.snapshots.push({ elapsed: Date.now() - (deadline - Number(process.env.SPARK_LAUNCHER_TIMEOUT_MS || 20000)), ...current });
    ready = current.windows.find(window => window.className === 'Chrome_WidgetWin_1' && window.visible && !window.minimized && window.width >= 720 && window.height >= 520);
    if (ready && /\[spark-chat\] serving http:\/\/127\.0\.0\.1:\d+/.test(stdout)) break;
    if (child.exitCode !== null) break;
    await delay(750);
  }
  proof.nativeVisibility = Boolean(ready); proof.window = ready || null;
  proof.serverStarted = /\[spark-chat\] serving http:\/\/127\.0\.0\.1:\d+/.test(stdout);
  assert.equal(proof.serverStarted, true, 'The actual launcher must start the local server.');
  assert.ok(ready, 'The actual launcher must display a native, non-minimized Electron app window.');
  await snapshot('-HideOwnedMainWindows');
  const hidden = await snapshot();
  assert.equal(hidden.windows.find(window => window.handle === ready.handle)?.visible, false, 'The test hides only its own app window.');
  proof.hiddenWindow = hidden.windows.find(window => window.handle === ready.handle);
  second = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', launcherCmd, '--wait'], { cwd: root, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  second.stdout.on('data', data => { stdout += data; }); second.stderr.on('data', data => { stderr += data; secondStderr += data; });
  secondClosed = new Promise(resolve => { second.once('close', (code, signal) => resolve({ code, signal })); second.once('error', error => resolve({ error: error.message })); });
  proof.secondLauncherPid = second.pid;
  const restoreDeadline = Date.now() + 20000;
  let restored;
  while (Date.now() < restoreDeadline) {
    const current = await snapshot();
    restored = current.windows.find(window => window.handle === ready.handle && window.pid === ready.pid && window.visible && !window.minimized);
    if (restored) break;
    await delay(750);
  }
  proof.restoredWindow = restored || null;
  assert.ok(restored, 'Launching the same profile again must show the same hidden native window.');
  // 2026-11-12: the second launcher no longer ends with exit 0 by itself. Since 882ec8a (2026-11-09, "Preview launch
  // verifies the expected build and a visible application window") a launch that only woke an older instance is a
  // refused start: electron/main.js reports "blocked" and exits 1, scripts/start-local-fix.mjs prints that message
  // and exits 1, and Start-Local-Fix.cmd then waits at `if errorlevel 1 pause`, so the message stays readable. The
  // running instance still shows its window (asserted above). So this asks for the message, for no Electron or
  // launcher process left under the second launcher, for the console waiting, and for a clean exit after a key.
  const leftBehind = processes => processes.filter(item => /^(?:electron|node)\.exe$/i.test(item.name));
  const refused = /Another Relay instance is already using this profile\. The requested preview did not start\./;
  const refusedDeadline = Date.now() + 20000;
  let secondTree = [];
  while (Date.now() < refusedDeadline) {
    secondTree = (await snapshot('', second.pid)).processes;
    if (refused.test(secondStderr) && !leftBehind(secondTree).length) break;
    await delay(750);
  }
  proof.secondLauncherMessage = secondStderr.trim(); proof.secondLauncherProcesses = secondTree;
  assert.match(secondStderr, refused, 'The second launcher must say that its own preview did not start.');
  assert.deepEqual(leftBehind(secondTree), [], 'The second launcher must not leave a second Electron instance behind.');
  assert.deepEqual(await bounded(secondClosed, 2000), { timeout: true }, 'The launcher keeps its console open on a refused start until a key is pressed.');
  second.stdin.write('\r\n');
  proof.secondLauncherExit = await bounded(secondClosed, 10000);
  assert.deepEqual(proof.secondLauncherExit, { code: 0, signal: null }, 'The second launcher must exit after the key, without a second persistent Electron instance.');
  proof.hiddenInstanceRecovery = true;
  proof.passed = true;
  console.log(`PASS actual CMD launcher: native Electron window visible; repeated launch recovers the same hidden window, says that its own preview did not start and leaves no second Electron. Evidence: ${output}`);
} catch (error) {
  proof.error = error.message; console.error(`${error.message}\nEvidence: ${output}`); process.exitCode = 1;
} finally {
  // Only close HWNDs belonging to this command's descendants. Never send show,
  // close, or terminate requests to an installed/user Electron process.
  if (second?.pid && second.exitCode === null) {
    await snapshot('-CloseOwnedWindows', second.pid).catch(() => {});
    second.stdin.end();
    proof.secondCleanupExit = await bounded(secondClosed, 15000);
    if (proof.secondCleanupExit.timeout) { proof.passed = false; process.exitCode = 1; second.unref(); second.stdout.destroy(); second.stderr.destroy(); }
  }
  if (child.pid && child.exitCode === null) proof.cleanupWindows = await snapshot('-CloseOwnedWindows').catch(error => ({ error: error.message }));
  child.stdin.end();
  proof.launcherExit = await bounded(closed, 15000);
  if (proof.launcherExit.timeout) { proof.passed = false; process.exitCode = 1; child.unref(); child.stdout.destroy(); child.stderr.destroy(); }
  writeFileSync(join(output, 'stdout.log'), stdout); writeFileSync(join(output, 'stderr.log'), stderr);
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
}
