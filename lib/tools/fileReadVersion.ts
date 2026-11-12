import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { db, getRun } from "../storage/db";
import { splitHandle } from "../prompt/observations";
import { resolveInside } from "./workspace";

const key = (path: string) => process.platform === "win32" ? path.toLowerCase() : path;

/** Resolve the host's recorded read, never today's bytes or a model-supplied hash.
 * Called before approval/awaits so another read cannot silently advance the edit.
 * The ordinary mutation still compares this version with the file on disk.
 */
export function lastReadHash(path: string, root: string, context: { conversationId: string; runId?: string }): string {
  const run = context.runId ? getRun(context.runId) : null;
  if (!run || run.conversation_id !== context.conversationId || key(realpathSync(run.workspace)) !== key(realpathSync(root))) {
    throw new Error('expected_hash="last_read" requires a read in this run and working folder. No file was changed.');
  }
  const target = key(resolveInside(path, root));
  // Long runs can retain large command results/images. Walk only read receipts,
  // newest first, and stop at the match instead of loading the whole chat.
  const reads = db().prepare("SELECT content FROM messages WHERE conversation_id=? AND run_id=? AND role='tool' AND name='read_file' AND state='done' ORDER BY rowid DESC");
  for (const row of reads.iterate(context.conversationId, context.runId!)) {
    let read;
    try { read = JSON.parse(splitHandle(row.content as string).content); } catch { continue; }
    if (!read || typeof read.path !== "string" || typeof read.sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(read.sha256)) continue;
    // Compare lexical names to the already confined target; no filesystem reads
    // or symlink traversal for unrelated historical paths.
    if (key(resolve(root, read.path)) !== target) continue;
    return read.sha256.toLowerCase();
  }
  throw new Error(`No successful read_file of ${path} is recorded in this run. Read it before using expected_hash="last_read"; use an empty hash only for a new file. No file was changed.`);
}
