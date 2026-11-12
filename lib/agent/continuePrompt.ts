/**
 * What Continue sends (app/page.tsx), and the reviewer's brief that takes its place after a hold (lib/review/reviewPresentation.ts).
 *
 * Both are the app's words, not the user's, and English whatever the chat is in. Read as the user's newest message, they
 * made the language detector answer Czech chats in English after every Continue (audit, 2026-10-21), so
 * lib/prompt/responseLanguage.ts passes over them and the transcript shows a "Continued" marker in their place.
 */
export const CONTINUE_PROMPT = "Continue the previous task. First inspect the last action's effects, then finish the remaining work and verify the result.";
export const REVIEW_CONTINUE_LEAD = "Continue the previous task. The independent reviewer did not pass this result, so address its points first.";
export const isContinuePrompt = (text: string): boolean => text === CONTINUE_PROMPT || text.startsWith(REVIEW_CONTINUE_LEAD);
