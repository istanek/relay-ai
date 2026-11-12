"use client";

import { useEffect, useRef, useState } from "react";
import { ICONS } from "@/lib/client/icons";
import { asksForDictation } from "@/lib/client/dictationShortcut";
import { startRecording, transcribeRecording, type Recorder } from "./recordAudio";

/**
 * The composer's dictation button. Click to start, click again to stop - or press C, so dictating never means
 * reaching for the mouse.
 *
 * C, asked for twice, replaced F4 - which was worse to reach than it looked on paper.
 *
 * A printable letter cannot be taken everywhere: while the composer has focus, "c" is the letter c, and an app whose
 * main control is a text box cannot have that both ways. So C works wherever you are not typing - the transcript, the
 * sidebar - and Ctrl+Shift+M works everywhere including inside the box. Pressing Escape in an empty composer gives
 * the key back by moving focus out of it. Neither works while the composer is hidden behind Settings or Tasks, or
 * while a dialog is open (lib/client/dictationShortcut.ts).
 *
 * A key held down would be push-to-talk, and push-to-talk is for a sentence, not for the paragraph somebody dictates
 * when they would rather not type it. Escape throws a recording away without transcribing it.
 *
 * The transcript is appended to whatever is already in the box rather than replacing it, so speaking is one more way
 * to add to a draft rather than a mode the composer is in.
 */
type Phase = "idle" | "recording" | "working";

const seconds = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

export default function Dictation({ disabled, onText, onNeedsSetup }: { disabled?: boolean; onText: (text: string) => void; onNeedsSetup?: () => void }) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [level, setLevel] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const recorder = useRef<Recorder | null>(null);
  const started = useRef(0);
  // Read once, and only here: the composer should not fetch the speech settings on every page load.
  const autoStop = useRef(true);

  useEffect(() => {
    if (phase !== "recording") return;
    const timer = setInterval(() => setElapsed(Date.now() - started.current), 250);
    return () => clearInterval(timer);
  }, [phase]);

  // The microphone must not outlive the composer, however the page leaves.
  useEffect(() => () => recorder.current?.cancel(), []);

  /**
   * Ctrl+Shift+M starts and stops it, and Escape throws a recording away. On the window rather than the button,
   * because the point is not having to find the button; the handler reads the phase through a ref so the listener
   * does not have to be replaced every time the phase changes.
   */
  const phaseRef = useRef<Phase>("idle");
  phaseRef.current = phase;
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const typing = (target => target instanceof HTMLElement
        && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)))(event.target);
      // Settings and Tasks hide the composer (and with it this button and its Recording ring); a dialog is modal.
      const asked = asksForDictation(event, { typing, disabled, composerShown: Boolean(button.current?.getClientRects().length),
        dialogOpen: Boolean(document.querySelector("dialog[open], [role='dialog']")) });
      if (asked) {
        event.preventDefault();
        if (phaseRef.current === "working") return;
        // Take the focus as well as the key. Chromium only paints a focus ring once it decides the keyboard is in
        // use, so the first press of C lit up whatever had been clicked last - usually Settings - as if the key had
        // done something there. The ring belongs on the button that just started listening.
        button.current?.focus();
        void (phaseRef.current === "recording" ? finish() : begin());
        return;
      }
      // Only while something is being recorded: Escape belongs to whatever else is open the rest of the time.
      if (event.key === "Escape" && phaseRef.current === "recording") { event.preventDefault(); abandon(); return; }
      // An empty composer gives C back: Escape steps out of the box, and the letter becomes the shortcut again.
      if (event.key === "Escape" && typing && event.target instanceof HTMLTextAreaElement && !event.target.value) {
        event.target.blur();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- begin/finish/abandon are stable for this component's life.
  }, [disabled]);

  useEffect(() => {
    let live = true;
    void fetch("/api/speech", { cache: "no-store" }).then(response => response.json())
      .then(status => { if (live) autoStop.current = status.autoStop !== false; })
      .catch(() => { /* The default stands; the first recording says the rest. */ });
    return () => { live = false; };
  }, []);

  async function begin() {
    setError("");
    try {
      started.current = Date.now(); setElapsed(0); setLevel(0);
      // The detector ends the recording where the sentence does; the button is still there for a long dictation with
      // pauses in it, and for anyone whose room it reads wrongly.
      recorder.current = await startRecording(setLevel, () => { if (autoStop.current) void finish(); });
      setPhase("recording");
    } catch (failure) {
      recorder.current = null;
      const name = (failure as DOMException)?.name;
      setError(name === "NotAllowedError" ? "Microphone access was refused. Allow it for this app and try again."
        : name === "NotFoundError" ? "No microphone was found."
        : (failure as Error).message || "The microphone could not be opened.");
    }
  }

  async function finish() {
    const current = recorder.current;
    if (!current) return;
    recorder.current = null;
    setPhase("working");
    try {
      const recording = await current.stop();
      if (!recording) { setPhase("idle"); return; }
      const text = await transcribeRecording(recording.blob);
      if (text) onText(text);
      else setError("Nothing was heard in that recording.");
      setPhase("idle");
    } catch (failure) {
      const message = (failure as Error).message || "Transcription failed.";
      setError(message);
      // The one failure with somewhere to go: the runtime is a download away, and Settings is where it happens.
      if (/not set up yet|Reinstall speech/.test(message)) onNeedsSetup?.();
      setPhase("idle");
    }
  }

  function abandon() {
    recorder.current?.cancel();
    recorder.current = null;
    setPhase("idle"); setError("");
  }

  const recording = phase === "recording";
  return (
    <>
      <button
        ref={button}
        type="button"
        className="sp-dictate"
        data-state={phase}
        // A quiet room reads about 0.02 and a spoken word peaks near 0.5; the ring is evidence the microphone is live,
        // not a meter anybody reads a number off.
        style={recording ? { "--sp-dictate-level": Math.min(1, level * 2.2) } as React.CSSProperties : undefined}
        disabled={disabled || phase === "working"}
        aria-label={recording ? "Stop dictating" : "Dictate a message"}
        aria-pressed={recording}
        onKeyDown={event => { if (event.key === "Escape" && recording) { event.preventDefault(); abandon(); } }}
        onClick={() => void (recording ? finish() : begin())}
      >
        {phase === "working"
          ? <span className="sp-dictate-working" aria-hidden="true">…</span>
          : <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS.microphone} /></svg>}
        {recording && <span className="sp-dictate-time" aria-hidden="true">{seconds(elapsed)}</span>}
      </button>
      {recording && <span className="sp-visually-hidden" role="status">Recording. Click the microphone again to transcribe.</span>}
      {error && <span className="sp-dictate-error" role="alert">{error}</span>}
    </>
  );
}
