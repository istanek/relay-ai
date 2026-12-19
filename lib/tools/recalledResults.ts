/**
 * What the tools that return earlier results say about what they returned: obs_recall, history_recall and
 * session_search (lib/tools/tools.ts), for a rule that has to know whose text a recall brought back
 * (lib/memory/learningEvidence.ts).
 *
 * - How history_recall lists a chat is written here (historyListing): the tool lists with it.
 * - The results of obs_recall and session_search are written elsewhere (recall in lib/prompt/observations.ts,
 *   searchSessions in lib/memory/agentMemory.ts) and are read here by the names of their fields.
 *
 * No database: a caller hands in the chat's messages and a way to read their files. The one import is how a tool
 * result's text is prepared for a model (botToolText).
 *
 * What remains a convention: the registry (lib/tools/toolRegistry.ts) has no property that says a tool returns earlier
 * results, so a new tool of that kind has to be given a reader here by hand. Until it is, its result is read as its own.
 */
import { botToolText } from "../team/botImage";

/**
 * An earlier result, as the recall that returned it names it: its tool, the message it is, the chat of that message
 * where it is another chat than the recall's, and the archive that holds it. tool null: text the recall returned
 * without saying whose it is.
 */
type Recalled = { tool: string | null; message?: string; chat?: string; archive?: string };

/** A message of a chat and a file attached to one, as far as history_recall reads them. */
type HistoryMessage = { id: string; role: string; name: string; content: string; tool_calls: string };
type HistoryFile = { message_id: string; name: string; kind: string; text: string };
/** A message as a listing of history_recall holds it: its id, and the text it is written as (historyEntry). */
export type ListedMessage = { id: string; text: string };

/** The head of each message history_recall shows: its id, its role and, of a tool result, the tool. */
export const historyLine = (row: { id: string; role: string; name?: string }): string => `[${row.id}] ${row.role}${row.name ? ` (${row.name})` : ""}: `;
/** How the line of a file attached to a message begins, under the message's own text. */
const ATTACHED = "\n[attachment ";
/** The line history_recall shows of each file attached to a message: its name and, of a document, its text. */
const historyAttachment = (file: HistoryFile): string => `${ATTACHED}${file.name}] ${file.kind === "document" ? file.text : "[image]"}`;
/** A message as history_recall lists it: its head, its text, and a line for each file attached to it. */
const historyEntry = (row: HistoryMessage, files: readonly HistoryFile[]): string =>
  `${historyLine(row)}${row.content}${files.map(historyAttachment).join("")}`;
/** A message that only asks history_recall for something, or is what it answered. */
function recallOnly(row: HistoryMessage): boolean {
  if (row.role === "tool") return row.name === "history_recall";
  if (row.role !== "assistant" || row.content.trim() || !row.tool_calls) return false;
  try {
    const calls: unknown = JSON.parse(row.tool_calls);
    return Array.isArray(calls) && calls.length > 0 && calls.every(call => call?.function?.name === "history_recall");
  } catch { return false; }
}
/**
 * The messages of a chat that history_recall lists for a query, in the chat's order, each as it is written. query:
 * without case, as the tool takes it. The id of a message lists that message alone; any other text lists the messages
 * that hold it, in their own text or in the name or text of an attached file; no text lists every message.
 *
 * A search reads the original records and not earlier results of history_recall (recallOnly). Otherwise every
 * retrieved page creates more matches and moves the end of the result set while a long-running task is paging
 * through it. The id of such a result still retrieves it.
 *
 * messages: the chat's messages as they are stored. attached: the files of some messages, by the messages' ids
 * (listAttachments in lib/storage/db.ts).
 */
export function historyListing(messages: readonly HistoryMessage[], attached: (messageIds: string[]) => readonly HistoryFile[],
  query: string): ListedMessage[] {
  const rows = messages.map(row => ({ ...row, content: botToolText(row.name, row.content) }));
  const files = attached(rows.filter(row => row.role === "user").map(row => row.id));
  const of = (row: HistoryMessage) => files.filter(file => file.message_id === row.id);
  const exact = query ? rows.find(row => row.id.toLowerCase() === query) : undefined;
  const listed = exact ? [exact] : rows.filter(row => !recallOnly(row)
    && (!query || row.content.toLowerCase().includes(query) || of(row).some(file => `${file.name}\n${file.text}`.toLowerCase().includes(query))));
  return listed.map(row => ({ id: row.id, text: historyEntry(row, of(row)) }));
}
/** The length of a page of history_recall. */
export const HISTORY_PAGE = 4000;
/** A listing as the one text history_recall cuts into pages: its messages with a blank line between them. */
export const historyText = (listed: readonly ListedMessage[]): string => listed.map(item => item.text).join("\n\n");
/**
 * The heads of the messages in a text history_recall wrote (historyLine): the id, the role and, of a tool result, the
 * tool. A head stands after the blank line between two messages, or at the very beginning of the text. A page can be
 * cut inside that blank line, so at the beginning what is left of it, one line break or two, may stand before the head.
 *
 * One pattern for both questions asked of a page: which results it shows, and whether it begins with a message it
 * names. Until 2026-12-19 they were two patterns, and only the second allowed the line breaks at the beginning. A page
 * that began with one line break and the head of a fetched page counted as named, the head was not read as a result's,
 * and the page's text was learned from.
 */
const HISTORY_HEAD = /(?:^\n{0,2}|\n\n)\[([^\]\s]+)\] ([a-z]+)(?: \(([^)\s]+)\))?: /g;
type Head = { at: number; end: number; message: string; role: string; tool?: string };
const word = (value: unknown) => typeof value === "string" ? value : "";
/**
 * The record a reader of a recall has of the chat the recall was made in: the text of a message as history_recall
 * lists it under its head (the `content` of historyEntry), by the message's id. Undefined for an id that is no
 * message of that chat.
 */
type Listed = (id: string) => string | undefined;
/**
 * Whether a page begins with a message it names: its first head stands at its beginning, is the head of a message
 * of the chat, and the page goes on as the listing of that message does (historyEntry). That is with the message's
 * own text, as far as the page reaches. After that text comes nothing, what a cut left of the blank line, the line of
 * an attached file, or the blank line and the next head.
 *
 * The text is asked of the record, because what looks like a head can stand inside a message. A recall of an earlier
 * history page holds that page's heads in its own text, and a page that is cut exactly before one of them begins
 * with it. What follows is then the recall's text and not the named message's: the head of a request, and a fetched
 * page behind it. Until 2026-12-19 a head with a message's id at the beginning was enough, and such a page counted
 * as the conversation's own.
 *
 * Where the record does not say that the page goes on as the message does, the page names nothing. That is also so,
 * and is the price, for a page that ends inside the line that follows its first message's text (the next head, or
 * the line of an attached file, cut before it can be read), and for a message whose text was changed since the page
 * was made.
 */
function beginsNamed(text: string, heads: readonly Head[], listed: Listed): boolean {
  const first = heads[0], content = first && first.at === 0 ? listed(first.message) : undefined;
  if (!first || content === undefined) return false;
  const rest = text.slice(first.end), next = first.end + content.length;
  if (!rest.startsWith(content)) return content.startsWith(rest);
  const after = rest.slice(content.length);
  return "\n\n".startsWith(after) || after.startsWith(ATTACHED) || heads.some(head => head.at === next);
}
/**
 * What a page of history_recall shows. It lists messages one after the other and cuts the list into pages of a fixed
 * length, so a page after the first usually begins inside a message, whose head is on the page before: that
 * beginning is text of a message the page does not name.
 */
function historyPage(result: Record<string, unknown>, listed: Listed): Recalled[] {
  const query = word(result.query), text = word(result.text);
  if (listed(query) !== undefined) return [{ tool: "", message: query }];
  if (/^(?:run|contract):/.test(query)) return [];
  const heads: Head[] = [...text.matchAll(HISTORY_HEAD)]
    .map(found => ({ at: found.index, end: found.index + found[0].length, message: found[1], role: found[2], tool: found[3] }));
  const shown: Recalled[] = heads.flatMap(head => head.role === "tool" && head.tool ? [{ tool: head.tool, message: head.message }] : []);
  return !text || beginsNamed(text, heads, listed) ? shown : [{ tool: null }, ...shown];
}

/**
 * What the result of each tool that returns earlier results says about them. listed: the messages of the chat the
 * recall was made in, as history_recall lists them.
 *
 * - obs_recall names the tool of the archived result it returns a page of, and the archive (lib/prompt/observations.ts).
 *   A recalled image is no text and names nothing here.
 * - history_recall, asked for one message by its id, returns that message, on every page of it. Otherwise it shows
 *   messages of the chat, each under its line (historyPage). An index of a run ("run:") holds ids and names, a
 *   contract ("contract:") the task's own terms: no result on any page.
 * - session_search returns excerpts of messages of the bot's chats, each with its role, its tool and its chat.
 */
const READERS: Record<string, (result: Record<string, unknown>, listed: Listed) => Recalled[]> = {
  obs_recall: result => [{ tool: word(result.tool), archive: word(result.handle) }],
  history_recall: historyPage,
  session_search: result => (Array.isArray(result.matches) ? result.matches as Record<string, unknown>[] : [])
    .filter(match => match?.role === "tool").map(match => ({ tool: word(match.name), message: word(match.id), chat: word(match.conversation_id) })),
};
/** Whether a tool returns earlier results. */
export const recalls = (tool: string): boolean => Object.hasOwn(READERS, tool);
/** The earlier results a recall returned, as its result names them; none for a tool that returns none. */
export const recalled = (tool: string, result: Record<string, unknown>, listed: Listed): Recalled[] =>
  recalls(tool) ? READERS[tool](result, listed) : [];
