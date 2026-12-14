"use client";
import { useState } from "react";

/**
 * Stops one teammate of a running task, from its card in the Team view (the run's Stop route; lib/agent/runs.ts
 * stopRun). Its work ends and the teammates below it with it; the others go on, and the bot that gave it the task
 * reads in its result that you stopped it and can give the task to somebody else. The chat's Stop still ends
 * everyone.
 */
export default function StopTeammate({ runId, name, onStopped }: { runId: string; name: string; onStopped: () => void }) {
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState("");
  const stop = async () => {
    setBusy(true); setFailed("");
    try {
      const response = await fetch(`/api/runs/${encodeURIComponent(runId)}/stop`, { method: "POST" });
      if (!response.ok) throw new Error((await response.json().catch(() => ({})) as { error?: string }).error || "This teammate could not be stopped.");
      onStopped();
    } catch (error) { setFailed(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  return <>
    <button type="button" className="sp-team-stop" disabled={busy} onClick={() => void stop()}>{busy ? "Stopping…" : `Stop ${name}`}</button>
    {failed && <small role="alert">{failed}</small>}
  </>;
}
