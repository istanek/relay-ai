/**
 * What the tools that return earlier results say about what they returned: obs_recall, history_recall and
 * session_search (lib/tools/tools.ts). The shapes of their results are kept here, beside the tools that write them, for
 * a rule that has to know whose text a recall brought back (lib/memory/learningEvidence.ts). Pure text with no
 * imports: the tool writes with it and the rule reads with it.
 *
 * What remains a convention: the registry (lib/tools/toolRegistry.ts) has no property that says a tool returns earlier
 * results, so a new tool of that kind has to be given a reader here by hand. Until it is, its result is read as its own.
 */

/**
 * An earlier result, as the recall that returned it names it: its tool, the message it is, the chat of that message
 * where it is another chat than the recall's, and the archive that holds it. tool null: text the recall returned
 * without saying whose it is.
 */
export type Recalled = { tool: string | null; message?: string; chat?: string; archive?: string };

/** The head of each message history_recall shows: its id, its role and, of a tool result, the tool. */
export const historyLine = (row: { id: string; role: string; name?: string }): string => `[${row.id}] ${row.role}${row.name ? ` (${row.name})` : ""}: `;
/** The heads of the tool results in a text history_recall wrote (historyLine). */
const HISTORY_RESULT = /(?:^|\n\n)\[([^\]\s]+)\] tool \(([^)\s]+)\): /g;
/** The head of a message at the very beginning of such a text, after what is left of the blank line before it: its id. */
const HISTORY_BEGINS = /^\n{0,2}\[([^\]\s]+)\] [a-z]+(?: \([^)\s]+\))?: /;
const word = (value: unknown) => typeof value === "string" ? value : "";
/**
 * What a page of history_recall shows. It lists messages one after the other and cuts the list into pages of a fixed
 * length, so a page after the first usually begins inside a message, whose head is on the page before: that
 * beginning is text of a message the page does not name.
 */
function historyPage(result: Record<string, unknown>, isMessage: (id: string) => boolean): Recalled[] {
  const query = word(result.query), text = word(result.text);
  if (isMessage(query)) return [{ tool: "", message: query }];
  if (/^(?:run|contract):/.test(query)) return [];
  const shown: Recalled[] = [...text.matchAll(HISTORY_RESULT)].map(found => ({ tool: found[2], message: found[1] }));
  const begins = text.match(HISTORY_BEGINS);
  return !text || (begins && isMessage(begins[1])) ? shown : [{ tool: null }, ...shown];
}

/**
 * What the result of each tool that returns earlier results says about them. isMessage: whether an id is a message of
 * the chat the recall was made in.
 *
 * - obs_recall names the tool of the archived result it returns a page of, and the archive (lib/prompt/observations.ts).
 *   A recalled image is no text and names nothing here.
 * - history_recall, asked for one message by its id, returns that message, on every page of it. Otherwise it shows
 *   messages of the chat, each under its line (historyPage). An index of a run ("run:") holds ids and names, a
 *   contract ("contract:") the task's own terms: no result on any page.
 * - session_search returns excerpts of messages of the bot's chats, each with its role, its tool and its chat.
 */
const READERS: Record<string, (result: Record<string, unknown>, isMessage: (id: string) => boolean) => Recalled[]> = {
  obs_recall: result => [{ tool: word(result.tool), archive: word(result.handle) }],
  history_recall: historyPage,
  session_search: result => (Array.isArray(result.matches) ? result.matches as Record<string, unknown>[] : [])
    .filter(match => match?.role === "tool").map(match => ({ tool: word(match.name), message: word(match.id), chat: word(match.conversation_id) })),
};
/** Whether a tool returns earlier results. */
export const recalls = (tool: string): boolean => Object.hasOwn(READERS, tool);
/** The earlier results a recall returned, as its result names them; none for a tool that returns none. */
export const recalled = (tool: string, result: Record<string, unknown>, isMessage: (id: string) => boolean): Recalled[] =>
  recalls(tool) ? READERS[tool](result, isMessage) : [];
