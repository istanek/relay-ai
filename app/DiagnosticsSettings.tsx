"use client";
import { Fragment, useCallback, useEffect, useState } from "react";
import type { DiagnosticsReport } from "@/lib/agent/diagnostics";
import type { BackupRemovalStatus } from "@/lib/storage/dbBackup";
import { reviewWeekLine } from "@/lib/review/reviewPresentation";
import { LocalWindowLimits } from "./LocalWindowLimits";
import JevUsageView from "./JevUsageView";
import ExperienceView from "./ExperienceView";
import SelfAdjustments from "./SelfAdjustments";

const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const duration = (seconds: number) => seconds < 90 ? `${seconds} s` : seconds < 5400 ? `${Math.round(seconds / 60)} min` : `${(seconds / 3600).toFixed(1)} h`;
const elapsed = (ms: number) => ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
const rate = (perSecond: number) => `${perSecond.toLocaleString("en-US")} tok/s`;
const percent = (value: number) => `${value}%`;
const WINDOW_SOURCE: Record<string, string> = { setting: "Agent setting", connection: "connection cap", server: "server", reported: "reported by server" };
/**
 * null means the provider never sent the figure: a dash, never a zero. The note under the table says which figures a
 * provider may not report - the dash does not explain itself on hover, because nothing in the app does any more.
 */
const figure = (value: number | null, format: (value: number) => string) => value === null ? <span className="sp-diagnostics-missing" data-missing="not-reported">—</span> : format(value);
const LEVEL: Record<string, string> = { default: "model's default", on: "thinking on", off: "thinking off", low: "Low", medium: "Medium", high: "High", max: "Max" };
const count = (value: number) => value.toLocaleString("en-US");
/** The Reasoning level a model's runs started with and the thinking budget they sent, after the model's connection. */
const reasoningLabel = (row: DiagnosticsReport["speed"]["models"][number]) => row.reasoningLevel === null ? ""
  : ` · ${LEVEL[row.reasoningLevel] ?? row.reasoningLevel}${row.reasoningBudget !== null ? `, budget ${count(row.reasoningBudget)}` : ""}`;

/** Medians per model, then the latest runs; the numbers come from each run's stored speed stats. */
function SpeedSection({ speed }: { speed: DiagnosticsReport["speed"] }) {
  if (!speed.models.length) return <p className="sp-modal-note">No measured runs yet. Speed is recorded for every run from this version on.</p>;
  return <>
    <table className="sp-diagnostics-speed" aria-label="Speed by model"><thead><tr><th>Model</th><th>Runs</th><th>Window</th><th>First token</th><th>Answer starts</th><th>Thinking</th><th>Generation</th><th>Prefill</th><th>Cache reuse</th><th>Model share of time</th></tr></thead><tbody>
      {speed.models.map(row => <tr key={`${row.model} ${row.endpoint} ${row.reasoningLevel}`}>
        <td>{row.model}<small> · {row.endpoint}{row.source ? ` · ${row.source}` : ""}{reasoningLabel(row)}</small></td><td>{row.runs}</td>
        <td>{figure(row.contextLimit, limit => `${limit.toLocaleString("en-US")}${row.contextSource ? ` · ${WINDOW_SOURCE[row.contextSource] ?? row.contextSource}` : ""}`)}</td>
        <td>{figure(row.ttftMs, elapsed)}</td><td>{figure(row.firstContentMs, elapsed)}</td>
        <td>{row.reasoningPerRequest === null
          ? <span className="sp-diagnostics-missing" data-missing="no-thinking">—</span>
          : <>{count(row.reasoningPerRequest)}{row.reasoningMax !== null && <small> · max {count(row.reasoningMax)}</small>}</>}</td>
        <td data-source={row.decodeSource ?? undefined}>{figure(row.decodeTps, rate)}</td><td>{figure(row.prefillTps, rate)}</td>
        <td>{figure(row.cacheHitPct, percent)}</td><td>{figure(row.modelShare, percent)}</td>
      </tr>)}
    </tbody></table>
    <p className="sp-modal-note">Medians over each model&apos;s recent runs at one Reasoning level, measured per model request. First token includes thinking; Answer starts is the first text or tool call. Thinking counts the tokens a request thought, against the budget Low and Medium send to a local llama.cpp model. Generation is measured by the server where it reports it (llama.cpp, Ollama), otherwise in the app. Prefill needs server timings. Cache reuse is the share of prompt tokens the server reused; cloud connections may not report it.</p>
    <details className="sp-diagnostics-recent"><summary>Recent runs</summary>
      <p className="sp-modal-note">Model queue is time spent waiting for another request to release the server. It is separate from First token and generation speed.</p>
      <table aria-label="Recent runs"><thead><tr><th>Ended</th><th>Kind</th><th>Status</th><th>Model</th><th>Rounds</th><th>Total</th><th>Model queue</th><th>First token</th><th>Generation</th><th>Cache reuse</th><th>Tools</th><th>Jev</th></tr></thead><tbody>
        {speed.recent.map(run => <tr key={run.runId}>
          <td>{run.ended === null ? "—" : new Date(run.ended).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</td>
          <td>{run.kind}</td><td>{run.status}{run.review && <small> · {run.review}</small>}</td><td>{run.model}</td><td>{figure(run.rounds, String)}</td><td>{figure(run.ms, elapsed)}</td>
          <td>{figure(run.queueMs, elapsed)}{Boolean(run.queueRequests) && <small> · {run.queueRequests} waits</small>}</td>
          <td>{figure(run.ttftMs, elapsed)}</td><td>{figure(run.decodeTps, rate)}</td><td>{figure(run.cacheHitPct, percent)}</td>
          <td>{figure(run.toolsMs, elapsed)}</td><td>{figure(run.reviewMs, elapsed)}</td>
        </tr>)}
      </tbody></table>
    </details>
  </>;
}

/** Where this app keeps its data, what it is connected to and what the log complained about, in one copyable report. Read-only; never shows a key. */

type Backup = { name: string; bytes: number; created: number };

/**
 * The daily copies of the conversations, and the way back to one.
 *
 * 1.3.0 shipped the saving side and nothing that could use it: seven good copies could sit beside a
 * database the app refused to open, with nothing in the interface mentioning them. Restoring replaces
 * the live database, so it asks first, it refuses while a run is working, and the file it replaces is
 * kept beside the new one rather than deleted.
 *
 * A deleted chat being taken out of the backups ("Also remove it from backups", lib/storage/dbBackup.ts) is shown here as it
 * goes, including one the app finishes at start after it was closed in its middle, and so is a backup it could not
 * rewrite. Copying and restoring wait for it.
 */
function BackupSection() {
  const [backups, setBackups] = useState<Backup[] | null>(null);
  const [removal, setRemoval] = useState<BackupRemovalStatus | null>(null);
  const [busy, setBusy] = useState(""), [note, setNote] = useState(""), [failed, setFailed] = useState("");
  const [confirming, setConfirming] = useState("");
  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/backups");
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not list the backups.");
      setBackups(data.backups); setRemoval(data.removal ?? null);
    } catch (error) { setFailed((error as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  // Followed while it runs; the list is read again when it is done, with the rewritten backups' new sizes.
  useEffect(() => {
    if (!removal?.running) return;
    const timer = setTimeout(() => void load(), 1500);
    return () => clearTimeout(timer);
  }, [removal, load]);
  const working = removal?.running ?? null, lastPass = removal?.passes.at(-1);
  const act = async (body: Record<string, unknown>, label: string) => {
    setBusy(label); setFailed(""); setNote("");
    try {
      const response = await fetch("/api/backups", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "That did not work.");
      setBackups(data.backups);
      setNote(data.restored ? "Restored. Close and reopen the app to read the restored conversations; the database it replaced is kept beside it." : data.status === "saved" ? `Copied as ${data.file}.` : "Nothing to do.");
    } catch (error) { setFailed((error as Error).message); }
    finally { setBusy(""); setConfirming(""); }
  };
  return <>
    <h3>Backups</h3>
    <p className="sp-modal-note">A copy of the conversations is taken once a day and the last seven are kept. Restoring replaces the database in use; the one it replaces is kept beside it, so a restore of the wrong day is itself undoable.</p>
    <div className="sp-diagnostics-actions">
      <button type="button" onClick={() => void act({ action: "backup" }, "backup")} disabled={Boolean(busy) || Boolean(working)}>{busy === "backup" ? "Copying…" : "Back up now"}</button>
    </div>
    {working && <p role="status">A deleted chat is being removed from the backups: {working.checked} of {working.total} checked.</p>}
    {lastPass?.failed.length ? <p role="alert">The last removal from the backups could not rewrite {lastPass.failed.map(backup => `${backup.name} (${backup.reason})`).join(", ")}; it may still hold the deleted chat.</p> : null}
    {note && <p role="status">{note}</p>}
    {failed && <p role="alert">{failed}</p>}
    {backups?.length ? <dl>{backups.map(backup => <Fragment key={backup.name}>
      <dt>{backup.name.slice("spark-chat-".length, -3)}</dt>
      <dd>{megabytes(backup.bytes)}<small> · {new Date(backup.created).toLocaleString()}</small>
        {confirming === backup.name
          ? <><p className="relay-privacy" role="alert">
              Restore the profile database from {new Date(backup.created).toLocaleString()}? This replaces the current database.
              A copy of today’s data stays beside it for recovery. Restart Relay to see restored chats.
            </p>
            <button type="button" onClick={() => void act({ action: "restore", name: backup.name }, backup.name)} disabled={Boolean(busy)}>{busy === backup.name ? "Restoring…" : "Replace the database"}</button> <button type="button" onClick={() => setConfirming("")}>Cancel</button></>
          : <> <button type="button" onClick={() => { setConfirming(backup.name); setNote(""); setFailed(""); }} disabled={Boolean(busy) || Boolean(working)}>Restore</button></>}
      </dd>
    </Fragment>)}</dl> : <p className="sp-modal-note">{backups ? "No copy yet. One is taken the first time the app runs on a new day." : "Reading…"}</p>}
  </>;
}

export default function DiagnosticsSettings({ recovery = false }: { recovery?: boolean } = {}) {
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
  if (recovery) return <section className="sp-diagnostics" aria-label="Recovery">
    <BackupSection />
    <h3>Changes Relay made by itself</h3>
    {error && <p role="alert">{error}</p>}
    {report && <SelfAdjustments adjustments={report.adjustments} onChanged={() => void refresh()} />}
  </section>;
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
        <dt>Keys</dt><dd>{report.keys.note}</dd>
        <dt>Log</dt><dd>{report.profile.logFile ?? "logging is off"}</dd>
        <dt>Workspace</dt><dd>{report.profile.workspace}</dd>
      </dl>

      <h3>Connections</h3>
      {report.connections.length ? <table><thead><tr><th>Id</th><th>Label</th><th>Type</th><th>Host</th><th>Key</th><th>Reasoning</th><th>Context cap</th></tr></thead><tbody>
        {report.connections.map(connection => <tr key={connection.id}><td>{connection.id}</td><td>{connection.label}</td><td>{connection.type}</td><td>{connection.host}</td><td>{connection.hasKey ? "configured" : "none"}</td><td>{connection.reasoning}</td><td>{connection.contextCap ? connection.contextCap.toLocaleString("en-US") : "Agent setting"}</td></tr>)}
      </tbody></table> : <p className="sp-modal-note">No connections are configured.</p>}
      {report.localServer && <>
        <h3>Local model server</h3>
        <LocalWindowLimits facts={report.localServer} settingLabel="Server context window" />
      </>}
      <h3>Contents</h3>
      <dl>
        <dt>Conversations</dt><dd>{report.counts.conversations} <small>· {report.counts.messages} messages</small></dd>
        <dt>Runs</dt><dd>{Object.entries(report.counts.runs).map(([status, count]) => `${count} ${status}`).join(", ") || "none"}{report.counts.notVerified > 0 && <small> · {report.counts.notVerified} completed not verified by Jev</small>}</dd>
        <dt>Bots</dt><dd>{report.counts.bots}</dd>
        <dt>Tasks</dt><dd>{report.counts.tasks.enabled} enabled, {report.counts.tasks.paused} paused <small>· scheduler {report.scheduler.running ? "running" : "not running"}</small></dd>
        {report.engine && <><dt>Engine</dt><dd>{report.engine.installed} <small>· installed {Math.max(0, Math.round((Date.now() - report.engine.installedAt) / 86_400_000))} days ago · {report.engine.latest} is newer{report.engine.published ? `, published ${new Date(report.engine.published).toLocaleDateString()}` : ""} · update it in Local models</small></dd></>}
        {report.floor && <><dt>Every request carries</dt><dd>{report.floor.reserved.toLocaleString()} tokens <small>{` · ${report.floor.tools.toLocaleString()} of tools, ${report.floor.prompt.toLocaleString()} of instructions, ${report.floor.envelope.toLocaleString()} for the run · smallest local model ${report.floor.minimum.toLocaleString()}`}{report.floor.fits ? `, which leaves ${report.floor.headroom.toLocaleString()} of a ${report.floor.fits / 1024}k window for the conversation` : ""}{` · largest: ${report.floor.largest.map(tool => `${tool.name} ${tool.tokens}`).join(", ")}`}</small></dd></>}
        <dt>Jev judgments</dt><dd>{report.counts.judgments}</dd>
        {/* The lifetime count above says whether this has ever happened; this says whether the reviewer is
            earning its place now. Reasons are question ids turned into English, never a criterion's own text. */}
        <dt>Jev this week</dt><dd>{reviewWeekLine(report.review)}{report.review.reasons.length > 1 && <small>{report.review.reasons.slice(1).map(item => ` · ${item.reason} (${item.runs})`)}</small>}</dd>
        <dt>Memory notes</dt><dd>{report.counts.memories}</dd>
      </dl>
      <h3>Settings</h3>
      <dl><dt>Approval mode</dt><dd>{report.settings.approvalMode}</dd><dt>Jev</dt><dd>{report.settings.typeSafeEnabled ? `on · ${report.settings.jevService === "local" ? "local decision model" : report.settings.typeSafeModel}` : "off"}</dd><dt>Context</dt><dd>{report.settings.contextTokens.toLocaleString("en-US")} tokens · {report.settings.maxOutputTokens.toLocaleString("en-US")} output · {report.settings.maxRunSeconds === 0 ? "no run time limit" : `${report.settings.maxRunSeconds} s per run`}</dd><dt>Default model</dt><dd>{report.settings.defaultModel || "picker choice"}</dd></dl>
      <h3>Speed</h3>
      <SpeedSection speed={report.speed} />
      <h3>Experience · last 30 days</h3>
      <ExperienceView book={report.experience} />

      {report.jevUsage && <><h3>Jev · last {report.jevUsage.days} days</h3><JevUsageView usage={report.jevUsage.summary} /></>}
      <h3>Recent warnings and errors</h3>
      {report.recentLog.length ? <ol className="sp-diagnostics-log">{report.recentLog.map((entry, index) => <li key={index}><span className={`sp-diagnostics-level is-${entry.level}`}>{entry.level}</span> <time dateTime={entry.ts}>{entry.ts.replace("T", " ").slice(0, 19)}</time> <strong>{entry.event}</strong> <code>{entry.detail}</code></li>)}</ol> : <p className="sp-modal-note">Nothing in the tail of the current log.</p>}
    </>}
  </section>;
}
