import type { BackupRemovalStatus } from "./dbBackup";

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
/**
 * How often a page tells the server again what it holds while the Undo clock is stopped (pause): the server keeps a
 * hold for the Undo time and a little more (lib/storage/heldDeletions.ts), and a quit after that would keep the chat.
 */
export const UNDO_HOLD_RENEW_MS = 5_000;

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
  /**
   * Stop the clock while `reason` holds - the pointer or the keyboard on the Undo toast, so its choice can be read and
   * made (review 2026-10-21) - and start it again with the time that was left once no reason does. Both return whether
   * the clock is stopped. A new deletion starts with it running: a toast taken away under the pointer or the focus
   * never hears that they left.
   */
  pause(reason: string): boolean;
  resume(reason: string): boolean;
};

/** What a deletion was asked to take with it: what the chat taught, and its copies in the daily backups (lib/storage/dbBackup.ts). */
export type ChatDeleteChoice = { forget?: boolean; backups?: boolean };

/** The query of a chat's DELETE, and of its hold, for that choice: one spelling for both apps and the server. */
export function chatDeleteQuery(choice?: ChatDeleteChoice | null): string {
  const query = [choice?.forget ? "forget=1" : "", choice?.backups ? "backups=1" : ""].filter(Boolean).join("&");
  return query ? `?${query}` : "";
}

/**
 * What a deletion that was to take the backups' copies with it says when some backup could not be rewritten (a file
 * that is not a database, a disk that is full; lib/storage/dbBackup.ts requestBackupRemoval), or null when nothing is left to say.
 */
export function backupRemovalNotice(title: string, backups?: { failed?: number } | null): string | null {
  const failed = Number(backups?.failed) || 0;
  if (!failed) return null;
  return `“${title}” was deleted, but ${failed === 1 ? "one backup" : `${failed} backups`} could not be rewritten and may still hold it. Settings › Backup & restore shows which and why.`;
}

/**
 * Follows a chat's removal from the backups, which the server does in the background once the chat is deleted
 * (lib/storage/dbBackup.ts requestBackupRemoval), until its request `job` is done. `read` is GET /api/backups's `removal`, and
 * `progress` hears how many backups are checked meanwhile. Returns what the pass that covered it found, or null when
 * the server can no longer say: it was restarted, or stopped answering.
 */
export async function followBackupRemoval(job: number, read: () => Promise<BackupRemovalStatus | null>, progress: (running: { checked: number; total: number }) => void,
  wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))): Promise<{ removed: number; failed: number } | null> {
  // Five answers in a row that show nothing at work and the request not done: the server is not getting to it.
  for (let misses = 0; misses < 5;) {
    await wait(1000);
    const status = await read().catch(() => null);
    if (status && status.requested < job) return null;
    if (status && status.done >= job) {
      const pass = status.passes.find(pass => pass.upTo >= job);
      return pass ? { removed: pass.removed.length, failed: pass.failed.length } : null;
    }
    if (status?.running) { misses = 0; progress(status.running); } else misses++;
  }
  return null;
}

/**
 * Tells the server what is held back (POST /api/conversations/<id>/hold) and what was undone (DELETE), so the app deletes
 * a chat still held when it quits (lib/storage/heldDeletions.ts): a closing desktop window's keepalive DELETE is refused for want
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
  // `left` is the time still to wait from `since`; `timer` is null while a reason in `holds` stops the clock.
  let pending: { item: T; timer: ReturnType<typeof setTimeout> | null; left: number; since: number; holds: Set<string> } | null = null;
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
    if (pending.timer) clearTimeout(pending.timer);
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
    pending = { item, timer: setTimeout(flush, delay), left: delay, since: Date.now(), holds: new Set() };
    onChange(item);
  };
  const amend = (change: (item: T) => T): T | null => {
    if (!pending) return null;
    pending = { ...pending, item: change(pending.item) };
    onChange(pending.item);
    return pending.item;
  };
  const pause = (reason: string) => {
    if (!pending) return false;
    pending.holds.add(reason);
    if (pending.timer) {
      clearTimeout(pending.timer);
      pending.timer = null;
      pending.left -= Date.now() - pending.since;
    }
    return true;
  };
  const resume = (reason: string) => {
    if (!pending) return false;
    if (pending.holds.delete(reason) && !pending.holds.size && !pending.timer) {
      pending.since = Date.now();
      pending.timer = setTimeout(flush, Math.max(0, pending.left));
    }
    return !pending.timer;
  };
  return { schedule, undo: release, flush, take: release, amend, pause, resume };
}
