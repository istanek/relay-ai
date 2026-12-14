#!/usr/bin/env node
/**
 * Makes a benchmark case from a run export (the download in Run details).
 *
 *   node scripts/recorded-case.mjs <run export.json> --out <folder of cases, outside the repository> [--id name]
 *   node scripts/agent-benchmark.mjs --suite recorded --cases <that folder> --real
 *
 * The case is <folder>/<id>/case.json with the request and the checks of the run's contract, and <folder>/<id>/initial/
 * with the files the run read whole before it wrote anything. What the export does not hold is listed as gaps for you
 * to fill in; this prints how many, and the case file names them. An export holds your request, your files' text and
 * tool results, so the folder must be outside the repository: a case is never committed by accident.
 */
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { caseFromExport, writeRecordedCase } from "./recorded-case-core.mjs";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), ".."), args = process.argv.slice(2);
const usage = "node scripts/recorded-case.mjs <run export.json> --out <folder of cases, outside the repository> [--id name]";
const option = name => { const at = args.indexOf(name); return at < 0 ? undefined : args[at + 1]; };
const files = args.filter((arg, index) => !arg.startsWith("--") && !["--out", "--id"].includes(args[index - 1]));
const out = option("--out");
if (files.length !== 1 || !out || out.startsWith("--") || args.some(arg => arg.startsWith("--") && !["--out", "--id"].includes(arg))) { console.error(usage); process.exit(2); }

/** Inside the repository only the ignored tests/.tmp may hold a case, which is where the tests put theirs. */
const within = relative(repository, resolve(out)).replaceAll("\\", "/");
if (!within.startsWith("..") && !isAbsolute(within) && !/^tests\/\.tmp(\/|$)/.test(within)) {
  console.error("A recorded case holds your request and your files: choose a folder outside the repository.");
  process.exit(2);
}
try {
  let data;
  try { data = JSON.parse(readFileSync(files[0], "utf8")); } catch { throw new Error(`Cannot read ${files[0]} as JSON.`); }
  const converted = caseFromExport(data, { id: option("--id") }), folder = writeRecordedCase(resolve(out), converted);
  const item = converted.case;
  console.log(`Case ${item.id}: ${item.turns[0].checks.length} checks to judge by, ${item.notGraded.length} kept but not judged, `
    + `${converted.files.size} files in initial/, ${item.gaps.length} gaps to read in case.json.`);
  console.log(`Written to ${folder}`);
  if (!item.turns[0].checks.length) console.log("It has no check the benchmark can judge, so it cannot be scored as it is.");
} catch (error) {
  console.error(error.message); process.exit(1);
}
