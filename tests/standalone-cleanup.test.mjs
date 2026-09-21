import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanStandalone } from "../scripts/standalone-cleanup.mjs";
import { tempWorkspace } from "./helpers.mjs";

test("standalone cleanup removes traced personal data while preserving source data and runtime", () => {
  const temp = tempWorkspace();
  try {
    const build = ".next-fixture", output = join(temp.path, build, "standalone");
    mkdirSync(join(temp.path, "data"), { recursive: true });
    writeFileSync(join(temp.path, "data", "spark-chat.db"), "source fixture");
    for (const folder of ["data", "dist", "docs", "tests", "lib", build, "node_modules", "public"]) {
      mkdirSync(join(output, folder), { recursive: true });
      writeFileSync(join(output, folder, "fixture"), "fixture");
    }
    for (const name of ["server.js", "package.json", ".env.local", "config.env"]) writeFileSync(join(output, name), "fixture");
    assert.equal(cleanStandalone(temp.path, build), 7);
    for (const name of ["data", "dist", "docs", "tests", "lib", ".env.local", "config.env"]) assert.equal(existsSync(join(output, name)), false, name);
    for (const name of [build, "node_modules", "public", "server.js", "package.json"]) assert.equal(existsSync(join(output, name)), true, name);
    assert.equal(readFileSync(join(temp.path, "data", "spark-chat.db"), "utf8"), "source fixture");
    assert.equal(cleanStandalone(temp.path, build), 0);
    assert.throws(() => cleanStandalone(temp.path, "../outside"), /Unexpected build directory/);
  } finally { temp.cleanup(); }
});

test("standalone cleanup rejects redirected generated folders before deleting anything", () => {
  const temp = tempWorkspace();
  try {
    const build = ".next-fixture", output = join(temp.path, build, "standalone"), source = join(temp.path, "source");
    mkdirSync(output, { recursive: true }); mkdirSync(source);
    writeFileSync(join(source, "keep.txt"), "source fixture");
    writeFileSync(join(output, ".env.fixture"), "generated fixture");
    symlinkSync(source, join(output, "data"), process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => cleanStandalone(temp.path, build), /redirected/);
    assert.equal(readFileSync(join(source, "keep.txt"), "utf8"), "source fixture");
    assert.equal(existsSync(join(output, ".env.fixture")), true);
    symlinkSync(source, join(temp.path, ".next-redirected"), process.platform === "win32" ? "junction" : "dir");
    mkdirSync(join(source, "standalone"));
    assert.throws(() => cleanStandalone(temp.path, ".next-redirected"), /redirected/);
    for (const kind of ["public", "build"]) {
      const retainedBuild = `.next-retained-${kind}`;
      const retainedOutput = join(temp.path, retainedBuild, "standalone");
      mkdirSync(retainedOutput, { recursive: true });
      const name = kind === "public" ? "public" : retainedBuild;
      symlinkSync(source, join(retainedOutput, name), process.platform === "win32" ? "junction" : "dir");
      assert.throws(() => cleanStandalone(temp.path, retainedBuild), /redirected/);
    }
  } finally { temp.cleanup(); }
});
