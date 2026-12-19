"use client";
import { useEffect, useRef, useState } from "react";
import type { ReviewFile } from "./CodeReview";

export default function CodeEditor({ target, onDone }: { target: ReviewFile; onDone: (saved: boolean) => void }) {
  const [loaded, setLoaded] = useState<{ content: string; sha256: string } | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [discard, setDiscard] = useState(false);
  const cancel = useRef<HTMLButtonElement>(null), input = useRef<HTMLTextAreaElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (loaded) input.current?.focus();
  }, [loaded]);
  useEffect(() => {
    if (discard) keep.current?.focus();
  }, [discard]);
  const dirty = Boolean(loaded && draft !== loaded.content);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ file: target.path, edit: "1", ...(target.runId ? { runId: target.runId } : {}) });
    fetch(`/api/workspace?${query}`, { signal: controller.signal, cache: "no-store" }).then(async response => {
      const file = await response.json();
      if (!response.ok) throw new Error(file.error);
      if (file.root !== target.root || file.truncated) throw new Error("Could not load the full file from this workspace.");
      if (!controller.signal.aborted) { setLoaded(file); setDraft(file.content); }
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [target.path, target.root, target.runId]);
  useEffect(() => {
    const prevent = (event: BeforeUnloadEvent) => { if (dirty) { event.preventDefault(); event.returnValue = ""; } };
    window.addEventListener("beforeunload", prevent); return () => window.removeEventListener("beforeunload", prevent);
  }, [dirty]);
  const save = async () => {
    if (!loaded || !dirty || saving || discard) return;
    setSaving(true); setError("");
    try {
      const response = await fetch("/api/workspace", { method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ file: target.path, runId: target.runId, root: target.root, content: draft, expectedHash: loaded.sha256 }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      onDone(true);
    } catch (caught) { setError((caught as Error).message); }
    finally { setSaving(false); }
  };
  const resume = () => {
    setDiscard(false);
    requestAnimationFrame(() => input.current?.focus());
  };
  return <section className="sp-edit-pane" aria-label="File editor" onKeyDown={event => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (discard) resume();
      else cancel.current?.focus();
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void save();
    }
  }}>
    <div className="sp-review-toolbar"><span>{dirty ? "Unsaved changes" : "Editing"}</span><div>
      <button ref={cancel} type="button" disabled={saving || discard} onClick={() => dirty ? setDiscard(true) : onDone(false)}>Cancel edit</button>
      <button type="button" disabled={!loaded || !dirty || saving || discard} onClick={() => void save()} aria-keyshortcuts="Control+S Meta+S">
        {saving ? "Saving…" : "Save file"}
      </button>
    </div></div>
    {discard && <div className="sp-review-notice" role="alert">
      <strong>Discard your unsaved edits?</strong>
      <button type="button" onClick={() => onDone(false)}>Discard edits</button>
      <button ref={keep} type="button" onClick={resume}>Keep editing</button>
    </div>}
    {error && <p className="sp-review-notice" role="alert">{error}</p>}
    {loaded ? <textarea ref={input} className="sp-code-editor" aria-label={`Edit ${target.path}`} value={draft}
      readOnly={saving || discard} spellCheck={false} onChange={event => setDraft(event.target.value)} />
      : !error && <p className="sp-review-empty" role="status">Loading the full file…</p>}
    {loaded && <footer className="sp-review-footer">
      <span>{draft.split("\n").length} lines · UTF-8</span><span>Ctrl/⌘+S saves · Esc focuses controls</span>
    </footer>}
  </section>;
}
