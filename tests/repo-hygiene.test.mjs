import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isAbsolute, join, resolve } from "node:path";
import { launchFolder, tempWorkspace } from "./helpers.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("no Windows shortcut is tracked, and none can be added by accident", t => {
  // previews.lnk (c0ea9b0) carried a local path and host name into GitLab (audit 2026-10-21, item 39).
  assert.match(read(".gitignore"), /^\*\.lnk$/m);
  const listed = spawnSync("git", ["ls-files", "--", "*.lnk"], { cwd: root, encoding: "utf8", windowsHide: true });
  if (listed.status !== 0) return t.skip("not a git checkout (a source ZIP)");
  assert.equal(listed.stdout.trim(), "");
});

test("test browsers work from their own folders, so a sandboxed run leaves nothing in the repository root", () => {
  // Chromium that cannot reach %APPDATA% puts per-user data under its working folder: run from the root inside an
  // agent's sandbox, it left a Microsoft folder and garbage-named ones there, and in a preview stage.
  const shell = read("scripts/ui-shell.cjs");
  assert.ok(shell.indexOf("process.chdir(process.env.SPARK_UI_PROFILE)") < shell.indexOf("app.whenReady()"), "before any window or child process exists");
  assert.match(shell, /new BrowserWindow\(\{[^)]*spellcheck: false/);
  assert.match(read("scripts/check-chrome-lifecycle.mjs"), /spawn\(executablePath, \[[\s\S]*?\], \{ windowsHide: true, stdio: 'ignore', cwd: root \}\)/);
  for (const name of ["check-chrome-extension-origin.mjs", "check-chrome-watcher.mjs"]) {
    const source = read(`scripts/${name}`);
    assert.ok(source.indexOf("process.chdir(root);") > 0 && source.indexOf("process.chdir(root);") < source.indexOf("launchPersistentContext"), name);
    assert.match(source, /const executablePath = path\.resolve\(/, `${name}: a relative Chrome path still works after the chdir`);
  }
});

// The last character of a comment that starts at `at`, or -1 when none does.
function commentEnd(source, at) {
  if (source.startsWith("//", at)) { const end = source.indexOf("\n", at); return end < 0 ? source.length : end - 1; }
  if (source.startsWith("/*", at)) { const end = source.indexOf("*/", at + 2); return end < 0 ? source.length : end + 1; }
  return -1;
}

// Where a bracket or a quote that opens at `start` closes. Strings, template literals and comments are skipped, so a
// bracket, comma or quote inside one neither ends nor splits anything.
function closing(source, start) {
  const quote = source[start];
  if (quote === '"' || quote === "'" || quote === "`") {
    for (let at = start + 1; at < source.length; at++) {
      if (source[at] === "\\") at++;
      else if (source[at] === quote) return at;
      else if (quote === "`" && source.startsWith("${", at)) at = closing(source, at + 1);
    }
  } else {
    let depth = 0;
    for (let at = start, skip; at < source.length; at++) {
      const char = source[at];
      if (char === '"' || char === "'" || char === "`") at = closing(source, at);
      else if ((skip = commentEnd(source, at)) >= 0) at = skip;
      else if ("([{".includes(char)) depth++;
      else if (")]}".includes(char) && --depth === 0) return at;
    }
  }
  throw new Error(`Nothing closes what opens at ${start}.`);
}

/** Every `_electron.launch({ ... })` in `source`: its line and the top-level entries of its options object, each
 * without the comments in front of it. */
function electronLaunches(source) {
  const launches = [], entry = text => text.replace(/^(?:\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/))*/, "").trim();
  for (const match of source.matchAll(/_electron\.launch\(\s*/g)) {
    const open = match.index + match[0].length, line = source.slice(0, match.index).split("\n").length;
    if (source[open] !== "{") { launches.push({ line, entries: null }); continue; }
    const end = closing(source, open), entries = [];
    let from = open + 1;
    for (let at = from, skip; at < end; at++) {
      const char = source[at];
      if ("\"'`([{".includes(char)) at = closing(source, at);
      else if ((skip = commentEnd(source, at)) >= 0) at = skip;
      else if (char === ",") { entries.push(entry(source.slice(from, at))); from = at + 1; }
    }
    entries.push(entry(source.slice(from, end)));
    launches.push({ line, entries: entries.filter(Boolean) });
  }
  return launches;
}

/** Why a launch would start Electron in the repository root or a build stage, or "" when it does not. */
function launchFolderProblem(source, entries) {
  if (!entries) return "its options are not an object literal, so its cwd cannot be checked";
  const cwd = entries.find(entry => /^cwd\b\s*(?::|$)/.test(entry));
  if (!cwd) return "no cwd: Electron would start in whatever folder the check was run from, the repository root";
  const value = cwd.replace(/^cwd\s*:?\s*/, "") || "cwd";
  // Names this file binds to the repository (`root`, or anything computed from the script's own location or the
  // folder it runs from) or to a staged build under .release, where the audit found the same folders in a preview stage.
  const binding = /\b(\w+)\s*=\s*(?:[^;\n]*?\bimport\.meta\.url|process\.cwd\(\)|resolve\(\s*["']\.["']\s*\)|resolve\([^;\n]*?\.release\/)/g;
  const bound = new Set(["root", ...[...source.matchAll(binding)].map(match => match[1])]);
  if (bound.has(value) || /^(?:process\.cwd\(\)|resolve\(\s*(?:["']\.["'])?\s*\)|["'`]\.?["'`])$/.test(value)) return `cwd ${value} is the repository root or a build stage`;
  return "";
}

test("every Electron a check launches starts in that run's own folder, never the repository root", () => {
  // Sandboxed Chromium writes per-user data under its working folder. scripts/ui-shell.cjs moves into its profile
  // folder once it runs, but 66 launches still started Electron in the repository root (62 with no cwd, 4 with
  // `cwd: root`) and 3 in a staged build (audit 2026-10-21, item 39). Each now passes a folder of its own run.
  const scan = folder => readdirSync(join(root, folder), { withFileTypes: true }).flatMap(entry => {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === ".tmp" || entry.name === "node_modules" ? [] : scan(path);
    return /\.(?:mjs|cjs|js)$/.test(entry.name) ? [path] : [];
  });
  const problems = [], launching = new Set();
  // This file is left out: the next test feeds the scan launches that are wrong on purpose.
  for (const file of [...scan("scripts"), ...scan("tests")].filter(file => file !== "tests/repo-hygiene.test.mjs")) {
    const source = read(file);
    for (const { line, entries } of electronLaunches(source)) {
      launching.add(file);
      const problem = launchFolderProblem(source, entries);
      if (problem) problems.push(`${file}:${line}: ${problem}`);
    }
  }
  assert.ok(launching.has("scripts/ui-smoke.mjs") && launching.has("tests/ui-focused-chat.mjs"), "the scan finds the UI checks");
  assert.deepEqual(problems, []);
});

test("the launch scan reads the options object itself, not a cwd nested in it or a bracket in a string", () => {
  const prelude = 'const root = dirname(dirname(fileURLToPath(import.meta.url)));\n';
  const problem = text => launchFolderProblem(prelude + text, electronLaunches(prelude + text)[0].entries);
  assert.match(problem('_electron.launch({ args: [")", "}"], env: { cwd: "x" } });'), /no cwd/);
  assert.match(problem("_electron.launch({ args: [`${a(')')}`], // cwd: x,\n env });"), /no cwd/);
  assert.match(problem("_electron.launch({ executablePath: e, cwd: root, env });"), /repository root/);
  assert.match(problem("const stage = resolve(process.argv[2] || '.release/x-build');\n_electron.launch({ cwd: stage, env });"), /build stage/);
  assert.match(problem("const here = resolve('.');\n_electron.launch({ cwd: here });"), /repository root/);
  assert.match(problem("_electron.launch(options);"), /not an object literal/);
  assert.equal(problem('_electron.launch({ args: [join(root, "a.cjs")], cwd: launchFolder(join(temp.path, "profile")), env });'), "");
  assert.equal(problem("_electron.launch({ args: [main],\n  // The run's own folder, not the root.\n  cwd: output, env });"), "");
});

test("launchFolder hands Electron a folder that exists, as an absolute path", t => {
  // Playwright spawns Electron with the cwd it is given, and a folder that does not exist yet fails the spawn.
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const wanted = join(temp.path, "profile", "..", "profile");
  const folder = launchFolder(wanted);
  assert.equal(folder, resolve(wanted));
  assert.ok(isAbsolute(folder) && statSync(folder).isDirectory());
  assert.equal(launchFolder(wanted), folder, "a second launch from the same run reuses it");
});
