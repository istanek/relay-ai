import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { join, parse, relative } from "node:path";
import { ensureWorkspace, readWorkspaceFile, writeWorkspaceFile, editWorkspaceFile, resolveInside, listWorkspace, searchWorkspace, runWorkspaceCommand, workspaceWeight } from "../lib/workspace.ts";
import { replaceFile } from "../lib/replaceFile.ts";
import { tempWorkspace } from "./helpers.mjs";

const cleanups = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
const temp = () => { const item = tempWorkspace(); cleanups.push(() => item.cleanup()); return item.path; };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const quote = text => `'${text.replaceAll("'", "''")}'`;
// Application commands scrub Electron runtime flags. Fixture descendants must
// use actual Node so the process-tree assertions test real OS child processes.
const nodeExecutable = process.env.SPARK_TEST_NODE || process.execPath;
assert.ok(!process.versions.electron || process.env.SPARK_TEST_NODE, "Native Electron tests need SPARK_TEST_NODE (provided by scripts/test.mjs).");
const runNode = file => process.platform === "win32" ? `& ${quote(nodeExecutable)} ${quote(file)}` : `${quote(nodeExecutable)} ${quote(file)}`;

test("an existing drive root resolves without attempting to create it", () => {
  const fixture = temp(), root = parse(fixture).root;
  const file = join(fixture, "root-grant.txt");
  writeFileSync(file, "isolated root access fixture");
  assert.equal(ensureWorkspace(root), root);
  assert.equal(resolveInside(".", root), root);
  assert.equal(resolveInside(relative(root, file), root), file);
  assert.equal(readWorkspaceFile(relative(root, file), root).content, "isolated root access fixture");
});

test("workspace initialization still creates missing directories and rejects files", () => {
  const fixture = temp(), missing = join(fixture, "new", "workspace"), file = join(fixture, "file.txt");
  assert.equal(ensureWorkspace(missing), missing);
  assert.deepEqual(listWorkspace(".", 1, missing), []);
  writeFileSync(file, "keep this file");
  assert.throws(() => ensureWorkspace(file), /not a folder/);
  assert.throws(() => ensureWorkspace(join(file, "child")));
  assert.equal(readFileSync(file, "utf8"), "keep this file");
});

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

for (const [stdio, code] of [["ignore", 0], ["inherit", 7]]) test(`Unix primary exit cleans background descendants with ${stdio} stdio`, { skip: process.platform === "win32", timeout: 15000 }, async () => {
  const root = temp(), worker = join(root, "orphan-worker.cjs"), parent = join(root, "exiting-parent.cjs");
  writeFileSync(worker, `const fs=require('node:fs'); fs.writeFileSync('worker.pid', String(process.pid));
setInterval(()=>fs.appendFileSync('heartbeat.txt','x'),25);`);
  writeFileSync(parent, `const fs=require('node:fs');
const child=require('node:child_process').spawn(process.execPath,[${JSON.stringify(worker)}],{stdio:${JSON.stringify(stdio)}}); child.unref();
const ready=setInterval(()=>{if(fs.existsSync('heartbeat.txt')){clearInterval(ready); console.log('primary finished'); process.exit(${code});}},20);`);
  try {
    const result = await runWorkspaceCommand(runNode(parent), 3000, root);
    assert.equal(result.exitCode, code, 'cleanup preserves the actual primary exit status');
    assert.equal(result.timedOut, false, 'inherited pipes must not hold the result until the timeout');
    assert.equal(result.cancelled, false); assert.equal(result.terminationError, '');
    assert.match(result.stdout, /primary finished/);
    assert.match(result.stderr, /background: true/, 'the model is told how to start a managed server');
    const pid = Number(readFileSync(join(root, 'worker.pid'), 'utf8'));
    let alive = true;
    for (const deadline = Date.now() + 2000; alive && Date.now() < deadline;) {
      try { process.kill(pid, 0); await delay(25); } catch { alive = false; }
    }
    assert.equal(alive, false, 'ordinary background descendants cannot outlive the returned command');
    const before = readFileSync(join(root, 'heartbeat.txt'), 'utf8'); await delay(100);
    assert.equal(readFileSync(join(root, 'heartbeat.txt'), 'utf8'), before);
  } finally {
    try { process.kill(Number(readFileSync(join(root, 'worker.pid'), 'utf8')), 'SIGKILL'); } catch { /* Fixture already ended. */ }
  }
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

test("a folder's weight answers where the megabytes went, without following anything out of the workspace", () => {
  // The complaint this exists for: a 24 MB generated image looks exactly like a 4 kB note in a list
  // of names, so "images/ grows without limit" is invisible until the disk is full.
  const root = temp(), outside = temp();
  writeWorkspaceFile("notes.md", "small", root);
  writeWorkspaceFile("images/big.png", "x".repeat(40000), root);
  writeWorkspaceFile("images/small.png", "x".repeat(100), root);
  writeWorkspaceFile("images/nested/deeper.png", "x".repeat(5000), root);
  const weight = workspaceWeight(".", root);
  assert.equal(weight.files, 4);
  assert.equal(weight.bytes, 5 + 40000 + 100 + 5000);
  // A folder carries its whole subtree, so a heavy one shows without being opened.
  assert.equal(weight.entries["images"] ?? weight.entries["images\\"], 45100);
  assert.equal(weight.entries["notes.md"], 5);
  assert.deepEqual(weight.largest.map(item => item.bytes), [40000, 5000, 100, 5]);
  assert.equal(weight.limited, false);

  // A junction out of the workspace is not counted: those bytes are not this folder's.
  writeFileSync(join(outside, "huge.bin"), "y".repeat(100000));
  symlinkSync(outside, join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  assert.equal(workspaceWeight(".", root).bytes, 45105);
  assert.equal(workspaceWeight("images", root).bytes, 45100);
});
