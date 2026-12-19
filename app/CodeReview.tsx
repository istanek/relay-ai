"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import hljs from "highlight.js/lib/common";
import { isMarkdown, isImage, isPdf, OpenFileButton, MarkdownPreview, ImagePreview, PdfPreview } from "./ArtifactPreview";
import CodeEditor from "./CodeEditor";
import { ExportObsidianButton } from "./ObsidianSettings";
import BrowserView from "./BrowserView";
import FileChangeReview from "./FileChangeReview";
import type { BrowserViewTarget, ReviewFile, ReviewTarget } from "@/lib/types";

// The target types live in lib/types.ts so lib modules never import from app/.
export type { ReviewFile, ReviewTarget } from "@/lib/types";
export const CodeReviewContext = createContext<((target: ReviewTarget) => void) | null>(null);

const extensions: Record<string, string> = {
  ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  py: "python", rs: "rust", go: "go", sh: "bash", ps1: "powershell", yml: "yaml", md: "markdown",
  h: "c", hpp: "cpp", cs: "csharp", rb: "ruby", html: "xml", svg: "xml", vue: "xml", svelte: "xml",
};
function fileLanguage(path: string) {
  const name = path.split(/[\\/]/).at(-1)?.toLowerCase() || "";
  if (name === "dockerfile") return "dockerfile";
  const extension = name.split(".").at(-1) || "";
  return extensions[extension] || extension;
}

export function CopyCodeButton({ content, label = "Copy code", iconOnly = false }: { content: string; label?: string; iconOnly?: boolean }) {
  const [status, setStatus] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => { setStatus(""); return () => clearTimeout(timer.current); }, [content]);
  return <button type="button" aria-label={label} className={iconOnly ? "sp-copy-icon" : undefined}
    data-copy-state={status === "Copied" ? "copied" : status === "Copy failed" ? "error" : "idle"} onClick={async () => {
    try { await navigator.clipboard.writeText(content); setStatus("Copied"); }
    catch { setStatus("Copy failed"); }
    clearTimeout(timer.current); timer.current = setTimeout(() => setStatus(""), 1800);
  }}>{iconOnly && <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    {status === "Copied" ? <path d="m5 12 4 4L19 6" /> : status === "Copy failed" ? <><circle cx="12" cy="12" r="9" /><path d="M12 7v6m0 3h.01" /></> : <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" /></>}
  </svg>}<span className={iconOnly ? "sp-visually-hidden" : undefined} aria-live="polite">{status || (iconOnly ? "" : "Copy")}</span></button>;
}

function CodeContent({ content, language, startLine = 1, follow = false }: { content: string; language: string; startLine?: number; follow?: boolean }) {
  const container = useRef<HTMLDivElement>(null), pinned = useRef(true);
  useEffect(() => { if (follow && pinned.current && container.current) container.current.scrollTop = container.current.scrollHeight; }, [content, follow]);
  const highlighted = useMemo(() => {
    if (!hljs.getLanguage(language) || content.length > 150_000) return null;
    try { return hljs.highlight(content, { language, ignoreIllegals: true }).value; }
    catch { return null; }
  }, [content, language]);
  const numbers = Array.from({ length: content.split("\n").length }, (_, i) => i + startLine).join("\n");
  return <div ref={container} className="sp-review-code" tabIndex={0} role="region" aria-label="Code content" onScroll={event => { const node = event.currentTarget; pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 60; }}>
    <pre className="sp-review-gutter" aria-hidden="true">{numbers}</pre>
    <pre className="sp-review-source"><code className="hljs">{highlighted === null ? content :
      // Only highlight.js output goes into HTML; the highlighter escapes source text.
      <span dangerouslySetInnerHTML={{ __html: highlighted }} />}</code></pre>
  </div>;
}

type FilePage = { root: string; path: string; content: string; startLine: number; totalLines: number; sha256: string };
function FileReview({ target, onEditLockChange }: { target: ReviewFile; onEditLockChange: (locked: boolean) => void }) {
  const openReview = useContext(CodeReviewContext);
  const [view, setView] = useState<"changes" | "current">(target.view || (target.changeId ? "changes" : "current"));
  const [locked, setLocked] = useState(false);
  const lock = useCallback((value: boolean) => { setLocked(value); onEditLockChange(value); }, [onEditLockChange]);
  const changes = Boolean(target.runId) && view === "changes";
  const switcher = target.runId && <>
    <button type="button" aria-pressed={!changes} disabled={locked} onClick={() => setView("current")}>Current file</button>
    <button type="button" aria-pressed={changes} disabled={locked} onClick={() => setView("changes")}>Changes</button>
  </>;
  return changes ? <>
    <div className="sp-review-tabs" role="group" aria-label="File review view">{switcher}</div>
    <FileChangeReview target={target} onSelect={next => openReview?.(next)} onEditLockChange={lock} />
  </> : <CurrentFileReview target={target} onEditLockChange={lock} switcher={switcher} />;
}

function CurrentFileReview({ target, onEditLockChange, switcher }: {
  target: ReviewFile; onEditLockChange: (locked: boolean) => void; switcher: React.ReactNode;
}) {
  const view = useRef<HTMLDivElement>(null), edit = useRef<HTMLButtonElement>(null);
  const position = useRef<{ top: number; left: number } | null>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const [editing, setEditing] = useState(false);
  useEffect(() => () => onEditLockChange(false), [onEditLockChange]);
  const [preview, setPreview] = useState(isMarkdown(target.path));
  const [file, setFile] = useState<FilePage | null>(null);
  const [error, setError] = useState("");
  const [missing, setMissing] = useState(false);
  const [request, setRequest] = useState({ line: 1, revision: 0 });
  const firstHash = useRef<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setFile(null); setError(""); setMissing(false);
    const query = new URLSearchParams({ file: target.path, ...(preview ? { preview: "1" } : {}), line: String(request.line), ...(target.runId ? { runId: target.runId } : {}) });
    void fetch(`/api/workspace?${query}`, { signal: controller.signal, cache: "no-store" }).then(async response => {
      const data = await response.json();
      if (response.status === 404 && data.code === "file_missing" && data.root === target.root) {
        if (!controller.signal.aborted) setMissing(true);
        return;
      }
      if (!response.ok) throw new Error(data.error || "Could not read this file.");
      if (data.root !== target.root) throw new Error("The working folder has changed. Reopen the file from Workspace.");
      if (!controller.signal.aborted) {
        // A file may shrink while open; return to the beginning instead of
        // showing only its last line with no way to page back.
        if (request.line > 1 && request.line > data.totalLines) { setRequest(value => ({ ...value, line: 1 })); return; }
        firstHash.current ??= data.sha256; setFile(data);
      }
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [target, request, preview]);
  const load = (line: number) => { setFile(null); setRequest(value => ({ line, revision: value.revision + 1 })); };
  const changed = file && file.sha256 !== (target.sha256 || firstHash.current);
  const begin = () => {
    const scroller = view.current?.querySelector(".sp-review-code, .sp-markdown-preview");
    if (scroller) position.current = { top: scroller.scrollTop, left: scroller.scrollLeft };
    onEditLockChange(true);
    setEditing(true);
  };
  useEffect(() => {
    if (editing || !position.current || !file && !error && !missing) return;
    view.current?.querySelector(".sp-review-code, .sp-markdown-preview")?.scrollTo(position.current);
    position.current = null;
    if (file) edit.current?.focus({ preventScroll: true });
    else view.current?.querySelector<HTMLButtonElement>(".sp-review-empty button")?.focus();
  }, [editing, file, error, missing]);
  if (editing) return <CodeEditor target={target} onDone={saved => {
    setEditing(false);
    onEditLockChange(false);
    if (saved) load(request.line);
  }} />;
  return <div ref={view} className="sp-reader">
    <div className="sp-review-tabs" role="group" aria-label="File review view">
      {switcher}
      {isMarkdown(target.path) && <button type="button" onClick={() => { setPreview(value => !value); load(1); }}>
        {preview ? "Source" : "Preview"}</button>}
      <button ref={edit} type="button" className="sp-editor-action" disabled={!file} onClick={begin}>Edit file</button>
      <details className="sp-reader-actions" ref={menu} onBlur={event => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }} onKeyDown={event => {
        if (event.key === "Escape" && menu.current?.open) {
          event.stopPropagation();
          menu.current.open = false;
          menu.current.querySelector("summary")?.focus();
        }
      }}>
        <summary aria-label="More file actions">•••</summary>
        <div>
          <OpenFileButton target={target} />
          <ExportObsidianButton kind="file" file={target.path} root={target.root} runId={target.runId} disabled={!file} />
          <button type="button" onClick={() => load(request.line)} aria-label="Refresh code file">Refresh</button>
          {file && <CopyCodeButton key={`${file.sha256}:${file.startLine}`} content={file.content}
            label={file.totalLines > 1000 ? "Copy visible lines" : "Copy file code"} />}
        </div>
      </details>
    </div>
    {changed && <p className="sp-review-notice" role="status">{target.sha256 ? "This file has changed since this run. Showing its current contents." : "This file has changed since you opened it. Showing its current contents."}</p>}
    {missing ? <div className="sp-review-empty" role="status">This file is no longer in the workspace. It may have been moved or removed.
      {target.runId && <p>Open Changes to inspect any recorded edits. This does not restore the file.</p>}
      <button type="button" onClick={() => load(request.line)}>Try again</button></div>
      : error ? <div className="sp-review-empty" role="alert">{error}<button type="button" onClick={() => load(request.line)}>Try again</button></div> : file ? <>
      {preview ? <MarkdownPreview content={file.content} target={target} /> : <CodeContent key={`${file.sha256}:${file.startLine}`} content={file.content} language={fileLanguage(target.path)} startLine={file.startLine} />}
      <footer className="sp-review-footer">
        {!preview && file.totalLines > 1000 && <button type="button" disabled={file.startLine <= 1} onClick={() => load(Math.max(1, file.startLine - 1000))}>Previous lines</button>}
        <span>{preview ? "Preview · " : ""}Lines {file.startLine}–{preview ? file.totalLines : Math.min(file.totalLines, file.startLine + 999)} of {file.totalLines}</span>
        {!preview && file.totalLines > 1000 && <button type="button" disabled={file.startLine + 1000 > file.totalLines} onClick={() => load(file.startLine + 1000)}>Next lines</button>}
      </footer>
    </> : <p className="sp-review-empty" role="status">Reading file…</p>}
  </div>;
}

type ReviewProps = { embedded?: boolean; onClose: () => void; onEditLockChange: (locked: boolean) => void; notice?: string };
/** The review panel: a run's live browser view (app/BrowserView.tsx), or a file, draft or snippet. */
export default function CodeReview({ target, ...props }: ReviewProps & { target: ReviewTarget }) {
  return target.kind === "browser" ? <BrowserView key={`${target.conversationId}:${target.runId}`} target={target} embedded={props.embedded} onClose={props.onClose} /> : <CodeReviewPanel target={target} {...props} />;
}

function CodeReviewPanel({ target, onClose, onEditLockChange, notice, embedded }: ReviewProps & { target: Exclude<ReviewTarget, BrowserViewTarget> }) {
  const close = useRef<HTMLButtonElement>(null);
  // A draft keeps the caret where the user put it; everything else takes focus when a different thing is shown.
  const focusKey = target.kind === "file" ? target.path : target.kind === "draft" ? null : target.language ?? "";
  useEffect(() => { if (focusKey !== null) close.current?.focus(); }, [focusKey]);
  const title = target.kind !== "snippet" ? target.path : target.language ? `${target.language} snippet` : "Code snippet";
  const segments = title.split(/[\\/]/);
  const filename = segments.pop();
  return <aside className="sp-code-review" aria-label="Code review" onKeyDown={event => {
    if (event.key === "Escape") { event.stopPropagation(); onClose(); }
  }}>
    <header className="sp-review-header">
      <div>
        {target.kind === "file" && <details className="sp-location">
          <summary>{[target.root.split(/[\\/]/).filter(Boolean).at(-1) || target.root, ...segments].join(" / ")}</summary>
          <code>{target.root} / {target.path}</code>
        </details>}
        <h2>{filename}</h2>
      </div>
      {!embedded && <button ref={close} type="button" onClick={onClose} aria-label="Close code review">&times;</button>}
    </header>
    {notice && <p className="sp-review-notice" role="status">{notice}</p>}
    {target.kind === "draft" ? <><div className="sp-review-toolbar"><span>{target.phase === "not-saved" ? "Generation stopped · Not saved" : target.operation === "edit" ? "Generating a replacement · Not saved yet" : "Generating code · Not saved yet"}</span></div><CodeContent content={target.content} language={fileLanguage(target.path)} follow /><footer className="sp-review-footer">{target.content.split("\n").length} lines · Editing becomes available after the file is written</footer></> : target.kind === "file" && isImage(target.path) ? <ImagePreview key={`${target.root}:${target.path}`} target={target} /> : target.kind === "file" && isPdf(target.path) ? <PdfPreview key={`${target.runId || target.root}:${target.path}`} target={target} /> : target.kind === "file" ? <FileReview key={`${target.runId || target.root}:${target.path}:${target.changeId || ""}:${target.view || ""}`} target={target} onEditLockChange={onEditLockChange} /> : <>
      <div className="sp-review-toolbar"><span>From this reply · Read only</span><CopyCodeButton content={target.content} label="Copy reviewed code" /></div>
      <CodeContent content={target.content} language={target.language} />
    </>}
  </aside>;
}
