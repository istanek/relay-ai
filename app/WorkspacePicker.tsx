"use client";
import { useEffect, useId, useRef, useState } from "react";
import { ICONS } from "@/lib/client/icons";
import type { WorkingFolder } from "./WorkingFolder";
import "./sessionPanel.css";

const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/**
 * The working folder, under the message box: its name opens the files in it, and the arrow beside it chooses another
 * folder, from the ones recent tasks worked in or anywhere on the computer. A chat keeps the folder it started in;
 * choosing another applies to new chats, which `pinned` says while the two differ.
 */
export default function WorkspacePicker({ folder, path, pinned, onBrowseFiles }: {
  /** The chosen folder and how to change it; `path` is the open chat's own folder, which can differ from it. */
  folder: WorkingFolder; path: string; pinned: string; onBrowseFiles: () => void;
}) {
  const canBrowse = Boolean(folder.workspace?.canBrowse);
  const [open, setOpen] = useState(false), [recent, setRecent] = useState<string[] | null>(null);
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), id = useId();
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetch("/api/workspace?recent=1", { cache: "no-store", signal: controller.signal }).then(response => response.json())
      .then((data: { recent?: string[] }) => setRecent(Array.isArray(data.recent) ? data.recent : []))
      .catch(() => { if (!controller.signal.aborted) setRecent([]); });
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    requestAnimationFrame(() => root.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus());
    return () => { controller.abort(); document.removeEventListener("pointerdown", outside); };
  }, [open]);
  const act = (action: () => void) => () => { setOpen(false); action(); };
  return <div ref={root} className="sp-folder" onKeyDown={event => {
    if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
  }}>
    <button type="button" className="sp-folder-name" aria-label="Browse workspace" onClick={onBrowseFiles}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS.folder} /></svg>
      <strong>{path ? nameOf(path) : "Workspace"}</strong><span className="sp-visually-hidden">{path}</span>
    </button>
    <button ref={trigger} type="button" className="sp-folder-choose" aria-label="Choose working folder" aria-haspopup="menu" aria-expanded={open}
      aria-controls={id} onClick={() => setOpen(value => !value)}><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg></button>
    {open && <div id={id} className="sp-folder-menu" role="menu" aria-label="Working folder">
      <p className="sp-folder-current"><small>{pinned ? "This chat works in" : "Working folder"}</small>{path || "Not chosen"}</p>
      {pinned && <p className="sp-folder-note">It stays where it started. New chats use <strong>{nameOf(pinned)}</strong>.</p>}
      {recent && recent.length > 0 && <>
        <p className="sp-folder-heading">Recent</p>
        {recent.map(item => <button key={item} type="button" role="menuitem" onClick={act(() => void folder.save({ folder: item }))}>
          <strong>{nameOf(item)}</strong><small>{item}</small></button>)}
      </>}
      <p className="sp-folder-heading">Another folder</p>
      {canBrowse && <button type="button" role="menuitem" onClick={act(() => void folder.save({ browse: true }))}><strong>Choose a folder…</strong></button>}
      <button type="button" role="menuitem" onClick={act(() => folder.setOpen(true))}>
        <strong>{canBrowse ? "Type a path…" : "Choose a folder…"}</strong></button>
    </div>}
  </div>;
}
