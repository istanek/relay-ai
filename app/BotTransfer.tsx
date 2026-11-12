"use client";
import { useEffect, useId, useRef, useState } from "react";
import type { BotProfile } from "@/lib/team/botTypes";
import type { EndpointModels } from "@/lib/types";
import { modelReferences, type BotBundle, type TransferOptions, type TransferReport } from "@/lib/team/botTransferTypes";
import { parseBotBundle } from "@/lib/team/botTransferValidation";
import BotAvatar from "./BotAvatar";
import styles from "./settingsExtras.module.css";
export default function BotTransfer({ endpoints, onImported }: { endpoints: EndpointModels[]; onImported: (bots: BotProfile[]) => void }) {
  const [bundle, setBundle] = useState<BotBundle | null>(null), [options, setOptions] = useState<TransferOptions>({ mode: "copy", models: [], workspaces: [] });
  const [report, setReport] = useState<TransferReport | null>(null), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(""), [confirmed, setConfirmed] = useState(false);
  const [fileName, setFileName] = useState("");
  const fileInput = useRef<HTMLInputElement>(null), fileId = useId();
  const [target, setTarget] = useState<{ connections: { id: string; label: string; type: string }[]; workspace: string } | null>(null);
  const active = useRef<AbortController | null>(null), fileRevision = useRef(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/bots/transfer", { signal: controller.signal }).then(async response => { if (!response.ok) throw new Error("Could not load destination settings."); setTarget(await response.json()); })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); });
    // react-hooks/exhaustive-deps assumes a ref holds a DOM node and warns that the node will have changed.
    // This one is a revision counter, and bumping whatever it holds *at cleanup time* is the whole point:
    // a reply from the request this effect started must not be applied after the component moved on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => { controller.abort(); active.current?.abort(); fileRevision.current++; };
  }, []);
  const connections = [...new Map([...(target?.connections || []), ...endpoints].map(e => [e.id, e])).values()];
  const invalidate = () => { active.current?.abort(); setBusy(""); setReport(null); setConfirmed(false); setError(""); setNotice(""); };
  const change = (next: TransferOptions) => { invalidate(); setOptions(next); };
  async function call(body: Record<string, unknown>, label: string) {
    active.current?.abort(); const controller = new AbortController(); active.current = controller; setBusy(label); setError(""); setNotice("");
    try {
      const response = await fetch("/api/bots/transfer", { method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal, body: JSON.stringify(body) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "Configuration transfer failed.");
      if (!controller.signal.aborted) return data;
    } catch (error) { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Configuration transfer failed."); }
    finally { if (!controller.signal.aborted) { setBusy(""); active.current = null; } }
  }
  return <div className={`sp-bot-transfer ${styles.transfer}`}>
    <p>Move your bots and scheduled tasks to another computer.</p>
    <section className={styles.card} aria-label="Export bots and tasks">
    <h3>Export</h3>
    <p>Download your bot profiles and task configuration as a JSON file.</p>
    <button type="button" className={styles.button} disabled={!!busy} onClick={async () => {
      const data = await call({ action: "export" }, "Exporting…"); if (!data) return;
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      const link = document.createElement("a"); link.href = url; link.download = `spark-bots-${new Date().toISOString().slice(0, 10)}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(data.redacted ? "Exported. Known credentials were redacted from text; review the file before sharing it." : "Exported bot and task configuration.");
    }}>{busy === "Exporting…" ? "Exporting…" : "Export bots and tasks"}</button>
    <details className={styles.contents}><summary>What is in the export?</summary><dl>
      <dt>Included</dt><dd>Bot personalities, avatars, model choices, teammates, task instructions and workspace paths.</dd>
      <dt>Not included</dt><dd>API keys (an import lists the connections whose key must be entered again), chats, personal memory, downloaded models, local files and installed skills.</dd>
      <dt>App settings</dt><dd>Services are listed for compatibility checks. Each computer keeps its own settings.</dd>
    </dl></details>
    </section>
    <section className={styles.card} aria-label="Import bots and tasks">
    <h3>Import</h3>
    <p>Choose an exported file, then review its contents and compatibility.</p>
    <div className={styles.filePicker}>
    <button type="button" className={styles.button} aria-controls={fileId} aria-describedby={`${fileId}-help`} disabled={busy === "Importing…"} onClick={() => fileInput.current?.click()}>Choose configuration file</button>
    <span className={styles.fileName} role="status">{fileName || "No file selected"}</span>
    <input id={fileId} ref={fileInput} className={styles.fileInput} aria-label="Import configuration file" type="file" accept=".json,application/json" disabled={busy === "Importing…"} onChange={async event => {
      const file = event.target.files?.[0]; invalidate(); setBundle(null); const version = ++fileRevision.current;
      setFileName(file?.name || ""); event.target.value = "";
      if (!file) return;
      try {
        if (file.size > 12 * 1024 * 1024) throw new Error("Configuration file is too large (maximum 12 MiB).");
        const parsed = parseBotBundle(JSON.parse(await file.text())); if (version !== fileRevision.current) return;
        setBundle(parsed); setOptions({ mode: "copy", models: [], workspaces: [] });
      } catch (error) { if (version === fileRevision.current) setError(error instanceof Error ? error.message : "Could not read this file."); }
    }} />
    </div>
    <p className={styles.fileHelp} id={`${fileId}-help`}>JSON · up to 12 MiB. Nothing is imported until you confirm. Imported tasks start paused.</p>
    {bundle && <fieldset disabled={busy === "Importing…"} className={`sp-transfer-draft ${styles.draft}`}>
      <h3>{bundle.bots.length} bots · {bundle.tasks.length} tasks</h3>
      <details><summary>Review exported bot and task instructions</summary>{bundle.bots.map(bot => <article key={bot.id}><strong><BotAvatar bot={bot} /> {bot.name}</strong><p>{bot.description}</p><pre>{bot.instructions}</pre><small>Model: {bot.model || "App default"} · Teammates: {bot.teammates.map(id => bundle.bots.find(b => b.id === id)?.name).join(", ") || "None"}</small>
        {bundle.tasks.filter(t => t.bot_id === bot.id).map(t => <div key={t.id}><h4>{t.name}</h4><pre>{t.prompt}</pre><small>{t.cron ? `${t.cron} · ${t.timezone}` : t.interval_minutes ? `Every ${t.interval_minutes} minutes` : `Once: ${new Date(t.next_run).toLocaleString()}`} · Previously {t.enabled ? "enabled" : "paused"}</small></div>)}</article>)}</details>
      <label className="sp-agent-field"><span>Import mode</span><select aria-label="Import mode" value={options.mode} onChange={event => change({ ...options, mode: event.target.value as TransferOptions["mode"] })}><option value="copy">Create copies — keep existing configuration</option><option value="merge">Update matching IDs — preserve chats and history</option></select></label>
      <h3>Models on this computer</h3><p className="sp-modal-note">Map each saved connection/model if its name differs here. An unavailable model can be imported for setup later; tasks remain paused.</p>
      {modelReferences(bundle).map((ref, index) => {
        const mapping = options.models.find(m => m.sourceEndpoint === ref.endpoint && m.sourceModel === ref.model), endpoint = mapping?.endpoint ?? ref.endpoint, model = mapping?.model ?? ref.model;
        const set = (patch: { endpoint?: string; model?: string }) => change({ ...options, models: [...options.models.filter(m => m.sourceEndpoint !== ref.endpoint || m.sourceModel !== ref.model), { sourceEndpoint: ref.endpoint, sourceModel: ref.model, endpoint, model, ...patch }] });
        return <div className="sp-transfer-mapping" key={JSON.stringify(ref)}><strong>{bundle.connections.find(c => c.id === ref.endpoint)?.label || ref.endpoint} / {ref.model}</strong>
          <div className="sp-task-fields"><label>Destination connection<select aria-label={`Destination connection ${index + 1}`} value={endpoint} onChange={event => set({ endpoint: event.target.value })}>{!connections.some(e => e.id === endpoint) && <option value={endpoint}>{endpoint} (not configured)</option>}{connections.map(e => <option key={e.id} value={e.id}>{e.label}</option>)}</select></label>
            <label>Destination model<input aria-label={`Destination model ${index + 1}`} list={`transfer-models-${index}`} value={model} maxLength={300} onChange={event => set({ model: event.target.value })} /><datalist id={`transfer-models-${index}`}>{(endpoints.find(e => e.id === endpoint)?.models || []).map(m => <option key={m} value={m} />)}</datalist></label></div>
        </div>;
      })}
      {!!bundle.tasks.length && <><h3>Workspace folders</h3><p className="sp-modal-note">Folder mappings do not copy files or rewrite paths inside instructions.</p>{[...new Set(bundle.tasks.map(t => t.workspace))].map((from, index) => <label className="sp-agent-field" key={from}><span>{from}</span><input aria-label={`Destination workspace ${index + 1}`} value={options.workspaces.find(w => w.from === from)?.to ?? from} maxLength={4000} onChange={event => change({ ...options, workspaces: [...options.workspaces.filter(w => w.from !== from), { from, to: event.target.value }] })} />{target?.workspace && <button type="button" className={styles.button} onClick={() => change({ ...options, workspaces: [...options.workspaces.filter(w => w.from !== from), { from, to: target.workspace }] })}>Use this computer’s workspace</button>}</label>)}</>}
      <button type="button" className={styles.button} disabled={!!busy} onClick={async () => { setReport(null); setConfirmed(false); const data = await call({ action: "preview", bundle, options }, "Checking compatibility…"); if (data) setReport(data); }}>Check compatibility</button>
      {report && <section className="sp-transfer-report" aria-label="Compatibility report">
        <h3>{report.canImport ? "Ready to import paused" : "Fix these issues before importing"}</h3>
        <p>{report.botCount} bots and {report.taskCount} tasks. All imported tasks will be paused.</p>
        {!!report.replacingBots.length && <p>Update existing bots: {report.replacingBots.join(", ")}</p>}{!!report.replacingTasks.length && <p>Update existing tasks: {report.replacingTasks.join(", ")}</p>}
        {report.models.map((m, i) => <p key={i}>{m.endpoint} / {m.model}: <strong>{m.available ? "Listed by the destination provider" : "Needs setup or verification"}</strong></p>)}
        {report.issues.map((issue, index) => <article key={index} className={`sp-transfer-issue ${issue.severity}`}><strong>{issue.severity === "error" ? "Required fix" : issue.severity === "warning" ? "Review" : "Note"}: {issue.subject}</strong><p>{issue.message}</p>{issue.fix && <p>{issue.fix}</p>}</article>)}
        <label className="sp-bot-check"><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />I reviewed the configuration, mappings and issues. Import these bots and pause all imported tasks.</label>
        <button type="button" className={styles.button} disabled={!!busy || !confirmed || !report.canImport} onClick={async () => {
          const token = report.token; setReport(null); setConfirmed(false);
          const data = await call({ action: "import", token, confirm: true }, "Importing…"); if (!data) return;
          onImported(data.bots); setBundle(null); setFileName(""); setNotice(`Imported ${data.importedBots} bots and ${data.importedTasks} paused tasks. Review Tasks and resolve any setup issues before enabling them.`);
        }}>Import configuration</button>
      </section>}
    </fieldset>}
    </section>
    {busy && <p role="status" className={styles.feedback}>{busy}</p>}{error && <p role="alert" className={`sp-modal-warn ${styles.feedback}`}>{error}</p>}{notice && <p role="status" className={styles.feedback}>{notice}</p>}
  </div>;
}
