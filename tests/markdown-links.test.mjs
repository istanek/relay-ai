import test from "node:test";
import assert from "node:assert/strict";
import { markdownLink, markdownFileTarget } from "../lib/client/markdownLinks.ts";

test("generated file links resolve into the owning run's preview, including the reported todo.html link", () => {
  const owner = { id: "worker-run", workspace: "C:\\test-workspace" };
  assert.deepEqual(markdownFileTarget("todo.html", owner), { kind: "file", path: "todo.html", root: owner.workspace, runId: owner.id, view: "current" });
  assert.deepEqual(markdownLink("./docs/project%20notes.md#summary"), { kind: "file", path: "docs/project notes.md" });
  assert.deepEqual(markdownLink("assets\\preview.png"), { kind: "file", path: "assets/preview.png" });
  assert.deepEqual(markdownLink("index.html?mode=demo#start"), { kind: "file", path: "index.html" });
  assert.equal(markdownFileTarget("todo.html"), null, "A link without a persisted run cannot choose the workspace.");
  assert.equal(markdownFileTarget("https://example.com/todo.html", owner), null);
  assert.equal(markdownFileTarget("todo.html", { id: "other-run", workspace: "D:\\other" }).root, "D:\\other", "The same cached Markdown resolves against this turn, not a previous chat.");
});

test("untrusted Markdown cannot select an absolute path, app route, traversal or local URI", () => {
  for (const href of [undefined, "", "#heading", "?query", "/todo.html", "/api/settings", "../secret.txt", "docs/../../secret.txt", "%2e%2e/secret.txt", "%2fsecret.txt", "%5c%5cserver/share.txt", "C:/private/file.html", "C%3a/private/file.html", "file:///C:/private/file.html", "sandbox:/mnt/data/todo.html", "javascript:alert(1)", "data:text/html,hello", "//external.test/path", "\u0000todo.html", "%00todo.html", "%zz", "https://user:pass@example.com/a"]) {
    assert.equal(markdownLink(href), null, String(href));
  }
});

test("explicit HTTP(S) links remain external and never become workspace files", () => {
  assert.deepEqual(markdownLink("https://example.com/docs?q=code#intro"), { kind: "external", href: "https://example.com/docs?q=code#intro" });
  assert.deepEqual(markdownLink("http://localhost:8080/preview"), { kind: "external", href: "http://localhost:8080/preview" });
});
