"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReviewFile } from "./CodeReview";
import { isPdf, PdfPreview } from "./ArtifactPreview";

type Weight = { bytes: number; files: number; entries: Record<string, number>; largest: { path: string; bytes: number }[]; limited: boolean };
type Tree = { root: string; entries: { path: string; kind: "file" | "folder"; bytes: number }[]; weight: Weight | null; limited: boolean; commands: { id: string; output: string }[] };

/** Sizes a person reads at a glance. A generated image is tens of megabytes; a note is a few hundred bytes. */
const size = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
  : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(bytes >= 10 * 1024 ** 2 ? 0 : 1)} MB`
  : bytes >= 1024 ? `${Math.round(bytes / 1024)} kB` : `${bytes} B`;
type FileView = { root: string; path: string; content: string; startLine: number; totalLines: number; truncated: boolean };
export default function WorkspaceBrowser({ runId, onClose, onChangeFolder, onReviewFile }: { runId?: string; onClose: () => void; onChangeFolder: () => void; onReviewFile?: (target: ReviewFile) => void }) {
  const [tree, setTree] = useState<Tree | null>(null), [path, setPath] = useState(".");
  const [file, setFile] = useState<FileView | null>(null), [selected, setSelected] = useState("");
  const [line, setLine] = useState(1), [tab, setTab] = useState("files"), [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { const previous = document.activeElement as HTMLElement | null; panel.current?.focus(); return () => previous?.focus(); }, []);
  useEffect(() => {
    const controller = new AbortController(); let pending = false;
    const refresh = async () => {
      if (pending) return; pending = true;
      try {
        const query = new URLSearchParams({ tree: "1", path, ...(runId ? { runId } : {}) });
        const response = await fetch(`/api/workspace?${query}`, { signal: controller.signal });
        const data = await response.json(); if (!response.ok) throw new Error(data.error);
        if (!controller.signal.aborted) { setTree(data); setError(""); }
      } catch (error) { if (!controller.signal.aborted) setError((error as Error).message); }
      finally { pending = false; }
    };
    void refresh(); const timer = setInterval(() => void refresh(), 2500);
    return () => { controller.abort(); clearInterval(timer); };
  }, [path, runId, revision]);
  useEffect(() => {
    setFile(null); if (!selected || isPdf(selected)) { setError(""); return; }
    const controller = new AbortController();
    const query = new URLSearchParams({ file: selected, line: String(line), ...(runId ? { runId } : {}) });
    fetch(`/api/workspace?${query}`, { signal: controller.signal }).then(async response => {
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      if (!controller.signal.aborted) { setFile(data); setError(""); }
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [selected, line, runId, revision]);
  const pdfTarget = useMemo<ReviewFile | null>(() => selected && isPdf(selected) && tree?.root ? { kind: "file", path: selected, root: tree.root, runId } : null, [selected, tree?.root, runId]);
  const parent = () => { const parts = path.replaceAll("\\", "/").split("/"); parts.pop(); setPath(parts.join("/") || "."); };
  // Removing files is the user's own business, in their own file manager; this just gets them there.
  const reveal = async () => {
    try {
      const response = await fetch("/api/workspace", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reveal: path, ...(runId ? { runId } : {}) }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      setError("");
    } catch (error) { setError((error as Error).message); }
  };
  return <div className="sp-modal" role="dialog" aria-modal="true" aria-label="Workspace" onKeyDown={event => {
    if (event.key === "Escape") onClose();
    if (event.key === "Tab") {
      const items = [...(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), select, a[href], pre[tabindex]') ?? [])];
      if (event.shiftKey && (document.activeElement === items[0] || document.activeElement === panel.current)) { event.preventDefault(); items.at(-1)?.focus(); }
      else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0]?.focus(); }
    }
  }}><div className="sp-modal-card sp-workspace-card" tabIndex={-1} ref={panel}>
    <header><h2>Workspace</h2><button type="button" onClick={onClose} aria-label="Close workspace">&times;</button></header>
    <p className="sp-workspace-root">{tree?.root || "Loading folder…"}</p>
    <nav className="sp-settings-tabs" aria-label="Workspace sections">
      <button type="button" aria-current={tab === "files" ? "page" : undefined} onClick={() => setTab("files")}>Files</button>
      <button type="button" aria-current={tab === "commands" ? "page" : undefined} onClick={() => setTab("commands")}>Command output</button>
      <button type="button" onClick={() => setRevision(value => value + 1)}>Refresh</button>
    </nav>
    {error && <p role="alert" className="sp-modal-warn">{error}</p>}
    {tab === "files" ? <div className="sp-file-browser">
      <div className="sp-file-tree"><p>{path}</p>
        {/* What this folder costs, not only what is in it. Nothing here deletes anything: the files are
            the user's own, so the panel answers "where did it go" and opens the folder for them. */}
        {tree?.weight && <p className="sp-folder-weight">{tree.weight.files} file{tree.weight.files === 1 ? "" : "s"} · {size(tree.weight.bytes)}{tree.weight.limited && " so far"}
          {tree.weight.largest.length > 0 && tree.weight.bytes > 50 * 1024 * 1024 && <small>Heaviest: {tree.weight.largest.map(item => `${item.path.replaceAll("\\", "/").split("/").at(-1)} (${size(item.bytes)})`).join(", ")}</small>}</p>}
        {path !== "." && <button type="button" onClick={parent}>↑ Parent folder</button>}
        {tree?.entries.map(entry => <button key={entry.path} type="button" aria-current={selected === entry.path ? "true" : undefined} onClick={() => {
          if (entry.kind === "folder") { setPath(entry.path); setSelected(""); } else { setSelected(entry.path); setLine(1); }
        }}><span>{entry.kind === "folder" ? "▸ " : ""}{entry.path.replaceAll("\\", "/").split("/").at(-1)}</span>
          {/* A folder carries its whole subtree, so a heavy one is visible without opening it. */}
          <small>{size(tree.weight?.entries[entry.path] ?? entry.bytes)}</small></button>)}
        {tree?.entries.length === 0 && <p>This folder is empty.</p>}
        {tree?.limited && <p>Showing the first 500 entries.</p>}
      </div>
      <div className="sp-file-preview">{pdfTarget ? <><div className="sp-file-preview-heading"><strong>{pdfTarget.path}</strong>{onReviewFile && <button type="button" onClick={() => onReviewFile(pdfTarget)}>Open preview</button>}</div><PdfPreview key={`${pdfTarget.root}:${pdfTarget.path}:${revision}`} target={pdfTarget} /></> : file ? <><div className="sp-file-preview-heading"><strong>{file.path}</strong>{onReviewFile && <button type="button" onClick={() => onReviewFile({ kind: "file", path: file.path, root: file.root, runId })}>Open in review</button>}</div><pre tabIndex={0}><code>{file.content}</code></pre>{file.truncated && <div className="sp-file-pages">
        <button type="button" disabled={line === 1} onClick={() => setLine(Math.max(1, line - 1000))}>Previous lines</button>
        <span>Lines {file.startLine}–{Math.min(file.totalLines, file.startLine + 999)} of {file.totalLines}</span>
        <button type="button" disabled={line + 1000 > file.totalLines} onClick={() => setLine(line + 1000)}>Next lines</button>
      </div>}</> : <p className="sp-modal-note">{selected ? "Loading preview…" : "Select a file to read its code or content. The folder list refreshes while the agent works."}</p>}</div>
    </div> : <div className="sp-command-log">{tree?.commands.map(command => <pre key={command.id} tabIndex={0}>{formatOutput(command.output)}</pre>)}{!tree?.commands.length && <p>No completed commands in this run yet. The agent invokes the installed shell, Python or Node when the task calls for it.</p>}</div>}
    <footer><span>{runId ? "Folder pinned to this run. Files show their current contents." : "Working folder for new runs."}</span>
      <button type="button" onClick={reveal}>Open this folder</button>
      <button type="button" onClick={onChangeFolder}>Change folder for new runs</button></footer>
  </div></div>;
}

function formatOutput(raw: string) {
  try { const value = JSON.parse(raw); return [value.command ? `$ ${value.command}` : "", value.stdout, value.stderr, value.output,
    value.exitCode !== undefined ? `Exit code: ${value.exitCode}` : ""].filter(Boolean).join("\n") || JSON.stringify(value, null, 2); }
  catch { return raw; }
}
