/**
 * The items of a list that stands inside a sentence, each without a closing full stop of its own. A check's detail, a
 * criterion or a claim often is a sentence, and joined as it was the sentence around it ended in two full stops:
 * "Failed checks: … Do not repeat the action..", "… for: The launch date is 13 October 2026.." (UI checks, 2026-11-12).
 */
export const listed = (items: readonly string[], separator = "; "): string => items.map(item => item.replace(/[.\s]+$/, "")).join(separator);
