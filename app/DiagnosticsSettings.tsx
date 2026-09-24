"use client";
import { useCallback, useEffect, useState } from "react";
import type { DiagnosticsReport } from "@/lib/diagnostics";

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const duration = (seconds: number) => seconds < 90 ? `${seconds} s` : seconds < 5400 ? `${Math.round(seconds / 60)} min` : `${(seconds / 3600).toFixed(1)} h`;

/** Where this app keeps its data, what it is connected to and what the log complained about, in one copyable report. Read-only; never shows a key. */
export default function DiagnosticsSettings() {
  const [report, setReport] = useState<DiagnosticsReport | null>(null);
  const [error, setError] = useState(""), [copied, setCopied] = useState(false), [loading, setLoading] = useState(false);
  const refresh = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/diagnostics", { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not read diagnostics.");
      setReport(data);
    } catch (caught) { setError((caught as Error).message); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const copy = async () => {
    if (!report) return;
    try { await navigator.clipboard.writeText(JSON.stringify(report, null, 2)); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch { setError("The clipboard is not available here; select the text and copy it manually."); }
  };
  return <section className="sp-diagnostics" aria-label="Diagnostics">
    <p className="sp-modal-note">Paths, counts and connection hosts of this installation, plus the last warnings from the log. No keys or message contents. Copy the report when asking for help.</p>
    <div className="sp-diagnostics-actions"><button type="button" onClick={() => void refresh()} disabled={loading}>{loading ? "Reading…" : "Refresh"}</button><button type="button" onClick={() => void copy()} disabled={!report}>{copied ? "Copied" : "Copy report"}</button></div>
    {error && <p role="alert">{error}</p>}
    {report && <>
      <h3>Application</h3>
      <dl><dt>Version</dt><dd>{report.app.version}{report.app.development ? " (development server)" : ""}</dd><dt>Build</dt><dd>{report.app.buildDir}</dd><dt>Runtime</dt><dd>Node {report.app.node} · {report.app.platform} {report.app.arch} · pid {report.app.pid} · up {duration(report.app.uptimeSeconds)}</dd></dl>
      <h3>Profile</h3>
      <dl>
        <dt>Database</dt><dd>{report.profile.database}<small> · {megabytes(report.profile.databaseBytes)}, {report.profile.pages} pages, {report.profile.journalMode}</small></dd>
        <dt>Configuration</dt><dd>{report.profile.configFile}<small> · {report.profile.configPresent ? "present" : "not created yet"}</small></dd>
        <dt>Log</dt><dd>{report.profile.logFile ?? "logging is off"}</dd>
        <dt>Workspace</dt><dd>{report.profile.workspace}</dd>
      </dl>
      <h3>Connections</h3>
      {report.connections.length ? <table><thead><tr><th>Id</th><th>Label</th><th>Type</th><th>Host</th><th>Key</th><th>Reasoning</th></tr></thead><tbody>
        {report.connections.map(connection => <tr key={connection.id}><td>{connection.id}</td><td>{connection.label}</td><td>{connection.type}</td><td>{connection.host}</td><td>{connection.hasKey ? "configured" : "none"}</td><td>{connection.reasoning}</td></tr>)}
      </tbody></table> : <p className="sp-modal-note">No connections are configured.</p>}
      <h3>Contents</h3>
      <dl>
        <dt>Conversations</dt><dd>{report.counts.conversations} <small>· {report.counts.messages} messages</small></dd>
        <dt>Runs</dt><dd>{Object.entries(report.counts.runs).map(([status, count]) => `${count} ${status}`).join(", ") || "none"}</dd>
        <dt>Bots</dt><dd>{report.counts.bots}</dd>
        <dt>Tasks</dt><dd>{report.counts.tasks.enabled} enabled, {report.counts.tasks.paused} paused <small>· scheduler {report.scheduler.running ? "running" : "not running"}</small></dd>
        <dt>Jev judgments</dt><dd>{report.counts.judgments}</dd>
        <dt>Memory notes</dt><dd>{report.counts.memories}</dd>
      </dl>
      <h3>Settings</h3>
      <dl><dt>Approval mode</dt><dd>{report.settings.approvalMode}</dd><dt>Jev</dt><dd>{report.settings.typeSafeEnabled ? `on · ${report.settings.typeSafeModel}` : "off"}</dd><dt>Context</dt><dd>{report.settings.contextTokens.toLocaleString("en-US")} tokens · {report.settings.maxOutputTokens.toLocaleString("en-US")} output · {report.settings.maxRunSeconds} s per run</dd><dt>Default model</dt><dd>{report.settings.defaultModel || "picker choice"}</dd></dl>
      <h3>Recent warnings and errors</h3>
      {report.recentLog.length ? <ol className="sp-diagnostics-log">{report.recentLog.map((entry, index) => <li key={index}><span className={`sp-diagnostics-level is-${entry.level}`}>{entry.level}</span> <time dateTime={entry.ts}>{entry.ts.replace("T", " ").slice(0, 19)}</time> <strong>{entry.event}</strong> <code>{entry.detail}</code></li>)}</ol> : <p className="sp-modal-note">Nothing in the tail of the current log.</p>}
    </>}
  </section>;
}
