"use client";

import { useEffect, useId, useRef } from "react";
import type { BotIdentity } from "@/lib/team/botTypes";
import BotAvatar from "./BotAvatar";

export default function BotRoutingPrompt({ current, suggested, reason, onAccept, onKeep, onCancel }: {
  current: BotIdentity; suggested: BotIdentity; reason: string;
  onAccept: () => void; onKeep: () => void; onCancel: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null), accept = useRef<HTMLButtonElement>(null), title = useId();
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    accept.current?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  return <div className="sp-modal" role="dialog" aria-modal="true" aria-labelledby={title} onKeyDown={event => {
    if (event.key === "Escape") { event.preventDefault(); onCancel(); }
    if (event.key !== "Tab") return;
    const buttons = panel.current?.querySelectorAll<HTMLButtonElement>("button");
    if (!buttons?.length) return;
    const first = buttons[0], last = buttons[buttons.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  }}>
    <div className="sp-modal-card sp-routing-prompt" ref={panel}>
      <header><h2 id={title}>Suggested specialist</h2><button type="button" aria-label="Cancel specialist suggestion" onClick={onCancel}>×</button></header>
      <div className="sp-routing-bot"><BotAvatar bot={suggested} /><div><strong>{suggested.name}</strong><p>{reason}</p></div></div>
      <p className="sp-modal-note">Start a new chat with {suggested.name} using this request and its attachments. Previous messages stay in the original chat.</p>
      <footer><button type="button" onClick={onKeep}>Continue with {current.name}</button><button ref={accept} type="button" onClick={onAccept}>Start new chat with {suggested.name}</button></footer>
    </div>
  </div>;
}
