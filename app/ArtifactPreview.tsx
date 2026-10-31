"use client";
import { ExportObsidianButton } from "./ObsidianSettings";
import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ReviewFile } from "./CodeReview";

export const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);
export const isImage = (path: string) => /\.(png|jpe?g|webp|gif)$/i.test(path);
export const isHtml = (path: string) => /\.html?$/i.test(path);
export function artifactUrl(target: ReviewFile) {
  return `/api/artifacts?${new URLSearchParams({ file: target.path, root: target.root, ...(target.runId ? { runId: target.runId } : {}) })}`;
}
/** HTML opens on the app's separate static preview origin; pictures use their native viewer. */
export function OpenFileButton({ target, label = "Open ↗" }: { target: ReviewFile; label?: string }) {
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  if (!isHtml(target.path) && !isImage(target.path)) return null;
  return <span className="sp-open-artifact"><button type="button" disabled={busy} aria-label={isHtml(target.path) ? `Open website preview for ${target.path} in browser` : `Open ${target.path} in default app`} onClick={async () => {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/artifacts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ file: target.path, root: target.root, runId: target.runId, ...(target.sha256 ? { sha256: target.sha256 } : {}) }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
    } catch (error) { setError((error as Error).message); } finally { setBusy(false); }
  }}>{busy ? "Opening…" : label}</button>{error && <small role="alert">{error}</small>}</span>;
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
