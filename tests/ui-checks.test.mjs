import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { BY_NAME, ELSEWHERE, runChecks, select, SUITE } from "../scripts/ui-checks.mjs";
import { tempWorkspace } from "./helpers.mjs";

const scripts = fileURLToPath(new URL("../scripts/", import.meta.url));
const runner = join(scripts, "ui-checks.mjs");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));

test("Playwright is a pinned devDependency, so npm ci brings what the UI checks import", () => {
  // It was installed by hand and in neither file: every UI check failed after `npm ci` (audit 2026-10-21, item 24).
  assert.match(pkg.devDependencies.playwright, /^\d+\.\d+\.\d+$/, "an exact version");
  assert.equal(lock.packages[""].devDependencies.playwright, pkg.devDependencies.playwright);
  assert.equal(lock.packages["node_modules/playwright"].version, pkg.devDependencies.playwright);
  assert.equal(lock.packages["node_modules/playwright-core"].version, pkg.devDependencies.playwright, "check-chrome-* import playwright-core");
  assert.equal(pkg.scripts["test:ui"], "node scripts/ui-checks.mjs");
});

test("every UI check is in exactly one list, and every list names a real check", () => {
  const onDisk = readdirSync(scripts).filter(file => /^ui-.+\.mjs$/.test(file) && file !== "ui-checks.mjs").map(file => file.slice(3, -4)).sort();
  const listed = [...SUITE, ...BY_NAME, ...Object.keys(ELSEWHERE)];
  assert.equal(new Set(listed).size, listed.length, "no check is in two lists");
  assert.deepEqual([...listed].sort(), onDisk, "a new ui-*.mjs belongs in SUITE, BY_NAME or ELSEWHERE of scripts/ui-checks.mjs");
});

test("names pick checks like npm test does, and a check that cannot run here says why", () => {
  assert.deepEqual(select([]), SUITE);
  assert.deepEqual(select(["chat-search"]), ["chat-search"], "a BY_NAME check runs when named");
  assert.ok(select(["model"]).includes("model-picker"));
  assert.throws(() => select(["packaged"]), /ui-packaged: drives an installed or unpacked EXE/);
  assert.throws(() => select(["no-such-check"]), /No UI check matches "no-such-check"/);
});

test("without a build named the runner starts nothing and says how to name one", () => {
  const env = { ...process.env }; delete env.SPARK_BUILD_DIR;
  const result = spawnSync(process.execPath, [runner, "smoke"], { encoding: "utf8", windowsHide: true, env });
  assert.equal(result.status, 1); assert.match(result.stderr, /Name the build to test: SPARK_BUILD_DIR=<dir>/);
  const missing = spawnSync(process.execPath, [runner, "--build-dir=.next-no-such-build"], { encoding: "utf8", windowsHide: true, env });
  assert.equal(missing.status, 1); assert.match(missing.stderr, /No build in \.next-no-such-build/);
});

test("one failing check does not stop the rest, and each leaves its log", async t => {
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  mkdirSync(join(temp.path, "scripts"));
  writeFileSync(join(temp.path, "scripts", "ui-red.mjs"), "console.log('red ran'); process.exit(3);");
  writeFileSync(join(temp.path, "scripts", "ui-green.mjs"), "console.log(process.env.SPARK_BUILD_DIR);");
  writeFileSync(join(temp.path, "scripts", "ui-hung.mjs"), "setInterval(() => {}, 1000);");
  const out = join(temp.path, "out"), lines = [];
  const results = await runChecks({ checks: ["red", "green", "hung"], root: temp.path, out, timeoutMs: 2000,
    env: { ...process.env, SPARK_BUILD_DIR: ".next-fixture" }, log: line => lines.push(line) });
  assert.deepEqual(results.map(({ name, passed, code, timedOut }) => ({ name, passed, code, timedOut })), [
    { name: "red", passed: false, code: 3, timedOut: false },
    { name: "green", passed: true, code: 0, timedOut: false },
    { name: "hung", passed: false, code: results[2].code, timedOut: true },
  ]);
  assert.equal(readFileSync(join(out, "green.log"), "utf8").trim(), ".next-fixture");
  assert.equal(readFileSync(join(out, "red.log"), "utf8").trim(), "red ran");
  assert.ok(existsSync(join(out, "hung.log")));
  assert.match(lines[0], /^FAIL {2}ui-red/); assert.match(lines[1], /^pass {2}ui-green/); assert.match(lines[2], /\(timed out\)/);
});

test("a check's log has everything it wrote, also what arrived after it exited", async t => {
  // The log was written at 'exit', when the pipes can still hold the last of a failing check's output.
  const temp = tempWorkspace(); t.after(() => temp.cleanup());
  mkdirSync(join(temp.path, "scripts"));
  // Something it started through a shell, still writing to the same pipes once the check has gone. On Windows a
  // process Node starts directly dies with its parent (libuv's job object); one a shell starts does not.
  writeFileSync(join(temp.path, "late.cjs"), "require('node:fs').writeFileSync('late.started', '');\nsetTimeout(() => console.log('AssertionError: the last line'), 500);\n");
  writeFileSync(join(temp.path, "scripts", "ui-late.mjs"), [
    "import { spawn } from 'node:child_process'; import { existsSync } from 'node:fs';",
    `spawn(${JSON.stringify(`"${process.execPath}" late.cjs`)}, { shell: true, stdio: 'inherit', windowsHide: true }).unref();`,
    "console.log('started');",
    "const wait = setInterval(() => { if (existsSync('late.started')) { clearInterval(wait); process.exitCode = 1; } }, 20);",
  ].join("\n"));
  const out = join(temp.path, "out");
  const [result] = await runChecks({ checks: ["late"], root: temp.path, out, timeoutMs: 20_000, env: process.env, log: () => {} });
  assert.equal(result.code, 1);
  assert.match(readFileSync(join(out, "late.log"), "utf8"), /started[\s\S]*AssertionError: the last line/);
});

test("a check that times out is stopped with everything it started", async t => {
  // child.kill() ended the node wrapper and left what it had started through a shell or launcher running.
  const temp = tempWorkspace();
  let app = 0;
  // Only ever the fixture's own process, by its PID, if the runner left it behind.
  t.after(() => { try { if (app) process.kill(app); } catch { /* gone, as it should be */ } temp.cleanup(); });
  mkdirSync(join(temp.path, "scripts"));
  writeFileSync(join(temp.path, "app.cjs"), "require('node:fs').writeFileSync('app.pid', String(process.pid)); setInterval(() => {}, 1000);\n");
  writeFileSync(join(temp.path, "scripts", "ui-hung-app.mjs"), [
    "import { spawn } from 'node:child_process';",
    `spawn(${JSON.stringify(`"${process.execPath}" app.cjs`)}, { shell: true, stdio: 'ignore', windowsHide: true });`,
    "setInterval(() => {}, 1000);",
  ].join("\n"));
  const [result] = await runChecks({ checks: ["hung-app"], root: temp.path, out: join(temp.path, "out"), timeoutMs: 3000, env: process.env, log: () => {} });
  assert.equal(result.timedOut, true);
  app = Number(readFileSync(join(temp.path, "app.pid"), "utf8"));
  const alive = () => { try { process.kill(app, 0); return true; } catch { return false; } };
  for (let waited = 0; alive() && waited < 5000; waited += 100) await new Promise(done => setTimeout(done, 100));
  assert.equal(alive(), false, "what the check started is gone too");
});
