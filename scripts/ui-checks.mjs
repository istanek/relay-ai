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
 * SUITE is the group that passed together in the last full run (docs/reports/NEXT-ROUND.md, 2026-10-10: 48 of 50; the two
 * red ones need a packaged EXE or a real configuration, and ui-packaged-live-code "passed" by doing nothing without
 * --run, so all three are in ELSEWHERE). BY_NAME holds a check that has passed on its own but not yet in a group run:
 * name it to run it, and move it to SUITE once a group run is green. The sixteen that were there passed as a group on
 * the release stages of 44be5d9 and 054f426 (docs/reports/UI-CHECKS-2026-11-12.md) and moved on 2026-11-13.
 * ELSEWHERE needs something this command cannot supply. tests/ui-checks.test.mjs fails when a new ui-*.mjs is in
 * none of the three.
 *
 * Output goes to tests/.tmp/ui-checks/<name>.log, with summary.json beside it. Exit code 1 if any check failed.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SUITE = [
  "agent-browser", "artifacts", "attachment-files", "autonomy", "black-theme", "bot-icon", "bot-transfer",
  "bots-cron", "browser", "chat-search", "chrome-tab", "code-review", "coding-browser", "coding-orchestration",
  "command-environment", "connection-advanced", "conversation-reset", "copy-search", "default-team",
  "delegated-routing", "design", "desktop-feedback", "diagnostics-tools", "dictation", "file-changes", "fixer",
  "google-accounts", "handoff-views", "http-perimeter", "jev-review", "jev-usage", "keys-at-rest", "light-wallpaper",
  "local-launcher", "local-model-connection", "local-models-page", "local-startup-preference", "mcp-setup",
  "model-fit", "model-images", "model-picker", "model-reasoning", "ollama-search", "output-budget",
  "portable-lifecycle", "read-aloud", "real-local", "reasoning-setting", "routing-confirmation", "run-activity",
  "schedule-task", "scroll-perf", "session", "settings-footer", "settings-transfer", "smoke", "splash", "start-failure",
  "startup-perf", "steering", "stick-to-bottom", "tailscale", "task-allowed-commands", "team-view-default", "tool-robustness",
  "workspace-recovery",
];
export const BY_NAME = ["agents-page", "quit-unsaved", "restart-continue"];
export const ELSEWHERE = {
  "local-inference": "actual loaded local model, two real chats and queued Stop against an explicit frozen stage; no provider fixtures",
  "team-assignment-replay": "replays an explicitly selected recorded failed assignment family in actual Electron using an isolated stage and profile; no model calls",
  "task-view-consolidation": "actual Electron task phases, durable queue reload and HTML delivery against an explicit frozen release stage; isolated fixture provider and seeded family metadata",
  "jev-revision-recorded": "requires explicit opt-in to read one installed recorded run and an isolated production stage; no provider calls",
  "unlimited-settings": "actual Settings controls, explicit no-limit opt-in and persisted reload against an isolated release stage; no model calls",
  "architecture-integration": "actual main/Fixer, SQLite, shell/MCP outputs and settings CAS against an explicit frozen release stage; no model calls",
  "packaged": "drives an installed or unpacked EXE: node scripts/ui-packaged.mjs <exe>",
  "packaged-live-code": "drives a packaged EXE against a live endpoint: --run --exe <exe>",
  "real-services": "needs an authorised SPARK_REAL_CONFIG",
  "portable-app-export": "needs the main app EXE (SPARK_UI_MAIN_EXE)",
  "portable-connection": "needs --source and --portable-bundle folders",
  "portable-fixer": "needs a prepared portable Fixer folder",
  "portable-uninstall": "answers a native Windows dialog",
  "preview-launcher": "takes a source folder and a build as arguments",
  "chrome-browser-pairing": "runs against an isolated release stage given as its argument",
  "chrome-primary": "uses a prepared release stage and fresh native Chrome profile; enumerates native sources without capturing",
  "screen-controls": "actual main/Fixer direct screen toolbar and native picker against an explicit release stage; no model or capture",
  "delete-last-chat": "runs an actual Electron deletion regression against an explicit baseline or fixed release stage",
  "delete-cancelled-image": "replays sanitized cancellation metadata through actual Electron deletion APIs against an explicit release stage",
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

/**
 * A check and everything it started. child.kill() ended the node wrapper; on Windows libuv's job object takes the
 * processes Node started directly with it, but not what those start through a shell or launcher (ui-local-launcher's
 * .cmd, the portable checks' PowerShell), which kept ports, profiles and build folders through the rest of the run
 * and after it (review of item 24, 21 Oct 2026). On other systems the check leads its own process group.
 */
function killTree(child) {
  if (!child.pid) return;
  if (process.platform === "win32") {
    const taskkill = spawnSync(join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    if (taskkill.status !== 0) child.kill();
  } else {
    try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
  }
}

/** Runs each check in turn; one failing does not stop the rest. Resolves to the per-check results. */
export async function runChecks({ checks, root: base = root, env, timeoutMs = 15 * 60 * 1000, closeGraceMs = 10_000, out = join(base, "tests", ".tmp", "ui-checks"), log = console.log }) {
  mkdirSync(out, { recursive: true });
  const results = [];
  for (const name of checks) {
    const started = Date.now(), file = join(out, `${name}.log`);
    let output = "";
    const detached = process.platform !== "win32";
    const child = spawn(process.execPath, [join(base, "scripts", `ui-${name}.mjs`)], { cwd: base, env, windowsHide: true, detached, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", chunk => { output += chunk; }); child.stderr.on("data", chunk => { output += chunk; });
    // In its own process group the check no longer hears the terminal's Ctrl+C, so it is passed on.
    const interrupted = () => { killTree(child); process.exit(130); };
    if (detached) process.once("SIGINT", interrupted);
    // Listened for from the start: when the pipes are already drained, 'close' comes in the same tick as 'exit'.
    const closed = new Promise(done => child.on("close", () => done(true)));
    // A check that hangs on a window that never opened would otherwise hold the whole run.
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    const code = await new Promise(done => { child.on("error", () => done(-1)); child.on("exit", status => done(status ?? -1)); });
    clearTimeout(timer);
    // The pipes can still hold output at 'exit', and the last of it is a failing check's assertion and stack. A
    // process the check left running holds them open, so the wait is bounded and the log says so.
    let grace;
    const drained = await Promise.race([closed, new Promise(done => { grace = setTimeout(() => done(false), closeGraceMs); })]);
    clearTimeout(grace);
    if (detached) process.off("SIGINT", interrupted);
    if (!drained) output += `\n[ui-checks] output was still open ${closeGraceMs / 1000} s after ui-${name} exited: something it started is still running.\n`;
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
  // AGENT_NOBODY_ANSWERS is not handed on from the shell, as scripts/test.mjs does not: with it the app refuses the cards these checks answer.
  const env = { ...process.env, AGENT_NOBODY_ANSWERS: "", SPARK_BUILD_DIR: buildDir, SPARK_PLAYWRIGHT_MODULE: playwright };
  const results = await runChecks({ checks, env, timeoutMs });
  const failed = results.filter(result => !result.passed);
  writeFileSync(join(root, "tests", ".tmp", "ui-checks", "summary.json"), JSON.stringify({ buildDir, buildId, at: new Date().toISOString(), results }, null, 2));
  console.log(`\n${results.length - failed.length} of ${results.length} passed.${failed.length ? ` Failed: ${failed.map(result => result.name).join(", ")}` : ""}`);
  process.exitCode = failed.length ? 1 : 0;
}
