#!/usr/bin/env node
// The experience book of a profile database you name: how each bot did on each model, and what the runs met on the
// way (docs/EXPERIENCE-BOOK.md). Read-only: no default profile lookup, no provider call, no write to the database.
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
const args = process.argv.slice(2), flags = new Set(["--json"]), options = new Set(["--db", "--since", "--days", "--limit", "--out"]);
const usage = "node scripts/experience-report.mjs --db explicit-history.db [--days 30 | --since unix-ms] [--limit tasks] [--out report.json] [--json]";
for (let index = 0; index < args.length; index++) {
  if (flags.has(args[index])) continue;
  if (options.has(args[index]) && args[index + 1] && !args[index + 1].startsWith("--")) { index++; continue; }
  console.error(usage); process.exit(2);
}
const option = name => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
const database = option("--db"), output = option("--out"), days = option("--days");
if (!database || (days !== undefined && option("--since") !== undefined)) { console.error(usage); process.exit(2); }
const { experienceRows } = await import("../lib/review/jevOutcomeEvaluation.ts");
const { experienceBook, experienceMarkdown } = await import("../lib/review/experienceBook.ts");
let report, handle;
// One read transaction, so a run that ends meanwhile is either wholly in the book or not at all.
try {
  if (days !== undefined && !(Number(days) > 0)) throw new Error("Use a positive number of days.");
  const since = days !== undefined ? Date.now() - Number(days) * 86_400_000 : Number(option("--since") ?? 0);
  handle = new DatabaseSync(database, { readOnly: true });
  handle.exec("BEGIN");
  const read = experienceRows(handle, { since, limit: Number(option("--limit") ?? 1000) });
  report = { measurementAvailable: read.available, truncated: read.truncated, ...experienceBook(read.rows, { since, guardsSince: read.guardsSince }) };
} catch (error) {
  // A wrong path or number is the caller's to correct; the message names it without a stack.
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
} finally { handle?.close(); }
const json = JSON.stringify(report, null, 2) + "\n";
if (output) writeFileSync(output, json);
process.stdout.write(args.includes("--json") ? json
  : report.measurementAvailable ? experienceMarkdown(report) : "# Experience book\n\nThis database has no task records, so nothing was measured.\n");
if (output) console.error(`Local report: ${output}`);
