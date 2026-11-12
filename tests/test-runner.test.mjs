import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tempWorkspace } from "./helpers.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
// The binary's path from the package's path.txt, not require("electron"): that runs its index.js, which downloads the
// binary (over 100 MB) when path.txt is missing, as after CI's `npm ci --ignore-scripts`, and throws offline. This file
// then failed to load before the skip below was ever read (review of audit item 40, 21 Oct 2026).
const electron = (() => {
  try {
    const dir = dirname(createRequire(import.meta.url).resolve("electron/package.json"));
    return join(dir, "dist", readFileSync(join(dir, "path.txt"), "utf8").trim());
  } catch { return ""; }
})();

const describe = () => process.versions.electron ? `electron ${process.versions.electron} node ${process.versions.node}` : `node ${process.versions.node}`;

test("runtime probe", () => {
  // Read by the test below through the runner's output; harmless when the suite runs it on its own.
  console.log(`RUNTIME ${describe()}`);
});

test("--electron-node runs the test files on the Node inside Electron, which users run", { skip: !existsSync(electron) && "Electron's binary is not installed (npm ci --ignore-scripts)" }, () => {
  // The suite ran on Node 22 while the app runs on Electron's Node 24, and they disagree: on 24, fs.rmSync's
  // recursive delete follows junctions (audit 2026-10-21, item 40).
  // Without NODE_TEST_CONTEXT: inherited from this run, it makes the inner runner report to a parent instead of stdout.
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const run = (...flags) => spawnSync(process.execPath, ["scripts/test.mjs", "test-runner", "--name", "runtime probe", ...flags],
    { cwd: root, encoding: "utf8", windowsHide: true, timeout: 120_000, env });
  const plain = run(), electronNode = run("--electron-node");
  assert.equal(plain.status, 0, plain.stdout + plain.stderr); assert.equal(electronNode.status, 0, electronNode.stdout + electronNode.stderr);
  assert.ok(plain.stdout.includes(`RUNTIME ${describe()}`), "without the flag, the runtime that started the runner");
  assert.match(electronNode.stdout, /RUNTIME electron \d+\.\d+\.\d+ node \d+\.\d+\.\d+/);
});

test("without Electron's binary this file loads and skips, and never runs the package's downloader", t => {
  // A checkout installed with --ignore-scripts: the package is there, path.txt is not. This file, copied beside such a
  // package whose index.js throws as the real one does offline, has to load and skip.
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const tests = join(temp.path, "tests"), electronPackage = join(temp.path, "node_modules", "electron");
  mkdirSync(tests); mkdirSync(electronPackage, { recursive: true });
  copyFileSync(fileURLToPath(import.meta.url), join(tests, "test-runner.test.mjs"));
  copyFileSync(new URL("./helpers.mjs", import.meta.url), join(tests, "helpers.mjs"));
  // helpers.mjs cleans up with the junction-safe delete (lib/platform/removeTree.ts, which imports only node:).
  mkdirSync(join(temp.path, "lib", "platform"), { recursive: true }); copyFileSync(new URL("../lib/platform/removeTree.ts", import.meta.url), join(temp.path, "lib", "platform", "removeTree.ts"));
  writeFileSync(join(electronPackage, "package.json"), JSON.stringify({ name: "electron", version: "44.4.1", main: "index.js" }));
  writeFileSync(join(electronPackage, "index.js"), "throw new Error('Electron failed to install correctly (index.js ran)');\n");
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  // Only the --electron-node test: this one, run in the copy, would copy itself again.
  const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-name-pattern=on the Node inside Electron", join(tests, "test-runner.test.mjs")],
    { cwd: temp.path, encoding: "utf8", windowsHide: true, timeout: 60_000, env });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /index\.js ran/);
  assert.match(result.stdout, /# SKIP Electron's binary is not installed/);
});
