"use client";

import { useEffect, useRef, useState } from "react";
import { ICONS } from "@/lib/icons";
import { onSpeaking, onSpeechError, speechError, speakingId, speakingState, speakText, stopSpeaking } from "./speakPlayer";

/**
 * Reads one message out loud. It sits beside Copy because that is where somebody looks when they want to do
 * something with an answer rather than read it.
 *
 * The playback itself belongs to the window (app/speakPlayer.ts), not to this button: an answer can also be read as
 * it finishes, and two of them talking at once is worse than either. That also means the button follows a reading it
 * did not start - when a finished run reads itself, this is the Stop the user reaches for, and it is there from the
 * moment the reading is asked for rather than from the first sound.
 */
export default function SpeakButton({ id, content, label = "Read aloud" }: { id: string; content: string; label?: string }) {
  const [speaking, setSpeaking] = useState(() => { const now = speakingState(); return now?.id === id ? now : null; });
  const [error, setError] = useState(() => speechError(id) ?? "");
  const mine = useRef(id);
  mine.current = id;

  useEffect(() => onSpeaking(now => setSpeaking(now?.id === mine.current ? now : null)), []);
  useEffect(() => {
    setError(speechError(id) ?? "");
    return onSpeechError((messageId, message) => { if (messageId === mine.current) setError(message ?? ""); });
  }, [id]);
  // A reply scrolled away must not keep talking, but only if it is the one talking.
  useEffect(() => () => { if (speakingId() === mine.current) stopSpeaking(); }, []);

  async function play() {
    setError("");
    try { await speakText(id, content); }
    catch (failure) { if ((failure as Error).name !== "AbortError") setError((failure as Error).message); }
  }

  const state = !speaking ? "idle" : speaking.playing ? "playing" : "working";
  return <>
    <button type="button" className="sp-speak" data-state={state}
      aria-label={state === "idle" ? label : "Stop reading"}
      onClick={() => { if (state === "idle") void play(); else stopSpeaking(); }}>
      {state === "working"
        ? <span aria-hidden="true">…</span>
        : <svg viewBox="0 0 24 24" aria-hidden="true"><path d={state === "idle" ? ICONS.speaker : ICONS.stop} /></svg>}
      <span>{state === "idle" ? label : "Stop"}</span>
    </button>
    {error && <span className="sp-speak-error" role="alert">{error}</span>}
  </>;
}
