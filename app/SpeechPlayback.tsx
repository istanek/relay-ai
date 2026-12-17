"use client";

import { useEffect, useRef, useState } from "react";
import { ICONS } from "@/lib/client/icons";
import { onSpeaking, onSpeechError, speechError, speakingState, stopSpeaking, type Speaking } from "./speakPlayer";

/**
 * Automatic reading is configured in Settings; only an active playback needs a Stop control.
 *
 * `covers` are the earlier rounds of the same turn that folded into Run activity when it finished: one of them can
 * still be speaking, and its Stop belongs on the answer that is left on screen.
 *
 * Unmounting does not stop the voice. It used to, "so a reply scrolled away stops talking", but nothing scrolls a
 * reply away: what unmounts one is the finished turn folding a preamble into Run activity while it is being read,
 * and useStreamingReadAloud took that stop for the user's Stop and never read the answer (audit 2026-10-21).
 * Leaving the chat, opening Settings and a withdrawn round are stopped by that hook, which knows why.
 */
export default function SpeechPlayback({ id, covers }: { id: string; covers?: readonly string[] }) {
  const ids = useRef<readonly string[]>([id]);
  ids.current = covers?.length ? [id, ...covers] : [id];
  const [speaking, setSpeaking] = useState(() => { const now = speakingState(); return now && ids.current.includes(now.id) ? now : null; });
  const firstError = () => ids.current.map(speechError).find(Boolean) ?? "";
  const [error, setError] = useState(firstError);
  const coverKey = ids.current.join(" ");

  // The present reading is read once when listening starts, not only heard from then on. A reading can be announced
  // between the render that draws this control and this effect: the speech settings arrive just then and the voice
  // starts. The control had heard nothing and stayed away until the first audio, so the first piece could not be
  // stopped while it was being made. The parts it covers can change while one of them speaks, too.
  useEffect(() => {
    const show = (now: Speaking | null) => setSpeaking(now && ids.current.includes(now.id) ? now : null);
    show(speakingState());
    return onSpeaking(show);
  }, [coverKey]);
  useEffect(() => {
    setError(firstError());
    return onSpeechError((messageId, message) => { if (ids.current.includes(messageId)) setError(message ?? ""); });
    // firstError reads ids.current, which coverKey stands for.
  }, [coverKey]);

  return <>
    {speaking && <button type="button" className="sp-speak" data-state={speaking.playing ? "playing" : "working"}
      aria-label="Stop reading" onClick={stopSpeaking}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS.stop} /></svg>
    </button>}
    {error && <span className="sp-speak-error" role="alert">{error}</span>}
  </>;
}
