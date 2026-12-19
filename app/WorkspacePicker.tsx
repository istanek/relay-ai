"use client";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ICONS } from "@/lib/client/icons";
import type { WorkingFolder } from "./WorkingFolder";
import "./sessionPanel.css";

const nameOf = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/**
 * The working folder, in the chat header: one button with the folder's name, which opens a menu. The menu shows
 * the folder's whole path, opens its files, and chooses another folder, from the ones recent tasks worked in or
 * anywhere on the computer. A chat keeps the folder it started in; choosing another applies to new chats, which
 * `pinned` says while the two differ.
 */
export default function WorkspacePicker({ folder, path, pinned, onNotes, onBrowseFiles }: {
  /** The chosen folder and how to change it; `path` is the open chat's own folder, which can differ from it. */
  folder: WorkingFolder; path: string; pinned: string; onBrowseFiles: () => void; onNotes: () => void;
}) {
  const [copy, setCopy] = useState("");
  const canBrowse = Boolean(folder.workspace?.canBrowse);
  const [open, setOpen] = useState(false), [recent, setRecent] = useState<string[] | null>(null);
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), id = useId();
  const items = () => [...(root.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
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
  // Escape closes the menu and returns to the button; the arrow keys, Home and End move among its items.
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); return; }
    const all = items(), at = all.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? (at + 1) % all.length : event.key === "ArrowUp" ? (at + all.length - 1) % all.length
      : event.key === "Home" ? 0 : event.key === "End" ? all.length - 1 : -1;
    if (next >= 0 && all.length) { event.preventDefault(); all[next].focus(); }
  };
  return <div ref={root} className="sp-folder" onKeyDown={keys} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }}>
    <button ref={trigger} type="button" className="sp-folder-button" aria-haspopup="menu" aria-expanded={open} aria-controls={id}
      onClick={() => { setCopy(""); setOpen(value => !value); }}>
      <svg className="sp-folder-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS.folder} /></svg>
      <span className="sp-visually-hidden">Working folder: </span><strong>{path ? nameOf(path) : "Not chosen"}</strong>
      <svg className="sp-folder-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4" /></svg>
    </button>
    {open && <div id={id} className="sp-folder-menu" role="menu" aria-label="Working folder">
      <p className="sp-folder-current"><small>{pinned ? "This chat works in" : "Working folder"}</small>{path || "Not chosen"}</p>
      {pinned && <p className="sp-folder-note">It stays where it started. New chats use <strong>{nameOf(pinned)}</strong>.</p>}
      <button type="button" role="menuitem" onClick={act(onBrowseFiles)}><strong>Show files</strong></button>
      <button type="button" role="menuitem" onClick={act(onNotes)}><strong>Project notes</strong></button>
      {path && <button role="menuitem" type="button" onClick={async () => {
        try { await navigator.clipboard.writeText(path); setCopy("Copied"); }
        catch { setCopy("Copy failed. Select the path above."); }
      }}><strong aria-live="polite">{copy || "Copy path"}</strong></button>}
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
