"use client";

import { Children, isValidElement, useContext, useRef } from "react";
import { CodeReviewContext, CopyCodeButton } from "./CodeReview";
import { TEXT_TOOL_CALL_LANGUAGE } from "@/lib/client/markdownRender";

export default function CodeBlock({ children, node: _node, ...rest }: React.ComponentPropsWithoutRef<"pre"> & { node?: unknown }) {
  const ref = useRef<HTMLPreElement>(null);
  const review = useContext(CodeReviewContext);
  // Read the rendered plain text on click, including blocks still streaming in.
  const open = () => {
    if (reviewable && ref.current) review?.({ kind: "snippet", content: ref.current.textContent || "", language });
  };
  const code = Children.toArray(children).find(child => isValidElement<{ className?: string }>(child));
  const language = isValidElement<{ className?: string }>(code) ? /(?:^|\s)language-([^\s]+)/.exec(code.props.className || "")?.[1] || "" : "";
  // A tool call the model wrote as text ran nothing: folded, and labelled so it does not read as an action taken.
  if (language === TEXT_TOOL_CALL_LANGUAGE) return <details className="sp-text-tool-call">
    <summary>Tool call written as text · not run</summary><pre {...rest}>{children}</pre>
  </details>;
  // Untagged fences and explicit prose/text blocks are often emails or notes.
  // Only a declared code language offers the code review action.
  const reviewable = Boolean(language && !/^(?:text|txt|plaintext|plain|prose|none|markdown|md)$/i.test(language));
  // Highlighted React children contain token spans, so flatten their text for Copy.
  const text = (nodes: React.ReactNode): string => Children.toArray(nodes).map(child =>
    isValidElement<{ children?: React.ReactNode }>(child) ? text(child.props.children) : typeof child === "string" || typeof child === "number" ? String(child) : "").join("");
  return <div className={`sp-code${reviewable ? " sp-code-reviewable" : ""}`}>
    <div className="sp-code-toolbar"><span>{language || "Text"}</span><div>
      {reviewable && review && <button type="button" onClick={open} aria-label="Open code review">Review code <span aria-hidden="true">↗</span></button>}
      <CopyCodeButton content={text(children)} label={reviewable ? "Copy code" : "Copy text"} />
    </div></div>
    <pre ref={ref} {...rest} onClick={reviewable ? () => { if (!window.getSelection()?.toString()) open(); } : undefined}>{children}</pre>
  </div>;
}
