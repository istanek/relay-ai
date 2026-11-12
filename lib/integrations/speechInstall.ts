import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, statfsSync, writeFileSync } from "node:fs";
import { open, unlink } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { agentHome } from "../memory/agentMemory";
import { commandEnvironment } from "../security/commandEnvironment";
import { getSetting, setSetting } from "../storage/db";
import { log } from "../platform/log";
import { assertNativePE, binaryInUse, cudaVersion, extractRuntimeZip, nativeArchitecture, officialFetch, saveVerifiedRuntime } from "../models/nativeRuntime";
import { removeTreeSync } from "../platform/removeTree";
import { chooseWhisperAssets, isWhisperModel, WHISPER_MODELS, WHISPER_VAD, whisperSupport, type WhisperModelName } from "./speechRuntime";

/**
 * Installing whisper.cpp, which is the llama.cpp installer's shape with two differences: the model is a separate
 * download from Hugging Face rather than part of the release, and there is no CUDA runtime to pair - upstream's CUDA
 * archive carries its own. Everything else is deliberately the same, down to the staging folder and the record beside
 * the binary, because the thing worth copying is the checking: a stated digest, a declared size, a native PE for this
 * architecture, and the binary answering before anything is called installed.
 */
export const speechHome = () => join(agentHome() || join(tmpdir(), `spark-chat-ephemeral-${process.pid}`), "runtimes", "whisper.cpp");

export type SpeechInstall = { phase: "idle" | "checking" | "downloading" | "extracting" | "verifying" | "ready" | "failed" | "cancelled"; message: string; downloaded: number; total: number; backend?: string; release?: string; error?: string };
export type InstalledWhisper = { release: string; backend: string; arch: string; installed: number; model: string; path: string; modelPath: string; vadPath: string };

const EXECUTABLE = "speech.whisperExecutable", MODEL = "speech.whisperModel", VAD = "speech.vadModel";
const shared = globalThis as typeof globalThis & { sparkSpeechInstall?: { state: SpeechInstall; job?: Promise<string>; controller?: AbortController } };
const manager = () => shared.sparkSpeechInstall ??= { state: { phase: "idle", message: "", downloaded: 0, total: 0 } };

/**
 * The record `install()` writes at the root of the build it unpacked, which is the only thing that can say which build
 * is in that folder. Not beside the executable: upstream's Windows archives put the binaries in `Release/`, so the
 * record sits a level above `whisper-cli.exe`. The way back up is the managed root - the install folder is the one
 * directly beneath it - which also means an executable the user pointed at by hand reads as "not one of ours", because
 * it is. That is a null here and an installer that offers to set one up, not a wrong answer about somebody else's build.
 */
export function installedWhisper(): InstalledWhisper | null {
  const path = getSetting(EXECUTABLE);
  if (!path || !existsSync(path)) return null;
  const modelPath = getSetting(MODEL), vadPath = getSetting(VAD);
  const root = resolve(speechHome()) + sep, full = resolve(path);
  if (!full.startsWith(root)) return null;
  const folder = join(root, full.slice(root.length).split(sep)[0]);
  try {
    const record = JSON.parse(readFileSync(join(folder, "spark-whisper.json"), "utf8"));
    if (!/^b\d+$/.test(String(record.release))) return null;
    return { release: record.release, backend: String(record.backend), arch: String(record.arch), installed: Number(record.installed) || 0,
      model: String(record.model), path, modelPath: modelPath && existsSync(modelPath) ? modelPath : "",
      // Older installs have none; transcription simply does not pass --vad then.
      vadPath: vadPath && existsSync(vadPath) ? vadPath : "" };
  } catch { return null; }
}

/**
 * Whether this machine has a driver the CUDA build could use. Asked only when Settings opens, because it starts
 * nvidia-smi: the composer has no use for it, and a second of a tool's startup is not worth a checkbox nobody is
 * looking at.
 */
export const speechGpu = (signal?: AbortSignal) => cudaVersion(signal ?? AbortSignal.timeout(8_000)).catch(() => null);

export function speechStatus() {
  return {
    install: manager().state, installed: installedWhisper(), support: whisperSupport(),
    // The sizes are the point: the choice is between a download and an accuracy, and the page should say both.
    models: Object.entries(WHISPER_MODELS).map(([name, pin]) => ({ name, bytes: pin.bytes, note: pin.note })),
  };
}

/**
 * Hugging Face serves the model, so the release host allowlist does not apply; this is its own. It is a domain rather
 * than a list of hosts because the download redirects to a regional CDN - `us.aws.cdn.hf.co` here, somewhere else for
 * somebody else - and a list of the ones seen on this machine would fail for the next person. What makes the download
 * safe is the digest it is checked against, not the name it came from.
 */
export const huggingFaceHost = (hostname: string) =>
  hostname === "huggingface.co" || hostname.endsWith(".hf.co") || hostname.endsWith(".huggingface.co");

async function modelFetch(address: string, signal: AbortSignal) {
  let url = new URL(address);
  for (let redirects = 0; redirects < 6; redirects += 1) {
    if (url.protocol !== "https:" || url.username || url.password || !huggingFaceHost(url.hostname)) throw new Error("Unexpected speech model download host.");
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(1_800_000)]), headers: { "user-agent": "RTX-Spark-speech-installer" } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location"); await response.body?.cancel();
      if (!location) throw new Error("Missing speech model download location.");
      url = new URL(location, url); continue;
    }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`Speech model download returned HTTP ${response.status}.`); }
    return response;
  }
  throw new Error("Too many speech model download redirects.");
}

/** The size is the cap while it streams and the digest is the verdict at the end; neither alone is enough. */
async function saveVerifiedModel(response: Response, path: string, pin: { sha256: string; bytes: number }, signal: AbortSignal, progress: (bytes: number) => void) {
  if (!response.body) throw new Error("Speech model download has no content.");
  const handle = await open(path, "wx"), reader = response.body.getReader(), hash = createHash("sha256");
  let count = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      count += value.length;
      if (count > pin.bytes) throw new Error("The speech model exceeds its declared size.");
      hash.update(value);
      await handle.write(value);
      progress(value.length);
    }
    signal.throwIfAborted();
    if (count !== pin.bytes || hash.digest("hex") !== pin.sha256) throw new Error("The speech model failed its integrity check.");
  } finally { await reader.cancel().catch(() => {}); await handle.close(); }
}

const run = (file: string, args: string[], signal: AbortSignal) => new Promise<string>((accept, reject) => {
  execFile(file, args, { timeout: 120_000, windowsHide: true, signal, env: commandEnvironment() }, (error, stdout, stderr) =>
    error ? reject(new Error(`${file.split(sep).pop()} did not answer: ${String(error.message).slice(0, 200)}`)) : accept(`${stdout}${stderr}`));
});

const findCli = (root: string): string => {
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)]);
  const files = walk(root);
  const cli = files.find(file => /whisper-cli\.exe$/i.test(file));
  if (!cli) throw new Error("The downloaded archive contains no whisper-cli executable.");
  return cli;
};

/**
 * The build this one replaced, removed once the new one is the setting. Switching from `base` to `large-v3-turbo`
 * otherwise leaves the old model sitting in the profile, and at 1.6 GB apiece that is not a rounding error. Only
 * folders this installer named, only directly beneath its own root, never the one just installed, and never the
 * `.audio` scratch folder; anything it cannot delete - an antivirus lock, a transcription still reading it - is left
 * where it is and swept by the next successful install.
 */
export function sweepSupersededBuilds(keep: string) {
  const root = speechHome();
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (!entry.isDirectory() || path === keep || !/^b\d+-[a-z0-9.-]+-(arm64|x64)-[a-f0-9]{8}$/.test(entry.name)) continue;
    if (lstatSync(path).isSymbolicLink() || !existsSync(join(path, "spark-whisper.json"))) continue;
    // whisper-cli runs for a second and exits, but a transcription can be in flight while Settings installs another
    // model. Deleting around a locked executable would take the DLLs beside it and fail that transcription.
    let cli = "";
    try { cli = findCli(path); } catch { continue; } // Not the shape this installer leaves behind: not ours to delete.
    if (binaryInUse(cli)) { log("info", "speech.build_in_use", { build: entry.name }); continue; }
    try { removeTreeSync(path, { force: true, maxRetries: 3, retryDelay: 100 }); log("info", "speech.removed_build", { build: entry.name }); }
    catch { /* Still locked; the next install tries again. */ }
  }
}

async function install(model: WhisperModelName, useCuda: boolean, signal: AbortSignal) {
  const current = manager(), arch = nativeArchitecture();
  const update = (value: Partial<SpeechInstall>) => { Object.assign(current.state, value); signal.throwIfAborted(); };
  let stage = "";
  try {
    update({ phase: "checking", message: `Checking whisper.cpp for Windows ${arch}`, downloaded: 0, total: 0, error: "" });
    const support = whisperSupport(); if (!support.automatic) throw new Error(support.reason);
    const releases = await (await officialFetch("https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=10", signal)).json();
    if (!Array.isArray(releases)) throw new Error("Invalid official speech runtime catalog.");
    // The CPU build unless the bigger one was asked for. A quarter of a gigabyte against four megabytes, to transcribe
    // a few seconds of dictation that the CPU build already does faster than real time on this machine: CUDA is worth
    // offering for long recordings and worth not making everyone download by default.
    const cuda = useCuda ? await cudaVersion(signal) : null;
    const selected = chooseWhisperAssets(releases, arch, cuda);
    const pin = WHISPER_MODELS[model];
    mkdirSync(speechHome(), { recursive: true });
    const archive = selected.assets[0], disk = statfsSync(speechHome());
    if (disk.bavail * disk.bsize < (archive.size + 200 * 1024 ** 2) * 3) throw new Error("Not enough disk space for the speech runtime.");
    stage = join(speechHome(), `.install-${randomUUID()}`); mkdirSync(stage);
    const content = join(stage, "runtime"); mkdirSync(content);

    update({ phase: "downloading", total: archive.size, backend: selected.backend, release: selected.release, message: `Downloading ${archive.name}` });
    const zip = join(stage, archive.name);
    await saveVerifiedRuntime(await officialFetch(archive.browser_download_url, signal), zip, archive, signal, bytes => { current.state.downloaded += bytes; });
    update({ phase: "extracting", message: `Installing ${archive.name}` });
    await extractRuntimeZip(zip, content, signal); await unlink(zip);

    const cli = findCli(content);
    assertNativePE(cli, arch);
    update({ phase: "verifying", message: `Checking whisper.cpp · Windows ${arch} · ${selected.backend}` });
    await run(cli, ["--help"], signal);

    const models = join(content, "models"); mkdirSync(models, { recursive: true });
    update({ phase: "downloading", message: `Downloading ${pin.file}`, downloaded: 0, total: pin.bytes });
    const modelPath = join(models, pin.file);
    await saveVerifiedModel(await modelFetch(pin.url, signal), modelPath, pin, signal, bytes => { current.state.downloaded += bytes; });

    // 865 kB beside a model of hundreds, so it is never a separate decision: what it buys is a pause transcribed as
    // a pause (lib/integrations/speechRuntime.ts).
    update({ phase: "downloading", message: `Downloading ${WHISPER_VAD.file}`, downloaded: 0, total: WHISPER_VAD.bytes });
    const vadPath = join(models, WHISPER_VAD.file);
    await saveVerifiedModel(await modelFetch(WHISPER_VAD.url, signal), vadPath, WHISPER_VAD, signal, bytes => { current.state.downloaded += bytes; });

    signal.throwIfAborted();
    const destination = join(speechHome(), `${selected.release}-${selected.backend}-${arch}-${randomUUID().slice(0, 8)}`);
    writeFileSync(join(content, "spark-whisper.json"), JSON.stringify({ release: selected.release, arch, backend: selected.backend, model,
      assets: [{ name: archive.name, digest: archive.digest }], installed: Date.now() }));
    renameSync(content, destination);
    const installed = join(destination, cli.slice(content.length + 1));
    setSetting(EXECUTABLE, installed);
    setSetting(MODEL, join(destination, "models", pin.file));
    setSetting(VAD, join(destination, "models", WHISPER_VAD.file));
    sweepSupersededBuilds(destination);
    log("info", "speech.installed", { release: selected.release, backend: selected.backend, arch, model });
    update({ phase: "ready", message: `Ready · Windows ${arch} · ${selected.backend}` });
    return installed;
  } catch (error) {
    current.state.phase = signal.aborted ? "cancelled" : "failed";
    current.state.error = signal.aborted ? "Speech runtime setup cancelled." : (error as Error).message;
    current.state.message = current.state.error;
    throw error;
  } finally {
    // Only our own staging folder, checked to be beneath the managed root and not a link someone else put there.
    if (stage && existsSync(stage) && resolve(stage).startsWith(resolve(speechHome()) + sep)
      && /^\.install-[a-f0-9-]+$/.test(stage.slice(stage.lastIndexOf(sep) + 1)) && !lstatSync(stage).isSymbolicLink()) {
      try { removeTreeSync(stage, { force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* An antivirus lock leaves it for manual cleanup. */ }
    }
  }
}

/** One setup at a time; a second caller joins the first rather than downloading the same archive twice. */
export function startSpeechSetup(model: string = "base", { useCuda = false } = {}) {
  if (!isWhisperModel(model)) throw new Error("Unknown speech model.");
  const current = manager();
  if (current.job) return current.state;
  const controller = new AbortController();
  current.controller = controller;
  current.job = install(model, useCuda, controller.signal).finally(() => { current.job = undefined; current.controller = undefined; });
  current.job.catch(() => { /* The phase and error carry it; an unhandled rejection would not. */ });
  return current.state;
}

export function cancelSpeechSetup() {
  manager().controller?.abort();
  return manager().state;
}

export async function settleSpeechSetup() { await manager().job?.catch(() => {}); }
