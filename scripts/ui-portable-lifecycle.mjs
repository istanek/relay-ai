import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tempWorkspace } from "../tests/helpers.mjs";

// Exercise actual window.close(), including a hidden auxiliary window and a
// stuck cleanup hook. The real desktop entry point runs against a tiny local
// page, isolated configuration, and a synthetic in-memory key only.
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const temp = tempWorkspace(), output = join(root, "tests/.tmp/ui-portable-lifecycle");
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
mkdirSync(output, { recursive: true });
const results = [];
let app;
// close() waits for the process without a limit. An app that did not exit left this check silent until the runner's
// 15 minutes ran out (the release run of 3.3.0, 20 December 2026); it is ended here, and the check says what it saw.
// On Windows child.kill() left the app and its window running, so the whole tree is ended, as the runner ends a check.
// The answer is whether the app closed by itself; a close that fails is an app that did not.
const ends = async running => {
  const child = running.process();
  let limit, closed = false;
  try {
    closed = await Promise.race([running.close().then(() => true, () => false), new Promise(resolve => { limit = setTimeout(resolve, 20000, false); })]);
  } finally { clearTimeout(limit); }
  if (!closed && process.platform === "win32") {
    const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
    const ended = spawnSync(taskkill, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    if (ended.status !== 0) child.kill();
  } else if (!closed) child.kill("SIGKILL");
  return closed;
};
const exits = async (running, message) => assert.ok(await ends(running), message);
try {
  for (const stuck of [false, true]) {
    const fixture = join(temp.path, stuck ? "stuck-cleanup" : "ordinary-cleanup");
    mkdirSync(fixture, { recursive: true });
    cpSync(join(root, "electron"), join(fixture, "electron"), { recursive: true });
    mkdirSync(join(fixture, "build"));
    for (const name of ["icon.png", "icon.ico", "fixer-icon.png", "fixer-icon.ico"]) {
      cpSync(join(root, "build", name), join(fixture, "build", name));
    }
    const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
    writeFileSync(join(fixture, "package.json"), JSON.stringify({ name: "isolated-portable-lifecycle-fixture", version, type: "module", main: "electron/main.js" }));
    const standalone = join(fixture, ".next/standalone"); mkdirSync(standalone, { recursive: true });
    writeFileSync(join(standalone, "server.js"), `
      import { createServer } from "node:http";
      const server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html" });
        response.end("<!doctype html><title>Isolated Fixer</title><p>Lifecycle fixture</p>");
      });
      server.listen(Number(process.env.PORT), "127.0.0.1");
      globalThis.__sparkChatShutdown = () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
    `);
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:SPARK_|LLM_|TYPESAFE_|SEARCH_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_|LLAMA_|OLLAMA_|AGENT_|GOOGLE_|MCP_|HF_|HUGGING|NEXT_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i.test(key)) delete env[key];
    Object.assign(env, { SPARK_PORTABLE_FIXER: "1", SPARK_PORTABLE_ROOT: fixture });
    const launch = () => _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [fixture], cwd: fixture, env, timeout: 30000 });
    app = await launch();
    for (let index = 0; index < 150; index++) {
      const ready = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isVisible() && window.webContents.getURL().startsWith("http")));
      if (ready) break;
      if (index === 149) throw new Error("Fixture window never became ready.");
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    await app.evaluate(({ BrowserWindow }) => {
      const previousStop = globalThis.__sparkChatShutdown;
      globalThis.__lifecycleProof = { stoppedRuns: 0, cleanupStarted: false };
      globalThis.__sparkPortableSession = { key: "fixture-key-only", unlocked: true,
        access: { commands: "ask", readFolders: ["fixture-folder"] }, vault: { fixture: true } };
      globalThis.__sparkLockPortableSession = () => {
        const current = globalThis.__sparkPortableSession;
        globalThis.__sparkPortableSession = { ...current, key: "", unlocked: false,
          access: { commands: "disabled", readFolders: [] } };
      };
      globalThis.__sparkChatStopRuns = () => globalThis.__lifecycleProof.stoppedRuns++;
      globalThis.__sparkChatShutdown = async () => {
        globalThis.__lifecycleProof.cleanupStarted = true;
        await new Promise(resolve => { globalThis.__releaseFixtureShutdown = resolve; });
        await previousStop();
      };
      // This window prevented window-all-closed from firing in the previous code.
      globalThis.__fixtureAuxiliaryWindow = new BrowserWindow({ show: false,
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
    });
    const started = Date.now(), closed = app.waitForEvent("close", { timeout: 20000 });
    // Awaited below. A step that fails before that leaves this promise to time out while the last step is ending the
    // app; unhandled, that would end the check with the timeout instead of what the step said.
    closed.catch(() => {});
    await app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith("http"));
      setTimeout(() => main.close(), 0);
    });
    await new Promise(resolve => setTimeout(resolve, 150));
    const closing = await app.evaluate(({ BrowserWindow }) => ({
      ...globalThis.__lifecycleProof,
      hasKey: Boolean(globalThis.__sparkPortableSession?.key),
      unlocked: globalThis.__sparkPortableSession?.unlocked,
      access: globalThis.__sparkPortableSession?.access,
      mainWindows: BrowserWindow.getAllWindows().filter(window => window.webContents.getURL().startsWith("http")).length,
    }));
    assert.equal(closing.mainWindows, 0);
    assert.equal(closing.stoppedRuns, 1);
    assert.equal(closing.cleanupStarted, true, "X-close starts quit even while another window exists");
    assert.equal(closing.hasKey, false, "The connection is locked before asynchronous cleanup completes");
    assert.equal(closing.unlocked, false);
    assert.deepEqual(closing.access, { commands: "disabled", readFolders: [] });
    if (!stuck) await app.evaluate(() => globalThis.__releaseFixtureShutdown());
    await closed; app = null;
    const elapsedMs = Date.now() - started;
    assert.ok(elapsedMs < (stuck ? 19000 : 6000), "Window close must complete within its shutdown allowance");
    if (stuck) assert.ok(elapsedMs >= 11000, "Normal cleanup receives its full grace period");
    app = await launch();
    assert.equal(await app.evaluate(() => Boolean(globalThis.__sparkPortableSession?.key)), false,
      "A relaunched process cannot inherit the previous unlocked session");
    // The app is still starting here, so this is also a quit during startup. Where the quit meets the start is a
    // matter of timing: before the server answered, or while the page is still loading and the quit closes its window
    // (this fixture's quit hook closes the server as well). The app has to exit all the same (electron/main.js,
    // quitRequested). The app is this step's own from here on: when it does not exit it has been ended already, and
    // the last step below must not close it a second time.
    const relaunched = app; app = null;
    await exits(relaunched, "An app closed while it is still starting exits within 20 seconds");
    results.push({ stuck, elapsedMs, ...closing, restartHasKey: false });
  }
  writeFileSync(join(output, "proof.json"), JSON.stringify({ passed: true, realWindowClose: true, isolatedMockKey: true, results }, null, 2));
  console.log(`PASS: portable X-close locks credentials/grants, aborts runs, quits with auxiliary windows and bounds stalled cleanup; restart is locked. Proof: ${output}`);
  // An app still open here belongs to a step that failed. It is ended within the same limit, and a failure to end it
  // does not replace what that step said.
} finally { if (app) await ends(app).catch(() => {}); temp.cleanup(); }
