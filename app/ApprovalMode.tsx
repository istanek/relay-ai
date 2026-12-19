"use client";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Whether the agent pauses for approval, said and switched where the work is.
 *
 * "Approve and stop asking" on an approval card could only turn the pauses off, and only while a card was on
 * screen: turning them back on meant opening Settings, and a run already waiting could not be switched at all -
 * which is exactly when someone wants to. This states the current mode at all times and switches it either way.
 * It takes effect on the next tool call, including the one being waited on. Settings → Agent → Approvals is the
 * same setting.
 *
 * Turning approvals off asks first: it is one small footer click, and it stops the pauses for every bot (audit
 * 2026-10-21). Turning them back on never asks. A switch that fails says so, where it used to look like a click
 * that had not registered.
 */
export default function ApprovalMode() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [mode, setMode] = useState<"auto" | "ask" | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const read = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch("/api/tool-approvals", { signal, cache: "no-store" });
      if (!response.ok) return;
      const data = await response.json();
      if (data.approvalMode === "auto" || data.approvalMode === "ask") setMode(data.approvalMode);
    } catch { /* The next read recovers; this is a label, never a blocker. */ }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const refresh = () => void read(controller.signal);
    refresh(); window.addEventListener("relay:approvals", refresh);
    // Slow: the card's own "stop asking" changes this, and so can Settings, but neither is frequent.
    const timer = setInterval(() => void read(controller.signal), 3000);
    return () => { window.removeEventListener("relay:approvals", refresh); controller.abort(); clearInterval(timer); };
  }, [read]);
  const change = async (next: "auto" | "ask") => {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/tool-approvals", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ approvalMode: next }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || (data.approvalMode !== "auto" && data.approvalMode !== "ask")) throw new Error(data.error || "The approval mode was not changed.");
      setMode(data.approvalMode); setConfirming(false);
    } catch (caught) {
      // A TypeError is the request itself failing (the server is not answering); anything else is the server's reason.
      setError(caught instanceof Error && !(caught instanceof TypeError) ? caught.message : "The approval mode was not changed: the app did not answer. Try again.");
    }
    finally { setBusy(false); }
  };
  const dismiss = () => { setConfirming(false); setError(""); trigger.current?.focus(); };
  return <span className="sp-approval-mode-wrap"
    onKeyDown={event => { if (confirming && event.key === "Escape") { event.stopPropagation(); dismiss(); } }}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget) && !busy) setConfirming(false); }}>
    <button ref={trigger} type="button" className="sp-approval-mode" disabled={busy || !mode}
      aria-expanded={confirming} aria-description={mode === "auto" ? "Ask before actions for all agents" : "Change approval mode for all agents"}
      onClick={() => { setError(""); if (confirming) return dismiss(); if (mode === "ask") setConfirming(true); else void change("ask"); }}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2 3.5 6v5q0 7 8.5 11 8.5-4 8.5-11V6Z M8 12l3 3 5-6" /></svg>
      {mode ? <span>Approvals: {mode === "auto" ? "auto" : "ask"}</span> : "Approvals…"}
    </button>
    {confirming && <span className="rs-auto" role="group" aria-label="Switch to Auto">
      <strong>Switch all agents to Auto?</strong>
      <span>Agents can change files and run commands without asking until you switch back.
        Risky actions, computer repairs and some actions after reading outside content still pause.</span>
      <button type="button" disabled={busy} onClick={dismiss}>Keep asking</button>
      <button type="button" disabled={busy} onClick={() => void change("auto")}>Turn off approvals</button>
    </span>}
    {error && <span className="sp-approval-mode-error" role="alert">{error}</span>}
  </span>;
}
