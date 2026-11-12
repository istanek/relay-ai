import type { ReviewFile } from "../types";

export type MarkdownLink = { kind: "external"; href: string } | { kind: "file"; path: string };

/** Generated Markdown is data, not an application route or an arbitrary local-file capability. */
export function markdownLink(href: string | undefined): MarkdownLink | null {
  if (!href || href.length > 4096 || /[\u0000-\u001f\u007f]/.test(href)) return null;
  if (/^https?:\/\//i.test(href)) {
    try {
      const url = new URL(href);
      return !url.username && !url.password ? { kind: "external", href: url.href } : null;
    } catch { return null; }
  }
  // A fragment/query can select part of an HTML document, but is not part of its filename.
  // Decode before checking containment, including encoded drive letters, separators and '..'.
  let path: string;
  try { path = decodeURIComponent(href.split(/[?#]/, 1)[0]).replaceAll("\\", "/"); }
  catch { return null; }
  if (!path || path.startsWith("/") || /[:\u0000-\u001f\u007f]/.test(path)) return null;
  const segments = path.split("/").filter(segment => segment !== "." && segment !== "");
  if (!segments.length || segments.some(segment => segment === "..")) return null;
  return { kind: "file", path: segments.join("/") };
}

/** The owning run supplies the root, never the link. Server file APIs enforce real-path confinement. */
export function markdownFileTarget(href: string | undefined, run?: { id: string; workspace: string } | null): ReviewFile | null {
  const link = markdownLink(href);
  return link?.kind === "file" && run?.id && run.workspace
    ? { kind: "file", path: link.path, root: run.workspace, runId: run.id, view: "current" } : null;
}
