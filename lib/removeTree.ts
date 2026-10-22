import fs from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

// ASAR is a physical file during deletion. Electron's patched fs presents it as
// a virtual directory; use its original built-in without changing global ASAR
// behavior. Preserve the same explicit junction/symlink checks below.
const physicalFs: typeof fs = process.versions.electron ? process.getBuiltinModule("original-fs") as typeof fs : fs;
if (!physicalFs) throw new Error("Physical filesystem access is unavailable; no tree was removed.");
const { lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } = physicalFs;
const { lstat, readdir, realpath, rmdir, unlink } = physicalFs.promises;

/**
 * Delete a folder and everything in it, removing a symlink or junction inside it as a link - never what it points to.
 *
 * fs.rmSync(path, { recursive: true }) did that on Node 22. On the Node inside Electron 44.4 (24.21), which is what the
 * installed app's server and main process run on, it does not: rmSync and rmdirSync({ recursive }) walk through a
 * directory junction and delete the files in its target, outside the folder being removed (found 21 Oct 2026). fs.rm
 * and fs.promises.rm still stopped at the link there, but that is how 24.21 happens to be built, not a promise. So
 * every recursive delete in shipped code is this walk, and tests/remove-tree.test.mjs fails if one goes back to rm.
 *
 * Each entry is looked at with lstat: a link is unlinked (rmdir when unlink refuses a junction), a file is unlinked,
 * and only a real directory is entered. lstat is not the whole answer on Windows - a junction to a volume path
 * (\\?\Volume{...}\folder) reads as a plain directory on both Nodes - so a directory whose real path is not where it
 * sits is a link too, and rmdir removes just the link.
 *
 * The options are rmSync's and mean the same: force ignores a missing root, and maxRetries/retryDelay retry the same
 * transient refusals (a scanner's handle, a delete Windows has not finished) with the same growing wait.
 */
export type RemoveTreeOptions = { force?: boolean; maxRetries?: number; retryDelay?: number };

const RETRY = new Set(["EBUSY", "EMFILE", "ENFILE", "ENOTEMPTY", "EPERM"]);
const code = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "";
const samePath = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
// unlink refuses a directory link it cannot read as one (EPERM on Windows, EISDIR elsewhere); rmdir removes the link.
const refused = (error: unknown) => code(error) === "EPERM" || code(error) === "EISDIR";

export function removeTreeSync(path: string, { force = false, maxRetries = 0, retryDelay = 100 }: RemoveTreeOptions = {}) {
  const retrying = (action: () => void) => {
    for (let attempt = 1; ; attempt++) {
      try { return action(); }
      catch (error) {
        if (code(error) === "ENOENT") return;
        if (attempt > maxRetries || !RETRY.has(code(error))) throw error;
        // Synchronous like the rmSync it replaces, which waits the same way.
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * retryDelay);
      }
    }
  };
  /** `real` is where the entry is if no link is involved: its parent's real path and its own name. */
  const remove = (entry: string, real: string) => {
    const info = lstatSync(entry, { throwIfNoEntry: false });
    if (!info) return;
    if (!info.isDirectory() && !info.isSymbolicLink()) return retrying(() => unlinkSync(entry));
    if (info.isSymbolicLink() || !samePath(realpathSync.native(entry), real)) {
      return retrying(() => { try { unlinkSync(entry); } catch (error) { if (!refused(error)) throw error; rmdirSync(entry); } });
    }
    for (const name of readdirSync(entry)) remove(join(entry, name), join(real, name));
    retrying(() => rmdirSync(entry));
  };
  const root = resolve(path);
  if (!lstatSync(root, { throwIfNoEntry: !force })) return;
  remove(root, join(realpathSync.native(dirname(root)), basename(root)));
}

/** removeTreeSync for a caller that must not hold the event loop: the same walk, the same rules. */
export async function removeTree(path: string, { force = false, maxRetries = 0, retryDelay = 100 }: RemoveTreeOptions = {}) {
  const retrying = async (action: () => Promise<void>) => {
    for (let attempt = 1; ; attempt++) {
      try { return await action(); }
      catch (error) {
        if (code(error) === "ENOENT") return;
        if (attempt > maxRetries || !RETRY.has(code(error))) throw error;
        await new Promise(done => setTimeout(done, attempt * retryDelay));
      }
    }
  };
  const remove = async (entry: string, real: string): Promise<void> => {
    const info = await lstat(entry).catch(error => { if (code(error) === "ENOENT") return undefined; throw error; });
    if (!info) return;
    if (!info.isDirectory() && !info.isSymbolicLink()) return retrying(() => unlink(entry));
    if (info.isSymbolicLink() || !samePath(await realpath(entry), real)) {
      return retrying(async () => { try { await unlink(entry); } catch (error) { if (!refused(error)) throw error; await rmdir(entry); } });
    }
    for (const name of await readdir(entry)) await remove(join(entry, name), join(real, name));
    await retrying(() => rmdir(entry));
  };
  const root = resolve(path);
  try { await lstat(root); } catch (error) { if (force && code(error) === "ENOENT") return; throw error; }
  await remove(root, join(await realpath(dirname(root)), basename(root)));
}
