"use client";
import { useEffect, useRef, useState } from "react";
import BotAvatar from "./BotAvatar";
import type { BotProfile } from "@/lib/team/botTypes";
export default function BotIconEditor({ bot, disabled, onChange }: { bot: BotProfile; disabled: boolean; onChange: (image: string) => void }) {
  const [configured, setConfigured] = useState<boolean | null>(null), [description, setDescription] = useState("");
  const [proposal, setProposal] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const active = useRef<AbortController | null>(null);
  useEffect(() => { const controller = new AbortController(); fetch("/api/bots/icon", { signal: controller.signal }).then(r => r.json()).then(data => { if (!controller.signal.aborted) setConfigured(data.configured); }).catch(() => { if (!controller.signal.aborted) setError("Could not check the image service."); }); return () => { controller.abort(); active.current?.abort(); }; }, []);
  useEffect(() => {
    if (!busy) return;
    const started = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  return <fieldset className="sp-icon-editor"><legend>Generated icon</legend>
    <p className="sp-modal-note">Uses the saved image service. The result is cropped to a square and stored at 96 × 96 pixels; it fits the existing avatar sizes. Generation may incur your provider’s usual charge.</p>
    {configured === false && <p>Set up and save a service in Settings &gt; Image generator first.</p>}
    <label>Icon description<textarea aria-label="Icon description" rows={2} maxLength={2000} value={description} placeholder={`An avatar for ${bot.name || "this bot"}: ${bot.description || "describe its appearance"}`} onChange={event => { active.current?.abort(); setBusy(false); setProposal(""); setDescription(event.target.value); }} /></label>
    <div className="sp-task-actions"><button type="button" disabled={disabled || busy || configured !== true} onClick={async () => {
      const controller = new AbortController(); active.current = controller; setElapsed(0); setBusy(true); setError(""); setProposal("");
      try { const response = await fetch("/api/bots/icon", { method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal, body: JSON.stringify({ description: description.trim() || `An avatar for ${bot.name || "an AI assistant"}. ${bot.description}` }) });
        const data = await response.json(); if (!response.ok) throw new Error(data.error); if (!controller.signal.aborted) setProposal(data.avatarImage);
      } catch (error) { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Could not generate an icon."); }
      finally { if (!controller.signal.aborted) { setBusy(false); active.current = null; } }
    }}>{busy ? "Generating icon…" : "Generate icon"}</button>
      {busy && <button type="button" onClick={() => { active.current?.abort(); setBusy(false); }}>Cancel generation</button>}
      {bot.avatarImage && <button type="button" disabled={disabled} onClick={() => onChange("")}>Use emoji instead</button>}</div>
    {busy && <p className="sp-modal-note"><span role="status">Waiting for the image service. This can take a few minutes; you can cancel.</span>{" "}<span aria-hidden="true" data-icon-elapsed>{elapsed >= 60 ? `${Math.floor(elapsed / 60)}m ` : ""}{elapsed % 60}s</span></p>}
    {error && <p role="alert" className="sp-modal-warn">{error}</p>}
    {proposal && <div className="sp-icon-proposal"><BotAvatar bot={{ ...bot, avatarImage: proposal }} /><span>Icon preview · 96 × 96</span><button type="button" disabled={disabled} onClick={() => { onChange(proposal); setProposal(""); }}>Use this icon</button><button type="button" onClick={() => setProposal("")}>Discard icon</button><p className="sp-modal-note">The choice takes effect when you save the bot.</p></div>}
  </fieldset>;
}
