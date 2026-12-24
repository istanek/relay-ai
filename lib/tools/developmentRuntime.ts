import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, renameSync, statfsSync, writeFileSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import { agentHome } from "../memory/agentMemory";
import { commandEnvironment } from "../security/commandEnvironment";
import { setSetting } from "../storage/db";
import { assertNativePE, extractRuntimeZip, nativeArchitecture, saveVerifiedRuntime } from "../models/nativeRuntime";
import { removeTreeSync } from "../platform/removeTree";
import { developmentEnvironment, findDevelopmentExecutable, findNpmCli, managedExecutable, type DevelopmentRuntime } from "./runtimePaths";
import { resolveInside, startWorkspaceCommand } from "./workspace";
import { assertOperationMayCommit, operationEffects, settledOperationFailure, withOperationEffects } from "./operationEffects";

// Curated official full distributions (not Python's embeddable distribution).
// Sources: python.org/ftp/python/3.13.15/windows-3.13.15.json and
// nodejs.org/dist/v22.23.2/SHASUMS256.txt. Pinning makes approvals reproducible.
const releases = {
  python: { version: "3.13.15", hashes: { arm64: "b17017eb390de122e7acfcea0b2f28e3b0f39ba0dc6e46c6fd5fa004fd545875", x64: "6479223746cdfb79d25865110d6f524ac98de081324e119af1dc3ae36bddc7a5" } },
  node: { version: "22.23.2", hashes: { arm64: "fec025a6da31757e3b6af84c5a1628e9d38442ca99a2161091d78f2fcfa35ef3", x64: "1177b4137ba5adaa56354ae40f1080c7450e8ae09cecb47da459d1c52ac99f97" } },
};
type Job = { controller: AbortController; promise: Promise<string> };
const shared = globalThis as typeof globalThis & { sparkDevelopmentJobs?: Map<string, Job> };
const jobs = () => shared.sparkDevelopmentJobs ??= new Map();
export function developmentHome() { const home = agentHome(); if (!home) throw new Error("Agent storage is not configured."); return join(home, "runtimes", "development"); }
export function developmentRelease(runtime: DevelopmentRuntime, arch = nativeArchitecture()) {
  if (!(runtime in releases) || !["arm64", "x64"].includes(arch)) throw new Error("Automatic setup supports Python and Node.js on Windows ARM64/x64.");
  const release = releases[runtime], version = release.version;
  const filename = runtime === "python" ? `python-${version}-${arch === "x64" ? "amd64" : arch}.zip` : `node-v${version}-win-${arch}.zip`;
  return { runtime, version, arch, filename, url: runtime === "python" ? `https://www.python.org/ftp/python/${version}/${filename}` : `https://nodejs.org/dist/v${version}/${filename}`, digest: `sha256:${release.hashes[arch as "arm64" | "x64"]}` };
}
export function developmentPlan(runtime: DevelopmentRuntime, root: string) {
  const current = findDevelopmentExecutable(runtime);
  return { runtime, existingExecutable: current, installIfMissing: process.platform === "win32" && ["arm64", "x64"].includes(nativeArchitecture()) ? developmentRelease(runtime) : null,
    destination: agentHome() ? developmentHome() : null, projectEnvironment: runtime === "python" ? join(root, ".venv") : null,
    actions: "Verify the existing runtime; if unavailable, install a verified official portable package. Python also prepares .venv with pip. Project dependencies require separate commands. No global PATH or registry changes." };
}
export function developmentStatus() {
  return { automatic: process.platform === "win32" && ["arm64", "x64"].includes(nativeArchitecture()), arch: nativeArchitecture(),
    runtimes: (["python", "node"] as const).map(runtime => ({ runtime, path: findDevelopmentExecutable(runtime), managed: Boolean(managedExecutable(runtime)), installing: jobs().has(runtime), version: releases[runtime].version })) };
}
export async function runDevelopmentHelper(exe: string, args: string[], signal: AbortSignal, root?: string, timeout = 120000, environment?: NodeJS.ProcessEnv): Promise<string> {
  assertOperationMayCommit(signal);
    const env = environment ? { ...environment } : root ? developmentEnvironment(root) : commandEnvironment();
    // App-host variables must not turn a downloaded Node executable into Electron.
    delete env.ELECTRON_RUN_AS_NODE; delete env.PYTHONHOME; delete env.PYTHONPATH;
    const result = await startWorkspaceCommand("Runtime preparation", timeout, root ?? process.cwd(), signal, { environment: env, program: { executable: exe, args } });
    const output = `${result.stdout}${result.stderr}`.slice(-8192);
    if (signal.aborted || result.timedOut || result.exitCode !== 0 || result.terminationError) {
      const failure = signal.aborted ? signal.reason : new Error(result.terminationError || (result.timedOut ? "Runtime preparation timed out." : `Runtime check failed: ${output.slice(-1600)}`));
      throw withOperationEffects(failure, { dispatch: "not_dispatched", localExecutionSettled: !result.terminationError, localWriteStarted: true });
    }
    return output.trim();
}
const run = runDevelopmentHelper;
// The assertion carries its own words: without them a Python that is too old fails with the bare line "AssertionError".
const PYTHON_CHECK = "import sys,venv,ensurepip; assert sys.version_info >= (3,10), 'Python 3.10 or newer is required'; print(sys.version.split()[0])";
async function verify(runtime: DevelopmentRuntime, exe: string, signal: AbortSignal) {
  if (runtime === "python") return run(exe, ["-I", "-c", PYTHON_CHECK], signal);
  const version = await run(exe, ["--version"], signal);
  const parsed = version.match(/^v(\d+)\.(\d+)/);
  if (!parsed || Number(parsed[1]) < 22 || (Number(parsed[1]) === 22 && Number(parsed[2]) < 20)) throw new Error("Node.js 22.20 or newer is required.");
  const npm = findNpmCli(exe);
  if (!npm) throw new Error("npm was not found with this Node.js installation.");
  await run(exe, [npm, "--version"], signal);
  return version;
}
/** The version of a Python that did not pass the check, when it runs at all; empty when it does not. */
async function runsAtAll(exe: string, signal: AbortSignal): Promise<string> {
  try { return /^\d+\.\d+\S*$/.exec(await run(exe, ["-I", "-c", "import sys; print(sys.version.split()[0])"], signal))?.[0] ?? ""; }
  catch (error) { if (operationEffects(error)?.localExecutionSettled === false) throw error; signal.throwIfAborted(); return ""; }
}
const RUNTIME_NAME = { python: "Python", node: "Node.js" };
const CHECK_ASKS = { python: "Python 3.10 or newer with the venv and ensurepip modules", node: "Node.js 22.20 or newer with npm" };
/** What a failed check said, in one line: the last line of its output is the error's own. Without the helper's own
 * words before it (runDevelopmentHelper), which say only that the check failed. */
function lastLine(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).replace(/^Runtime check failed:\s*/, "");
  return text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).at(-1)?.slice(0, 300) ?? "";
}
/**
 * Where no runtime can be downloaded: what was found, and why it will not do. Until 2026-12-20 the reason of a failed
 * check was dropped, so a Linux container with a python3 that lacked a module was told what a computer with no Python
 * is told, to configure an installation (Terminal-Bench, bn-fit-modify). `runs` is the version of a Python that failed
 * the check and still runs scripts: Debian leaves ensurepip out, and only an environment needs it.
 */
export function noRuntime(runtime: DevelopmentRuntime, found: string | null, failure: string, runs = ""): string {
  const windowsOnly = "Automatic runtime download currently supports Windows only. Configure a working Python/Node installation.";
  if (!found) return `No ${RUNTIME_NAME[runtime]} was found on PATH. ${windowsOnly}`;
  const said = failure.replace(/[.:\s]+$/, "") ? `The check said: ${failure.replace(/[.\s]+$/, "")}.` : "The check gave no output.";
  return `${RUNTIME_NAME[runtime]} was found at ${found} but did not pass the check, which asks for ${CHECK_ASKS[runtime]}. ${said}`
    + " Automatic runtime download supports Windows only, so nothing was installed and no environment was prepared."
    + (runs && found ? ` This Python itself works (${runs}): run scripts with ${basename(found)}. Only a .venv with pip could not be made.` : "");
}
async function install(runtime: DevelopmentRuntime, signal: AbortSignal): Promise<string> {
  const existing = findDevelopmentExecutable(runtime);
  let failure = "";
  if (existing) {
    try { await verify(runtime, existing, signal); return existing; }
    catch (error) { if (operationEffects(error)?.localExecutionSettled === false) throw error; signal.throwIfAborted(); failure = lastLine(error); }
  }
  if (process.platform !== "win32") throw new Error(noRuntime(runtime, existing, failure, runtime === "python" && existing ? await runsAtAll(existing, signal) : ""));
  const release = developmentRelease(runtime), home = developmentHome();
  mkdirSync(home, { recursive: true });
  if (statfsSync(home).bavail * statfsSync(home).bsize < 1024 ** 3) throw new Error("Runtime setup needs at least 1 GiB free disk space.");
  const stage = join(home, `.install-${randomUUID()}`), content = join(stage, "content"), archive = join(stage, release.filename);
  mkdirSync(content, { recursive: true });
  try {
    const response = await fetch(release.url, { redirect: "error", signal, headers: { "accept-encoding": "identity" } });
    const size = Number(response.headers.get("content-length"));
    if (!response.ok || !Number.isSafeInteger(size) || size < 1 || size > 256 * 1024 ** 2) { await response.body?.cancel(); throw new Error(`Official ${runtime} download is unavailable or has an invalid size (HTTP ${response.status}).`); }
    await saveVerifiedRuntime(response, archive, { size, digest: release.digest }, signal, () => {});
    await extractRuntimeZip(archive, content, signal);
    const source = runtime === "python" ? content : join(content, `node-v${release.version}-win-${release.arch}`);
    const exe = join(source, `${runtime}.exe`); assertNativePE(exe, release.arch);
    await verify(runtime, exe, signal); signal.throwIfAborted();
    const destination = join(home, `${runtime}-${release.version}-${release.arch}-${randomUUID().slice(0, 8)}`);
    assertOperationMayCommit(signal);
    writeFileSync(join(source, "spark-runtime.json"), JSON.stringify({ ...release, installed: Date.now() }));
    renameSync(source, destination);
    const installed = join(destination, `${runtime}.exe`); setSetting(`development.${runtime}`, installed); return installed;
  } finally {
    if (resolve(stage).startsWith(resolve(home) + sep) && /^\.install-[a-f0-9-]+$/.test(stage.slice(stage.lastIndexOf(sep) + 1)) && existsSync(stage) && !lstatSync(stage).isSymbolicLink()) {
      try { removeTreeSync(stage, { force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* Locked staging files remain for later cleanup. */ }
    }
  }
}
async function exclusive(key: string, signal: AbortSignal, action: (signal: AbortSignal) => Promise<string>) {
  signal.throwIfAborted();
  while (jobs().has(key)) {
    const pending = jobs().get(key)!;
    await new Promise<void>((done, reject) => {
      const abort = () => reject(signal.reason); signal.addEventListener("abort", abort, { once: true });
      pending.promise.then(() => done(), () => done()).finally(() => signal.removeEventListener("abort", abort));
    });
    signal.throwIfAborted();
  }
  signal.throwIfAborted();
  const controller = new AbortController(), combined = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(600000)]);
  const promise = action(combined).finally(() => jobs().delete(key)); jobs().set(key, { promise, controller }); return promise;
}
export async function ensureDevelopmentRuntime(runtime: DevelopmentRuntime, root: string, signal = new AbortController().signal) {
  try {
  signal.throwIfAborted();
  if (!["python", "node"].includes(runtime)) throw new Error("Unsupported development runtime.");
  const exe = await exclusive(runtime, signal, current => install(runtime, current));
  let environment: string | null = null;
  if (runtime === "python") environment = await exclusive(`venv:${resolve(root).toLowerCase()}`, signal, async current => {
    const path = resolveInside(".venv", root), python = join(path, process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
    if (existsSync(path)) {
      if (!existsSync(join(path, "pyvenv.cfg")) || !existsSync(python)) throw new Error("The existing .venv is incomplete. It was preserved; repair or rename it before retrying.");
    } else { assertOperationMayCommit(current); mkdirSync(path); await run(exe, ["-I", "-m", "venv", path], current, root); }
    await run(python, ["-I", "-m", "pip", "--version"], current, root);
    return path;
  });
  return { runtime, executable: exe, environment, ready: true, next: runtime === "python" ? "run_command now uses the project's .venv. Install required dependencies with python -m pip install ...; then run and verify the task." : "run_command can use node and npm.cmd on Windows. Install dependencies in the project, then build/test. Global tools and system installers are separate actions." };
  } catch (error) { throw operationEffects(error) ? error : settledOperationFailure(error); }
}
export const developmentInstructions = () => process.platform !== "win32"
  ? "For Python or Node.js coding tasks, use ensure_runtime to verify an existing installation and prepare Python .venv. Automatic runtime downloads are unavailable on this platform. Use python -m pip or npm as appropriate, respecting approval mode. Report missing tools instead of assuming they were installed."
  : "For coding tasks requiring Python or Node.js, call ensure_runtime first. It verifies/reuses installed tools or downloads an official portable Windows runtime, and prepares Python .venv. Subsequent run_command calls use managed runtimes and the project .venv automatically. Install task-specific packages with python -m pip or npm.cmd, respecting approval mode. Never assume setup or package installation succeeded; inspect its result. Other tools/compilers/system installers are not automatically provisioned; report missing compatibility/admin requirements accurately.";
(globalThis as typeof globalThis & { __sparkChatStopDevelopment?: () => Promise<void> }).__sparkChatStopDevelopment = async () => { const active = [...jobs().values()]; for (const job of active) job.controller.abort(); await Promise.allSettled(active.map(job => job.promise)); };
