"use client";
import { useCallback, useEffect, useState } from "react";

/**
 * Whether the agent pauses for approval, said and switched where the work is.
 *
 * "Approve and stop asking" on an approval card could only turn the pauses off, and only while a card was on
 * screen: turning them back on meant opening Settings, and a run already waiting could not be switched at all -
 * which is exactly when someone wants to. This states the current mode at all times and switches it either way.
 * It takes effect on the next tool call, including the one being waited on.
 */
export default function ApprovalMode() {
  const [mode, setMode] = useState<"auto" | "ask" | null>(null);
  const [busy, setBusy] = useState(false);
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
  if (!mode) return null;
  const next = mode === "auto" ? "ask" : "auto";
  return <button type="button" className="sp-approval-mode" disabled={busy} aria-pressed={mode === "ask"}
    title={mode === "auto" ? "The agent acts without asking, except for paid, destructive and handover actions. Click to be asked for every tool call." : "The agent asks before every tool call. Click to let it act without asking."}
    onClick={async () => {
      setBusy(true);
      try {
        const response = await fetch("/api/tool-approvals", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ approvalMode: next }) });
        const data = await response.json();
        if (response.ok && data.approvalMode) setMode(data.approvalMode);
      } catch { /* Unchanged, and the next read says so. */ }
      finally { setBusy(false); }
    }}>Approvals: {mode === "auto" ? "auto" : "ask"}</button>;
}
