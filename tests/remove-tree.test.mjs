import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join } from "node:path";
import { removeTree, removeTreeSync } from "../lib/platform/removeTree.ts";
import { tempWorkspace } from "./helpers.mjs";

/**
 * On Electron 44.4's Node (24.21) - what the installed app runs - fs.rmSync(dir, { recursive: true }) deleted the files
 * inside a junction's target, outside dir; Node 22 removed only the junction. Run this file both ways:
 *   npm test remove-tree                    (the installed node)
 *   npm test -- --electron-node remove-tree (Electron's Node; ELECTRON_RUN_AS_NODE=1 electron.exe scripts/test.mjs before that flag)
 */
const junction = process.platform === "win32" ? "junction" : "dir";

function fixture() {
  const temp = tempWorkspace(), outside = join(temp.path, "outside"), tree = join(temp.path, "tree");
  mkdirSync(outside); writeFileSync(join(outside, "keep.txt"), "not yours");
  mkdirSync(join(tree, "a", "b"), { recursive: true });
  writeFileSync(join(tree, "top.txt"), "1"); writeFileSync(join(tree, "a", "b", "deep.txt"), "2");
  // Read-only, as some extracted and cached files are: rmSync removed it, and so must this.
  writeFileSync(join(tree, "a", "readonly.txt"), "3"); chmodSync(join(tree, "a", "readonly.txt"), 0o444);
  symlinkSync(outside, join(tree, "link"), junction);
  symlinkSync(outside, join(tree, "a", "b", "nested-link"), junction);
  return { temp, outside, tree };
}

for (const [name, remove] of [["removeTreeSync", removeTreeSync], ["removeTree", removeTree]]) {
  test(`${name} removes junctions inside the tree as links and keeps what they point to`, async () => {
    const { temp, outside, tree } = fixture();
    try {
      await remove(tree, { maxRetries: 3, retryDelay: 50 });
      assert.equal(existsSync(tree), false, "the tree, links and read-only file included");
      assert.deepEqual(readdirSync(outside), ["keep.txt"]);
      assert.equal(readFileSync(join(outside, "keep.txt"), "utf8"), "not yours");
    } finally { temp.cleanup(); }
  });

  test(`${name} given a junction removes the junction, not the folder behind it`, async () => {
    const { temp, outside } = fixture(), link = join(temp.path, "root-link");
    try {
      symlinkSync(outside, link, junction);
      await remove(link);
      assert.equal(lstatSync(link, { throwIfNoEntry: false }), undefined);
      assert.equal(existsSync(join(outside, "keep.txt")), true);
    } finally { temp.cleanup(); }
  });

  test(`${name} keeps rmSync's force: a missing root is fine with it and ENOENT without it`, async () => {
    const temp = tempWorkspace();
    try {
      await remove(join(temp.path, "absent"), { force: true });
      await assert.rejects(async () => remove(join(temp.path, "absent")), { code: "ENOENT" });
      writeFileSync(join(temp.path, "file.txt"), "x");
      await remove(join(temp.path, "file.txt"));
      assert.equal(existsSync(join(temp.path, "file.txt")), false, "a file as the root is removed like rmSync removes it");
    } finally { temp.cleanup(); }
  });

  test(`${name} removes a physical ASAR blob without parsing or entering it`, async () => {
    const { temp, tree, outside } = fixture();
    try {
      writeFileSync(join(tree, "app.asar"), "physical archive bytes, deliberately not a valid archive");
      await remove(tree);
      assert.equal(existsSync(tree), false);
      assert.equal(readFileSync(join(outside, "keep.txt"), "utf8"), "not yours");
    } finally { temp.cleanup(); }
  });

  test(`${name} removes a symbolic link as a link where this account may create one`, async t => {
    const { temp, outside, tree } = fixture();
    try {
      // Windows grants symlinks only with Developer Mode or elevation; junctions need neither.
      try { symlinkSync(outside, join(tree, "dir-symlink"), "dir"); symlinkSync(join(outside, "keep.txt"), join(tree, "file-symlink"), "file"); }
      catch (error) { if (error.code === "EPERM") return t.skip("this account cannot create symbolic links"); throw error; }
      await remove(tree);
      assert.equal(existsSync(tree), false);
      assert.equal(readFileSync(join(outside, "keep.txt"), "utf8"), "not yours");
    } finally { temp.cleanup(); }
  });

  // A junction whose target is a volume path, \\?\Volume{...}\folder: lstat calls it a plain directory on Node 22 and
  // 24 alike, so a walk that trusted lstat would enter it and empty the target. Its real path gives it away.
  test(`${name} does not enter a junction that lstat reports as a directory`, { skip: process.platform !== "win32" }, async () => {
    const { temp, outside, tree } = fixture();
    try {
      const volume = execFileSync("mountvol", [outside.slice(0, 3), "/L"], { encoding: "utf8", windowsHide: true }).trim();
      const disguised = join(tree, "volume-link");
      execFileSync("cmd.exe", ["/d", "/c", "mklink", "/J", disguised, join(volume, outside.slice(3))], { windowsHide: true, stdio: "ignore" });
      assert.equal(lstatSync(disguised).isDirectory(), true, "the premise: lstat does not see the link");
      await remove(tree);
      assert.equal(existsSync(tree), false);
      assert.deepEqual(readdirSync(outside), ["keep.txt"]);
    } finally { temp.cleanup(); }
  });
}

test("a test workspace's cleanup leaves another workspace its junction points into", () => {
  const first = tempWorkspace(), second = tempWorkspace();
  try {
    writeFileSync(join(second.path, "keep.txt"), "still running");
    symlinkSync(second.path, join(first.path, "link"), junction);
    first.cleanup();
    assert.equal(existsSync(first.path), false);
    assert.equal(readFileSync(join(second.path, "keep.txt"), "utf8"), "still running");
  } finally { first.cleanup(); second.cleanup(); }
});

test("the stale-workspace sweep leaves the target of a junction inside a stale workspace", () => {
  // sweepStale runs once per process, on its first tempWorkspace(), so a fresh process on this same runtime runs it.
  const helpers = fileURLToPath(new URL("./helpers.mjs", import.meta.url)), base = fileURLToPath(new URL("./.tmp/", import.meta.url));
  const live = tempWorkspace(), stale = mkdtempSync(join(base, "spark-harness-test-"));
  try {
    writeFileSync(join(live.path, "keep.txt"), "still running");
    symlinkSync(live.path, join(stale, "link"), junction);
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000); utimesSync(stale, old, old);
    execFileSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e",
      `const { tempWorkspace } = await import(${JSON.stringify(pathToFileURL(helpers).href)}); tempWorkspace().cleanup();`], { windowsHide: true, stdio: "pipe" });
    assert.equal(existsSync(stale), false, "the stale workspace was swept");
    assert.equal(readFileSync(join(live.path, "keep.txt"), "utf8"), "still running");
  } finally { live.cleanup(); }
});

test("shipped code removes trees only through lib/platform/removeTree.ts", () => {
  // The audit of 21 Oct 2026 moved every recursive rm, rmSync and rmdir in lib/, electron/ and app/ onto removeTree.
  // One written later would pass every test on Node 22 and delete through junctions in the installed app.
  const offenders = [];
  for (const folder of ["lib", "electron", "app"]) {
    const root = fileURLToPath(new URL(`../${folder}/`, import.meta.url));
    for (const name of readdirSync(root, { recursive: true })) {
      if (!/\.(?:ts|tsx|js|mjs|cjs)$/.test(name)) continue;
      readFileSync(join(root, name), "utf8").split("\n").forEach((line, index) => {
        if (!/^\s*(?:\*|\/\/|\/\*)/.test(line) && /\b(?:rmSync|rmdirSync|rm|rmdir)\s*\([^;]*\brecursive\b/.test(line)) offenders.push(`${folder}/${name}:${index + 1}`);
      });
    }
  }
  assert.deepEqual(offenders, [], "use removeTree/removeTreeSync from lib/platform/removeTree.ts");
});
