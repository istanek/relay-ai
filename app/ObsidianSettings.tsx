"use client";
import { useSectionDraft } from "./SettingsDrafts";
import { useEffect, useState } from "react";

export async function obsidianAction(body: Record<string, unknown>) {
  const response = await fetch("/api/obsidian", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json(); if (!response.ok) throw new Error(data.error || "Obsidian export failed."); return data;
}
export function ExportObsidianButton({ kind, runId, conversationId, file, root, label = "Export to Obsidian", disabled = false, compact = false }: { kind: "chat" | "report" | "file"; runId?: string; conversationId?: string; file?: string; root?: string; label?: string; disabled?: boolean; compact?: boolean }) {
  const [busy, setBusy] = useState(false), [status, setStatus] = useState(""), [error, setError] = useState(false);
  return <span className="sp-obsidian-export"><button type="button" disabled={busy || disabled} onClick={async () => {
    setBusy(true); setStatus(""); setError(false);
    try { const result = await obsidianAction({ action: "export", kind, runId, conversationId, file, root }); setStatus(`Saved: ${result.path}`); }
    catch (error) { setError(true); setStatus((error as Error).message); } finally { setBusy(false); }
  }}>{busy ? "Exporting…" : label}</button>{status && (compact ? <details className="sp-export-result"><summary role={error ? "alert" : "status"}>{error ? "Export failed" : "Exported"}</summary><span>{status}</span></details> : <small role={error ? "alert" : "status"} className={error ? "sp-modal-warn" : ""}>{status}</small>)}</span>;
}

type VaultForm = { vault: string; automaticBackup: boolean };

export default function ObsidianSettings({ active = true }: { active?: boolean }) {
  const [canBrowse, setCanBrowse] = useState(false), [status, setStatus] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  // The form as it shows, and the saved values it was filled from (none before the first read): it holds an unsaved
  // change while the two differ.
  const [form, setForm] = useState<{ shown: VaultForm; saved: VaultForm | null }>({ shown: { vault: "", automaticBackup: false }, saved: null });
  const { vault, automaticBackup } = form.shown, loaded = Boolean(form.saved);
  const edit = (change: Partial<VaultForm>) => setForm(current => ({ ...current, shown: { ...current.shown, ...change } }));
  const [backupStatus, setBackupStatus] = useState<{ status: string; detail: string; at: number } | null>(null);
  useSectionDraft("obsidian", "Obsidian vault", Boolean(form.saved && JSON.stringify(form.shown) !== JSON.stringify(form.saved)),
    async () => !busy && act("save"));
  // Read when the section is shown, and again each time it is shown until a read has succeeded. What was read is not
  // read again: the read fills the form, and the section stays mounted to keep what was typed into it.
  useEffect(() => {
    if (!active || loaded) return;
    const controller = new AbortController(); setError("");
    void fetch("/api/obsidian", { signal: controller.signal }).then(async response => {
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      const saved: VaultForm = { vault: data.vault, automaticBackup: data.automaticBackup };
      setForm({ shown: saved, saved }); setBackupStatus(data.backupStatus); setCanBrowse(data.canBrowse);
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [active, loaded]);
  async function act(action: "browse" | "save") {
    setBusy(true); setError(""); setStatus("");
    try {
      const result = await obsidianAction({ action, vault, automaticBackup });
      if (action === "browse") { if (result.folder) edit({ vault: result.folder }); }
      else {
        const saved: VaultForm = { vault: result.vault, automaticBackup: result.automaticBackup };
        setForm({ shown: saved, saved });
        setStatus(result.vault ? result.automaticBackup ? "Saved. Each finished task will back up participating bots' history and notes."
          : "Vault saved. Manual exports are available; automatic backups are off." : "No vault selected; history stays in the app.");
      }
      return true;
    }
    catch (error) { setError((error as Error).message); return false; } finally { setBusy(false); }
  }
  return <fieldset className="sp-integration-settings" disabled={busy || !loaded}>
    <p className="sp-modal-note">Save results as Markdown in your Obsidian vault. Exports are snapshots made when you click Export; existing notes are never overwritten.</p>
    <label className="sp-agent-field"><span>Obsidian vault folder</span>
      <input value={vault} onChange={event => edit({ vault: event.target.value })} placeholder="Full path to your existing vault" /></label>
    <label className="sp-agent-field"><span>Automatically back up bot history and memory after each task</span>
      <input type="checkbox" checked={automaticBackup} onChange={event => edit({ automaticBackup: event.target.checked })} /></label>
    <p className="sp-modal-note">Includes completed, failed and stopped tasks in separate folders for each bot. Snapshots preserve existing notes and exclude internal reasoning. A missing vault never stops a chat. Turn this off to keep new history only in the app.</p>
    <div className="sp-integration-actions">{canBrowse && <button type="button" onClick={() => void act("browse")}>Browse vault</button>}<button type="button" onClick={() => void act("save")}>Save vault</button></div>
    {backupStatus && <p className={backupStatus.status === "error" ? "sp-modal-warn" : "sp-modal-note"} role="status">Last automatic backup: {backupStatus.detail} {new Date(backupStatus.at).toLocaleString()}</p>}
    {error && <p className="sp-modal-warn" role="alert">{error}</p>}{status && <p role="status">{status}</p>}
    <dl className="sp-obsidian-folders"><dt>Reports</dt><dd>Task results, checks, sources and links to the original conversation.</dd><dt>Markdowns</dt><dd>Exported Markdown documents with source metadata.</dd><dt>Code reviews</dt><dd>Current code snapshots, file hashes and source chat links.</dd><dt>Chats</dt><dd>Readable conversations without internal reasoning or raw tool payloads.</dd><dt>Assets</dt><dd>Images exported from the file panel, linked from their notes.</dd></dl>
    <p className="sp-modal-note">Automatic snapshots are under Agents / bot ID / History. A manual report or file export includes its source chat when available. No Obsidian plugin or API key is needed.</p>
  </fieldset>;
}
