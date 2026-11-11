import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

test("native event-loop monitor records a real block, resets after a minute and never keeps its process alive", { timeout: 75_000 }, async () => {
  const moduleUrl = new URL("../lib/platform/runtimeHealth.ts", import.meta.url).href;
  const source = `
    import assert from 'node:assert/strict';
    import { performance } from 'node:perf_hooks';
    import { startRuntimeHealth, runtimeHealthSnapshot } from ${JSON.stringify(moduleUrl)};
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    assert.equal(runtimeHealthSnapshot().monitored, false);
    startRuntimeHealth();
    const empty = runtimeHealthSnapshot();
    assert.equal(empty.current.samples, 0); assert.equal(empty.current.maxMs, null);
    await sleep(80);
    const blockUntil = performance.now() + 180;
    while (performance.now() < blockUntil) {} // Deliberately block this isolated Node process, never the app.
    await sleep(60);
    const blocked = runtimeHealthSnapshot();
    assert.ok(blocked.current.maxMs >= 150, JSON.stringify(blocked));
    startRuntimeHealth();
    assert.equal(runtimeHealthSnapshot().current.startedAt, blocked.current.startedAt, 'startup is idempotent');
    const limit = performance.now() + 65_000;
    while (!runtimeHealthSnapshot().previous) {
      assert.ok(performance.now() < limit, 'the actual 60 second timer must rotate');
      await sleep(100);
    }
    const rotated = runtimeHealthSnapshot();
    assert.ok(rotated.previous.maxMs >= 150);
    assert.ok(rotated.previous.samples > 1000, 'one minute of real samples is retained');
    assert.ok(rotated.current.samples < rotated.previous.samples / 5, 'histogram resets instead of accumulating forever');
    assert.ok(rotated.previous.durationMs >= 59_000);
    assert.deepEqual(Object.keys(rotated).sort(), ['current', 'monitored', 'previous', 'resolutionMs', 'windowMs']);
    rotated.previous.maxMs = -1;
    assert.ok(runtimeHealthSnapshot().previous.maxMs >= 150, 'callers cannot corrupt the retained window');
    const proof = { passed: true, runtime: { node: process.version, electron: process.versions.electron || null, platform: process.platform, arch: process.arch },
      mode: 'isolated actual process; real 180 ms JavaScript block and real 60 second rotation; no model, network or personal profile access',
      blocked, rotated: runtimeHealthSnapshot() };
    console.log(JSON.stringify(proof));
    // No explicit stop/process.exit: the histogram and rotation interval must let this child exit naturally.
  `;
  const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "--eval", source], {
    cwd: fileURLToPath(new URL("../", import.meta.url)), env: { ...process.env }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const timeout = setTimeout(() => child.kill(), 72_000);
  try {
    const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
    assert.equal(code, 0, stderr || stdout || "child did not exit naturally");
    const proof = JSON.parse(stdout.trim()); assert.equal(proof.passed, true);
    const output = new URL(".tmp/", import.meta.url); mkdirSync(output, { recursive: true });
    writeFileSync(new URL("runtime-health-proof.json", output), `${JSON.stringify({ ...proof, naturalExit: true }, null, 2)}\n`);
  } finally { clearTimeout(timeout); if (child.exitCode === null) child.kill(); }
});
