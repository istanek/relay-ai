"use client";

import { useEffect, useRef, useState } from "react";
import { ICONS } from "@/lib/icons";
import { onSpeaking, onSpeechError, speechError, speakingId, speakingState, stopSpeaking } from "./speakPlayer";

/** Automatic reading is configured in Settings; only an active playback needs a Stop control. */
export default function SpeechPlayback({ id }: { id: string }) {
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

  return <>
    {speaking && <button type="button" className="sp-speak" data-state={speaking.playing ? "playing" : "working"}
      aria-label="Stop reading" title="Stop reading" onClick={stopSpeaking}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS.stop} /></svg>
    </button>}
    {error && <span className="sp-speak-error" role="alert">{error}</span>}
  </>;
}
