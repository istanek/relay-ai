import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, unlinkSync, chmodSync } from "node:fs";
import { dirname, extname, relative, resolve, sep } from "node:path";
import { db, getRun, saveVerification } from "../storage/db";
import { taskTransaction } from "../storage/taskSchema";
import { MAX_READ_BYTES, resolveInside, writeWorkspaceFile } from "./workspace";

/** Original bytes belong to the chat, independently of tool-message compaction. */
export type FileChangeSide = { exists: boolean; sha256: string | null; bytes: number; content: string | null; reason: string | null; mode?: number };
export type FileChangeSummary = {
  id: string; runId: string | null; conversationId: string; root: string; path: string;
  operation: "write_file" | "edit_file"; kind: "created" | "modified" | "deleted";
  createdAt: number; state: "pending" | "completed" | "failed"; undoneAt: number | null;
  available: boolean; unavailableReason: string | null;
  before: Omit<FileChangeSide, "content">; after: Omit<FileChangeSide, "content">;
};
export type FileChange = Omit<FileChangeSummary, "before" | "after"> & {
  before: FileChangeSide; after: FileChangeSide; canUndo: boolean; undoReason: string | null;
};
export type FileChangeDetail = FileChange;
type Stored = Omit<FileChangeSummary, "state" | "undoneAt" | "available" | "unavailableReason"> & { canonicalRoot: string };
type Row = { metadata: string; state: FileChangeSummary["state"]; undone_at: number | null; before_content?: string | null; after_content?: string | null };
type Owner = { conversationId: string; runId?: string; workspace: string };
const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const blank = (): FileChangeSide => ({ exists: false, sha256: null, bytes: 0, content: null, reason: null });
const MAX_STORED_BYTES = 256 * 1024 * 1024;
const opaqueExtensions = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".pdf", ".docx", ".xlsx", ".pptx", ".zip", ".exe", ".dll", ".sqlite", ".db", ".mp3", ".mp4", ".wav"]);

function store() {
  const handle = db();
  handle.exec(`CREATE TABLE IF NOT EXISTS file_changes (
    id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    run_id TEXT, path TEXT NOT NULL, created INTEGER NOT NULL, metadata TEXT NOT NULL,
    state TEXT NOT NULL, undone_at INTEGER, before_content TEXT, after_content TEXT);
    CREATE INDEX IF NOT EXISTS file_changes_run_path ON file_changes(run_id,path,created);`);
  return handle;
}
const canonical = (path: string) => {
  const actual = realpathSync(path);
  return process.platform === "win32" ? actual.toLowerCase() : actual;
};
const overlaps = (a: string, b: string) => a === b || a.startsWith(b.endsWith(sep) ? b : b + sep) || b.startsWith(a.endsWith(sep) ? a : a + sep);
const metadata = ({ content: _content, ...side }: FileChangeSide) => side;

/** Reject links within the root even when their current destination is inside it. */
function targetPath(path: string, root: string, identity: string) {
  if (canonical(root) !== identity) throw new Error("The original working folder changed. Undo is unavailable.");
  const target = resolveInside(path, root);
  for (let at = target; at !== root && at !== dirname(at); at = dirname(at)) {
    try { if (lstatSync(at).isSymbolicLink()) throw new Error("Linked paths cannot be restored safely."); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  }
  return target;
}

function snapshot(path: string, root: string, identity: string): FileChangeSide {
  const target = targetPath(path, root, identity);
  let info;
  try { info = lstatSync(target); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return blank(); throw error; }
  const side = { ...blank(), exists: true, bytes: info.size, mode: info.mode & 0o777 };
  if (!info.isFile()) return { ...side, reason: "Only regular text files support review and Undo." };
  if (info.size > MAX_READ_BYTES) return { ...side, reason: "This file exceeds the 2 MiB text snapshot limit." };
  const bytes = readFileSync(target), text = bytes.toString("utf8");
  side.sha256 = digest(bytes);
  if (opaqueExtensions.has(extname(path).toLowerCase()) || text.includes("\0") || !Buffer.from(text, "utf8").equals(bytes)) {
    return { ...side, reason: "Binary or non-UTF-8 files do not support text Undo." };
  }
  return { ...side, content: text };
}

/** Called inside the existing approved tool operation and workspace writer reservation. No awaited gap. */
export function trackedFileMutation<T extends { sha256: string }>(path: string, operation: Stored["operation"], owner: Owner, mutate: (expectedHash?: string) => T): T & { changeId: string } {
  const handle = store(), root = resolve(owner.workspace), run = owner.runId ? getRun(owner.runId) : null;
  if (owner.runId && (!run || run.conversation_id !== owner.conversationId || canonical(run.workspace) !== canonical(root))) {
    throw new Error("The file change does not belong to this run and working folder.");
  }
  // Confinement precedes all reads, including snapshots; no source text enters logs or tool results.
  const target = resolveInside(path, root), identity = canonical(root), normalized = relative(root, target);
  let before: FileChangeSide;
  try { before = snapshot(normalized, root, identity); }
  catch { before = { ...blank(), exists: true, reason: "The original is not a safely restorable regular text file." }; }
  let limited = false;
  const id = randomUUID(), createdAt = Date.now();
  const record: Stored = { id, runId: owner.runId ?? null, conversationId: owner.conversationId, root, canonicalRoot: identity, path: normalized,
    operation, kind: before.exists ? "modified" : "created", createdAt, before: metadata(before), after: metadata(blank()) };
  taskTransaction(handle, () => {
    // Reserve a bounded after-image for pending actions too, including writers in other app processes.
    const used = Number((handle.prepare(`SELECT COALESCE(SUM(COALESCE(length(CAST(before_content AS BLOB)),0)
      + CASE WHEN state='pending' THEN ? ELSE COALESCE(length(CAST(after_content AS BLOB)),0) END),0) AS bytes FROM file_changes`).get(MAX_READ_BYTES) as { bytes: number }).bytes);
    limited = used + (before.content === null ? 0 : Buffer.byteLength(before.content)) + MAX_READ_BYTES > MAX_STORED_BYTES;
    if (limited) before = { ...before, content: null, reason: "The 256 MiB snapshot storage limit was reached." };
    record.before = metadata(before);
    handle.prepare("INSERT INTO file_changes(id,conversation_id,run_id,path,created,metadata,state,before_content) VALUES (?,?,?,?,?,?,'pending',?)")
      .run(id, owner.conversationId, owner.runId ?? null, normalized, createdAt, JSON.stringify(record), before.content);
  }); // Commit the original before changing the file; a crash cannot roll its capture back with the write.
  try {
    const result = mutate(before.reason ? undefined : before.sha256 ?? "");
    let after: FileChangeSide;
    try { after = snapshot(normalized, root, identity); }
    catch { after = { ...blank(), exists: true, reason: "The saved file is no longer safely accessible." }; }
    if (after.sha256 !== result.sha256) after = { ...after, content: null, reason: "The file changed before its saved snapshot could be confirmed." };
    if (limited) after = { ...after, content: null, reason: before.reason };
    record.after = metadata(after);
    record.kind = !before.exists ? "created" : !after.exists ? "deleted" : "modified";
    handle.prepare("UPDATE file_changes SET metadata=?,state='completed',after_content=? WHERE id=?").run(JSON.stringify(record), after.content, id);
    return { ...result, changeId: id };
  } catch (error) {
    handle.prepare("UPDATE file_changes SET state='failed' WHERE id=?").run(id);
    throw error;
  }
}

function summary(row: Row): FileChangeSummary {
  const { canonicalRoot: _identity, ...record } = JSON.parse(row.metadata) as Stored;
  const unavailableReason = row.state !== "completed" ? "The file operation did not finish with a confirmed snapshot." : record.before.reason ?? record.after.reason;
  return { ...record, state: row.state, undoneAt: row.undone_at, available: !unavailableReason, unavailableReason };
}

export function listFileChanges(runId: string, path?: string, limit = 100): { changes: FileChangeSummary[]; limited: boolean } {
  const count = Math.max(1, Math.min(100, limit));
  const rows = store().prepare(`SELECT metadata,state,undone_at FROM file_changes WHERE run_id=?${path === undefined ? "" : " AND path=?"} ORDER BY created DESC,rowid DESC LIMIT ?`)
    .all(...(path === undefined ? [runId, count + 1] : [runId, path, count + 1])) as Row[];
  return { changes: rows.slice(0, count).map(summary), limited: rows.length > count };
}

/**
 * How many completed write_file calls of this change's run wrote this change's file, the change itself included.
 * Edits, failed writes and other runs do not count; a change outside a run counts 0, since there is no run to count in.
 */
export function wholeFileWrites(changeId: string): number {
  const rows = store().prepare(`SELECT metadata FROM file_changes WHERE state='completed'
    AND run_id=(SELECT run_id FROM file_changes WHERE id=?) AND path=(SELECT path FROM file_changes WHERE id=?)`)
    .all(changeId, changeId) as { metadata: string }[];
  return rows.filter(row => (JSON.parse(row.metadata) as Stored).operation === "write_file").length;
}

function writerReason(root: string): string | null {
  const handle = store(), scope = canonical(root);
  const roots = handle.prepare("SELECT workspace FROM runs WHERE status='running'").all() as { workspace: string }[];
  for (const item of roots) {
    let candidate: string;
    try { candidate = canonical(item.workspace); } catch { candidate = resolve(item.workspace); if (process.platform === "win32") candidate = candidate.toLowerCase(); }
    if (overlaps(scope, candidate)) return "An agent is still working in this folder. Stop it or wait before using Undo.";
  }
  if (handle.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='workspace_write_owners'").get()) {
    const owners = handle.prepare(`SELECT scope FROM workspace_write_owners w WHERE NOT EXISTS (SELECT 1 FROM runs r WHERE r.id=w.run_id AND r.status<>'running')
      OR EXISTS (SELECT 1 FROM tool_operations o WHERE o.run_id=w.run_id AND o.state IN ('executing','outcome_unknown'))
      UNION SELECT scope FROM tool_operations WHERE state IN ('executing','outcome_unknown')`).all() as { scope: string }[];
    if (owners.some(owner => overlaps(scope, owner.scope))) return "A workspace action has an unconfirmed outcome. Review and release it before using Undo.";
  }
  return null;
}

function reason(record: Stored, row: Row): string | null {
  if (row.undone_at !== null) return "This change has already been undone.";
  if (row.state !== "completed") return "This file operation did not finish with a confirmed snapshot.";
  for (const side of [record.before, record.after]) if (side.reason) return side.reason;
  if (record.before.exists && row.before_content == null || record.after.exists && row.after_content == null) return "The full original or saved text is unavailable.";
  try {
    const busy = writerReason(record.root); if (busy) return busy;
    const current = snapshot(record.path, record.root, record.canonicalRoot);
    if (current.reason) return current.reason;
    if (current.exists !== record.after.exists || current.sha256 !== record.after.sha256) return "The file changed after this action. Undo would overwrite later edits.";
    if (record.after.mode !== undefined && current.mode !== record.after.mode) return "The file permissions changed after this action. Undo would overwrite the newer permissions.";
  } catch (error) { return error instanceof Error ? error.message : "The original file cannot be safely accessed."; }
  return null;
}

export function getFileChange(id: string): FileChange | null {
  const row = store().prepare("SELECT metadata,state,undone_at,before_content,after_content FROM file_changes WHERE id=?").get(id) as Row | undefined;
  if (!row) return null;
  const record = JSON.parse(row.metadata) as Stored, undoReason = reason(record, row);
  return { ...summary(row), before: { ...record.before, content: row.before_content ?? null }, after: { ...record.after, content: row.after_content ?? null }, canUndo: !undoReason, undoReason };
}

export class FileChangeConflict extends Error {}

/** Serialize explicit editor saves with Undo and agent writer acquisition, without starting a model run. */
export function withIdleWorkspace<T>(root: string, work: () => T): T {
  return taskTransaction(store(), () => {
    const busy = writerReason(root);
    if (busy) throw new FileChangeConflict(busy);
    return work();
  });
}

/** Explicit UI action only. SQLite's write lock excludes app writers across processes until synchronous restore ends. */
export function undoFileChange(id: string, expectedAfterHash: string | null): FileChange {
  const handle = store();
  taskTransaction(handle, () => {
    const row = handle.prepare("SELECT metadata,state,undone_at,before_content,after_content FROM file_changes WHERE id=?").get(id) as Row | undefined;
    if (!row) throw new Error("No such file change.");
    const record = JSON.parse(row.metadata) as Stored;
    if (record.after.sha256 !== expectedAfterHash) throw new FileChangeConflict("The selected change changed. Reopen its review before using Undo.");
    const blocked = reason(record, row); if (blocked) throw new FileChangeConflict(blocked);
    // Do not trust stored text independently of its raw-byte hash, even after a partial/corrupt restore.
    if (record.before.exists && digest(row.before_content!) !== record.before.sha256) throw new FileChangeConflict("The original snapshot is damaged. No file was changed.");
    const target = targetPath(record.path, record.root, record.canonicalRoot);
    if (record.before.exists) {
      writeWorkspaceFile(record.path, row.before_content!, record.root, record.after.sha256 ?? "");
      if (record.before.mode !== undefined) chmodSync(target, record.before.mode);
    } else {
      // Creation Undo removes only this unchanged regular file; no recursive deletion or folder removal.
      const current = snapshot(record.path, record.root, record.canonicalRoot);
      if (!current.exists || current.sha256 !== record.after.sha256) throw new FileChangeConflict("The file changed before Undo. No file was removed.");
      unlinkSync(target);
    }
    handle.prepare("UPDATE file_changes SET undone_at=? WHERE id=?").run(Date.now(), id);
    saveVerification(record.conversationId, null);
  });
  return getFileChange(id)!;
}
