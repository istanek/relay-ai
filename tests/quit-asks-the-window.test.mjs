import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// The windows need Electron, so this reads the source, as quit-during-startup.test.mjs does. A page that refuses to
// unload is driven by scripts/ui-quit-unsaved.mjs with the real shell, as Relay and as the Fixer. A page that does
// not answer, and one whose process is gone, were tried by hand and are pinned here only by the body of the function.
const main = readFileSync(new URL("../electron/main.js", import.meta.url), "utf8").replaceAll("\r\n", "\n");
/** The source from one anchor up to another. Empty when either is missing, so that a lost anchor fails the test that asked. */
const between = (from, to) => {
  const start = main.indexOf(from), end = start < 0 ? -1 : main.indexOf(to, start);
  return end < 0 ? "" : main.slice(start, end);
};

test("a quit asks the app window to close before it stops anything", () => {
  // A page with unsaved text refuses to unload. In 3.3.0 the cleanup had run and the database was closed by then: the
  // window stayed over an app in which requests that read the database (chats, tasks) answered 500 (20 December 2026).
  const handler = between('app.on("before-quit", (event) => {', "\n});\n").split("\n");
  assert.deepEqual(handler.slice(0, 3), [
    'app.on("before-quit", (event) => {',
    "  quitRequested = true;",
    "  if (quitWaitsForWindow(event)) return;",
  ], "the handler notes the quit, then asks the window and waits for it");
  // What the handler stops, as lines of code with their indentation, none of them commented out by // or inside a
  // block comment, each after the question, and in this order: the hold for the cleanup, the hooks, then the database.
  const code = (at, what) => {
    assert.ok(at > 2, `after the window was asked: ${what}`);
    const open = handler.slice(0, at).reduce((depth, earlier) => depth + earlier.split("/*").length - earlier.split("*/").length, 0);
    assert.equal(open, 0, `no block comment is open around: ${what}`);
    return at;
  };
  const line = text => code(handler.indexOf(text), text.trim());
  line("  spectreSupervisor?.stop(); spectreSupervisor = undefined;");
  line("  if (portable) lockPortableSession();");
  const hold = code(handler.findIndex(text => text.startsWith("  if (!readyToQuit && (globalThis.__sparkChatShutdown || ")), "the question whether a cleanup is owed");
  assert.equal(handler[hold + 1], "    event.preventDefault();", "the quit is held while the cleanup runs");
  const begun = line("      shutdownStarted = true;");
  const hooks = code(handler.findIndex(text => text.startsWith("      const stops = [globalThis.__sparkChatShutdown, ")), "the cleanup hooks");
  const database = line("    globalThis.sparkChatDb?.close?.();");
  assert.ok(hold < begun && begun < hooks && hooks < database, "the hooks are started before the database is closed");
  assert.equal(main.match(/\bquitWaitsForWindow\(/g).length, 2, "the question is asked in that one place");
});

test("the quit waits for the window's answer, and a refusal ends it with nothing done", () => {
  // The whole body. A window that closed asks for the quit again, which then finds no window to ask. The page that
  // refuses is not overruled (the listener takes no event): its window comes to the front and the log gets a line. A
  // page that does not answer is waited for, and only one whose process is gone has its window closed.
  assert.deepEqual(between("function quitWaitsForWindow(event) {", "\n}\n").split("\n"), [
    "function quitWaitsForWindow(event) {",
    "  const window = mainWindow;",
    "  if (!window || window.isDestroyed()) return false;",
    "  event.preventDefault();",
    "  if (askedToClose === window) return true;",
    "  askedToClose = window;",
    "  const page = window.webContents;",
    "  const answered = () => {",
    "    if (askedToClose === window) askedToClose = null;",
    '    window.removeListener("closed", closed);',
    '    window.removeListener("unresponsive", unanswered);',
    '    if (!window.isDestroyed()) { page.removeListener("will-prevent-unload", refused); page.removeListener("render-process-gone", gone); }',
    "  };",
    "  const toFront = () => { if (window.isMinimized()) window.restore(); window.show(); window.focus(); };",
    "  const when = () => shutdownStarted ? { afterCleanup: true } : {};",
    "  const closed = () => { answered(); app.quit(); };",
    '  const refused = () => { answered(); desktopLog("info", "app.quit_refused", when()); toFront(); };',
    '  const unanswered = () => { desktopLog("warn", "app.quit_unanswered", when()); toFront(); };',
    "  const gone = () => { if (!window.isDestroyed()) window.destroy(); };",
    '  window.once("closed", closed);',
    '  window.once("unresponsive", unanswered);',
    '  page.once("will-prevent-unload", refused);',
    '  page.once("render-process-gone", gone);',
    "  window.close();",
    "  return true;",
  ]);
});
