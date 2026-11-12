"use client";

import { MAX_SPOKEN, SpeechSourceChangedError, StreamingSpeechChunks, nextSpeechRequest, speechChunks } from "@/lib/integrations/speechChunks";

/** One cancellable reading for the window, including gaps while an answer is still being written. */
export type Speaking = { id: string; playing: boolean; phase: "waiting" | "synthesizing" | "playing" };
export type SpeakingListener = (speaking: Speaking | null) => void;
export type SpeechCompletion = "completed" | "cancelled";
type SpeechErrorListener = (id: string, error: string | null) => void;

type Playback = Speaking & {
  controller: AbortController;
  audio: HTMLAudioElement | null;
  chunks: string[];
  splitter: StreamingSpeechChunks | null;
  done: boolean;
  wake: (() => void) | null;
  prefetch: Promise<Blob> | null;
  /** Whether the first request has gone: it alone is never merged with the sentences queued behind it. */
  requested: boolean;
  completion: Promise<SpeechCompletion>;
  resolve: (reason: SpeechCompletion) => void;
  reject: (failure: unknown) => void;
};

const listeners = new Set<SpeakingListener>();
const errorListeners = new Set<SpeechErrorListener>();
const errors = new Map<string, string>();
let current: Playback | null = null;

export const speakingState = (): Speaking | null => current
  ? { id: current.id, playing: current.playing, phase: current.phase } : null;
export const speakingId = () => current?.id ?? null;
export const speechError = (id: string): string | null => errors.get(id) ?? null;

function announce() { for (const listener of listeners) listener(speakingState()); }

export function onSpeaking(listener: SpeakingListener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function onSpeechError(listener: SpeechErrorListener) {
  errorListeners.add(listener);
  return () => { errorListeners.delete(listener); };
}

function reportError(id: string, error: string | null) {
  if (error) {
    errors.set(id, error);
    // Errors are transient UI state, not a second unbounded conversation archive.
    if (errors.size > 100) errors.delete(errors.keys().next().value!);
  } else errors.delete(id);
  for (const listener of errorListeners) listener(id, error);
}

function active(playback: Playback) { return current === playback && !playback.controller.signal.aborted; }

function phase(playback: Playback, value: Speaking["phase"]) {
  if (!active(playback) || playback.phase === value) return;
  playback.phase = value;
  playback.playing = value === "playing";
  announce();
}

function finish(playback: Playback, failure?: unknown, reason: SpeechCompletion = "cancelled") {
  if (!active(playback)) return;
  current = null;
  // Release fetch, playback, and the idle waiter. Always settle the caller's promise.
  playback.controller.abort();
  playback.chunks.length = 0;
  playback.prefetch = null;
  playback.wake?.();
  if (failure !== undefined) {
    reportError(playback.id, failure instanceof Error ? failure.message : "The voice did not answer.");
    playback.reject(failure);
  } else playback.resolve(reason);
  announce();
}

export function stopSpeaking() { if (current) finish(current); }

async function synthesise(text: string, signal: AbortSignal): Promise<Blob> {
  const response = await fetch("/api/speech/speak", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }), signal,
  });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "The voice did not answer.");
  return response.blob();
}

function playBlob(blob: Blob, playback: Playback): Promise<void> {
  if (!active(playback)) return Promise.resolve();
  const { signal } = playback.controller;
  const url = URL.createObjectURL(blob);
  let audio: HTMLAudioElement;
  try { audio = new Audio(url); }
  catch (failure) { URL.revokeObjectURL(url); throw failure; }
  playback.audio = audio;
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const settle = (failure?: unknown) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", aborted);
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.src = "";
      if (playback.audio === audio) playback.audio = null;
      URL.revokeObjectURL(url);
      if (failure !== undefined) reject(failure);
      else resolve();
    };
    const aborted = () => settle();
    signal.addEventListener("abort", aborted, { once: true });
    audio.onended = () => settle();
    audio.onerror = () => settle(new Error("That audio could not be played."));
    phase(playback, "playing");
    if (!active(playback)) { settle(); return; }
    try { Promise.resolve(audio.play()).catch(settle); }
    catch (failure) { settle(failure); }
  });
}

/** Exactly one pending synthesis, including a sentence that arrives while current audio plays. */
function prefetch(playback: Playback) {
  if (!active(playback) || playback.prefetch || !playback.chunks.length) return;
  playback.prefetch = synthesise(nextSpeechRequest(playback.chunks, !playback.requested)!, playback.controller.signal);
  playback.requested = true;
  // Playback may fail before the runner awaits this promise; consume and report its rejection either way.
  playback.prefetch.catch(failure => { if (active(playback)) finish(playback, failure); });
}

async function run(playback: Playback) {
  try {
    while (active(playback)) {
      prefetch(playback);
      if (!playback.prefetch) {
        if (playback.done) { finish(playback, undefined, "completed"); return; }
        phase(playback, "waiting");
        if (!active(playback)) return;
        await new Promise<void>(resolve => { playback.wake = resolve; });
        playback.wake = null;
        continue;
      }
      phase(playback, "synthesizing");
      const next = playback.prefetch;
      const blob = await next;
      if (!active(playback)) return;
      playback.prefetch = null;
      prefetch(playback);
      await playBlob(blob, playback);
    }
  } catch (failure) {
    // Preserve the failure before cleanup aborts the shared controller.
    if (active(playback)) finish(playback, failure);
  }
}

function begin(id: string, chunks: string[], streaming: boolean): Playback {
  stopSpeaking();
  reportError(id, null);
  let resolve!: (reason: SpeechCompletion) => void, reject!: (failure: unknown) => void;
  const completion = new Promise<SpeechCompletion>((accept, decline) => { resolve = accept; reject = decline; });
  const playback: Playback = {
    id, playing: false, phase: "waiting", controller: new AbortController(), audio: null,
    chunks, splitter: streaming ? new StreamingSpeechChunks() : null, done: !streaming,
    wake: null, prefetch: null, requested: false, completion, resolve, reject,
  };
  current = playback;
  announce();
  void run(playback);
  return playback;
}

/** Begin once per response. Distinguishes a drained queue from cancellation; synthesis/playback failures reject. */
export function startStreamingSpeech(id: string): Promise<SpeechCompletion> {
  if (current?.id === id && current.splitter) return current.completion;
  return begin(id, [], true).completion;
}

/** Updates never create a reading: stopped messages stay stopped when more tokens arrive. */
export function updateStreamingSpeech(id: string, text: string, options: { done?: boolean } = {}) {
  const playback = current;
  if (!playback || playback.id !== id || !playback.splitter || playback.done) return;
  try {
    playback.chunks.push(...playback.splitter.update(text, options));
    playback.done = options.done === true;
    // A newly completed sentence can be prepared immediately while existing audio plays.
    prefetch(playback);
    playback.wake?.();
  } catch (failure) {
    // Revised text invalidates the queue. Never continue obsolete text or replay the spoken prefix.
    finish(playback, failure instanceof SpeechSourceChangedError ? undefined : failure);
  }
}

/** Manual reading retains full-answer chunking and the whole-answer cost limit. */
export async function speakText(id: string, text: string): Promise<void> {
  stopSpeaking();
  const pieces = speechChunks(text);
  if (!pieces.length) throw new Error("There is nothing to read.");
  if (pieces.reduce((total, piece) => total + piece.length, 0) > MAX_SPOKEN) throw new Error("That is too long to read aloud.");
  await begin(id, pieces, false).completion;
}
