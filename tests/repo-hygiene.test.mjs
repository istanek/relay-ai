import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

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
