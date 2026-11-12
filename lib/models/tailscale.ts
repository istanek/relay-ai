import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { isIP } from "node:net";
import { posix, win32 } from "node:path";
import type { TailscalePeer, TailscaleStatus } from "./tailscaleTypes";

const MAX_STATUS_BYTES = 4 * 1024 * 1024;
const MAX_PEERS = 200;
const STATUS_TIMEOUT_MS = 8000;

type CommandOptions = {
  encoding: "utf8";
  windowsHide: true;
  shell: false;
  timeout: number;
  maxBuffer: number;
  cwd: string;
  env: NodeJS.ProcessEnv;
};
type TailscaleDependencies = {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  cwd: string;
  /** Returns the real path of an executable file; tests never inspect the actual host. */
  probe: (candidate: string) => string | null;
  run: (executable: string, args: string[], options: CommandOptions) => Promise<string>;
};

function environmentValue(env: NodeJS.ProcessEnv, name: string) {
  const key = Object.keys(env).find(key => key.toLowerCase() === name.toLowerCase());
  return key ? env[key] ?? "" : "";
}

function safeAbsolutePath(value: string, platform: NodeJS.Platform, cwd: string): string | null {
  const path = platform === "win32" ? win32 : posix;
  const candidate = value.trim().replace(/^"([^"\r\n]+)"$/, "$1");
  // Never consult the current directory, relative PATH entries, UNC shares or device paths.
  if (!candidate || /[\p{Cc}"<>|]/u.test(candidate) || !path.isAbsolute(candidate)) return null;
  if (platform === "win32" && !/^[a-z]:[\\/]/i.test(candidate)) return null;
  const normalized = path.normalize(candidate);
  const comparable = (text: string) => platform === "win32" ? text.toLowerCase() : text;
  const current = comparable(path.resolve(cwd)), target = comparable(normalized);
  if (target === current || target.startsWith(current.replace(/[\\/]$/, "") + path.sep)) return null;
  return normalized;
}

/** Fixed install locations first, then absolute PATH entries. No shell resolution or directory scans. */
export function tailscaleExecutableCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, cwd: string): string[] {
  const path = platform === "win32" ? win32 : posix;
  const candidates: string[] = [];
  if (platform === "win32") {
    for (const variable of ["ProgramW6432", "ProgramFiles", "ProgramFiles(Arm)", "ProgramFiles(x86)"]) {
      const root = environmentValue(env, variable);
      if (root) candidates.push(path.join(root, "Tailscale", "tailscale.exe"));
    }
    const drive = environmentValue(env, "SystemDrive");
    candidates.push(`${/^[a-z]:$/i.test(drive) ? drive : "C:"}\\Program Files\\Tailscale\\tailscale.exe`);
  } else {
    if (platform === "darwin") candidates.push("/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/opt/homebrew/bin/tailscale");
    candidates.push("/usr/local/bin/tailscale", "/usr/bin/tailscale", "/bin/tailscale");
  }
  // A bounded PATH is sufficient for installed CLI discovery and excludes a pathological environment.
  for (const entry of environmentValue(env, "PATH").split(platform === "win32" ? ";" : ":").slice(0, 128)) {
    const directory = safeAbsolutePath(entry, platform, cwd);
    if (directory) candidates.push(path.join(directory, platform === "win32" ? "tailscale.exe" : "tailscale"));
  }
  const seen = new Set<string>();
  return candidates.flatMap(candidate => {
    const safe = safeAbsolutePath(candidate, platform, cwd);
    const key = platform === "win32" ? safe?.toLowerCase() : safe;
    if (!safe || !key || seen.has(key)) return [];
    seen.add(key); return [safe];
  });
}

function probeExecutable(candidate: string): string | null {
  try {
    const real = realpathSync(candidate);
    if (!statSync(real).isFile()) return null;
    accessSync(real, constants.X_OK);
    return real;
  } catch { return null; }
}

function runStatus(executable: string, args: string[], options: CommandOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(executable, args, options, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function displayName(value: unknown): string {
  return typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 160) : "";
}
function dnsName(value: unknown): string {
  if (typeof value !== "string") return "";
  const name = value.toLowerCase().replace(/\.$/, "");
  if (name.length > 253 || !name.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return "";
  return name;
}
function addresses(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.slice(0, 16).flatMap(address => typeof address === "string" && address.length <= 45 && !address.includes("%") && isIP(address) ? [address.toLowerCase()] : []))].slice(0, 8);
}
function unavailable(message = "Tailscale status is unavailable. Check that the Tailscale app and service are running, then refresh."): TailscaleStatus {
  return { state: "unavailable", message, peers: [] };
}

/** Allowlist the documented status fields; never return AuthURL, profiles, users, keys or raw errors. */
export function normalizeTailscaleStatus(value: unknown): TailscaleStatus {
  const status = record(value);
  if (!status) return unavailable();
  switch (status.BackendState) {
    case "NeedsLogin": return { state: "needs_login", message: "Sign in using the Tailscale app on this computer, then refresh.", peers: [] };
    case "NeedsMachineAuth": return { state: "needs_login", message: "This computer needs approval in Tailscale. Complete device approval, then refresh.", peers: [] };
    case "Stopped": return { state: "stopped", message: "Tailscale is disconnected. Connect in the Tailscale app, then refresh.", peers: [] };
    case "Starting": return unavailable("Tailscale is starting. Wait a moment, then refresh.");
    case "Running": break;
    default: return unavailable();
  }
  const self = record(status.Self);
  const selfAddresses = addresses(self?.TailscaleIPs ?? status.TailscaleIPs);
  const peers: TailscalePeer[] = [], seen = new Set<string>();
  let peersTruncated = false;
  for (const raw of Object.values(record(status.Peer) ?? {})) {
    const peer = record(raw);
    if (!peer) continue;
    const ips = addresses(peer.TailscaleIPs), dns = dnsName(peer.DNSName);
    if ((!ips.length && !dns) || ips.some(ip => selfAddresses.includes(ip))) continue;
    // Derive a UI-only key from connection addresses, not Tailscale node keys or account IDs.
    const id = createHash("sha256").update(dns || [...ips].sort().join(",")).digest("hex").slice(0, 24);
    if (seen.has(id)) continue;
    seen.add(id);
    if (peers.length >= MAX_PEERS) { peersTruncated = true; break; }
    peers.push({ id, name: displayName(peer.HostName) || dns.split(".")[0] || ips[0], dnsName: dns,
      addresses: ips, online: typeof peer.Online === "boolean" ? peer.Online : null });
  }
  const order = (peer: TailscalePeer) => peer.online === true ? 0 : peer.online === null ? 1 : 2;
  peers.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return {
    state: "connected",
    message: status.TUN === false
      ? "Tailscale is running in userspace mode. Device listing is available; model connections need a configured network proxy."
      : "Tailscale is connected. Select a device and test its model server separately.",
    ...(self || selfAddresses.length ? { self: { name: displayName(self?.HostName) || dnsName(self?.DNSName).split(".")[0] || "This computer", addresses: selfAddresses } } : {}),
    peers,
    ...(peersTruncated ? { peersTruncated: true as const } : {}),
  };
}

/** The only command this integration executes is a local, read-only status request. */
export async function getTailscaleStatus(overrides: Partial<TailscaleDependencies> = {}): Promise<TailscaleStatus> {
  const { platform, env, cwd, probe, run }: TailscaleDependencies = {
    platform: process.platform, env: process.env, cwd: process.cwd(), probe: probeExecutable, run: runStatus, ...overrides,
  };
  let executable: string | null = null;
  for (const candidate of tailscaleExecutableCandidates(platform, env, cwd)) {
    try {
      const found = probe(candidate);
      executable = found ? safeAbsolutePath(found, platform, cwd) : null;
      if (executable) break;
    } catch { /* An inaccessible PATH entry is not an installed executable. */ }
  }
  if (!executable) return { state: "not_installed", message: "Tailscale CLI was not found. Install Tailscale on this computer and your model server, then sign in to the same tailnet.", peers: [] };
  try {
    const path = platform === "win32" ? win32 : posix;
    const output = await run(executable, ["status", "--json"], {
      encoding: "utf8", shell: false, windowsHide: true, timeout: STATUS_TIMEOUT_MS,
      maxBuffer: MAX_STATUS_BYTES, cwd: path.dirname(executable), env,
    });
    if (Buffer.byteLength(output, "utf8") > MAX_STATUS_BYTES) return unavailable("Tailscale returned too much status data. Use a manual device address or check the Tailscale app.");
    return normalizeTailscaleStatus(JSON.parse(output));
  } catch {
    // stderr and parse errors may contain login URLs, account details or tokens.
    return unavailable();
  }
}

let pending: Promise<TailscaleStatus> | undefined;
/** Coalesce simultaneous refreshes; completed snapshots are never cached. */
export function tailscaleStatus(): Promise<TailscaleStatus> {
  return pending ??= getTailscaleStatus().finally(() => { pending = undefined; });
}
