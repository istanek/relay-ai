import { lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";

// Instrumentation traces can bypass Next's outputFileTracingExcludes. Keep the
// same runtime entry points as release staging, never a developer's traced data.
export function cleanStandalone(root, buildDir) {
  if (!/^\.next(?:-[a-z0-9_-]+)?$/i.test(buildDir)) throw new Error("Unexpected build directory for standalone cleanup.");
  const base = realpathSync(root);
  const standalone = resolve(base, buildDir, "standalone");
  if (realpathSync(standalone) !== standalone) throw new Error("Standalone cleanup folder was redirected.");
  const keep = new Set(["server.js", "package.json", buildDir, "node_modules", "public"]);
  const entries = readdirSync(standalone).map(name => {
    const target = join(standalone, name);
    if (!target.startsWith(standalone + sep) || lstatSync(target).isSymbolicLink()
      || realpathSync(target) !== target) throw new Error("Standalone cleanup target was redirected.");
    return { name, target };
  });
  // Also validate retained destinations: bundle copies static assets/public into
  // them after cleanup and must not follow a top-level junction into source data.
  const removals = entries.filter(entry => !keep.has(entry.name)).map(entry => entry.target);
  // Validate every destination before removing anything. Source folders and the
  // installed app's profile are outside this generated standalone directory.
  for (const target of removals) rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  return removals.length;
}
