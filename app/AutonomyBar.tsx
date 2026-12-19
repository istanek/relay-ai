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
  const used = state.requestsPerHour ? `${state.requestsLastHour} of ${state.requestsPerHour} model requests in the past hour.`
    : `${state.requestsLastHour} model requests in the past hour. No hourly limit.`;
  const headline = state.paused ? "Schedules paused" : state.limitReached ? "Hourly limit reached" : "Schedules enabled";
  return <div className="sp-autonomy" role="group" aria-label="All agents">
    <p role="status" className={state.paused || state.limitReached ? "sp-autonomy-held" : undefined}>
      <strong>{headline} · All agents</strong>
      <small>{state.paused ? "Scheduled and requested runs wait until you resume. "
        : state.limitReached ? "Tasks wait for capacity. Adjust the limit in Settings → Agent. " : ""}{used}</small>
    </p>
    <div className="sp-task-actions">
      {confirming ? <>
        <span role="alert">Stop all running tasks and chats, then pause scheduling for every agent?</span>
        <button type="button" className="sp-task-danger" disabled={busy}
          onClick={() => { setConfirming(false); onAction("stop_everything"); }}>Confirm stop</button>
        <button type="button" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
      </> : <>
        {state.paused ? <button type="button" disabled={busy} onClick={() => onAction("autonomy_resume")}>Resume all schedules</button>
          : <button type="button" disabled={busy} onClick={() => onAction("autonomy_pause")}>Pause all schedules</button>}
        <button type="button" className="sp-task-danger" disabled={busy} onClick={() => setConfirming(true)}>Stop everything</button>
      </>}
    </div>
  </div>;
}
