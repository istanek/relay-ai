import { execFile } from "node:child_process";
import { cpus, freemem, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { existsSync, statfsSync } from "node:fs";
import type { HardwareSnapshot } from "./modelFitTypes";

type Probe = (executable: string, args: string[]) => Promise<string>;
const amount = (text: string) => /^\d+(?:\.\d+)?$/.test(text.trim()) && Number(text) > 0 ? Number(text) * 1024 ** 2 : null;
const nvidiaUnified = (name: string) => /\b(?:GB10|NVIDIA RTX Spark N1X)\b/i.test(name);
export function parseNvidiaMemory(text: string): HardwareSnapshot["gpus"] {
  return text.split(/\r?\n/).filter(Boolean).flatMap(line => {
    const parts = line.match(/(?:"(?:[^"]|"")*"|[^,]+)(?:,|$)/g)?.map(s => s.replace(/,$/, "").trim().replace(/^"|"$/g, "").replaceAll('""', '"'));
    if (!parts || parts.length !== 3 || !parts[0]) return [];
    const total = amount(parts[1]), free = parts[2].trim() === "0" ? 0 : amount(parts[2]);
    return [{ name: parts[0].slice(0, 160), total, free: total !== null && free !== null ? Math.min(total, free) : null, unified: nvidiaUnified(parts[0]) }];
  }).slice(0, 16);
}
type HardwareInput = Pick<HardwareSnapshot, "platform" | "arch" | "cpu" | "ramTotal" | "ramAvailable" | "diskFree" | "installedMemory">;
/** installedMemory: a value read earlier in this process; what is installed does not change while it runs. */
export async function inspectHardware(input: HardwareInput, probe: Probe): Promise<HardwareSnapshot> {
  const snapshot: HardwareSnapshot = { ...input, checkedAt: Date.now(), gpus: [], notes: [] };
  try { snapshot.gpus = parseNvidiaMemory(await probe("nvidia-smi", ["--query-gpu=name,memory.total,memory.free", "--format=csv,noheader,nounits"])); } catch { /* Unsupported or absent driver; never guess VRAM. */ }
  if (input.platform === "darwin") {
    let apple = input.arch === "arm64";
    if (!apple) try { apple = (await probe("/usr/sbin/sysctl", ["-n", "hw.optional.arm64"])).trim() === "1"; } catch { /* Intel or unavailable. */ }
    if (apple) snapshot.gpus = [{ name: /Apple/i.test(input.cpu) ? input.cpu : "Apple Silicon GPU", total: null, free: null, unified: true }];
  }
  if (!snapshot.gpus.length && input.platform === "win32") {
    try {
      // Win32_VideoController.AdapterRAM is a 32-bit field, so never use it for VRAM capacity.
      const names = await probe(join(process.env.SystemRoot || "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name"]);
      snapshot.gpus = names.split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 16).map(name => ({ name: name.slice(0, 160), total: null, free: null, unified: nvidiaUnified(name) }));
    } catch { /* The UI reports unknown rather than declaring no GPU. */ }
  }
  // How much of a unified GPU's memory lies beside RAM cannot be told from its size (lib/models/modelFit.ts memoryPlan):
  // what is installed, less what the operating system counts, can.
  if (input.platform === "win32" && !input.installedMemory && snapshot.gpus.some(g => g.unified && g.total !== null)) {
    try {
      const shell = join(process.env.SystemRoot || "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
      const sum = (await probe(shell, ["-NoProfile", "-NonInteractive", "-Command",
        "(Get-CimInstance Win32_PhysicalMemory | Measure-Object -Property Capacity -Sum).Sum"])).trim();
      snapshot.installedMemory = /^\d{9,15}$/.test(sum) ? Number(sum) : null;
    } catch { snapshot.installedMemory = null; }
  }
  if (!snapshot.gpus.some(g => g.unified || g.total !== null)) snapshot.notes.push("GPU memory could not be measured. This does not mean no GPU is installed. Check the driver or use your server's own hardware information.");
  if (snapshot.gpus.some(g => g.unified)) snapshot.notes.push("CPU and GPU share system memory. RAM and GPU memory are counted once; the GPU allocation limit is not measured.");
  if (snapshot.gpus.length > 1) snapshot.notes.push("Each GPU is assessed separately. Memory is not added across cards; multi-GPU splitting needs a compatible server configuration.");
  return snapshot;
}
/**
 * The GPUs' memory as nvidia-smi reports it at this moment, asked anew each time: [] where it cannot be asked. For a
 * decision that must not rest on an earlier reading (modelHardware keeps one for fifteen seconds), and that needs
 * nothing else of the hardware. The query is the one inspectHardware makes.
 */
export function gpuMemoryNow(): Promise<HardwareSnapshot["gpus"]> {
  return new Promise(resolve => execFile("nvidia-smi", ["--query-gpu=name,memory.total,memory.free", "--format=csv,noheader,nounits"],
    { windowsHide: true, timeout: 4000, maxBuffer: 1024 * 1024 }, (error, stdout) => resolve(error ? [] : parseNvidiaMemory(String(stdout)))));
}
export function availableDisk(directory: string): number | null {
  try {
    let parent = directory;
    while (!existsSync(parent)) { const next = dirname(parent); if (next === parent) return null; parent = next; }
    const info = statfsSync(parent); return info.bavail * info.bsize;
  } catch { return null; }
}
const shared = globalThis as typeof globalThis & { sparkHardwareProbe?: { at: number; value: Promise<HardwareSnapshot> }; sparkInstalledMemory?: number };
export async function modelHardware(directory: string, refresh = false): Promise<HardwareSnapshot> {
  if (!shared.sparkHardwareProbe || (refresh || Date.now() - shared.sparkHardwareProbe.at > 15000)) {
    const probe: Probe = (executable, args) => new Promise((resolve, reject) => execFile(executable, args, { windowsHide: true, timeout: 4000, maxBuffer: 1024 * 1024 }, (error, stdout) => error ? reject(error) : resolve(stdout)));
    const value = inspectHardware({ platform: process.platform, arch: process.arch, cpu: cpus()[0]?.model || "Unknown CPU", ramTotal: totalmem(),
      ramAvailable: freemem(), diskFree: null, installedMemory: shared.sparkInstalledMemory }, probe);
    shared.sparkHardwareProbe = { at: Date.now(), value };
  }
  const result = await shared.sparkHardwareProbe.value;
  if (result.installedMemory) shared.sparkInstalledMemory = result.installedMemory;
  return { ...result, ramAvailable: freemem(), diskFree: availableDisk(directory) };
}
