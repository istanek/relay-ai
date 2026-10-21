import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { backupRemovalNotice, chatDeleteQuery, deferredDeletes, serverHolds, UNDO_DELETE_MS } from "../lib/undoableDelete.ts";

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
  assert.match(relay, /if \(!learned\.memories\) \{ scheduleRemove\(\{ id, title, forget: false, backups: false \}\); return; \}/);
  assert.match(relay, /setChatToDelete\(null\); scheduleRemove\(\{ id: target\.id, title: target\.title, forget: forgetToo, backups: backupsToo \}\);/);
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

test("a deletion still on its way holds the next one back until it has finished, failed or not", async t => {
  // Fixer refuses a deletion while another is being sent; one sent meanwhile - Delete now, or the time running out -
  // was dropped without a word and the chat came back to the list (review 2026-10-21).
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const sent = [], answers = [];
  const settle = async () => { for (let turn = 0; turn < 5; turn++) await Promise.resolve(); };
  const deletes = deferredDeletes(item => { sent.push(item); return new Promise((resolve, reject) => answers.push({ resolve, reject })); });
  deletes.schedule("chat-a");
  deletes.schedule("chat-b");
  deletes.flush();
  assert.deepEqual(sent, ["chat-a"], "the second waits while the first is on its way");
  deletes.schedule("chat-c");
  t.mock.timers.tick(UNDO_DELETE_MS);
  await settle();
  assert.deepEqual(sent, ["chat-a"]);
  answers[0].reject(new Error("409"));
  await settle();
  assert.deepEqual(sent, ["chat-a", "chat-b"], "a failed deletion does not stop the next");
  answers[1].resolve();
  await settle();
  assert.deepEqual(sent, ["chat-a", "chat-b", "chat-c"], "each exactly once, in order");
  answers[2].resolve();
});

test("the server hears of a hold and its Undo in that order, however the requests would race", async () => {
  // A closing desktop window's keepalive DELETE is refused for want of its session; the server deletes what is still
  // held when the app quits (lib/heldDeletions.ts). An Undo that overtook its hold would leave the hold standing.
  const requests = [], answers = [];
  const settle = async () => { for (let turn = 0; turn < 5; turn++) await Promise.resolve(); };
  const tell = serverHolds((url, init) => { requests.push(`${init.method} ${url}`); return new Promise(resolve => answers.push(resolve)); });
  tell("chat a", { forget: true });
  tell("chat a", null);
  await settle();
  assert.deepEqual(requests, ["POST /api/conversations/chat%20a/hold?forget=1"], "Undo waits for the hold to arrive");
  answers[0]();
  await settle();
  assert.deepEqual(requests, ["POST /api/conversations/chat%20a/hold?forget=1", "DELETE /api/conversations/chat%20a/hold"]);
  answers[1]();
});

test("a held deletion is sent whatever the open chat is doing, and says why when it is refused", () => {
  // The run and the file edit Relay checked belong to the open chat - the deleted one left the screen - so a deletion
  // whose time ran out during a run was dropped without a word and the chat came back (review 2026-10-21).
  const relay = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(relay, /deferredDeletes<PendingChatDelete>\(item => removeRef\.current\(item\.id, \{ forget: item\.forget, backups: item\.backups \}, \{ title: item\.title \}\), setPendingDelete\)/);
  assert.match(relay, /const guarded = !held \|\| activeIdRef\.current === id;\s*const refusal = !guarded \? "" : running \?/, "the open chat's state stops only a deletion of the open chat");
  assert.match(relay, /if \(refusal\) \{ if \(held\) setUploadError\(`“\$\{held\.title\}” was not deleted\. \$\{refusal\}`\); return refusal; \}/);
  assert.match(relay, /if \(report\(\)\) setUploadError\(held \? `“\$\{held\.title\}” was not deleted\. \$\{message\}` : message\);/, "the server's refusal is shown wherever the user has gone");
  assert.doesNotMatch(relay, /item => void removeRef\.current\(item\.id, item\.forget\)/);
  const fixer = readFileSync(new URL("../app/portable/page.tsx", import.meta.url), "utf8");
  assert.match(fixer, /deferredDeletes<\{ chat: Conversation; wasActive: boolean \}>\(item => removeRef\.current\(item\.chat\), setPendingDelete\)/, "the commit's promise orders the deletions");
  assert.match(fixer, /if \(refusal\) \{ if \(mounted\.current\) setError\(`Could not delete "\$\{chat\.title\}": \$\{refusal\}`\); return; \}/);
  // Both tell the server what they hold, and what was undone.
  assert.match(relay, /deletes\.schedule\(\{ \.\.\.item, wasActive \}\);\s*holdOnServer\(item\.id, \{ forget: item\.forget, backups: item\.backups \}\);/);
  assert.match(relay, /const item = deletes\.undo\(\); if \(item\) holdOnServer\(item\.id, null\);/);
  assert.match(fixer, /deletes\.schedule\(\{ chat, wasActive \}\);\s*holdOnServer\(chat\.id, \{ forget: false \}\);/);
  assert.match(fixer, /const item = deletes\.undo\(\); if \(item\) holdOnServer\(item\.chat\.id, null\);/);
});

// Audit item 41 (2026-10-21): "Also remove it from backups" (lib/dbBackup.ts removeFromBackups), off unless ticked.
test("a choice made in the Undo toast changes what is deleted, not when", t => {
  const { deletes, committed, shown } = fixture(t);
  deletes.schedule({ id: "chat-a", backups: false });
  t.mock.timers.tick(UNDO_DELETE_MS - 1000);
  assert.deepEqual(deletes.amend(item => ({ ...item, backups: true })), { id: "chat-a", backups: true });
  assert.deepEqual(shown.at(-1), { id: "chat-a", backups: true }, "the toast shows the box ticked");
  t.mock.timers.tick(999);
  assert.deepEqual(committed, [], "the time is not restarted");
  t.mock.timers.tick(1);
  assert.deepEqual(committed, [{ id: "chat-a", backups: true }]);
  assert.equal(deletes.amend(item => ({ ...item, backups: false })), null, "nothing waits any more");
});

test("the DELETE and its hold spell the choice the same way, and backups=1 only when ticked", async () => {
  assert.equal(chatDeleteQuery(), "");
  assert.equal(chatDeleteQuery(null), "");
  assert.equal(chatDeleteQuery({ forget: false, backups: false }), "");
  assert.equal(chatDeleteQuery({ forget: true }), "?forget=1");
  assert.equal(chatDeleteQuery({ backups: true }), "?backups=1");
  assert.equal(chatDeleteQuery({ forget: true, backups: true }), "?forget=1&backups=1");
  const requests = [];
  const tell = serverHolds(async (url, init) => { requests.push(`${init.method} ${url}`); });
  tell("chat-a", { forget: false, backups: true });
  tell("chat-a", { forget: false, backups: false });
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
  assert.deepEqual(requests, ["POST /api/conversations/chat-a/hold?backups=1", "POST /api/conversations/chat-a/hold"], "unticking sends the hold again");
});

test("a backup that could not be rewritten is said, and all of them rewritten says nothing", () => {
  assert.equal(backupRemovalNotice("Key", undefined), null);
  assert.equal(backupRemovalNotice("Key", { removed: 3, failed: 0 }), null);
  assert.match(backupRemovalNotice("Key", { removed: 2, failed: 1 }), /^“Key” was deleted, but one backup could not be rewritten and may still hold it\. Settings › Diagnostics shows which and why\.$/);
  assert.match(backupRemovalNotice("Key", { removed: 0, failed: 2 }), /but 2 backups could not/);
});

test("Relay offers to remove the chat from backups in its dialog and its Undo toast, unticked each time", () => {
  // The apps have no component harness here, so this pins their wiring at the source.
  const relay = readFileSync(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(relay, /const \[backupsToo, setBackupsToo\] = useState\(false\);/);
  assert.match(relay, /setForgetToo\(false\); setBackupsToo\(false\);\s*setChatToDelete\(/, "a dialog opened again starts unticked");
  const dialog = relay.slice(relay.indexOf("<h2>Delete this chat?</h2>"), relay.indexOf("</footer>", relay.indexOf("<h2>Delete this chat?</h2>")));
  assert.match(dialog, /<span>Also remove it from backups<\/span>\s*<input type="checkbox" aria-label="Also remove it from backups" checked=\{backupsToo\} onChange=\{event => setBackupsToo\(event\.target\.checked\)\} \/>/);
  assert.match(dialog.replace(/\s+/g, " "), /Copies remain in the last 7 daily backups .* unless you also remove it from them below/);
  assert.match(dialog.replace(/\s+/g, " "), /Off unless you tick it, because the backups are how a chat deleted by mistake comes back\./);
  // Most chats go without the dialog: the toast offers the same choice for every deletion, and the server hears of it.
  assert.match(relay, /className="sp-undo-toast" role="status">.*<label className="sp-undo-backups"><input type="checkbox" checked=\{pendingDelete\.backups\} onChange=\{event => chooseBackups\(event\.target\.checked\)\} \/>Also remove it from backups<\/label>.*>Undo<\/button>/);
  assert.match(relay, /const chooseBackups = \(backups: boolean\) => \{ const item = deletes\.amend\(current => \(\{ \.\.\.current, backups \}\)\); if \(item\) holdOnServer\(item\.id, \{ forget: item\.forget, backups: item\.backups \}\); \};/);
  assert.match(relay, /fetch\(`\/api\/conversations\/\$\{encodeURIComponent\(id\)\}\$\{chatDeleteQuery\(choice\)\}`, \{ method: "DELETE" \}\)/);
  assert.match(relay, /fetch\(`\/api\/conversations\/\$\{encodeURIComponent\(item\.id\)\}\$\{chatDeleteQuery\(item\)\}`, \{ method: "DELETE", keepalive: true \}\)/, "a closing window keeps the choice");
  assert.match(relay, /const notice = choice\.backups \? backupRemovalNotice\(held\?\.title \?\? "The chat", result\.backups\) : null;\s*if \(notice && report\(\)\) setUploadError\(notice\);/);
  assert.match(relay, /onRetry=\{\(\) => removeConversation\(deleteRecovery\.id, \{ forget: deleteRecovery\.forget, backups: deleteRecovery\.backups \}\)\}/, "a retry after review keeps it");
  const recovery = readFileSync(new URL("../app/DeleteConversationRecovery.tsx", import.meta.url), "utf8");
  assert.match(recovery, /\{recovery\.backups && " It is also removed from the daily backups, as you chose\."\}/, "and says so");
});
