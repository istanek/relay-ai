import test from "node:test";
import assert from "node:assert/strict";
import { browserTargetForRun } from "../lib/client/browserViewTarget.ts";
import { chatViewReducer, EMPTY_CHAT_VIEW } from "../lib/client/chatView.ts";

const child = { conversationId: "child-chat", runId: "child-run", parent: { conversationId: "parent-chat", runId: "parent-run" } };

test("browser events stay with their exact run; only a server-linked child can appear in the parent chat", () => {
  assert.deepEqual(browserTargetForRun(child, "parent-chat", "parent-run"), { kind: "browser", ...child });
  assert.deepEqual(browserTargetForRun({ conversationId: "chat", runId: "run" }, "chat", "run"), { kind: "browser", conversationId: "chat", runId: "run" });
  assert.equal(browserTargetForRun({ conversationId: "child-chat", runId: "child-run" }, "parent-chat", "parent-run"), null, "foreign sessions without a verified parent link are ignored");
  for (const [conversation, run] of [["other-chat", "parent-run"], ["parent-chat", "old-run"], ["parent-chat", null], [null, "parent-run"]]) {
    assert.equal(browserTargetForRun(child, conversation, run), null, "navigated, stale and not-yet-started runs cannot show this child");
  }
  assert.equal(browserTargetForRun({ ...child, runId: "" }, "parent-chat", "parent-run"), null);
  assert.equal(browserTargetForRun(null, "parent-chat", "parent-run"), null);
});

test("closing a child browser respects its own run and manual reopen keeps its session ownership", () => {
  const target = browserTargetForRun(child, "parent-chat", "parent-run");
  let state = chatViewReducer(EMPTY_CHAT_VIEW, { type: "previewShown", target });
  state = chatViewReducer(state, { type: "previewClosed" });
  assert.equal(state.closedPreviewRunId, "child-run");
  assert.equal(chatViewReducer(state, { type: "previewShown", target }), state, "automatic opens do not defeat close");
  state = chatViewReducer(state, { type: "reviewOpened", target });
  assert.equal(state.reviewTarget.conversationId, "child-chat");
  assert.equal(state.reviewTarget.runId, "child-run");
  assert.deepEqual(state.reviewTarget.parent, child.parent);
});
