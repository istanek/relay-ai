import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, statfsSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { agentHome } from "./agentMemory";
import { commandEnvironment } from "./commandEnvironment";
import { log } from "./log";
import { assertNativePE, extractRuntimeZip, officialFetch, saveVerifiedRuntime } from "./nativeRuntime";
import { huggingFaceHost, speechHome } from "./speechInstall";
import { OUTPUT_PATH, saveVoiceSettings, VOICE_NAME } from "./speak";

/**
 * Installing a voice, because configuring one by hand asks too much.
 *
 * The provider stays what it was - a program, its arguments and two placeholders - and that is still the escape hatch
 * for anything this does not ship. But reading a release page, unpacking a zip somewhere sensible, finding a voice
 * model on Hugging Face and then writing a JSON argument list into a settings field is four chances to get it wrong
 * before hearing anything, and the first person to try it got stuck on the third.
 *
 * So: one button. Piper is the program, because it is a single executable with no runtime to install, it has Czech
 * voices, and it reads its text from standard input, which is the shape the provider already supports. Everything is
 * pinned by SHA-256 - the release has no digest of its own, so this one was taken from the file.
 */
export const voiceHome = () => join(speechHome(), "..", "piper");

const PIPER = {
  url: "https://github.com/rhasspy/piper/releases/download/2023.11.14-2/piper_windows_amd64.zip",
  sha256: "f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea",
  bytes: 22_477_236,
};

/** The voices on offer, pinned at one commit of the voice repository so "jirka" cannot become another voice. */
const VOICES_AT = "c10ece1aade47bb51c153c893d14e5bf8e5b7117";
const voice = (id: string, path: string, label: string, model: { sha256: string; bytes: number }, config: { sha256: string; bytes: number }) => ({
  id, label,
  model: { ...model, file: `${id}.onnx`, url: `https://huggingface.co/rhasspy/piper-voices/resolve/${VOICES_AT}/${path}/${id}.onnx` },
  config: { ...config, file: `${id}.onnx.json`, url: `https://huggingface.co/rhasspy/piper-voices/resolve/${VOICES_AT}/${path}/${id}.onnx.json` },
});

export const PIPER_VOICES = [
  voice("cs_CZ-jirka-medium", "cs/cs_CZ/jirka/medium", "Czech · Jirka",
    { sha256: "cbd5c900acacc8e8cbecd64347abb8de39c00a9d3104bed06fee92e4f319efc8", bytes: 63_201_294 },
    { sha256: "fb38b1799b7354808227c065efa97b1ffa2b0cde59505babb56a36d35af9c637", bytes: 5_025 }),
  voice("cs_CZ-kasandra-medium", "cs/cs_CZ/kasandra/medium", "Czech · Kasandra",
    { sha256: "09d08aa23691ed2d53fb3db242cfe82b189adf9c1812dd5fe928b5789ed76df7", bytes: 63_511_038 },
    { sha256: "5039f9e49def4f4f8438db031868800a13bf4c6246b62afdb0947f4c5478770e", bytes: 3_232 }),
] as const;

export type PiperVoice = (typeof PIPER_VOICES)[number];
export const isPiperVoice = (id: string) => PIPER_VOICES.some(entry => entry.id === id);

export type VoiceInstall = { phase: "idle" | "downloading" | "extracting" | "verifying" | "ready" | "failed" | "cancelled"; message: string; downloaded: number; total: number; error?: string };
const shared = globalThis as typeof globalThis & { sparkVoiceInstall?: { state: VoiceInstall; job?: Promise<void>; controller?: AbortController } };
const manager = () => shared.sparkVoiceInstall ??= { state: { phase: "idle", message: "", downloaded: 0, total: 0 } };

export const voiceInstallState = () => manager().state;

/** Which of the offered voices are already here, so Settings can say "installed" rather than offer it again. */
export function installedVoices(): string[] {
  try {
    const models = join(voiceHome(), "voices");
    return PIPER_VOICES.filter(entry => existsSync(join(models, entry.model.file)) && existsSync(join(models, entry.config.file))).map(entry => entry.id);
  } catch { return []; }
}

export const piperExecutable = () => join(voiceHome(), "piper", "piper.exe");

/** Hugging Face serves the voices; the same domain rule the speech models use, and the digest is the verdict. */
async function voiceFetch(address: string, signal: AbortSignal) {
  let url = new URL(address);
  for (let redirects = 0; redirects < 6; redirects += 1) {
    if (url.protocol !== "https:" || url.username || url.password || !huggingFaceHost(url.hostname)) throw new Error("Unexpected voice download host.");
    const response = await fetch(url, { redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(1_800_000)]), headers: { "user-agent": "RTX-Spark-voice-installer" } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location"); await response.body?.cancel();
      if (!location) throw new Error("Missing voice download location.");
      url = new URL(location, url); continue;
    }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`Voice download returned HTTP ${response.status}.`); }
    return response;
  }
  throw new Error("Too many voice download redirects.");
}

async function install(wanted: PiperVoice, signal: AbortSignal) {
  const current = manager();
  const update = (value: Partial<VoiceInstall>) => { Object.assign(current.state, value); signal.throwIfAborted(); };
  let stage = "";
  try {
    if (process.platform !== "win32") throw new Error("Automatic voice setup is Windows-only for now; point Settings at your own program.");
    if (!agentHome()) throw new Error("No profile folder to install a voice into.");
    const home = voiceHome();
    mkdirSync(home, { recursive: true });
    const disk = statfsSync(home);
    const total = PIPER.bytes + wanted.model.bytes + wanted.config.bytes;
    if (disk.bavail * disk.bsize < total * 3) throw new Error("Not enough disk space for a voice.");
    stage = join(home, `.install-${randomUUID()}`); mkdirSync(stage);

    update({ phase: "downloading", message: "Downloading Piper", downloaded: 0, total, error: "" });
    const zip = join(stage, "piper.zip");
    await saveVerifiedRuntime(await officialFetch(PIPER.url, signal), zip, { size: PIPER.bytes, digest: `sha256:${PIPER.sha256}` }, signal,
      bytes => { current.state.downloaded += bytes; });
    update({ phase: "extracting", message: "Installing Piper" });
    const unpacked = join(stage, "app"); mkdirSync(unpacked);
    await extractRuntimeZip(zip, unpacked, signal); await unlink(zip);

    // The archive holds a single `piper` folder; the executable has to be in it and has to be a real one.
    const exe = join(unpacked, "piper", "piper.exe");
    if (!existsSync(exe)) throw new Error("The Piper archive does not contain piper.exe.");
    assertNativePE(exe, "x64");

    const voices = join(stage, "voices"); mkdirSync(voices);
    for (const part of [wanted.model, wanted.config]) {
      update({ phase: "downloading", message: `Downloading ${part.file}`, downloaded: 0, total: part.bytes });
      await saveVerifiedRuntime(await voiceFetch(part.url, signal), join(voices, part.file), { size: part.bytes, digest: `sha256:${part.sha256}` }, signal,
        bytes => { current.state.downloaded += bytes; });
    }

    signal.throwIfAborted();
    // Into place first, and only then run it. Windows keeps a just-executed image open for a moment, and renaming the
    // folder out from under it fails with EPERM - which is how the first install of this ended.
    for (const name of ["piper", "voices"]) {
      const from = join(stage, name === "piper" ? "app" : name, ...(name === "piper" ? ["piper"] : []));
      const to = join(home, name);
      if (name === "voices" && existsSync(to)) { for (const file of readdirSync(from)) renameSync(join(from, file), join(to, file)); continue; }
      if (existsSync(to)) rmSync(to, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      renameSync(from, to);
    }

    update({ phase: "verifying", message: "Checking the voice" });
    await new Promise<void>((accept, reject) => {
      execFile(piperExecutable(), ["--help"], { timeout: 60_000, windowsHide: true, signal, env: commandEnvironment() },
        error => error && !String(error.message).includes("usage") ? reject(new Error(`Piper did not answer: ${String(error.message).slice(0, 200)}`)) : accept());
    });

    saveVoiceSettings({
      provider: "command", command: piperExecutable(), stdin: true,
      args: ["-m", VOICE_NAME, "-f", `${OUTPUT_PATH}.wav`, "-q"],
      voice: join(home, "voices", wanted.model.file),
    });
    log("info", "voice.installed", { voice: wanted.id });
    update({ phase: "ready", message: `Ready · ${wanted.label}` });
  } catch (error) {
    current.state.phase = signal.aborted ? "cancelled" : "failed";
    current.state.error = signal.aborted ? "Voice setup cancelled." : (error as Error).message;
    current.state.message = current.state.error;
    throw error;
  } finally {
    if (stage && existsSync(stage) && resolve(stage).startsWith(resolve(voiceHome()) + sep)
      && /^\.install-[a-f0-9-]+$/.test(stage.slice(stage.lastIndexOf(sep) + 1)) && !lstatSync(stage).isSymbolicLink()) {
      try { rmSync(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* An antivirus lock leaves it for manual cleanup. */ }
    }
  }
}

/** One setup at a time; a second caller joins the first rather than downloading the same voice twice. */
export function startVoiceSetup(id: string) {
  const wanted = PIPER_VOICES.find(entry => entry.id === id);
  if (!wanted) throw new Error("Unknown voice.");
  const current = manager();
  if (current.job) return current.state;
  const controller = new AbortController();
  current.controller = controller;
  current.job = install(wanted, controller.signal).finally(() => { current.job = undefined; current.controller = undefined; });
  current.job.catch(() => { /* The phase and error carry it. */ });
  return current.state;
}

export function cancelVoiceSetup() { manager().controller?.abort(); return manager().state; }
export async function settleVoiceSetup() { await manager().job?.catch(() => {}); }
