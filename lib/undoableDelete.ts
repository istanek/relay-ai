/**
 * A chat deletion held back for a few seconds, with Undo until then.
 *
 * One click on × deleted a chat for good - its messages, its runs and the snapshots that let its file edits be undone -
 * and the × sits beside the rename pencil, where a misclick lands (audit 2026-10-21). The chat now leaves the list at
 * once and is deleted on the server only when the time is up; Undo puts it back. One deletion waits at a time: a second
 * one sends the first on its way.
 *
 * Browser-safe and React-free, so both apps (app/page.tsx, app/portable/page.tsx) and the tests share it.
 */
export const UNDO_DELETE_MS = 10_000;

export type DeferredDeletes<T> = {
  /** Hold `item` back; whatever was already waiting is deleted now. */
  schedule(item: T): void;
  /** Cancel the waiting deletion and return what it was, or null. */
  undo(): T | null;
  /** Delete what is waiting now. */
  flush(): void;
  /** Forget what is waiting without deleting it, and return it: for a page that is closing and deletes it another way. */
  take(): T | null;
};

export function deferredDeletes<T>(commit: (item: T) => void, onChange: (item: T | null) => void = () => {}, delay = UNDO_DELETE_MS): DeferredDeletes<T> {
  let pending: { item: T; timer: ReturnType<typeof setTimeout> } | null = null;
  const release = (): T | null => {
    if (!pending) return null;
    clearTimeout(pending.timer);
    const { item } = pending;
    pending = null;
    onChange(null);
    return item;
  };
  const flush = () => {
    const item = release();
    if (item !== null) commit(item);
  };
  const schedule = (item: T) => {
    flush();
    pending = { item, timer: setTimeout(flush, delay) };
    onChange(item);
  };
  return { schedule, undo: release, flush, take: release };
}
