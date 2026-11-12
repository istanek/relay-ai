"use client";
import type { RunHealthReport } from "@/lib/agent/runHealth";
import type { IndependentObservation } from "@/lib/agent/spectreObservation";

const ago = (at: number, now: number) => {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  return seconds < 60 ? `${seconds}s ago` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ago` : `${Math.floor(seconds / 3600)}h ago`;
};
export default function RunHealthView({ health, stale, independent }: { health: RunHealthReport; stale: boolean; independent?: IndependentObservation | null }) {
  const finished = ["completed", "stopped", "failed", "interrupted", "budget_exhausted", "needs_review"].includes(health.code);
  const priorSample = finished && independent?.run?.status === "running";
  return <section className="sp-run-health" aria-label="Run health">
    <strong>{health.label}</strong>
    <p>{health.detail}</p>
    <dl>
      <div><dt>Last activity</dt><dd>{health.lastSignalAt === null ? "Not recorded" : <time dateTime={new Date(health.lastSignalAt).toISOString()}>{ago(health.lastSignalAt, health.checkedAt)}</time>}</dd></div>
      <div><dt>Last new evidence</dt><dd>{health.lastEvidenceAt === null ? "Not recorded" : <time dateTime={new Date(health.lastEvidenceAt).toISOString()}>{ago(health.lastEvidenceAt, health.checkedAt)}</time>}</dd></div>
    </dl>
    {health.issues.length > 0 && <ul aria-label="Run findings">{health.issues.map(issue => <li key={issue.id}><strong>{issue.title}</strong><p>{issue.detail}</p></li>)}</ul>}
    {health.limited && <p>Showing the 100 most recent runs in this attempt. Some worker records are outside this view.</p>}
    {independent && <div aria-label="Independent Spectre observation">
      <strong>Independent Spectre observation</strong>
      <p>{!independent.available ? "Observation unavailable." : priorSample
        ? `Sampled ${new Date(independent.checkedAt).toLocaleTimeString()} · this sample was recorded before the run ended.` : independent.run
        ? `Sampled ${new Date(independent.checkedAt).toLocaleTimeString()} · recorded state: ${independent.run.status.replaceAll('_', ' ')}${independent.run.status === 'running' && independent.run.phase ? ` · ${independent.run.phase.replaceAll('_', ' ')}` : ''}.`
        : "This run is not in the latest sample."}</p>
      {independent.available && independent.run && <p>Last new evidence: {independent.run.lastEvidenceAt === null ? "not recorded" : new Date(independent.run.lastEvidenceAt).toLocaleTimeString()}.
        {independent.run.stopping ? " Stop requested." : independent.run.waitingForApproval ? " Waiting for approval." : ""}</p>}
      {independent.limited && <p>The observer is limited to 100 recent runs.</p>}
      {health.checkedAt - independent.checkedAt > 30000 && <p role="status">The independent observation is out of date.</p>}
    </div>}
    {stale && <p role="status">Live updates are unavailable. Showing the last check at {new Date(health.checkedAt).toLocaleTimeString()}.</p>}
  </section>;
}
