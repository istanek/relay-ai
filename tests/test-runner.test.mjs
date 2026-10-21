import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const electron = createRequire(import.meta.url)("electron");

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
