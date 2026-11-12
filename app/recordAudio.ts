"use client";

/**
 * Recording in the one shape the model wants. whisper.cpp reads 16 kHz mono 16-bit PCM, the Web Audio API resamples to
 * whatever rate the context asks for, and so the conversion happens where the microphone already is - for nothing, and
 * without shipping ffmpeg to undo an Opus encode that never needed to happen (lib/integrations/transcribe.ts says the rest).
 *
 * Nothing is kept here either. The samples live in an array until the recording stops, go up as one request, and are
 * dropped; there is no MediaRecorder blob in a cache and nothing written to disk on this side.
 */
import { blockLevel, createEndpointer } from "@/lib/client/endpointing";

export const AUDIO_RATE = 16_000;

export type Recording = { blob: Blob; seconds: number };
export type Recorder = {
  /** Stops the microphone and returns what was said as a WAV, or null if there was nothing in it. */
  stop: () => Promise<Recording | null>;
  /** Stops the microphone and keeps nothing. */
  cancel: () => void;
};

const clamp = (value: number) => Math.max(-1, Math.min(1, value));

/** The WAV container, written by hand: 44 bytes of header is less code than any library that would do it. */
export function encodeWav(samples: Float32Array, rate = AUDIO_RATE) {
  const buffer = new ArrayBuffer(44 + samples.length * 2), view = new DataView(buffer);
  const text = (at: number, value: string) => { for (let index = 0; index < value.length; index += 1) view.setUint8(at + index, value.charCodeAt(index)); };
  text(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE");
  text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, samples.length * 2, true);
  for (let index = 0; index < samples.length; index += 1) {
    const value = clamp(samples[index]);
    view.setInt16(44 + index * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

/**
 * Chromium honours `sampleRate` on an AudioContext, so this normally does nothing. It is here because a browser that
 * does not would hand back 48 kHz samples in a header claiming 16 kHz, and whisper would transcribe a chipmunk - a
 * failure that looks like a bad model rather than a bad number.
 */
async function toTargetRate(samples: Float32Array<ArrayBuffer>, from: number) {
  if (from === AUDIO_RATE || !samples.length) return samples;
  const frames = Math.max(1, Math.round(samples.length * AUDIO_RATE / from));
  const offline = new OfflineAudioContext(1, frames, AUDIO_RATE);
  const source = offline.createBufferSource();
  const buffer = offline.createBuffer(1, samples.length, from);
  buffer.copyToChannel(samples, 0);
  source.buffer = buffer; source.connect(offline.destination); source.start();
  return (await offline.startRendering()).getChannelData(0).slice();
}

/**
 * `onLevel` is for the button's ring. `onSilence` is called once, when the detector decides the sentence is
 * over - the caller stops and transcribes; passing nothing keeps the recording open until it is stopped by hand.
 */
export async function startRecording(onLevel?: (level: number) => void, onSilence?: () => void): Promise<Recorder> {
  const stream = await navigator.mediaDevices.getUserMedia({
    // Dictation into a laptop, not a studio: the browser's own cleanup is better than anything done afterwards.
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  let context: AudioContext | null = null;
  const release = () => { for (const track of stream.getTracks()) track.stop(); };
  try {
    context = new AudioContext({ sampleRate: AUDIO_RATE });
    await context.audioWorklet.addModule("/dictation-worklet.js");
    const source = context.createMediaStreamSource(stream);
    const collector = new AudioWorkletNode(context, "dictation-collector", { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    // A silent sink. The graph is pulled from the destination, so a node connected to nothing is a node that never
    // runs; routing it through a gain of zero keeps it running without playing the speaker back at the microphone.
    const silence = context.createGain();
    silence.gain.value = 0;
    source.connect(collector); collector.connect(silence); silence.connect(context.destination);

    const blocks: Float32Array[] = [];
    let total = 0, ended = false;
    const endpointer = onSilence ? createEndpointer() : null;
    collector.port.onmessage = event => {
      const block = new Float32Array(event.data as ArrayBuffer);
      blocks.push(block); total += block.length;
      if (onLevel) { let peak = 0; for (const sample of block) peak = Math.max(peak, Math.abs(sample)); onLevel(peak); }
      // The detector reads loudness, not samples: one RMS per block, and it never sees the recording itself.
      if (endpointer && !ended && endpointer.feed(blockLevel(block), block.length / AUDIO_RATE * 1000) === "stopped") {
        ended = true;
        onSilence!();
      }
    };

    const close = async () => {
      collector.port.onmessage = null;
      source.disconnect(); collector.disconnect(); silence.disconnect();
      release();
      await context!.close().catch(() => { /* Already closed. */ });
    };

    return {
      async stop() {
        // Whatever the worklet is holding below a full block is the end of the last word.
        collector.port.postMessage("flush");
        await new Promise(resolve => setTimeout(resolve, 60));
        const rate = context!.sampleRate;
        await close();
        if (!total) return null;
        const joined = new Float32Array(total);
        let at = 0;
        for (const block of blocks) { joined.set(block, at); at += block.length; }
        const samples = await toTargetRate(joined, rate);
        return { blob: encodeWav(samples), seconds: samples.length / AUDIO_RATE };
      },
      cancel() { blocks.length = 0; total = 0; void close(); },
    };
  } catch (error) {
    release();
    await context?.close().catch(() => { /* Never opened. */ });
    throw error;
  }
}

export async function transcribeRecording(blob: Blob, signal?: AbortSignal): Promise<string> {
  const form = new FormData();
  form.append("audio", blob, "dictation.wav");
  const response = await fetch("/api/speech/transcribe", { method: "POST", body: form, signal });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "Transcription failed.");
  return String(result.text || "");
}
