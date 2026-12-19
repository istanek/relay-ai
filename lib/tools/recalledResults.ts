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
/** How the line of a file attached to a message begins, under the message's own text. */
const ATTACHED = "\n[attachment ";
/** The line history_recall shows of each file attached to a message: its name and, of a document, its text. */
const historyAttachment = (file: { name: string; kind: string; text: string }): string =>
  `${ATTACHED}${file.name}] ${file.kind === "document" ? file.text : "[image]"}`;
/** A message as history_recall lists it: its head, its text, and a line for each file attached to it. */
export const historyEntry = (row: { id: string; role: string; name?: string; content: string },
  files: readonly { name: string; kind: string; text: string }[]): string => `${historyLine(row)}${row.content}${files.map(historyAttachment).join("")}`;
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
  const heads = [...text.matchAll(HISTORY_HEAD)].map(found => ({ at: found.index, message: found[1], role: found[2], tool: found[3] }));
  const shown: Recalled[] = heads.filter(head => head.role === "tool" && head.tool).map(head => ({ tool: head.tool, message: head.message }));
  const named = heads[0]?.at === 0 && isMessage(heads[0].message);
  return !text || named ? shown : [{ tool: null }, ...shown];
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
