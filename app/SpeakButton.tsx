"use client";

import { useEffect, useRef, useState } from "react";
import { ICONS } from "@/lib/icons";
import { onSpeaking, speakingId, speakText, stopSpeaking } from "./speakPlayer";

/**
 * Reads one message out loud. It sits beside Copy because that is where somebody looks when they want to do
 * something with an answer rather than read it.
 *
 * The playback itself belongs to the window (app/speakPlayer.ts), not to this button: an answer can also be read as
 * it finishes, and two of them talking at once is worse than either.
 */
export default function SpeakButton({ id, content, label = "Read aloud" }: { id: string; content: string; label?: string }) {
  const [working, setWorking] = useState(false);
  const [playing, setPlaying] = useState(() => speakingId() === id);
  const [error, setError] = useState("");
  const mine = useRef(id);
  mine.current = id;

  useEffect(() => onSpeaking(speaking => setPlaying(speaking === mine.current)), []);
  // A reply scrolled away must not keep talking, but only if it is the one talking.
  useEffect(() => () => { if (speakingId() === mine.current) stopSpeaking(); }, []);

  async function play() {
    setError("");
    setWorking(true);
    try { await speakText(id, content); }
    catch (failure) { if ((failure as Error).name !== "AbortError") setError((failure as Error).message); }
    finally { setWorking(false); }
  }

  const state = working ? "working" : playing ? "playing" : "idle";
  return <>
    <button type="button" className="sp-speak" data-state={state}
      aria-label={state === "idle" ? label : "Stop reading"} title={state === "idle" ? label : "Stop reading"}
      onClick={() => { if (state === "idle") void play(); else stopSpeaking(); }}>
      {working
        ? <span aria-hidden="true">…</span>
        : <svg viewBox="0 0 24 24" aria-hidden="true"><path d={playing ? ICONS.stop : ICONS.speaker} /></svg>}
      <span>{playing ? "Stop" : label}</span>
    </button>
    {error && <span className="sp-speak-error" role="alert">{error}</span>}
  </>;
}
