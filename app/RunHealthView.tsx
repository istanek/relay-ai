"use client";
import type { RunHealthReport } from "@/lib/runHealth";

const ago = (at: number, now: number) => {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  return seconds < 60 ? `${seconds}s ago` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ago` : `${Math.floor(seconds / 3600)}h ago`;
};
export default function RunHealthView({ health, stale }: { health: RunHealthReport; stale: boolean }) {
  return <section className="sp-run-health" aria-label="Run health">
    <strong>{health.label}</strong>
    <p>{health.detail}</p>
    <dl>
      <div><dt>Last activity</dt><dd>{health.lastSignalAt === null ? "Not recorded" : <time dateTime={new Date(health.lastSignalAt).toISOString()}>{ago(health.lastSignalAt, health.checkedAt)}</time>}</dd></div>
      <div><dt>Last new evidence</dt><dd>{health.lastEvidenceAt === null ? "Not recorded" : <time dateTime={new Date(health.lastEvidenceAt).toISOString()}>{ago(health.lastEvidenceAt, health.checkedAt)}</time>}</dd></div>
    </dl>
    {health.issues.length > 0 && <ul aria-label="Run findings">{health.issues.map(issue => <li key={issue.id}><strong>{issue.title}</strong><p>{issue.detail}</p></li>)}</ul>}
    {health.limited && <p>Showing the 100 most recent runs in this attempt. Some worker records are outside this view.</p>}
    {stale && <p role="status">Live updates are unavailable. Showing the last check at {new Date(health.checkedAt).toLocaleTimeString()}.</p>}
  </section>;
}
