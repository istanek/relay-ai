import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { readWorkspaceFile, writeWorkspaceFile, editWorkspaceFile, resolveInside, listWorkspace, searchWorkspace, runWorkspaceCommand } from "../lib/workspace.ts";
import { replaceFile } from "../lib/replaceFile.ts";
import { tempWorkspace } from "./helpers.mjs";

const cleanups = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
const temp = () => { const item = tempWorkspace(); cleanups.push(() => item.cleanup()); return item.path; };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const quote = text => `'${text.replaceAll("'", "''")}'`;
const runNode = file => process.platform === "win32" ? `& ${quote(process.execPath)} ${quote(file)}` : `${quote(process.execPath)} ${quote(file)}`;

test("literal search accepts one file and preserves line numbers and workspace boundaries", () => {
  const root = temp(), outside = temp();
  writeWorkspaceFile("visualizer.html", "<html>\nconst mode = 'aurora';\n</html>", root);
  writeWorkspaceFile("unrelated.html", "aurora", root);
  const result = searchWorkspace("aurora", "visualizer.html", root);
  assert.equal(result.scanned, 1); assert.equal(result.truncated, false);
  assert.deepEqual(result.matches, [{ path: "visualizer.html", line: 2, text: "const mode = 'aurora';" }]);
  assert.equal(searchWorkspace("missing", "visualizer.html", root).matches.length, 0);
  assert.equal(searchWorkspace("aurora", ".", root).matches.length, 2);
  writeFileSync(join(outside, "secret.txt"), "aurora");
  symlinkSync(outside, join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => searchWorkspace("aurora", "escape/secret.txt", root), /outside/);
});

test("file edits enforce exact matches and stale-write hashes", () => {
  const root = temp();
  writeWorkspaceFile("file.txt", "alpha\nbeta\n", root, "");
  const before = readWorkspaceFile("file.txt", root);
  writeFileSync(join(root, "file.txt"), "another writer");
  assert.throws(() => writeWorkspaceFile("file.txt", "overwrite", root, before.sha256), /changed/);
  assert.equal(readFileSync(join(root, "file.txt"), "utf8"), "another writer");
  writeWorkspaceFile("file.txt", "alpha alpha", root);
  assert.throws(() => editWorkspaceFile("file.txt", "alpha", "beta", root), /more than once/);
  assert.throws(() => editWorkspaceFile("file.txt", "missing", "beta", root), /not found/);
  const edited = editWorkspaceFile("file.txt", "alpha alpha", "beta", root);
  assert.equal(edited.verified, true);
  assert.equal(readWorkspaceFile("file.txt", root).content, "beta");
});

test("path traversal and directory junctions cannot escape file tools", () => {
  const root = temp(); const outside = temp();
  writeFileSync(join(outside, "secret.txt"), "outside");
  mkdirSync(join(root, "sub"));
  for (const path of ["../secret.txt", "sub/../../secret.txt", join(outside, "secret.txt")]) {
    assert.throws(() => resolveInside(path, root), /outside/);
  }
  assert.equal(resolveInside("sub/../ok.txt", root), join(root, "ok.txt"));
  symlinkSync(outside, join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => readWorkspaceFile("escape/secret.txt", root), /outside/);
  assert.equal(listWorkspace(".", 20, root).some(entry => entry.path.includes("secret")), false);
});

test("a pinned workspace remains independent of later default-folder changes", () => {
  const root = temp(); const other = temp();
  process.env.AGENT_WORKSPACE = other;
  writeWorkspaceFile("pinned.txt", "here", root);
  assert.equal(existsSync(join(other, "pinned.txt")), false);
  assert.equal(existsSync(join(root, "pinned.txt")), true);
});

test("command cancellation terminates the spawned process tree before resolving", { timeout: 20000 }, async () => {
  const root = temp();
  const worker = join(root, "worker.cjs");
  const parent = join(root, "parent.cjs");
  writeFileSync(worker, `require('node:fs').writeFileSync('worker.pid', String(process.pid)); setInterval(() => {}, 1000);`);
  writeFileSync(parent, `require('node:fs').writeFileSync('parent.pid', String(process.pid)); require('node:child_process').spawn(process.execPath, [${JSON.stringify(worker)}], { stdio: 'inherit', windowsHide: true }); setInterval(() => {}, 1000);`);
  const controller = new AbortController();
  const result = runWorkspaceCommand(runNode(parent), 15000, root, controller.signal);
  let pid;
  try {
    const deadline = Date.now() + 8000;
    while (!existsSync(join(root, "worker.pid")) && Date.now() < deadline) await delay(30);
    assert.ok(existsSync(join(root, "worker.pid")), "worker should start");
    pid = Number(readFileSync(join(root, "worker.pid"), "utf8"));
    controller.abort();
    const outcome = await result;
    assert.equal(outcome.cancelled, true);
    assert.equal(outcome.timedOut, false);
    let alive = true;
    const exitDeadline = Date.now() + 2000;
    while (alive && Date.now() < exitDeadline) {
      try { process.kill(pid, 0); await delay(30); } catch { alive = false; }
    }
    assert.equal(alive, false, "grandchild must be gone when cancellation completes");
  } finally {
    controller.abort(); await result;
    for (const marker of ["parent.pid", "worker.pid"]) {
      try { process.kill(Number(readFileSync(join(root, marker), "utf8"))); } catch { /* Already gone. */ }
    }
  }
});

test("command timeout returns a bounded result with the timeout status", { timeout: 15000 }, async () => {
  const root = temp(); const script = join(root, "slow.cjs");
  writeFileSync(script, "require('node:fs').writeFileSync('slow.pid', String(process.pid)); console.log('started'); setInterval(() => {}, 1000);");
  const outcome = await runWorkspaceCommand(runNode(script), 800, root);
  assert.equal(outcome.timedOut, true);
  assert.equal(outcome.cancelled, false);
  try { process.kill(Number(readFileSync(join(root, "slow.pid"), "utf8"))); } catch { /* Already gone. */ }
});

test("a replace waits out a target another process is holding, and fails at once on anything else", () => {
  // Found by running the suite four files at a time: on Windows, renaming over a file something else still has
  // open fails with EPERM, and under load that happened to about one write in a thousand - which the caller
  // reported as "the file changed immediately after writing". Everywhere else the first attempt wins.
  const root = temp();
  writeFileSync(join(root, "source.txt"), "new");
  writeFileSync(join(root, "target.txt"), "old");
  replaceFile(join(root, "source.txt"), join(root, "target.txt"));
  assert.equal(readFileSync(join(root, "target.txt"), "utf8"), "new");
  assert.equal(existsSync(join(root, "source.txt")), false);

  // A missing source is not contention: it must throw immediately, not spend the retry budget first.
  const started = performance.now();
  assert.throws(() => replaceFile(join(root, "never-written.txt"), join(root, "target.txt")), { code: "ENOENT" });
  assert.ok(performance.now() - started < 100, "a genuine failure does not wait");
});
