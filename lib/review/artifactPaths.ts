import { realpathSync } from "node:fs";
import { normalize } from "node:path";
import { displayPath, resolveInside } from "../tools/workspace";

/** One workspace file is one artifact. Windows slash/case aliases must not inflate evidence. */
export function uniqueArtifactPaths(paths: readonly string[], root?: string): string[] {
  const unique = new Map<string, string>();
  for (const input of paths) {
    let path = normalize(input), identity = path;
    if (root) {
      const target = resolveInside(path, root);
      path = displayPath(target, root);
      // Canonicalize both sides: macOS /var and /private/var (or a workspace symlink)
      // name the same directory. Mixing them produces a false escape through ../.
      try { identity = realpathSync(target); path = displayPath(identity, realpathSync(root)); } catch { identity = target; }
    }
    if (process.platform === "win32") { path = path.replaceAll("\\", "/"); identity = identity.replaceAll("\\", "/").toLowerCase(); }
    if (!unique.has(identity)) unique.set(identity, path);
  }
  return [...unique.values()].sort();
}
