import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
const source = resolve(process.argv[2]), build = process.argv[3];
assert.equal(process.platform, 'win32', 'This launcher proof checks the actual Windows desktop window.');
const output = resolve('tests/.tmp', `preview-launcher-${Date.now()}`);
mkdirSync(output, { recursive: true });
const proof = { source, build, buildId: readFileSync(join(source, build, 'BUILD_ID'), 'utf8').trim(), actualDesktopWindow: true,
  isolatedProfile: true, actualModel: false, passed: false };
for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) assert.equal(existsSync(join(source, name)), false);
// 2026-11-13: the profile is a folder of this run, beside its proof, as in every other check. It was made in the system's
// temporary folder and never removed: one relay-launch-proof-* folder was left there by every run.
const profile = join(output, 'profile'), logs = join(profile, 'logs');
mkdirSync(logs, { recursive: true });
writeFileSync(join(profile, 'config.env'), 'LLM_ENDPOINTS=fixture\nLLM_FIXTURE_URL=http://127.0.0.1:9/v1\nOLLAMA_LAN_DISCOVERY=false\nTYPESAFE_ENABLED=false\nAGENT_AUTO_LEARN=false\n');
const env = { ...process.env };
for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:LLM_|LLAMA_|SPARK_|SEARCH_|AGENT_|TYPESAFE_|IMAGE_GENERATOR_|OLLAMA_|MCP_|GOOGLE_|NEXT_|__NEXT_)/i.test(key)) delete env[key];
delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
Object.assign(env, { SPARK_BUILD_DIR: build, SPARK_CHAT_PROFILE: profile, SPARK_CHAT_CONFIG_FILE: join(profile, 'config.env'), SPARK_LOG_DIR: logs, SPARK_AGENT_HOME: join(profile, 'agent'), AGENT_WORKSPACE: join(profile, 'workspace'), LLAMA_MODEL_DIRS: join(profile, 'no-models'), SPARK_DEFAULT_TEAM: 'presets' });
let pid;
try {
  const started = Date.now();
  const launcher = spawn(process.execPath, [join(source, 'scripts/start-local-fix.mjs')], { cwd: source, env, stdio: 'ignore', windowsHide: true });
  const code = await new Promise((resolve, reject) => { launcher.once('error', reject); launcher.once('exit', resolve); });
  assert.equal(code, 0); assert.ok(Date.now() - started < 100000, 'Launcher must confirm startup, then exit independently of the app.');
  const path = join(logs, 'spark-chat.log'), deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const entries = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : [];
    pid = entries.find(entry => entry.event === 'app.started')?.pid;
    if (pid) break;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  assert.ok(Number.isSafeInteger(pid) && pid > 0, 'Detached app must finish starting.');
  const windowDeadline = Date.now() + 60000;
  while (Date.now() < windowDeadline) {
    process.kill(pid, 0);
    // Query only the isolated app PID. A live process or the temporary splash
    // is not sufficient proof that the real desktop application became visible.
    const script = `Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class RelayWindowProof {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out Rect rect);
}
'@
$relayProcess = Get-Process -Id ${pid} -ErrorAction Stop
$relayHandle = $relayProcess.MainWindowHandle
$relayRect = New-Object RelayWindowProof+Rect
[void][RelayWindowProof]::GetWindowRect($relayHandle, [ref]$relayRect)
@{ pid = $relayProcess.Id; handle = $relayHandle.ToInt64().ToString(); title = $relayProcess.MainWindowTitle;
visible = [RelayWindowProof]::IsWindowVisible($relayHandle); minimized = [RelayWindowProof]::IsIconic($relayHandle);
width = $relayRect.Right - $relayRect.Left; height = $relayRect.Bottom - $relayRect.Top } | ConvertTo-Json -Compress`;
    proof.window = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, encoding: 'utf8', timeout: 15000 }));
    if (proof.window.visible && !proof.window.minimized && /Relay/i.test(proof.window.title) && proof.window.width >= 800 && proof.window.height >= 600) break;
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  assert.ok(proof.window?.visible && !proof.window.minimized && /Relay/i.test(proof.window.title)
    && proof.window.width >= 800 && proof.window.height >= 600, 'The real Relay desktop window must be visible, not just a process, splash or error dialog.');
  proof.pid = pid; proof.passed = true;
  console.log(`PASS: preview launcher exited; isolated Relay AI displayed its desktop window. Proof: ${join(output, 'proof.json')}`);
} catch (error) {
  proof.error = error.stack || String(error); throw error;
} finally {
  writeFileSync(join(output, 'proof.json'), JSON.stringify(proof, null, 2));
  if (Number.isSafeInteger(pid) && pid > 0) execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
}
