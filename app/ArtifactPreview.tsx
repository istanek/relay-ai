"use client";
import { ExportObsidianButton } from "./ObsidianSettings";
import { useEffect, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ReviewFile } from "./CodeReview";

export const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);
export const isImage = (path: string) => /\.(png|jpe?g|webp|gif)$/i.test(path);
export const isHtml = (path: string) => /\.html?$/i.test(path);
export const isPdf = (path: string) => /\.pdf$/i.test(path);
export function artifactUrl(target: ReviewFile) {
  return `/api/artifacts?${new URLSearchParams({ file: target.path, root: target.root, ...(target.runId ? { runId: target.runId } : {}) })}`;
}
export function artifactDownloadUrl(target: ReviewFile) {
  return `${artifactUrl(target)}&download=1${target.sha256 ? `&sha256=${encodeURIComponent(target.sha256)}` : ""}`;
}
/** Hands a supported file to the desktop's default application. */
export function OpenFileButton({ target, label = "Open ↗", children, className }: { target: ReviewFile; label?: string; children?: ReactNode; className?: string }) {
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  if (!isHtml(target.path) && !isImage(target.path) && !isPdf(target.path)) return null;
  return <span className="sp-open-artifact"><button type="button" className={className} disabled={busy} aria-label={`Open ${target.path} in default app`} onClick={async () => {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/artifacts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ file: target.path, root: target.root, runId: target.runId, ...(target.sha256 ? { sha256: target.sha256 } : {}) }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
    } catch (error) { setError((error as Error).message); } finally { setBusy(false); }
  }}>{busy ? "Opening…" : children ?? label}</button>{error && <small role="alert">{error}</small>}</span>;
}
export function PdfPreview({ target }: { target: ReviewFile }) {
  const [file, setFile] = useState<{ name: string; bytes: number; sha256: string } | null>(null), [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setFile(null); setError("");
    void fetch(`${artifactUrl(target)}&info=1`, { signal: controller.signal, cache: "no-store" }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not read this PDF.");
      if (!controller.signal.aborted) setFile(data);
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [target]);
  const current = file ? { ...target, sha256: file.sha256 } : target;
  return <div role="region" aria-label="PDF document">
    <div className="sp-review-toolbar"><span>PDF document</span>{file && <div>
      <a href={artifactDownloadUrl(current)} download={file.name}>Download PDF</a>
      <OpenFileButton target={current} label="Open in PDF reader ↗" />
    </div>}</div>
    <p className="sp-review-location">{target.root}</p>
    {file && target.sha256 && target.sha256 !== file.sha256 && <p className="sp-review-notice">This PDF has changed since this run. Download opens the current document.</p>}
    {error ? <p className="sp-review-empty" role="alert">{error}</p> : file ? <div className="sp-review-empty"><strong>{file.name}</strong><p>{(file.bytes / 1024 / 1024).toFixed(2)} MiB · PDF document</p><p>Download the document to save it, or open it in your PDF reader to view and print it.</p></div> : <p className="sp-review-empty" role="status">Loading PDF…</p>}
  </div>;
}
export function MarkdownPreview({ content, target }: { content: string; target: ReviewFile }) {
  return <div className="sp-markdown-preview" role="region" aria-label="Markdown preview"><ReactMarkdown remarkPlugins={[remarkGfm]} components={{
    a: ({ children, href }) => /^https?:\/\//i.test(href || "") ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : <span>{children}</span>,
    img: ({ src, alt }) => {
      if (typeof src !== "string" || /^(?:[a-z]+:|\/|\\)/i.test(src)) return <span>[Image: {alt || "external image"}]</span>;
      const folder = target.path.replaceAll("\\", "/").split("/").slice(0, -1).join("/");
      return <img src={artifactUrl({ ...target, path: `${folder ? folder + "/" : ""}${src}` })} alt={alt || ""} />;
    },
  }}>{content}</ReactMarkdown></div>;
}
export function ImagePreview({ target }: { target: ReviewFile }) {
  const [revision, setRevision] = useState(0), [src, setSrc] = useState(""), [error, setError] = useState(""), [changed, setChanged] = useState(false);
  useEffect(() => {
    const controller = new AbortController(); let objectUrl = "";
    setSrc(""); setError("");
    void fetch(artifactUrl(target), { signal: controller.signal, cache: "no-store" }).then(async response => {
      if (!response.ok) throw new Error((await response.json()).error);
      const blob = await response.blob(); if (controller.signal.aborted) return;
      setChanged(Boolean(target.sha256 && target.sha256 !== response.headers.get("x-artifact-sha256")));
      objectUrl = URL.createObjectURL(blob); setSrc(objectUrl);
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [target, revision]);
  return <><div className="sp-review-toolbar"><span>Image preview</span><div><ExportObsidianButton kind="file" file={target.path} root={target.root} runId={target.runId} /><button onClick={() => setRevision(value => value + 1)}>Refresh</button></div></div>
    <p className="sp-review-location">{target.root}</p>{changed && <p className="sp-review-notice">This image has changed since this run.</p>}
    <div className="sp-image-preview">{error ? <p role="alert">{error}</p> : src ? <img src={src} alt={target.path} /> : <p role="status">Loading image…</p>}</div></>;
}
