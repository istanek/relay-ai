/**
 * How an empty chat suggests a start: three buttons under the message box. Each writes the opening words of a request
 * into the box and puts the cursor behind them; the rest of the sentence, and sending it, stay with the user.
 */
export const START_SUGGESTIONS: readonly { label: string; draft: string }[] = [
  { label: "Explore a topic", draft: "Help me research " },
  { label: "Build something", draft: "Help me build " },
  { label: "Work with a file", draft: "Help me work with this file: " },
];

/**
 * Whether the chat on screen suggests a start: it has no turn, it is not a chat whose messages are still being read
 * (that gap would read as "this chat is empty"), and the message box holds neither words nor an attachment. Spaces
 * alone are not words. `loading` is the page's loadingChat.
 */
export const suggestsStart = (turns: readonly unknown[], loading: boolean, draft: string, attachments: readonly unknown[]) =>
  turns.length === 0 && !loading && !draft.trim() && attachments.length === 0;
