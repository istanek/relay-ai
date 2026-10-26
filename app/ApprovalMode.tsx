"use client";
import { useCallback, useEffect, useState } from "react";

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
    void read(controller.signal);
    // Slow: the card's own "stop asking" changes this, and so can Settings, but neither is frequent.
    const timer = setInterval(() => void read(controller.signal), 3000);
    return () => { controller.abort(); clearInterval(timer); };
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
  if (!mode) return null;
  return <span className="sp-approval-mode-wrap">
    {confirming
      ? <span role="group" aria-label="Turn off approvals">
        <span>File changes and commands will run without asking, except risky ones and those after mail or web content. Bots with computer access still ask for each repair command or installation.</span>
        <button type="button" className="sp-approval-mode" disabled={busy} onClick={() => void change("auto")}>Turn off approvals</button>
        <button type="button" className="sp-approval-mode" disabled={busy} onClick={() => { setConfirming(false); setError(""); }}>Keep asking</button>
      </span>
      : <button type="button" className="sp-approval-mode" disabled={busy} aria-pressed={mode === "ask"}
        onClick={() => { setError(""); if (mode === "ask") setConfirming(true); else void change("ask"); }}>Approvals: {mode === "auto" ? "auto" : "ask"}</button>}
    {error && <span className="sp-approval-mode-error" role="alert">{error}</span>}
  </span>;
}
