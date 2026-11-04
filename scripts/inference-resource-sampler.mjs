import { execFile } from 'node:child_process';
import { totalmem, freemem } from 'node:os';
import { join } from 'node:path';

/** Whole-device observations, not memory attributed to a model/agent. Other
 * applications, reserved KV pools and display allocations remain included. */
export async function sampleInferenceResources() {
  const started = performance.now();
  const executable = process.platform === 'win32' && process.env.SystemRoot ? join(process.env.SystemRoot, 'System32', 'nvidia-smi.exe') : 'nvidia-smi';
  const probe = await new Promise(resolve => execFile(executable,
    ['--query-gpu=index,name,memory.total,memory.used,memory.free,utilization.gpu', '--format=csv,noheader,nounits'],
    { windowsHide: true, timeout: 2000, maxBuffer: 16384 }, (error, stdout) => resolve({ text: error ? '' : stdout, error: error ? String(error.code || error.name) : null })));
  const number = s => /^\d+(\.\d+)?$/.test(s) ? Number(s) : null;
  const gpus = probe.text.trim().split(/\r?\n/).filter(Boolean).map(line => {
    const [index, name, total, used, free, utilization] = line.split(',').map(s => s.trim());
    return { index: number(index), name, totalMiB: number(total), usedMiB: number(used), freeMiB: number(free), utilizationPct: number(utilization) };
  });
  return { at: Date.now(), hostRamUsedBytes: totalmem() - freemem(), hostRamTotalBytes: totalmem(), observerRssBytes: process.memoryUsage().rss,
    gpus, gpuProbeError: probe.error, probeMs: Math.round(performance.now() - started) };
}

export async function monitorInferenceResources(intervalMs = 1000) {
  const samples = [await sampleInferenceResources()];
  let stopped = false, timer, pending = Promise.resolve();
  const schedule = () => { if (!stopped) { timer = setTimeout(() => {
    pending = sampleInferenceResources().then(sample => { samples.push(sample); schedule(); });
  }, intervalMs); timer.unref(); } };
  schedule();
  return { async stop() {
    stopped = true; clearTimeout(timer); await pending;
    samples.push(await sampleInferenceResources());
    const devices = [...new Set(samples.flatMap(s => s.gpus.map(g => g.index)))];
    return { scope: 'Whole GPU devices and whole-host RAM; not per-agent/model attribution. Sampled peaks may miss sub-interval spikes.', intervalMs,
      gpuPeakMiB: devices.map(index => { const used = samples.flatMap(s => s.gpus.filter(g => g.index === index && g.usedMiB !== null).map(g => g.usedMiB));
        return { index, usedMiB: used.length ? Math.max(...used) : null }; }),
      hostRamPeakBytes: Math.max(...samples.map(s => s.hostRamUsedBytes)), baseline: samples[0], samples };
  } };
}
