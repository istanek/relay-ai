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
 * where it is another chat than the recall's, and the archive that holds it.
 */
export type Recalled = { tool: string; message?: string; chat?: string; archive?: string };

/** The head of each message history_recall shows: its id, its role and, of a tool result, the tool. */
export const historyLine = (row: { id: string; role: string; name?: string }): string => `[${row.id}] ${row.role}${row.name ? ` (${row.name})` : ""}: `;
/** The heads of the tool results in a text history_recall wrote (historyLine). */
const HISTORY_RESULT = /(?:^|\n\n)\[([^\]\s]+)\] tool \(([^)\s]+)\): /g;
const word = (value: unknown) => typeof value === "string" ? value : "";

/**
 * What the result of each tool that returns earlier results says about them. isMessage: whether an id is a message of
 * the chat the recall was made in.
 *
 * - obs_recall names the tool of the archived result it returns a page of, and the archive (lib/prompt/observations.ts).
 *   A recalled image is no text and names nothing here.
 * - history_recall, asked for one message by its id, returns that message. Otherwise it shows messages of the chat,
 *   each under its line (historyLine). An index of a run ("run:") holds ids and names, no result.
 * - session_search returns excerpts of messages of the bot's chats, each with its role, its tool and its chat.
 */
const READERS: Record<string, (result: Record<string, unknown>, isMessage: (id: string) => boolean) => Recalled[]> = {
  obs_recall: result => [{ tool: word(result.tool), archive: word(result.handle) }],
  history_recall: (result, isMessage) => isMessage(word(result.query)) ? [{ tool: "", message: word(result.query) }]
    : [...word(result.text).matchAll(HISTORY_RESULT)].map(shown => ({ tool: shown[2], message: shown[1] })),
  session_search: result => (Array.isArray(result.matches) ? result.matches as Record<string, unknown>[] : [])
    .filter(match => match?.role === "tool").map(match => ({ tool: word(match.name), message: word(match.id), chat: word(match.conversation_id) })),
};
/** Whether a tool returns earlier results. */
export const recalls = (tool: string): boolean => Object.hasOwn(READERS, tool);
/** The earlier results a recall returned, as its result names them; none for a tool that returns none. */
export const recalled = (tool: string, result: Record<string, unknown>, isMessage: (id: string) => boolean): Recalled[] =>
  recalls(tool) ? READERS[tool](result, isMessage) : [];
