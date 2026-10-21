import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isAbsolute, join } from "node:path";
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

// `source` from `from` to `end` split at its top-level commas: the entries of an object literal or the arguments of a
// call, each without the comments in front of it.
function topLevel(source, from, end) {
  const parts = [], part = text => text.replace(/^(?:\s*(?:\/\/[^\n]*|\/\*[\s\S]*?\*\/))*/, "").trim();
  for (let at = from, skip; at < end; at++) {
    const char = source[at];
    if ("\"'`([{".includes(char)) at = closing(source, at);
    else if ((skip = commentEnd(source, at)) >= 0) at = skip;
    else if (char === ",") { parts.push(part(source.slice(from, at))); from = at + 1; }
  }
  parts.push(part(source.slice(from, end)));
  return parts.filter(Boolean);
}

/** Every `_electron.launch({ ... })` in `source`: its line, how deeply that line is indented, and the top-level entries
 * of its options object. */
function electronLaunches(source) {
  const launches = [];
  for (const match of source.matchAll(/_electron\.launch\(\s*/g)) {
    const open = match.index + match[0].length, before = source.slice(0, match.index);
    const line = before.split("\n").length, indent = /^[ \t]*/.exec(before.slice(before.lastIndexOf("\n") + 1))[0].length;
    launches.push({ line, indent, entries: source[open] === "{" ? topLevel(source, open + 1, closing(source, open)) : null });
  }
  return launches;
}

/** What `source` assigns to `name`: `name = value`, or also `name: value` and `x.name = value` for a `property`. With an
 * `indent`, only on lines indented no deeper than that: a deeper line is in a block the launch is not in, like the
 * `let output = ''` inside a helper of ui-native-window-scroll. */
function assignments(source, name, { indent = Infinity, property = false } = {}) {
  const values = [];
  const pattern = new RegExp(`(?<![\\w$${property ? "" : "."}])${name}\\s*(?:=(?![=>])${property ? "|:" : ""})\\s*`, "g");
  for (const match of source.matchAll(pattern)) {
    if (/^[ \t]*/.exec(source.slice(source.lastIndexOf("\n", match.index) + 1))[0].length > indent) continue;
    const from = match.index + match[0].length;
    let at = from;
    try { for (; at < source.length && !",;\n)]}".includes(source[at]); at++) if ("\"'`([{".includes(source[at])) at = closing(source, at); }
    catch { at = source.length; } // A regular expression with a quote in it: whatever this is, it is no run folder.
    values.push(source.slice(from, at).trim());
  }
  return values;
}

// The text of a string or template literal, or undefined for anything else.
const literal = text => /^(["'`])([\s\S]*)\1$/.exec(text)?.[2];

/** Whether `value`, a cwd or part of one, is a folder of the check's own run: a tempWorkspace() or mkdtempSync() folder,
 * one under the repository's tests/.tmp, a folder inside one of those, or a profile the check sets to one. Everything
 * else fails, whatever it is: the repository root in any spelling (`root`, `join(root)`, `${root}`, process.cwd()), a
 * folder of the repository, a build stage under .release, undefined, or an environment variable that may not be set. */
function runFolder(source, value, indent, seen = new Set()) {
  // A name counts when every assignment the launch can see gives it a run folder.
  const named = (name, test) => {
    if (seen.has(name)) return false;
    const values = assignments(source, name, { indent });
    return values.length > 0 && values.every(test);
  };
  const inner = text => runFolder(source, text, indent, new Set([...seen, value]));
  const climbs = part => /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(literal(part) ?? "");
  // "tests/.tmp/x" from the root the checks run in, or join(root, "tests/.tmp", x): never .tmp itself, and no "..".
  const scratch = parts => !parts.some(climbs) && /^tests\/\.tmp\/[^/]/.test(parts.map(part => literal(part) ?? "*").join("/").replaceAll("\\", "/"));
  let match;
  if (scratch([value])) return true;
  if ((match = /^(\w+)\.path$/.exec(value))) return named(match[1], text => /^(?:await\s+)?tempWorkspace\(\)$/.test(text));
  // ui-portable-app-export starts the app the way its Start menu shortcut does, from the working folder the shortcut
  // names: the portable install it unpacked into its own mkdtemp folder, which the check asserts before the launch.
  if (/^\w+\.shortcut\.workingDirectory$/.test(value)) return true;
  if (/^\w+$/.test(value)) return named(value, inner);
  const call = /^(?:path\.)?(\w+)\(/.exec(value);
  if (!call || closing(value, call[0].length - 1) !== value.length - 1) return false;
  if (call[1] === "mkdtempSync") return true;
  const args = topLevel(value, call[0].length, value.length - 1);
  // launchFolder throws when the profile variable is unset, rather than handing Electron no cwd.
  if (call[1] === "launchFolder" && (match = /^\w+\.(SPARK_(?:CHAT|UI)_PROFILE)$/.exec(args[0] ?? ""))) {
    const values = assignments(source, match[1], { property: true });
    return values.length > 0 && values.every(inner);
  }
  if (call[1] === "launchFolder") return args.length === 1 && inner(args[0]);
  if (!["join", "resolve"].includes(call[1]) || !args.length || args.some(climbs)) return false;
  return scratch(args[0] === "root" ? args.slice(1) : args) || inner(args[0]);
}

/** Why a launch would not start Electron in a folder of the check's own run, or "" when it does. */
function launchFolderProblem(source, { indent, entries }) {
  if (!entries) return "its options are not an object literal, so its cwd cannot be checked";
  const cwd = entries.find(entry => /^cwd\b\s*(?::|$)/.test(entry));
  if (!cwd) return "no cwd: Electron would start in whatever folder the check was run from, the repository root";
  const value = cwd.replace(/^cwd\s*:?\s*/, "") || "cwd";
  if (runFolder(source, value, indent)) return "";
  return `cwd ${value} is not a folder of the check's own run: pass launchFolder() a tempWorkspace, mkdtemp, tests/.tmp or profile folder`;
}

test("every Electron a check launches starts in that run's own folder, never the repository root", () => {
  // Sandboxed Chromium writes per-user data under its working folder. scripts/ui-shell.cjs moves into its profile
  // folder once it runs, but 66 launches still started Electron in the repository root (62 with no cwd, 4 with
  // `cwd: root`) and 3 in a staged build (audit 2026-10-21, item 39). Each now passes a folder of its own run, and
  // the scan accepts nothing else, rather than failing only the spellings of the root it knows.
  const scan = folder => readdirSync(join(root, folder), { withFileTypes: true }).flatMap(entry => {
    const path = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === ".tmp" || entry.name === "node_modules" ? [] : scan(path);
    return /\.(?:mjs|cjs|js)$/.test(entry.name) ? [path] : [];
  });
  const problems = [], launching = new Set();
  // This file is left out: the tests below feed the scan launches that are wrong on purpose.
  for (const file of [...scan("scripts"), ...scan("tests")].filter(file => file !== "tests/repo-hygiene.test.mjs")) {
    const source = read(file);
    for (const launch of electronLaunches(source)) {
      launching.add(file);
      const problem = launchFolderProblem(source, launch);
      if (problem) problems.push(`${file}:${launch.line}: ${problem}`);
    }
  }
  assert.ok(launching.has("scripts/ui-smoke.mjs") && launching.has("tests/ui-focused-chat.mjs"), "the scan finds the UI checks");
  assert.deepEqual(problems, []);
});

test("the launch scan reads the options object itself, not a cwd nested in it or a bracket in a string", () => {
  const prelude = 'const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();\n';
  const problem = text => launchFolderProblem(prelude + text, electronLaunches(prelude + text)[0]);
  assert.match(problem('_electron.launch({ args: [")", "}"], env: { cwd: "x" } });'), /no cwd/);
  assert.match(problem("_electron.launch({ args: [`${a(')')}`], // cwd: x,\n env });"), /no cwd/);
  assert.match(problem("_electron.launch(options);"), /not an object literal/);
  assert.equal(problem('_electron.launch({ args: [join(root, "a.cjs")], cwd: launchFolder(join(temp.path, "profile")), env });'), "");
  assert.equal(problem("const output = join(root, 'tests/.tmp', `ui-x-${Date.now()}`);\n_electron.launch({ args: [main],\n  // The run's own folder, not the root.\n  cwd: output, env });"), "");
});

test("the launch scan accepts only a folder of the run, not whatever is not spelled like the root", () => {
  // It used to fail only `root`, the names bound like it and a build stage, so join(root), `${root}`, a tracked
  // folder, undefined or an unset variable passed while Electron still started in the repository (review of audit
  // 2026-10-21, item 39).
  const prelude = 'const root = dirname(dirname(fileURLToPath(import.meta.url))), temp = tempWorkspace();\n';
  const problem = text => launchFolderProblem(prelude + text, electronLaunches(prelude + text)[0]);
  for (const cwd of ["root", "join(root)", "path.resolve(root)", "`${root}`", 'join(root, "electron")', "process.cwd()", "resolve('.')", "undefined",
    "process.env.SPARK_CHAT_PROFILE", "launchFolder(root)", "temp", 'join(temp.path, "..", "..")', 'join(root, "tests/.tmp")', '"tests/.tmp/../.."'])
    assert.match(problem(`_electron.launch({ executablePath: e, cwd: ${cwd}, env });`), /not a folder of the check's own run/, cwd);
  const fails = text => assert.match(problem(text), /not a folder of the check's own run/, text);
  fails("const stage = resolve(process.argv[2] || '.release/x-build');\n_electron.launch({ cwd: stage, env });");
  fails('let folder = launchFolder(join(temp.path, "a"));\nfolder = root;\n_electron.launch({ cwd: folder });');
  fails("_electron.launch({ cwd: launchFolder(env.SPARK_CHAT_PROFILE), env });");
  fails('Object.assign(env, { SPARK_CHAT_PROFILE: join(temp.path, "profile") });\nenv.SPARK_CHAT_PROFILE = root;\n_electron.launch({ cwd: launchFolder(env.SPARK_CHAT_PROFILE), env });');
  const passes = text => assert.equal(problem(text), "", text);
  passes('Object.assign(env, { SPARK_CHAT_PROFILE: join(temp.path, "profile") });\n_electron.launch({ cwd: launchFolder(env.SPARK_CHAT_PROFILE), env });');
  passes('const cwd = launchFolder(join(temp.path, "a"));\n_electron.launch({ cwd, env });');
  passes('const isolated = mkdtempSync(join(tmpdir(), "x-")), mainProfile = join(isolated, "Main profile");\n_electron.launch({ cwd: mainProfile });');
  passes("const output = resolve('tests/.tmp/x');\nfunction read() {\n  let output = '';\n}\n_electron.launch({ cwd: output });");
  passes("_electron.launch({ executablePath: integration.shortcut.target, cwd: integration.shortcut.workingDirectory });");
});

test("launchFolder hands Electron a folder that exists, as an absolute path", t => {
  // Playwright spawns Electron with the cwd it is given, and a folder that does not exist yet fails the spawn.
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  // Not built with join, which would normalise it already: the resolve() in launchFolder has to.
  const wanted = `${temp.path}/profile/../profile`;
  const folder = launchFolder(wanted);
  assert.equal(folder, join(temp.path, "profile"));
  assert.ok(isAbsolute(folder) && statSync(folder).isDirectory());
  assert.equal(launchFolder(wanted), folder, "a second launch from the same run reuses it");
});
