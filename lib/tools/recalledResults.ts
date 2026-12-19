/**
 * What the tools that return earlier results say about what they returned: obs_recall, history_recall and
 * session_search (lib/tools/tools.ts), for a rule that has to know whose text a recall brought back
 * (lib/memory/learningEvidence.ts).
 *
 * - How history_recall lists a chat is written here (historyListing): the tool lists with it, and the rule lists the
 *   chat again with it to see which messages a page shows (historyPage).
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
 * where it is another chat than the recall's, and the archive that holds it. tool null: text of which the records do
 * not say whose it is.
 */
type Recalled = { tool: string | null; message?: string; chat?: string; archive?: string };

/** A message of a chat and a file attached to one, as far as history_recall reads them. */
type HistoryMessage = { id: string; role: string; name: string; content: string; tool_calls: string };
type HistoryFile = { message_id: string; name: string; kind: string; text: string };
/** A message as a listing of history_recall holds it: its id, and the text it is written as (historyEntry). */
type ListedMessage = { id: string; text: string };

/**
 * What a query of history_recall asks of a run's own record. contractOnly: the run's contract ("contract:" and the
 * run's id), which lists no message. run: the id the query names, after "contract:" or after "run:", which asks for
 * the run's index; empty or undefined when it names none. "run:" without an id is a search for those four characters.
 */
export function runRecordQuery(query: string): { contractOnly: boolean; run: string | undefined } {
  const contractOnly = query.startsWith("contract:");
  return { contractOnly, run: contractOnly ? query.slice(9) : query.startsWith("run:") ? query.slice(4) : undefined };
}

/** The head of each message history_recall shows: its id, its role and, of a tool result, the tool. */
export const historyLine = (row: { id: string; role: string; name?: string }): string => `[${row.id}] ${row.role}${row.name ? ` (${row.name})` : ""}: `;
/** The line history_recall shows of each file attached to a message, under the message's own text: its name and, of a document, its text. */
const historyAttachment = (file: HistoryFile): string => `\n[attachment ${file.name}] ${file.kind === "document" ? file.text : "[image]"}`;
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
  // Of a stored message, the five fields a listing reads. A copy of the whole row for every message was most of a
  // listing's work in a long chat, and the lesson check lists a chat again for each search a run made of it.
  const rows = messages.map(({ id, role, name, content, tool_calls }): HistoryMessage =>
    ({ id, role, name, content: botToolText(name, content), tool_calls }));
  const files = attached(rows.filter(row => row.role === "user").map(row => row.id));
  const of = (row: HistoryMessage) => files.filter(file => file.message_id === row.id);
  const exact = query ? rows.find(row => row.id.toLowerCase() === query) : undefined;
  const listed = exact ? [exact] : rows.filter(row => !recallOnly(row)
    && (!query || row.content.toLowerCase().includes(query) || of(row).some(file => `${file.name}\n${file.text}`.toLowerCase().includes(query))));
  return listed.map(row => ({ id: row.id, text: historyEntry(row, of(row)) }));
}
/** The length of a page of history_recall, and what stands between two messages of a listing: a blank line. */
export const HISTORY_PAGE = 4000;
const BETWEEN = "\n\n";
/** A listing as the one text history_recall cuts into pages: its messages with a blank line between them. */
export const historyText = (listed: readonly ListedMessage[]): string => listed.map(item => item.text).join(BETWEEN);

const word = (value: unknown) => typeof value === "string" ? value : "";
/**
 * The chat a recall was made in, for the reader of its result: for a query, the messages history_recall lists
 * (historyListing) and the one text it cuts into pages (historyText). The reader asks for both with every page, and
 * the pages of one search have the same: what is kept between two pages is the caller's to decide (readChat in
 * lib/memory/learningEvidence.ts).
 */
export type Listing = (query: string) => { messages: readonly ListedMessage[]; text: string };
/**
 * The messages a page of history_recall shows, by the chat's record. The result holds its query and the number of its
 * page, so the chat is listed again as the tool listed it. Where that listing holds the page's text at the page's
 * place, the messages that stand there are the messages the page shows, in whole or in part. Nothing is read from
 * the page's own text, so it makes no difference where the page is cut: inside a message, inside the blank line
 * between two, or before a line inside a message's text that only looks like the head of a message (a recall of an
 * earlier history page holds that page's heads).
 *
 * A message that was added since does not move a page: a listing grows only at its end. Where the listing does not
 * hold the page at its place, the record no longer says whose text the page is, and the page names nothing: a message
 * before the page's end was changed or removed since the page was made, or was an answer still being written then.
 *
 * A search that found nothing shows no message. Nor does the app's own record of a run, which the tool gives for the
 * same queries as are read here (runRecordQuery): its index holds ids and names, its contract the task's own terms.
 */
function historyPage(result: Record<string, unknown>, listing: Listing): Recalled[] {
  const query = word(result.query), text = word(result.text), from = (Number(result.page) - 1) * HISTORY_PAGE, to = from + text.length;
  const { contractOnly, run } = runRecordQuery(query);
  if (!text || contractOnly || run) return [];
  const listed = listing(query);
  if (!(from >= 0) || listed.text.slice(from, to) !== text) return [{ tool: null }];
  const shown: Recalled[] = [];
  let at = 0;
  for (const message of listed.messages) {
    if (at < to && at + message.text.length > from) shown.push({ tool: "", message: message.id });
    at += message.text.length + BETWEEN.length;
  }
  return shown;
}

/**
 * What the result of each tool that returns earlier results says about them. listing: the chat the recall was made
 * in, as history_recall lists it.
 *
 * - obs_recall names the tool of the archived result it returns a page of, and the archive (lib/prompt/observations.ts).
 *   A recalled image is no text and names nothing here.
 * - history_recall shows messages of the chat, which the chat's record names (historyPage).
 * - session_search returns excerpts of messages of the bot's chats, each with its role, its tool and its chat.
 */
const READERS: Record<string, (result: Record<string, unknown>, listing: Listing) => Recalled[]> = {
  obs_recall: result => [{ tool: word(result.tool), archive: word(result.handle) }],
  history_recall: historyPage,
  session_search: result => (Array.isArray(result.matches) ? result.matches as Record<string, unknown>[] : [])
    .filter(match => match?.role === "tool").map(match => ({ tool: word(match.name), message: word(match.id), chat: word(match.conversation_id) })),
};
/** Whether a tool returns earlier results. */
export const recalls = (tool: string): boolean => Object.hasOwn(READERS, tool);
/** The earlier results a recall returned, as its result names them; none for a tool that returns none. */
export const recalled = (tool: string, result: Record<string, unknown>, listing: Listing): Recalled[] =>
  recalls(tool) ? READERS[tool](result, listing) : [];
