import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The windows need Electron, so this reads the source, as desktop-reopen.test.mjs does for the Dock. A quit while the
// app starts is driven by scripts/ui-portable-lifecycle.mjs, which closes a relaunched app while it is still starting.
// A page that refuses to unload (the first test) is read from the source only: no desktop check drives it. It was
// tried by hand with the real shell over a stand-in page, the Dock click driven by "activate" (Windows, 20 December
// 2026): the shell of 3.3.0 dropped the failed load of the window opened again, this one reports it.
const main = readFileSync(new URL("../electron/main.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
const between = (from, to) => { const start = main.indexOf(from); return start < 0 ? "" : main.slice(start, main.indexOf(to, start)); };
/** Where a whole line of the source stands in a piece of it; the line must be there, alone on its line and not commented out. */
const lineAt = (piece, line, message) => {
  const at = piece.split("\n").findIndex(candidate => candidate.trim() === line);
  assert.ok(at >= 0, message ?? `main.js has the line: ${line}`);
  return at;
};
const QUITTING = "if (quitRequested) { startCutShort(splash, error); window.destroy(); return; }";

test("a quit is noted when it is asked for, and only a page that refuses to unload takes the note back", () => {
  // The handler holds a quit back only to run the cleanup and then asks for it again. Outside the Fixer a hook that
  // never ends holds it for good while no other hook fails; the note then stays. Once the app has started, a Dock
  // click still makes its window, and a page load that fails is then taken for a start the quit cut short. The note
  // is read while the app starts and when the page of a window opened again fails to load (activate, createWindow,
  // loadMainPage). A page with unsaved text can refuse to unload when the quit closes its window: the quit is given
  // up and the app goes on. In 3.3.0 (the repair of 20 December 2026, fd8563f7) the note stayed then too, and a
  // window opened later whose page failed to load was destroyed with only app.start_cut_short in the log. The page
  // takes the note back at every unload it refuses, also while a quit is still held for its cleanup; before-quit sets
  // it again for that quit.
  assert.match(main, /^app\.on\("before-quit", \(event\) => \{\n  quitRequested = true;\n/m, "before the cleanup can hold the quit back");
  assert.match(main, /^let quitRequested = false;$/m);
  const made = between("function createWindow(url, splash = null) {", "\n}\n");
  assert.ok(made.length > 0, "main.js makes the app window in createWindow");
  // The listener takes no event: it must not overrule the page, only note that the quit is over.
  lineAt(made, 'window.webContents.on("will-prevent-unload", () => { quitRequested = false; });', "the page of the app window takes the note back");
  assert.equal(main.match(/\bquitRequested\s*(?:[-+*/%&|^]|&&|\|\||\?\?)?=(?!=)/g).length, 3, "assigned at its declaration, in before-quit and by that page, nowhere else");
  assert.equal(main.match(/app\.on\("before-quit"/g).length, 1, "and there is one place a quit begins");
  assert.equal(main.match(/"will-prevent-unload"/g).length, 1, "and one place a page ends it");
});

test("a start the quit cut short says so in the log, closes the splash and opens no window", () => {
  const body = between("function startCutShort(splash, error) {", "\n}\n");
  assert.ok(body.length > 0, "main.js has startCutShort");
  // Whole lines, as for the three questions below: a line that is commented out is not there.
  const logs = body.split("\n").some(line => line.trim().startsWith('desktopLog("info", "app.start_cut_short", '));
  assert.ok(logs, "app.started and app.exit may be missing for such a start");
  lineAt(body, "closeSplash(splash);");
  assert.doesNotMatch(body, /showFailure|createWindow|new BrowserWindow/);
});

test("a page whose load the quit cut short is not reported as a failed start", () => {
  // A quit closes the window under the page that is still loading, and loadURL rejects (ERR_FAILED) before the window
  // is gone. Since the redesign (840a18e8, 19 December 2026) that opened the window reporting a failed start, after
  // the quit had asked the others to close, and the process stayed for it. With the real shell over a stand-in
  // server that stays up and a page that takes 800 ms: 24 of 24 launches closed during the load never exited
  // (20 December 2026, found by a 15-minute timeout of the lifecycle check in a whole run of the desktop suite).
  const load = between("function loadMainPage(", "\n}\n");
  assert.ok(load.length > 0, "main.js loads the app page in loadMainPage");
  const failed = load.slice(load.indexOf(".catch(error => {")).split("\n");
  const guard = lineAt(failed.join("\n"), QUITTING, "the catch of the page load asks whether the app is quitting");
  const report = failed.findIndex(line => line.includes("showFailure(error)")), logged = failed.findIndex(line => line.includes("app.window_load_failed"));
  assert.ok(report >= 0 && logged >= 0, "the catch still reports a load that failed while the app goes on");
  assert.ok(guard < report, "the question stands before the window is opened");
  assert.ok(guard < logged, "and before the load is logged as an error");
});

test("startup opens no window once a quit was asked for", () => {
  const startup = between("const url = serverUrl = await startServer();", "startupInProgress = false;").split("\n");
  assert.ok(startup.length > 1, "main.js starts the server, then opens the window");
  assert.equal(startup[1].trim(), "if (quitRequested) { startCutShort(splash); return; }", "a server that answered after the quit began gets no window");
  const opened = startup.findIndex(line => line.includes("createWindow(url, splash)"));
  assert.ok(opened > 1, "the window is opened after that question");
  const caught = startup.findIndex(line => line.trim() === "} catch (error) {");
  assert.ok(caught > opened, "startup catches a failed start");
  assert.equal(startup[caught + 1].trim(), "if (quitRequested) { startCutShort(splash, error); return; }", "and a start the quit cut short is not reported as failed");
  assert.ok(startup.slice(caught).some(line => line.includes("showFailure(error)")), "a start that failed while the app goes on still is");
});
