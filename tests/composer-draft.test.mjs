import test from "node:test";
import assert from "node:assert/strict";
import { consumeSentDraft, restoreUnsentDraft, retainQueuedMessages, createComposerDraftStore } from "../lib/client/composerDraft.ts";
import { chatCommand, createPendingChatCommands } from "../lib/client/conversationClient.ts";

test("a delayed refusal preserves both the rejected send and newer text/attachments", () => {
  const sent = { text: "Where is my website?", attachments: [{ id: "old", name: "original.png" }] };
  const current = { text: "Also use this picture.", attachments: [{ id: "new", name: "new.png" }, sent.attachments[0]] };
  const before = structuredClone({ sent, current });
  assert.deepEqual(restoreUnsentDraft(sent, current), { text: "Where is my website?\n\nAlso use this picture.", attachments: [sent.attachments[0], current.attachments[0]] });
  assert.deepEqual({ sent, current }, before);
  assert.deepEqual(restoreUnsentDraft(sent, sent), sent, "Do not duplicate an already restored draft");
  assert.deepEqual(restoreUnsentDraft(sent), sent);
  assert.equal(restoreUnsentDraft({ text: "", attachments: sent.attachments }, current).text, current.text);
});

function memoryStorage() {
  const values = new Map();
  return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}
const cancelled = (id = "chat-a") => chatCommand({ conversationId: id, message: { content: "Cancelled request", attachments: [{ id: "old-image" }] }, queuedMessageIds: ["queue-a"] });

test("a cancelled draft persists before the pending command disappears and survives reload with newer typing", () => {
  const storage = memoryStorage(), inbox = createPendingChatCommands(storage), drafts = createComposerDraftStore("main-drafts", storage), command = cancelled();
  inbox.remember(command); inbox.cancel(command);
  drafts.update({ "chat-a": { text: "Newer typing", attachments: [{ id: "new-image" }] } });
  inbox.finish(command, true, () => {
    drafts.restoreCommand(command);
    assert.equal(createPendingChatCommands(storage).get("chat-a").id, command.id, "the recovery source is still durable while the draft is persisted");
    assert.equal(createComposerDraftStore("main-drafts", storage).getSnapshot()["chat-a"].text, "Cancelled request\n\nNewer typing");
  });
  assert.equal(createPendingChatCommands(storage).get("chat-a"), undefined);
  const restored = createComposerDraftStore("main-drafts", storage).getSnapshot()["chat-a"];
  assert.deepEqual(restored.attachments.map(item => item.id), ["old-image", "new-image"]);
  assert.deepEqual(restored.queuedMessageIds, ["queue-a"]);
  assert.deepEqual(restored.restoredCommandIds, [command.id]);
});

test("crash between persisted draft and command removal restores exactly once, preserving later edits", () => {
  const storage = memoryStorage(), command = cancelled(), inbox = createPendingChatCommands(storage);
  inbox.remember(command); inbox.cancel(command);
  const first = createComposerDraftStore("main-drafts", storage);
  first.update({ "chat-a": { text: "Newer", attachments: [] } });
  assert.throws(() => inbox.finish(command, true, () => { first.restoreCommand(command); throw new Error("simulated renderer exit"); }), /renderer exit/);
  const reloaded = createComposerDraftStore("main-drafts", storage), pending = createPendingChatCommands(storage);
  reloaded.update(current => ({ ...current, "chat-a": { ...current["chat-a"], text: "User edited the recovered draft" } }));
  pending.finish(pending.get("chat-a"), true, () => reloaded.restoreCommand(command));
  assert.equal(createComposerDraftStore("main-drafts", storage).getSnapshot()["chat-a"].text, "User edited the recovered draft");
});

test("draft quota failure retains the pending cancellation and does not forget its payload", () => {
  const storage = memoryStorage(), command = cancelled(), inbox = createPendingChatCommands(storage);
  inbox.remember(command); inbox.cancel(command);
  let fail = true;
  const quota = { ...storage, setItem: (key, value) => { if (key === "main-drafts" && fail) throw new Error("QuotaExceededError"); storage.setItem(key, value); } };
  const drafts = createComposerDraftStore("main-drafts", quota);
  assert.throws(() => inbox.finish(command, true, () => drafts.restoreCommand(command)), /could not be saved/);
  assert.equal(createPendingChatCommands(storage).get("chat-a").body, command.body);
  assert.deepEqual(drafts.getSnapshot(), {});
  fail = false;
  inbox.finish(command, true, () => drafts.restoreCommand(command));
  assert.equal(createPendingChatCommands(storage).get("chat-a"), undefined);
  assert.equal(createComposerDraftStore("main-drafts", storage).getSnapshot()["chat-a"].text, "Cancelled request");
});

test("hydration is read-only, main and Fixer stay isolated, and consumption/deletion clears only its own draft", () => {
  const storage = memoryStorage(), main = createComposerDraftStore("main-drafts", storage), fixer = createComposerDraftStore("fixer-drafts", storage);
  main.update({ a: { text: "A", attachments: [] }, b: { text: "B", attachments: [] } });
  fixer.update({ a: { text: "Fixer A", attachments: [] } });
  const before = new Map(storage.values), hydrated = createComposerDraftStore("main-drafts", storage);
  assert.equal(hydrated.getSnapshot().a.text, "A"); assert.deepEqual(storage.values, before);
  hydrated.update(current => ({ ...current, a: consumeSentDraft(current.a, current.a) }));
  assert.deepEqual(Object.keys(createComposerDraftStore("main-drafts", storage).getSnapshot()), ["b"]);
  hydrated.update(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== "b")));
  assert.equal(storage.getItem("main-drafts"), null);
  assert.equal(createComposerDraftStore("fixer-drafts", storage).getSnapshot().a.text, "Fixer A");
});

test("blocked storage getter does not crash hydration and cannot acknowledge a restored command", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: Object.defineProperty({}, "sessionStorage", { get() { throw new Error("SecurityError"); } }) });
  try {
    const store = createComposerDraftStore("blocked");
    assert.deepEqual(store.getSnapshot(), {});
    assert.throws(() => store.restoreCommand(cancelled()), /could not be saved/);
  } finally { if (original) Object.defineProperty(globalThis, "window", original); else delete globalThis.window; }
});

test("rejected queued commands use the same persistence-before-forget boundary", () => {
  const storage = memoryStorage(), inbox = createPendingChatCommands(storage, "queue"), drafts = createComposerDraftStore("main-drafts", storage);
  const command = chatCommand({ action: "queue", conversationId: "chat-a", runId: "run-a", content: "Keep this queued text" });
  inbox.remember(command);
  inbox.finish(command, false, () => drafts.restoreCommand(command));
  assert.equal(createComposerDraftStore("main-drafts", storage).getSnapshot()["chat-a"].text, "Keep this queued text");
  assert.equal(createPendingChatCommands(storage, "queue").get("chat-a"), undefined);
});

test("oversized valid attachment and newer typing remain visible in RAM with a warning, without stale reload text", () => {
  const storage = memoryStorage();
  const quota = { ...storage, setItem: (key, value) => { if (value.length > 1024) throw new Error("QuotaExceededError"); storage.setItem(key, value); } };
  const drafts = createComposerDraftStore("main-drafts", quota);
  drafts.update({ a: { text: "Old text", attachments: [] }, b: { text: "Other chat", attachments: [] } });
  const attachment = { id: "large-document", kind: "document", text: "x".repeat(4096) };
  assert.throws(() => drafts.update(current => ({ ...current, a: { text: "New text", attachments: [attachment] } })), /kept in this window.*lost on reload/);
  assert.equal(drafts.getSnapshot().a.text, "New text"); assert.deepEqual(drafts.getSnapshot().a.attachments, [attachment]);
  const reloaded = createComposerDraftStore("main-drafts", quota).getSnapshot();
  assert.equal(reloaded.a, undefined, "an old saved draft is not misrepresented as the current unsent draft");
  assert.equal(reloaded.b.text, "Other chat", "quota in this chat does not erase saved drafts in other chats");
  drafts.update(current => ({ ...current, a: consumeSentDraft(current.a, current.a) }));
  assert.equal(createComposerDraftStore("main-drafts", quota).getSnapshot().a, undefined, "a successful send removes its cached draft");
});

test("recovering blocked storage merges RAM edits and deletion tombstones without overwriting unseen chats", () => {
  const storage = memoryStorage();
  storage.setItem("main-drafts", JSON.stringify({ a: { text: "Saved A", attachments: [] }, b: { text: "Deleted B", attachments: [] }, c: { text: "Untouched C", attachments: [] } }));
  let blocked = true;
  const guarded = { ...storage, getItem: key => { if (blocked) throw new Error("SecurityError"); return storage.getItem(key); } };
  const drafts = createComposerDraftStore("main-drafts", guarded);
  assert.deepEqual(drafts.getSnapshot(), {});
  assert.throws(() => drafts.update({ a: { text: "New RAM A", attachments: [] } }), /kept in this window/);
  assert.throws(() => drafts.update(current => Object.fromEntries(Object.entries(current).filter(([id]) => id !== "b")), false, ["b"]), /kept in this window/);
  blocked = false;
  assert.deepEqual(drafts.getSnapshot(), { a: { text: "New RAM A", attachments: [] }, c: { text: "Untouched C", attachments: [] } });
  drafts.update(current => current);
  assert.deepEqual(createComposerDraftStore("main-drafts", storage).getSnapshot(), drafts.getSnapshot());
});

test("a submitted snapshot clears without consuming stopped queue leftovers or newer attachments", () => {
  const sent = { text: "Start another task", attachments: [{ id: "sent", name: "original.png" }] };
  assert.deepEqual(consumeSentDraft(sent, sent), { text: "", attachments: [] });
  assert.deepEqual(consumeSentDraft(sent), { text: "", attachments: [] });

  const newer = { text: "Queued message from the stopped run\n\nStart another task", attachments: [...sent.attachments, { id: "new", name: "new.png" }] };
  const before = structuredClone({ sent, newer });
  assert.deepEqual(consumeSentDraft(sent, newer), { text: newer.text, attachments: [newer.attachments[1]] });
  assert.deepEqual(consumeSentDraft(sent, { ...newer, text: "A newly typed request" }), { text: "A newly typed request", attachments: [newer.attachments[1]] });
  assert.deepEqual({ sent, newer }, before);
});


test("repeatable retained claims preserve source IDs, deduplicate reloads and consume only the explicit sent selection", () => {
  const items = [{ id: "q1", content: "Do this after Stop" }, { id: "q2", content: "And this" }];
  const draft = retainQueuedMessages(items, { text: "New typing", attachments: [{ id: "image" }] });
  assert.equal(draft.text, "Do this after Stop\n\nAnd this\n\nNew typing");
  assert.deepEqual(draft.queuedMessageIds, ["q1", "q2"]);
  assert.equal(retainQueuedMessages(items, draft), draft, "A second claim must not duplicate text");
  const edited = { ...draft, text: "User edited the retained instructions" };
  const next = retainQueuedMessages([...items, { id: "q3", content: "Late item" }], edited);
  assert.equal(next.text, "Late item\n\nUser edited the retained instructions");
  const consumed = consumeSentDraft(edited, next);
  assert.deepEqual(consumed.queuedMessageIds, ["q3"]); assert.equal(consumed.text, next.text);
  const refused = restoreUnsentDraft(edited, consumed);
  assert.deepEqual(new Set(refused.queuedMessageIds), new Set(["q1", "q2", "q3"]));
  assert.deepEqual(draft.queuedMessageIds, ["q1", "q2"], "The earlier draft is immutable");
});
