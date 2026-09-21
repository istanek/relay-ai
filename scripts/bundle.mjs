// Next's standalone output is the server and its traced node_modules, and
// nothing else: it expects .next/static and public to be copied in beside it.
// Without this the window comes up unstyled.

import { cpSync, existsSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const buildDir = process.env.SPARK_BUILD_DIR || ".next";
const standalone = join(root, buildDir, "standalone");

if (!existsSync(standalone)) {
  console.error("No standalone output. Run `next build` first.");
  process.exit(1);
}

// Next can copy env files independently of output tracing. Never distribute credentials.
for (const entry of readdirSync(standalone, { withFileTypes: true })) {
  if (entry.isFile() && /^\.env(?:\.|$)/.test(entry.name)) unlinkSync(join(standalone, entry.name));
}

mkdirSync(join(standalone, buildDir), { recursive: true });
cpSync(join(root, buildDir, "static"), join(standalone, buildDir, "static"), { recursive: true });
console.log("copied static assets");

if (existsSync(join(root, "public"))) {
  cpSync(join(root, "public"), join(standalone, "public"), { recursive: true });
  console.log("copied public");
}
