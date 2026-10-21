"use client";

import { useEffect, useRef, useState } from "react";
import { ICONS } from "@/lib/icons";
import { onSpeaking, onSpeechError, speechError, speakingState, stopSpeaking } from "./speakPlayer";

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

  useEffect(() => onSpeaking(now => setSpeaking(now && ids.current.includes(now.id) ? now : null)), []);
  useEffect(() => {
    setError(firstError());
    return onSpeechError((messageId, message) => { if (ids.current.includes(messageId)) setError(message ?? ""); });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- firstError reads ids.current, which coverKey stands for.
  }, [coverKey]);

  return <>
    {speaking && <button type="button" className="sp-speak" data-state={speaking.playing ? "playing" : "working"}
      aria-label="Stop reading" onClick={stopSpeaking}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS.stop} /></svg>
    </button>}
    {error && <span className="sp-speak-error" role="alert">{error}</span>}
  </>;
}
