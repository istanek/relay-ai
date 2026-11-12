import Markdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import type { ReactElement } from "react";
import { textToolCalls } from "../agent/answerRevision";

/**
 * Chat replies as React trees, built as rarely as possible.
 *
 * react-markdown creates a unified processor, parses and runs highlight.js on
 * every call, and rehype-highlight registers its 37 grammars again each time.
 * On a 40-turn chat that was 350-420 ms of main-thread work per page render,
 * and the page rendered on every poll, keystroke and streamed token
 * (scripts/ui-scroll-perf.mjs). Here highlight.js is set up once, the plugin
 * lists are constants, and finished replies are cached by their text, so
 * reopening a chat or remounting a turn does not parse it again.
 *
 * react-markdown's `Markdown` is a plain function without hooks, so calling it
 * directly and reusing its output tree is allowed; the output depends only on
 * the text, the fixed plugins and the components.
 */
const highlight = rehypeHighlight();
export const REMARK_PLUGINS = [remarkGfm];
export const REHYPE_PLUGINS = [() => highlight];

export function renderMarkdown(content: string, components: Components): ReactElement {
  return Markdown({ children: foldTextToolCalls(content), remarkPlugins: REMARK_PLUGINS, rehypePlugins: REHYPE_PLUGINS, components });
}

/** The fence language a reply's text tool call is shown under; CodeBlock folds it and says that it did not run. */
export const TEXT_TOOL_CALL_LANGUAGE = "text-tool-call";

/**
 * A tool call written as text is not prose: it is fenced so the chat folds it away (CodeBlock) instead of showing raw
 * markup in the answer. The stored message keeps every byte; only the view changes.
 */
export function foldTextToolCalls(content: string): string {
  if (!content.includes("<tool_call>")) return content;
  return content.replace(textToolCalls(), call => {
    const fence = "`".repeat(Math.max(3, ...[...call.matchAll(/`+/g)].map(run => run[0].length + 1)));
    return `\n\n${fence}${TEXT_TOOL_CALL_LANGUAGE}\n${call.trim()}\n${fence}\n\n`;
  });
}

/**
 * Least-recently-used trees of finished replies for one set of components.
 * Bounded by source length: a tree holds its hast nodes, roughly 20-40 bytes of
 * memory per character of markdown.
 */
export function markdownCache(components: Components, limitChars: number) {
  const trees = new Map<string, ReactElement>();
  let chars = 0;
  return {
    get(content: string): ReactElement {
      const hit = trees.get(content);
      if (hit) { trees.delete(content); trees.set(content, hit); return hit; }
      const tree = renderMarkdown(content, components);
      if (content.length > limitChars) return tree;
      trees.set(content, tree); chars += content.length;
      for (const key of trees.keys()) { if (chars <= limitChars) break; trees.delete(key); chars -= key.length; }
      return tree;
    },
    get size() { return trees.size; },
    get chars() { return chars; },
  };
}
