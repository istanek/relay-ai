import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The windows need Electron, so this reads the source, as desktop-reopen.test.mjs does for the Dock. A quit while the
// app starts is driven by scripts/ui-portable-lifecycle.mjs, which closes a relaunched app while it is still starting.
// A page that refuses to unload at a quit is driven by scripts/ui-quit-unsaved.mjs. That the refusal takes the note
// back (the first test), and the failed load reported afterwards, are read from the source only. They were tried by
// hand with the real shell over a stand-in page, the Dock click driven by "activate" (Windows, 20 December 2026):
// the shell of 3.3.0 dropped the failed load of the window opened again, this one reports it.
const main = readFileSync(new URL("../electron/main.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
/** The source from one anchor up to another. Empty when either is missing, so that a lost anchor fails the test that asked. */
const between = (from, to) => {
  const start = main.indexOf(from), end = start < 0 ? -1 : main.indexOf(to, start);
  return end < 0 ? "" : main.slice(start, end);
};
/** No block comment is open at a line of a piece: one opened on an earlier line and not closed yet would hide the line. */
const notInComment = (lines, at, what) => {
  const open = lines.slice(0, at).reduce((depth, earlier) => depth + earlier.split("/*").length - earlier.split("*/").length, 0);
  assert.equal(open, 0, `no block comment is open around ${what}`);
};
/**
 * Where a line of code stands in a piece of the source. The line is compared with its indentation, so one that is
 * commented out with //, or moved into a nested block, is not there; one inside a block comment is refused as well.
 */
const codeAt = (piece, line, message) => {
  const lines = piece.split("\n"), at = lines.indexOf(line);
  assert.ok(at >= 0, message ?? `main.js has the line: ${line.trim()}`);
  notInComment(lines, at, `the line: ${line.trim()}`);
  return at;
};
const LISTENER = '  window.webContents.on("will-prevent-unload", () => { quitRequested = false; });';
const QUITTING = "    if (quitRequested) { startCutShort(splash, error); window.destroy(); return; }";

test("a quit is noted when it is asked for, and only a page that refuses to unload takes the note back", () => {
  // The handler holds a quit back to ask the app window to close, then to run the cleanup, and asks for it again
  // each time. A page that never answers holds it for good, and outside the Fixer so does a hook that never ends
  // while no other hook fails; the note then stays. Once the app has started, a Dock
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
  // With its two spaces the line stands in the body of createWindow itself, not in a nested block. The listener
  // takes no event: it must not overrule the page, only note that no quit is closing the windows.
  codeAt(made, LISTENER, "the page of the app window takes the note back");
  assert.equal(main.match(/\bquitRequested\s*(?:[-+*/%&|^]|&&|\|\||\?\?)?=(?!=)/g).length, 3, "assigned at its declaration, in before-quit and by that page, nowhere else");
  assert.equal(main.match(/app\.on\("before-quit"/g).length, 1, "and there is one place a quit begins");
  assert.equal(main.match(/["'`]before-quit["'`]/g).length, 1, "however a second listener were written");
  // The second is the quit that waits for the window (quit-asks-the-window.test.mjs); it takes no event either.
  const listening = /\.(?:on|once|addListener|prependListener|prependOnceListener)\(["'`]will-prevent-unload["'`]/g;
  assert.equal(main.match(listening).length, 2, "and two listeners of it in main.js, neither of which overrules the page");
});

test("a start the quit cut short says so in the log, closes the splash and opens no window", () => {
  const body = between("function startCutShort(splash, error) {", "\n}\n");
  assert.ok(body.length > 0, "main.js has startCutShort");
  // The whole body: nothing in it can be commented out, made to depend on the splash (a window opened again has none)
  // or joined by something that opens a window. app.started and app.exit may be missing for such a start, so the log
  // line is all that tells it.
  assert.deepEqual(body.split("\n"), [
    "function startCutShort(splash, error) {",
    '  desktopLog("info", "app.start_cut_short", error === undefined ? {} : { error: String(error?.message ?? error).slice(0, 300) });',
    "  closeSplash(splash);",
  ]);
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
  const failed = load.slice(load.indexOf("  }).catch(error => {")).split("\n");
  assert.equal(failed[1], "    if (window.isDestroyed() || mainWindow !== window) return;", "the catch leaves a window that is gone to itself");
  const guard = codeAt(failed.join("\n"), QUITTING, "the catch of the page load asks whether the app is quitting");
  assert.ok(guard > 1 && failed.slice(2, guard).every(line => line.startsWith("    // ")), "and asks it before it does anything about a live window");
  const report = codeAt(failed.join("\n"), "    showFailure(error);", "the catch still reports a load that failed while the app goes on");
  const logged = failed.findIndex(line => line.startsWith('    desktopLog("error", "app.window_load_failed", '));
  assert.ok(logged >= 0, "and still logs it as an error");
  notInComment(failed, logged, "the error log of the load catch");
  assert.ok(guard < report, "the question stands before the window is opened");
  assert.ok(guard < logged, "and before the load is logged as an error");
  // The definition and three places: the two that ask about a quit first (here and in the startup) and the catch of
  // the Dock click, which does not. A fourth place has to decide what it does while the app is quitting.
  assert.equal(main.match(/\bshowFailure\(/g).length, 4, "the window that reports a failed start is opened from three places");
});

test("startup opens no window once a quit was asked for", () => {
  const piece = between("    const url = serverUrl = await startServer();", "    startupInProgress = false;"), startup = piece.split("\n");
  // The first line whole, so that nothing after the call can open a comment over the question.
  assert.equal(startup[0], "    const url = serverUrl = await startServer();", "main.js starts the server, then opens the window");
  const asked = codeAt(piece, "    if (quitRequested) { startCutShort(splash); return; }", "a server that answered after the quit began gets no window");
  assert.equal(asked, 1, "and that is asked as soon as the server has answered");
  const opened = codeAt(piece, "    createWindow(url, splash);", "the window is opened");
  assert.ok(opened > asked, "after that question");
  assert.ok(startup.slice(asked + 1, opened).every(line => !/\bawait\b/.test(line)), "with nothing awaited in between, where a quit would arrive unasked");
  const caught = startup.indexOf("  } catch (error) {");
  assert.ok(caught > opened, "startup catches a failed start");
  const askedAgain = codeAt(piece, "    if (quitRequested) { startCutShort(splash, error); return; }", "and a start the quit cut short is not reported as failed");
  assert.equal(askedAgain, caught + 1, "which the catch asks before anything else");
  const report = codeAt(piece, "    showFailure(error);", "a start that failed while the app goes on still is");
  assert.ok(report > askedAgain, "after that question");
  assert.ok(startup.slice(askedAgain + 1, report).every(line => !/\bawait\b/.test(line)), "again with nothing awaited in between");
});
