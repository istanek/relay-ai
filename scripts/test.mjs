/**
 * The test suite. All of it by default; a part of it when you say which part.
 *
 *   npm test                     every file
 *   npm test obsidian            every file whose name contains "obsidian"
 *   npm test bot chat            either of them
 *   npm test -- --name "CLIXML"  one test, by its name, across every file
 *   npm test obsidian --name export   both at once
 *   npm test -- --serial       one file at a time, for a confusing failure
 *   npm test -- --electron-node   on the Node inside Electron, which is what users run
 *
 * Four files run at a time, each in its own process with its own in-memory database and its own
 * temporary workspace: about 100 seconds for the whole suite instead of about 320. SPARK_TEST_CONCURRENCY
 * sets a different number. Running them one at a time was never a requirement - the shared database the
 * old comment here blamed is per-process - and the one thing parallelism did break was a real bug on
 * Windows, where renaming over a file another process still had open failed (lib/platform/replaceFile.ts).
 *
 * The app's server runs on Electron's Node (24.21 in Electron 44.4), the suite on whatever `node` is installed
 * (22 on this machine). They differ where it matters: on 24, fs.rmSync({ recursive }) deletes what a junction
 * inside the tree points to (found 21 Oct 2026). --electron-node runs the files with Electron's binary as Node
 * (ELECTRON_RUN_AS_NODE), which every child process a test spawns from process.execPath inherits.
 */
import { readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const argv = process.argv.slice(2);
const electronNode = argv.includes("--electron-node");
// The electron package's main export is the path of its binary.
const runtime = electronNode ? createRequire(import.meta.url)("electron") : process.execPath;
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

if (electronNode) console.log(`  on Electron's Node: ${runtime}\n`);

const child = spawn(runtime, ["--experimental-strip-types", "--import", "./tests/register.mjs", "--test", `--test-concurrency=${concurrency}`,
  ...(namePattern ? [`--test-name-pattern=${namePattern}`] : []), ...chosen.map(file => `tests/${file}`)], { stdio: "inherit", windowsHide: true,
  // A test that opens the database before its own setup must not write into data/spark-chat.db.
  // SPARK_MCP_HIDDEN=* keeps the built-in MCP servers (lib/integrations/mcpBuiltIn.ts) out of the fixtures' profile, for the same
  // reason as the presets: they pin the prompt head and the registry. tests/mcp-built-in.test.mjs clears it.
  // AGENT_NOBODY_ANSWERS is not handed on from the shell: with it the tests of approval cards would get refusals. A test of it sets it itself.
  env: { ...process.env, AGENT_NOBODY_ANSWERS: "", SPARK_CHAT_DB: process.env.SPARK_CHAT_DB ?? ":memory:", SPARK_DEFAULT_TEAM: process.env.SPARK_DEFAULT_TEAM ?? "presets",
    SPARK_TEST_NODE: process.env.SPARK_TEST_NODE || process.execPath,
    SPARK_MCP_HIDDEN: process.env.SPARK_MCP_HIDDEN ?? "*", ...(electronNode ? { ELECTRON_RUN_AS_NODE: "1" } : {}) } });
child.on("exit", code => process.exit(code ?? 1));
