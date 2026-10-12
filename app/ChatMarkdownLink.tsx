"use client";

import { createContext, useContext, type ComponentPropsWithoutRef } from "react";
import { markdownFileTarget, markdownLink } from "@/lib/markdownLinks";
import { CodeReviewContext } from "./CodeReview";
import styles from "./chatMarkdownLink.module.css";

export const ChatArtifactContext = createContext<{ id: string; workspace: string } | undefined>(undefined);

/** The context is read at render time, so cached Markdown never captures another turn's workspace. */
export default function ChatMarkdownLink({ href, children, title }: ComponentPropsWithoutRef<"a"> & { node?: unknown }) {
  const run = useContext(ChatArtifactContext), review = useContext(CodeReviewContext);
  const link = markdownLink(href), target = markdownFileTarget(href, run);
  if (link?.kind === "external") return <a href={link.href} target="_blank" rel="noopener noreferrer" title={title}>{children}</a>;
  if (target && review) return <button type="button" className={styles.file} title={title || `Preview ${target.path}`} onClick={() => review(target)}>{children}</button>;
  return <span title={link?.kind === "file" ? "Open this file from Workspace when the run is available." : title}>{children}</span>;
}
