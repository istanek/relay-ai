"use client";

import { useEffect, useRef, useState } from "react";
import { ExportObsidianButton } from "./ObsidianSettings";
import "./chatExport.css";

export default function ChatExportButton({ conversationId, label = "Export chat", disabled = false }: { conversationId: string; label?: string; disabled?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const operation = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  useEffect(() => () => operation.current?.abort(), []);
  function close() { operation.current?.abort(); operation.current = null; setBusy(false); dialog.current?.close(); }
  async function download() {
    const request = new AbortController(); operation.current = request;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/export`, { cache: "no-store", signal: request.signal });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        throw new Error(result?.error || "Could not export this chat. Please try again.");
      }
      const blob = await response.blob();
      if (request.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url; anchor.download = `chat-${conversationId}.md`;
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      dialog.current?.close();
    } catch (caught) { if (!request.signal.aborted) setError(caught instanceof Error ? caught.message : "Could not export this chat. Please try again."); }
    finally { if (operation.current === request) { operation.current = null; setBusy(false); } }
  }
  return <span className="sp-obsidian-export sp-chat-export">
    <button type="button" disabled={disabled} onClick={() => { setError(""); dialog.current?.showModal(); }}>{label}</button>
    <dialog ref={dialog} className="sp-chat-export-dialog" aria-label="Export chat" onCancel={event => { event.preventDefault(); close(); }}>
      <header><h2>Export chat</h2><button type="button" aria-label="Close export" onClick={close}>×</button></header>
      <p>Save a readable copy of this conversation as Markdown.</p>
      <button type="button" className="sp-chat-download" disabled={busy} onClick={() => void download()}>{busy ? "Preparing…" : "Download Markdown"}</button>
      {error && <p className="sp-modal-warn" role="alert">{error}</p>}
      <div className="sp-chat-export-vault"><ExportObsidianButton kind="chat" conversationId={conversationId} disabled={busy} />
        <small>Uses the vault selected in Settings → Obsidian.</small></div>
    </dialog>
  </span>;
}
