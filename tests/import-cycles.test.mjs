import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * lib/ has no runtime import cycles (docs/reports/TECHNICAL-HANDOFF-LOG.md). A cycle passes every unit test that loads the modules
 * in a lucky order and fails where an entry point starts inside it: the merge of the agent browser had
 * browserTool -> localModelConnection -> localWindowMinimum -> tools -> browserTool, and the production build stopped
 * collecting /api/browser/frame on a binding read before it was initialized. Static imports only: type-only imports
 * vanish at runtime, and a dynamic import() runs after every module has loaded.
 */
const lib = fileURLToPath(new URL("../lib/", import.meta.url));
const IMPORT = /^[ \t]*(?:import|export)[ \t]+(type[ \t]+)?([^;]*?)[ \t]*from[ \t]*["'](\.\.?\/[^"']+|@\/lib\/[^"']+)["']/gm;
/** Every module under lib/, as a path relative to it with forward slashes ("agent/llm.ts"). */
const modules = readdirSync(lib, { recursive: true }).map(file => file.split(sep).join("/")).filter(file => file.endsWith(".ts"));

function runtimeImports(file) {
  const text = readFileSync(join(lib, file), "utf8"), found = new Set();
  for (const [, typeOnly, names, target] of text.matchAll(IMPORT)) {
    if (typeOnly) continue;
    const list = names.trim();
    if (/^\{[\s\S]*\}$/.test(list) && list.slice(1, -1).split(",").map(name => name.trim()).filter(Boolean).every(name => name.startsWith("type "))) continue;
    const name = (target.startsWith("@/lib/") ? target.slice(6) : posix.normalize(posix.join(posix.dirname(file), target))).replace(/(\.ts)?$/, ".ts");
    if (existsSync(join(lib, name))) found.add(name);
  }
  return found;
}

test("lib/ has no runtime import cycles", () => {
  const graph = new Map(modules.map(file => [file, runtimeImports(file)]));
  assert.ok(graph.get("tools/tools.ts")?.has("tools/toolMetadata.ts") && graph.get("agent/execution.ts")?.has("storage/db.ts"), "the scan reads imports and re-exports");
  const state = new Map(), cycles = [];
  const visit = (file, path) => {
    state.set(file, "open");
    for (const next of graph.get(file) ?? []) {
      if (state.get(next) === "open") cycles.push([...path.slice(path.indexOf(next)), next].join(" -> "));
      else if (!state.has(next)) visit(next, [...path, next]);
    }
    state.set(file, "done");
  };
  for (const file of graph.keys()) if (!state.has(file)) visit(file, [file]);
  assert.deepEqual(cycles, []);
});
