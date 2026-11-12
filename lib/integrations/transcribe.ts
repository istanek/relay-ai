import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join, sep } from "node:path";
import { commandEnvironment } from "../security/commandEnvironment";
import { getSetting } from "../storage/db";
import { log } from "../platform/log";
import { installedWhisper, speechHome } from "./speechInstall";

/**
 * Turning a recording into text with the installed whisper.cpp. The audio arrives already in the one shape the model
 * wants - 16 kHz mono 16-bit PCM in a WAV container - because the browser is where the microphone is and the Web Audio
 * API can resample there for nothing. The alternative was shipping ffmpeg to undo what MediaRecorder's Opus did to it,
 * which is a second native dependency and a second thing to keep pinned, for a conversion we can simply not need.
 *
 * So the header is checked rather than trusted: we wrote the producer, but a request is a request, and a malformed or
 * enormous one should be refused here rather than handed to a binary.
 */
export const AUDIO_RATE = 16_000;
/** About thirteen minutes at 16 kHz mono 16-bit, which is far longer than anything anybody dictates into a composer. */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MIN_AUDIO_BYTES = 44 + AUDIO_RATE / 5 * 2; // A header and a fifth of a second; below that there is nothing to hear.

export const LANGUAGE = "speech.language";
export const AUTO_STOP = "speech.autoStop";
export const SPEAK_ANSWERS = "speech.speakAnswers";
/**
 * Whether a finished answer is read out without being asked. Off unless turned on: a voice that starts talking by
 * itself is a thing somebody chooses, not a default to discover in a quiet office.
 */
export const speaksAnswers = () => getSetting(SPEAK_ANSWERS) === "on";
/** Whether a recording ends itself when the sentence does (lib/client/endpointing.ts). On unless turned off. */
export const stopsOnSilence = () => getSetting(AUTO_STOP) !== "off";
/** `auto` detects per recording, which is what someone who dictates in two languages needs and costs one pass. */
export const speechLanguage = () => {
  const saved = getSetting(LANGUAGE) || "auto";
  return /^(auto|[a-z]{2})$/.test(saved) ? saved : "auto";
};

export type WavFacts = { rate: number; channels: number; bits: number; bytes: number; seconds: number };

/**
 * RIFF, walked chunk by chunk rather than read at fixed offsets: a WAV written by a browser can carry a `LIST` or a
 * `fact` chunk before the data, and a parser that assumes `data` starts at byte 44 reads the wrong bytes and blames
 * the model for the silence it then transcribes.
 */
export function readWav(bytes: Buffer): WavFacts {
  if (bytes.length < 44 || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WAVE") throw new Error("That recording is not a WAV file.");
  let format = 0, channels = 0, rate = 0, bits = 0, data = 0;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = bytes.toString("latin1", at, at + 4), size = bytes.readUInt32LE(at + 4), body = at + 8;
    if (id === "fmt " && size >= 16 && body + 16 <= bytes.length) {
      format = bytes.readUInt16LE(body); channels = bytes.readUInt16LE(body + 2);
      rate = bytes.readUInt32LE(body + 4); bits = bytes.readUInt16LE(body + 14);
    } else if (id === "data") {
      data = Math.min(size, bytes.length - body);
      break;
    }
    at = body + size + (size % 2); // Chunks are word-aligned; an odd size is followed by a pad byte.
  }
  if (format !== 1 || bits !== 16 || channels !== 1 || rate !== AUDIO_RATE) throw new Error(`That recording must be ${AUDIO_RATE} Hz mono 16-bit PCM.`);
  if (!data) throw new Error("That recording contains no audio.");
  return { rate, channels, bits, bytes: data, seconds: data / (rate * channels * (bits / 8)) };
}

/**
 * whisper.cpp prints the transcript to stdout and everything else to stderr, which `-np` already quiets. What it does
 * still print are the bracketed markers for what it heard and chose not to transcribe - `[BLANK_AUDIO]`, `(wind
 * blowing)` - and those are not words anybody meant to say into a composer.
 */
export function cleanTranscript(output: string) {
  return output.split("\n").map(line => {
    const trimmed = line.trim();
    // With -nt each segment is its own line, so a marker is a whole line: that is what makes it safe to drop the line
    // rather than to hunt for brackets inside a sentence, where "plan (b)" is what somebody said.
    if (/^[[(][^\])]*[\])]$/.test(trimmed)) return "";
    // Belt: whisper's own tokens keep their shouting shape wherever they land.
    return trimmed.replace(/\[(?:[A-Z]+_)*[A-Z]+\]/g, "").trim();
  }).filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
}

const threads = () => Math.max(2, Math.min(8, availableParallelism() - 1));

export type Transcript = { text: string; ms: number; seconds: number; language: string };

export async function transcribe(wav: Buffer, { language = speechLanguage(), signal }: { language?: string; signal?: AbortSignal } = {}): Promise<Transcript> {
  // The request is checked before the machine is: what arrived is wrong or right on its own terms, and a caller
  // should get the same answer about it whether or not anything happens to be installed here.
  if (wav.length > MAX_AUDIO_BYTES) throw new Error("That recording is too long to transcribe.");
  if (wav.length < MIN_AUDIO_BYTES) throw new Error("That recording is too short to transcribe.");
  const facts = readWav(wav);
  if (!/^(auto|[a-z]{2})$/.test(language)) throw new Error("Unknown transcription language.");
  const installed = installedWhisper();
  if (!installed) throw new Error("Speech recognition is not set up yet. Install it in Settings.");
  if (!installed.modelPath) throw new Error("The speech model is missing. Reinstall speech recognition in Settings.");

  // Beside the runtime rather than in the system temp folder: the recording is the user's voice, it lives for one
  // call, and it is deleted in a finally - but if a crash leaves one behind, it should be inside the profile.
  const folder = join(speechHome(), ".audio");
  mkdirSync(folder, { recursive: true });
  const path = join(folder, `${randomUUID()}.wav`);
  const started = Date.now();
  try {
    writeFileSync(path, wav);
    const output = await new Promise<string>((accept, reject) => {
      // --vad when the model is there, which is what keeps a pause from being transcribed. Measured on this machine:
      // 69 seconds of two sentences with a minute of room tone between them gave a third sentence nobody said -
      // "This is where the fox jumps over the lazy dog" - and took 3,403 ms. With VAD: the two real sentences, and
      // 1,552 ms. An install from before this was pinned has no model and simply does not pass the flag.
      //
      // The padding is not the default 30 ms, which clipped "The" off the start of an utterance in the same test.
      const vad = installed.vadPath ? ["--vad", "--vad-model", installed.vadPath, "--vad-speech-pad-ms", "200"] : [];
      execFile(installed.path, ["-m", installed.modelPath, "-f", path, "-l", language, "-t", String(threads()), "-np", "-nt", "-sns", ...vad],
        // Generous: the CPU build does five seconds of speech in about a second, but a cold model load on a busy
        // machine is slower, and a timeout that fires on a long dictation would lose the whole recording.
        { timeout: 300_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, signal, env: commandEnvironment() },
        (error, stdout, stderr) => error ? reject(new Error(`Transcription failed: ${String(stderr || error.message).slice(-400)}`)) : accept(stdout));
    });
    const text = cleanTranscript(output), ms = Date.now() - started;
    // The recording is not logged and neither is what it said; how long it was and how long it took is what a slow
    // machine needs to show.
    log("info", "speech.transcribed", { ms, seconds: Math.round(facts.seconds * 10) / 10, language, characters: text.length });
    return { text, ms, seconds: facts.seconds, language };
  } finally {
    if (path.startsWith(join(speechHome(), ".audio") + sep)) { try { rmSync(path, { force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* Deleted on the next successful call. */ } }
  }
}
