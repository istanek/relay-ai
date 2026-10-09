"use client";

/**
 * One voice at a time, for the whole window.
 *
 * Reading an answer out loud started as a button on a message, where each button could own its own audio because only
 * one was ever pressed. Then answers started being read as they finish, and two things can now ask to speak: a button
 * somebody pressed, and a run that just ended. Without somewhere shared to put it, they talk over each other and
 * neither knows to stop.
 *
 * So: the window has one playback. Starting another ends the first, anything can stop it, and whoever is showing a
 * Stop button hears about it.
 */
export type SpeakingListener = (speaking: string | null) => void;

const listeners = new Set<SpeakingListener>();
let current: { id: string; audio: HTMLAudioElement; url: string; controller: AbortController } | null = null;

function announce() {
  const id = current?.id ?? null;
  for (const listener of listeners) listener(id);
}

export function onSpeaking(listener: SpeakingListener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const speakingId = () => current?.id ?? null;

export function stopSpeaking() {
  if (!current) return;
  const ending = current;
  current = null;
  ending.controller.abort();
  ending.audio.pause();
  URL.revokeObjectURL(ending.url);
  announce();
}

/**
 * Fetches the audio and plays it, replacing whatever was speaking. Resolves when the sound ends, and throws what the
 * route said if it could not be made - the caller decides whether that is worth showing.
 *
 * The audio is fetched when it is needed and dropped when it stops: a synthesiser takes about a second for a
 * paragraph, and a cache of spoken answers would be a second copy of the conversation somewhere nobody would clear.
 */
export async function speakText(id: string, text: string): Promise<void> {
  stopSpeaking();
  const controller = new AbortController();
  const response = await fetch("/api/speech/speak", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ text }), signal: controller.signal,
  });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "The voice did not answer.");
  const blob = await response.blob();
  if (controller.signal.aborted) return;
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  current = { id, audio, url, controller };
  announce();
  await new Promise<void>((accept, reject) => {
    audio.onended = () => { if (current?.audio === audio) stopSpeaking(); accept(); };
    audio.onerror = () => { if (current?.audio === audio) stopSpeaking(); reject(new Error("That audio could not be played.")); };
    audio.play().catch(reject);
  });
}
