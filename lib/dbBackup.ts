import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, utimesSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { closeDb, conversationFamily, db, dbPath, deleteConversationRows, getSetting, setSetting } from "./db";
import { log } from "./log";
import { replaceFile } from "./replaceFile";

/**
 * A daily copy of the conversations, because losing them is the one thing in this app that cannot be undone.
 *
 * The file has been corrupted once already, by the app being killed hard, repeatedly, mid-write; closing cleanly
 * (lib/db.ts) narrowed that window rather than removing it. The only automatic backup before this one saved each
 * bot's history and notes to Obsidian, which is opt-in and is not the chats.
 *
 * `VACUUM INTO` is SQLite's own answer: a consistent copy taken while the database is in use, with no locking of
 * the live file and no half-written page. Not a file copy, which would catch the WAL mid-flight.
 */
export const BACKUP_FOLDER = "backups";
/**
 * A week back for an app started daily. Enough to notice that something is wrong and still have a copy from before it
 * was. A count, not an age: copies are taken at start, at most one a day, so with fewer starts they reach back further,
 * which the delete dialog says (app/page.tsx).
 */
export const KEEP = 7;
const DAY = 86_400_000;
const SETTING = "db.backup";

const stamp = (when: Date) => `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, "0")}-${String(when.getDate()).padStart(2, "0")}`;
const backupName = (when: Date) => `spark-chat-${stamp(when)}.db`;

export function backupFolder(): string {
  return join(dirname(dbPath()), BACKUP_FOLDER);
}

/** What is there now, newest first. Anything else in the folder is left alone. */
export function listBackups(): { name: string; bytes: number; created: number }[] {
  try {
    return readdirSync(backupFolder())
      .filter(name => /^spark-chat-\d{4}-\d{2}-\d{2}\.db$/.test(name))
      .map(name => { const info = statSync(join(backupFolder(), name)); return { name, bytes: info.size, created: info.mtimeMs }; })
      .sort((a, b) => b.name.localeCompare(a.name));
  } catch { return []; }
}

/**
 * Takes today's copy unless one exists, then drops all but the newest KEEP.
 *
 * Never throws: a backup that cannot be written is a line in the log, not a reason for the app not to start or for
 * a run to fail. `force` is for the button in Settings, which should copy even if today's is already there.
 */
export function backupDatabase(options: { force?: boolean; now?: number } = {}): { status: "saved" | "skipped" | "failed"; file?: string; removed?: number; reason?: string } {
  const now = options.now ?? Date.now();
  if (dbPath() === ":memory:") return { status: "skipped", reason: "in-memory database" };
  try {
    const folder = backupFolder(), file = backupName(new Date(now));
    const existing = listBackups();
    if (!options.force && existing.some(backup => backup.name === file)) return { status: "skipped", reason: "today's copy exists" };

    mkdirSync(folder, { recursive: true });
    // Into a temporary name first: an interrupted VACUUM leaves a short file, and a short file under today's name
    // would be taken for a good copy tomorrow.
    const target = join(folder, file), partial = `${target}.partial`;
    try { unlinkSync(partial); } catch { /* Nothing to clear. */ }
    db().exec(`VACUUM INTO ${quote(partial)}`);
    try { unlinkSync(target); } catch { /* No copy from today to replace. */ }
    renameSync(partial, target);

    const stale = listBackups().slice(KEEP);
    for (const backup of stale) { try { unlinkSync(join(folder, backup.name)); } catch { /* Keep going; the copy is what matters. */ } }
    clearInterruptedRemovals();
    setSetting(SETTING, String(now));
    log("info", "db.backup", { file, kept: Math.min(listBackups().length, KEEP), removed: stale.length });
    return { status: "saved", file, removed: stale.length };
  } catch (error) {
    log("warn", "db.backup_failed", { error: String((error as Error)?.message ?? error).slice(0, 200) });
    return { status: "failed", reason: "The copy could not be written. The database itself is untouched." };
  }
}


/**
 * Put a backup back.
 *
 * Taking copies and having no way to use them is a hope, not a safety net: 1.3.0 shipped the saving side and
 * stopped there, so seven good copies could sit beside a database the app refused to open. This is the way back.
 *
 * Nothing is deleted. The database in place is moved aside under a dated name first, so a restore of the wrong
 * day is itself undoable, and the restore is a plain file copy because the source is already a consistent
 * `VACUUM INTO` image. The database is closed first and left closed: the next db() opens the restored file.
 */
export function restoreDatabase(name: string): { status: "restored" | "failed"; replaced?: string; reason?: string } {
  if (dbPath() === ":memory:") return { status: "failed", reason: "This run uses an in-memory database." };
  if (!/^spark-chat-\d{4}-\d{2}-\d{2}\.db$/.test(name)) return { status: "failed", reason: "Choose one of the listed backups." };
  const source = join(backupFolder(), name);
  if (!existsSync(source)) return { status: "failed", reason: `${name} is no longer there. Refresh the list.` };
  try {
    const live = dbPath(), aside = `${live}.replaced-${stamp(new Date())}-${Date.now()}`;
    closeDb();
    // The write-ahead log and shared-memory file belong to the database being replaced; left behind, SQLite would
    // read them against the restored pages.
    if (existsSync(live)) renameSync(live, aside);
    for (const suffix of ["-wal", "-shm"]) { try { if (existsSync(live + suffix)) renameSync(live + suffix, aside + suffix); } catch { /* Gone already. */ } }
    copyFileSync(source, live);
    log("warn", "db.restored", { from: name, replaced: aside.split(/[\\/]/).pop() });
    return { status: "restored", replaced: aside };
  } catch (error) {
    log("warn", "db.restore_failed", { from: name, error: String((error as Error)?.message ?? error).slice(0, 200) });
    return { status: "failed", reason: "The database could not be replaced. Close the app and try again; nothing was deleted." };
  }
}

export type BackupRemoval = { checked: number; removed: string[]; failed: { name: string; reason: string }[] };
/** The temporary files of a removal the app was killed in the middle of. They hold the chat that was being removed. */
const LEFTOVER = /^spark-chat-\d{4}-\d{2}-\d{2}\.db\.removing(\.partial)?(-journal|-wal|-shm)?$/;

/**
 * Take a deleted chat out of the daily copies too, when the user ticks "Also remove it from backups" in the delete
 * dialog or the Undo toast (audit item 41, 2026-10-21).
 *
 * Never without that: the copies exist to recover from mistakes, and a chat deleted by one is among them. But a chat
 * deleted because it held a pasted key or personal data stayed in up to KEEP copies, and a restore brought it back.
 *
 * A backup is never edited where it lies. One that holds the chat is copied, the chat's rows are deleted from the copy
 * exactly as from the live database (deleteConversationRows), and the result is written out with VACUUM INTO - which
 * carries no free page, so none of the deleted text - under a temporary name. Only that complete file is renamed over
 * the backup, keeping its date. An interruption anywhere leaves the backup as it was; the temporary files go when the
 * attempt ends, or with the next removal or daily copy if the app was killed first. The copy's rollback journal is kept
 * in memory, so the chat's pages are not written out again.
 *
 * A backup without the chat is only read. One that cannot be read or rewritten is reported, never guessed at. Never
 * throws: the chat itself is already deleted, and this is what is left to say about its copies.
 */
export function removeFromBackups(conversationIds: readonly string[], options: { forgetMemories?: boolean } = {}): BackupRemoval {
  const result: BackupRemoval = { checked: 0, removed: [], failed: [] };
  if (dbPath() === ":memory:" || !conversationIds.length) return result;
  for (const { name } of listBackups()) {
    result.checked++;
    const target = join(backupFolder(), name), work = `${target}.removing`, partial = `${work}.partial`;
    let handle: DatabaseSync | undefined;
    try {
      if (!holdsAny(target, conversationIds)) continue;
      copyFileSync(target, work);
      const copy = handle = new DatabaseSync(work);
      copy.exec("PRAGMA journal_mode = MEMORY; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON");
      // A copy taken before 2026-10-21 has the search index's own secure delete off, and its index would keep the
      // deleted words in the segments VACUUM INTO carries over.
      if (hasTable(copy, "session_fts")) copy.exec("INSERT INTO session_fts(session_fts, rank) VALUES ('secure-delete', 1)");
      // The worker chats are found in the copy itself as well as taken from the live database: either may know one more.
      const family = [...new Set(conversationIds.flatMap(id => [id, ...conversationFamily(id, copy)]))];
      copy.exec("BEGIN IMMEDIATE");
      try {
        // As the DELETE route does before deleting (lib/agentMemory.ts forgetConversationMemories): with the chat gone,
        // nothing else would find them.
        if (options.forgetMemories && hasTable(copy, "agent_memories")) {
          copy.prepare(`DELETE FROM agent_memories WHERE source_conversation_id IN (${marks(family)})`).run(...family);
        }
        deleteConversationRows(copy, family, true);
        copy.exec("COMMIT");
      } catch (error) { copy.exec("ROLLBACK"); throw error; }
      try { unlinkSync(partial); } catch { /* Nothing to clear. */ }
      copy.exec(`VACUUM INTO ${quote(partial)}`);
      copy.close(); handle = undefined;
      if (holdsAny(partial, family)) throw new Error("the rewritten copy still holds the chat");
      const { atime, mtime } = statSync(target);
      replaceFile(partial, target);
      // Settings > Diagnostics shows a backup's date from its file: it is still the day the copy was taken.
      try { utimesSync(target, atime, mtime); } catch { /* Only the date shown. */ }
      result.removed.push(name);
    } catch (error) {
      const reason = String((error as Error)?.message ?? error).slice(0, 200);
      result.failed.push({ name, reason });
      log("warn", "db.backup_chat_remove_failed", { file: name, error: reason });
    } finally {
      try { handle?.close(); } catch { /* Closed already. */ }
      for (const file of [work, partial, `${work}-journal`, `${partial}-journal`]) { try { unlinkSync(file); } catch { /* Not there. */ } }
    }
  }
  log("info", "db.backup_chat_removed", { conversations: conversationIds.length, checked: result.checked, removed: result.removed, failed: result.failed.length });
  return result;
}

function clearInterruptedRemovals() {
  let names: string[];
  try { names = readdirSync(backupFolder()); } catch { return; }
  for (const name of names) if (LEFTOVER.test(name)) { try { unlinkSync(join(backupFolder(), name)); } catch { /* The next time. */ } }
}

/** Read-only: whether the file holds any of these chats. Throws for a file that is not a database. */
function holdsAny(file: string, conversationIds: readonly string[]): boolean {
  const handle = new DatabaseSync(file, { readOnly: true });
  try { return Boolean(handle.prepare(`SELECT 1 FROM conversations WHERE id IN (${marks(conversationIds)}) LIMIT 1`).get(...conversationIds)); }
  finally { handle.close(); }
}

const marks = (values: readonly unknown[]) => values.map(() => "?").join(",");
const hasTable = (handle: DatabaseSync, name: string) => Boolean(handle.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(name));

/** When the last copy was taken, for Settings to show. */
export function lastBackupAt(): number | null {
  const saved = Number(getSetting(SETTING) || 0);
  return saved > 0 ? saved : null;
}

/** Called at start: takes one if a day has passed, so an app opened daily keeps a week of history behind it. */
export function backupDatabaseIfDue(now = Date.now()): ReturnType<typeof backupDatabase> {
  const last = lastBackupAt();
  if (last && now - last < DAY) return { status: "skipped", reason: "taken within the last day" };
  return backupDatabase({ now });
}

/** SQLite takes the destination as a string literal; a path with a quote in it would otherwise end the statement. */
function quote(path: string): string { return `'${path.replaceAll("'", "''")}'`; }
