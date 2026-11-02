import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ALWAYS_KEEP, applyCleanup, compareVersions, LAUNCHED_BUILDS, planCleanup } from "../scripts/clean-local-builds.mjs";
import { tempWorkspace } from "./helpers.mjs";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const script = fileURLToPath(new URL("../scripts/clean-local-builds.mjs", import.meta.url));

/** A checkout-shaped folder where every file is `days` old unless written later with another age. */
function checkout(t) {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  const root = join(temp.path, "checkout");
  const write = (path, days = 30, bytes = 100) => {
    const full = join(root, path); mkdirSync(dirname(full), { recursive: true }); writeFileSync(full, "x".repeat(bytes));
    const when = new Date(NOW - days * DAY); utimesSync(full, when, when);
    return full;
  };
  write("package.json", 30, 0); writeFileSync(join(root, "package.json"), JSON.stringify({ name: "spark-chat", version: "2.1.0" }));
  // The ones that always stay.
  write(".release/chrome-browser-build/node_modules/next/index.js", 30, 5000);
  write(".release/builder-cache/nsis-3.0.4.1/nsis.zip", 30, 5000);
  write(".release/memory-project-preview-2026-11-02-v2/.next-memory/standalone/server.js", 30, 5000);
  write(".release/relay-evidence-preview-v3/.next-evidence/standalone/server.js", 30, 5000);
  write(".release/relay-ai-2.1.0-build/node_modules/a.js", 30, 5000);
  write(".release/Relay-AI-Claude-handoff-2026-10-20.zip", 30, 5000);
  write(".release/release-2.1.0-delivery-proof.json");
  write(".release/kiosk-design-v5.0.2/.git/HEAD"); write(".release/kiosk-design-v5.0.2/node_modules/a.js");
  write(".release/dday-analysis/inspect.cjs");
  write(".release/chrome-tab-control-build/node_modules/a.js", 1);
  // The ones that go, one of them around its proofs.
  write(".release/relay-ai-2.0.0-build/node_modules/next/index.js", 30, 7000);
  write(".release/coding-auto-20261011/.next-team/build-manifest.json", 30, 300);
  write(".release/coding-auto-20261011/node_modules/pkg/audit.json", 30, 200);
  write(".release/coding-auto-20261011/tests/.tmp/ui-coding-orchestration/proof.json", 30, 50);
  write(".release/coding-auto-20261011/tests/.tmp/ui-coding-orchestration/screen.png", 30, 900);
  write(".release/nsis-extraction-5wMLZ7/app/a.dll", 30, 400);
  write(".next-fixer-models/server.js", 30, 800);
  write(".next-preview/standalone/server.js", 30, 800);
  write(".next-memory/standalone/server.js", 30, 800);
  write(".next-evidence/standalone/server.js", 30, 800);
  write(".next-screen/server.js", 1, 800);
  write(".next/server.js", 30, 800);
  write("dist/RTX-Spark-AI-1.0.5-windows-x64-setup.exe", 30, 3000);
  write("dist/RTX-Spark-AI-1.0.5-windows-x64-setup.exe.blockmap", 30, 30);
  write("dist/Relay-AI-1.0.4-rc.1-windows-arm64-setup.exe", 30, 3000);
  write("dist/2.0.0/Relay-AI-2.0.0-windows-arm64-setup.exe", 30, 3000);
  write("dist/2.1.0/Relay-AI-2.1.0-windows-arm64-setup.exe", 30, 3000);
  write("dist/SHA256SUMS.txt"); write("dist/win-unpacked/Relay AI.exe");
  write("tests/.tmp/chrome-lifecycle-AbC123/profile/Default/Cookies", 20, 600);
  write("tests/.tmp/chrome-lifecycle-AbC123/result.json", 20, 40);
  write("tests/.tmp/spark-harness-test-recent/db.sqlite", 2, 600);
  write("tests/.tmp/vr-head-ce1a/.git"); write("tests/.tmp/ci-host-proof.json", 60);
  write("tests/.tmp/chrome-auto-full-suite-unsandboxed.log", 60);
  return { root, write };
}

test("versions sort by precedence, a prerelease before its release", () => {
  assert.equal(compareVersions("2.10.0", "2.9.9"), 1);
  assert.equal(compareVersions("1.0.4-rc.1", "1.0.4"), -1);
  assert.equal(compareVersions("1.0.4", "1.0.4"), 0);
});

test("the listing names old stages, builds, installers and test leftovers and keeps everything it must", t => {
  const { root } = checkout(t);
  const plan = planCleanup({ root, now: NOW });
  const listed = plan.remove.map(item => item.relative.replaceAll("\\", "/")).sort();
  assert.deepEqual(listed, [
    ".next-fixer-models",
    ".release/coding-auto-20261011",
    ".release/nsis-extraction-5wMLZ7",
    ".release/relay-ai-2.0.0-build",
    "dist/2.0.0",
    "dist/RTX-Spark-AI-1.0.5-windows-x64-setup.exe",
    "dist/RTX-Spark-AI-1.0.5-windows-x64-setup.exe.blockmap",
    "dist/Relay-AI-1.0.4-rc.1-windows-arm64-setup.exe",
    "tests/.tmp/chrome-lifecycle-AbC123",
  ]);
  const kept = Object.fromEntries(plan.keep.map(item => [item.relative.replaceAll("\\", "/"), item.reason]));
  assert.equal(kept[".release/chrome-browser-build"], "always kept");
  assert.equal(kept[".release/builder-cache"], "always kept");
  assert.equal(kept[".release/memory-project-preview-2026-11-02-v2"], "always kept");
  assert.equal(kept[".release/relay-evidence-preview-v3"], "always kept");
  assert.equal(kept[".release/relay-ai-2.1.0-build"], "newest release stage");
  assert.equal(kept[".release/kiosk-design-v5.0.2"], "contains a .git");
  assert.equal(kept[".release/dday-analysis"], "not recognised as a build stage");
  assert.match(kept[".release/chrome-tab-control-build"], /^changed /);
  assert.match(kept[".next-screen"], /^changed /);
  // A month old, and still what Start-Local-Fix.cmd opens: launching it writes nothing into the build.
  assert.equal(kept[".next-preview"], "Start-Local-Fix.cmd runs it");
  assert.equal(kept[".next-memory"], "Memory preview launcher selects it");
  assert.equal(kept[".next-evidence"], "Run-evidence preview launcher selects it");
  assert.equal(kept["dist/2.1.0"], "installers of 2.1.0");
  assert.equal(kept["tests/.tmp/vr-head-ce1a"], "contains a .git");
  assert.match(kept["tests/.tmp/spark-harness-test-recent"], /^changed /);
  const stage = plan.remove.find(item => item.relative.endsWith("coding-auto-20261011"));
  // Its own proof stays; a package's audit.json inside node_modules is not one.
  assert.deepEqual(stage.proofs.map(path => path.slice(root.length + 1).replaceAll("\\", "/")),
    [".release/coding-auto-20261011/tests/.tmp/ui-coding-orchestration/proof.json"]);
  assert.equal(stage.bytes, 300 + 200 + 50 + 900);
});

test("every build a tracked launcher runs is kept by name", () => {
  const repo = fileURLToPath(new URL("..", import.meta.url));
  const fallback = /process\.env\.SPARK_BUILD_DIR \|\| '([^']+)'/.exec(readFileSync(join(repo, "scripts", "start-local-fix.mjs"), "utf8"))[1];
  assert.ok(Object.hasOwn(LAUNCHED_BUILDS, fallback), `Start-Local-Fix.cmd runs ${fallback}`);
  const launchers = spawnSync("git", ["ls-files", "-z", "--", "*.cmd", "*.command"], { cwd: repo, encoding: "utf8", windowsHide: true }).stdout.split("\0").filter(Boolean);
  assert.ok(launchers.includes("Start-Local-Fix.cmd"), launchers.join());
  for (const launcher of launchers) {
    const source = readFileSync(join(repo, launcher), "utf8");
    // A launcher can run the copy's start-local-fix script: its .next build lives inside that release stage.
    for (const [, stage] of source.matchAll(/\.release[\\/]([^"\\/\r\n]+)[\\/]/g))
      assert.ok(ALWAYS_KEEP.includes(stage), `${launcher} runs a copy inside .release/${stage}`);
    for (const [, build] of source.matchAll(/SPARK_BUILD_DIR=([^"\r\n]+)/g)) {
      const [top, stage] = build.split(/[\\/]/);
      assert.ok(top === ".release" ? ALWAYS_KEEP.includes(stage) : Object.hasOwn(LAUNCHED_BUILDS, top), `${launcher} runs ${build}`);
    }
  }
});

test("the script lists by default and deletes nothing", t => {
  const { root } = checkout(t);
  const before = readdirSync(join(root, ".release")).sort();
  const result = spawnSync(process.execPath, [script, `--root=${root}`],
    { encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Would delete:/);
  assert.match(result.stdout, /Nothing was deleted\. Run again with --delete to free /);
  assert.match(result.stdout, /relay-ai-2\.0\.0-build/);
  assert.deepEqual(readdirSync(join(root, ".release")).sort(), before);
  assert.ok(existsSync(join(root, "dist", "2.0.0")));
});

test("--root refuses a folder that is not this repository", t => {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  writeFileSync(join(temp.path, "package.json"), JSON.stringify({ name: "something-else" }));
  const result = spawnSync(process.execPath, [script, `--root=${temp.path}`, "--delete"],
    { encoding: "utf8", windowsHide: true });
  assert.notEqual(result.status, 0); assert.match(result.stderr, /not a spark-chat checkout/);
});

test("the real-Chrome checks remove their profile when they finish and keep their result", () => {
  // 31 chrome-lifecycle profiles of up to 60 MB each had piled up in tests/.tmp: mkdtemp, and nothing after.
  for (const name of ["check-chrome-lifecycle.mjs", "check-chrome-extension-origin.mjs", "check-chrome-watcher.mjs"]) {
    const source = readFileSync(new URL(`../scripts/${name}`, import.meta.url), "utf8");
    const cleanup = source.slice(source.lastIndexOf("} finally {"));
    assert.match(cleanup, /await rm\((?:profile|path\.join\(root, 'profile'\)), \{ recursive: true/, name);
    assert.doesNotMatch(cleanup, /rm\(root\b/, `${name} keeps result.json`);
  }
});

test("deleting empties a stage around its proofs and never enters a junction", t => {
  const { root, write } = checkout(t);
  const outside = write("../outside/keep.txt");
  symlinkSync(dirname(outside), join(root, ".release", "relay-ai-2.0.0-build", "linked"), "junction");
  const plan = planCleanup({ root, now: NOW });
  assert.deepEqual(applyCleanup(plan), []);
  for (const item of plan.remove) {
    if (!item.proofs.length) assert.equal(existsSync(item.path), false, item.relative);
  }
  const stage = join(root, ".release", "coding-auto-20261011");
  assert.deepEqual(readdirSync(stage), ["tests"]);
  assert.ok(existsSync(join(stage, "tests", ".tmp", "ui-coding-orchestration", "proof.json")));
  assert.ok(existsSync(join(root, "tests", ".tmp", "chrome-lifecycle-AbC123", "result.json")), "a check's own result is a proof");
  assert.equal(existsSync(join(root, "tests", ".tmp", "chrome-lifecycle-AbC123", "profile")), false);
  assert.ok(existsSync(outside), "the junction went, not what it points to");
  for (const path of [".release/chrome-browser-build", ".release/relay-ai-2.1.0-build", ".release/Relay-AI-Claude-handoff-2026-10-20.zip",
    ".release/release-2.1.0-delivery-proof.json", ".release/kiosk-design-v5.0.2", ".next", "dist/2.1.0", "dist/SHA256SUMS.txt",
    "tests/.tmp/ci-host-proof.json", "tests/.tmp/chrome-auto-full-suite-unsandboxed.log"]) {
    assert.ok(existsSync(join(root, path)), path);
  }
});
