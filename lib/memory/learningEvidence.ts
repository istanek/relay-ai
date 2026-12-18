import { getObservation, listMessages, type MessageRow } from "../storage/db";
import { splitHandle } from "../prompt/observations";
import { browserCallLabel } from "../integrations/browserTypes";
import { toolNames, toolSpec } from "../tools/toolRegistry";

/**
 * Whether a tool's result is text from outside the conversation, by the tool's own entry in the registry (outsideText
 * "always": a fetched page, a web or X search, an MCP server's answer, another Chrome tab, the team board, and any tool
 * the registry does not know). Such a result supports no lesson, no retirement and no procedure. It is not shown to the
 * lesson check at all, so nothing a page or a server said reaches a bot's memory through it, in the model's words or
 * as a quote. An error of such a tool is its text too.
 *
 * The browser is not counted here: its result is kept as an observation in the app's own words, as it was
 * (scopedLearningContent). Google tools need no word here: a chat with Google sources is not learned from at all.
 * A result that returns such a result again, a recall, is counted by outsideResults. What neither covers: a result of
 * another tool that repeats outside text, such as the output of a command the model ran after reading a page.
 */
export const outsideEvidence = (tool: string): boolean => tool !== "browser" && toolSpec(tool).outsideText === "always";

/** The tools the registry names as returning text from outside. A recalled browser result is one: no observation binds it. */
const OUTSIDE_TOOLS: ReadonlySet<string> = new Set(toolNames(spec => spec.outsideText === "always"));
/** An earlier result, as the recall that returned it names it: its tool, the message it is, the archive that holds it. */
type Recalled = { tool: string; message?: string; archive?: string };
type Chat = (messageId: string) => MessageRow | undefined;
const word = (value: unknown) => typeof value === "string" ? value : "";
/** The line history_recall writes above each tool result it shows (lib/tools/tools.ts). */
const HISTORY_RESULT = /(?:^|\n\n)\[([^\]\s]+)\] tool \(([^)\s]+)\): /g;
/** How many recalls of a recall are followed. */
const RECALL_DEPTH = 4;
/**
 * What the result of each tool that returns earlier results says about them (lib/tools/tools.ts):
 *
 * - obs_recall names the tool of the archived result it returns a page of, and the archive (lib/prompt/observations.ts).
 *   A recalled image is no text and names nothing here.
 * - history_recall, asked for one message by its id, returns that message. Otherwise it shows messages of the chat,
 *   each tool result under a line with its id and tool. An index of a run ("run:") holds ids and names, no result.
 * - session_search returns excerpts of messages of the bot's chats, each with its role and tool.
 */
const RECALLED: Record<string, (result: Record<string, unknown>, chat: Chat) => Recalled[]> = {
  obs_recall: result => [{ tool: word(result.tool), archive: word(result.handle) }],
  history_recall: (result, chat) => chat(word(result.query)) ? [{ tool: "", message: word(result.query) }]
    : [...word(result.text).matchAll(HISTORY_RESULT)].map(shown => ({ tool: shown[2], message: shown[1] })),
  session_search: result => (Array.isArray(result.matches) ? result.matches as Record<string, unknown>[] : [])
    .filter(match => match?.role === "tool").map(match => ({ tool: word(match.name), message: word(match.id) })),
};
/**
 * The tools whose results a recall returned, as far as the app's own records name them; none for any other result. A
 * recall of a recall is followed, through the message or the archive that holds the earlier one.
 */
function recalledTools(tool: string, content: string, chat: Chat, depth = 0): string[] {
  if (!Object.hasOwn(RECALLED, tool) || depth >= RECALL_DEPTH) return [];
  let result: unknown;
  try { result = JSON.parse(splitHandle(content).content); } catch { return []; }
  if (!result || typeof result !== "object") return [];
  return RECALLED[tool](result as Record<string, unknown>, chat).flatMap(item => {
    const row = item.message ? chat(item.message) : undefined;
    if (row) return row.role !== "tool" ? [] : Object.hasOwn(RECALLED, row.name) ? recalledTools(row.name, row.content, chat, depth + 1) : [row.name];
    if (!Object.hasOwn(RECALLED, item.tool)) return item.tool ? [item.tool] : [];
    const archive = item.archive ? getObservation(item.archive) : null;
    return archive ? recalledTools(archive.tool, archive.content, chat, depth + 1) : [];
  });
}
/**
 * For the results of one chat: whether a result is text from outside the conversation. It is when its own tool
 * returns such text (outsideEvidence), and when it is a recall that returned a result of such a tool: the same text,
 * read a second time. The owner decided on 2026-12-18 that a lesson is not learned from text from outside; a review of
 * that code showed a fetched page reaching memory through obs_recall, whose result is not the page's by the registry.
 * So a recall is read by what it returned, and left out and counted like the result it repeats.
 *
 * Only as far as the app's own records name the tool (RECALLED). What stays uncovered:
 *
 * - a page of a history_recall search that begins inside a long message: the line that names the message is on the
 *   page before;
 * - an excerpt session_search returns of a recall made in another chat, which is not followed there;
 * - a recalled result of a tool the registry no longer knows, and an archive that is no tool's result (the model's
 *   own call arguments, the request a coding teammate was given);
 * - an answer or a request in recalled history that repeats outside text, like any result that repeats it.
 *
 * The chat's messages are read once, when a recall first has to be looked up: ask for the results of a run that has ended.
 */
export function outsideResults(conversationId: string): (row: Pick<MessageRow, "name" | "content">) => boolean {
  let rows: Map<string, MessageRow> | undefined;
  const chat: Chat = id => id ? (rows ??= new Map(listMessages(conversationId).map(row => [row.id.toLowerCase(), row]))).get(id.toLowerCase()) : undefined;
  return row => outsideEvidence(row.name) || recalledTools(row.name, row.content, chat).some(tool => OUTSIDE_TOOLS.has(tool));
}

/**
 * A text as it is compared and counted: without case, and with its spacing and its characters that are no text
 * (control and format characters, such as a backspace or a zero-width space) as one space.
 */
const plain = (text: string) => text.toLowerCase().replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
/**
 * JSON escapes read as the characters they stand for, in one pass from the left, so that an escaped backslash is not
 * read as the start of the next escape. A tool's result is JSON, and a model quotes what it reads in it. The escapes
 * of spacing and of a backspace read as a space, as plain reads the characters themselves.
 */
const readEscapes = (text: string) => text.replace(/\\(u[0-9a-fA-F]{4}|[\s\S])/g, (whole, code: string) =>
  code.length === 5 ? String.fromCharCode(parseInt(code.slice(1), 16)) : "bfnrt".includes(code) ? " " : '"\\/'.includes(code) ? code : whole);
/**
 * The shortest quote that says anything, and the shortest part of a quote with an elision. Both are counted on the
 * quote as it reads (held), not as the model wrote it.
 */
export const QUOTE_CHARS = 8, QUOTE_PART = 12;
const quoteParts = (quote: string) => quote.split(/\s*(?:\.{3,}|…)\s*/).map(part => part.trim()).filter(Boolean);
/**
 * Whether an excerpt holds the parts of a quote, one after the other.
 *
 * A part says something when it has `least` characters as it reads: with its escapes read and without case, spacing
 * and characters that are no text. That is counted once, before anything is compared, so a part that is empty or too
 * short as it reads is in no excerpt, however it is written. What reads shorter than it is: a path whose backslash
 * stands before b, f, n, r or t, which is counted as an escape. Such a quote is refused sooner, never taken sooner.
 *
 * Then the excerpt is compared as it is written and as it reads, with a part as the model gave it and, should it have
 * copied the escapes, as it reads.
 *
 * The count has been wrong twice (an independent review of e52151b, finding 4, and the review of its first fix):
 *
 * - Until 2026-12-18 it was made on the quote as the model wrote it, while the comparison read its escapes. Four
 *   escapes of a line break are eight characters as written and none as they read, and an empty text is found in every
 *   excerpt: such a quote supported a lesson and retired a note, whatever the run's result said.
 * - Then it was made in each reading that was compared. In the reading as written the four escapes were still eight
 *   characters, and they are found wherever a result is stored with the same escapes in a row: three blank lines, or
 *   one blank line of PowerShell output (\r\n\r\n). The cause is a quote without content, not a reading of it.
 */
function held(excerpt: string, parts: readonly string[], least: number): boolean {
  const given = parts.map(plain), read = parts.map(part => plain(readEscapes(part)));
  if (!parts.length || read.some(part => part.length < least)) return false;
  const inOrder = (text: string, words: readonly string[]) => {
    let from = 0;
    return words.every(part => {
      const at = text.indexOf(part, from);
      from = at + part.length;
      return at >= 0;
    });
  };
  const written = plain(excerpt), reads = plain(readEscapes(excerpt));
  return inOrder(written, given) || inOrder(reads, given) || inOrder(reads, read);
}
/**
 * Whether an excerpt holds a quote. The model may not paraphrase evidence: the quote's words have to be the
 * excerpt's, in order. What may differ is how they are written down: letter case, spacing, and a JSON escape against
 * the character it stands for (a line break, a quotation mark or a path's backslash inside a command's output). A
 * quote says something from QUOTE_CHARS characters, as it reads (held).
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
