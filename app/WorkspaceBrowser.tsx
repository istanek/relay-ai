"use client";
import { useEffect, useRef, useState } from "react";
import type { ReviewFile } from "./CodeReview";
import { ICONS } from "@/lib/client/icons";

type Weight = { bytes: number; files: number; entries: Record<string, number>; largest: { path: string; bytes: number }[]; limited: boolean };
type Tree = { root: string;
  entries: { path: string; kind: "file" | "folder"; bytes: number }[]; weight: Weight | null; limited: boolean; commands: { id: string; output: string }[] };

/** Sizes a person reads at a glance. A generated image is tens of megabytes; a note is a few hundred bytes. */
const size = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
  : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(bytes >= 10 * 1024 ** 2 ? 0 : 1)} MB`
  : bytes >= 1024 ? `${Math.round(bytes / 1024)} kB` : `${bytes} B`;
type WorkspaceProps = {
  runId?: string;
  selected?: string;
  visible: boolean;
  onChangeFolder: () => void;
  onReviewFile: (target: ReviewFile) => void;
};

const name = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
const revealSelected = (node: HTMLButtonElement | null) => node?.scrollIntoView({ block: "nearest", behavior: "instant" });

/** One explorer and one review pane. Directory polling never owns the reader's error, selection or scroll. */
export default function WorkspaceBrowser({ runId, selected, visible, onChangeFolder, onReviewFile }: WorkspaceProps) {
  const [tree, setTree] = useState<Tree | null>(null);
  const [path, setPath] = useState(() => selected?.split(/[\\/]/).slice(0, -1).join("/") || ".");
  const [tab, setTab] = useState("files"), [error, setError] = useState(""), [actionError, setActionError] = useState("");
  const [revision, setRevision] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!visible) return;
    panel.current?.focus({ preventScroll: true });
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const query = new URLSearchParams({ tree: "1", path, ...(runId ? { runId } : {}) });
        const response = await fetch(`/api/workspace?${query}`, { signal: controller.signal, cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        if (!controller.signal.aborted) { setTree(data); setError(""); }
      } catch (error) { if (!controller.signal.aborted) setError((error as Error).message); }
      finally { pending = false; }
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 2500);
    return () => { controller.abort(); clearInterval(timer); };
  }, [path, runId, revision, visible]);
  const visit = (next: string) => {
    setError(""); setActionError(""); setTree(null); setPath(next);
  };
  const reveal = async () => {
    try {
      const response = await fetch("/api/workspace", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ reveal: path, ...(runId ? { runId } : {}) }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setActionError("");
    } catch (error) { setActionError((error as Error).message); }
  };
  const segments = path === "." ? [] : path.split(/[\\/]/).filter(Boolean);
  return <div ref={panel} tabIndex={-1} role="region" aria-label="Workspace" className="sp-explorer" hidden={!visible}>
    <nav className="sp-file-trail" aria-label="Folder path">
      <button type="button" disabled={!segments.length} onClick={() => visit(".")}>{tree ? name(tree.root) : "Workspace"}</button>
      {segments.map((segment, i) => <button type="button" key={i} disabled={i === segments.length - 1}
        onClick={() => visit(segments.slice(0, i + 1).join("/"))}>{segment}</button>)}
    </nav>
    <div className="sp-explorer-tabs">
      <button type="button" aria-pressed={tab === "files"} onClick={() => setTab("files")}>Files</button>
      <button type="button" aria-pressed={tab === "commands"} onClick={() => setTab("commands")}>Command output</button>
      <button type="button" onClick={() => setRevision(value => value + 1)}>Refresh</button>
    </div>
    {error && <p role="alert" className="sp-review-notice">{error}</p>}
    {actionError && <p role="alert" className="sp-review-notice">{actionError}</p>}
    {tab === "files" ? <div className="sp-explorer-list" key={path}>
      {path !== "." && <button type="button" onClick={() => visit(segments.slice(0, -1).join("/") || ".")}>↑ Parent folder</button>}
      {tree?.entries.map(entry => <button key={entry.path} type="button"
        {...(selected === entry.path.replaceAll("\\", "/") ? { "aria-current": true, ref: revealSelected } : {})}
        onClick={() => entry.kind === "folder" ? visit(entry.path)
          : onReviewFile({ kind: "file", path: entry.path, root: tree.root, runId, view: "current" })}>
        <svg aria-hidden="true" viewBox="0 0 24 24"><path d={entry.kind === "folder" ? ICONS.folder : ICONS.docs} /></svg>
        <span>{name(entry.path)}</span><small>{size(tree.weight?.entries[entry.path] ?? entry.bytes)}</small>
      </button>)}
      {!tree && !error && <p role="status">Reading folder…</p>}
      {tree?.entries.length === 0 && <p>This folder is empty.</p>}
      {tree?.limited && <p>Showing the first 500 entries.</p>}
    </div> : <div className="sp-explorer-list">
      {tree?.commands.map(command => <pre key={command.id} tabIndex={0}>{formatOutput(command.output)}</pre>)}
      {!tree?.commands.length && <p>No completed commands in this run yet.</p>}
    </div>}
    <footer>
      {tree && <details><summary>{runId ? "Folder for this run" : "Folder for new runs"}
        {tree.weight && ` · ${tree.weight.files} files · ${size(tree.weight.bytes)}${tree.weight.limited ? " so far" : ""}`}</summary>
        <p>{tree.root}</p>
        {tree.weight && tree.weight.largest.length > 0 && tree.weight.bytes > 50 * 1024 * 1024 &&
          <p>Largest files · {tree.weight.largest.map(item => `${item.path} (${size(item.bytes)})`).join(", ")}</p>}
      </details>}
      <button type="button" onClick={reveal}>Open this folder</button>
      <button type="button" onClick={onChangeFolder}>Change folder for new runs</button>
    </footer>
  </div>;
}

function formatOutput(raw: string) {
  try { const value = JSON.parse(raw); return [value.command ? `$ ${value.command}` : "", value.stdout, value.stderr, value.output,
    value.exitCode !== undefined ? `Exit code: ${value.exitCode}` : ""].filter(Boolean).join("\n") || JSON.stringify(value, null, 2); }
  catch { return raw; }
}
