import type { MessageRow } from "../storage/db";
import { splitHandle } from "../prompt/observations";
import { browserCallLabel } from "../integrations/browserTypes";
import { toolSpec } from "../tools/toolRegistry";

/**
 * Whether a tool's result is text from outside the conversation, by the tool's own entry in the registry (outsideText
 * "always": a fetched page, a web or X search, an MCP server's answer, another Chrome tab, the team board, and any tool
 * the registry does not know). Such a result supports no lesson, no retirement and no procedure. It is not shown to the
 * lesson check at all, so nothing a page or a server said reaches a bot's memory through it, in the model's words or
 * as a quote. An error of such a tool is its text too.
 *
 * The browser is not counted here: its result is kept as an observation in the app's own words, as it was
 * (scopedLearningContent). Google tools need no word here: a chat with Google sources is not learned from at all.
 * What this does not cover: a result of another tool that repeats outside text, such as the output of a command the
 * model ran after reading a page.
 */
export const outsideEvidence = (tool: string): boolean => tool !== "browser" && toolSpec(tool).outsideText === "always";

const plain = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
/**
 * JSON escapes read as the characters they stand for, in one pass from the left, so that an escaped backslash is not
 * read as the start of the next escape. A tool's result is JSON, and a model quotes what it reads in it.
 */
const readEscapes = (text: string) => text.replace(/\\(u[0-9a-fA-F]{4}|[\s\S])/g, (whole, code: string) =>
  code.length === 5 ? String.fromCharCode(parseInt(code.slice(1), 16)) : "nrt".includes(code) ? " " : '"\\/'.includes(code) ? code : whole);
/**
 * The shortest quote that says anything, and the shortest part of a quote with an elision. Both are counted on the text
 * that is compared (held), not on the quote as the model wrote it.
 */
export const QUOTE_CHARS = 8, QUOTE_PART = 12;
const quoteParts = (quote: string) => quote.split(/\s*(?:\.{3,}|…)\s*/).map(part => part.trim()).filter(Boolean);
/**
 * Whether an excerpt holds the parts of a quote, one after the other. The excerpt is compared as it is written and as
 * it reads; a part as the model gave it and, should it have copied the escapes, as it reads: each without case and
 * spacing. A part counts only in a reading in which it has `least` characters, so a text that is empty or too short
 * once it is read that way is in no excerpt.
 *
 * Until 2026-12-18 the length was counted on the quote as the model wrote it. Four escapes of a line break are eight
 * characters as written and none as they read, and an empty text is found in every excerpt: such a quote supported a
 * lesson and retired a note, whatever the run's result said (an independent review of e52151b, finding 4).
 */
function held(excerpt: string, parts: readonly string[], least: number): boolean {
  const written = plain(excerpt), read = plain(readEscapes(excerpt));
  const inOrder = (text: string, words: readonly string[]) => {
    let from = 0;
    return words.length > 0 && words.every(part => {
      const at = part.length >= least ? text.indexOf(part, from) : -1;
      from = at + part.length;
      return at >= 0;
    });
  };
  const given = parts.map(plain);
  return inOrder(written, given) || inOrder(read, given) || inOrder(read, parts.map(part => plain(readEscapes(part))));
}
/**
 * Whether an excerpt holds a quote. The model may not paraphrase evidence: the quote's words have to be the
 * excerpt's, in order. What may differ is how they are written down: letter case, spacing, and a JSON escape against
 * the character it stands for (a line break, a quotation mark or a path's backslash inside a command's output). A
 * quote says something from QUOTE_CHARS characters, as they are compared (held).
 *
 * elision: a quote may also leave something out, "..." or "…" between parts of QUOTE_PART characters or more that are
 * each in the excerpt, one after the other. Only where the quote is the support of a lesson in the model's own words
 * or of a procedure, never where it becomes a note's text or retires a note: what an elision leaves out can be the
 * word that turns the sentence round ("did not"). For those, quoteRun.
 *
 * The escapes and the elision are of 2026-12-18. In a trial with a real model the largest loss of proposed lessons was
 * a quote that was right and written differently. Of 26 lessons proposed on two servers 10 were left out as
 * unsupported: 5 had an elision, 2 a real line break or quotation mark where the tool's JSON has an escape, and 3
 * quoted another result of the run than the one they named (which learning.ts now reads by the quote).
 */
export function quoteSupported(excerpt: string, quote: unknown, options: { elision?: boolean } = {}): quote is string {
  if (typeof quote !== "string") return false;
  if (held(excerpt, [quote], QUOTE_CHARS)) return true;
  const parts = options.elision ? quoteParts(quote) : [];
  return parts.length > 1 && held(excerpt, parts, QUOTE_PART);
}
/**
 * The one run of the evidence that stands for a quote where the quote's text is kept: the quote itself, or, of a quote
 * with an elision, its longest part that the excerpt holds. Null when there is none.
 */
export function quoteRun(excerpt: string, quote: string): string | null {
  if (quoteSupported(excerpt, quote)) return quote.trim();
  return quoteParts(quote).filter(part => held(excerpt, [part], QUOTE_PART)).sort((a, b) => b.length - a.length)[0] ?? null;
}

/** App-derived provenance, not a classification supplied by the extraction model. */
export type LearningEvidenceScope = {
  kind: "browser" | "checks" | "workspace_file";
  action?: string;
  path?: string;
};

type Requests = ReadonlyMap<string, { name: string; arguments: string } | null>;
/** Parse each request once per finished bot run, regardless of how many excerpts it supplied. */
export function learningRequestIndex(rows: MessageRow[]): Requests {
  const calls = new Map<string, { name: string; arguments: string } | null>();
  for (const message of rows) {
    if (message.role !== "assistant" || !message.tool_calls) continue;
    try {
      for (const call of JSON.parse(message.tool_calls)) if (typeof call?.id === "string")
        calls.set(call.id, calls.has(call.id) || typeof call.function?.name !== "string" || typeof call.function.arguments !== "string"
          ? null : { name: call.function.name, arguments: call.function.arguments });
    } catch { /* Missing request metadata does not enlarge the evidence scope. */ }
  }
  return calls;
}

/** Bind a browser result to its recorded request. Duplicate/missing IDs establish no action. */
export function learningEvidenceScope(row: Pick<MessageRow, "name" | "content" | "tool_call_id">, requests?: Requests): LearningEvidenceScope | undefined {
  if (row.name === "browser") {
    const call = requests?.get(row.tool_call_id);
    let action: string | undefined;
    if (call?.name === "browser") {
      try {
        action = browserCallLabel(JSON.parse(call.arguments));
      } catch { /* Keep an unclassified browser observation. */ }
    }
    return { kind: "browser", ...(action ? { action } : {}) };
  }
  if (row.name === "verify_task") return { kind: "checks" };
  if (["read_file", "search_files", "list_files"].includes(row.name)) {
    let path: string | undefined;
    try {
      const value = JSON.parse(splitHandle(row.content).content);
      if (typeof value.path === "string" && value.path.length <= 120 && !/[\r\n\0]/.test(value.path)) path = value.path;
    } catch { /* Source tool still establishes file provenance. */ }
    return { kind: "workspace_file", ...(path ? { path } : {}) };
  }
}

/**
 * A matching quote establishes that text was observed, not that the model's
 * paraphrase follows from it. For weak evidence sources keep the observation
 * and its scope instead of storing arbitrary claims as reusable methods.
 * Multi-step guidance belongs in a source-linked procedure with fresh checks.
 */
export function scopedLearningContent(source: { tool: string; scope?: LearningEvidenceScope }, quote: string, proposed: { topic: string; note: string }): { topic: string; content: string } {
  const scope = source.scope ?? learningEvidenceScope({ name: source.tool, content: "", tool_call_id: "" });
  if (scope?.kind === "browser") {
    const action = scope.action ?? "result";
    return {
      topic: `browser ${action} observation`,
      content: `Observed browser ${action}: ${JSON.stringify(quote.trim())}. This records one action in this bot's isolated browser session; it does not establish unrecorded interactions, reload persistence or other viewport sizes.`,
    };
  }
  if (scope?.kind === "checks") return {
    topic: "recorded acceptance checks",
    content: `Recorded acceptance-check excerpt: ${JSON.stringify(quote.trim())}. Only the recorded checks apply. File text, visibility and page-load checks do not establish interactive behavior, reload persistence or mobile layout.`,
  };
  if (scope?.kind === "workspace_file") return {
    topic: scope.path ? `file evidence: ${scope.path}`.slice(0, 60) : "workspace file evidence",
    content: `Observed workspace file${scope.path ? ` ${scope.path}` : " content"}: ${JSON.stringify(quote.trim())}. This source is a workspace file, not a saved Shared project knowledge note or proof of runtime behavior.`,
  };
  return { topic: proposed.topic, content: proposed.note.trim() };
}
