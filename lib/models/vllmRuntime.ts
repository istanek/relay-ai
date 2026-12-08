import { spawn, execFile, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { basename, dirname, delimiter } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { db, getSetting, setSetting } from "../storage/db";
import { commandEnvironment } from "../security/commandEnvironment";
import { ensureLocalModelConnection } from "./localModelConnection";
import { cleanVllmLog, readVllmDiagnostic, readVllmLog, recordVllmDiagnostic, vllmLogStream, type VllmDiagnostic } from "./vllmDiagnostics";
import { saveConfigValues } from "../security/credentials";
import { envKey } from "./provider";
import { minimumLocalWindow } from "./localWindowMinimum";
import { usesVllm, vllmSettings, saveVllmSettings, vllmBaseUrl } from "./vllmSettings";
import type { VllmModel, VllmSettings } from "./vllmTypes";
import type { LocalServerState } from "./localModels";
import { vllmLibraryEntry, vllmLibraryModels, withRecommendedParsers } from "./vllmLibrary";

type Runtime = { child?: ChildProcess; pid: number | null; generation: number; loading: string | null; error: string | null; logs: string; compilerError?: string;
  operation?: Promise<LocalServerState>; stopping?: Promise<{ stopped: boolean; reason?: string }>; controller?: AbortController;
  launch?: { model: VllmModel; settings: VllmSettings }; restored?: boolean; restoring?: boolean; maintenance?: boolean };
const globals = globalThis as typeof globalThis & { relayVllm?: Runtime };
const state = () => {
  if (!globals.relayVllm) {
    const previous = readVllmDiagnostic();
    // Persist diagnostics, never process ownership or a stale "running" state.
    globals.relayVllm = { pid: null, generation: 0, loading: null, logs: '',
      error: previous?.phase === 'failed' && previous.error ? `Previous vLLM failure (${previous.updatedAt}): ${previous.error}` : null };
  }
  return globals.relayVllm;
};
export function vllmChanging(baseUrl?: string) {
  if (!usesVllm()) return false;
  const current = state();
  if (baseUrl) { const url = new URL(baseUrl); if (!["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || Number(url.port) !== vllmSettings().port) return false; }
  return Boolean(current.operation || current.stopping || current.maintenance);
}
export function assertVllmIdle() {
  if (db().prepare("SELECT id FROM runs WHERE status='running' LIMIT 1").get()) throw new Error("Wait for running agents to finish before changing the local model.");
}
/**
 * Reserve the vLLM environment while its packages change (lib/models/vllmEngine.ts): no Load, launch-settings change
 * or startup restore until the returned release runs. Refused while a managed model runs, loads or stops.
 */
export function startVllmMaintenance() {
  assertVllmIdle();
  const current = state();
  if (current.maintenance) throw new Error("A vLLM update is already in progress.");
  if (current.pid || vllmChanging()) throw new Error("Stop the managed model before updating vLLM.");
  current.maintenance = true;
  return () => { current.maintenance = false; };
}
export function updateVllmSettings(input: unknown) {
  assertVllmIdle();
  if (state().maintenance) throw new Error("vLLM is being updated. Change its settings when the update has finished.");
  if (state().pid || vllmChanging()) throw new Error("Stop the managed model before changing its launch settings.");
  return saveVllmSettings(input);
}
export function vllmLog() { const current = state(); return current.logs || (current.loading ? '' : readVllmLog()); }
function errorText(error: unknown) { return cleanVllmLog(error instanceof Error ? error.message : String(error)).slice(-2500); }
function fail(error: unknown, details: Pick<VllmDiagnostic, 'exitCode' | 'signal'> = {}) {
  const current = state(); current.error = errorText(error);
  recordVllmDiagnostic('failed', { model: current.launch?.model.name, error: current.error, ...details });
}
async function probe(signal?: AbortSignal) {
  try {
    const response = await fetch(`${vllmBaseUrl()}/models`, { redirect: "error", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(2000)]) : AbortSignal.timeout(2000) });
    if (!response.ok) { await response.body?.cancel(); return { occupied: true, model: null }; }
    const data = await response.json(); const entry = data?.data?.[0];
    return { occupied: true, model: typeof entry?.id === "string" ? entry.id : null,
      context: Number.isSafeInteger(entry?.max_model_len) ? entry.max_model_len as number : undefined };
  } catch { return { occupied: false, model: null }; }
}
export async function vllmServerState(): Promise<LocalServerState> {
  const current = state(), config = vllmSettings(), result = await probe();
  return { runtime: "vllm", running: Boolean(result.model) && !current.loading && !current.stopping, occupied: result.occupied,
    ours: Boolean(current.pid), pid: current.pid, port: config.port, model: result.model, baseUrl: vllmBaseUrl(), loading: current.loading,
    error: current.error, restoring: Boolean(current.restoring), ...(result.context ? { contextTokens: result.context } : {}),
    ...(current.launch && current.pid ? { slots: current.launch.settings.maxSequences, launchedContext: current.launch.settings.contextTokens,
      ...(current.launch.model.textOnly ? { supportsImages: false } : {}) } : {}) };
}
export function vllmArgs(config: VllmSettings, model: VllmModel) {
  return ["-m", "vllm.entrypoints.cli.main", "serve", model.source, "--served-model-name", model.name,
    "--host", "127.0.0.1", "--port", String(config.port), "--max-model-len", String(config.contextTokens),
    "--gpu-memory-utilization", String(config.gpuMemoryUtilization), "--max-num-seqs", String(config.maxSequences),
    "--max-num-batched-tokens", String(config.batchTokens), "--seed", "0", "--disable-log-requests",
    ...(model.toolParser ? ["--enable-auto-tool-choice", "--tool-call-parser", model.toolParser] : []),
    ...(model.reasoningParser ? ["--reasoning-parser", model.reasoningParser] : []),
    ...(model.textOnly ? ["--limit-mm-per-prompt", '{"image":0,"video":0}'] : []),
    ...(config.disableAutotune ? ["--disable-flashinfer-autotune"] : [])];
}
// The supervisor shares a new process group with vLLM. It also cleans up after
// an abrupt Electron exit, without persisting or ever adopting a foreign PID.
const supervisor = `import os, signal, subprocess, sys, time
parent = int(sys.argv[1])
stopping = False
def stop(signum, frame):
    global stopping
    stopping = True
signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)
child = subprocess.Popen([sys.executable, *sys.argv[2:]])
try:
    while child.poll() is None and not stopping and os.getppid() == parent:
        time.sleep(0.25)
finally:
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    os.killpg(os.getpgrp(), signal.SIGTERM)
    try:
        code = child.wait(timeout=5)
    except subprocess.TimeoutExpired:
        os.killpg(os.getpgrp(), signal.SIGKILL)
        code = 1
sys.exit(code if code >= 0 else 1)
`;
export function vllmEnvironment(config: VllmSettings) {
  const env = commandEnvironment();
  env.HF_HOME = config.cacheDirectory; env.HF_HUB_DISABLE_IMPLICIT_TOKEN = "1"; env.HF_HUB_DISABLE_TELEMETRY = "1";
  env.VLLM_NO_USAGE_STATS = "1"; env.DO_NOT_TRACK = "1"; env.MAX_JOBS = "4";
  env.VLLM_LOGGING_LEVEL = "INFO";
  // Tokens, proxies and custom code are not launch arguments or diagnostic output.
  delete env.HF_TOKEN; delete env.HUGGING_FACE_HUB_TOKEN;
  env.PATH = [config.cudaHome ? `${config.cudaHome}/bin` : "", dirname(config.python), env.PATH || ""].filter(Boolean).join(delimiter);
  if (config.cudaHome) env.CUDA_HOME = config.cudaHome;
  // Torch uses CC/CXX; FlashInfer's direct nvcc calls respect NVCC_CCBIN.
  // Never relax CUDA's compiler checks or change the machine-wide toolchain.
  if (config.cCompiler && config.cxxCompiler) {
    env.CC = config.cCompiler; env.CXX = config.cxxCompiler; env.NVCC_CCBIN = config.cxxCompiler;
  }
  return env;
}
function runtimeCheck(config: VllmSettings, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => execFile(config.python,
    ["-c", "import importlib.util; assert importlib.util.find_spec('vllm'), 'vLLM is not installed in this Python environment'"],
    { env: vllmEnvironment(config), timeout: 15000, signal, maxBuffer: 8192, windowsHide: true },
    (error, _out, stderr) => error ? reject(new Error(`vLLM runtime could not start: ${stderr || error.message}`)) : resolve()));
}
async function assertPortFree(port: number) {
  await new Promise<void>((resolve, reject) => {
    const server = createServer(); server.once("error", () => reject(new Error(`Port ${port} is already in use. Stop that external server before loading a managed model.`)));
    server.listen(port, "127.0.0.1", () => server.close(error => error ? reject(error) : resolve()));
  });
}
export function stopVllm({ preserveSelection = false }: { preserveSelection?: boolean } = {}): Promise<{ stopped: boolean; reason?: string }> {
  const current = state();
  if (!preserveSelection) { setSetting("models.vllm.lastModel", ""); current.error = null;
    if (!current.pid) recordVllmDiagnostic('stopped'); }
  current.generation++; current.controller?.abort(); current.loading = null;
  if (current.stopping) return current.stopping;
  const child = current.child, pid = current.pid;
  if (!child || !pid) return Promise.resolve({ stopped: false, reason: "No vLLM server started by this Relay instance is running." });
  current.stopping = (async () => {
    child.kill("SIGTERM");
    // The child emits close only after its inherited log pipes are closed too.
    const closed = new Promise<boolean>(resolve => { if (current.pid !== pid) resolve(true); else child.once("close", () => resolve(true)); });
    let stopped = await Promise.race([closed, delay(6500).then(() => false)]);
    if (!stopped) { try { process.kill(-pid, "SIGKILL"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
      stopped = await Promise.race([closed, delay(2000).then(() => false)]); }
    if (!stopped) throw new Error("vLLM has not stopped yet. A replacement will not be started.");
    if (current.pid === pid) { current.pid = null; current.child = undefined; }
    recordVllmDiagnostic('stopped', { model: current.launch?.model.name });
    return { stopped: true };
  })().finally(() => { current.stopping = undefined; });
  return current.stopping;
}
export function loadVllm(id: string): Promise<LocalServerState> {
  if (!usesVllm()) throw new Error("Managed vLLM is available on Linux.");
  assertVllmIdle();
  const current = state(), config = vllmSettings();
  if (current.maintenance) throw new Error("vLLM is being updated. Load the model when the update has finished.");
  if (vllmChanging()) throw new Error("A vLLM model change is already in progress.");
  let model = config.models.find(m => m.id === id || m.source === id);
  if (!model) {
    model = vllmLibraryEntry(id);
    if (config.models.some(m => m.name === model!.name)) model.name += '-' + model.id.slice(-6);
    config.models.push(model); saveVllmSettings(config);
  }
  const recommended = withRecommendedParsers(config, model.id);
  if (recommended) { saveVllmSettings(recommended); model = recommended.models.find(m => m.id === model!.id)!; }
  if (!config.python) throw new Error("Set the Python executable for an installed vLLM environment in Advanced.");
  const minimum = minimumLocalWindow();
  if (config.contextTokens < minimum) throw new Error(`This agent's tools need a context window of at least ${minimum} tokens. Increase it in Advanced.`);
  // Reserve before any async preflight so chats and concurrent Loads cannot race it.
  const controller = new AbortController(); current.controller = controller;
  current.error = null; current.compilerError = undefined; current.loading = model.name;
  let generation = current.generation;
  const check = () => { if (generation !== current.generation || controller.signal.aborted) throw new Error("Model loading cancelled."); assertVllmIdle(); };
  const work = async () => {
    try {
      await runtimeCheck(config, controller.signal); check();
      if (current.pid) {
        // Stop invalidates the old launch; preserve this new request's controller.
        current.controller = undefined; await stopVllm({ preserveSelection: true }); generation++; current.controller = controller; check();
        current.loading = model.name;
      }
      await assertPortFree(config.port); check();
      setSetting("models.vllm.lastModel", ""); current.logs = ""; current.compilerError = undefined;
      recordVllmDiagnostic('starting', { model: model.name });
      const child = spawn(config.python, ["-c", supervisor, String(process.pid), ...vllmArgs(config, model)],
        { env: vllmEnvironment(config), cwd: dirname(config.python), detached: true, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      current.child = child; current.pid = child.pid ?? null; current.launch = { model, settings: config };
      const collect = (line: string) => { if (current.child === child) {
        current.logs = (current.logs + line).slice(-16000);
        // Keep this actionable cause even when a long nvcc traceback evicts it
        // from the UI tail. The full bounded log remains available on disk.
        if (/unsupported (?:GNU|clang) version/i.test(line)) current.compilerError = line.trim().slice(0, 500);
      } };
      const stdout = vllmLogStream(collect), stderr = vllmLogStream(collect);
      child.stdout?.on('data', stdout.write); child.stderr?.on('data', stderr.write);
      child.on("error", error => { if (generation === current.generation) fail(error); });
      child.on("close", (code, signal) => {
        stdout.end(); stderr.end();
        if (current.child !== child) return;
        current.pid = null; current.child = undefined;
        if (generation === current.generation) { current.loading = null;
          const cause = current.compilerError ? `CUDA rejected the host compiler: ${current.compilerError} Choose a supported C and C++ compiler in Advanced. ` : '';
          fail(`vLLM stopped (${signal ? `signal ${signal}` : `exit ${code}`}). ${cause}${current.logs.slice(-1800)}`, { exitCode: code, signal }); }
      });
      const deadline = Date.now() + 30 * 60 * 1000;
      while (Date.now() < deadline) {
        check();
        if (!current.pid) throw new Error(current.error || "vLLM exited before the model was ready.");
        const ready = await probe(controller.signal); check();
        if (ready.model === model.name) {
          current.loading = null;
          const connection = ensureLocalModelConnection(vllmBaseUrl(), "vllm");
          saveConfigValues({ [envKey(connection.id, "CONTEXT_TOKENS")]: String(ready.context || config.contextTokens) });
          setSetting("models.vllm.lastModel", id);
          recordVllmDiagnostic('ready', { model: model.name });
          return await vllmServerState();
        }
        await delay(750, undefined, { signal: controller.signal });
      }
      throw new Error("vLLM did not become ready within 30 minutes. Check its log and memory settings.");
    } catch (error) {
      if (generation === current.generation) {
        await stopVllm({ preserveSelection: true });
        if (current.error !== errorText(error)) fail(error);
      }
      return vllmServerState();
    } finally { if (current.controller === controller) current.controller = undefined; }
  };
  current.operation = work().finally(() => { current.operation = undefined; });
  return current.operation;
}
export async function restoreVllm() {
  const current = state(); if (current.restored) return; current.restored = true;
  const config = vllmSettings(), id = getSetting("models.vllm.lastModel");
  if (!config.autoRestore || !id) return;
  current.restoring = true;
  try { await loadVllm(id); } catch (error) { fail(error); } finally { current.restoring = false; }
}
export function vllmOfflineModels() {
  const current = state();
  const registered = vllmSettings().models;
  return [...registered.map(model => ({ file: model.id, name: model.name, bytes: 0, format: "safetensors" as const,
    availability: "loadable" as const, architecture: "", trainedContext: 0, loaded: Boolean(current.pid && !current.loading && current.launch?.model.id === model.id),
    server: "vllm", reason: basename(model.source), source: model.source })),
    ...vllmLibraryModels().filter(model => !registered.some(entry => entry.source === model.file))];
}
