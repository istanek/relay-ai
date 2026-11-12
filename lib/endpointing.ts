/**
 * When a dictation has finished, decided from the loudness of the microphone alone.
 *
 * Not Silero, and deliberately. The model would run in the browser, which means shipping an ONNX runtime and a second
 * place for the speech models to live, to answer a question that is "has this person stopped talking" rather than "is
 * this speech" - and the recording is already going to whisper.cpp, which has Silero and uses it on what arrives
 * (lib/integrations/transcribe.ts). This is the part that has to run while the microphone is open, so it is the part that has to be
 * cheap: one number per 128 ms block, no allocation, no model.
 *
 * What it costs: a quiet voice in a loud room ends the recording early. That is why the button still stops it on a
 * click, why this can be turned off in Settings, and why the threshold is a multiple of the room rather than a
 * constant - a constant is what makes silence detection useless on a laptop with a fan.
 */
export type EndpointerState = "listening" | "speaking" | "stopped";

export type EndpointerOptions = {
  /** Silence after speech that ends the recording. Shorter than this and a pause mid-sentence cuts somebody off. */
  silenceMs?: number;
  /** A cough is not a dictation: below this much speech, silence is not an ending. */
  minSpeechMs?: number;
  /** A microphone left open is a 25 MB upload and a long wait; this is the backstop, not the usual path. */
  maxMs?: number;
  /** How long the room is measured for before anything counts as speech. */
  calibrateMs?: number;
};

/** Above this, loudness is somebody talking rather than a room, whatever the room measured. */
const CEILING = 0.05;
/** Below this, nothing is speech - a digital-silence floor would make every block speech. */
const MINIMUM = 0.012;

export function createEndpointer({ silenceMs = 1500, minSpeechMs = 400, maxMs = 180_000, calibrateMs = 400 }: EndpointerOptions = {}) {
  let floor = 0, elapsed = 0, speech = 0, quiet = 0, heard = false, state: EndpointerState = "listening";
  return {
    get state() { return state; },
    /** The level a block has to beat to be speech, for anything that wants to show what it is listening against. */
    get threshold() { return Math.max(floor * 3, MINIMUM); },
    /**
     * One block of audio, by its RMS and how long it was. Returns the state after it: "stopped" means the recording
     * is over and the caller should transcribe what it has.
     */
    feed(rms: number, durationMs: number): EndpointerState {
      if (state === "stopped") return state;
      elapsed += durationMs;
      // The room first: the loudest it gets while nobody is talking yet, capped so that starting to speak
      // immediately cannot raise the bar above every word that follows.
      if (elapsed <= calibrateMs) { floor = Math.min(CEILING, Math.max(floor, rms)); return state; }
      // And afterwards the quietest it gets, so a room that settles lowers the bar with it.
      floor = Math.min(floor, rms);
      if (rms >= this.threshold) { speech += durationMs; quiet = 0; heard = true; state = "speaking"; }
      else if (heard) { quiet += durationMs; }
      if (heard && quiet >= silenceMs && speech >= minSpeechMs) state = "stopped";
      if (elapsed >= maxMs) state = "stopped";
      return state;
    },
  };
}

/** The RMS of a block of samples, which is the one number the detector reads. */
export function blockLevel(samples: Float32Array | number[]): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) sum += samples[index] * samples[index];
  return Math.sqrt(sum / samples.length);
}
