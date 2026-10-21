import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deferredDeletes, UNDO_DELETE_MS } from "../lib/undoableDelete.ts";

/**
 * One click on × deleted a chat for good, with its runs and the snapshots that undo its file edits; the × sits beside
 * the rename pencil (audit 2026-10-21). The chat now leaves the list at once and is deleted ten seconds later.
 */
function fixture(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const committed = [], shown = [];
  const deletes = deferredDeletes(item => committed.push(item), item => shown.push(item));
  return { deletes, committed, shown };
}

test("a deletion waits ten seconds, and Undo within them deletes nothing", t => {
  const { deletes, committed, shown } = fixture(t);
  assert.equal(UNDO_DELETE_MS, 10_000);
  deletes.schedule("chat-a");
  t.mock.timers.tick(UNDO_DELETE_MS - 1);
  assert.deepEqual(committed, [], "nothing is deleted before the time is up");
  assert.equal(deletes.undo(), "chat-a");
  t.mock.timers.tick(UNDO_DELETE_MS);
  assert.deepEqual(committed, [], "an undone deletion never happens");
  assert.deepEqual(shown, ["chat-a", null], "the toast appears and goes");
  assert.equal(deletes.undo(), null, "nothing left to undo");
});

test("the time running out, Delete now, or a second deletion sends it, exactly once", t => {
  const { deletes, committed } = fixture(t);
  deletes.schedule("chat-a");
  t.mock.timers.tick(UNDO_DELETE_MS);
  assert.deepEqual(committed, ["chat-a"]);
  deletes.schedule("chat-b");
  deletes.flush();
  assert.deepEqual(committed, ["chat-a", "chat-b"], "Delete now");
  deletes.schedule("chat-c");
  deletes.schedule("chat-d");
  assert.deepEqual(committed, ["chat-a", "chat-b", "chat-c"], "one waits at a time: the second sends the first");
  t.mock.timers.tick(UNDO_DELETE_MS * 3);
  assert.deepEqual(committed, ["chat-a", "chat-b", "chat-c", "chat-d"], "and no timer fires twice");
  deletes.schedule("chat-e");
  assert.equal(deletes.take(), "chat-e", "a closing page takes it to delete another way");
  t.mock.timers.tick(UNDO_DELETE_MS);
  assert.deepEqual(committed, ["chat-a", "chat-b", "chat-c", "chat-d"]);
});

test("both apps delete through the Undo toast, never straight from ×", () => {
  // The apps have no component harness here, so this pins their wiring at the source.
  const relay = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(relay, /if \(!learned\.memories\) \{ scheduleRemove\(\{ id, title, forget: false \}\); return; \}/);
  assert.match(relay, /setChatToDelete\(null\); scheduleRemove\(\{ id: target\.id, title: target\.title, forget: forgetToo \}\);/);
  assert.doesNotMatch(relay, /if \(!learned\.memories\) \{ void removeConversation\(id\); return; \}/);
  assert.match(relay, /conversation\.id !== pendingDelete\?\.id/, "the chat leaves the list at once");
  assert.match(relay, /className="sp-undo-toast" role="status">.*onClick=\{undoRemove\}>Undo<\/button>.*onClick=\{deletes\.flush\}>Delete now<\/button>/);
  const fixer = readFileSync(new URL("../app/portable/page.tsx", import.meta.url), "utf8");
  assert.match(fixer, /onClick=\{\(\) => scheduleRemove\(chat\)\}>/);
  assert.doesNotMatch(fixer, /onClick=\{\(\) => void removeConversation\(chat\)\}/);
  assert.match(fixer, /const listed = conversations\.filter\(chat => chat\.id !== pendingDelete\?\.chat\.id\);/);
  assert.match(fixer, /className="pf-undo-toast" role="status">.*onClick=\{undoRemove\}>Undo<\/button>/);
  for (const source of [relay, fixer]) assert.match(source, /addEventListener\("pagehide", leave\)/, "a window closing within the Undo time still deletes");
});
