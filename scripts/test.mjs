/**
 * The test suite. All of it by default; a part of it when you say which part.
 *
 *   npm test                     every file
 *   npm test obsidian            every file whose name contains "obsidian"
 *   npm test bot chat            either of them
 *   npm test -- --name "CLIXML"  one test, by its name, across every file
 *   npm test obsidian --name export   both at once
 *
 * 985 tests run one after another because they share a database, so waiting for all of them to
 * check one line is most of the cost of changing that line.
 */
import { readdirSync } from "node:fs";
import { spawn } from "node:child_process";

const argv = process.argv.slice(2);
const nameAt = argv.findIndex(value => value === "--name" || value === "-n");
const namePattern = nameAt >= 0 ? argv[nameAt + 1] : "";
// With no --name the index is -1, and "index !== nameAt + 1" would then throw away the first pattern.
const patterns = argv.filter((value, index) => (nameAt < 0 || (index !== nameAt && index !== nameAt + 1)) && !value.startsWith("-"));

const all = readdirSync(new URL("../tests/", import.meta.url)).filter(file => file.endsWith(".test.mjs"));
const chosen = patterns.length ? all.filter(file => patterns.some(pattern => file.toLowerCase().includes(pattern.toLowerCase()))) : all;

if (!chosen.length) {
  console.error(`No test file matches ${patterns.map(pattern => `"${pattern}"`).join(" or ")}.\n\nAvailable:\n  ${all.join("\n  ")}`);
  process.exit(1);
}
if (chosen.length < all.length) console.log(`  ${chosen.length} of ${all.length} test files: ${chosen.join(", ")}\n`);

const child = spawn(process.execPath, ["--experimental-strip-types", "--import", "./tests/register.mjs", "--test", "--test-concurrency=1",
  ...(namePattern ? [`--test-name-pattern=${namePattern}`] : []), ...chosen.map(file => `tests/${file}`)], { stdio: "inherit", windowsHide: true,
  // A test that opens the database before its own setup must not write into data/spark-chat.db.
  env: { ...process.env, SPARK_CHAT_DB: process.env.SPARK_CHAT_DB ?? ":memory:", SPARK_DEFAULT_TEAM: process.env.SPARK_DEFAULT_TEAM ?? "presets" } });
child.on("exit", code => process.exit(code ?? 1));
