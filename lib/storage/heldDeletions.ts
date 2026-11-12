import { UNDO_DELETE_MS } from "./undoableDelete";

/**
 * Chat deletions a page is holding back for Undo (lib/storage/undoableDelete.ts), as the server knows them.
 *
 * The page sends the DELETE when the Undo time is up. A window closed within it relied on a keepalive DELETE from the
 * closing page, and in the desktop app that request comes from a window being torn down: electron/http-session.js no
 * longer knows it, adds no session header, and the server refuses it - the chat was back at the next start although it
 * had left the list and the docs said it was deleted (review 2026-10-21). The page now tells the server what it holds
 * back, and the app's shutdown (lib/agent/runs.ts) deletes what is still held once the runs have stopped.
 *
 * In memory only, and only for its Undo time and a little more: a hold still here long after that belongs to a page that
 * went away without deleting it (a crashed window, whose reload lists the chat again), and the chat is kept.
 */
type Hold = { until: number; remove: () => Promise<unknown> };
export const HOLD_GRACE_MS = 5_000;
const shared = globalThis as typeof globalThis & { sparkChatHeldDeletions?: Map<string, Hold> };
const held = () => shared.sparkChatHeldDeletions ??= new Map();

/** `remove` deletes the chat as its DELETE would, with the same checks; it runs only if the app quits first. */
export function holdDeletion(id: string, remove: () => Promise<unknown>, now = Date.now()) {
  held().set(id, { until: now + UNDO_DELETE_MS + HOLD_GRACE_MS, remove });
}

/** Undo, or the DELETE itself arriving. */
export function releaseDeletion(id: string) {
  held().delete(id);
}

/** Delete what is still held at `now` (when the app began to quit); returns the ids it tried. */
export async function deleteHeldChats(now = Date.now()): Promise<string[]> {
  const due = [...held()].filter(([, hold]) => now <= hold.until);
  held().clear();
  for (const [, hold] of due) {
    try { await hold.remove(); } catch { /* The chat stays and is listed at the next start, as before. */ }
  }
  return due.map(([id]) => id);
}
