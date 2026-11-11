import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { execFile } from "node:child_process";

export type ProcessOwner = { owner_pid: number; owner_instance?: string; owner_started?: string };
type Identity = { pid: number; instance: string; started: string };
type BirthCache = { value: string; at: number; pending?: Promise<string> };
const shared = globalThis as typeof globalThis & { sparkProcessOwner?: Identity; sparkProcessBirths?: Map<number, BirthCache> };
const births = () => shared.sparkProcessBirths ??= new Map<number, BirthCache>();

function exists(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

/** OS birth identity distinguishes an unrelated process which reused a PID.
 * Failure to inspect another process is unknown/alive, never permission to kill
 * or unlock its effects. Values are opaque and contain no user information. */
function command(file: string, args: string[]): Promise<string> {
  // Keep OS inspection asynchronous and bounded. A failed probe remains unknown/
  // alive; it never authorizes releasing another process's work.
  const timeout = process.platform === "win32" ? 10_000 : 3000;
  return new Promise(resolve => execFile(file, args, { encoding: "utf8", windowsHide: true, timeout, maxBuffer: 4096 }, (error, stdout) => resolve(error ? "" : stdout.trim())));
}
export async function processBirth(pid: number): Promise<string> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return "";
  try {
    if (process.platform === "linux") {
      const stat = await readFile(`/proc/${pid}/stat`, "utf8"), fields = stat.slice(stat.lastIndexOf(")") + 2).trim().split(/\s+/);
      const boot = (await readFile("/proc/sys/kernel/random/boot_id", "utf8")).trim();
      return fields[19] && boot ? `linux:${boot}:${fields[19]}` : "";
    }
    if (process.platform === "win32") {
      // Get-Process cmdlet/module initialization took 23-27s on native ARM64,
      // versus 0.3s for the same birth value through System.Diagnostics.Process.
      // Do not load the cmdlet just to retrieve one process's creation time.
      const value = await command("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `[Console]::Write([System.Diagnostics.Process]::GetProcessById(${pid}).StartTime.ToUniversalTime().Ticks)`]);
      return /^\d{15,20}$/.test(value) ? `win32:${value}` : "";
    }
    const value = await command("ps", ["-p", String(pid), "-o", "lstart="]);
    return value ? `${process.platform}:${value}` : "";
  } catch { return ""; }
}

export function currentProcessOwner(): Identity {
  const owner = shared.sparkProcessOwner ??= { pid: process.pid, instance: randomUUID(), started: "" };
  if (!owner.started) void probe(process.pid);
  return owner;
}

function probe(pid: number): Promise<string> {
  const cached = births().get(pid);
  if (cached?.pending) return cached.pending;
  if (cached && Date.now() - cached.at < 10_000) return Promise.resolve(cached.value);
  const entry: BirthCache = { value: "", at: 0 };
  entry.pending = processBirth(pid).then(value => {
    entry.value = value; entry.at = Date.now(); delete entry.pending;
    if (pid === process.pid && shared.sparkProcessOwner) shared.sparkProcessOwner.started = value;
    return value;
  });
  births().set(pid, entry);
  if (births().size > 128) for (const [key, value] of births()) if (key !== process.pid && !value.pending) { births().delete(key); break; }
  return entry.pending;
}

/** Await during server initialization if possible. No synchronous OS command
 * runs in beginRun or scheduler polling on Electron's main thread. */
export async function warmProcessOwner(): Promise<Identity> {
  const owner = currentProcessOwner();
  await probe(process.pid);
  return owner;
}

export function runOwnerAlive(owner: ProcessOwner): boolean {
  if (!exists(owner.owner_pid)) return false;
  if (owner.owner_pid === process.pid && owner.owner_instance) return owner.owner_instance === currentProcessOwner().instance;
  if (!owner.owner_started) return true; // Legacy owner: no birth evidence was recorded.
  const cached = births().get(owner.owner_pid);
  if (!cached || Date.now() - cached.at >= 10_000) { void probe(owner.owner_pid); return true; }
  return !cached.value || cached.value === owner.owner_started;
}
