"use client";

import { useEffect, useRef, useState } from "react";
import { ICONS } from "@/lib/icons";

/**
 * Reads one message out loud. It sits beside Copy because that is where somebody looks when they want to do
 * something with an answer rather than read it.
 *
 * The audio is fetched when the button is pressed and thrown away when it stops. Nothing is cached: a synthesiser
 * takes about half a second for a paragraph, and a cache of spoken answers is a second copy of the conversation in
 * a place nobody would think to clear.
 */
export default function SpeakButton({ content, label = "Read aloud" }: { content: string; label?: string }) {
  const [state, setState] = useState<"idle" | "working" | "playing">("idle");
  const [error, setError] = useState("");
  const audio = useRef<HTMLAudioElement | null>(null);
  const url = useRef("");
  const request = useRef<AbortController | null>(null);

  const stop = () => {
    request.current?.abort(); request.current = null;
    audio.current?.pause(); audio.current = null;
    if (url.current) { URL.revokeObjectURL(url.current); url.current = ""; }
    setState("idle");
  };
  // Nothing of this outlives the message it belongs to - a reply scrolled away must not keep talking.
  useEffect(() => stop, []);

  async function play() {
    setError("");
    setState("working");
    const controller = new AbortController();
    request.current = controller;
    try {
      const response = await fetch("/api/speech/speak", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: content }), signal: controller.signal,
      });
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || "The voice did not answer.");
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      url.current = URL.createObjectURL(blob);
      const player = new Audio(url.current);
      audio.current = player;
      player.onended = stop;
      player.onerror = () => { setError("That audio could not be played."); stop(); };
      await player.play();
      setState("playing");
    } catch (failure) {
      if ((failure as Error).name === "AbortError") return;
      setError((failure as Error).message);
      stop();
    }
  }

  return <>
    <button type="button" className="sp-speak" data-state={state}
      aria-label={state === "idle" ? label : "Stop reading"} title={state === "idle" ? label : "Stop reading"}
      onClick={() => void (state === "idle" ? play() : stop())}>
      {state === "working"
        ? <span aria-hidden="true">…</span>
        : <svg viewBox="0 0 24 24" aria-hidden="true"><path d={state === "playing" ? ICONS.stop : ICONS.speaker} /></svg>}
      <span>{state === "playing" ? "Stop" : label}</span>
    </button>
    {error && <span className="sp-speak-error" role="alert">{error}</span>}
  </>;
}
