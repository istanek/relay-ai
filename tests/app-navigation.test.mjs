import test from "node:test";
import assert from "node:assert/strict";
import { protectAppNavigation } from "../electron/app-navigation.js";

function fixture(shellPath) {
  const events = new Map(), opened = [];
  let popup;
  protectAppNavigation({ on: (name, handler) => events.set(name, handler), setWindowOpenHandler: handler => { popup = handler; } }, "http://127.0.0.1:3210", value => { opened.push(value); }, shellPath);
  return { opened, popup: value => popup({ url: value }), emit(name, value) { let prevented = false; events.get(name)({ preventDefault() { prevented = true; } }, value); return prevented; } };
}

test("a same-origin generated page cannot replace the chat shell with Next 404", () => {
  const app = fixture();
  for (const path of ["/todo.html", "/docs/notes.md", "/api/settings", "/%2e%2e/todo.html", "/portable"]) {
    assert.equal(app.emit("will-navigate", `http://127.0.0.1:3210${path}`), true, path);
    assert.equal(app.emit("will-redirect", `http://127.0.0.1:3210${path}`), true, path);
    assert.deepEqual(app.popup(`http://127.0.0.1:3210${path}`), { action: "deny" });
  }
  assert.deepEqual(app.opened, [], "The app origin is never handed to a default browser without its session.");
  assert.equal(app.emit("will-navigate", "http://127.0.0.1:3210/"), false);
  assert.equal(app.emit("will-navigate", "http://127.0.0.1:3210/?view=chat#answer"), false);
});

test("portable navigation permits its selected shell without exposing the normal harness or API pages", () => {
  const app = fixture("/portable");
  for (const path of ["/portable", "/portable?view=chat#answer"]) {
    assert.equal(app.emit("will-navigate", `http://127.0.0.1:3210${path}`), false, path);
    assert.equal(app.emit("will-redirect", `http://127.0.0.1:3210${path}`), false, path);
  }
  for (const path of ["/", "/?view=chat", "/portable/", "/portable/../", "/api/portable", "/api/conversations", "/todo.html"]) {
    assert.equal(app.emit("will-navigate", `http://127.0.0.1:3210${path}`), true, path);
    assert.equal(app.emit("will-redirect", `http://127.0.0.1:3210${path}`), true, path);
    assert.deepEqual(app.popup(`http://127.0.0.1:3210${path}`), { action: "deny" });
  }
  assert.equal(app.emit("will-navigate", "http://user:secret@127.0.0.1:3210/portable"), true);
  assert.equal(app.emit("will-redirect", "https://example.com/portable"), true);
  assert.deepEqual(app.opened, []);
});

test("external user links open outside the shell, but redirects and unsafe schemes never gain that capability", () => {
  const app = fixture();
  assert.equal(app.emit("will-navigate", "https://example.com/document"), true);
  assert.deepEqual(app.popup("http://example.com/document"), { action: "deny" });
  assert.equal(app.emit("will-redirect", "https://example.com/redirect"), true);
  for (const href of ["file:///C:/private.html", "javascript:alert(1)", "data:text/html,hello", "https://user:password@example.com", "invalid-url"]) {
    assert.equal(app.emit("will-navigate", href), true);
    assert.deepEqual(app.popup(href), { action: "deny" });
  }
  assert.equal(app.emit("will-attach-webview"), true);
  assert.deepEqual(app.opened, ["https://example.com/document", "http://example.com/document"]);
});
