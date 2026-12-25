import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { db, getRun } from "../storage/db";
import { splitHandle } from "../prompt/observations";
import { listFileChanges } from "./fileChanges";
import { resolveInside } from "./workspace";

const key = (path: string) => process.platform === "win32" ? path.toLowerCase() : path;

/**
 * The version of a file this run last saw, for expected_hash="last_read": its newest read of the file, or its own
 * newer write or edit of it, whose bytes the tool confirmed by reading them back. Never today's bytes or a
 * model-supplied hash. With reads alone, a run's second edit in a row was refused as if someone else had changed the
 * file, and for HTML the run was told to write a second file beside it (live run, 2026-11-12: eight refusals).
 * Called before approval/awaits so another read cannot silently advance the edit.
 * The ordinary mutation still compares this version with the file on disk.
 */
export function lastReadHash(path: string, root: string, context: { conversationId: string; runId?: string }): string {
  const run = context.runId ? getRun(context.runId) : null;
  if (!run || run.conversation_id !== context.conversationId || key(realpathSync(run.workspace)) !== key(realpathSync(root))) {
    throw new Error('expected_hash="last_read" requires a read in this run and working folder. No file was changed.');
  }
  const target = key(resolveInside(path, root));
  const read = newestRead(target, root, context.conversationId, run.id), written = newestOwnWrite(target, root, run.id);
  // A read is recorded when its result is; a write that started at that moment or later came after it.
  if (written && (!read || written.at >= read.at)) return written.sha256;
  if (read) return read.sha256;
  // A file that is not there cannot be read first. A small model told to do so sent the same three writes fifteen times
  // and then said that the files were written (Qwen3-4B, 2026-12-25).
  if (!existsSync(target)) throw new Error(`No successful read_file of ${path} is recorded in this run, and ${path} does not exist yet. `
    + `To create it, send the call again with expected_hash "" instead of "last_read". No file was changed.`);
  throw new Error(`No successful read_file of ${path} is recorded in this run. Read it before using expected_hash="last_read"; use an empty hash only for a new file. No file was changed.`);
}

type Seen = { sha256: string; at: number };

function newestRead(target: string, root: string, conversationId: string, runId: string): Seen | null {
  // Long runs can retain large command results/images. Walk only read receipts,
  // newest first, and stop at the match instead of loading the whole chat.
  const reads = db().prepare("SELECT content,created FROM messages WHERE conversation_id=? AND run_id=? AND role='tool' AND name='read_file' AND state='done' ORDER BY rowid DESC");
  for (const row of reads.iterate(conversationId, runId)) {
    let read;
    try { read = JSON.parse(splitHandle(row.content as string).content); } catch { continue; }
    if (!read || typeof read.path !== "string" || typeof read.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(read.sha256)) continue;
    // Compare lexical names to the already confined target; no filesystem reads
    // or symlink traversal for unrelated historical paths.
    if (key(resolve(root, read.path)) !== target) continue;
    return { sha256: read.sha256.toLowerCase(), at: Number(row.created) };
  }
  return null;
}

/** This run's newest completed write_file or edit_file of the file. A refused one changed nothing and is passed over. */
function newestOwnWrite(target: string, root: string, runId: string): Seen | null {
  for (const change of listFileChanges(runId).changes) {
    if (change.state !== "completed" || key(resolve(root, change.path)) !== target) continue;
    // A file that changed again before its snapshot could be confirmed is not a version this run saw.
    return change.after.exists && change.after.sha256 && !change.after.reason ? { sha256: change.after.sha256, at: change.createdAt } : null;
  }
  return null;
}
