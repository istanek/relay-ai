import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { closeDb, createConversation, finishRun, getConversation } from "../lib/storage/db.ts";
import { beginRun } from "../lib/agent/runs.ts";
import { conversationMemories, putAgentMemory } from "../lib/memory/agentMemory.ts";
import { deleteHeldChats, holdDeletion } from "../lib/storage/heldDeletions.ts";
import { UNDO_DELETE_MS } from "../lib/storage/undoableDelete.ts";
import { checkHttpRequest, SESSION_HEADER } from "../lib/security/httpPerimeter.ts";
import { DELETE } from "../app/api/conversations/[id]/route.ts";
import { DELETE as UNDO, POST as HOLD } from "../app/api/conversations/[id]/hold/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";

/**
 * A chat deleted and then the window closed within the ten Undo seconds: the closing page's keepalive DELETE carries no
 * desktop session (electron/http-session.js forgets a window being torn down), the server refuses it, and the chat was
 * back at the next start (review 2026-10-21). The server now knows what is held and deletes it when the app quits.
 */
const original = { ...process.env }, entries = [];
let workspace;
afterEach(async () => {
  await deleteHeldChats(0); // Nothing is due at time zero; this only empties the registry between tests.
  for (const entry of entries.splice(0)) entry.dispose();
  closeDb(); workspace?.cleanup(); workspace = null;
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key];
  Object.assign(process.env, original);
});
function setup() {
  workspace = tempWorkspace(); useProvider("http://127.0.0.1:1/v1");
  Object.assign(process.env, { SPARK_CHAT_DB: ":memory:", AGENT_WORKSPACE: workspace.path,
    SPARK_AGENT_HOME: join(workspace.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(workspace.path, "config.env") });
}
const url = (id, suffix = "") => `http://localhost/api/conversations/${id}${suffix}`;
const params = id => ({ params: Promise.resolve({ id }) });
const hold = (id, forget = false) => HOLD(new Request(url(id, `/hold${forget ? "?forget=1" : ""}`), { method: "POST" }), params(id));
const undo = id => UNDO(new Request(url(id, "/hold"), { method: "DELETE" }), params(id));

test("a chat still held when the app quits is deleted, and one undone is kept", async () => {
  setup();
  const held = createConversation("Deleted, then the window closed", "spark"), undone = createConversation("Undone", "spark");
  assert.equal((await hold(held.id)).status, 200);
  assert.equal((await hold(undone.id)).status, 200);
  assert.equal((await undo(undone.id)).status, 200);
  assert.deepEqual(await deleteHeldChats(), [held.id]);
  assert.equal(getConversation(held.id), null, "deleted as its own DELETE would have");
  assert.ok(getConversation(undone.id), "Undo kept it");
  assert.deepEqual(await deleteHeldChats(), [], "a hold is acted on once");
});

test("the page's own DELETE ends the hold, and a hold keeps forget=1", async () => {
  setup();
  const sent = createConversation("Deleted on time", "spark");
  await hold(sent.id);
  assert.equal((await DELETE(new Request(url(sent.id), { method: "DELETE" }), params(sent.id))).status, 200);
  assert.deepEqual(await deleteHeldChats(), [], "nothing is left for the shutdown");

  const taught = createConversation("Taught something", "spark");
  putAgentMemory({ scope: "workspace", key: "learned:held", value: "A lesson from the chat being deleted." }, workspace.path, { conversationId: taught.id });
  assert.equal(conversationMemories([taught.id]).length, 1);
  await hold(taught.id, true);
  await deleteHeldChats();
  assert.equal(getConversation(taught.id), null);
  assert.equal(conversationMemories([taught.id]).length, 0);
  assert.equal((await hold(taught.id)).status, 404, "a chat already gone is not held");
});

test("a hold the page outlived, or a chat whose task still runs, is kept", async () => {
  setup();
  const stale = createConversation("Shown again after a crashed window reloaded", "spark");
  holdDeletion(stale.id, async () => { throw new Error("must not run"); }, Date.now() - 10 * UNDO_DELETE_MS);
  assert.deepEqual(await deleteHeldChats(), [], "long past its Undo time, the hold belongs to a page that went away");
  const running = createConversation("Running", "spark");
  entries.push(beginRun(running.id, workspace.path, "test", "test-model"));
  await hold(running.id);
  assert.deepEqual(await deleteHeldChats(), [running.id]);
  assert.ok(getConversation(running.id), "the DELETE's own check refuses a running chat");
});

test("quitting the app deletes what is held, once the runs have stopped", async () => {
  setup();
  const held = createConversation("Closed within ten seconds", "spark"), busy = createConversation("Was running when the app quit", "spark");
  // As lib/agent/execution.ts does when its run is stopped: the run ends, then leaves the active set.
  const entry = beginRun(busy.id, workspace.path, "test", "test-model");
  entry.controller.signal.addEventListener("abort", () => { finishRun(entry.run.id, "stopped"); entry.dispose(); });
  await hold(held.id); await hold(busy.id);
  await globalThis.__sparkChatShutdown();
  assert.equal(getConversation(held.id), null);
  assert.equal(getConversation(busy.id), null, "its run had stopped by then, so its deletion was not refused");
});

test("Relay and Fixer may hold and undo through the perimeter, with the session and without a body", () => {
  const session = { origin: "http://127.0.0.1:3219", token: "a".repeat(64) }, previous = process.env.SPARK_PORTABLE_FIXER;
  const request = (method, headers = {}) => new Request(`${session.origin}/api/conversations/abc/hold?forget=1`, { method, headers: { host: "127.0.0.1:3219", [SESSION_HEADER]: session.token, ...headers } });
  const status = value => checkHttpRequest(value, { session, development: false })?.status ?? 200;
  try {
    for (const mode of ["0", "1"]) {
      process.env.SPARK_PORTABLE_FIXER = mode;
      for (const method of ["POST", "DELETE"]) {
        assert.equal(status(request(method)), 200, `${mode} ${method}`);
        assert.equal(status(request(method, { [SESSION_HEADER]: "" })), 401, "a closing window's request is exactly what this refuses");
        assert.equal(status(request(method, { "content-length": "2" })), 415);
      }
      assert.equal(status(request("PATCH")), 405);
    }
  } finally { if (previous === undefined) delete process.env.SPARK_PORTABLE_FIXER; else process.env.SPARK_PORTABLE_FIXER = previous; }
});
