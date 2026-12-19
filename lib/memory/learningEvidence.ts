import { getObservation, listAttachments, listMessages, type MessageRow } from "../storage/db";
import { splitHandle } from "../prompt/observations";
import { browserCallLabel } from "../integrations/browserTypes";
import { REGISTERED_NAMES, toolSpec } from "../tools/toolRegistry";
import { historyListing, historyText, recalled, recalls, type Listing } from "../tools/recalledResults";

/**
 * The registry's word on a tool's result: outsideText "always". A name the registry does not know has it too, like
 * every most restrictive answer.
 */
const outsideTool = (tool: string): boolean => toolSpec(tool).outsideText === "always";
/**
 * Whether a tool's result is text from outside the conversation, by the tool's own entry in the registry (outsideTool:
 * a fetched page, a web or X search, an MCP server's answer, another Chrome tab, the team board, and any tool the
 * registry does not know). Such a result supports no lesson, no retirement and no procedure. It is not shown to the
 * lesson check at all, so nothing a page or a server said reaches a bot's memory through it, in the model's words or
 * as a quote. An error of such a tool is its text too.
 *
 * The browser is not counted here: its result is kept as an observation in the app's own words, as it was
 * (scopedLearningContent). Google tools need no word here: a chat with Google sources is not learned from at all.
 * A result that returns such a result again, a recall, is counted by outsideResults. What neither covers: a result of
 * another tool that repeats outside text, such as the output of a command the model ran after reading a page.
 */
export const outsideEvidence = (tool: string): boolean => tool !== "browser" && outsideTool(tool);

/**
 * A chat as it is read here. messages: its messages by their ids, the ids in small letters, in the chat's order.
 * listing: the chat as history_recall lists it for a query (lib/tools/recalledResults.ts).
 */
type Chat = { messages: ReadonlyMap<string, MessageRow>; listing: Listing };
type Chats = (conversationId: string) => Chat;
/**
 * A chat as one check reads it: its messages, read from the database once, and how history_recall lists it for a
 * query. The listing that was made last is kept, so the pages of one search that a run read one after the other
 * share it.
 *
 * - Why one is kept: a listing is the whole chat written out, and a run that paged through its chat ends with a
 *   result for every page. Made anew for each of them, the listings of a long run in a large chat held the server
 *   for seconds when the run ended.
 * - Why only one: a listing can be as large as the chat, and a run can search its chat in hundreds of ways. Kept for
 *   each query, the listings of 120 searches of a chat of twelve million characters held more than a gigabyte.
 * - The price: after a result of another search, the chat is listed again for the next page, so two searches read in
 *   turn are listed for every page. The listing that is replaced is garbage of the chat's size until the next full
 *   collection: over 200 such changes in that chat the process grew by about 300 MB while the check ran, where it
 *   grew by about 20 MB with no listing kept. All of it is released when the check returns.
 * - For one check only: the messages are read here, the files attached to the chat's requests with each listing
 *   (historyListing), pictures included. A chat read here is not to be held while the chat or its files change.
 */
function readChat(conversationId: string): Chat {
  const rows = listMessages(conversationId);
  let last: { query: string } & ReturnType<Listing> | undefined;
  const listing: Listing = query => {
    if (last?.query !== query) {
      const messages = historyListing(rows, listAttachments, query);
      last = { query, messages, text: historyText(messages) };
    }
    return last;
  };
  return { messages: new Map(rows.map(row => [row.id.toLowerCase(), row])), listing };
}
/**
 * How many recalls of a recall are followed: enough for a result that is read again and again, and a bound on the
 * work for one result, since a page of history can show many recalls. A choice, not a finding.
 */
const RECALL_DEPTH = 4;
/**
 * Whether a recall returned text from outside: a result of a tool whose results are (outsideTool), as far as the app's
 * own records name it. What a recall's result says it returned is read by the tools' own module
 * (lib/tools/recalledResults.ts). conversationId: the chat the recall was made in.
 *
 * - **A message** is read by what it is in its chat, whatever the recall calls it. The chat can be another one: a
 *   search of past chats names the chat of each excerpt. A recalled browser result is text from outside here, since
 *   no observation in the app's words binds it.
 * - **A page of the chat's history** shows the messages that stand at its place when the chat is listed again as
 *   history_recall listed it (readChat, and historyPage in lib/tools/recalledResults.ts). Each of them is read
 *   as a message, so a page of a command's output is the conversation's own wherever it is cut, and a page that
 *   holds any part of a fetched page is not.
 * - **A recall of a recall** is followed, through the message or the archive that holds the earlier one, RECALL_DEPTH
 *   deep.
 * - **What the records do not establish** counts as from outside: a recall past that depth; a recall whose earlier
 *   record is gone (its archive, or the chat of its message); and a page of history that the chat, listed again,
 *   does not hold at its place, because a message was changed or removed since the page was made. The price is that
 *   the fifth recall in a row of a command's output is left out too, and so is a history page of the chat's own
 *   messages once one of them was changed.
 * - **A name without a message**, of an excerpt whose chat is gone, is a tool's and has the registry's word.
 * - **The name of an archive** is a tool's, or that of a record the app made itself and archived under a name of its
 *   own: the model's own call arguments, the marker of an image, the request a coding teammate was given. A name the
 *   registry does not know is a tool's when a tool result of the archive's chat has it; then its result is text from
 *   outside, as outsideEvidence says of the result itself. Otherwise the archive is the app's record and no tool's result.
 */
function recalledOutside(row: Pick<MessageRow, "name" | "content">, conversationId: string, chats: Chats, depth = 0): boolean {
  if (!recalls(row.name)) return false;
  if (depth >= RECALL_DEPTH) return true;
  let result: unknown;
  try { result = JSON.parse(splitHandle(row.content).content); } catch { return false; }
  if (!result || typeof result !== "object") return false;
  const listing: Listing = query => chats(conversationId).listing(query);
  return recalled(row.name, result as Record<string, unknown>, listing).some(item => {
    if (item.tool === null) return true;
    const chat = item.chat || conversationId, message = item.message ? chats(chat).messages.get(item.message.toLowerCase()) : undefined;
    if (message) return message.role === "tool" && (recalls(message.name) ? recalledOutside(message, chat, chats, depth + 1) : outsideTool(message.name));
    if (recalls(item.tool)) {
      const archive = item.archive ? getObservation(item.archive) : null;
      return archive ? recalledOutside({ name: archive.tool, content: archive.content }, archive.conversation_id, chats, depth + 1) : true;
    }
    if (!item.tool || !outsideTool(item.tool)) return false;
    return !item.archive || REGISTERED_NAMES.includes(item.tool)
      || [...chats(chat).messages.values()].some(other => other.role === "tool" && other.name === item.tool);
  });
}
/**
 * For the results of one chat: whether a result is text from outside the conversation. It is when its own tool
 * returns such text (outsideEvidence), and when it is a recall that returned a result of such a tool: the same text,
 * read a second time (recalledOutside). The owner decided on 2026-12-18 that a lesson is not learned from text from
 * outside; a review of that code showed a fetched page reaching memory through obs_recall, whose result is not the
 * page's by the registry. So a recall is read by what it returned, and left out and counted like the result it repeats.
 *
 * As far as the app's own records say what a recall returned; where they do not, it counts as from outside and is
 * counted with those results (recalledOutside). What stays uncovered:
 *
 * - an archived result of a tool the registry does not know, once the chat no longer holds the message it was the
 *   result of: nothing then tells it from a record the app made itself;
 * - a record the app made itself that repeats outside text (the model's own call arguments), and an answer or a
 *   request in recalled history that does, like any result that repeats it.
 *
 * A chat is read once, when a recall first has to be looked up in it, and listed once for the pages of one search that
 * follow each other (readChat): ask for the results of a run that has ended.
 */
export function outsideResults(conversationId: string): (row: Pick<MessageRow, "name" | "content">) => boolean {
  const read = new Map<string, Chat>();
  const chats: Chats = id => read.get(id) ?? read.set(id, readChat(id)).get(id)!;
  return row => outsideEvidence(row.name) || recalledOutside(row, conversationId, chats);
}

const plain = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
/**
 * Two readings of a text. plain, above, is a text as it is compared: without case and spacing, and every other
 * character as it is. said is what a text says, for the count of its length and for nothing else: plain, and without
 * its characters that are no text, control and format characters such as a backspace or a zero-width space. Nothing
 * is compared in that reading. A quote's characters have to be the excerpt's (held), also those that say nothing.
 */
const said = (text: string) => plain(text.replace(/[\p{Cc}\p{Cf}]+/gu, " "));
/** The characters that JSON writes with a backslash and one more character, by that character. */
const ESCAPED: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", '"': '"', "\\": "\\", "/": "/" };
/**
 * JSON escapes read as the characters they stand for, in one pass from the left, so that an escaped backslash is not
 * read as the start of the next escape. A tool's result is JSON, and a model quotes what it reads in it. What such a
 * character then is, is not decided here: a line break, a tab and a page break are spacing where a text is compared
 * (plain), and a backspace is a character like any other there.
 */
const readEscapes = (text: string) => text.replace(/\\(u[0-9a-fA-F]{4}|[\s\S])/g, (whole, code: string) =>
  code.length === 5 ? String.fromCharCode(parseInt(code.slice(1), 16)) : ESCAPED[code] ?? whole);
/**
 * A text with its escapes read until none is left to read. A result that holds another result is written with
 * escapes of escapes: what obs_recall, history_recall and session_search return is an earlier result's JSON inside
 * their own, and so is the output of a command that printed JSON. One reading takes one level off; a reading that
 * changes the text makes it shorter, so this ends.
 */
function readThrough(text: string): string {
  for (let read = readEscapes(text); read !== text; read = readEscapes(text)) text = read;
  return text;
}
/**
 * The shortest quote that says anything, and the shortest part of a quote with an elision. Both are counted on the
 * quote as it reads (held), not as the model wrote it.
 */
export const QUOTE_CHARS = 8, QUOTE_PART = 12;
const quoteParts = (quote: string) => quote.split(/\s*(?:\.{3,}|…)\s*/).map(part => part.trim()).filter(Boolean);
/**
 * Whether an excerpt holds the parts of a quote, one after the other.
 *
 * A part says something when it has `least` characters as it reads: with its escapes read until none is left
 * (readThrough) and without case, spacing and characters that are no text (said). That is counted once, before
 * anything is compared, so a part that is empty or too short as it reads is in no excerpt, however it is written and
 * however deep the result is written that holds it. What reads shorter than it is: a path whose backslash stands
 * before b, f, n, r or t, which is counted as an escape, at every level. Such a quote is refused sooner, never taken
 * sooner.
 *
 * Then the excerpt is compared as it is written and as it reads, with a part as the model gave it and, should it have
 * copied the escapes, as it reads. These read one level of escapes, as before: a quote of a result inside a result is
 * found when it is copied as either of the two writes it. They are compared without case and spacing and by nothing
 * else (plain): the reading for the count is not the reading that is compared. Were control and format characters
 * spacing in the comparison too, a quote could hold characters the excerpt does not have: Unicode tag characters,
 * which no reader sees and a model reads as letters, a soft hyphen, a bell. Where the quote becomes a note's text
 * (quoteRun), the note would hold them. Such a quote is in no excerpt.
 *
 * Why the count is made on the quote as it reads, once, with its escapes read to the end:
 *
 * - Until 2026-12-18 it was made on the quote as the model wrote it, while the comparison read its escapes. Four
 *   escapes of a line break are eight characters as written and none as they read, and an empty text is found in every
 *   excerpt: such a quote supported a lesson and retired a note, whatever the run's result said (an independent
 *   review of e52151b, finding 4).
 * - A count in each reading that is compared would not do. In the reading as written the four escapes are still eight
 *   characters, and they are found wherever a result is stored with the same escapes in a row: three blank lines, or
 *   one blank line of PowerShell output (\r\n\r\n). The cause is a quote without content, not a reading of it.
 * - Nor would one reading of the escapes. In a result that holds another result the same blank line is written
 *   \\r\\n\\r\\n: twelve characters, which read once are the eight of \r\n\r\n and are found as they are written.
 */
function held(excerpt: string, parts: readonly string[], least: number): boolean {
  if (!parts.length || parts.some(part => said(readThrough(part)).length < least)) return false;
  const given = parts.map(plain), read = parts.map(part => plain(readEscapes(part)));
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
 * the character it stands for (a line break, a quotation mark or a path's backslash inside a command's output).
 * Nothing else may: a character that says nothing, such as a zero-width space, is in the quote only where it is in
 * the excerpt. A quote says something from QUOTE_CHARS characters, as it reads (held).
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
