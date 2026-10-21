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
  /** Change what is waiting, keeping its time, and return it, or null: a choice made in the Undo toast. */
  amend(change: (item: T) => T): T | null;
};

/** What a deletion was asked to take with it: what the chat taught, and its copies in the daily backups (lib/dbBackup.ts). */
export type ChatDeleteChoice = { forget?: boolean; backups?: boolean };

/** The query of a chat's DELETE, and of its hold, for that choice: one spelling for both apps and the server. */
export function chatDeleteQuery(choice?: ChatDeleteChoice | null): string {
  const query = [choice?.forget ? "forget=1" : "", choice?.backups ? "backups=1" : ""].filter(Boolean).join("&");
  return query ? `?${query}` : "";
}

/**
 * What a deletion that was to take the backups' copies with it says when some backup could not be rewritten (a file
 * that is not a database, a disk that is full; lib/dbBackup.ts removeFromBackups), or null when nothing is left to say.
 */
export function backupRemovalNotice(title: string, backups?: { failed?: number } | null): string | null {
  const failed = Number(backups?.failed) || 0;
  if (!failed) return null;
  return `“${title}” was deleted, but ${failed === 1 ? "one backup" : `${failed} backups`} could not be rewritten and may still hold it. Settings › Diagnostics shows which and why.`;
}

/**
 * Tells the server what is held back (POST /api/conversations/<id>/hold) and what was undone (DELETE), so the app deletes
 * a chat still held when it quits (lib/heldDeletions.ts): a closing desktop window's keepalive DELETE is refused for want
 * of its session (review 2026-10-21). One request after another, so an Undo never overtakes the hold it cancels.
 */
export function serverHolds(send: (url: string, init: RequestInit) => Promise<unknown> = (url, init) => fetch(url, init)) {
  let queue: Promise<unknown> = Promise.resolve();
  // Sent again when the choice changes in the Undo toast: the server keeps the latest hold.
  return (id: string, hold: ChatDeleteChoice | null) => {
    const url = `/api/conversations/${encodeURIComponent(id)}/hold${chatDeleteQuery(hold)}`;
    queue = queue.then(() => send(url, { method: hold ? "POST" : "DELETE" })).catch(() => {});
  };
}

const settles = (value: unknown): value is PromiseLike<unknown> => typeof (value as { then?: unknown } | null)?.then === "function";

export function deferredDeletes<T>(commit: (item: T) => void | PromiseLike<unknown>, onChange: (item: T | null) => void = () => {}, delay = UNDO_DELETE_MS): DeferredDeletes<T> {
  let pending: { item: T; timer: ReturnType<typeof setTimeout> } | null = null;
  // The deletion still on its way, when commit returns a promise: the next one is sent once it has settled. Fixer
  // refuses a deletion while another is being sent, and one sent meanwhile - Delete now, or the time running out - was
  // dropped without a word, the chat back in the list (review 2026-10-21).
  let sending: Promise<void> | null = null;
  const send = (item: T) => {
    const start = () => { const result = commit(item); return settles(result) ? Promise.resolve(result).then(() => {}, () => {}) : undefined; };
    const next = sending ? sending.then(start).catch(() => {}) : start();
    if (!next) return;
    sending = next;
    void next.then(() => { if (sending === next) sending = null; });
  };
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
    if (item !== null) send(item);
  };
  const schedule = (item: T) => {
    flush();
    pending = { item, timer: setTimeout(flush, delay) };
    onChange(item);
  };
  const amend = (change: (item: T) => T): T | null => {
    if (!pending) return null;
    pending = { ...pending, item: change(pending.item) };
    onChange(pending.item);
    return pending.item;
  };
  return { schedule, undo: release, flush, take: release, amend };
}
