import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { resolveInside } from "../tools/workspace";

const MAX_FILES = 5000;

/**
 * Content digest of a workspace file or folder, for file_unchanged checks ("tests must not be modified").
 * A folder's digest covers every file's relative path and bytes, so adding, removing or editing a file changes it.
 * Symbolic links are recorded by name only and never followed. A missing path digests to "absent".
 */
export function pathDigest(target: string, root: string): string {
  const path = resolveInside(target, root);
  if (!existsSync(path)) return "absent";
  const hash = createHash("sha256");
  const info = lstatSync(path);
  if (info.isFile()) return hash.update(readFileSync(path)).digest("hex");
  let files = 0;
  const walk = (folder: string) => {
    for (const name of readdirSync(folder).sort()) {
      const full = join(folder, name), entry = lstatSync(full);
      const at = relative(path, full).replaceAll("\\", "/");
      if (entry.isSymbolicLink()) hash.update(`link:${at}\n`);
      else if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        if (++files > MAX_FILES) throw new Error(`${target} has more than ${MAX_FILES} files; name a smaller folder.`);
        hash.update(`file:${at}\n`).update(readFileSync(full)).update("\n");
      }
    }
  };
  walk(path);
  return hash.digest("hex");
}
