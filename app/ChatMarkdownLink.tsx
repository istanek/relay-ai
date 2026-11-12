"use client";

import { createContext, useContext, type ComponentPropsWithoutRef } from "react";
import { markdownFileTarget, markdownLink } from "@/lib/client/markdownLinks";
import { CodeReviewContext } from "./CodeReview";
import { artifactDownloadUrl, isHtml, isPdf, OpenFileButton } from "./ArtifactPreview";
import styles from "./chatMarkdownLink.module.css";

export const ChatArtifactContext = createContext<{ id: string; workspace: string } | undefined>(undefined);

/** The context is read at render time, so cached Markdown never captures another turn's workspace. */
export default function ChatMarkdownLink({ href, children }: ComponentPropsWithoutRef<"a"> & { node?: unknown }) {
  const run = useContext(ChatArtifactContext), review = useContext(CodeReviewContext);
  const link = markdownLink(href), target = markdownFileTarget(href, run);
  if (link?.kind === "external") return <a href={link.href} target="_blank" rel="noopener noreferrer">{children}</a>;
  if (target && isPdf(target.path)) return <a href={artifactDownloadUrl(target)} download={target.path.split(/[\\/]/).at(-1)}>{children}</a>;
  if (target && isHtml(target.path)) return <OpenFileButton target={target} className={styles.file}>{children}</OpenFileButton>;
  if (target && review) return <button type="button" className={styles.file} onClick={() => review(target)}>{children}</button>;
  return <span>{children}</span>;
}
