// Native CI diagnostic: no dependencies, credentials, stored runs or model calls.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { processBirth } from '../lib/platform/processOwner.ts';

const report = { platform: process.platform, arch: process.arch, node: process.version, probes: [] };
const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', windowsHide: true });
try {
  await once(child, 'spawn');
  for (const [name, pid] of [['self', process.pid], ['child', child.pid]]) {
    const started = performance.now(), value = await processBirth(pid);
    report.probes.push({ name, method: 'harness', elapsedMs: Math.round(performance.now() - started), present: Boolean(value) });
    if (process.platform !== 'win32') continue;
    for (const expression of [`(Get-Process -Id ${pid} -ErrorAction Stop)`, `[System.Diagnostics.Process]::GetProcessById(${pid})`]) {
      const begin = performance.now();
      const result = await new Promise(resolve => execFile('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
        `[Console]::Write(${expression}.StartTime.ToUniversalTime().Ticks)`],
      { encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 4096 }, (error, stdout) => resolve({
        success: !error, timedOut: Boolean(error?.killed), code: error?.code ?? null, valid: /^\d{15,20}$/.test(stdout.trim()),
        matchesHarness: Boolean(value) && value === `win32:${stdout.trim()}`,
      })));
      report.probes.push({ name, method: expression.startsWith('(') ? 'Get-Process' : 'Process.GetProcessById', elapsedMs: Math.round(performance.now() - begin), ...result });
    }
  }
} finally {
  if (child.exitCode === null && child.signalCode === null) { const ended = once(child, 'exit'); child.kill(); await ended; }
  console.log(JSON.stringify(report, null, 2));
}
