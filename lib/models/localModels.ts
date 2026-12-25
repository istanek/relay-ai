import { execFile, spawn } from "node:child_process";
import { existsSync, openSync, readSync, closeSync, readdirSync, statSync, lstatSync, readFileSync } from "node:fs";
import { basename, join, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { db, getSetting, setSetting } from "../storage/db";
import { modelHome, llamaExecutable, importModelFiles } from "./modelLibrary";
import { ensureLlamaRuntime, installedRuntime } from "./nativeRuntime";
import { complaint, refusalReason, refusedArchitecture, unknownArchitectureFailure } from "./llamaRefusal";
import { ensureLocalModelConnection, llamaBaseUrl, llamaPort, localWindowSetting } from "./localModelConnection";
import { requestedWindow, type LocalWindowFacts, type WindowLimit } from "./localWindow";
import { ggufMemoryMetadata } from "./modelMemoryMetadata";
import { CTX_CHECKPOINTS } from "./modelFit";
import type { ModelMemoryMetadata } from "./modelFitTypes";
import { ggufModelName, isModelWeightFile } from "./modelFiles";
import { modelImageSupport, modelPathInside, preparedProjector, type ImageSupport } from "./modelVision";
import { hiddenExternalModels, isExternalModel, modelPathKey } from "./localModelVisibility";
import { forgetBuild, rememberBuild } from "./reasoning";
import { endProcess, isAlive } from "./serverProcess";
import { log } from "../platform/log";
import { usesVllm } from "./vllmSettings";
import { vllmChanging, vllmServerState, stopVllm, restoreVllm } from "./vllmRuntime";
export { llamaBaseUrl, llamaPort } from "./localModelConnection";

const changes = globalThis as typeof globalThis & { sparkLocalModelChanging?: boolean };
export function localModelChanging(baseUrl: string) {
  if (usesVllm() && vllmChanging(baseUrl)) return true;
  const url = new URL(baseUrl);
  return Boolean((changes.sparkLocalModelChanging || state().stopping) && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && Number(url.port) === llamaPort());
}
const agentWorking = () => Boolean(db().prepare("SELECT id FROM runs WHERE status = 'running' LIMIT 1").get());
/** Whether loading a model has to wait for the working agents, since it would take the running one away from them. While
 * none of the app's own runs there is nothing to take, and an agent can be waiting for exactly this (./modelOutage.ts). */
export const loadingWaitsForAgents = () => agentWorking() && (usesVllm() || isAlive(state().pid));
export async function changeLocalModel<T>(operation: () => Promise<T> | T, blocked = agentWorking()): Promise<T> {
  if (changes.sparkLocalModelChanging || state().stopping || vllmChanging()) throw new Error("A local model change is already in progress.");
  if (blocked) throw new Error("Wait for background agents to finish before changing a local model.");
  changes.sparkLocalModelChanging = true;
  try { return await operation(); } finally { changes.sparkLocalModelChanging = false; }
}

/**
 * The models sitting on this machine, and the llama-server that serves them.
 *
 * The rule this file is built around: **it only ever stops a server it started
 * itself.** The user drives their own with `serveron`/`serveroff`, and the
 * kiosk bundle runs another; killing either from in here to free the GPU would
 * be the app quietly taking something away. A foreign server is reported and
 * left alone.
 */

export type LocalModel = {
  /** Absolute path to the .gguf. */
  file: string;
  name: string;
  bytes: number;
  /** From the file's own metadata, when it could be read. */
  architecture: string;
  trainedContext: number;
  loaded: boolean;
  /**
   * Which llama-server can actually open it. Quantisations are not portable
   * between builds - a ternary model refuses to load on a server that does not
   * know its ggml type - so a model directory may name its own binary.
   */
  server: string;
  imageSupport?: ImageSupport;
  external?: boolean;
  hidden?: boolean;
  /**
   * The file's decision type, when it is a decision model (ModelMemoryMetadata.decisionType). Such a model is never
   * loaded as the chat model: it is run beside it, for Jev (lib/review/jevLocalServer.ts).
   */
  decision?: string;
};

export type LocalServerState = {
  runtime?: "llama" | "vllm";
  running: boolean;
  occupied: boolean;
  /** True when this app started it, which is the only case it may stop it. */
  ours: boolean;
  pid: number | null;
  port: number;
  model: string | null;
  baseUrl: string;
  /** Set while a model is being loaded. */
  loading: string | null;
  error: string | null;
  restoring: boolean;
  /** Reported by the running server, never inferred from model/projector filenames. */
  supportsImages?: boolean;
  /** The running server's window per slot (/props n_ctx) and its slot count. */
  contextTokens?: number;
  slots?: number;
  /** The --ctx-size this app started the running server with. */
  launchedContext?: number;
};

/** How this app started the running server: its window and why, and the prompt checkpoints it asked for. */
export type LocalLaunch = {
  pid: number | null; file: string; ctx: number; limit: WindowLimit; trained: number | null;
  kind: LocalWindowFacts["kind"]; checkpointMinStep: number | null;
  /** Checkpoints per slot: the app's cap, the user's own value or the build's default; null when none or unknown. */
  ctxCheckpoints: number | null;
  /** From the server's /props once it answers. */
  reported: number | null; slots: number | null;
};
type LlamaState = {
  pid: number | null; file: string | null; loading: string | null; error: string | null;
  generation?: number; controller?: AbortController; stopping?: Promise<{ stopped: boolean; reason?: string }>;
  restoring?: boolean; restoreStarted?: boolean; restorePromise?: Promise<void>;
  launch?: LocalLaunch;
  /** The model whose server ended by itself, until a model is loaded or the server is stopped: a run that needs it has it loaded again. */
  crashed?: string;
  /** That load while it lasts, and when the last one began. */
  reloading?: Promise<string | undefined>; reloadedAt?: number;
};
const globalForLlama = globalThis as unknown as {
  sparkChatLlama?: LlamaState;
};

const state = () =>
  (globalForLlama.sparkChatLlama ??= { pid: null, file: null, loading: null, error: getSetting("models.lastError") || null });

/** The model whose process is gone although nobody ended it, while its exit has not been heard of. After a Stop that the
 * process did not follow in time the state has an error (stopLocalServer): what ends then was told to. */
const endedByItself = (current: LlamaState): string | undefined =>
  current.pid && !isAlive(current.pid) && !current.stopping && !current.loading && !current.error ? current.file ?? undefined : undefined;

function reportFailure(message: string, clearSelection = true) {
  const current = state();
  current.error = message.slice(0, 2000);
  log("error", "local_model.failed", { message: current.error.slice(0, 500), clearSelection });
  setSetting("models.lastError", current.error);
  if (clearSelection) setSetting("models.lastLoadedFile", "");
}

const defaultExe = llamaExecutable;

/**
 * Each entry is a folder, optionally followed by `|` and the llama-server that
 * should serve what is in it. Quantisations are not portable between builds:
 * a ternary model refuses to load on a server that does not know its ggml
 * type, so the folder it came with can name its own binary.
 */
function modelDirs(): { dir: string; server: string }[] {
  return [{ dir: modelHome(), server: defaultExe() }, ...(process.env.LLAMA_MODEL_DIRS ?? (existsSync("C:\\models") ? "C:\\models" : ""))
    .split(";")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [dir, server] = entry.split("|").map((part) => part.trim());
      return { dir, server: server || defaultExe() };
    })];
}

/**
 * A split model is several files; only the first is passed to llama-server,
 * which finds the rest. Same test the user's own PowerShell helper uses.
 */
const isShardTail = (name: string) => Number(name.match(/-(\d+)-of-\d+\.gguf$/i)?.[1] || 1) > 1;
const SHARD = /^(.*)-(\d+)-of-(\d+)\.gguf$/i;
/** The size of a model's weights: every part of a split model, which llama-server loads together. */
export function weightBytes(file: string): number {
  const shard = basename(file).match(SHARD);
  if (!shard) return statSync(file).size;
  return readdirSync(dirname(file)).filter(name => { const match = name.match(SHARD); return match && match[1] === shard[1] && match[3] === shard[3]; })
    .reduce((sum, name) => sum + statSync(join(dirname(file), name)).size, 0);
}

const NEWLINE_RE = /\r?\n/;

/**
 * Reject files that cannot contain GGUF model weights before listing them.
 * This is a bounded discovery check, not verification of every tensor. Optional
 * metadata beyond the prefix stays unknown; it must not hide a real model.
 */
function readGgufHeader(file: string, bytes: number): { architecture: string; trainedContext: number; decision: string } | null {
  let fd: number | undefined;
  try {
    if (!Number.isSafeInteger(bytes) || bytes < 24) return null;
    fd = openSync(file, "r");
    const fixed = Buffer.alloc(24);
    if (readSync(fd, fixed, 0, fixed.length, 0) !== fixed.length || fixed.toString("ascii", 0, 4) !== "GGUF"
      || ![2, 3].includes(fixed.readUInt32LE(4))) return null;
    const tensors = fixed.readBigUInt64LE(8), pairs = fixed.readBigUInt64LE(16);
    // Even empty names need these fixed fields. Use exact arithmetic for counts
    // from untrusted files, and require room for tensor data after the descriptors.
    if (tensors === 0n || 24n + tensors * 24n + pairs * 13n >= BigInt(bytes)) return null;
    const buffer = Buffer.alloc(Math.min(bytes, 512 * 1024));
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    const metadata = ggufMemoryMetadata(buffer.subarray(0, read));
    return { architecture: metadata.architecture ?? "", trainedContext: metadata.context ?? 0, decision: metadata.decisionType ?? "" };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function listLocalModels({ includeHiddenExternal = false } = {}): LocalModel[] {
  const found: LocalModel[] = [];
  const imported = new Set<string>();
  const hiddenFiles = hiddenExternalModels();

  for (const { dir, server } of modelDirs()) {
    if (!existsSync(dir)) continue;
    let entries: string[] = [];
    try {
      const walk = (folder: string, depth: number): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
        if (entry.isSymbolicLink() || entry.name.startsWith(".")) return [];
        const file = join(folder, entry.name);
        if (entry.isDirectory() && depth < 7) { try { return walk(file, depth + 1); } catch { return []; } }
        return entry.isFile() && /\.gguf$/i.test(entry.name) ? [file] : [];
      });
      entries = walk(dir, 0);
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!isModelWeightFile(entry) || isShardTail(entry)) continue;
      const file = entry;
      if (imported.has(modelPathKey(file))) continue;
      if (found.some(model => modelPathKey(model.file) === modelPathKey(file))) continue;
      const external = isExternalModel(file, modelHome());
      const hidden = external && hiddenFiles.has(modelPathKey(file));
      if (hidden && !includeHiddenExternal) continue;
      let bytes = 0;
      try {
        bytes = statSync(file).size;
      } catch {
        continue;
      }
      const header = readGgufHeader(file, bytes);
      if (!header) continue;
      let executable = server;
      if (!external) {
        try {
          const metadata = JSON.parse(readFileSync(join(dirname(file), "spark-model.json"), "utf8"));
          for (const source of metadata.importedFrom || []) if (typeof source === "string") imported.add(modelPathKey(source));
          if (typeof metadata.server === "string") executable = metadata.server;
        } catch { /* Downloaded models use the configured default runtime. */ }
      }
      // A split model is shown and served under one name and with the size of all its parts.
      let total = bytes;
      try { total = weightBytes(file); } catch { /* The first part's size stands. */ }
      found.push({
        file,
        name: ggufModelName(entry),
        bytes: total,
        architecture: header.architecture,
        trainedContext: header.trainedContext,
        loaded: state().file === file && !state().loading && !state().error && isAlive(state().pid),
        server: executable,
        external, hidden,
        imageSupport: modelImageSupport(file, modelHome()),
        ...(header.decision ? { decision: header.decision } : {}),
      });
    }
  }

  return found.sort((a, b) => a.name.localeCompare(b.name));
}

async function portAnswers(signal?: AbortSignal): Promise<{ up: boolean; model: string | null }> {
  try {
    const response = await fetch(`${llamaBaseUrl()}/models`, { redirect: "error", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(2500)]) : AbortSignal.timeout(2500) });
    if (!response.ok) { await response.body?.cancel(); return { up: true, model: null }; }
    const data = await response.json().catch(() => null);
    const model = data?.data?.[0]?.id;
    return { up: true, model: typeof model === "string" && model ? model : null };
  } catch {
    return { up: false, model: null };
  }
}

export async function localServerState(): Promise<LocalServerState> {
  if (usesVllm()) return vllmServerState();
  const current = state();
  const ours = isAlive(current.pid);
  if (!ours) {
    current.crashed ??= endedByItself(current);
    if (current.pid && !current.stopping && !current.error) reportFailure("The local model server stopped unexpectedly. Load the model again; if it fails, check available GPU memory or use a smaller model.");
    current.pid = null;
    current.file = null;
  }

  const probe = await portAnswers();
  let supportsImages: boolean | undefined, contextTokens: number | undefined, slots: number | undefined;
  if (probe.model) {
    try {
      const response = await fetch(`${llamaBaseUrl().replace(/\/v1$/, "")}/props`, { redirect: "error", signal: AbortSignal.timeout(2000) });
      if (response.ok) {
        const props = await response.json();
        // Whether this server caps thinking per request (lib/models/reasoning.ts): read again whenever the app checks its server,
        // as when a model it loads is ready.
        rememberBuild(llamaBaseUrl(), props?.build_info);
        if (typeof props?.modalities?.vision === "boolean") supportsImages = props.modalities.vision;
        contextTokens = whole(props?.default_generation_settings?.n_ctx); slots = whole(props?.total_slots);
      } else await response.body?.cancel();
    } catch { /* Older/custom servers may not advertise modalities. */ }
  }
  // The answers above came over several requests. When the app's own server ended meanwhile they describe a process
  // that is gone: the state is read once more, now without that server. A request to a server that has just ended
  // fails before the child's exit is delivered (measured on Windows), and the exit is what records why it ended, so
  // the second read waits for it first, at most half a second.
  if (ours && !isAlive(current.pid)) {
    for (let waited = 0; waited < 500 && current.pid && !isAlive(current.pid); waited += 25) await new Promise(resolve => setTimeout(resolve, 25));
    return localServerState();
  }
  const launch = ours ? localLaunch() : null;
  if (launch && contextTokens) { launch.reported = contextTokens; launch.slots = slots ?? null; }

  return {
    running: Boolean(probe.model) && !current.loading,
    occupied: probe.up,
    ours,
    pid: ours ? current.pid : null,
    port: llamaPort(),
    model: probe.model,
    baseUrl: llamaBaseUrl(),
    loading: current.loading,
    error: current.error,
    restoring: Boolean(current.restoring),
    ...(supportsImages !== undefined ? { supportsImages } : {}),
    ...(contextTokens ? { contextTokens } : {}), ...(slots ? { slots } : {}),
    ...(launch && !current.loading ? { launchedContext: launch.ctx } : {}),
  };
}

const whole = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;

/** While a server this app started runs: a number that changes whenever the app stops or starts it, whose prompt cache
 * then starts empty (lib/prompt/reasoningEcho.ts). Undefined while none of its own runs, a server on the same port included. */
export const ownServerGeneration = (): number | undefined => { const current = state(); return isAlive(current.pid) ? current.generation ?? 0 : undefined; };

/** How this app started the server that is running now; null when none of its own runs. */
export function localLaunch(): LocalLaunch | null {
  const current = state(), launch = current.launch;
  return launch && launch.pid === current.pid && launch.file === current.file && isAlive(current.pid) ? launch : null;
}

/**
 * The window llama-server starts with: the local connection's Server context window, else
 * LLAMA_MAX_CTX, else the Agent setting, never above what the model was trained for (the
 * models on this machine want 262144 and 8192, and one value for both would either waste a
 * window or blow past it).
 */
export function launchContext(model: Pick<LocalModel, "trainedContext">): { tokens: number; limit: WindowLimit } {
  const requested = requestedWindow(localWindowSetting());
  return model.trainedContext && model.trainedContext < requested.tokens ? { tokens: model.trainedContext, limit: "trained" } : { tokens: requested.tokens, limit: requested.source };
}
export const contextFor = (model: Pick<LocalModel, "trainedContext">): number => launchContext(model).tokens;

/** The layout facts of a GGUF from its first 512 KiB, where the architecture keys sit before the tokenizer. */
export function modelLayout(file: string): ModelMemoryMetadata {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const buffer = Buffer.alloc(512 * 1024);
    return ggufMemoryMetadata(buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, 0)));
  } catch { return {}; }
  finally { if (fd !== undefined) closeSync(fd); }
}
/** Hybrid (every Nth layer full attention), sliding-window and recurrent models cannot roll their cache back to an arbitrary position. */
export function layoutKind(layout: ModelMemoryMetadata): LocalLaunch["kind"] {
  return layout.fullAttentionInterval ? "hybrid" : layout.slidingWindow ? "sliding-window" : layout.recurrent ? "recurrent" : null;
}

/**
 * Such a model reuses a cached prompt only from a checkpoint at or before the first changed token.
 * llama-server b10360 spaces checkpoints at least 8,192 tokens apart, and the prompt changes a few
 * thousand tokens in, so every change re-processed the whole prompt; 1,024 keeps a usable one near.
 */
export const CHECKPOINT_MIN_STEP = 1024;
const helpShared = globalThis as typeof globalThis & { sparkLlamaHelp?: Map<string, Promise<string>> };
/** The binary's --help text, read once per build (path, size and time), since an older build rejects flags it does not know. */
export function llamaHelp(server: string): Promise<string> {
  let key: string;
  try { const info = statSync(server); key = `${server}|${info.size}|${info.mtimeMs}`; } catch { return Promise.resolve(""); }
  const helpProbes = helpShared.sparkLlamaHelp ??= new Map();
  let probe = helpProbes.get(key);
  if (!probe) {
    probe = new Promise<string>(resolve => {
      try {
        execFile(server, ["--help"], { windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024 },
          // Some builds exit non-zero after printing the usage; the text is what counts.
          (_error, stdout, stderr) => resolve(`${stdout ?? ""}\n${stderr ?? ""}`));
      } catch { resolve(""); }
    });
    helpProbes.set(key, probe);
  }
  return probe;
}

/** A checkpoint count the user set, as a flag in LLAMA_EXTRA_ARGS (any spelling) or llama-server's own variable.
 * undefined: not set; null: set, but not a number this app can read. */
function userCheckpoints(extra: string): number | null | undefined {
  const flag = extra.match(/(?:^|\s)(?:--ctx-checkpoints|--swa-checkpoints|-ctxcp)(?:[\s=]+(\d+))?(?=\s|$|=)/);
  const raw = flag ? flag[1] : process.env.LLAMA_ARG_CTX_CHECKPOINTS?.trim() || undefined;
  if (!flag && raw === undefined) return undefined;
  const value = Number(raw);
  return raw !== undefined && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

async function launchPlan(model: LocalModel, signal: AbortSignal): Promise<{ launch: Omit<LocalLaunch, "pid" | "reported" | "slots">; flags: string[] }> {
  const window = launchContext(model), kind = layoutKind(modelLayout(model.file)), extra = process.env.LLAMA_EXTRA_ARGS ?? "";
  // A value the user set, as a flag or through llama-server's own variable, is theirs.
  const userStep = /(?:^|\s)(?:--checkpoint-min-step|-cms)(?:[\s=]|$)/.test(extra) || Boolean(process.env.LLAMA_ARG_CHECKPOINT_MIN_SPACING_NT?.trim());
  const userCount = kind ? userCheckpoints(extra) : undefined;
  const help = kind && (!userStep || userCount === undefined) ? await llamaHelp(model.server) : "";
  signal.throwIfAborted();
  const step = Boolean(kind) && !userStep && /--checkpoint-min-step\b/.test(help);
  // Older builds name the count --swa-checkpoints only; a build that names neither keeps its own default.
  const countFlag = /--ctx-checkpoints\b/.test(help) ? "--ctx-checkpoints" : /--swa-checkpoints\b/.test(help) ? "--swa-checkpoints" : null;
  const count = Boolean(kind) && userCount === undefined && countFlag !== null;
  const ownDefault = Number(help.match(/--(?:ctx|swa)-checkpoints\b[\s\S]{0,400}?\(default:\s*(\d+)\)/)?.[1]) || null;
  const ctxCheckpoints = !kind ? null : userCount !== undefined ? userCount : count ? CTX_CHECKPOINTS : ownDefault;
  return { launch: { file: model.file, ctx: window.tokens, limit: window.limit, trained: model.trainedContext || null, kind, checkpointMinStep: step ? CHECKPOINT_MIN_STEP : null, ctxCheckpoints },
    flags: [...(step ? ["--checkpoint-min-step", String(CHECKPOINT_MIN_STEP)] : []), ...(count ? [countFlag!, String(CTX_CHECKPOINTS)] : [])] };
}

function baseArgs(model: LocalModel, ctx: number, flags: string[], projector?: string): string[] {
  const extra = (process.env.LLAMA_EXTRA_ARGS ?? "").trim();
  if (projector) {
    modelPathInside(modelHome(), projector);
    if (!lstatSync(projector).isFile()) throw new Error("The prepared image projector is no longer a regular file.");
  }
  return [
    "--model", model.file,
    "--alias", model.name,
    "--host", "127.0.0.1",
    "--port", String(llamaPort()),
    "--n-gpu-layers", process.env.LLAMA_NGL ?? "99",
    "--ctx-size", String(ctx),
    // Tool calling needs the model's own chat template applied.
    "--jinja",
    ...flags,
    ...(extra ? extra.split(/\s+/) : []),
    ...(projector ? ["--mmproj", projector] : []),
  ];
}

export function stopLocalServer({ preserveSelection = false }: { preserveSelection?: boolean } = {}): Promise<{ stopped: boolean; reason?: string }> {
  if (usesVllm()) return stopVllm({ preserveSelection });
  const current = state();
  if (!preserveSelection) {
    setSetting("models.lastLoadedFile", ""); setSetting("models.lastError", "");
    current.error = null; current.restoring = false;
  }
  current.controller?.abort();
  current.restoring = false;
  current.crashed = undefined;
  current.generation = (current.generation || 0) + 1;
  if (current.stopping) return current.stopping;
  const pid = current.pid;
  current.loading = null;
  const stop = async () => {
    if (!isAlive(pid)) { current.pid = null; current.file = null; return { stopped: false, reason: "Nothing this app started is running." }; }
    if (!(await endProcess(pid!))) {
      const message = "The previous local model server has not stopped. A replacement was not started. Retry Stop before loading another model.";
      reportFailure(message, false); throw new Error(message);
    }
    current.pid = null; current.file = null;
    return { stopped: true };
  };
  current.stopping = stop().finally(() => { current.stopping = undefined; });
  return current.stopping;
}

/** Said when a decision model is asked to load as the chat model. */
export const DECISION_NOT_CHAT = "This is a decision model: it answers Jev's questions and cannot chat. Run it from its row in Local models.";
export async function loadLocalModel(file: string, { restore = false }: { restore?: boolean } = {}): Promise<LocalServerState> {
  const model = listLocalModels().find((entry) => entry.file === file);
  if (!model) throw new Error("That model is not in any configured model directory.");
  if (model.decision) throw new Error(DECISION_NOT_CHAT);
  if (!existsSync(model.server)) {
    if (restore || model.server !== llamaExecutable()) throw new Error(`The model's runtime is missing at ${model.server}. Set up llama.cpp in Local models, then load the model again.`);
  }

  const current = state();
  current.restoreStarted = true;
  if (!restore) current.restoring = false;
  // Stop can arrive during the asynchronous preflight, before a child or its
  // AbortController exists. Never let that older load create a new process.
  let generation = current.generation || 0;
  const checkPending = () => {
    if ((current.generation || 0) !== generation) throw new Error("Local model loading was cancelled.");
  };
  if (current.stopping) await current.stopping;
  checkPending();
  // Validate before stopping a working model. Stop also cancels the streaming hash;
  // startup restoration never downloads or activates a new component.
  const preflightController = new AbortController(); current.controller = preflightController;
  let projector: string | undefined;
  try { projector = await preparedProjector(model.file, modelHome(), preflightController.signal); }
  finally { if (current.controller === preflightController) current.controller = undefined; }
  checkPending();

  // Something else is on the port. Loading a second model would fight it for
  // the GPU, and it is not ours to stop.
  const before = await localServerState();
  checkPending();
  if (before.occupied && !before.ours) {
    throw new Error(
      `Something is already serving on port ${llamaPort()} that this app did not start${
        before.model ? ` (${before.model})` : ""
      }. Stop it first - \`serveroff\`, or close the kiosk - then try again.`,
    );
  }

  if (before.ours) {
    const stopped = stopLocalServer({ preserveSelection: true });
    generation += 1; // The internal stop invalidates the previous child's callbacks.
    await stopped;
    checkPending();
  }
  generation = current.generation = generation + 1;
  const controller = new AbortController(); current.controller = controller;
  const active = () => current.generation === generation && !controller.signal.aborted;
  if (!restore) setSetting("models.lastLoadedFile", "");
  setSetting("models.lastError", "");
  current.loading = model.name;
  current.error = null; current.crashed = undefined;
  try {
    if (!existsSync(model.server)) model.server = await ensureLlamaRuntime(controller.signal);
    controller.signal.throwIfAborted();
    const { launch: plan, flags } = await launchPlan(model, controller.signal);
    if (!active()) throw new Error("Local model loading was cancelled.");
    const child = spawn(model.server, baseArgs(model, plan.ctx, flags, projector), {
    detached: false,
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
    });

  // llama-server explains a refusal on stderr and then exits. Without this the
  // dialog can only say "exited with code 1", which is no help at all: the
  // real message is something like "invalid ggml type 142".
  const complaints: string[] = [];
  let partial = "";
  const collect = (line: string) => {
    const kept = complaint(line);
    if (kept) complaints.push(kept);
    while (complaints.length > 12) complaints.shift();
  };
  child.stderr?.on("data", (chunk: Buffer) => {
    const lines = (partial + chunk.toString("utf8")).split(NEWLINE_RE);
    partial = (lines.pop() || "").slice(-2000);
    for (const line of lines) collect(line);
  });

  // The process can be gone before its last lines were read, and before the wait below hears of it. "close" comes when
  // both are over; a second is enough for it, since something the server started may keep its stderr open.
  let ended = () => {};
  const reported = new Promise<void>(resolve => { ended = resolve; });
  child.on("error", (error) => {
    if (active()) {
      reportFailure(`${model.name} could not run: ${error.message}`);
      current.loading = null; current.pid = null; current.file = null;
    }
    ended();
  });
  let settled = false;
  const settle = (code: number | null, signal: NodeJS.Signals | null) => {
    if (settled) return;
    settled = true;
    if (active() && current.pid === child.pid) {
      const wasLoading = Boolean(current.loading);
      if (!wasLoading) current.crashed = model.file;
      current.pid = null;
      current.file = null;
      collect(partial);
      const why = refusalReason(complaints) || "Load the model again to retry.", engine = installedRuntime();
      const architecture = wasLoading ? refusedArchitecture(complaints) : undefined;
      reportFailure(architecture ? unknownArchitectureFailure(model.name, architecture, engine?.path === model.server ? engine.release : "")
        : `${model.name} ${wasLoading ? "would not load" : "stopped unexpectedly"} (${signal || `exit code ${code}`}). ${why}`);
      current.loading = null;
    }
    ended();
  };
  child.on("close", settle);
  child.on("exit", (code, signal) => { setTimeout(settle, 1000, code, signal).unref(); });

  current.pid = child.pid ?? null;
  current.file = model.file;
  current.launch = { ...plan, pid: current.pid, reported: null, slots: null };
  // A restarted server keeps its URL but may be a different binary: the engine can have been updated since the last
  // one ran. What the app remembered about the old build decides the shape of its next request, so it is dropped here
  // and read again from the server that is actually listening now.
  forgetBuild(llamaBaseUrl());
  log("info", "local_model.spawned", { model: model.name, pid: current.pid, port: llamaPort(), projector: Boolean(projector), restore,
    ctx: plan.ctx, ctxLimit: plan.limit, trained: plan.trained, kind: plan.kind, checkpointMinStep: plan.checkpointMinStep, ctxCheckpoints: plan.ctxCheckpoints });

  // A 17 GB model takes minutes off a cold cache, so this waits rather than
  // reporting a server that is listening but not yet answering.
  const deadline = Date.now() + Number(process.env.LLAMA_LOAD_TIMEOUT_MS ?? 600000);
  while (Date.now() < deadline) {
    controller.signal.throwIfAborted();
    if (!active()) throw new Error("Local model loading was cancelled.");
    if (!isAlive(current.pid)) {
      await Promise.race([reported, delay(3000, undefined, { signal: controller.signal })]);
      if (!active()) throw new Error("Local model loading was cancelled.");
      break;
    }
    const probe = await portAnswers(controller.signal);
    controller.signal.throwIfAborted();
    if (!active()) throw new Error("Local model loading was cancelled.");
    if (probe.model === model.name && isAlive(current.pid)) {
      current.loading = null;
      const ms = Date.now() - (deadline - Number(process.env.LLAMA_LOAD_TIMEOUT_MS ?? 600000));
      setSetting("models.lastLoadedFile", model.file);
      setSetting("models.lastError", "");
      // The server's own n_ctx and slots come from /props, which localServerState reads.
      const ready = await localServerState();
      log("info", "local_model.ready", { model: model.name, pid: current.pid, ms, ctx: ready.contextTokens ?? null, slots: ready.slots ?? null });
      return ready;
    }
    await delay(250, undefined, { signal: controller.signal });
  }

  current.loading = null;
  const error = current.error || (isAlive(current.pid) ? `${model.name} did not start answering in time. Try a smaller model or shorter context if memory is full.`
    : `${model.name} stopped while it was loading. Load the model again to retry.`);
  if (isAlive(current.pid)) {
    const stopped = stopLocalServer({ preserveSelection: true });
    generation += 1;
    await stopped;
    checkPending();
  }
  if (error !== current.error) reportFailure(error);
  return localServerState();
  } catch (error) {
    if (active()) { current.loading = null; reportFailure(error instanceof Error ? error.message : String(error)); }
    throw error;
  } finally {
    if (current.controller === controller) current.controller = undefined;
  }
}

/** Loading is manual by default so opening the app does not also initialize a large local model. */
export const DEFAULT_LOCAL_MODEL_AUTO_RESTORE = false;
const autoRestoreKey = "models.autoRestore";
export function localModelAutoRestore(): boolean {
  const saved = getSetting(autoRestoreKey);
  return saved === "true" ? true : saved === "false" ? false : DEFAULT_LOCAL_MODEL_AUTO_RESTORE;
}
export function saveLocalModelAutoRestore(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Error("Choose whether to load the last local model at startup.");
  setSetting(autoRestoreKey, String(value));
  return value;
}

/** Restore once on startup when enabled; no downloads, foreign-process takeover or retry loop. */
export function restoreLocalModel(): Promise<void> {
  if (usesVllm()) return restoreVllm();
  const current = state();
  if (current.restoreStarted) return current.restorePromise || Promise.resolve();
  current.restoreStarted = true;
  // Keep the remembered file for a future startup. Turning this off never stops a running model,
  // and manual Load remains available without changing the preference.
  if (!localModelAutoRestore()) return Promise.resolve();
  const file = getSetting("models.lastLoadedFile");
  if (!file) return Promise.resolve();
  current.restoring = true;
  current.restorePromise = changeLocalModel(async () => {
    const server = await loadLocalModel(file, { restore: true });
    if (server.running && server.model && !server.error) ensureLocalModelConnection(server.baseUrl);
  }).catch(error => {
    if (current.restoring) reportFailure(error instanceof Error ? error.message : String(error), false);
  }).finally(() => { current.restoring = false; current.restorePromise = undefined; });
  return current.restorePromise;
}

/** A model that keeps ending by itself is loaded again for a run at most once in this time. */
export const RELOAD_PAUSE_MS = 30 * 60_000;
/** The end of a server is heard of a moment after a request to it failed: this long is waited for it. */
const EXIT_HEARD_MS = 1500;

/**
 * Loads the model again whose server ended by itself, for a run that needs it (./modelOutage.ts); without this the run
 * waited in vain for a server that nobody starts. Undefined when there is nothing to load again: the server runs, the
 * user stopped it or never loaded a model, or this was done within RELOAD_PAUSE_MS. Otherwise the load, shared by every
 * run that waits, which ends with the reason when it failed. The working agents do not keep it back: they wait for it.
 * Nothing is downloaded, and a server on the port that the app did not start is left alone, as at startup.
 */
export async function reloadCrashedModel(now = Date.now()): Promise<{ loaded: Promise<string | undefined> } | undefined> {
  if (usesVllm()) return undefined;
  const current = state();
  for (let waited = 0; waited < EXIT_HEARD_MS && current.pid && !current.loading && !current.stopping; waited += 25) await delay(25);
  if (current.reloading) return { loaded: current.reloading };
  const file = current.crashed ?? endedByItself(current);
  if (!file || changes.sparkLocalModelChanging || current.stopping || current.loading) return undefined;
  if (current.reloadedAt !== undefined && now - current.reloadedAt < RELOAD_PAUSE_MS) return undefined;
  current.reloadedAt = now;
  log("info", "local_model.reload", { model: ggufModelName(file) });
  current.reloading = changeLocalModel(async () => (await loadLocalModel(file, { restore: true })).error ?? undefined, false)
    .catch(error => error instanceof Error ? error.message : String(error))
    .finally(() => { current.reloading = undefined; });
  return { loaded: current.reloading };
}

export async function shutdownLocalModel() { await stopLocalServer({ preserveSelection: true }); }
(globalThis as typeof globalThis & { __sparkChatStopLocalModel?: () => Promise<void> }).__sparkChatStopLocalModel = shutdownLocalModel;

/** Copy an existing external model and every shard into the managed library. */
export async function importLocalModel(file: string) {
  const model = listLocalModels().find(item => item.file === file);
  if (!model || model.loaded) throw new Error("Choose an existing model that is not currently loaded.");
  const name = basename(file), shard = name.match(/^(.*)-(\d+)-of-(\d+)\.gguf$/i);
  const folder = file.slice(0, -name.length);
  const files = shard ? readdirSync(folder).filter(entry => {
    const match = entry.match(/^(.*)-(\d+)-of-(\d+)\.gguf$/i);
    return match && match[1] === shard[1] && match[3] === shard[3];
  }).map(entry => join(folder, entry)) : [file];
  if (shard && files.length !== Number(shard[3])) throw new Error("The split model is incomplete.");
  if (files.some(path => lstatSync(path).isSymbolicLink() || !statSync(path).isFile())) throw new Error("Model files must be regular files.");
  return importModelFiles(files, model.name, model.server);
}
