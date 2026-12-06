import { execFile, spawn } from "node:child_process";
import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { homedir } from "node:os";
import { logDirectory } from "../platform/log";
import { cleanVllmLog } from "./vllmDiagnostics";
import { usesVllm, vllmSettings } from "./vllmSettings";
import { startVllmMaintenance, updateVllmSettings, vllmEnvironment } from "./vllmRuntime";
import { fetchLatestNightly, isNightlyVersion, nightlyIndex, vllmChannels, type VllmChannel, type VllmNightly } from "./vllmChannels";
import type { VllmSettings } from "./vllmTypes";

/*
 * Updating the vLLM package inside the Python environment Relay already runs (Settings > Local models > Advanced).
 * Python, torch, Triton and the NVIDIA CUDA libraries are never changed: every install is resolved with those pinned
 * to the installed versions, so a vLLM release that needs another torch is refused before anything is installed.
 * FlashInfer belongs to vLLM's stack and may change with it; its precompiled kernels (flashinfer-cubin and the
 * flashinfer-jit-cache wheels) are then reinstalled to match with FlashInfer's own commands. Installs use uv, as
 * FlashInfer's commands do. Each update first saves the environment's package list next to the vLLM log.
 * Nightly builds of vLLM main go into a separate environment next to the release one (lib/models/vllmChannels.ts),
 * created with the same Python and the CUDA build of the release torch; the release environment stays as it is.
 */

export type VllmPackages = { vllm: string | null; torch: string | null; flashinfer: string | null; cubin: string | null; jitCache: boolean };
export type VllmChange = { name: string; from: string | null; to: string | null };
export type VllmEngineJob = { channel: VllmChannel; phase: "updating" | "kernels" | "verifying" | "done" | "failed"; from: string | null; target: string;
  startedAt: string; finishedAt?: string; log: string; error?: string; snapshot?: string; changes?: VllmChange[] };
export type VllmNightlyStatus = { python: string; installed: VllmPackages | null; latest: VllmNightly | null; error?: string; latestError?: string };
/** installed, latest and previous describe the release environment; nightly is null when that is not a virtual environment. */
export type VllmEngineStatus = { channel: VllmChannel; installed: VllmPackages | null; uv: string | null; latest: string | null; previous: string | null;
  job: VllmEngineJob | null; nightly: VllmNightlyStatus | null; error?: string; latestError?: string };

/** Never changed by an update: the CUDA stack the environment was built for. */
export const pinnedPackage = (name: string) => /^(torch|torchvision|torchaudio|torchcodec|triton|nvidia-[a-z0-9.-]+)$/.test(name);
const VERSION = /^\d+(\.\d+){1,3}(\.post\d+)?$/;
const LOG_LIMIT = 48000, INSTALL_TIMEOUT = 30 * 60 * 1000, VERIFY_TIMEOUT = 5 * 60 * 1000;
const normalize = (name: string) => name.toLowerCase().replace(/[_.]+/g, "-");

type Shared = { job: VllmEngineJob | null; latest?: { version: string; at: number }; nightly?: VllmNightly };
const shared = (globalThis as typeof globalThis & { relayVllmEngine?: Shared });
const engine = () => (shared.relayVllmEngine ??= { job: null });
const busy = (job = engine().job) => Boolean(job && !["done", "failed"].includes(job.phase));
/** The configured settings with another environment's Python, for reading or installing into that environment. */
const withPython = (config: VllmSettings, python: string): VllmSettings => ({ ...config, python });
/** Changing the environment in use pauses Load; the other environment can change while a model runs. */
const lockFor = (python: string) => python === vllmSettings().python ? startVllmMaintenance() : () => {};
/** The CUDA build of the release torch (torch 2.14.0+cu132 → cu132), so a nightly environment matches it. */
export const torchBackend = (torch: string | null | undefined) => /\+(cu\d+)$/.exec(torch ?? "")?.[1] ?? "auto";

/** -1, 0 or 1 for two release versions such as 0.33.0 and 0.34.0.post1. */
export function compareVersions(a: string, b: string) {
  const parts = (value: string) => value.split(/[.+]/).map(part => /^post(\d+)$/.test(part) ? Number(part.slice(4)) : Number(part) || 0);
  const left = parts(a), right = parts(b);
  for (let i = 0; i < Math.max(left.length, right.length); i++) if ((left[i] ?? 0) !== (right[i] ?? 0)) return (left[i] ?? 0) < (right[i] ?? 0) ? -1 : 1;
  return 0;
}
export function assertVersion(version: unknown): string {
  if (typeof version !== "string" || !VERSION.test(version)) throw new Error("Choose a released vLLM version such as 0.34.0.");
  return version;
}

/** What an install changes, from uv's " - name==1" and " + name==2" lines (--dry-run included). */
export function parseUvChanges(output: string): VllmChange[] {
  const changes = new Map<string, VllmChange>();
  for (const line of output.split(/\r?\n/)) {
    const match = /^\s*([-+~])\s+([A-Za-z0-9._-]+)==(\S+)/.exec(line); if (!match) continue;
    const name = normalize(match[2]), entry = changes.get(name) ?? { name, from: null, to: null };
    if (match[1] === "-") entry.from = match[3]; else entry.to = match[3];
    changes.set(name, entry);
  }
  return [...changes.values()].filter(change => change.from !== change.to);
}
/** The installed versions of the pinned CUDA stack, as uv constraints. */
export function pinnedConstraints(installed: Record<string, string>) {
  return Object.entries(installed).filter(([name]) => pinnedPackage(name)).map(([name, version]) => `${name}==${version}`).sort().join("\n") + "\n";
}
export function summarizePackages(installed: Record<string, string>): VllmPackages {
  return { vllm: installed.vllm ?? null, torch: installed.torch ?? null, flashinfer: installed["flashinfer-python"] ?? null,
    cubin: installed["flashinfer-cubin"] ?? null, jitCache: Object.keys(installed).some(name => name.startsWith("flashinfer-jit-cache")) };
}

const LIST_PACKAGES = `import json, importlib.metadata as m
print(json.dumps({(d.metadata["Name"] or "").lower().replace("_", "-").replace(".", "-"): d.version for d in m.distributions()}))`;
function installedPackages(config: VllmSettings) {
  return new Promise<Record<string, string>>((resolve, reject) => execFile(config.python, ["-I", "-c", LIST_PACKAGES],
    { env: vllmEnvironment(config), timeout: 30000, maxBuffer: 1024 * 1024, windowsHide: true },
    (error, stdout, stderr) => {
      if (error) return reject(new Error(`Could not read the packages of ${config.python}: ${cleanVllmLog(stderr || error.message).slice(-600)}`));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error("The Python environment did not list its packages.")); }
    }));
}

/** uv next to the environment's Python, on PATH, or in its usual per-user places (installer, cargo, mise shims). */
export function uvCandidates(config: VllmSettings, path = vllmEnvironment(config).PATH || "") {
  const home = homedir();
  return [...new Set([join(dirname(config.python), "uv"), ...path.split(delimiter).filter(Boolean).map(directory => join(directory, "uv")),
    join(home, ".local", "bin", "uv"), join(home, ".cargo", "bin", "uv"), join(home, ".local", "share", "mise", "shims", "uv")])];
}
function findUv(config: VllmSettings) {
  return uvCandidates(config).find(file => { try { accessSync(file, constants.X_OK); return true; } catch { return false; } }) ?? null;
}

async function latestVllm(force: boolean) {
  const cached = engine().latest;
  if (cached && !force && Date.now() - cached.at < 60 * 60 * 1000) return cached.version;
  const response = await fetch("https://pypi.org/pypi/vllm/json", { redirect: "error", signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`PyPI answered ${response.status}.`);
  const version = (await response.json())?.info?.version;
  if (typeof version !== "string" || !VERSION.test(version)) throw new Error("PyPI did not name a released vLLM version.");
  engine().latest = { version, at: Date.now() };
  return version;
}

const stateFile = () => { const directory = logDirectory(); return directory ? join(directory, "vllm-engine.json") : null; };
function previousVersion() {
  try { const file = stateFile(); const saved = file ? JSON.parse(readFileSync(file, "utf8")) : null;
    return typeof saved?.from === "string" && VERSION.test(saved.from) ? saved.from as string : null; } catch { return null; }
}
function remember(job: VllmEngineJob) {
  try { const file = stateFile(); if (file && job.from && job.channel === "release") { mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ from: job.from, to: job.target, phase: job.phase, finishedAt: job.finishedAt }) + "\n", { mode: 0o600 }); } }
  catch { /* The way back is a convenience; the update itself has finished. */ }
}

export async function vllmEngineStatus({ checkLatest = false } = {}): Promise<VllmEngineStatus> {
  if (!usesVllm()) throw new Error("Managed vLLM is available on Linux.");
  const config = vllmSettings(), job = engine().job, channels = vllmChannels(config.python);
  const status: VllmEngineStatus = { channel: channels?.active ?? "release", installed: null, uv: null, latest: engine().latest?.version ?? null,
    previous: previousVersion(), job, nightly: null };
  if (!config.python) return { ...status, error: "Set the Python executable of the vLLM environment first." };
  const release = withPython(config, channels?.release ?? config.python), changing = (channel: VllmChannel) => busy(job) && job?.channel === channel;
  status.uv = findUv(release);
  if (!changing("release")) {
    try { status.installed = summarizePackages(await installedPackages(release)); } catch (error) { status.error = (error as Error).message; }
  }
  if (channels) {
    const nightly: VllmNightlyStatus = status.nightly = { python: channels.nightly, installed: null, latest: engine().nightly ?? null };
    if (!changing("nightly") && existsSync(channels.nightly)) {
      try { nightly.installed = summarizePackages(await installedPackages(withPython(config, channels.nightly))); }
      catch (error) { nightly.error = (error as Error).message; }
    }
  }
  if (checkLatest) {
    try { status.latest = await latestVllm(true); } catch (error) { status.latestError = `Could not check PyPI: ${(error as Error).message}`; }
    if (status.nightly) {
      try { status.nightly.latest = engine().nightly = await fetchLatestNightly(); }
      catch (error) { status.nightly.latestError = `Could not check the vLLM nightly builds: ${(error as Error).message}`; }
    }
  }
  return status;
}

type Run = { code: number | null; output: string };
function run(command: string, args: string[], env: NodeJS.ProcessEnv, timeout: number, onOutput?: (text: string) => void) {
  return new Promise<Run>(resolve => {
    let output = "";
    const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, timeout });
    const collect = (chunk: Buffer) => { const text = cleanVllmLog(chunk.toString("utf8")); output = (output + text).slice(-LOG_LIMIT); onOutput?.(text); };
    child.stdout.on("data", collect); child.stderr.on("data", collect);
    child.on("error", error => resolve({ code: null, output: `${output}\n${error.message}` }));
    child.on("close", code => resolve({ code, output }));
  });
}
type Prepared = { config: VllmSettings; uv: string; installed: Record<string, string>; directory: string; env: NodeJS.ProcessEnv; install: string[] };
/** uv, the package list, the log directory and the command environment of the environment python belongs to. */
async function environment(python: string, packages: Record<string, string> | null = null) {
  const settings = vllmSettings();
  if (!settings.python) throw new Error("Set the Python executable of the vLLM environment first.");
  const release = withPython(settings, vllmChannels(settings.python)?.release ?? settings.python), uv = findUv(release);
  if (!uv) throw new Error(`Relay updates vLLM with uv and did not find it (looked in ${uvCandidates(release).slice(-3).join(", ")} and on PATH).`
    + " Install uv, then check again.");
  const config = withPython(settings, python), installed = packages ?? await installedPackages(config);
  const directory = logDirectory() ?? dirname(python);
  mkdirSync(directory, { recursive: true });
  const env = vllmEnvironment(config); env.PATH = [dirname(uv), env.PATH].filter(Boolean).join(delimiter); env.UV_NO_PROGRESS = "1";
  return { config, uv, installed, directory, env };
}
/** A release update always goes to the release environment, also while the nightly one is in use. */
async function prepare(version: string): Promise<Prepared> {
  const settings = vllmSettings(), prepared = await environment(vllmChannels(settings.python)?.release ?? settings.python);
  if (!prepared.installed.vllm) throw new Error("vLLM is not installed in this Python environment.");
  const constraints = join(prepared.directory, "vllm-update-constraints.txt");
  writeFileSync(constraints, pinnedConstraints(prepared.installed), { mode: 0o600 });
  return { ...prepared, install: ["pip", "install", "--python", prepared.config.python, "--constraints", constraints, `vllm==${assertVersion(version)}`] };
}
const refusal = (output: string) => `${output.trim().split(/\r?\n/).slice(-6).join("\n")}\n\nRelay keeps torch, Triton and the NVIDIA CUDA libraries`
  + " as they are installed. If this vLLM version needs other ones, update the environment by hand.";

/** A dry run: which packages installing this vLLM version would change. Nothing is installed. */
export async function planVllmUpdate(version: unknown) {
  const target = assertVersion(version), { uv, installed, env, install } = await prepare(target);
  if (installed.vllm === target) return { from: installed.vllm, target, changes: [] as VllmChange[] };
  const result = await run(uv, [...install.slice(0, 2), "--dry-run", ...install.slice(2)], env, 3 * 60 * 1000);
  if (result.code !== 0) throw new Error(`vLLM ${target} cannot be installed in this environment:\n${refusal(result.output)}`);
  const changes = parseUvChanges(result.output);
  if (changes.some(change => pinnedPackage(change.name))) throw new Error(`vLLM ${target} would change the CUDA stack.\n${refusal(result.output)}`);
  return { from: installed.vllm, target, changes };
}

/** Starts the update and returns at once; vllmEngineStatus reports its progress. */
export async function startVllmUpdate(version: unknown) {
  const target = assertVersion(version);
  if (busy()) throw new Error("A vLLM update is already in progress.");
  const settings = vllmSettings(), release = lockFor(vllmChannels(settings.python)?.release ?? settings.python);
  let prepared: Prepared;
  try { prepared = await prepare(target); } catch (error) { release(); throw error; }
  const job: VllmEngineJob = { channel: "release", phase: "updating", from: prepared.installed.vllm, target, startedAt: new Date().toISOString(), log: "" };
  engine().job = job;
  void updateSteps(job, prepared, prepared.installed).finally(release);
  return job;
}

/**
 * Installs the newest nightly build of vLLM main into the nightly environment, creating it first with the release
 * environment's Python. version is the build the user reviewed; a newer one in the index means checking again.
 */
export async function startVllmNightly(version: unknown) {
  if (!isNightlyVersion(version)) throw new Error("Choose a vLLM nightly build such as 0.35.0rc1.dev351+g66fd3b409.");
  if (busy()) throw new Error("A vLLM update is already in progress.");
  const channels = vllmChannels(vllmSettings().python);
  if (!channels) throw new Error("A nightly vLLM needs the release vLLM in a Python virtual environment (a folder with pyvenv.cfg).");
  const latest = engine().nightly = await fetchLatestNightly();
  if (latest.version !== version) throw new Error(`The newest vLLM nightly is now ${latest.version}. Check for updates and review it again.`);
  const releasePackages = await installedPackages(withPython(vllmSettings(), channels.release));
  const fresh = !existsSync(channels.nightly), release = lockFor(channels.nightly);
  let prepared: Prepared;
  try {
    const base = await environment(channels.nightly, fresh ? {} : null);
    prepared = { ...base, install: ["pip", "install", "--python", channels.nightly, `--torch-backend=${torchBackend(releasePackages.torch)}`,
      "--prerelease=allow", "--extra-index-url", nightlyIndex(latest.commit), `vllm==${latest.version}`] };
  } catch (error) { release(); throw error; }
  const job: VllmEngineJob = { channel: "nightly", phase: "updating", from: prepared.installed.vllm ?? null, target: latest.version,
    startedAt: new Date().toISOString(), log: "" };
  engine().job = job;
  const create = fresh ? ["venv", "--python", channels.release, dirname(dirname(channels.nightly))] : null;
  void updateSteps(job, prepared, releasePackages, create).finally(release);
  return job;
}

/** Points Settings at the release or the nightly environment. The model must be stopped, as for any launch setting. */
export function switchVllmChannel(channel: unknown) {
  if (channel !== "release" && channel !== "nightly") throw new Error("Choose release or nightly.");
  if (busy()) throw new Error("Wait until the vLLM update has finished.");
  const settings = vllmSettings(), channels = vllmChannels(settings.python);
  if (!channels) throw new Error("A nightly vLLM needs the release vLLM in a Python virtual environment (a folder with pyvenv.cfg).");
  if (channel === "nightly" && !existsSync(channels.nightly)) throw new Error("Install the nightly vLLM first.");
  return updateVllmSettings(withPython(settings, channels[channel]));
}

/** kernelsLike: whose FlashInfer kernels to match (the release environment's for a new nightly one). create: uv venv first. */
async function updateSteps(job: VllmEngineJob, { config, uv, installed, directory, env, install }: Prepared, kernelsLike: Record<string, string>,
  create: string[] | null = null) {
  const note = (text: string) => { job.log = (job.log + text).slice(-LOG_LIMIT); };
  const step = async (label: string, command: string, args: string[], timeout = INSTALL_TIMEOUT) => {
    note(`\n$ ${label}\n`); const result = await run(command, args, env, timeout, note);
    if (result.code !== 0) throw new Error(`${label} failed (${result.code === null ? "did not finish" : `exit ${result.code}`}).`);
    return result.output;
  };
  try {
    if (create) await step("Create the nightly environment", uv, create, 5 * 60 * 1000);
    else {
      const freeze = await run(uv, ["pip", "freeze", "--python", config.python], env, 60000);
      if (freeze.code === 0) { job.snapshot = join(directory, `vllm-packages-before-${job.startedAt.replace(/[:.]/g, "-")}.txt`);
        writeFileSync(job.snapshot, freeze.output, { mode: 0o600 }); note(`Package list before the update: ${job.snapshot}\n`); }
    }
    job.changes = parseUvChanges(await step(`Install vLLM ${job.target}`, uv, install));
    const after = await installedPackages(config);
    if (after.vllm !== job.target) throw new Error(`The environment reports vLLM ${after.vllm ?? "missing"} after installing ${job.target}.`);
    if (after["flashinfer-python"] && after["flashinfer-python"] !== installed["flashinfer-python"]) {
      job.phase = "kernels";
      const flashinfer = (command: string): [string, string[]] => [config.python, ["-I", "-m", "flashinfer", command]];
      if (kernelsLike["flashinfer-cubin"]) await step("Install matching FlashInfer cubin", ...flashinfer("install-cubin-wheel"));
      if (summarizePackages(kernelsLike).jitCache) await step("Install matching FlashInfer JIT cache", ...flashinfer("install-jit-cache-wheel"));
    }
    job.phase = "verifying";
    const imported = (await step("Import vLLM", config.python, ["-I", "-c", "import vllm; print('vLLM', vllm.__version__)"], VERIFY_TIMEOUT)).trim();
    if (!imported.includes(job.target)) throw new Error(`vLLM imported, but not as version ${job.target}.`);
    job.phase = "done";
  } catch (error) {
    job.phase = "failed";
    job.error = `${(error as Error).message} The environment may be partly updated.${job.snapshot ? ` Its previous package list is in ${job.snapshot}.` : ""}`;
  } finally { job.finishedAt = new Date().toISOString(); remember(job); }
}
