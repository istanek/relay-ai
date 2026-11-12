"use client";

import { useEffect, useRef } from "react";
import type { Turn } from "@/lib/client/chatTurns";
import { onSpeaking, speakingId, startStreamingSpeech, stopSpeaking, updateStreamingSpeech } from "./speakPlayer";

type Input = { scope: string; turn?: Turn; runId: string | null; running: boolean; stopping: boolean; hidden: boolean };
type Session = {
  scope: string; runId: string; settings: AbortController; allowed: boolean;
  reading: { id: string; advance: boolean } | null;
};

/** Feed visible prose to the voice as it arrives. Reasoning and tool arguments never enter this queue. */
export function useStreamingReadAloud(input: Input) {
  const latest = useRef(input);
  latest.current = input;
  const session = useRef<Session | null>(null);
  // A Stop, an error, or leaving a chat must not replay the same message on the next delta/poll.
  const started = useRef(new Set<string>());
  const pump = useRef<() => void>(() => {});

  useEffect(() => onSpeaking(speaking => {
    const current = session.current;
    if (!current || !speaking || speaking.id === current.reading?.id) return;
    // A manual reading can start before the first automatic part, including while settings
    // are loading. Preserve it and prevent the pending settings result from enabling autoplay.
    current.allowed = false;
    current.settings.abort();
  }), []);

  pump.current = () => {
    const current = session.current, view = latest.current;
    if (!current?.allowed || !view.turn || view.hidden || view.stopping || current.scope !== view.scope) return;
    // A queued user_message starts a fresh UI turn before it receives persisted run metadata.
    // The live reducer's runId is authoritative during that interval.
    if (!(view.running && view.runId === current.runId) && view.turn.run?.id !== current.runId) return;
    const parts = view.turn.responses ?? [];
    if (current.reading) {
      const index = parts.findIndex(part => part.id === current.reading!.id), part = parts[index];
      if (!part || part.withdrawn) {
        current.reading.advance = true;
        if (speakingId() === current.reading.id) stopSpeaking();
        return;
      }
      updateStreamingSpeech(part.id, part.content, { done: view.turn.done || index < parts.length - 1 });
      return;
    }
    const index = parts.findIndex(part => part.content.trim() && !part.withdrawn && !started.current.has(part.id));
    if (index < 0) return;
    const part = parts[index], reading = { id: part.id, advance: false };
    started.current.add(part.id);
    current.reading = reading;
    // A model may speak before calling a tool. We cannot know its future action while it is writing;
    // read the prose shown on screen, and never attempt to infer "final answer" from its first sentence.
    const finished = startStreamingSpeech(part.id);
    updateStreamingSpeech(part.id, part.content, { done: view.turn.done || index < parts.length - 1 });
    void finished.then(result => {
      // User Stop/manual takeover suppresses the whole automatic queue, not only its current sentence.
      if (result === "cancelled" && !reading.advance) current.allowed = false;
    }).catch(() => {
      current.allowed = false; // SpeechPlayback shows the shared error; do not retry on the next token.
    }).finally(() => {
      if (session.current !== current || current.reading !== reading) return;
      current.reading = null;
      pump.current();
    });
  };

  useEffect(() => {
    const id = input.running ? input.runId : input.turn?.run?.id;
    const current = session.current;
    if (current && (input.hidden || current.scope !== input.scope || current.runId !== id)) {
      session.current = null;
      current.settings.abort();
      stopSpeaking();
    }
    if (session.current && input.stopping) {
      session.current.allowed = false;
      session.current.settings.abort();
      stopSpeaking();
    }
    // Finished history is never admitted. A session already watching this run may drain after completion.
    if (!session.current && input.running && id && !input.hidden && !input.stopping) {
      const next: Session = { scope: input.scope, runId: id, settings: new AbortController(), allowed: false, reading: null };
      session.current = next;
      stopSpeaking();
      void fetch("/api/speech", { cache: "no-store", signal: next.settings.signal })
        .then(async response => response.ok ? response.json() : null)
        .then(status => {
          if (session.current !== next || next.settings.signal.aborted) return;
          next.allowed = status?.speakAnswers === true;
          pump.current();
        }).catch(() => { /* Optional automatic voice; text remains available when settings cannot load. */ });
    }
    pump.current();
  }, [input.scope, input.turn, input.running, input.runId, input.stopping, input.hidden]);

  useEffect(() => () => {
    session.current?.settings.abort();
    session.current = null;
    stopSpeaking();
  }, []);
}
