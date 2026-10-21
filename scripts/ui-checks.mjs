#!/usr/bin/env node
/**
 * The Electron UI checks, one after another against one build.
 *
 *   SPARK_BUILD_DIR=.next-check npm run test:ui          every check in SUITE
 *   npm run test:ui -- --build-dir=.next-check chat      the ones whose name contains "chat" (SUITE or BY_NAME)
 *   npm run test:ui -- --list                            what runs, what runs only by name, and what never does here
 *
 * Each check is a script in scripts/ that opens the real app on fixtures: a mock provider, an isolated profile, no
 * key. They were run by hand with SPARK_PLAYWRIGHT_MODULE pointed at a Playwright someone had installed, and since
 * Playwright was not in package.json no clean clone or CI host could repeat one (audit 2026-10-21, item 24). It is a
 * devDependency now, and this is the one command that runs them. Only Playwright's `_electron` is used, so no
 * browser download is needed.
 *
 * SUITE is the group that passed together in the last full run (docs/NEXT-ROUND.md, 2026-10-10: 48 of 50; the two
 * red ones need a packaged EXE or a real configuration, and ui-packaged-live-code "passed" by doing nothing without
 * --run, so all three are in ELSEWHERE). BY_NAME came later and passed on its
 * own, but has not been through a group run yet: name it to run it, and move it to SUITE once a group run is green.
 * ELSEWHERE needs something this command cannot supply. tests/ui-checks.test.mjs fails when a new ui-*.mjs is in
 * none of the three.
 *
 * Output goes to tests/.tmp/ui-checks/<name>.log, with summary.json beside it. Exit code 1 if any check failed.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SUITE = [
  "agent-browser", "artifacts", "attachment-files", "autonomy", "black-theme", "bot-transfer", "bots-cron", "browser",
  "code-review", "command-environment", "conversation-reset", "copy-search", "default-team", "delegated-routing", "design",
  "desktop-feedback", "diagnostics-tools", "dictation", "google-accounts", "handoff-views", "http-perimeter", "jev-review",
  "keys-at-rest", "light-wallpaper", "local-launcher", "local-model-connection", "local-models-page", "mcp-setup",
  "model-fit", "model-images", "model-picker", "model-reasoning", "ollama-search", "output-budget", "read-aloud",
  "real-local", "reasoning-setting", "run-activity", "schedule-task", "scroll-perf", "session", "settings-footer",
  "settings-transfer", "smoke", "steering", "stick-to-bottom", "tool-robustness",
];
export const BY_NAME = [
  "bot-icon", "chat-search", "chrome-tab", "coding-browser", "coding-orchestration", "file-changes", "fixer", "jev-usage",
  "local-startup-preference", "portable-lifecycle", "routing-confirmation", "splash", "startup-perf", "tailscale",
];
export const ELSEWHERE = {
  "packaged": "drives an installed or unpacked EXE: node scripts/ui-packaged.mjs <exe>",
  "packaged-live-code": "drives a packaged EXE against a live endpoint: --run --exe <exe>",
  "real-services": "needs an authorised SPARK_REAL_CONFIG",
  "portable-app-export": "needs the main app EXE (SPARK_UI_MAIN_EXE)",
  "portable-connection": "needs --source and --portable-bundle folders",
  "portable-fixer": "needs a prepared portable Fixer folder",
  "portable-uninstall": "answers a native Windows dialog",
  "preview-launcher": "takes a source folder and a build as arguments",
  "chrome-browser-pairing": "runs against an isolated release stage given as its argument",
  "shared-screen": "runs against an isolated release stage given as its argument",
  "native-window-scroll": "sends native input to its own window, only with --allow-own-window-input",
  "screen-permission": "exercises the operating system's screen-capture permission",
  "standalone-session": "a helper the other checks import, not a check",
};

const root = dirname(dirname(fileURLToPath(import.meta.url)));

/** Which checks a command line asks for. Names match by substring, as in `npm test`. */
export function select(patterns) {
  if (!patterns.length) return [...SUITE];
  const named = [...SUITE, ...BY_NAME].filter(name => patterns.some(pattern => name.includes(pattern)));
  for (const pattern of patterns) {
    const elsewhere = Object.keys(ELSEWHERE).filter(name => name.includes(pattern));
    if (!named.some(name => name.includes(pattern))) {
      throw new Error(elsewhere.length
        ? elsewhere.map(name => `ui-${name}: ${ELSEWHERE[name]}`).join("\n")
        : `No UI check matches "${pattern}". npm run test:ui -- --list shows them.`);
    }
  }
  return named;
}

/** Runs each check in turn; one failing does not stop the rest. Resolves to the per-check results. */
export async function runChecks({ checks, root: base = root, env, timeoutMs = 15 * 60 * 1000, out = join(base, "tests", ".tmp", "ui-checks"), log = console.log }) {
  mkdirSync(out, { recursive: true });
  const results = [];
  for (const name of checks) {
    const started = Date.now(), file = join(out, `${name}.log`);
    let output = "";
    const child = spawn(process.execPath, [join(base, "scripts", `ui-${name}.mjs`)], { cwd: base, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", chunk => { output += chunk; }); child.stderr.on("data", chunk => { output += chunk; });
    // A check that hangs on a window that never opened would otherwise hold the whole run.
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    const code = await new Promise(done => { child.on("error", () => done(-1)); child.on("exit", status => done(status ?? -1)); });
    clearTimeout(timer);
    writeFileSync(file, output);
    const result = { name, passed: code === 0 && !timedOut, code, ms: Date.now() - started, timedOut };
    results.push(result);
    log(`${result.passed ? "pass" : "FAIL"}  ui-${name}  ${(result.ms / 1000).toFixed(1)} s${result.timedOut ? " (timed out)" : ""}${result.passed ? "" : `  -> ${file}`}`);
  }
  return results;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes("--list")) {
    console.log(`Runs by default (${SUITE.length}):\n  ${SUITE.join("\n  ")}\n\nRuns when named (${BY_NAME.length}):\n  ${BY_NAME.join("\n  ")}\n\nNot run here:`);
    for (const [name, reason] of Object.entries(ELSEWHERE)) console.log(`  ${name}: ${reason}`);
    process.exit(0);
  }
  let checks;
  try { checks = select(args.filter(value => !value.startsWith("-"))); }
  catch (error) { console.error(error.message); process.exit(1); }
  const buildDir = args.find(value => value.startsWith("--build-dir="))?.slice("--build-dir=".length) || process.env.SPARK_BUILD_DIR;
  // Every check falls back to a build folder of its own (.next, .next-preview, .next-check...), so a run without
  // one named would test several different builds and say nothing about any of them.
  if (!buildDir || !existsSync(join(root, buildDir, "BUILD_ID"))) {
    console.error(buildDir ? `No build in ${buildDir}. Build it first: SPARK_BUILD_DIR=${buildDir} npm run build` : "Name the build to test: SPARK_BUILD_DIR=<dir> npm run test:ui, or --build-dir=<dir>.");
    process.exit(1);
  }
  const playwright = process.env.SPARK_PLAYWRIGHT_MODULE || join(root, "node_modules", "playwright", "index.mjs");
  if (!existsSync(playwright)) { console.error(`Playwright is not installed (${playwright}). npm ci installs it.`); process.exit(1); }
  const buildId = readFileSync(join(root, buildDir, "BUILD_ID"), "utf8").trim();
  console.log(`${checks.length} UI check${checks.length === 1 ? "" : "s"} against ${buildDir} (BUILD_ID ${buildId})\n`);
  const timeoutMs = Number(process.env.SPARK_UI_TIMEOUT_MS) || undefined;
  const results = await runChecks({ checks, env: { ...process.env, SPARK_BUILD_DIR: buildDir, SPARK_PLAYWRIGHT_MODULE: playwright }, timeoutMs });
  const failed = results.filter(result => !result.passed);
  writeFileSync(join(root, "tests", ".tmp", "ui-checks", "summary.json"), JSON.stringify({ buildDir, buildId, at: new Date().toISOString(), results }, null, 2));
  console.log(`\n${results.length - failed.length} of ${results.length} passed.${failed.length ? ` Failed: ${failed.map(result => result.name).join(", ")}` : ""}`);
  process.exitCode = failed.length ? 1 : 0;
}
