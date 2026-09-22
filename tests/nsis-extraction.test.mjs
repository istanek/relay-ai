import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { compareExtractedPayload, configureNsisCompression } from "../scripts/nsis-extraction.mjs";
import { compute7zCompressArgs } from "app-builder-lib/out/targets/archive.js";
import { tempWorkspace } from "./helpers.mjs";

test("NSIS compression overrides automatic executable filters in builder arguments", () => {
  const previous = process.env.ELECTRON_BUILDER_7Z_FILTER;
  try {
    process.env.ELECTRON_BUILDER_7Z_FILTER = "ARM";
    configureNsisCompression();
    const args = compute7zCompressArgs("7z", { solid: false, dictSize: 1 });
    assert.ok(args.includes("-mf=BCJ"));
    assert.ok(!args.includes("-mf=ARM"));
  } finally {
    if (previous === undefined) delete process.env.ELECTRON_BUILDER_7Z_FILTER;
    else process.env.ELECTRON_BUILDER_7Z_FILTER = previous;
  }
});

test("NSIS extraction audit catches missing Electron binaries outside the app manifest", () => {
  const temp = tempWorkspace();
  try {
    const expected = join(temp.path, "expected"), actual = join(temp.path, "actual");
    for (const root of [expected, actual]) {
      mkdirSync(join(root, "resources", "app"), { recursive: true });
      writeFileSync(join(root, "resources", "app", "package.json"), '{"version":"fixture"}');
    }
    writeFileSync(join(expected, "RTX SPARK AI.exe"), "executable fixture");
    writeFileSync(join(expected, "ffmpeg.dll"), "library fixture");
    assert.throws(() => compareExtractedPayload(expected, actual), /2 missing.*RTX SPARK AI.exe/);
    writeFileSync(join(actual, "RTX SPARK AI.exe"), "executable fixture");
    writeFileSync(join(actual, "ffmpeg.dll"), "corrupt library");
    assert.throws(() => compareExtractedPayload(expected, actual), /1 changed/);
    writeFileSync(join(actual, "ffmpeg.dll"), "library fixture");
    assert.deepEqual(compareExtractedPayload(expected, actual), { files: 3, sha256Matched: true });
    writeFileSync(join(actual, "unexpected.dll"), "unexpected");
    assert.throws(() => compareExtractedPayload(expected, actual), /1 unexpected/);
    rmSync(join(actual, "unexpected.dll"));
  } finally { temp.cleanup(); }
});
