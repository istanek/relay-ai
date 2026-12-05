#!/usr/bin/env node
// Local read-only overview of how bots and models did. No default profile lookup, provider call or write to the database.
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
if (!process.execArgv.some(value => value.includes("strip-types"))) {
  const child = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "--import", pathToFileURL(join(root, "tests/register.mjs")).href,
    fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: "inherit", cwd: process.cwd(), windowsHide: true });
  process.exit(child.status ?? 1);
}
const args = process.argv.slice(2), flags = new Set(["--json"]), options = new Set(["--db", "--since", "--limit", "--out"]);
const usage = "node scripts/team-outcomes-report.mjs --db explicit-history.db [--since unix-ms] [--limit tasks] [--out report.json] [--json]";
for (let index = 0; index < args.length; index++) {
  if (flags.has(args[index])) continue;
  if (options.has(args[index]) && args[index + 1] && !args[index + 1].startsWith("--")) { index++; continue; }
  console.error(usage); process.exit(2);
}
const option = name => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
const database = option("--db"), output = option("--out");
if (!database) { console.error(usage); process.exit(2); }
const { readTeamOutcomes, teamOutcomesMarkdown } = await import("./team-outcomes-core.mjs");
let report, handle;
// One read transaction, so a run that ends meanwhile is either wholly in the report or not at all.
try {
  handle = new DatabaseSync(database, { readOnly: true });
  handle.exec("BEGIN");
  report = readTeamOutcomes(handle, { since: Number(option("--since") ?? 0), limit: Number(option("--limit") ?? 1000) });
} catch (error) {
  // A wrong path or number is the caller's to correct; the message names it without a stack.
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
} finally { handle?.close(); }
const json = JSON.stringify(report, null, 2) + "\n";
if (output) writeFileSync(output, json);
process.stdout.write(args.includes("--json") ? json : teamOutcomesMarkdown(report));
if (output) console.error(`Local report: ${output}`);
