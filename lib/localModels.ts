import { spawn } from "node:child_process";
import { existsSync, openSync, readSync, closeSync, readdirSync, statSync, lstatSync, readFileSync } from "node:fs";
import { basename, join, dirname } from "node:path";
import { harnessSettings } from "./harnessSettings";
import { db } from "./db";
import { modelHome, llamaExecutable, importModelFiles } from "./modelLibrary";
import { ensureLlamaRuntime } from "./nativeRuntime";

const changes = globalThis as typeof globalThis & { sparkLocalModelChanging?: boolean };
export function localModelChanging(baseUrl: string) {
  const url = new URL(baseUrl);
  return Boolean(changes.sparkLocalModelChanging && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && Number(url.port) === llamaPort());
}
export async function changeLocalModel<T>(operation: () => Promise<T> | T): Promise<T> {
  if (changes.sparkLocalModelChanging) throw new Error("A local model change is already in progress.");
  if (db().prepare("SELECT id FROM runs WHERE status = 'running' LIMIT 1").get()) throw new Error("Wait for background agents to finish before changing a local model.");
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
};

export type LocalServerState = {
  running: boolean;
  /** True when this app started it, which is the only case it may stop it. */
  ours: boolean;
  pid: number | null;
  port: number;
  model: string | null;
  baseUrl: string;
  /** Set while a model is being loaded. */
  loading: string | null;
  error: string | null;
};

const globalForLlama = globalThis as unknown as {
  sparkChatLlama?: { pid: number | null; file: string | null; loading: string | null; error: string | null };
};

const state = () =>
  (globalForLlama.sparkChatLlama ??= { pid: null, file: null, loading: null, error: null });

export const llamaPort = () => Number(process.env.LLAMA_PORT ?? 8080);
export const llamaBaseUrl = () => `http://127.0.0.1:${llamaPort()}/v1`;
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

const NEWLINE_RE = /\r?\n/;
/** Lines from llama-server worth keeping while it decides whether to start. */
const COMPLAINT_RE = /error|failed|invalid|unknown|unrecognized/i;
/** The ones that actually say why it refused. */
const FATAL_RE = /invalid ggml type|error loading model|failed to load|unknown argument|unrecognized/i;
/** llama-server prefixes every line with a timestamp, level and source. */
const PREFIX_RE = /^\S+\s+[EWI]\s+\S+:\s*/;

/**
 * Enough of the GGUF header to label the file honestly - the architecture and
 * what context it was trained for. Bounded, and any failure just means the
 * model is listed by name and size instead.
 */
function readGgufHeader(file: string): { architecture: string; trainedContext: number } {
  const empty = { architecture: "", trainedContext: 0 };
  let fd: number | undefined;

  try {
    fd = openSync(file, "r");
    const buffer = Buffer.alloc(512 * 1024);
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    if (read < 24 || buffer.subarray(0, 4).toString("ascii") !== "GGUF") return empty;

    let offset = 4;
    const u32 = () => {
      const value = buffer.readUInt32LE(offset);
      offset += 4;
      return value;
    };
    const u64 = () => {
      const value = Number(buffer.readBigUInt64LE(offset));
      offset += 8;
      return value;
    };
    const str = () => {
      const length = u64();
      if (length > read - offset) throw new Error("past the window");
      const value = buffer.subarray(offset, offset + length).toString("utf8");
      offset += length;
      return value;
    };

    u32(); // version
    u64(); // tensor count
    const pairs = u64();

    const WIDTH: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
    const skip = (type: number) => {
      if (type === 8) {
        str();
        return;
      }
      if (type === 9) {
        const elementType = u32();
        const count = u64();
        for (let i = 0; i < count; i += 1) skip(elementType);
        return;
      }
      offset += WIDTH[type] ?? 0;
    };

    let architecture = "";
    let trainedContext = 0;

    for (let i = 0; i < pairs; i += 1) {
      if (offset > read - 32) break;
      const key = str();
      const type = u32();

      if (key === "general.architecture" && type === 8) {
        architecture = str();
      } else if (/\.context_length$/.test(key) && (type === 4 || type === 5 || type === 10 || type === 11)) {
        const width = WIDTH[type];
        trainedContext = width <= 4 ? buffer.readUInt32LE(offset) : Number(buffer.readBigUInt64LE(offset));
        offset += width;
      } else {
        skip(type);
      }

      // Both facts live near the front; stop rather than walk the tokenizer.
      if (architecture && trainedContext) break;
    }

    return { architecture, trainedContext };
  } catch {
    return empty;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function listLocalModels(): LocalModel[] {
  const found: LocalModel[] = [];
  const imported = new Set<string>();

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
      if (!entry.toLowerCase().endsWith(".gguf") || isShardTail(entry)) continue;
      const file = entry;
      if (imported.has(file.toLowerCase())) continue;
      if (found.some(model => model.file.toLowerCase() === file.toLowerCase())) continue;
      let executable = server;
      if (file.startsWith(modelHome())) {
        try {
          const metadata = JSON.parse(readFileSync(join(dirname(file), "spark-model.json"), "utf8"));
          for (const source of metadata.importedFrom || []) if (typeof source === "string") imported.add(source.toLowerCase());
          if (typeof metadata.server === "string") executable = metadata.server;
        } catch { /* Downloaded models use the configured default runtime. */ }
      }
      let bytes = 0;
      try {
        bytes = statSync(file).size;
      } catch {
        continue;
      }
      const header = readGgufHeader(file);
      found.push({
        file,
        name: basename(entry, ".gguf"),
        bytes,
        architecture: header.architecture,
        trainedContext: header.trainedContext,
        loaded: state().file === file,
        server: executable,
      });
    }
  }

  return found.sort((a, b) => a.name.localeCompare(b.name));
}

function isAlive(pid: number | null): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function portAnswers(): Promise<{ up: boolean; model: string | null }> {
  try {
    const response = await fetch(`${llamaBaseUrl()}/models`, { signal: AbortSignal.timeout(2500) });
    if (!response.ok) return { up: true, model: null };
    const data = await response.json().catch(() => null);
    return { up: true, model: data?.data?.[0]?.id ?? null };
  } catch {
    return { up: false, model: null };
  }
}

export async function localServerState(): Promise<LocalServerState> {
  const current = state();
  const ours = isAlive(current.pid);
  if (!ours) {
    current.pid = null;
    current.file = null;
  }

  const probe = await portAnswers();

  return {
    running: probe.up,
    ours,
    pid: ours ? current.pid : null,
    port: llamaPort(),
    model: probe.model,
    baseUrl: llamaBaseUrl(),
    loading: current.loading,
    error: current.error,
  };
}

/**
 * Context is taken from what the model was trained for, capped by config: the
 * two models on this machine want 262144 and 8192, and one setting for both
 * would either waste a window or blow past it.
 */
function contextFor(model: LocalModel): number {
  const cap = Math.min(harnessSettings().contextTokens, Number(process.env.LLAMA_MAX_CTX || 1000000));
  if (!model.trainedContext) return cap;
  return Math.min(model.trainedContext, cap);
}

function baseArgs(model: LocalModel): string[] {
  const extra = (process.env.LLAMA_EXTRA_ARGS ?? "").trim();
  return [
    "--model", model.file,
    "--alias", model.name,
    "--host", "127.0.0.1",
    "--port", String(llamaPort()),
    "--n-gpu-layers", process.env.LLAMA_NGL ?? "99",
    "--ctx-size", String(contextFor(model)),
    // Tool calling needs the model's own chat template applied.
    "--jinja",
    ...(extra ? extra.split(/\s+/) : []),
  ];
}

export function stopLocalServer(): { stopped: boolean; reason?: string } {
  const current = state();
  if (!isAlive(current.pid)) {
    current.pid = null;
    current.file = null;
    return { stopped: false, reason: "Nothing this app started is running." };
  }
  try {
    process.kill(current.pid!);
  } catch {
    // Already gone.
  }
  current.pid = null;
  current.file = null;
  return { stopped: true };
}

export async function loadLocalModel(file: string): Promise<LocalServerState> {
  const model = listLocalModels().find((entry) => entry.file === file);
  if (!model) throw new Error("That model is not in any configured model directory.");
  if (!existsSync(model.server)) {
    if (model.server !== llamaExecutable()) throw new Error(`This model requires its custom runtime at ${model.server}. Restore that executable or choose a compatible build.`);
  }

  const current = state();

  // Something else is on the port. Loading a second model would fight it for
  // the GPU, and it is not ours to stop.
  const before = await localServerState();
  if (before.running && !before.ours) {
    throw new Error(
      `Something is already serving on port ${llamaPort()} that this app did not start${
        before.model ? ` (${before.model})` : ""
      }. Stop it first - \`serveroff\`, or close the kiosk - then try again.`,
    );
  }

  if (!existsSync(model.server)) model.server = await ensureLlamaRuntime();
  if (before.ours) stopLocalServer();

  current.loading = model.name;
  current.error = null;

  const child = spawn(model.server, baseArgs(model), {
    detached: false,
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });

  // llama-server explains a refusal on stderr and then exits. Without this the
  // dialog can only say "exited with code 1", which is no help at all: the
  // real message is something like "invalid ggml type 142".
  const complaints: string[] = [];
  child.stderr?.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString("utf8").split(NEWLINE_RE)) {
      if (line.trim() && COMPLAINT_RE.test(line)) complaints.push(line.trim());
    }
    while (complaints.length > 12) complaints.shift();
  });

  child.on("error", (error) => {
    current.error = error.message;
    current.loading = null;
    current.pid = null;
  });
  child.on("exit", (code) => {
    if (current.pid === child.pid) {
      current.pid = null;
      current.file = null;
      if (current.loading) {
        const why = complaints
          .filter((line) => FATAL_RE.test(line))
          .slice(-2)
          .map((line) => line.replace(PREFIX_RE, ""))
          .join(" ");
        current.error = why
          ? `${model.name} would not load: ${why}`
          : `llama-server exited with code ${code}.`;
      }
      current.loading = null;
    }
  });

  current.pid = child.pid ?? null;
  current.file = model.file;

  // A 17 GB model takes minutes off a cold cache, so this waits rather than
  // reporting a server that is listening but not yet answering.
  const deadline = Date.now() + Number(process.env.LLAMA_LOAD_TIMEOUT_MS ?? 600000);
  while (Date.now() < deadline) {
    if (!isAlive(current.pid)) break;
    const probe = await portAnswers();
    if (probe.up && probe.model) {
      current.loading = null;
      return localServerState();
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }

  current.loading = null;
  if (!current.error) current.error = `${model.name} did not start answering in time.`;
  return localServerState();
}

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
