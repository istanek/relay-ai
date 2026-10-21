import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("reopening the app window from the Dock uses the server already running", () => {
  // activate called startServer() again: a new port and session token, and a cached import of server.js, so nothing
  // listened there and a Dock click with only an auxiliary window open waited 30 s, then threw (macOS preview, 18 Oct).
  const main = readFileSync(new URL("../electron/main.js", import.meta.url), "utf8");
  const start = main.indexOf('app.on("activate"'), activate = main.slice(start, main.indexOf("\n  });", start));
  assert.ok(activate.length > 0, "main.js handles activate");
  assert.doesNotMatch(activate, /startServer\(/, "a second server is never started");
  assert.match(activate, /if \(!serverUrl\) return;/, "after a failed start there is nothing to reopen; the failure is already shown");
  assert.match(activate, /try \{ createWindow\(serverUrl\); \}\s*catch \(error\) \{[\s\S]*showFailure\(error\);/, "and a failure to reopen is shown, not thrown into the event loop");
  assert.match(main, /const url = serverUrl = await startServer\(\);/, "the URL is the one startup opened");
});
