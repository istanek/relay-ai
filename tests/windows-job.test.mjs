import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { readWorkspaceFile, runWorkspaceCommand, startWorkspaceCommand } from "../lib/tools/workspace.ts";
import { tempWorkspace } from "./helpers.mjs";

const windows = process.platform === "win32";
// Production command environments intentionally remove ELECTRON_RUN_AS_NODE.
// The tested OS job must launch real Node, not an Electron GUI in disguise.
const nodeExecutable = process.env.SPARK_TEST_NODE || process.execPath;
assert.ok(!process.versions.electron || process.env.SPARK_TEST_NODE, "Native Electron tests need SPARK_TEST_NODE (provided by scripts/test.mjs).");
const sleep = ms => new Promise(done => setTimeout(done, ms));
const quote = text => `'${text.replaceAll("'", "''")}'`;
const command = path => `& ${quote(nodeExecutable)} ${quote(path)}`;
async function until(check, description, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!check() && Date.now() < deadline) await sleep(25);
  assert.ok(check(), description);
}
function gone(pid) { try { process.kill(pid, 0); return false; } catch { return true; } }
async function cleanupAfterLauncher(dir) {
  // The orphaned launcher can still be closing its DLL/cwd handles after its
  // job members have exited. This is cleanup only, after liveness assertions.
  const deadline = Date.now() + 5000;
  while (true) {
    try { dir.cleanup(); return; }
    catch (error) {
      if (!["EBUSY", "EPERM", "ENOTEMPTY"].includes(error.code) || Date.now() >= deadline) throw error;
      await sleep(50);
    }
  }
}
function descendantFixture(root, finishParent) {
  const worker = join(root, "worker.cjs"), parent = join(root, "parent.cjs");
  writeFileSync(worker, "const fs=require('node:fs'); fs.writeFileSync('worker.pid',String(process.pid)); setInterval(()=>fs.writeFileSync('heartbeat.txt',String(Date.now())),30);");
  writeFileSync(parent, `const fs=require('node:fs'); fs.writeFileSync('parent.pid',String(process.pid)); const child=require('node:child_process').spawn(process.execPath,[${JSON.stringify(worker)}],{detached:true,stdio:'ignore',windowsHide:true}); child.unref(); const timer=setInterval(()=>{if(fs.existsSync('worker.pid')){${finishParent ? "clearInterval(timer); console.log('parent completed'); process.exit(0);" : ""}}},20);`);
  return parent;
}
async function verifyDead(root, proof) {
  assert.equal(proof.terminationError, "", proof.stderr);
  assert.equal(proof.terminationProof?.kind, "windows-job");
  assert.equal(proof.terminationProof?.empty, true);
  for (const name of ["parent.pid", "worker.pid"]) {
    assert.ok(existsSync(join(root, name)), `${name} proves process actually ran`);
    const pid = Number(readFileSync(join(root, name), "utf8"));
    await until(() => gone(pid), `${name} should be gone after confirmed empty job`);
  }
  const heartbeat = existsSync(join(root, "heartbeat.txt")) ? readFileSync(join(root, "heartbeat.txt"), "utf8") : null;
  await sleep(150);
  assert.equal(existsSync(join(root, "heartbeat.txt")) ? readFileSync(join(root, "heartbeat.txt"), "utf8") : null, heartbeat);
}

test("Windows job preserves real output and exit status", { skip: !windows, timeout: 30000 }, async () => {
  const dir = tempWorkspace();
  try {
    const result = await runWorkspaceCommand("[Console]::OutputEncoding=[Text.Encoding]::UTF8; [Console]::Write('Příliš žluťoučký'); exit 7", 5000, dir.path);
    assert.equal(result.stdout, "Příliš žluťoučký");
    assert.equal(result.exitCode, 7);
    assert.equal(result.terminationError, "");
    assert.equal(result.terminationProof?.empty, true);
  } finally { dir.cleanup(); }
});

test("Windows shell diagnostics stay readable through redirection and Out-File", { skip: !windows, timeout: 30000 }, async () => {
  const dir = tempWorkspace();
  try {
    const text = 'FAIL Příliš žluťoučký — 日本語';
    const result = await runWorkspaceCommand([
      `${quote(text)} > redirected.txt`,
      `${quote(text)} | Out-File -LiteralPath explicit.txt`,
      `'second line' >> redirected.txt`,
      `[Console]::Write(${quote(text)})`,
      'exit 7',
    ].join('; '), 5000, dir.path);
    assert.equal(result.exitCode, 7);
    assert.equal(result.stdout, text, 'Captured Unicode diagnostics are not decoded with the OEM code page');
    assert.equal(result.terminationProof?.empty, true);
    assert.equal(readWorkspaceFile('redirected.txt', dir.path).content.replace(/^\uFEFF/, ''), `${text}\r\nsecond line\r\n`);
    assert.equal(readWorkspaceFile('explicit.txt', dir.path).content.replace(/^\uFEFF/, ''), `${text}\r\n`);
  } finally { dir.cleanup(); }
});

test("Windows shell honors explicitly selected file encoding", { skip: !windows, timeout: 30000 }, async () => {
  const dir = tempWorkspace();
  try {
    const result = await runWorkspaceCommand("'explicit Unicode' | Out-File -LiteralPath unicode.txt -Encoding Unicode", 5000, dir.path);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(readFileSync(join(dir.path, 'unicode.txt')), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('explicit Unicode\r\n', 'utf16le')]));
  } finally { dir.cleanup(); }
});

// Finding a cmdlet makes PowerShell read the installed modules when the profile has no module analysis cache, so what
// Relay puts before a command must not need one. Get-Module itself is built into the engine and loads nothing.
test("Relay's own text before a command loads no PowerShell module", { skip: !windows, timeout: 30000 }, async () => {
  const dir = tempWorkspace();
  try {
    const result = await runWorkspaceCommand("[Console]::Write('loaded:' + ((Get-Module).Name -join ','))", 10000, dir.path);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "loaded:");
  } finally { dir.cleanup(); }
});

test("normal completion closes detached grandchildren with ignored stdio", { skip: !windows, timeout: 30000 }, async () => {
  const dir = tempWorkspace();
  try {
    const result = await runWorkspaceCommand(command(descendantFixture(dir.path, true)), 10000, dir.path);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /parent completed/);
    await verifyDead(dir.path, result);
  } finally { dir.cleanup(); }
});

for (const mode of ["abort", "timeout"]) test(`${mode} closes detached grandchildren and returns an empty job proof`, { skip: !windows, timeout: 30000 }, async () => {
  const dir = tempWorkspace(), controller = new AbortController();
  const pending = runWorkspaceCommand(command(descendantFixture(dir.path, false)), mode === "timeout" ? 2000 : 10000, dir.path, controller.signal);
  try {
    await until(() => existsSync(join(dir.path, "worker.pid")), "detached worker started");
    if (mode === "abort") controller.abort();
    const result = await pending;
    assert.equal(result.cancelled, mode === "abort");
    assert.equal(result.timedOut, mode === "timeout");
    await verifyDead(dir.path, result);
  } finally { controller.abort(); await pending; dir.cleanup(); }
});

test("parent process loss closes its pipe and kills the real job descendants", { skip: !windows, timeout: 30000 }, async () => {
  const dir = tempWorkspace();
  let owner, ownerClosed;
  try {
    const parent = descendantFixture(dir.path, false);
    const fixture = join(dir.path, "owner.mjs");
    const moduleUrl = new URL("../lib/platform/windowsJob.ts", import.meta.url).href;
    writeFileSync(fixture, `import {runWindowsCommand} from ${JSON.stringify(moduleUrl)}; await runWindowsCommand(${JSON.stringify(command(parent))},15000,${JSON.stringify(dir.path)},process.env);`);
    // windowsJob.ts imports ./removeTree without an extension, which only the suite's resolver finds.
    owner = spawn(process.execPath, ["--experimental-strip-types", "--import", new URL("./register.mjs", import.meta.url).href, fixture], { windowsHide: true, stdio: "ignore" });
    ownerClosed = new Promise(done => owner.once("close", done));
    await until(() => existsSync(join(dir.path, "worker.pid")), "owned runner created a detached worker");
    const pids = ["parent.pid", "worker.pid"].map(name => Number(readFileSync(join(dir.path, name), "utf8")));
    // Kill only the ChildProcess we own, not a PID looked up from a previous run.
    owner.kill();
    for (const pid of pids) await until(() => gone(pid), "parent pipe EOF must clean the command and detached descendant");
  } finally { owner?.kill(); await ownerClosed; await cleanupAfterLauncher(dir); }
});

test("Windows job proof is preserved in an audit artifact", { skip: !windows, timeout: 30000 }, async () => {
  const dir = tempWorkspace();
  try {
    const result = await runWorkspaceCommand(command(descendantFixture(dir.path, true)), 10000, dir.path);
    await verifyDead(dir.path, result);
    const output = resolve("tests/.tmp/windows-job-proof"); mkdirSync(output, { recursive: true });
    writeFileSync(join(output, "proof.json"), JSON.stringify({ at: new Date().toISOString(), platform: process.platform, arch: process.arch, scenario: "real detached Node grandchild / stdio ignored / primary natural completion", result, observedPidsGone: ["parent.pid", "worker.pid"].map(name => ({ pid: Number(readFileSync(join(dir.path, name), "utf8")), gone: gone(Number(readFileSync(join(dir.path, name), "utf8"))) })) }, null, 2));
  } finally { dir.cleanup(); }
});

test("unavailable native helper fails closed without an uncertain command owner", { skip: !windows, timeout: 30000 }, async () => {
  const dir = tempWorkspace();
  try {
    const fixture = join(dir.path, "unavailable.mjs");
    const moduleUrl = new URL("../lib/platform/windowsJob.ts", import.meta.url).href;
    writeFileSync(fixture, `import {runWindowsCommand} from ${JSON.stringify(moduleUrl)}; process.env.SystemRoot=${JSON.stringify(join(dir.path, "nonexistent-windows"))}; console.log(JSON.stringify(await runWindowsCommand("Set-Content 'should-not-exist.txt' 'bad'",5000,${JSON.stringify(dir.path)},process.env)));`);
    const outcome = await new Promise((done, fail) => {
      const child = spawn(process.execPath, ["--experimental-strip-types", "--import", new URL("./register.mjs", import.meta.url).href, fixture], {
        windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      child.stdout.on("data", data => { stdout += data; }); child.stderr.on("data", data => { stderr += data; });
      child.on("error", fail);
      child.on("close", code => { if (code) fail(new Error(stderr)); else done(JSON.parse(stdout)); });
    });
    assert.equal(outcome.exitCode, null);
    assert.equal(outcome.terminationError, "");
    assert.deepEqual(outcome.terminationProof, { kind: "windows-job", empty: true, primaryPid: 0, started: false });
    assert.match(outcome.stderr, /ENOENT/);
    assert.equal(existsSync(join(dir.path, "should-not-exist.txt")), false);
  } finally { dir.cleanup(); }
});

test("contained direct programs preserve PATH lookup, Windows command shims and literal arguments", { skip: !windows, timeout: 30000 }, async () => {
  const dir = tempWorkspace();
  try {
    const fixture = join(dir.path, 'argument fixture.cjs'), shim = join(dir.path, 'MCP shim.cmd');
    writeFileSync(fixture, 'console.log(JSON.stringify(process.argv.slice(2)))');
    writeFileSync(shim, `@"${nodeExecutable}" "%~dp0argument fixture.cjs" %*\r\n`);
    const args = ['space inside', 'ampersand&literal', '(parentheses)', 'a"quote', 'trailing\\'];
    const pathKey = Object.keys(process.env).find(key => key.toLowerCase() === 'path') || 'PATH';
    for (const program of [{ executable: basename(nodeExecutable), args: [fixture, ...args] }, { executable: shim, args }]) {
      const result = await startWorkspaceCommand('Contained argument compatibility', 10000, dir.path, undefined, { program, environment: { [pathKey]: dirname(nodeExecutable) } });
      assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.terminationProof.empty, true);
      assert.deepEqual(JSON.parse(result.stdout.trim()), args);
    }
  } finally { dir.cleanup(); }
});
