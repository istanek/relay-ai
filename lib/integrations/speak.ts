import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { commandEnvironment } from "../security/commandEnvironment";
import { getSetting, setSetting } from "../storage/db";
import { saveConfigValues, validateApiKey } from "../security/credentials";
import { log } from "../platform/log";
import { speechHome } from "./speechInstall";
import { MAX_SPOKEN } from "./speechChunks";

/**
 * Reading an answer out loud, by handing the text to something that turns it into a file.
 *
 * Four providers, because the honest answer to "which voice" depends on what you mind paying with.
 *
 * `openai` and `elevenlabs` are services: an API key, and the answer leaves this machine to be read. They are here
 * because the offline ones are not good enough to listen to - a local Piper voice was shipped for a day and the first
 * person to hear it said so in one word - and because a key in a field is less setup than a model download.
 *
 * `windows` is the synthesiser Windows ships: free, offline, and worse. It is a way to hear the feature work.
 *
 * `command` is anything else that turns text into audio - Kokoro, Piper, an NVIDIA model, a script. It stays because
 * a release that picks one local engine picks it for everybody and pins it for ever. It is an executable and a list
 * of arguments rather than a shell line: a command template with the text pasted into it is a shell injection with
 * extra steps, and the text here is whatever a model just wrote.
 */
export type VoiceProvider = "off" | "windows" | "openai" | "elevenlabs" | "command";
export type VoiceSettings = {
  provider: VoiceProvider;
  /** The command provider's program, its arguments, and whether the text goes on its standard input. */
  command: string; args: string[]; stdin: boolean;
  /** A voice name: a Windows voice, an OpenAI voice, an ElevenLabs voice id, or whatever {voice} means to a program. */
  voice: string;
  /** The service's model, and where to reach it. Both have sensible defaults; the base URL is for an OpenAI-compatible
   *  service that is not OpenAI. */
  model: string; baseUrl: string;
  /** Whether a key is stored for the chosen service. The key itself never comes back out. */
  keyConfigured: boolean;
};

const PROVIDER = "speech.voiceProvider", COMMAND = "speech.voiceCommand", ARGS = "speech.voiceArgs", VOICE = "speech.voiceName",
  STDIN = "speech.voiceStdin", MODEL = "speech.voiceModel", BASE = "speech.voiceBaseUrl";

/**
 * The key lives where every other key does: encrypted in the profile's store with a marker in config.env
 * (lib/security/secretStore.ts), never in SQLite, never returned to the browser, and kept out of what a model's commands can
 * read (lib/security/commandEnvironment.ts). One name per service, so switching between them does not throw the other away.
 */
const KEY_NAMES: Record<string, string> = { openai: "SPEECH_OPENAI_KEY", elevenlabs: "SPEECH_ELEVENLABS_KEY" };
export const voiceKeyName = (provider: string) => KEY_NAMES[provider] ?? "";
const voiceKey = (provider: string) => (process.env[voiceKeyName(provider)] ?? "").trim();

/**
 * A voice name means something different to each provider - "alloy" to OpenAI, "Microsoft Zira Desktop" to Windows,
 * a file path to Piper - so each keeps its own. Sharing one field meant switching provider carried the last one's
 * name across, and Windows was asked for a voice called "alloy".
 */
const scoped = (name: string, provider: string) => `${name}.${provider}`;

/**
 * OpenAI's voices are a fixed list it publishes, so they are here rather than fetched: there is no endpoint that
 * returns them, and nobody should have to type "shimmer" from memory. ElevenLabs' are per account, so those are
 * asked for with the key (`listVoices`).
 */
export const OPENAI_VOICES = ["marin", "cedar", "alloy", "ash", "ballad", "coral", "echo", "fable", "onyx", "nova", "sage", "shimmer", "verse"] as const;
/**
 * The older models speak a smaller set, and OpenAI refuses the rest with a 400 at the first answer - which is what
 * happened, with tts-1 asked for a voice only gpt-4o-mini-tts has. Which voices go with which model is therefore not
 * a note in the interface but a rule here, enforced on save and used to build the list.
 */
const TTS1_VOICES = ["alloy", "ash", "coral", "echo", "fable", "onyx", "nova", "sage", "shimmer"] as const;
export const openaiVoicesFor = (model: string): string[] =>
  model === "tts-1" || model === "tts-1-hd" ? [...TTS1_VOICES] : [...OPENAI_VOICES];
export const OPENAI_MODELS = ["gpt-4o-mini-tts", "tts-1", "tts-1-hd"] as const;
export const ELEVENLABS_MODELS = ["eleven_multilingual_v2", "eleven_turbo_v2_5", "eleven_flash_v2_5"] as const;

/** Which voices each OpenAI model speaks, so the list in Settings follows the model without asking the server. */
export const OPENAI_VOICE_CHOICES: Record<string, string[]> =
  Object.fromEntries(OPENAI_MODELS.map(model => [model, openaiVoicesFor(model)]));

/** What each service answers to when nothing else is said. */
export const VOICE_DEFAULTS: Record<string, { model: string; voice: string; baseUrl: string }> = {
  openai: { model: "gpt-4o-mini-tts", voice: "alloy", baseUrl: "https://api.openai.com/v1" },
  elevenlabs: { model: "eleven_multilingual_v2", voice: "21m00Tcm4TlvDq8ikWAM", baseUrl: "https://api.elevenlabs.io/v1" },
};
/** What the arguments may carry. Anything else is passed through untouched. */
export const TEXT_PATH = "{text_path}", OUTPUT_PATH = "{output_path}", VOICE_NAME = "{voice}";

/** `as` reads another provider's stored voice without switching to it, which is what Settings shows when you pick it. */
export function voiceSettings(as?: VoiceProvider): VoiceSettings {
  const provider = as ?? getSetting(PROVIDER);
  let args: string[] = [];
  try { const stored = JSON.parse(getSetting(ARGS) || "[]"); if (Array.isArray(stored)) args = stored.map(String); } catch { /* A damaged list reads as none. */ }
  const chosen: VoiceProvider = ["windows", "openai", "elevenlabs", "command"].includes(provider ?? "") ? provider as VoiceProvider : "off";
  const fallback = VOICE_DEFAULTS[chosen];
  return {
    provider: chosen,
    command: getSetting(COMMAND) || "", args,
    voice: getSetting(scoped(VOICE, chosen)) || fallback?.voice || "",
    // A program that reads its text from standard input rather than from a file - Piper is one - needs no {text_path}.
    stdin: getSetting(STDIN) === "on",
    model: getSetting(scoped(MODEL, chosen)) || fallback?.model || "",
    baseUrl: getSetting(scoped(BASE, chosen)) || fallback?.baseUrl || "",
    keyConfigured: Boolean(voiceKey(chosen)),
  };
}

/**
 * `key` is write-only: it is saved where keys go and never read back. `removeKey` clears the one for this provider.
 */
/** Every provider's stored voice, so choosing one in Settings shows what it had rather than a blank form. */
export const voiceSettingsByProvider = () => Object.fromEntries(
  (["windows", "openai", "elevenlabs", "command"] as const).map(provider => [provider, voiceSettings(provider)]));

export function saveVoiceSettings(input: Partial<VoiceSettings> & { key?: string; removeKey?: boolean }): VoiceSettings {
  const next = { ...voiceSettings(), ...input };
  if (!["off", "windows", "openai", "elevenlabs", "command"].includes(next.provider)) throw new Error("Unknown voice provider.");
  if (next.provider === "openai" || next.provider === "elevenlabs") {
    if (!next.model.trim()) throw new Error("Name the model that speaks the text.");
    if (!next.voice.trim()) throw new Error("Name the voice.");
    if (next.provider === "openai" && next.baseUrl.trim().startsWith("https://api.openai.com")) {
      const allowed = openaiVoicesFor(next.model.trim());
      if (!allowed.includes(next.voice.trim())) {
        throw new Error(`${next.model.trim()} speaks ${allowed.join(", ")} — not ${next.voice.trim()}.`);
      }
    }
    const base = next.baseUrl.trim();
    try {
      const url = new URL(base);
      // A key is sent with every request, so it goes over TLS - or to this machine, where an API-compatible server of
      // one's own can live and nothing leaves. No credentials smuggled into the address either way.
      const loopback = url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
      if ((url.protocol !== "https:" && !loopback) || url.username || url.password) throw new Error("x");
    } catch { throw new Error("The service address must be an https:// URL, or http:// on this machine."); }
    if (typeof input.key === "string" && input.key.trim()) {
      saveConfigValues({ [voiceKeyName(next.provider)]: validateApiKey(input.key) });
    } else if (input.removeKey) {
      saveConfigValues({ [voiceKeyName(next.provider)]: "" }, [voiceKeyName(next.provider)]);
    }
    if (!voiceKey(next.provider)) throw new Error("Add the API key for this service.");
  }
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
  setSetting(ARGS, JSON.stringify(next.args)); setSetting(STDIN, next.stdin ? "on" : "off");
  setSetting(scoped(VOICE, next.provider), next.voice.trim());
  setSetting(scoped(MODEL, next.provider), next.model.trim());
  setSetting(scoped(BASE, next.provider), next.baseUrl.trim());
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

/** Longer than anybody wants read to them in one go; the browser applies the same limit (lib/integrations/speechChunks.ts). */
export { MAX_SPOKEN };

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

/**
 * The two services, which are one request each. Nothing of the answer is kept here; it is sent to be read and the
 * audio comes straight back - the one place in this feature where the text leaves the machine, which Settings says
 * plainly beside the choice.
 */
async function service(settings: VoiceSettings, spoken: string, signal?: AbortSignal): Promise<Spoken> {
  const key = (process.env[voiceKeyName(settings.provider)] ?? "").trim();
  if (!key) throw new Error("Add the API key for this service in Settings.");
  const base = settings.baseUrl.replace(/\/+$/, "");
  const openai = settings.provider === "openai";
  const url = openai ? `${base}/audio/speech` : `${base}/text-to-speech/${encodeURIComponent(settings.voice)}`;
  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(openai ? { authorization: `Bearer ${key}` } : { "xi-api-key": key }),
    },
    body: JSON.stringify(openai
      ? { model: settings.model, voice: settings.voice, input: spoken, response_format: "mp3" }
      : { text: spoken, model_id: settings.model }),
    // Long enough for a paragraph on a slow link, short enough that a wedged service does not hold the run.
    signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(120_000)]),
    });
  } catch (error) {
    // A blocked host, a proxy, no network: "fetch failed" on its own tells somebody nothing about what to try next.
    if ((error as Error).name === "TimeoutError") throw new Error(`${new URL(url).host} did not answer within two minutes.`);
    throw new Error(`Could not reach ${new URL(url).host}: ${(error as Error).message}. Check the address, a proxy, or whether this network allows it.`);
  }
  if (!response.ok) {
    // What the service said, not what we guessed - an expired key and an unknown voice look the same otherwise - but
    // the sentence out of its JSON rather than the JSON. A wall of it ends up in a chat message, where it wraps badly
    // and buries the one line that says what to do.
    const body = (await response.text().catch(() => "")).trim();
    let detail = "";
    try {
      const parsed = JSON.parse(body) as { error?: { message?: string } | string; detail?: { message?: string } | string; message?: string };
      const found = typeof parsed.error === "string" ? parsed.error : parsed.error?.message
        ?? (typeof parsed.detail === "string" ? parsed.detail : parsed.detail?.message) ?? parsed.message;
      if (found) detail = String(found);
    } catch { detail = body; }
    detail = detail.replace(/\s+/g, " ").trim().slice(0, 200);
    throw new Error(`${new URL(url).host} answered HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  const audio = Buffer.from(await response.arrayBuffer());
  if (!audio.length) throw new Error("The voice service returned no audio.");
  const ms = Date.now() - started;
  log("info", "speech.spoken", { provider: settings.provider, characters: spoken.length, bytes: audio.length, ms });
  return { audio, type: response.headers.get("content-type")?.split(";")[0]?.trim() || sniff(audio), ms };
}

/**
 * The voices this key can use. OpenAI's are the published list; ElevenLabs' come from the account, because they are
 * whatever that account has made or saved - a voice id is not something to copy out of a web page by hand.
 */
export async function listVoices(provider: VoiceProvider, signal?: AbortSignal): Promise<{ id: string; label: string }[]> {
  if (provider === "openai") {
    return openaiVoicesFor(voiceSettings("openai").model)
      .map(id => ({ id, label: id === "marin" || id === "cedar" ? `${id} · best quality` : id }));
  }
  if (provider !== "elevenlabs") return [];
  const settings = voiceSettings("elevenlabs");
  const key = (process.env[voiceKeyName("elevenlabs")] ?? "").trim();
  if (!key) return [];
  try {
    const response = await fetch(`${settings.baseUrl.replace(/\/+$/, "")}/voices`, {
      headers: { "xi-api-key": key },
      signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(20_000)]),
    });
    if (!response.ok) return [];
    const body = await response.json() as { voices?: { voice_id?: string; name?: string; labels?: Record<string, string> }[] };
    return (body.voices ?? []).filter(voice => voice.voice_id).map(voice => ({
      id: String(voice.voice_id),
      label: [voice.name, voice.labels?.language, voice.labels?.accent].filter(Boolean).join(" · ") || String(voice.voice_id),
    }));
  } catch { return []; }
}

export async function speak(text: string, { signal }: { signal?: AbortSignal } = {}): Promise<Spoken> {
  const settings = voiceSettings();
  if (settings.provider === "off") throw new Error("No voice is set up yet. Choose one in Settings.");
  const spoken = text.trim();
  if (!spoken) throw new Error("There is nothing to read.");
  if (spoken.length > MAX_SPOKEN) throw new Error("That is too long to read aloud.");
  if (settings.provider === "openai" || settings.provider === "elevenlabs") return service(settings, spoken, signal);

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
