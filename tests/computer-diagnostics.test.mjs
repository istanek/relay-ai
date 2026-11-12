import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join, parse, relative } from "node:path";
import { computerFiles, computerInfo } from "../lib/integrations/computerDiagnostics.ts";
import { validateComputerAccess } from "../lib/team/fixerBot.ts";
import { tempWorkspace } from "./helpers.mjs";

const cleanups = [];
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });
const temp = () => { const item = tempWorkspace(); cleanups.push(() => item.cleanup()); return realpathSync(item.path); };
const access = root => ({ commands: "disabled", readFolders: [root] });

test("a granted drive root reads and lists only the requested isolated fixture", () => {
  const fixture = temp(), root = parse(fixture).root;
  const file = join(fixture, "diagnostic.txt");
  writeFileSync(file, "fixture on a granted drive");
  const granted = validateComputerAccess(access(root));
  assert.equal(granted.readFolders[0], realpathSync(root));
  const path = relative(root, file);
  assert.equal(computerFiles({ folder: 0, action: "read", path }, granted).content, "fixture on a granted drive");
  const listing = computerFiles({ folder: 0, action: "list", path: relative(root, fixture) }, granted);
  assert.deepEqual(listing.entries.map(entry => entry.path), [path]);
  assert.throws(() => computerFiles({ folder: 0, action: "read", path: file }, granted), /relative path/);
  assert.throws(() => computerFiles({ folder: 0, action: "read", path: "../diagnostic.txt" }, granted), /relative path/);
});

test("computer diagnostics exposes fixed facts and executable presence without machine identity or secrets", () => {
  const original = process.env.FIXER_DIAGNOSTICS_SECRET;
  process.env.FIXER_DIAGNOSTICS_SECRET = "must-not-appear-in-diagnostics";
  try {
    const result = computerInfo();
    assert.equal(result.system.platform, process.platform);
    assert.equal(result.system.processArchitecture, process.arch);
    assert.ok(result.memory.totalBytes > 0);
    assert.ok(result.cpu.logicalProcessors > 0);
    assert.deepEqual(Object.keys(result).sort(), ["cpu", "memory", "note", "runtimes", "system"]);
    assert.deepEqual(result.runtimes.map(item => item.runtime), ["node", "python", "git", "powershell", "winget", "dotnet"]);
    for (const runtime of result.runtimes) {
      assert.equal(runtime.versionChecked, false);
      assert.equal(runtime.executableFound, runtime.locations.length > 0);
      assert.ok(runtime.locations.every(location => ["PATH", "agent-managed runtime", "standard installation location"].includes(location)));
    }
    assert.doesNotMatch(JSON.stringify(result), /must-not-appear-in-diagnostics|FIXER_DIAGNOSTICS_SECRET/);
  } finally {
    if (original === undefined) delete process.env.FIXER_DIAGNOSTICS_SECRET;
    else process.env.FIXER_DIAGNOSTICS_SECRET = original;
  }
});

test("granted folders expose only a shallow list and bounded text reads", () => {
  const root = temp();
  mkdirSync(join(root, "logs"));
  writeFileSync(join(root, "logs", "install.log"), Array.from({ length: 250 }, (_, i) => `line ${i + 1}`).join("\n"));
  const listing = computerFiles({ folder: 0, action: "list" }, access(root));
  assert.deepEqual(listing.entries.map(item => item.path), ["logs"]);
  assert.equal(listing.limitReached, false);
  const first = computerFiles({ folder: 0, action: "read", path: "logs/install.log" }, access(root));
  assert.equal(first.startLine, 1);
  assert.equal(first.totalLines, 250);
  assert.equal(first.truncated, true);
  assert.equal(first.content.split("\n").length, 200);
  const last = computerFiles({ folder: 0, action: "read", path: "logs/install.log", start_line: 201, end_line: 250 }, access(root));
  assert.equal(last.content, Array.from({ length: 50 }, (_, i) => `line ${201 + i}`).join("\n"));
  assert.equal(readFileSync(join(root, "logs", "install.log"), "utf8").split("\n").length, 250);
});

test("computer file access rejects missing grants, invalid folder IDs and write actions", () => {
  const root = temp();
  for (const folder of [-1, 0.5, 1, "0", NaN]) {
    assert.throws(() => computerFiles({ folder, action: "list" }, access(root)), /folder ID/);
  }
  assert.throws(() => computerFiles({ folder: 0, action: "list" }, { commands: "ask", readFolders: [] }), /folder ID/);
  assert.throws(() => computerFiles({ folder: 0, action: "write", path: "new.txt" }, access(root)), /only list or read/);
  assert.equal(existsSync(join(root, "new.txt")), false);
});

test("relative path rules reject escapes, Windows drive-relative paths and alternate streams", () => {
  const root = temp();
  for (const path of ["../secret", "logs/../secret", "logs\\..\\secret", "/etc/passwd", "C:\\secret", "C:secret", "\\\\server\\share", "\\rooted", "file:stream", "", "\0"]) {
    assert.throws(() => computerFiles({ folder: 0, action: "read", path }, access(root)), /relative path/);
  }
});

test("junctions cannot escape a grant and are excluded from listings", () => {
  const root = temp(), outside = temp();
  writeFileSync(join(outside, "secret.txt"), "not authorized");
  symlinkSync(outside, join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => computerFiles({ folder: 0, action: "read", path: "escape/secret.txt" }, access(root)), /outside/);
  assert.throws(() => computerFiles({ folder: 0, action: "list", path: "escape" }, access(root)), /outside/);
  assert.deepEqual(computerFiles({ folder: 0, action: "list" }, access(root)).entries, []);
});

test("a missing or replaced grant is refused without creating its directory", () => {
  const parent = temp(), outside = temp(), root = join(parent, "granted");
  mkdirSync(root);
  const grant = access(realpathSync(root));
  renameSync(root, join(parent, "original"));
  assert.throws(() => computerFiles({ folder: 0, action: "list" }, grant), /missing or was replaced/);
  assert.equal(existsSync(root), false);
  symlinkSync(outside, root, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => computerFiles({ folder: 0, action: "list" }, grant), /missing or was replaced/);
});

test("file reads reject excessive ranges, oversized files and binary input", () => {
  const root = temp();
  writeFileSync(join(root, "small.txt"), "ok");
  for (const [start_line, end_line] of [[0, 1], [2, 1], [1, 401], [1.5, 5], [1, Infinity]]) {
    assert.throws(() => computerFiles({ folder: 0, action: "read", path: "small.txt", start_line, end_line }, access(root)), /at most 400/);
  }
  writeFileSync(join(root, "big.log"), Buffer.alloc(2 * 1024 * 1024 + 1, 65));
  writeFileSync(join(root, "binary.bin"), Buffer.from([65, 0, 66]));
  assert.throws(() => computerFiles({ folder: 0, action: "read", path: "big.log" }, access(root)), /2 MiB/);
  assert.throws(() => computerFiles({ folder: 0, action: "read", path: "binary.bin" }, access(root)), /binary/);
});
