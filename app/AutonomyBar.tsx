"use client";
import { useState } from "react";
import type { AutonomyState } from "@/lib/team/autonomy";

/**
 * The switch over work that runs without the user (lib/team/autonomy.ts), at the top of the Tasks panel: whether it
 * is on, how much of its hour it has used, Pause or Resume, and Stop everything. Stopping everything also stops the
 * chats that are running, so it asks once more before it does.
 */
export default function AutonomyBar({ state, busy, onAction }: {
  state: AutonomyState | null; busy: boolean; onAction: (action: "autonomy_pause" | "autonomy_resume" | "stop_everything") => void;
}) {
  const [confirming, setConfirming] = useState(false);
  if (!state) return null;
  const used = state.requestsPerHour ? `${state.requestsLastHour} of ${state.requestsPerHour} model requests used in the last hour.`
    : `${state.requestsLastHour} model requests in the last hour; no hourly limit is set.`;
  const [headline, detail] = state.paused ? ["Work without you is paused.", "Scheduled tasks and requested runs wait until you resume it."]
    : state.limitReached ? ["Work without you reached its hourly limit.", "Scheduled tasks wait until the hour has room. The limit is in Settings → Agent."]
      : ["Work without you is on.", "Scheduled tasks start by themselves."];
  return <div className="sp-autonomy" role="group" aria-label="Work without you">
    <p role="status" className={state.paused || state.limitReached ? "sp-autonomy-held" : undefined}>
      <strong>{headline}</strong> {detail} <small>{used}</small></p>
    <div className="sp-task-actions">
      {state.paused ? <button type="button" disabled={busy} onClick={() => onAction("autonomy_resume")}>Resume</button>
        : <button type="button" disabled={busy} onClick={() => onAction("autonomy_pause")}>Pause</button>}
      {confirming ? <>
        <span>Stop every running task and chat, and pause?</span>
        <button type="button" disabled={busy} onClick={() => { setConfirming(false); onAction("stop_everything"); }}>Confirm stop</button>
        <button type="button" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
      </> : <button type="button" disabled={busy} onClick={() => setConfirming(true)}>Stop everything</button>}
    </div>
  </div>;
}
