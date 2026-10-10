"use client";

import { MAX_SPOKEN, speechChunks } from "@/lib/speechChunks";

/**
 * One voice at a time, for the whole window.
 *
 * Reading an answer out loud started as a button on a message, where each button could own its own audio because only
 * one was ever pressed. Then answers started being read as they finish, and two things can now ask to speak: a button
 * somebody pressed, and a run that just ended. Without somewhere shared to put it, they talk over each other and
 * neither knows to stop.
 *
 * So: the window has one reading. Starting another ends the first, anything can stop it, and whoever is showing a
 * Stop button hears about it.
 *
 * The reading is announced the moment it is asked for, not when the first sound arrives. A synthesiser takes seconds,
 * and in those seconds the old version offered nothing to press: no Stop, no sign anything was happening, and a second
 * click started a second reading. Being able to stop it before it starts is the point.
 */
export type Speaking = { id: string; playing: boolean };
export type SpeakingListener = (speaking: Speaking | null) => void;

const listeners = new Set<SpeakingListener>();
let current: { id: string; playing: boolean; controller: AbortController; audio: HTMLAudioElement | null } | null = null;

function announce() {
  const speaking: Speaking | null = current ? { id: current.id, playing: current.playing } : null;
  for (const listener of listeners) listener(speaking);
}

export function onSpeaking(listener: SpeakingListener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const speakingState = (): Speaking | null => current ? { id: current.id, playing: current.playing } : null;
export const speakingId = () => current?.id ?? null;

export function stopSpeaking() {
  if (!current) return;
  const ending = current;
  current = null;
  // Abort first: a piece still being synthesised must not arrive and start playing after the user asked for silence.
  ending.controller.abort();
  if (ending.audio) { ending.audio.pause(); ending.audio.src = ""; }
  announce();
}

async function synthesise(text: string, signal: AbortSignal): Promise<Blob> {
  const response = await fetch("/api/speech/speak", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }), signal,
  });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "The voice did not answer.");
  return response.blob();
}

function playBlob(blob: Blob, playback: NonNullable<typeof current>): Promise<void> {
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  playback.audio = audio;
  if (!playback.playing) { playback.playing = true; announce(); }
  return new Promise<void>((accept, reject) => {
    const done = (finish: () => void) => { URL.revokeObjectURL(url); finish(); };
    audio.onended = () => done(accept);
    audio.onerror = () => done(() => reject(new Error("That audio could not be played.")));
    audio.play().catch(failure => done(() => reject(failure as Error)));
  });
}

/**
 * Reads the text, replacing whatever was speaking. Resolves when the last piece ends, and throws what the route said
 * if the voice could not make it - the caller decides whether that is worth showing.
 *
 * The pieces are synthesised one ahead: while a sentence is being read, the next one is already being made. The first
 * sound therefore waits for one short piece instead of the whole answer, and the audio is dropped as it finishes -
 * a cache of spoken answers would be a second copy of the conversation that nobody would ever clear.
 */
export async function speakText(id: string, text: string): Promise<void> {
  stopSpeaking();
  const pieces = speechChunks(text);
  if (!pieces.length) throw new Error("There is nothing to read.");
  // The limit is on the reading, not on one request: pieces start the sound sooner, they are not a way past the ceiling.
  if (pieces.reduce((total, piece) => total + piece.length, 0) > MAX_SPOKEN) throw new Error("That is too long to read aloud.");
  const playback = { id, playing: false, controller: new AbortController(), audio: null as HTMLAudioElement | null };
  current = playback;
  announce();
  const { signal } = playback.controller;
  const mine = () => current === playback && !signal.aborted;
  try {
    let next = synthesise(pieces[0], signal);
    for (let index = 0; index < pieces.length; index += 1) {
      const audio = await next;
      if (!mine()) return;
      // Start the next piece before playing this one, so synthesis happens during the sound rather than after it.
      next = index + 1 < pieces.length ? synthesise(pieces[index + 1], signal) : Promise.resolve(new Blob());
      // Nobody awaits a rejected prefetch if this piece fails first; without this it surfaces as an unhandled rejection.
      next.catch(() => {});
      await playBlob(audio, playback);
      if (!mine()) return;
    }
  } catch (failure) {
    if (mine()) stopSpeaking();
    if (signal.aborted || (failure as Error).name === "AbortError") return;
    throw failure;
  }
  if (mine()) stopSpeaking();
}
