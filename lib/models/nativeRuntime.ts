import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statfsSync, writeFileSync, lstatSync } from "node:fs";
import { open, unlink } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { agentHome } from "../memory/agentMemory";
import { commandEnvironment } from "../security/commandEnvironment";
import { getSetting, setSetting } from "../storage/db";
import { log } from "../platform/log";
import { removeTreeSync } from "../platform/removeTree";

export type Asset = { name: string; size: number; digest: string; browser_download_url: string };
export type Release = { tag_name: string; draft?: boolean; prerelease?: boolean; assets: Asset[] };
export type RuntimeInstall = { phase: "idle" | "checking" | "downloading" | "extracting" | "verifying" | "ready" | "failed" | "cancelled"; message: string; downloaded: number; total: number; backend?: string; release?: string; error?: string };
const globalRuntime = globalThis as typeof globalThis & { sparkNativeRuntime?: { state: RuntimeInstall; promise?: Promise<string>; controller?: AbortController } };
const manager = () => globalRuntime.sparkNativeRuntime ??= { state: { phase: "idle", message: "", downloaded: 0, total: 0 } };
export const runtimeHome = () => join(agentHome() || join(tmpdir(), `spark-chat-ephemeral-${process.pid}`), "runtimes", "llama.cpp");
export function nativeArchitecture() {
  const arch = process.platform === "win32" ? process.env.PROCESSOR_ARCHITEW6432 || process.env.PROCESSOR_ARCHITECTURE || process.arch : process.arch;
  return /^(arm64|aarch64)$/i.test(arch) ? "arm64" : /^(amd64|x64)$/i.test(arch) ? "x64" : arch.toLowerCase();
}
export function runtimeSupport(runtime: string, platform: string = process.platform, arch = nativeArchitecture()) {
  if (!["llama", "unsloth", "vllm", "sglang", "ollama", "lmstudio"].includes(runtime)) throw new Error("Unknown inference runtime.");
  if (runtime === "llama" || runtime === "unsloth") return { automatic: platform === "win32" && ["arm64", "x64"].includes(arch), reason: "Automatic native llama.cpp setup supports Windows ARM64 and x64. Other systems need an existing llama-server." };
  return { automatic: false, reason: runtime === "vllm" || runtime === "sglang" ? `${runtime === "vllm" ? "vLLM" : "SGLang"} needs a separately managed compatible server. Native Windows installation is not supported here. Use llama.cpp / Unsloth GGUF on this PC, or add a remote API in Connections.` : `Install ${runtime === "ollama" ? "Ollama" : "LM Studio"} separately and import the model there, or select llama.cpp for automatic native setup.` };
}
export function llamaExecutable() {
  const saved = getSetting("models.llamaExecutable") || process.env.LLAMA_SERVER_EXE;
  if (saved) return saved;
  const portable = join(runtimeHome(), process.platform === "win32" ? "llama-server.exe" : "llama-server");
  const legacy = ["C:", "llama", "llama-server.exe"].join("\\");
  return existsSync(/* turbopackIgnore: true */ portable) ? portable : process.platform === "win32" && existsSync(/* turbopackIgnore: true */ legacy) ? legacy : portable;
}
export function nativeRuntimeStatus() {
  return { platform: process.platform, arch: nativeArchitecture(), automatic: runtimeSupport("llama").automatic, install: { ...manager().state } };
}
function command(exe: string, args: string[], signal: AbortSignal, env?: NodeJS.ProcessEnv, timeout = 30000): Promise<string> {
  return new Promise((resolveCommand, reject) => execFile(exe, args, { windowsHide: true, timeout, signal, maxBuffer: 1024 * 1024, env }, (error, stdout, stderr) => error ? reject(new Error(signal.aborted ? "Runtime setup cancelled." : `${exe.endsWith("llama-server.exe") ? "llama-server" : "Runtime helper"} could not run: ${String(stderr || error.message).slice(-1200)}`)) : resolveCommand(stdout + stderr)));
}
const powerShell = () => join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
export async function cudaVersion(signal: AbortSignal) {
  try {
    const output = await command("nvidia-smi", [], signal);
    const version = output.match(/CUDA(?: UMD)? Version:\s*(\d+)\.(\d+)/i);
    if (!version) throw new Error("Could not read the NVIDIA driver's CUDA version.");
    return Number(version[1]) + Number(version[2]) / 100;
  } catch (error) {
    signal.throwIfAborted();
    // Missing nvidia-smi is normal on non-NVIDIA machines. Detect NVIDIA via CIM
    // before choosing CPU so a broken driver does not silently disable the GPU.
    const names = await command(powerShell(), ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name"], signal);
    if (/NVIDIA/i.test(names)) throw new Error("NVIDIA GPU detected, but its CUDA driver could not be checked. Install/update the NVIDIA driver, then retry runtime setup.");
    return null;
  }
}
/** 13.05 -> "13.5": a CUDA version as a driver and a build's name write it. */
const cudaName = (version: number) => `${Math.floor(version)}.${Math.round((version % 1) * 100)}`;
/**
 * The CUDA version a build may need on this machine: what the driver reports, or what the engine this app installed
 * here was built for when that is higher. Such an engine was activated only after it had listed a CUDA device, so a
 * build for the same CUDA runs here whatever number the driver reports. The owner's driver reported 13.4 beside a
 * working cuda-13.5 engine (2026-12-18), every newer build needed 13.5, and no update was ever offered. A machine
 * whose driver reports nothing stays on CPU builds, and install() still checks that the new build lists a CUDA
 * device before it replaces the one in use.
 */
export function usableCuda(driver: number | null, installed: Pick<InstalledRuntime, "managed" | "backend"> | null = installedRuntime()): number | null {
  const built = installed?.managed ? installed.backend.match(/^cuda-(\d+)\.(\d+)$/) : null;
  return driver === null || !built ? driver : Math.max(driver, Number(built[1]) + Number(built[2]) / 100);
}
export function chooseWindowsAssets(releases: Release[], arch: string, cuda: number | null) {
  if (!["arm64", "x64"].includes(arch)) throw new Error("No native Windows build for this architecture.");
  for (const release of releases) {
    // Upstream publishes its numbered binary builds as GitHub pre-releases.
    // Select only these official bNNNN builds, never arbitrary preview tags.
    if (release.draft || !/^b\d+$/.test(release.tag_name) || !Array.isArray(release.assets)) continue;
    const candidates = release.assets.flatMap(asset => {
      const match = asset.name.match(new RegExp(`^llama-${release.tag_name}-bin-win-(cpu|cuda-(\\d+)\\.(\\d+))-${arch}\\.zip$`));
      if (!match) return [];
      const version = match[1] === "cpu" ? 0 : Number(match[2]) + Number(match[3]) / 100;
      return (cuda === null ? !version : version && version <= cuda) ? [{ asset, version, backend: match[1] }] : [];
    }).sort((a,b) => b.version - a.version);
    for (const candidate of candidates) {
      const dependencies = candidate.version ? release.assets.find(asset => asset.name === `cudart-llama-bin-win-${candidate.backend}-${arch}.zip`) : undefined;
      if (candidate.version && !dependencies) continue;
      const assets = [candidate.asset, ...(dependencies ? [dependencies] : [])];
      if (assets.some(a => !/^sha256:[a-f0-9]{64}$/.test(a.digest || "") || !Number.isSafeInteger(a.size) || a.size <= 0 || a.size > 2 * 1024 ** 3 || a.browser_download_url !== `https://github.com/ggml-org/llama.cpp/releases/download/${release.tag_name}/${a.name}`)) continue;
      return { release: release.tag_name, backend: candidate.backend, assets };
    }
  }
  if (cuda === null) throw new Error(`No verified native Windows ${arch} CPU release is available.`);
  // What the newest build needs, so the reason names both numbers: "matches this driver" alone sent the owner to
  // Check again, which could only say it again.
  const name = new RegExp(`-bin-win-cuda-(\\d+)\\.(\\d+)-${arch}\\.zip$`);
  const needed = releases.filter(release => !release.draft && /^b\d+$/.test(release.tag_name) && Array.isArray(release.assets))
    .map(release => release.assets.flatMap(asset => { const match = asset.name.match(name); return match ? [Number(match[1]) + Number(match[2]) / 100] : []; }))
    .find(versions => versions.length);
  const numbers = needed ? `: the newest builds need CUDA ${cudaName(Math.min(...needed))} and this machine supports up to ${cudaName(cuda)}` : "";
  throw new Error(`No verified native Windows ${arch} CUDA release matches this driver${numbers}.`
    + " Update the NVIDIA driver or choose your own compatible llama-server executable.");
}
/**
 * What to say when GitHub says no. The catalog is read unauthenticated, which is sixty requests an hour from this
 * address and shared by everything that asks: the engine installer, the speech installer and the background watcher.
 * Running out looks exactly like being banned - a 403 with no body worth reading - so the headers are what separates
 * "wait seven minutes" from "something is wrong", and saying which one it is costs nothing.
 */
function githubRefusal(response: Response) {
  const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
  if ((response.status === 403 || response.status === 429) && response.headers.get("x-ratelimit-remaining") === "0") {
    const minutes = Number.isFinite(reset) ? Math.max(1, Math.ceil((reset - Date.now()) / 60_000)) : 0;
    return `GitHub is rate-limiting this machine${minutes ? `; it resets in about ${minutes} minute${minutes === 1 ? "" : "s"}` : ""}. Setup can be retried then.`;
  }
  return `The download returned HTTP ${response.status}. Retry later, or point the app at a build you already have.`;
}

/**
 * No limit on how long an answer may take: a build is around 370 MB, and half an hour, the limit until 2026-12-25, was
 * too short for a slow connection. A server that sends nothing ends it by itself (undici: five minutes of silence), and
 * Cancel ends it at any time.
 */
export async function officialFetch(address: string, signal: AbortSignal) {
  let url = new URL(address);
  for (let redirects = 0; redirects < 6; redirects++) {
    if (url.protocol !== "https:" || url.username || url.password || !["api.github.com", "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"].includes(url.hostname)) throw new Error("Unexpected runtime download host.");
    const response = await fetch(url, { redirect: "manual", signal, headers: { "user-agent": "RTX-Spark-runtime-installer", accept: "application/vnd.github+json" } });
    if ([301,302,303,307,308].includes(response.status)) { const location = response.headers.get("location"); await response.body?.cancel(); if (!location) throw new Error("Missing runtime download location."); url = new URL(location, url); continue; }
    if (!response.ok) { await response.body?.cancel(); throw new Error(githubRefusal(response)); }
    return response;
  }
  throw new Error("Too many runtime download redirects.");
}
export async function saveVerifiedRuntime(response: Response, path: string, asset: Pick<Asset, "size" | "digest">, signal: AbortSignal, progress: (bytes: number) => void) {
  if (!response.body || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)) throw new Error("Runtime download lacks a SHA-256 checksum or content.");
  const handle = await open(path, "wx"), reader = response.body.getReader(), hash = createHash("sha256"); let count = 0;
  try {
    for (;;) { signal.throwIfAborted(); const {done,value} = await reader.read(); if (done) break; count += value.length; if (count > asset.size) throw new Error("Runtime archive exceeds its declared size."); hash.update(value); await handle.writeFile(value); progress(value.length); }
    signal.throwIfAborted();
    if (count !== asset.size || `sha256:${hash.digest("hex")}` !== asset.digest) throw new Error("Runtime archive failed its integrity check.");
  } finally { await reader.cancel().catch(() => {}); await handle.close(); }
}
// Fixed script, paths passed as environment values, never interpolated as code.
// Validate every entry before extracting; no links, absolute paths or overwrites.
const extractScript = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = [IO.Path]::GetFullPath($env:SPARK_RUNTIME_STAGE).TrimEnd('\') + '\'
$archive = [IO.Compression.ZipFile]::OpenRead($env:SPARK_RUNTIME_ARCHIVE)
try {
  $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $total = [long]0
  if ($archive.Entries.Count -gt 10000) { throw 'Too many runtime files' }
  foreach ($entry in $archive.Entries) {
    $name = $entry.FullName.Replace('\', '/')
    if (!$name -or $name.StartsWith('/') -or $name.Contains(':') -or $name.Contains([char]0)) { throw 'Unsafe runtime archive path' }
    foreach ($part in $name.TrimEnd('/').Split('/')) { if (!$part -or $part -match '^\.{1,2}$|[. ]$|^(?i:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)' -or $part.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0) { throw 'Unsafe runtime archive path' } }
    if ((($entry.ExternalAttributes -shr 16) -band 0xF000) -eq 0xA000 -or ($entry.ExternalAttributes -band 0x400) -ne 0) { throw 'Runtime archive links are not allowed' }
    $target = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $name))
    if (!$target.StartsWith($root, [StringComparison]::OrdinalIgnoreCase) -or !$seen.Add($target) -or [IO.File]::Exists($target)) { throw 'Runtime archive path collision' }
    $total += $entry.Length
    if ($total -gt 8GB) { throw 'Runtime archive is too large' }
  }
  foreach ($entry in $archive.Entries) {
    $target = [IO.Path]::GetFullPath([IO.Path]::Combine($root, $entry.FullName))
    # npm bundles deeply nested dependencies. Use extended Windows paths after
    # validation so extraction does not depend on the system LongPathsEnabled flag.
    $target = if ($target.StartsWith('\\')) { '\\?\UNC\' + $target.Substring(2) } else { '\\?\' + $target }
    if ($entry.FullName.EndsWith('/') -or $entry.FullName.EndsWith('\')) { [IO.Directory]::CreateDirectory($target) | Out-Null; continue }
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
    [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $false)
  }
} finally { $archive.Dispose() }
`;
/**
 * Unpacking needs no key, so this PowerShell, which also unpacks the development runtimes, gets a model command's
 * environment (lib/security/commandEnvironment.ts).
 */
export async function extractRuntimeZip(archive: string, stage: string, signal: AbortSignal) {
  await command(powerShell(), ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(extractScript, "utf16le").toString("base64")], signal, { ...commandEnvironment(), SPARK_RUNTIME_ARCHIVE: archive, SPARK_RUNTIME_STAGE: stage }, 120000);
}
export function assertNativePE(path: string, arch: string) {
  const bytes = readFileSync(/* turbopackIgnore: true */ path), offset = bytes.length >= 64 ? bytes.readUInt32LE(60) : -1;
  if (bytes.subarray(0,2).toString() !== "MZ" || offset < 64 || offset + 6 > bytes.length || bytes.readUInt32LE(offset) !== 0x4550 || bytes.readUInt16LE(offset + 4) !== (arch === "arm64" ? 0xaa64 : 0x8664)) throw new Error(`The runtime is not a native Windows ${arch} executable.`);
}
function findServer(folder: string): string {
  const found: string[] = [];
  const visit = (path: string, depth: number) => { if (depth > 5) return; for (const item of readdirSync(/* turbopackIgnore: true */ path, { withFileTypes: true })) { const target = join(path,item.name); if (item.isSymbolicLink()) throw new Error("Unexpected runtime link."); if (item.isDirectory()) visit(target, depth + 1); else if (item.name === "llama-server.exe") found.push(target); } };
  visit(folder,0); if (found.length !== 1) throw new Error("The official package does not contain exactly one llama-server executable."); return found[0];
}
/**
 * Whether a binary is being run right now. Windows keeps a running image open for writing, so asking to open it that
 * way is a direct answer rather than a guess about who started what: no process list, no pid to keep, and it is right
 * about a server this app started and one somebody started by hand alike.
 *
 * Anything other than "not there" counts as in use. A file this cannot open is a file it must not delete.
 */
export function binaryInUse(path: string) {
  try { closeSync(openSync(/* turbopackIgnore: true */ path, "r+")); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
}

/**
 * The builds this install replaced. Each llama.cpp CUDA build is around 370 MB and nothing removed the last one, so
 * updating the engine twice quietly cost a gigabyte in the profile - found with two sitting side by side on the
 * machine this was written on.
 *
 * The rules are `sweepSupersededBuilds`' in lib/integrations/speechInstall.ts, with one more that matters here: a llama-server may
 * be running out of the folder being removed, and `startRuntimeUpdate` deliberately leaves it running until it is
 * restarted. Deleting around it would strip the backend DLLs it has not loaded yet while its own locked executable
 * survived, which is worse than leaving the folder alone. So a build whose server is up is skipped whole, and the next
 * update - after that server has stopped - takes it.
 */
export function sweepSupersededRuntimes(keep: string) {
  const root = runtimeHome();
  for (const entry of readdirSync(/* turbopackIgnore: true */ root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (!entry.isDirectory() || path === keep || !/^b\d+-[a-z0-9.-]+-(arm64|x64)-[a-f0-9]{8}$/.test(entry.name)) continue;
    if (lstatSync(path).isSymbolicLink() || !existsSync(join(path, "spark-runtime.json"))) continue;
    let exe = "";
    try { exe = findServer(path); } catch { continue; } // Not the shape this installer leaves behind: not ours to delete.
    if (binaryInUse(exe)) { log("info", "runtime.build_in_use", { build: entry.name }); continue; }
    try { removeTreeSync(path, { force: true, maxRetries: 3, retryDelay: 100 }); log("info", "runtime.removed_build", { build: entry.name }); }
    catch { /* An antivirus lock; the next update tries again. */ }
  }
}

async function install(signal: AbortSignal) {
  const current = manager(), savedPath = getSetting("models.llamaExecutable"), arch = nativeArchitecture();
  const update = (value: Partial<RuntimeInstall>) => { Object.assign(current.state,value); signal.throwIfAborted(); };
  let stage = "";
  try {
    update({phase:"checking",message:`Checking native Windows ${arch} runtime and NVIDIA driver`});
    if (!runtimeSupport("llama").automatic) throw new Error(runtimeSupport("llama").reason);
    const cuda = usableCuda(await cudaVersion(signal));
    const response = await officialFetch("https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10",signal);
    const releases = await response.json(); if (!Array.isArray(releases)) throw new Error("Invalid official runtime catalog.");
    const selected = chooseWindowsAssets(releases,arch,cuda);
    mkdirSync(runtimeHome(),{recursive:true});
    const total = selected.assets.reduce((sum,a) => sum + a.size,0), disk = statfsSync(runtimeHome());
    if (disk.bavail * disk.bsize < total * 5 + 256 * 1024 ** 2) throw new Error("Not enough disk space for runtime setup.");
    stage = join(runtimeHome(),`.install-${randomUUID()}`); mkdirSync(stage);
    const content = join(stage,"runtime"); mkdirSync(content);
    update({phase:"downloading",total,backend:selected.backend,release:selected.release});
    for (const asset of selected.assets) {
      update({phase:"downloading",message:`Downloading ${asset.name}`});
      const path = join(stage,asset.name);
      await saveVerifiedRuntime(await officialFetch(asset.browser_download_url,signal),path,asset,signal,bytes => { current.state.downloaded += bytes; });
      update({phase:"extracting",message:`Installing ${asset.name}`});
      await extractRuntimeZip(path,content,signal); await unlink(path);
    }
    const exe = findServer(content); assertNativePE(exe,arch);
    update({phase:"verifying",message:`Checking llama.cpp · Windows ${arch} · ${selected.backend}`});
    await command(exe,["--version"],signal);
    if (selected.backend.startsWith("cuda")) { const devices = await command(exe,["--list-devices"],signal); if (!/CUDA\d+:/i.test(devices)) throw new Error("The installed runtime cannot see a CUDA device. Check the NVIDIA driver; setup was not activated."); }
    signal.throwIfAborted();
    if (getSetting("models.llamaExecutable") !== savedPath) throw new Error("The runtime path changed during setup. Retry to use the new setting.");
    const destination = join(runtimeHome(),`${selected.release}-${selected.backend}-${arch}-${randomUUID().slice(0,8)}`);
    writeFileSync(join(content,"spark-runtime.json"),JSON.stringify({release:selected.release,arch,backend:selected.backend,assets:selected.assets.map(a=>({name:a.name,digest:a.digest})),installed:Date.now()}));
    renameSync(content,destination);
    const installed = join(destination,exe.slice(content.length + 1)); setSetting("models.llamaExecutable",installed);
    sweepSupersededRuntimes(destination);
    update({phase:"ready",message:`Ready · Windows ${arch} · ${selected.backend}`}); return installed;
  } catch (error) {
    current.state.phase = signal.aborted ? "cancelled" : "failed"; current.state.error = signal.aborted ? "Runtime setup cancelled." : (error as Error).message; current.state.message = current.state.error; throw error;
  } finally {
    // Only our unique staging folder, verified beneath the managed runtime root.
    if (stage && existsSync(stage) && resolve(stage).startsWith(resolve(runtimeHome()) + sep) && /^\.install-[a-f0-9-]+$/.test(stage.slice(stage.lastIndexOf(sep)+1)) && !lstatSync(stage).isSymbolicLink()) {
      try { removeTreeSync(stage,{force:true,maxRetries:3,retryDelay:100}); } catch { /* An antivirus lock can leave this hidden staging folder for manual cleanup. */ }
    }
  }
}

/**
 * The build that is installed, read from the record `install()` writes beside the binary.
 *
 * Until 1.4.0 this file was written and never read: the app installed llama.cpp once, used it forever, and could
 * not say from its own records which build that was. It matters here - reasoning budgets need b10360 or newer
 * (lib/models/reasoning.ts) - so a machine set up before that worked worse with nothing to explain why.
 */
export type InstalledRuntime = { release: string; backend: string; arch: string; installed: number; managed: boolean; path: string };

/**
 * `managed` is the difference that decides what can be offered. A runtime this app installed has its record beside
 * it and a folder the app owns, so it can be replaced. A llama-server someone put in C:\\llama themselves has neither:
 * the build can still be read from what the running server reported, but its folder is not this app's to overwrite.
 * The first version of this read only the record, which made the whole section invisible to exactly the person who
 * had hand-placed an engine and had no other way to learn its version.
 */
export function installedRuntime(): InstalledRuntime | null {
  const exe = llamaExecutable();
  try {
    if (!existsSync(/* turbopackIgnore: true */ exe)) return null;
    const record = JSON.parse(readFileSync(join(exe.slice(0, exe.lastIndexOf(sep)), "spark-runtime.json"), "utf8")) as Partial<InstalledRuntime>;
    if (record?.release && /^b\d+$/.test(record.release)) {
      return { release: record.release, backend: String(record.backend ?? ""), arch: String(record.arch ?? ""), installed: Number(record.installed) || 0, managed: true, path: exe };
    }
  } catch { /* No record: a hand-placed engine, which the running server can still identify. */ }
  if (!existsSync(/* turbopackIgnore: true */ exe)) return null;
  // The build of a hand-placed engine comes from the running server, which runtimeUpdateStatus fills in: reading it
  // here would mean importing the model connection, and that closes a cycle back through the tool catalog.
  return { release: "", backend: "", arch: "", installed: 0, managed: false, path: exe };
}

/**
 * The newest official build this machine would install, or null when the catalog cannot be read.
 *
 * Answered from one cached look at the release list, because Settings asks whenever it is opened and upstream
 * publishes several builds a day: a stale answer for an hour is better than a rate limit. Never installs
 * anything - a new llama.cpp build can change how a model behaves, so updating stays the user's decision.
 */
const CATALOG_TTL = 3600_000;
const catalog = globalThis as typeof globalThis & { sparkRuntimeCatalog?: { at: number; release: string; backend: string; published?: string } | null;
  /** Why the last read of the catalog gave nothing, in words for Settings, and when; unset after a read that worked. */
  sparkRuntimeCatalogWhy?: string; sparkRuntimeCatalogFailed?: number };
/** How long a failed read stands before GitHub is asked again by itself: the page that shows it asks every few seconds. */
const CATALOG_RETRY = 60_000;

export async function latestRuntime(signal?: AbortSignal, fresh = false): Promise<{ release: string; backend: string; published?: string } | null> {
  if (!runtimeSupport("llama").automatic) return null;
  if (catalog.sparkRuntimeCatalog && Date.now() - catalog.sparkRuntimeCatalog.at < CATALOG_TTL) return catalog.sparkRuntimeCatalog;
  // A read that just failed is not repeated at once, unless the user asked for it (`fresh`: Check again).
  if (!fresh && catalog.sparkRuntimeCatalogFailed && Date.now() - catalog.sparkRuntimeCatalogFailed < CATALOG_RETRY) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  signal?.addEventListener("abort", () => controller.abort(), { once: true });
  try {
    const response = await officialFetch("https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10", controller.signal);
    const releases = await response.json();
    if (!Array.isArray(releases)) {
      Object.assign(catalog, { sparkRuntimeCatalogWhy: "GitHub's list of builds could not be read.", sparkRuntimeCatalogFailed: Date.now() });
      return null;
    }
    // The same choice the installer would make, so "newer available" never offers a build this machine cannot use.
    const chosen = chooseWindowsAssets(releases, nativeArchitecture(), usableCuda(await cudaVersion(controller.signal).catch(() => null)));
    // When it was published, not just which number it is: upstream ships several builds a day, so "newer exists" is
    // true within hours of any install and says nothing about whether the gap is worth acting on.
    const published = (releases as { tag_name?: string; published_at?: string }[]).find(item => item.tag_name === chosen.release)?.published_at;
    catalog.sparkRuntimeCatalog = { at: Date.now(), release: chosen.release, backend: chosen.backend, ...(published ? { published } : {}) };
    catalog.sparkRuntimeCatalogWhy = undefined; catalog.sparkRuntimeCatalogFailed = undefined;
    return catalog.sparkRuntimeCatalog;
  } catch (error) {
    // The line in Settings said "unknown offline" for every failure. The owner read that on 2026-12-18 with the
    // network up: GitHub had refused the address after sixty requests in an hour. Its refusal is said in its own
    // words (githubRefusal), a catalog with no build for this machine too, and anything else as not reached.
    const said = error instanceof Error ? error.message : "";
    catalog.sparkRuntimeCatalogWhy = controller.signal.aborted ? "GitHub did not answer in time."
      : /^(?:GitHub is rate-limiting|The download returned HTTP|No verified native Windows)/.test(said) ? said.replace(/ Setup can be retried then\.$/, "")
      : "GitHub could not be reached.";
    catalog.sparkRuntimeCatalogFailed = Date.now();
    return null;
  }
  finally { clearTimeout(timer); }
}

/** b10360 -> 10360, for comparing two official builds. */
const buildNumber = (release: string) => Number(release.replace(/^b/, "")) || 0;

/**
 * What Settings shows about the engine: what is installed, what is newest, and whether that is an upgrade.
 * Everything is optional - offline, or on a machine with a hand-picked llama-server, this is simply quiet.
 */
export async function runtimeUpdateStatus(signal?: AbortSignal, fresh = false) {
  let installed = installedRuntime();
  if (installed && !installed.release) {
    // "b10360-48d22e295" -> b10360, from what the running server reported to /props. Imported here, inside an async
    // function, because a static import would close a cycle through the tool catalog.
    try {
      const [{ seenBuild }, { llamaBaseUrl }] = await Promise.all([import("./reasoning"), import("./localModelConnection")]);
      const reported = String(seenBuild(llamaBaseUrl()) ?? "").match(/^(b\d+)/);
      if (reported) installed = { ...installed, release: reported[1] };
    } catch { /* The server has not answered yet, or there is none: the build stays unknown. */ }
  }
  const latest = await latestRuntime(signal, fresh);
  // A newer build is only an update for a runtime this app installed: someone else's folder is not ours to replace.
  const updatable = Boolean(installed?.managed && installed.release && latest && buildNumber(latest.release) > buildNumber(installed.release));
  // `unknown`: why no newest build can be named, when none can.
  return { installed, latest, updatable, ...(!latest && catalog.sparkRuntimeCatalogWhy ? { unknown: catalog.sparkRuntimeCatalogWhy } : {}) };
}

/** How long an engine check holds. Upstream ships several builds a day; asking once a day is already generous. */
export const ENGINE_CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
const ENGINE_CHECK = "engine.update_check";
export type EngineCheck = { at: number; installed: string; installedAt: number; latest: string; published?: string };

/** The last daily answer, for anything that wants to say the engine is behind without going to the network. */
export function lastEngineCheck(): EngineCheck | null {
  try { const raw = getSetting(ENGINE_CHECK); return raw ? JSON.parse(raw) as EngineCheck : null; } catch { return null; }
}

/**
 * The daily "is the engine behind" check, from the scheduler's tick. Only a managed install that is genuinely behind
 * is recorded; everything else clears the note, so a machine that updated stops being told it did not.
 *
 * What is stored is the install's own date, not only the build numbers: a newer build exists within hours of any
 * install, so "newer exists" is not news. How long yours has been sitting there is.
 */
export async function checkEngineUpdate(now = Date.now(), signal?: AbortSignal) {
  const previous = lastEngineCheck();
  if (previous && now - previous.at < ENGINE_CHECK_EVERY_MS) return previous;
  // Nothing installed by us, nothing to be behind: asked before the network, because the catalog is read
  // unauthenticated and that budget is sixty an hour for this whole machine - the engine installer, the speech
  // installer and this. A fresh profile that asks on every start spends it on an answer it then throws away.
  const current = installedRuntime();
  if (!current?.managed) { setSetting(ENGINE_CHECK, ""); return null; }
  const status = await runtimeUpdateStatus(signal);
  if (!status.updatable || !status.installed?.release || !status.latest?.release) { setSetting(ENGINE_CHECK, ""); return null; }
  const check: EngineCheck = { at: now, installed: status.installed.release, installedAt: status.installed.installed,
    latest: status.latest.release, ...(status.latest.published ? { published: status.latest.published } : {}) };
  setSetting(ENGINE_CHECK, JSON.stringify(check));
  log("info", "runtime.behind", { installed: check.installed, latest: check.latest, installedDaysAgo: Math.round((now - check.installedAt) / 86_400_000) });
  return check;
}

/**
 * Install the newest build even though one is already there.
 *
 * The download, checksum, architecture and `--version` checks are the first install's, unchanged: the new build
 * goes into its own folder and the setting moves to it only once all of that passed, so a failed update leaves
 * the working engine exactly where it was. A llama-server already running keeps its own executable until it is
 * restarted, which is what the caller is told.
 */
export function startRuntimeUpdate() {
  const current = manager();
  if (current.promise) return nativeRuntimeStatus();
  current.state = { phase: "checking", message: "Checking for a newer llama.cpp build", downloaded: 0, total: 0 };
  const controller = new AbortController(); current.controller = controller;
  current.promise = install(controller.signal).finally(() => { current.promise = undefined; current.controller = undefined; });
  void current.promise.catch(() => {});
  return nativeRuntimeStatus();
}

export function ensureLlamaRuntime(signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const current = manager();
  if (!current.promise && existsSync(/* turbopackIgnore: true */ llamaExecutable())) return Promise.resolve(llamaExecutable());
  if (current.promise) {
    if (!signal) return current.promise;
    // A waiting model download can cancel without interrupting independent setup.
    return new Promise((resolveWait,reject) => {
      const abort = () => reject(new Error("Model download cancelled during runtime setup."));
      signal.addEventListener("abort",abort,{once:true});
      current.promise!.then(resolveWait,reject).finally(() => signal.removeEventListener("abort",abort));
    });
  }
  current.state = { phase:"checking",message:"Preparing native llama.cpp",downloaded:0,total:0 };
  const controller = new AbortController(); current.controller = controller;
  const abort = () => controller.abort(); signal?.addEventListener("abort",abort,{once:true});
  current.promise = install(controller.signal).finally(() => { signal?.removeEventListener("abort",abort); current.promise = undefined; current.controller = undefined; });
  return current.promise;
}
export function startRuntimeSetup() { void ensureLlamaRuntime().catch(() => {}); return nativeRuntimeStatus(); }
export function cancelRuntimeSetup() { manager().controller?.abort(); return nativeRuntimeStatus(); }
export async function stopRuntimeSetup() { manager().controller?.abort(); await manager().promise?.catch(() => {}); }
(globalThis as typeof globalThis & { __sparkChatStopRuntime?: () => Promise<void> }).__sparkChatStopRuntime = stopRuntimeSetup;
