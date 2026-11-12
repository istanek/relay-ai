import { createHash } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { boundedNumber } from "../platform/limits";
import { displayPath, resolveInside, type WorkspaceEntry } from "./workspace";

const SKIP = new Set(["node_modules", ".git", ".next", "dist", "__pycache__", ".venv"]);
const MAX_ENTRIES = 500, PAGE_BYTES = 6000;

/** Compare path components in traversal order, including the directory before its children. */
function compare(a: string[], b: string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
}

/** Live directory pages, not a filesystem snapshot or evidence that the files were read. */
export async function listWorkspacePage(path: string | undefined, depth: number | undefined, root: string, cursor?: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const start = resolveInside(path ?? ".", root), levels = boundedNumber(depth, 3, 1, 20);
  const scope = createHash("sha256").update(JSON.stringify([root, start, levels])).digest("hex");
  let after: string[] = [], returnedBefore: number | undefined = 0, firstPath: string | undefined;
  if (cursor) {
    try {
      if (cursor.length > 16384) throw new Error();
      const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
      if (value.scope !== scope || !Array.isArray(value.after) || !value.after.length || value.after.length > levels
        || value.after.some((part: unknown) => typeof part !== "string" || !part || part === "." || part === ".." || part.includes("/") || part.includes("\0") || (sep === "\\" && part.includes("\\")))) throw new Error();
      after = value.after;
      // Old persisted cursors have no progress counters. They still navigate,
      // but cannot claim a cumulative count or first result they did not retain.
      if (value.returned !== undefined && (!Number.isSafeInteger(value.returned) || value.returned < 1 || value.returned > Number.MAX_SAFE_INTEGER - MAX_ENTRIES)) throw new Error();
      if (value.first !== undefined && (typeof value.first !== "string" || !value.first)) throw new Error();
      if ((value.returned === undefined) !== (value.first === undefined)) throw new Error();
      returnedBefore = value.returned;
      firstPath = value.first;
    } catch { throw new Error("Invalid list_files cursor. Keep the same path and depth, or omit cursor to restart."); }
  }
  const rootReal = await realpath(root), entries: WorkspaceEntry[] = [];
  let last: string[] = [], bytes = 0, truncated = false;
  const walk = async (dir: string, parts: string[], left: number): Promise<void> => {
    signal?.throwIfAborted();
    const info = await lstat(dir);
    // The explicitly selected root may itself be a junction. Its resolved
    // containment is checked below; links discovered inside a page are skipped.
    if (info.isSymbolicLink() && parts.length) return;
    const rel = relative(rootReal, await realpath(dir));
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error("Folder is outside the workspace.");
    for (const name of (await readdir(dir)).sort()) {
      signal?.throwIfAborted();
      if (SKIP.has(name)) continue;
      const key = [...parts, name], order = compare(key, after);
      const ancestor = key.length < after.length && key.every((part, i) => part === after[i]);
      if (order < 0 && !ancestor) continue;
      const full = join(dir, name);
      let stat;
      try { stat = await lstat(full); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
      if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) continue;
      if (order > 0) {
        const entry: WorkspaceEntry = { path: displayPath(full, root), kind: stat.isDirectory() ? "folder" : "file", bytes: stat.isDirectory() ? 0 : stat.size };
        const size = Buffer.byteLength(JSON.stringify(entry));
        if (entries.length && (entries.length >= MAX_ENTRIES || bytes + size > PAGE_BYTES)) { truncated = true; return; }
        entries.push(entry); bytes += size; last = key;
        if (returnedBefore !== undefined) firstPath ??= entry.path;
      }
      if (stat.isDirectory() && left > 1) await walk(full, key, left - 1);
      if (truncated) return;
    }
  };
  await walk(start, [], levels);
  signal?.throwIfAborted();
  // Keep continuation before entries so even a later compacted excerpt retains it.
  // Traversal progress survives model-history compaction. As with the cursor,
  // this is navigation metadata, not a snapshot or task-completion receipt.
  const listed = returnedBefore === undefined ? undefined : returnedBefore + entries.length;
  return {
    next_cursor: truncated ? Buffer.from(JSON.stringify({ scope, after: last, returned: listed, first: firstPath })).toString("base64url") : null,
    truncated, returned: entries.length, listed, first_path: firstPath, entries,
  };
}
