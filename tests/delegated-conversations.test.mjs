import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { addAttachment, addMessage, closeDb, createConversation, db, deleteConversation, finishRun, getConversation, listConversations, listMessages, listRuns, renameConversation, updateMessage } from "../lib/db.ts";
import { beginRun } from "../lib/runs.ts";
import { GET as list } from "../app/api/conversations/route.ts";
import { GET as detail, PATCH, DELETE } from "../app/api/conversations/[id]/route.ts";
import { POST as holdDelete, DELETE as undoDelete } from "../app/api/conversations/[id]/hold/route.ts";
import { deleteHeldChats, releaseDeletion } from "../lib/heldDeletions.ts";
import { POST as chat } from "../app/api/chat/route.ts";
import { tempWorkspace, useProvider } from "./helpers.mjs";
import { codingStore, pinCodingConfig, prepareCodingConfig } from "../lib/codingOrchestrationState.ts";
import { taskContext } from "../lib/taskCoordinator.ts";

const initial = { ...process.env };
let workspace;
const entries = [];
afterEach(() => {
  for (const entry of entries.splice(0)) { releaseDeletion(entry.run.conversation_id); entry.dispose(); }
  closeDb(); workspace?.cleanup(); workspace = null;
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
});

function fixture() {
  useProvider("http://127.0.0.1:1/v1"); workspace = tempWorkspace();
  Object.assign(process.env, { AGENT_WORKSPACE: workspace.path, SPARK_AGENT_HOME: join(workspace.path, "agent"), SPARK_CHAT_CONFIG_FILE: join(workspace.path, "absent.env") });
  const parent = createConversation("Analyze the picture", "spark"), child = createConversation("Worker: inspect picture", "reviewer");
  const parentRun = beginRun(parent.id, workspace.path, "test", "test-model"), childRun = beginRun(child.id, workspace.path, "test", "test-model", undefined, { parentRunId: parentRun.run.id });
  entries.push(parentRun, childRun);
  db().prepare("INSERT INTO delegated_runs VALUES (?, ?, ?)").run(childRun.run.id, parentRun.run.id, "Inspect picture");
  addMessage(child.id, "user", "Inspect the supplied picture.", { runId: childRun.run.id });
  return { parent, child, parentRun, childRun };
}
const context = id => ({ params: Promise.resolve({ id }) });
const snapshot = async id => (await detail(new Request(`http://localhost/api/conversations/${id}`), context(id))).json();

test("delegated chats remain visible under their bot with parent links and durable live state", async () => {
  const { parent, child, parentRun, childRun } = fixture();
  const catalog = await list();
  assert.equal(catalog.headers.get("cache-control"), "no-store");
  const rows = (await catalog.json()).conversations;
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.filter(row => row.bot_id === "reviewer").map(row => row.id), [child.id]);
  assert.deepEqual(rows.filter(row => row.bot_id === "spark").map(row => row.id), [parent.id]);
  const worker = rows.find(row => row.id === child.id);
  assert.equal(worker.running, true);
  assert.deepEqual(worker.delegation, { parentConversationId: parent.id, parentRunId: parentRun.run.id, parentTitle: parent.title });
  const message = addMessage(child.id, "assistant", "First observation", { runId: childRun.run.id, state: "active" });
  assert.equal((await snapshot(child.id)).messages.at(-1).content, "First observation");
  updateMessage(message.id, "First observation; second observation", "Checking colors", "", "active");
  const progress = await snapshot(child.id);
  assert.equal(progress.messages.at(-1).content, "First observation; second observation");
  assert.equal(progress.messages.at(-1).reasoning, "Checking colors");
  assert.equal(progress.runs[0].status, "running");
  renameConversation(parent.id, "Picture review");
  assert.equal((await snapshot(child.id)).conversation.delegation.parentTitle, "Picture review");
  finishRun(childRun.run.id, "completed"); childRun.dispose();
  const completed = (await (await list()).json()).conversations.find(row => row.id === child.id);
  assert.equal(completed.running, false);
  assert.equal(completed.lastRunStatus, "completed");
  assert.ok(completed.lastRunEnded);
  assert.equal(listConversations().length, 2);
});

test("completed worker conversations stay read-only and cannot be deleted while their parent runs", async () => {
  const { parent, child, parentRun, childRun } = fixture();
  finishRun(childRun.run.id, "completed"); childRun.dispose();
  const before = listMessages(child.id).length;
  assert.throws(() => beginRun(child.id, workspace.path, "test", "test-model"), /read-only/);
  const response = await chat(new Request("http://localhost/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ conversationId: child.id, endpoint: "test", model: "test-model", message: { content: "Continue" } }) }));
  assert.equal(response.status, 400); assert.match((await response.json()).error, /read-only/);
  assert.equal(listMessages(child.id).length, before);
  assert.equal(listRuns(child.id).length, 1);
  const rename = await PATCH(new Request("http://localhost", { method: "PATCH", body: JSON.stringify({ title: "Changed" }) }), context(child.id));
  assert.equal(rename.status, 409); assert.equal(getConversation(child.id).title, child.title);
  assert.equal((await DELETE(new Request("http://localhost", { method: "DELETE" }), context(child.id))).status, 409);
  finishRun(parentRun.run.id, "completed"); parentRun.dispose();
  deleteConversation(parent.id);
  assert.equal(getConversation(child.id), null);
  assert.deepEqual(listConversations(), []);
});

test("deleting a finished worker erases only that worker and its descendants, keeping its parent and siblings", async () => {
  const { parent, child, parentRun, childRun } = fixture();
  const sibling = createConversation("Worker: sibling", "researcher"), grandchild = createConversation("Worker: nested", "reviewer");
  const siblingRun = beginRun(sibling.id, workspace.path, "test", "test-model", undefined, { parentRunId: parentRun.run.id });
  const nestedRun = beginRun(grandchild.id, workspace.path, "test", "test-model", undefined, { parentRunId: childRun.run.id });
  entries.push(siblingRun, nestedRun);
  db().prepare("INSERT INTO delegated_runs VALUES (?,?,?)").run(siblingRun.run.id, parentRun.run.id, "Sibling");
  db().prepare("INSERT INTO delegated_runs VALUES (?,?,?)").run(nestedRun.run.id, childRun.run.id, "Nested");
  addMessage(parent.id, "assistant", "Keep the coordinator's findings.", { runId: parentRun.run.id });
  addMessage(sibling.id, "assistant", "Keep the sibling's findings.", { runId: siblingRun.run.id });
  const taskId = taskContext(parentRun.run.id).taskId;
  for (const entry of [nestedRun, childRun, siblingRun, parentRun]) { finishRun(entry.run.id, "completed"); entry.dispose(); }
  const response = await DELETE(new Request("http://localhost", { method: "DELETE" }), context(child.id));
  assert.equal(response.status, 200);
  assert.deepEqual(new Set((await response.json()).deletedConversationIds), new Set([child.id, grandchild.id]));
  assert.equal(getConversation(child.id), null); assert.equal(getConversation(grandchild.id), null);
  assert.equal(listMessages(parent.id)[0].content, "Keep the coordinator's findings.");
  assert.equal(listMessages(sibling.id)[0].content, "Keep the sibling's findings.");
  assert.equal(taskContext(parentRun.run.id).taskId, taskId);
  assert.equal(taskContext(siblingRun.run.id).taskId, taskId);
  assert.deepEqual(db().prepare("PRAGMA foreign_key_check").all(), []);
});

test("worker deletion and its Undo hold respect active parents, siblings and later Continue attempts", async () => {
  const { parent, child, parentRun, childRun } = fixture();
  const sibling = createConversation("Worker: still running", "researcher");
  const siblingRun = beginRun(sibling.id, workspace.path, "test", "test-model", undefined, { parentRunId: parentRun.run.id }); entries.push(siblingRun);
  db().prepare("INSERT INTO delegated_runs VALUES (?,?,?)").run(siblingRun.run.id, parentRun.run.id, "Still working");
  const remove = () => DELETE(new Request("http://localhost", { method: "DELETE" }), context(child.id));
  finishRun(childRun.run.id, "completed"); childRun.dispose();
  assert.equal((await remove()).status, 409);
  assert.throws(() => deleteConversation(child.id), /Stop the running agent/);
  assert.equal((await holdDelete(new Request("http://localhost", { method: "POST" }), context(child.id))).status, 200);
  assert.deepEqual(await deleteHeldChats(), [child.id]);
  assert.ok(getConversation(child.id), "a shutdown hold cannot erase evidence while the parent is active");
  finishRun(parentRun.run.id, "needs_review"); parentRun.dispose();
  assert.equal((await remove()).status, 409, "an active sibling also protects the worker record");
  assert.throws(() => deleteConversation(child.id), /Stop the running agent/);
  finishRun(siblingRun.run.id, "completed"); siblingRun.dispose();
  const next = beginRun(parent.id, workspace.path, "test", "test-model", undefined, { resume: true }); entries.push(next);
  assert.equal((await remove()).status, 409, "Continue still needs earlier worker evidence");
  finishRun(next.run.id, "completed"); next.dispose();
  assert.equal((await holdDelete(new Request("http://localhost", { method: "POST" }), context(child.id))).status, 200);
  assert.equal((await undoDelete(new Request("http://localhost", { method: "DELETE" }), context(child.id))).status, 200);
  assert.deepEqual(await deleteHeldChats(), []); assert.ok(getConversation(child.id), "Undo preserves the worker chat");
  await holdDelete(new Request("http://localhost", { method: "POST" }), context(child.id));
  assert.deepEqual(await deleteHeldChats(), [child.id]);
  assert.equal(getConversation(child.id), null, "an idle worker can be deleted by the same held-delete path as normal chats");
  assert.ok(getConversation(parent.id)); assert.ok(getConversation(sibling.id));
});

test("the sidebar hides registered coding attempts, preserving their details and independent chats with the same title", async () => {
  const { parent, child, parentRun, childRun } = fixture();
  const independent = createConversation(child.title, child.bot_id), research = createConversation("Research child", "reviewer");
  const researchRun = beginRun(research.id, workspace.path, "test", "test-model"); entries.push(researchRun);
  db().prepare("INSERT INTO delegated_runs VALUES (?,?,?)").run(researchRun.run.id, parentRun.run.id, "Research");
  pinCodingConfig(parentRun.run.id, prepareCodingConfig({ orchestratorBotId: "spark", workerBotId: "reviewer", maxRepairs: 1, autoRouting: true }, { endpoint: "test", model: "test-model" }));
  codingStore().prepare("INSERT INTO coding_workers VALUES (?,?,?,?)").run(childRun.run.id, taskContext(parentRun.run.id).taskId, parentRun.run.id, 1);
  const rows = (await (await list()).json()).conversations;
  assert.ok(!rows.some(row => row.id === child.id));
  for (const retained of [parent, independent, research]) assert.ok(rows.some(row => row.id === retained.id), retained.id);
  assert.equal(listConversations().length, 4, "presentation does not delete any records");
  const details = await snapshot(child.id);
  assert.equal(details.conversation.id, child.id);
  assert.equal(details.conversation.delegation.parentConversationId, parent.id);
});

test("deleting a task returns its exact descendant family and preserves a genuinely independent chat", async () => {
  const { parent, child, parentRun, childRun } = fixture();
  const independent = createConversation(child.title, child.bot_id), grandchild = createConversation("Nested worker", "reviewer");
  const nestedRun = beginRun(grandchild.id, workspace.path, "test", "test-model"); entries.push(nestedRun);
  db().prepare("INSERT INTO delegated_runs VALUES (?,?,?)").run(nestedRun.run.id, childRun.run.id, "Nested research");
  for (const entry of [parentRun, childRun, nestedRun]) { finishRun(entry.run.id, "completed"); entry.dispose(); }
  const response = await DELETE(new Request("http://localhost", { method: "DELETE" }), context(parent.id));
  assert.equal(response.status, 200);
  assert.deepEqual(new Set((await response.json()).deletedConversationIds), new Set([parent.id, child.id, grandchild.id]));
  assert.deepEqual((await (await list()).json()).conversations.map(row => row.id), [independent.id]);
  assert.ok(getConversation(independent.id));
  for (const removed of [parent, child, grandchild]) assert.equal(getConversation(removed.id), null);
});

test("reopened sequential tool batches show one active call and queue later calls", async () => {
  const { child, childRun } = fixture();
  addMessage(child.id, "assistant", "", { runId: childRun.run.id, toolCalls: JSON.stringify(["a", "b", "c", "d"].map(id => ({ id, type: "function", function: { name: "web_search", arguments: "{}" } }))) });
  const states = async () => (await snapshot(child.id)).messages.at(-1).toolCalls.map(call => call.state);
  assert.deepEqual(await states(), ["active", "queued", "queued", "queued"]);
  addMessage(child.id, "tool", "Failed lookup", { runId: childRun.run.id, toolCallId: "a", state: "error", detail: "Lookup failed" });
  assert.deepEqual(await states(), ["error", "active", "queued", "queued"]);
  addMessage(child.id, "tool", "Found evidence", { runId: childRun.run.id, toolCallId: "b", state: "done", detail: "2 sources" });
  assert.deepEqual(await states(), ["error", "done", "active", "queued"]);
  const calls = (await snapshot(child.id)).messages.at(-1).toolCalls;
  assert.equal(calls[0].detail, "Lookup failed"); assert.equal(calls[1].detail, "2 sources");
  finishRun(childRun.run.id, "stopped"); childRun.dispose();
  assert.ok((await states()).every(state => state !== "active" && state !== "queued"), "Interrupted calls must not remain waiting forever");
});

test("image tool evidence remains attached to its visible call after reload", async () => {
  const { child, childRun } = fixture();
  addMessage(child.id, "assistant", "", { runId: childRun.run.id, toolCalls: JSON.stringify([{ id: "image-call", type: "function", function: { name: "view_image", arguments: "{}" } }]) });
  const tool = addMessage(child.id, "tool", "Image supplied", { runId: childRun.run.id, toolCallId: "image-call", state: "done" });
  const data = "data:image/png;base64,Zml4dHVyZQ==";
  addAttachment(tool.id, { name: "workspace-picture.png", mime: "image/png", kind: "image", text: "", data });
  const detail = await snapshot(child.id);
  assert.equal(detail.messages.some(message => message.role === "tool"), false);
  const evidence = detail.messages.at(-1).toolCalls[0].attachments;
  assert.equal(evidence.length, 1); assert.equal(evidence[0].data, data); assert.equal(evidence[0].name, "workspace-picture.png");
  assert.equal(detail.messages[0].attachments, undefined, "Tool evidence must not be mistaken for the user's original attachment");
});
