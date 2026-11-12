import test from "node:test";
import assert from "node:assert/strict";
import { loadConversationList } from "../lib/client/conversationList.ts";

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

test("out-of-order sidebar reads cannot restore an older list", async () => {
  const revision = { current: 0 }, old = deferred(), recent = deferred();
  let shown = [];
  const first = loadConversationList(() => old.promise, rows => { shown = rows; }, revision);
  const second = loadConversationList(() => recent.promise, rows => { shown = rows; }, revision);
  recent.resolve([{ id: "current" }]); await second;
  old.resolve([{ id: "outdated" }]); await first;
  assert.deepEqual(shown, [{ id: "current" }]);
});

test("a confirmed local deletion invalidates in-flight lists even if the refresh fails", async () => {
  const revision = { current: 0 }, stale = deferred();
  let shown = [{ id: "deleted" }, { id: "independent" }];
  const beforeDelete = loadConversationList(() => stale.promise, rows => { shown = rows; }, revision);
  revision.current++;
  shown = shown.filter(row => row.id !== "deleted");
  await loadConversationList(async () => { throw new Error("offline"); }, rows => { shown = rows; }, revision);
  stale.resolve([{ id: "deleted" }, { id: "independent" }]); await beforeDelete;
  assert.deepEqual(shown, [{ id: "independent" }]);
  await loadConversationList(async () => [], rows => { shown = rows; }, revision);
  assert.deepEqual(shown, [], "a successful empty response still clears an empty server list");
});
