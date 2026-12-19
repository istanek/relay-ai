"use client";
import { useEffect, useId, useRef, useState } from "react";
import type { AgentMemoryEntry } from "@/lib/types";
import { useSectionDraft } from "./SettingsDrafts";
import styles from "./projectKnowledge.module.css";

type ProjectNote = {
  id: string; workspace: string; title: string; content: string; revision: number; created: number; updated: number;
  sourceBotId?: string | null; sourceNoteId?: string | null;
};
type ProjectData = { workspace: string; notes: ProjectNote[] };
type Draft = { id?: string; expectedRevision?: number; title: string; content: string };
const emptyDraft = (): Draft => ({ title: "", content: "" });
const errorText = (code: unknown) => code === "conflict"
  ? "This note changed or was removed. Refresh and review the saved notes. Your draft has been kept."
  : code === "source-restricted"
    ? "This note cannot be shared. Global notes and protected account information stay out of shared project knowledge."
    : code === "invalid"
      ? "Check the title and note. Use a title up to 100 characters and a note up to 800 characters, without passwords or API keys."
      : code === "forbidden"
        ? "This request could not be accepted. Reopen the app settings and try again."
        : "Could not confirm the change. Refresh the saved notes before trying again. Your draft has been kept.";

/** User-curated notes are a separate workspace resource, never an automatic copy of private bot memory. */
type ProjectProps = { workspace?: string; active?: boolean; show?: () => void };

function useProjectNotes({ workspace, active = true, show }: ProjectProps) {
  const [data, setData] = useState<ProjectData | null>(null), [draft, setDraft] = useState<Draft>(emptyDraft);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [refresh, setRefresh] = useState(0);
  const [error, setError] = useState(""), [notice, setNotice] = useState(""), [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [conflicted, setConflicted] = useState(false);
  const titleId = useId(), contentId = useId(), editor = useRef<HTMLInputElement>(null);
  const requests = useRef(new Set<AbortController>());
  useEffect(() => {
    const active = requests.current;
    return () => { for (const controller of active) controller.abort(); active.clear(); };
  }, []);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController(); setLoading(true);
    const query = new URLSearchParams(workspace ? { workspace } : {});
    fetch(`/api/project-knowledge?${query}`, { signal: controller.signal, cache: "no-store" }).then(async response => {
      if (!response.ok) throw new Error("Shared project knowledge is unavailable. Refresh to try again.");
      const value: ProjectData = await response.json();
      if (!controller.signal.aborted) setData(value);
    }).catch(() => {
      if (!controller.signal.aborted) setError("Shared project knowledge is unavailable. Refresh to try again. Your draft has been kept.");
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [workspace, refresh, active]);

  const mutate = async (body: Record<string, unknown>) => {
    const controller = new AbortController(); requests.current.add(controller);
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/project-knowledge", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, workspace: data?.workspace ?? workspace }), signal: controller.signal });
      const value = await response.json();
      if (controller.signal.aborted) return false;
      if (!response.ok) {
        setError(errorText(value.code));
        if (value.code === "conflict") { setConflicted(true); setRefresh(current => current + 1); }
        return false;
      }
      if (body.action === "save") {
        setDraft(emptyDraft()); setConflicted(false);
        setNotice("Project note saved. All bots working in this folder can retrieve it on their next task.");
      } else {
        if (draft.id === body.id) { setDraft(emptyDraft()); setConflicted(false); }
        setConfirmDelete(null); setNotice("Shared project note deleted. The original bot note, if any, is unchanged.");
      }
      setRefresh(current => current + 1);
      return true;
    } catch {
      if (!controller.signal.aborted) setError(errorText(undefined)); return false;
    } finally {
      requests.current.delete(controller);
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  const edit = (note: ProjectNote) => {
    setDraft({ id: note.id, expectedRevision: note.revision, title: note.title, content: note.content });
    setConflicted(false); setError(""); setNotice(""); setConfirmDelete(null);
    requestAnimationFrame(() => editor.current?.focus());
  };
  const latest = draft.id ? data?.notes.find(note => note.id === draft.id) : undefined;
  const changedSinceEdit = Boolean(latest && latest.revision !== draft.expectedRevision);
  const removedSinceEdit = Boolean(draft.id && data && !loading && !latest);
  const dirty = Boolean(draft.id || draft.title || draft.content);
  useSectionDraft("identity", "Project note for all bots", dirty, async () => {
    if (busy || loading || changedSinceEdit || removedSinceEdit || !draft.title.trim() || !draft.content.trim()) {
      setError("Check the project note title and content before saving.");
      return false;
    }
    return mutate({ action: "save", ...draft });
  }, show);
  return {
    data, draft, setDraft, loading, busy, setRefresh, error, setError, notice, setNotice, confirmDelete, setConfirmDelete, conflicted, setConflicted,
    titleId, contentId, editor, mutate, edit, latest, changedSinceEdit, removedSinceEdit, dirty
  };
}

export default function ProjectKnowledge(props: ProjectProps) {
  const {
    data, draft, setDraft, loading, busy, setRefresh, error, setError, notice, setNotice, confirmDelete, setConfirmDelete, conflicted, setConflicted,
    titleId, contentId, editor, mutate, edit, latest, changedSinceEdit, removedSinceEdit, dirty
  } = useProjectNotes(props);
  return <section className={styles.root} aria-label="Shared project knowledge" aria-busy={loading || busy}>
    <div className={styles.heading}><h3>Shared project knowledge</h3><button type="button" disabled={loading || busy} onClick={() => { setError(""); setRefresh(current => current + 1); }}>Refresh project notes</button></div>
    <p className="sp-modal-note">Add project decisions and conventions that every bot working in this folder may retrieve. These notes stay in this project; each bot’s personal memory stays separate. Changes apply to new tasks.</p>
    {data && <p className={styles.workspace}>Project folder: <code data-project-workspace={data.workspace}>{data.workspace}</code></p>}
    {error && <p role="alert" className="sp-modal-warn">{error}</p>}
    {notice && <p role="status" className="sp-modal-note">{notice}</p>}
    {loading && <p role="status">Loading project notes…</p>}
    {data && <>
      <div className="sp-memory-list">{data.notes.map(note => <article key={note.id} data-project-note-id={note.id} aria-label={`Project note: ${note.title}`}>
        <header><strong>{note.title}</strong><small>All bots in this project · Revision {note.revision}</small></header>
        <p className={styles.content}>{note.content}</p>
        {note.sourceNoteId && <p className="sp-modal-note">Shared from bot memory. Forgetting the source note also removes its shared copy.</p>}
        <footer><time dateTime={new Date(note.updated).toISOString()}>{new Date(note.updated).toLocaleDateString()}</time><span className="sp-memory-actions">
          <button type="button" aria-label={`Edit project note: ${note.title}`} disabled={busy || loading || dirty} onClick={() => edit(note)}>Edit</button>
          <button type="button" aria-label={`Delete project note: ${note.title}`} disabled={busy || loading} onClick={() => { setConfirmDelete(note.id); setError(""); setNotice(""); }}>Delete project note</button>
        </span></footer>
        {confirmDelete === note.id && <div className={styles.confirm} role="group" aria-label={`Confirm deletion of ${note.title}`}>
          <p>Remove this shared note for all bots in this project? Any original bot note is kept.</p>
          <div className={styles.actions}><button type="button" disabled={busy} onClick={() => setConfirmDelete(null)}>Keep shared note</button>
            <button type="button" disabled={busy || loading} onClick={() => void mutate({ action: "delete", id: note.id, expectedRevision: note.revision })}>Delete shared note</button></div>
        </div>}
      </article>)}</div>
      {!data.notes.length && <p className="sp-modal-note">No shared project notes yet. Add one below or choose Share with project on a bot’s workspace note.</p>}
      <div className={styles.editor} role="group" aria-label={draft.id ? "Edit shared project note" : "Add shared project note"}>
        <strong>{draft.id ? "Edit note" : "New note"} · All bots in this project</strong>
        <label htmlFor={titleId}>Title<input ref={editor} id={titleId} aria-label="Project knowledge title" maxLength={100} value={draft.title} disabled={busy}
          onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault(); }} onChange={event => setDraft(current => ({ ...current, title: event.target.value }))} /></label>
        <label htmlFor={contentId}>Note<textarea id={contentId} aria-label="Project knowledge note" maxLength={800} rows={4} value={draft.content} disabled={busy}
          onChange={event => setDraft(current => ({ ...current, content: event.target.value }))} /></label>
        <small>{draft.content.length}/800 characters · Keep credentials in Connections.</small>
        {(changedSinceEdit || (conflicted && draft.id)) && <div className={styles.conflict} role="status">
          {latest ? <>
            <p>A newer saved revision is available. Your draft is still above; compare it before saving.</p>
            <strong>{latest.title}</strong><p className={styles.content}>{latest.content}</p>
            <div className={styles.actions}>
              <button type="button" disabled={busy || loading} onClick={() => edit(latest)}>Use latest saved note</button>
              <button type="button" disabled={busy || loading} onClick={() => { setDraft(current => ({ ...current, expectedRevision: latest.revision })); setConflicted(false); setError(""); }}>Keep my draft for revision {latest.revision}</button>
            </div>
          </> : <p>This note is no longer in the saved list. You can cancel this edit or explicitly add your draft as a new note.</p>}
        </div>}
        <div className={styles.actions}>
          {dirty && <button type="button" disabled={busy} onClick={() => { setDraft(emptyDraft()); setConflicted(false); setError(""); }}>Cancel project note edit</button>}
          {removedSinceEdit && <button type="button" disabled={busy || loading} onClick={() => { setDraft(current => ({ title: current.title, content: current.content })); setConflicted(false); setError(""); }}>Use draft as a new note</button>}
          <button type="button" disabled={busy || loading || changedSinceEdit || removedSinceEdit || !draft.title.trim() || !draft.content.trim()}
            onClick={() => void mutate({ action: "save", ...draft })}>{busy ? "Saving…" : draft.id ? "Save project note" : "Add project note"}</button>
        </div>
      </div>
    </>}
  </section>;
}

export function ShareProjectNoteButton({ note, botId, workspace, disabled, onShared }: {
  note: AgentMemoryEntry; botId: string; workspace?: string; disabled?: boolean; onShared: () => void;
}) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  return <span className={styles.share}>
    <button type="button" disabled={disabled || busy} aria-label={`Share with project: ${note.key}`} onClick={async () => {
      const controller = new AbortController(); request.current = controller; setBusy(true); setError("");
      try {
        const response = await fetch("/api/project-knowledge", { method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal,
          body: JSON.stringify({ action: "share-note", workspace, botId, noteId: note.id, expectedUpdated: note.updated }) });
        const value = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) { setError(errorText(value.code)); return; }
        onShared();
      } catch { if (!controller.signal.aborted) setError("Could not confirm sharing. Check Shared project knowledge before trying again."); }
      finally { if (!controller.signal.aborted) setBusy(false); }
    }}>{busy ? "Sharing…" : "Share with project"}</button>
    {error && <span role="alert" className="sp-modal-warn">{error}</span>}
  </span>;
}
