import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tempWorkspace } from "../tests/helpers.mjs";

// A quit meets a page that refuses to unload, as the code editor and the task editor do while they hold unsaved text.
// The real desktop entry point runs over a tiny local page in an isolated profile, once as Relay and once as the
// Fixer. The quit has to end there with nothing stopped: no cleanup hook has run, the database is not closed, the
// Fixer is not locked, the server still answers the page, and the window comes to the front. The quit asked for after
// the page lets go closes the window, then runs the cleanup once, closes the database after it and exits.
// A page that does not answer at all is not driven here. As the app is run Chromium closes it after about a second;
// under this check's debugger it holds the quit, and Electron's report of that came in two of three tries on this
// fixture, which a check may not rest on. Both were tried by hand (20 December 2026).
// In 3.3.0 the cleanup ran and the database was closed before the page was asked; the window stayed over an app in
// which requests that read the database (chats, tasks) answered 500 (the real shell over its own server, 20 December
// 2026).
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const temp = tempWorkspace(), output = join(root, "tests/.tmp/ui-quit-unsaved");
const { _electron } = await import(pathToFileURL(process.env.SPARK_PLAYWRIGHT_MODULE).href);
mkdirSync(output, { recursive: true });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const endTree = child => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform !== "win32") { child.kill("SIGKILL"); return; }
  const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
  if (spawnSync(taskkill, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).status !== 0) child.kill();
};
const results = [];
let running;
try {
  for (const fixer of [false, true]) {
    const fixture = join(temp.path, fixer ? "fixer" : "relay");
    mkdirSync(fixture, { recursive: true });
    cpSync(join(root, "electron"), join(fixture, "electron"), { recursive: true });
    mkdirSync(join(fixture, "build"));
    for (const icon of ["icon.png", "icon.ico", "fixer-icon.png", "fixer-icon.ico"]) cpSync(join(root, "build", icon), join(fixture, "build", icon));
    const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
    writeFileSync(join(fixture, "package.json"), JSON.stringify({ name: "isolated-quit-unsaved-fixture", version, type: "module", main: "electron/main.js" }));
    const standalone = join(fixture, ".next/standalone"); mkdirSync(standalone, { recursive: true });
    const trace = join(fixture, "trace.txt"), log = join(fixture, "profile/logs/spark-chat.log");
    // The page holds "unsaved text" after a click on Edit and lets go after a click on Save. Its script is a file of its
    // own. What the shell stops at a quit leaves a line in the trace: the cleanup hook, the database, the Fixer's lock.
    // The check adds a line for the app window's closing.
    writeFileSync(join(standalone, "server.js"), `
      import { createServer } from "node:http";
      import { appendFileSync } from "node:fs";
      const page = '<!doctype html><title>Unsaved text</title><button id="edit">Edit</button><button id="save">Save</button><script src="/page.js"></script>';
      const script = 'const keep = event => { event.preventDefault(); event.returnValue = ""; };'
        + 'document.getElementById("edit").addEventListener("click", () => window.addEventListener("beforeunload", keep));'
        + 'document.getElementById("save").addEventListener("click", () => window.removeEventListener("beforeunload", keep));';
      const server = createServer((request, response) => {
        const isScript = request.url === "/page.js";
        response.writeHead(200, { "content-type": isScript ? "text/javascript" : "text/html" });
        response.end(isScript ? script : page);
      });
      server.listen(Number(process.env.PORT), "127.0.0.1");
      const stopped = name => appendFileSync(${JSON.stringify(trace)}, name + "\\n");
      globalThis.__sparkChatShutdown = () => new Promise(resolve => { stopped("cleanup"); server.closeAllConnections(); server.close(resolve); });
      globalThis.sparkChatDb = { exec() {}, close() { stopped("database closed"); } };
      globalThis.__sparkLockPortableSession = () => stopped("locked");
      globalThis.__quitTrace = stopped;
    `);
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (/KEY|TOKEN|SECRET|PASSWORD|^(?:SPARK_|LLM_|TYPESAFE_|SEARCH_|X_SEARCH_|IMAGE_GENERATOR_|REDUCER_|LLAMA_|OLLAMA_|AGENT_|GOOGLE_|MCP_|HF_|HUGGING|NEXT_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i.test(key)) delete env[key];
    Object.assign(env, fixer ? { SPARK_PORTABLE_FIXER: "1", SPARK_PORTABLE_ROOT: fixture } : { SPARK_CHAT_PROFILE: join(fixture, "profile") });
    const app = await _electron.launch({ executablePath: join(root, "node_modules/electron/dist/electron.exe"), args: [fixture], cwd: fixture, env, timeout: 30000 });
    running = app.process();
    const child = running, alive = () => child.exitCode === null && child.signalCode === null;
    const traced = () => existsSync(trace) ? readFileSync(trace, "utf8").split("\n").filter(Boolean) : [];
    // A line the shell is still writing does not parse yet; it is read again on the next look.
    const logged = () => existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).flatMap(line => { try { return [JSON.parse(line).event]; } catch { return []; } }) : [];
    const untilLogged = async (event, seconds) => { for (let index = 0; index < seconds * 10 && !logged().includes(event); index++) await sleep(100); };
    const quit = () => app.evaluate(({ app: electronApp }) => { electronApp.quit(); }).catch(() => {});
    const exits = async () => {
      const asked = Date.now();
      while (alive() && Date.now() - asked < 20000) await sleep(100);
      const exited = !alive();
      endTree(child);
      return { exited, seconds: Math.round((Date.now() - asked) / 100) / 10 };
    };
    // Playwright answers a beforeunload dialog by itself when nobody listens, after the shell has; that answer throws.
    app.on("window", opened => opened.on("dialog", () => {}));
    let page;
    for (let index = 0; index < 200 && !page; index++) {
      page = app.windows().find(candidate => !candidate.isClosed() && candidate.url().startsWith("http"));
      if (!page) await sleep(100);
    }
    assert.ok(page, "The app window opened on the fixture page");
    page.on("dialog", () => {});
    await page.waitForSelector("#edit");
    // The first thing written when the window closes, before the shell's own listeners run.
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (window.webContents.getURL().startsWith("http")) window.prependOnceListener("closed", () => globalThis.__quitTrace("window closed"));
      }
    });
    const appWindow = action => app.evaluate(({ BrowserWindow }, what) => {
      const window = BrowserWindow.getAllWindows().find(candidate => candidate.webContents.getURL().startsWith("http"));
      if (!window) return null;
      if (what === "minimize") window.minimize();
      return { minimized: window.isMinimized() };
    }, action);

    // A real click: a page may refuse to unload only after the user has acted in it.
    await page.click("#edit");
    assert.deepEqual(traced(), [], "Nothing is stopped while the app runs");
    await appWindow("minimize");
    for (let index = 0; index < 30 && !(await appWindow())?.minimized; index++) await sleep(100);
    assert.equal((await appWindow())?.minimized, true, "The window is minimised before the quit is asked for");

    await quit();
    // Long enough for a shell that stops things first to have stopped them (the cleanup of this fixture is immediate).
    await untilLogged("app.quit_refused", 4);
    await sleep(1500);
    assert.ok(alive(), "The app goes on after a page refused the quit");
    assert.deepEqual(traced(), [], "A quit the page refused has stopped nothing: no cleanup, no closed database, no lock, and the window is open");
    assert.equal(logged().includes("app.quit"), false, "and the cleanup was never begun");
    assert.ok(logged().includes("app.quit_refused"), "The log says that a page refused the quit");
    assert.deepEqual(await appWindow(), { minimized: false }, "The window with the unsaved text is still there and has come to the front");
    assert.equal(await page.evaluate(() => fetch("/page.js").then(response => response.status)), 200, "and its server still answers it");

    // The same quit again after the page has let go.
    await page.click("#save");
    await quit();
    const { exited, seconds } = await exits();
    assert.ok(exited, "The app exits within 20 seconds once the page lets go");
    const stops = traced();
    assert.equal(stops.filter(stop => stop === "cleanup").length, 1, "The cleanup ran once");
    assert.equal(stops.filter(stop => stop === "database closed").length, 1, "The database was closed once");
    assert.ok(stops.indexOf("cleanup") < stops.indexOf("database closed"), "and after the cleanup");
    assert.equal(stops[0], "window closed", "The window closed before anything was stopped");
    if (fixer) assert.equal(stops[1], "locked", "The Fixer was locked as soon as its window had closed, before the cleanup");
    else assert.equal(stops.includes("locked"), false, "Relay has no session to lock");
    const events = logged();
    assert.ok(events.indexOf("app.quit") > events.indexOf("app.quit_refused"), "The log has the quit that went through after the one that was refused");
    results.push({ product: fixer ? "Fixer" : "Relay", refusedQuitStopped: [], secondQuitStopped: stops, secondQuitSeconds: seconds });
  }
  writeFileSync(join(output, "proof.json"), JSON.stringify({ passed: true, realShell: true, standInPage: true, results }, null, 2));
  console.log(`PASS: a quit that a page with unsaved text refuses stops nothing, in Relay and in the Fixer; the quit after it closes the window, runs the cleanup once and exits. Proof: ${output}`);
} finally { if (running) endTree(running); temp.cleanup(); }
