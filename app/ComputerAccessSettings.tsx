"use client";
import { useState } from "react";
import type { ComputerAccess } from "@/lib/team/botTypes";
import styles from "./computerAccessSettings.module.css";

export default function ComputerAccessSettings({ value, protectedBot, disabled, onChange }: {
  value?: ComputerAccess;
  protectedBot: boolean;
  disabled?: boolean;
  onChange: (value: ComputerAccess | undefined) => void;
}) {
  const [picking, setPicking] = useState(false);
  const [manual, setManual] = useState(false);
  const [error, setError] = useState("");
  async function addFolder() {
    if (!value || picking || disabled || value.readFolders.length >= 8 || value.readFolders.some(folder => !folder.trim())) return;
    setPicking(true); setError("");
    try {
      const response = await fetch("/api/bots/folders", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ current: value.readFolders.at(-1) }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not choose a folder. Try again.");
      setManual(data.canBrowse === false);
      if (data.canBrowse === false) onChange({ ...value, readFolders: [...value.readFolders, ""] });
      else if (typeof data.folder === "string" && data.folder) {
        const key = (path: string) => /^[a-z]:[\\/]/i.test(path) ? path.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase() : path.replace(/\/$/, "");
        if (!value.readFolders.some(folder => key(folder.trim()) === key(data.folder))) {
          onChange({ ...value, readFolders: [...value.readFolders, data.folder] });
        }
      }
    } catch (error) { setError(error instanceof Error ? error.message : "Could not choose a folder. Try again."); }
    finally { setPicking(false); }
  }
  return <fieldset className={styles.access} disabled={disabled || picking}>
    <legend>Computer access</legend>
    <label className="sp-bot-check">
      <input type="checkbox" checked={Boolean(value)} disabled={protectedBot || disabled}
        onChange={event => onChange(event.target.checked ? { commands: "disabled", readFolders: [] } : undefined)} />
      Computer troubleshooting access
    </label>
    {!value ? <p className="sp-modal-note">Use a restricted tool set for computer diagnostics and repairs.</p> : <>
      <p className="sp-modal-note">Starts with read-only diagnostics and workspace reading. Additional folders below are read-only too.</p>
      <label className="sp-bot-check">
        <input type="checkbox" checked={value.commands === "ask"}
          onChange={event => onChange({ ...value, commands: event.target.checked ? "ask" : "disabled" })} />
        Allow repair commands
      </label>
      <p className="sp-modal-note">Every command or runtime installation requires confirmation, even when approvals are set to Auto. Commands have your normal Windows access, including outside these folders; administrator access is not granted automatically.</p>
      <div className={styles.folders}>
        <span className={styles.label}>Additional read-only folders</span>
        {value.readFolders.map((folder, index) => <div key={index} className={styles.folder}>
          <input aria-label={`Read-only folder ${index + 1}`} required maxLength={4096} value={folder}
            placeholder="C:\Users\YourName\Documents"
            onChange={event => onChange({ ...value, readFolders: value.readFolders.map((path, current) => current === index ? event.target.value : path) })} />
          <button type="button" className={styles.remove} aria-label={`Remove read-only folder ${index + 1}`}
            onClick={() => onChange({ ...value, readFolders: value.readFolders.filter((_, current) => current !== index) })}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </div>)}
        <button type="button" className={styles.add} disabled={value.readFolders.length >= 8 || value.readFolders.some(folder => !folder.trim())}
          onClick={() => void addFolder()}>{picking ? "Choosing folder…" : "Add folder"}</button>
        {error && <p role="alert" className="sp-modal-warn">{error}</p>}
        <p className="sp-modal-note">{manual ? "The folder picker is available in the desktop app. Enter an absolute folder path here." : "Choose a folder from your computer."} Up to 8 folders; save the bot to apply changes.</p>
      </div>
      <p className="sp-modal-note">{protectedBot ? "This bot keeps its troubleshooting restrictions." : "After saving, troubleshooting restrictions stay enabled for this bot."} Turn off repair commands or remove folders to reduce access.</p>
    </>}
  </fieldset>;
}
