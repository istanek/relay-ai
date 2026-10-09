import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { commandEnvironment } from "./commandEnvironment";
import { getSetting, setSetting } from "./db";
import { log } from "./log";
import { speechHome } from "./speechInstall";

/**
 * Reading an answer out loud, by handing the text to something that turns it into a file.
 *
 * There is no built-in engine and there is not going to be one. The good voices - Kokoro, Piper, an NVIDIA model -
 * are each a Python environment and a model download with their own opinions, and a release that picked one would be
 * picking it for everybody and pinning it for ever. So the provider is configuration: an executable, its arguments,
 * and two placeholders for the file it reads and the file it writes. That is the same shape as an MCP server
 * (lib/mcpServers.ts), down to being a list of arguments rather than a shell line - a command template with the
 * user's text pasted into it is a shell injection with extra steps, and the text here is whatever a model just wrote.
 *
 * Windows ships a synthesiser, so there is something to hear before any of that is set up. It is robotic and, on this
 * machine, speaks only English; it is a way to see the feature work, not the reason to use it.
 */
export type VoiceProvider = "off" | "windows" | "command";
export type VoiceSettings = { provider: VoiceProvider; command: string; args: string[]; voice: string; stdin: boolean };

const PROVIDER = "speech.voiceProvider", COMMAND = "speech.voiceCommand", ARGS = "speech.voiceArgs", VOICE = "speech.voiceName", STDIN = "speech.voiceStdin";
/** What the arguments may carry. Anything else is passed through untouched. */
export const TEXT_PATH = "{text_path}", OUTPUT_PATH = "{output_path}", VOICE_NAME = "{voice}";

export function voiceSettings(): VoiceSettings {
  const provider = getSetting(PROVIDER);
  let args: string[] = [];
  try { const stored = JSON.parse(getSetting(ARGS) || "[]"); if (Array.isArray(stored)) args = stored.map(String); } catch { /* A damaged list reads as none. */ }
  return {
    provider: provider === "windows" || provider === "command" ? provider : "off",
    command: getSetting(COMMAND) || "", args, voice: getSetting(VOICE) || "",
    // Piper, which is the obvious thing to point this at, has no input-file option at all: it reads the text from
    // standard input. Found by trying to use it. A provider that works that way does not need {text_path}.
    stdin: getSetting(STDIN) === "on",
  };
}

export function saveVoiceSettings(input: Partial<VoiceSettings>): VoiceSettings {
  const next = { ...voiceSettings(), ...input };
  if (!["off", "windows", "command"].includes(next.provider)) throw new Error("Unknown voice provider.");
  if (!Array.isArray(next.args) || next.args.length > 64 || next.args.some(value => typeof value !== "string" || value.length > 1024)) {
    throw new Error("Voice arguments must be a list of up to 64 short strings.");
  }
  if (next.provider === "command") {
    if (!next.command.trim()) throw new Error("Choose the program that speaks the text.");
    // An argument list is only safe while it stays a list: a program resolved through PATH lookup rules is one thing,
    // a relative path interpreted against whatever the working directory happens to be is another.
    if (next.command.includes("/") || next.command.includes("\\")) {
      if (!isAbsolute(next.command)) throw new Error("Give the program's full path, or just its name to find it on PATH.");
      if (!existsSync(next.command)) throw new Error("That program is not there.");
    }
    if (!next.args.some(value => value.includes(OUTPUT_PATH))) throw new Error(`One argument must contain ${OUTPUT_PATH}, where the program writes the audio.`);
    if (!next.stdin && !next.args.some(value => value.includes(TEXT_PATH))) throw new Error(`One argument must contain ${TEXT_PATH}, or the text has to go on standard input.`);
  }
  setSetting(PROVIDER, next.provider); setSetting(COMMAND, next.command.trim());
  setSetting(ARGS, JSON.stringify(next.args)); setSetting(VOICE, next.voice.trim()); setSetting(STDIN, next.stdin ? "on" : "off");
  return voiceSettings();
}

/**
 * The Windows synthesiser, as a fixed script with its paths in the environment. Never interpolated: the text is a
 * file this wrote, and the script reads it - so an answer containing a quote, a backtick or a `$(…)` is a sentence
 * rather than a command.
 */
const WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$speech = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  if ($env:SPARK_VOICE_NAME) { $speech.SelectVoice($env:SPARK_VOICE_NAME) }
  $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(22050, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
  $speech.SetOutputToWaveFile($env:SPARK_VOICE_OUTPUT, $format)
  $speech.Speak([IO.File]::ReadAllText($env:SPARK_VOICE_TEXT, [Text.Encoding]::UTF8))
} finally { $speech.Dispose() }
`;

const powerShell = () => join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

/** Names the installed Windows voices, so Settings can offer them instead of asking somebody to guess one. */
export async function windowsVoices(signal?: AbortSignal): Promise<string[]> {
  if (process.platform !== "win32") return [];
  const script = String.raw`Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name + "|" + $_.VoiceInfo.Culture }`;
  return new Promise(accept => {
    execFile(powerShell(), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
      { timeout: 20_000, windowsHide: true, signal, env: commandEnvironment() },
      (error, stdout) => accept(error ? [] : stdout.split("\n").map(line => line.trim()).filter(Boolean)));
  });
}

/** Longer than anybody wants read to them in one go, and far longer than a model's answer. */
export const MAX_SPOKEN = 20_000;

export type Spoken = { audio: Buffer; type: string; ms: number };

const AUDIO_TYPES: Record<string, string> = { wav: "audio/wav", mp3: "audio/mpeg", ogg: "audio/ogg", opus: "audio/ogg", flac: "audio/flac" };

/** A provider that named no extension still wrote something; this is what it was, by its first bytes. */
function sniff(audio: Buffer): string {
  const head = audio.toString("latin1", 0, 4);
  if (head === "RIFF") return "audio/wav";
  if (head === "OggS") return "audio/ogg";
  if (head === "fLaC") return "audio/flac";
  if (head.startsWith("ID3") || (audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0)) return "audio/mpeg";
  return "application/octet-stream";
}

export async function speak(text: string, { signal }: { signal?: AbortSignal } = {}): Promise<Spoken> {
  const settings = voiceSettings();
  if (settings.provider === "off") throw new Error("No voice is set up yet. Choose one in Settings.");
  const spoken = text.trim();
  if (!spoken) throw new Error("There is nothing to read.");
  if (spoken.length > MAX_SPOKEN) throw new Error("That is too long to read aloud.");

  // Beside the runtime, like the recordings: both files live for one call and are deleted in a finally.
  const folder = join(speechHome(), ".voice");
  mkdirSync(folder, { recursive: true });
  const id = randomUUID();
  const textPath = join(folder, `${id}.txt`);
  // `{output_path}` is a path without an extension, so a provider that insists on one writes `{output_path}.mp3` and
  // gets it. Whatever follows the placeholder is the extension, and the extension is what names the type.
  const stem = join(folder, id);
  const suffix = settings.provider === "windows" ? ".wav"
    : settings.args.find(value => value.includes(OUTPUT_PATH))!.split(OUTPUT_PATH).at(-1)!.match(/^\.[A-Za-z0-9]{2,5}/)?.[0] ?? "";
  const outputPath = stem + suffix;
  const started = Date.now();
  try {
    writeFileSync(textPath, spoken, "utf8");
    const environment = { ...commandEnvironment(), SPARK_VOICE_TEXT: textPath, SPARK_VOICE_OUTPUT: outputPath, SPARK_VOICE_NAME: settings.voice };
    const [file, args] = settings.provider === "windows"
      ? [powerShell(), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", WINDOWS_SCRIPT]]
      : [settings.command, settings.args.map(value => value.split(TEXT_PATH).join(textPath).split(OUTPUT_PATH).join(stem).split(VOICE_NAME).join(settings.voice))];

    await new Promise<void>((accept, reject) => {
      const child = execFile(file, args, { timeout: 180_000, maxBuffer: 1024 * 1024, windowsHide: true, signal, env: environment },
        error => error ? reject(new Error(`The voice did not answer: ${String(error.message).slice(-300)}`)) : accept());
      // The file is written either way, so a provider can take the text from whichever it prefers.
      if (settings.provider === "command" && settings.stdin) { child.stdin?.end(spoken, "utf8"); }
    });
    if (!existsSync(outputPath) || !statSync(outputPath).size) throw new Error("The voice wrote no audio.");
    const audio = readFileSync(outputPath);
    const ms = Date.now() - started;
    const type = AUDIO_TYPES[suffix.slice(1).toLowerCase()] || sniff(audio);
    // What was said is not logged, only that something was and how long it took.
    log("info", "speech.spoken", { provider: settings.provider, characters: spoken.length, bytes: audio.length, ms });
    return { audio, type, ms };
  } finally {
    for (const path of [textPath, outputPath]) {
      if (path.startsWith(folder + sep)) { try { rmSync(path, { force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* Deleted on the next call. */ } }
    }
  }
}
