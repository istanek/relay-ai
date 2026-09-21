"use client";

import { Children, isValidElement, useContext, useRef } from "react";
import { CodeReviewContext, CopyCodeButton } from "./CodeReview";

export default function CodeBlock({ children, node: _node, ...rest }: React.ComponentPropsWithoutRef<"pre"> & { node?: unknown }) {
  const ref = useRef<HTMLPreElement>(null);
  const review = useContext(CodeReviewContext);
  // Read the rendered plain text on click, including blocks still streaming in.
  const open = () => {
    if (ref.current) review?.({ kind: "snippet", content: ref.current.textContent || "", language });
  };
  const code = Children.toArray(children).find(child => isValidElement<{ className?: string }>(child));
  const language = isValidElement<{ className?: string }>(code) ? /(?:^|\s)language-([^\s]+)/.exec(code.props.className || "")?.[1] || "" : "";
  // Highlighted React children contain token spans, so flatten their text for Copy.
  const text = (nodes: React.ReactNode): string => Children.toArray(nodes).map(child =>
    isValidElement<{ children?: React.ReactNode }>(child) ? text(child.props.children) : typeof child === "string" || typeof child === "number" ? String(child) : "").join("");
  return <div className="sp-code">
    <div className="sp-code-toolbar"><span>{language || "Code"}</span><div>
      {review && <button type="button" onClick={open} aria-label="Open code review">Review code <span aria-hidden="true">↗</span></button>}
      <CopyCodeButton content={text(children)} />
    </div></div>
    <pre ref={ref} {...rest} onClick={() => { if (!window.getSelection()?.toString()) open(); }} title="Click to review code">{children}</pre>
  </div>;
}
