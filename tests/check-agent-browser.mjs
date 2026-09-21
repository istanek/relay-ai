// Opt-in real browser check. Uses only a local fixture and a disposable Chrome
// profile; never attaches to the user's browser or captures any screen.
// node tests/check-agent-browser.mjs <agent-browser.exe> <chrome.exe> [version]
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve, sep } from "node:path";
import { once } from "node:events";

const [executable, chrome, expectedVersion, launchMode] = process.argv.slice(2);
assert.ok(executable && chrome, "Supply agent-browser.exe and chrome.exe paths.");
const root = resolve("tests/.tmp");
mkdirSync(root, { recursive: true });
const fixture = mkdtempSync(join(root, "agent-browser-"));
const session = `spark-check-${process.pid}-${Date.now()}`;
const config = join(fixture, "agent-browser.json");
const external = launchMode === "external";
writeFileSync(config, JSON.stringify(external ? {} : { executablePath: chrome, profile: join(fixture, "chrome"), headed: false, args: "about:blank" }));
const env = {};
for (const key of ["SystemRoot", "SYSTEMROOT", "WINDIR", "ComSpec", "COMSPEC", "PATHEXT", "PATH", "Path",
  "USERPROFILE", "APPDATA", "LOCALAPPDATA", "USERNAME", "USERDOMAIN", "HOMEDRIVE", "HOMEPATH", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"])
  if (process.env[key]) env[key] = process.env[key];
Object.assign(env, { TEMP: fixture, TMP: fixture,
  AGENT_BROWSER_IDLE_TIMEOUT_MS: "60000", AGENT_BROWSER_DEFAULT_TIMEOUT: "15000", AGENT_BROWSER_SOCKET_DIR: join(fixture, "sockets") });

let invocation = 0;
let chromeProcess;
let cdpPort;
let passed = false;
async function command(args) {
  const output = join(fixture, `command-${++invocation}.log`);
  const fd = openSync(output, "w");
  const child = spawn(executable, ["--config", config, "--session", session, ...(cdpPort ? ["--cdp", cdpPort] : []), ...args], {
    cwd: fixture, env, windowsHide: true, stdio: ["ignore", fd, fd],
  });
  closeSync(fd);
  const timeout = setTimeout(() => child.kill(), 45000);
  try {
    const [code] = await once(child, "exit");
    const stdout = readFileSync(output, "utf8");
    assert.equal(code, 0, `${args[0]} failed: ${stdout}`);
    console.log(`PASS: ${args.slice(0, 2).join(" ")}`);
    return stdout.trim();
  } finally { clearTimeout(timeout); }
}

const server = createServer((_req, response) => {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(`<!doctype html><title>Spark browser check</title><h1>Browser fixture</h1>
    <label for="name">Name</label><input id="name">
    <button id="save" onclick="document.getElementById('result').textContent='Saved: '+document.getElementById('name').value">Save</button>
    <output id="result">Waiting</output>`);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const version = await command(["--version"]);
  if (expectedVersion) assert.ok(version.includes(expectedVersion), version);
  const workflow = await command(["skills", "get", "core"]);
  assert.ok(workflow.length > 100, "The version-matched skill workflow is missing.");
  if (external) {
    const profile = join(fixture, "chrome"), log = openSync(join(fixture, "chrome.log"), "w");
    chromeProcess = spawn(chrome, ["--headless=new", "--remote-debugging-port=0", "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "about:blank"],
    { cwd: fixture, env, windowsHide: true, stdio: ["ignore", log, log] });
    closeSync(log);
    const portFile = join(profile, "DevToolsActivePort"), deadline = Date.now() + 20000;
    while (!existsSync(portFile) && Date.now() < deadline) await new Promise(done => setTimeout(done, 100));
    assert.ok(existsSync(portFile), `Chrome did not publish its debugging port (exit ${chromeProcess.exitCode}): ${readFileSync(join(fixture, "chrome.log"), "utf8")}`);
    cdpPort = readFileSync(portFile, "utf8").split(/\r?\n/)[0];
    assert.match(cdpPort, /^\d+$/);
    console.log("PASS: external Chrome launch");
  }
  await command(["open", `http://127.0.0.1:${server.address().port}`]);
  assert.match(await command(["get", "title"]), /Spark browser check/);
  const snapshot = await command(["snapshot", "-i"]);
  assert.match(snapshot, /Name/); assert.match(snapshot, /Save/);
  await command(["fill", "#name", "Spark check"]);
  await command(["click", "#save"]);
  assert.equal(await command(["get", "text", "#result"]), "Saved: Spark check");
  passed = true;
  console.log(JSON.stringify({ passed: true, version, chrome, launchMode: external ? "external" : "managed", checks: ["version", "bundled skill", "launch", "page title", "snapshot", "fill", "click", "DOM result"] }));
} finally {
  let closed = false;
  try { await command(["close"]); closed = true; } catch (error) { console.error("Browser cleanup:", error.message); process.exitCode = 1; }
  if (chromeProcess?.exitCode === null) {
    const stop = spawn(join(process.env.SystemRoot, "System32/taskkill.exe"), ["/PID", String(chromeProcess.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    await once(stop, "exit");
  }
  server.closeAllConnections(); await new Promise(done => server.close(done));
  // Only remove this check's own resolved, generated directory after closing its session.
  assert.ok(fixture.startsWith(root + sep) && fixture.slice(root.length + 1).startsWith("agent-browser-"));
  if (closed && passed) {
    try { rmSync(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    catch { console.log(`Test passed; temporary directory still locked: ${fixture}`); }
  } else console.log(`Retained failure logs: ${fixture}`);
}
