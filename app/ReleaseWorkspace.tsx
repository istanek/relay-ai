"use client";
import { useState } from "react";

/** Explicit acknowledgement preserves an unknown outcome as reviewed, never as confirmed. */
export default function ReleaseWorkspace({ runId, onReleased }: { runId: string; onReleased?: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [released, setReleased] = useState(false);
  if (released) return <p role="status">Released. Writing in this workspace works again; the action stays in the record as reviewed, not confirmed.</p>;
  return <div className="sp-run-outcome" data-tone="warning" role="alert">
    <span className="sp-outcome-icon" aria-hidden="true">!</span>
    <span><strong>An action has an unknown outcome.</strong><span> · Writing is paused for this workspace until you have looked at what it did; it will not be repeated automatically.</span></span>
    <button type="button" disabled={busy} onClick={async () => {
      setBusy(true); setError("");
      try {
        const response = await fetch(`/api/runs/${encodeURIComponent(runId)}/release`, { method: "POST" });
        const data = await response.json();
        if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Could not release this action.");
        setReleased(true);
        onReleased?.();
      } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
    }}>{busy ? "Releasing…" : "I have reviewed it · release"}</button>
    {error && <small role="alert">{error}</small>}
  </div>;
}
