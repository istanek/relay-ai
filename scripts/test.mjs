/**
 * The test suite. All of it by default; a part of it when you say which part.
 *
 *   npm test                     every file
 *   npm test obsidian            every file whose name contains "obsidian"
 *   npm test bot chat            either of them
 *   npm test -- --name "CLIXML"  one test, by its name, across every file
 *   npm test obsidian --name export   both at once
 *   npm test -- --serial       one file at a time, for a confusing failure
 *
 * Four files run at a time, each in its own process with its own in-memory database and its own
 * temporary workspace: about 100 seconds for the whole suite instead of about 320. SPARK_TEST_CONCURRENCY
 * sets a different number. Running them one at a time was never a requirement - the shared database the
 * old comment here blamed is per-process - and the one thing parallelism did break was a real bug on
 * Windows, where renaming over a file another process still had open failed (lib/replaceFile.ts).
 */
import { readdirSync } from "node:fs";
import { spawn } from "node:child_process";

const argv = process.argv.slice(2);
const nameAt = argv.findIndex(value => value === "--name" || value === "-n");
const namePattern = nameAt >= 0 ? argv[nameAt + 1] : "";
// With no --name the index is -1, and "index !== nameAt + 1" would then throw away the first pattern.
const patterns = argv.filter((value, index) => (nameAt < 0 || (index !== nameAt && index !== nameAt + 1)) && !value.startsWith("-"));
// A failure that only appears under parallelism, or output that interleaves into nonsense: --serial reads in order.
const concurrency = argv.includes("--serial") ? "1" : process.env.SPARK_TEST_CONCURRENCY || "4";

const all = readdirSync(new URL("../tests/", import.meta.url)).filter(file => file.endsWith(".test.mjs"));
const chosen = patterns.length ? all.filter(file => patterns.some(pattern => file.toLowerCase().includes(pattern.toLowerCase()))) : all;

if (!chosen.length) {
  console.error(`No test file matches ${patterns.map(pattern => `"${pattern}"`).join(" or ")}.\n\nAvailable:\n  ${all.join("\n  ")}`);
  process.exit(1);
}
if (chosen.length < all.length) console.log(`  ${chosen.length} of ${all.length} test files: ${chosen.join(", ")}\n`);

const child = spawn(process.execPath, ["--experimental-strip-types", "--import", "./tests/register.mjs", "--test", `--test-concurrency=${concurrency}`,
  ...(namePattern ? [`--test-name-pattern=${namePattern}`] : []), ...chosen.map(file => `tests/${file}`)], { stdio: "inherit", windowsHide: true,
  // A test that opens the database before its own setup must not write into data/spark-chat.db.
  // SPARK_MCP_HIDDEN=* keeps the built-in MCP servers (lib/mcpBuiltIn.ts) out of the fixtures' profile, for the same
  // reason as the presets: they pin the prompt head and the registry. tests/mcp-built-in.test.mjs clears it.
  env: { ...process.env, SPARK_CHAT_DB: process.env.SPARK_CHAT_DB ?? ":memory:", SPARK_DEFAULT_TEAM: process.env.SPARK_DEFAULT_TEAM ?? "presets",
    SPARK_MCP_HIDDEN: process.env.SPARK_MCP_HIDDEN ?? "*" } });
child.on("exit", code => process.exit(code ?? 1));
